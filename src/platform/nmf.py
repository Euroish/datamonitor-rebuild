"""Bounded sparse matrix protocol; stdout contains only the result JSON."""
import ctypes
import json
import os
import signal
import sys
import warnings
import threading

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
from sklearn.decomposition import NMF
from sklearn.exceptions import ConvergenceWarning

job = json.load(sys.stdin)
indices, values, indptr = [], [], [0]
for row in job["rows"]:
    for col, value in row:
        indices.append(col)
        values.append(value)
    indptr.append(len(indices))
matrix = csr_matrix((np.array(values, dtype=np.float64), np.array(indices, dtype=np.int32),
                     np.array(indptr, dtype=np.int32)), shape=(len(job["rows"]), job["vocabSize"]))
model = NMF(n_components=job["effectiveK"], init="nndsvda", solver="cd", random_state=job["seed"],
            max_iter=200, tol=1e-4)
with warnings.catch_warnings(record=True) as caught:
    warnings.simplefilter("always", ConvergenceWarning)
    weights = model.fit_transform(matrix)
print(json.dumps({"W": weights.ravel().tolist(), "H": model.components_.ravel().tolist(),
                  "nIter": model.n_iter_, "converged": not any(issubclass(w.category, ConvergenceWarning) for w in caught)},
                 allow_nan=False, separators=(",", ":")))
