"""Run both API processes on one free Render instance."""
import signal
import subprocess
import sys
import time

children = []
stopping = False


def stop(_signum=None, _frame=None):
    global stopping
    stopping = True


signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)
exit_code = 0
try:
    children.append(subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "8000"],
        cwd="/app/ai-engine",
    ))
    children.append(subprocess.Popen(["node", "dist/index.js"], cwd="/app/server"))
    while not stopping:
        if any(child.poll() is not None for child in children):
            exit_code = 1
            break
        time.sleep(0.5)
finally:
    for child in children:
        if child.poll() is None:
            child.terminate()
    deadline = time.monotonic() + 15
    for child in children:
        try:
            child.wait(timeout=max(0, deadline - time.monotonic()))
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()
sys.exit(exit_code)
