import ctypes
import os
import signal
import sys
import threading


# Node closes the worker-owned lifetime pipe even when Piscina terminates a thread.
def watch_owner():
    if os.read(3, 1) == b"":
        os._exit(1)


threading.Thread(target=watch_owner, daemon=True).start()

# A terminated Node worker must not leave a numeric subprocess behind (Linux deploy).
if sys.platform == "linux":
    # Node itself may be PID 1. Compare against the spawning process, not a PID heuristic.
    parent = int(os.environ["ANALYTICS_OWNER_PID"])
    ctypes.CDLL(None).prctl(1, signal.SIGKILL)
    if os.getppid() != parent:
        sys.exit(1)
