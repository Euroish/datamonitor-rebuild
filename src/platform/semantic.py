"""Offline multilingual MiniLM inference for compatible groups of issue excerpts."""
import ctypes
import json
import os
from pathlib import Path
import sys

import analytics_owner  # exits when the CPU worker closes its pipe

MIB = 1024 * 1024
MODEL = Path(os.environ["ANALYTICS_SEMANTIC_DIR"])


def available_mib():
    # Respect both host and container pressure. Do not count reclaimable file cache twice.
    mem = Path("/proc/meminfo")
    available = 1024
    if mem.exists():
        for line in mem.read_text().splitlines():
            if line.startswith("MemAvailable:"):
                available = int(line.split()[1]) // 1024
    cg = Path("/sys/fs/cgroup")
    limit = cg / "memory.max"
    if limit.exists() and (maximum := limit.read_text().strip()) != "max":
        current = int((cg / "memory.current").read_text())
        inactive = int(dict(line.split() for line in (cg / "memory.stat").read_text().splitlines())["inactive_file"])
        available = min(available, (int(maximum) - current + inactive) // MIB)
    return available


def tokenize(texts):
    from tokenizers import Tokenizer
    tokenizer = Tokenizer.from_file(str(MODEL / "tokenizer.json"))
    tokenizer.enable_truncation(max_length=128)
    return tokenizer.token_to_id("<pad>"), [tokenizer.encode(t).ids for t in texts]


def embed(texts):
    import numpy as np
    pad, ids = tokenize(texts)
    # Release the multilingual vocabulary before mapping the model on glibc hosts.
    trim = getattr(ctypes.CDLL(None), "malloc_trim", None)
    if trim:
        trim(0)
    import onnxruntime as ort
    options = ort.SessionOptions()
    options.intra_op_num_threads = options.inter_op_num_threads = 1
    options.enable_cpu_mem_arena = False
    model = ort.InferenceSession(str(MODEL / "model.onnx"), options, providers=["CPUExecutionProvider"])
    order = sorted(range(len(ids)), key=lambda i: len(ids[i]), reverse=True)
    vectors = np.empty((len(ids), 384), dtype=np.float32)
    start = 0
    while start < len(order):
        free = available_mib()
        if free < 160:
            raise MemoryError
        width = len(ids[order[start]])
        # Attention scales quadratically with sequence length. Adapt each batch to current headroom.
        size = min(32, max(1, (free - 144) * 1024 // (width * width)))
        batch = order[start:start + size]
        tokens = np.full((len(batch), width), pad, dtype=np.int64)
        mask = np.zeros_like(tokens)
        for row, index in enumerate(batch):
            length = len(ids[index])
            tokens[row, :length] = ids[index]
            mask[row, :length] = 1
        inputs = {"input_ids": tokens, "attention_mask": mask, "token_type_ids": np.zeros_like(tokens)}
        hidden = model.run(None, {k.name: inputs[k.name] for k in model.get_inputs()})[0]
        pooled = (hidden * mask[:, :, None].astype(np.float32)).sum(axis=1)
        vectors[batch] = pooled / np.maximum(np.linalg.norm(pooled, axis=1, keepdims=True), 1e-9)
        start += len(batch)
    return vectors


def merge(vectors):
    # No dense corpus-wide similarity matrix. Each new member must agree with every member.
    import numpy as np
    clusters = {}
    links = []
    for i, vector in enumerate(vectors):
        scores = vectors[:i] @ vector
        leader = i
        best = 0.78
        for j in np.flatnonzero(scores >= best):
            if j not in clusters:
                continue
            similarity = float(scores[clusters[j]].min())
            if similarity >= best and (leader == i or similarity > best):
                best, leader = similarity, int(j)
        if leader != i:
            links.append([leader, i, round(best, 4)])
        clusters.setdefault(leader, []).append(i)
    return links


def analyze(groups):
    if available_mib() < 480:
        raise MemoryError
    # Share the encoding only. Membership and evidence stay in their original partitions.
    unique = dict.fromkeys(text for group in groups for text in group)
    positions = {text: i for i, text in enumerate(unique)}
    vectors = embed(list(unique))
    links = []
    for group in groups:
        links.append(merge(vectors[[positions[text] for text in group]]))
    return {"status": "complete", "links": links, "encoded": len(unique)}


try:
    print(json.dumps(analyze(json.load(sys.stdin)), allow_nan=False))
except MemoryError:
    print(json.dumps({"status": "memory"}))
