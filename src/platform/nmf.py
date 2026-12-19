"""Bounded sparse matrix protocol with optional NPMI coherence auto-k selection; stdout contains only JSON."""
import ctypes
import json
import math
import os
import signal
import sys
import threading
import warnings


# Node closes the worker-owned lifetime pipe even when Piscina terminates a thread.
def watch_owner():
    if os.read(3, 1) == b"":
        os._exit(1)


threading.Thread(target=watch_owner, daemon=True).start()

# A terminated Node worker must not leave a numeric subprocess behind (Linux deploy).
if sys.platform == "linux":
    parent = os.getppid()
    ctypes.CDLL(None).prctl(1, signal.SIGKILL)
    if os.getppid() != parent or parent == 1:
        sys.exit(1)

import numpy as np
from scipy.sparse import csr_matrix
from sklearn.decomposition import MiniBatchNMF, NMF
from sklearn.exceptions import ConvergenceWarning


def fit_nmf(matrix, k: int, seed: int):
    n_docs = matrix.shape[0]
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always", ConvergenceWarning)
        if n_docs > 15000:
            model = MiniBatchNMF(
                n_components=k,
                init="nndsvda",
                batch_size=2048,
                max_iter=120,
                alpha_W=0.005,
                l1_ratio=0.5,
                random_state=seed,
            )
        else:
            model = NMF(
                n_components=k,
                init="nndsvda",
                solver="cd",
                random_state=seed,
                max_iter=200,
                tol=1e-4,
                alpha_W=0.005 if n_docs >= 30 else 0.0,
                l1_ratio=0.5 if n_docs >= 30 else 0.0,
            )
        w_mat = model.fit_transform(matrix)
        h_mat = model.components_
        conv = not any(issubclass(w.category, ConvergenceWarning) for w in caught)
        return w_mat, h_mat, int(getattr(model, "n_iter_", 1)), conv


def score_topic_model(bin_matrix, h_mat, n_docs: int):
    k, vocab_size = h_mat.shape
    top_m = min(10, vocab_size)
    topic_terms = []
    union_set = set()
    for t in range(k):
        row = h_mat[t]
        order = np.argsort(row)[::-1][:top_m]
        active = [int(idx) for idx in order if row[idx] > 1e-9]
        if len(active) >= 2:
            topic_terms.append(active)
            union_set.update(active)

    if not topic_terms or n_docs <= 1:
        coherence = 0.0
    else:
        union_list = sorted(union_set)
        pos_map = {col: i for i, col in enumerate(union_list)}
        sub = bin_matrix[:, union_list]
        co_mat = (sub.T @ sub).toarray()
        df_vec = np.diag(co_mat)
        topic_scores = []
        eps = 1e-12
        for active in topic_terms:
            pair_vals = []
            for i in range(len(active)):
                ui = pos_map[active[i]]
                pa = max(float(df_vec[ui]) / n_docs, eps)
                for j in range(i + 1, len(active)):
                    uj = pos_map[active[j]]
                    pb = max(float(df_vec[uj]) / n_docs, eps)
                    pab = float(co_mat[ui, uj]) / n_docs
                    if pab <= 0.0:
                        pair_vals.append(-0.35)
                    else:
                        denom = max(-math.log(max(pab, eps)), eps)
                        npmi = math.log(max(pab / (pa * pb), eps)) / denom
                        pair_vals.append(max(-1.0, min(1.0, npmi)))
            if pair_vals:
                topic_scores.append(float(sum(pair_vals) / len(pair_vals)))
        coherence = float(sum(topic_scores) / len(topic_scores)) if topic_scores else 0.0

    if k > 1:
        norms = np.linalg.norm(h_mat, axis=1, keepdims=True)
        h_norm = np.divide(h_mat, np.maximum(norms, 1e-12))
        sim = h_norm @ h_norm.T
        np.fill_diagonal(sim, -1.0)
        max_sim = np.max(sim, axis=1)
        redundancy = float(np.mean(np.maximum(0.0, max_sim)))
    else:
        redundancy = 0.0

    combined = coherence - 0.35 * redundancy
    return round(coherence, 4), round(redundancy, 4), round(combined, 4)


job = json.load(sys.stdin)
n_rows = len(job["rows"])
vocab_size = int(job["vocabSize"])
dtype = np.float32 if n_rows > 15000 else np.float64

indices, values, indptr = [], [], [0]
for row in job["rows"]:
    for col, value in row:
        indices.append(col)
        values.append(value)
    indptr.append(len(indices))

matrix = csr_matrix(
    (np.array(values, dtype=dtype), np.array(indices, dtype=np.int32), np.array(indptr, dtype=np.int32)),
    shape=(n_rows, vocab_size),
)
bin_matrix = (matrix > 0).astype(np.float32)

candidate_ks = [int(k) for k in (job.get("candidateKs") or []) if 2 <= int(k) <= vocab_size and int(k) <= max(2, n_rows)]
candidate_scores = []
seed = int(job["seed"])

if len(candidate_ks) >= 2:
    best_tuple = None
    for cand_k in sorted(set(candidate_ks)):
        w_c, h_c, n_iter_c, conv_c = fit_nmf(matrix, cand_k, seed)
        coh, red, sc = score_topic_model(bin_matrix, h_c, n_rows)
        candidate_scores.append({"k": cand_k, "coherenceNpmi": coh, "redundancy": red, "score": sc})
        if best_tuple is None or sc > best_tuple[0]:
            best_tuple = (sc, cand_k, w_c, h_c, n_iter_c, conv_c, coh)
    _, selected_k, weights, components, n_iter, converged, coherence_npmi = best_tuple
else:
    selected_k = int(job["effectiveK"])
    weights, components, n_iter, converged = fit_nmf(matrix, selected_k, seed)
    coherence_npmi, _, _ = score_topic_model(bin_matrix, components, n_rows)

sum_w = np.sum(weights, axis=1)
norm_w = np.linalg.norm(weights, axis=1)
best_k = np.argmax(weights, axis=1).astype(np.int32)
best_val = weights[np.arange(n_rows), best_k] if n_rows > 0 else np.zeros(0, dtype=np.float64)
if selected_k >= 2 and n_rows > 0:
    part = np.partition(weights, -2, axis=1)
    second_val = part[:, -2]
else:
    second_val = np.zeros(n_rows, dtype=np.float64)

safe_sum = np.maximum(sum_w, 1e-12)
share_score = np.where(sum_w > 1e-12, best_val / safe_sum, 0.0)
margin = np.where(sum_w > 1e-12, (best_val - second_val) / safe_sum, 0.0)

payload = {
    "selectedK": int(selected_k),
    "bestK": best_k.tolist(),
    "shareScore": np.round(share_score.astype(np.float64), 5).tolist(),
    "margin": np.round(margin.astype(np.float64), 5).tolist(),
    "normW": np.round(norm_w.astype(np.float64), 5).tolist(),
    "H": np.round(components.astype(np.float64).ravel(), 6).tolist(),
    "nIter": int(n_iter),
    "converged": bool(converged),
    "coherenceNpmi": float(coherence_npmi),
}
if candidate_scores:
    payload["candidateScores"] = candidate_scores

print(json.dumps(payload, allow_nan=False, separators=(",", ":")))
