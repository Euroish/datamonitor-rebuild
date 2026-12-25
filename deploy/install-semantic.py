"""Fetch immutable MiniLM weights at image build time, never from an analysis job."""
import hashlib
import os
from pathlib import Path
import shutil
from urllib.request import urlopen

base = "https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2/resolve/2c4055b12046f11709e9df2c122e59ffbdc2f900/"
files = {
    "tokenizer.json": ("tokenizer.json", "b60b6b43406a48bf3638526314f3d232d97058bc93472ff2de930d43686fa441"),
    "model.onnx": ("onnx/model_quantized.onnx", "66fc00f5f29afcaff34092e1bdd20008ca3918265a82fb9695a551e510cc4ebc"),
}
root = Path(os.environ["ANALYTICS_SEMANTIC_DIR"])
root.mkdir(parents=True, exist_ok=True)
for name, (source, expected) in files.items():
    path = root / name
    if not path.exists():
        with urlopen(base + source, timeout=120) as response, path.open("xb") as output:
            shutil.copyfileobj(response, output)
    with path.open("rb") as asset:
        digest = hashlib.sha256()
        for chunk in iter(lambda: asset.read(1024 * 1024), b""):
            digest.update(chunk)
        if digest.hexdigest() != expected:
            raise ValueError(f"Unexpected model asset: {name}")
    path.chmod(0o644)
