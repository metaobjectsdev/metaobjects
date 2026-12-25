"""The board's worker, for the live test: told to stop, it first finishes the work it has in hand,
which takes longer than the 10 seconds Docker gives by default. It crashes on SIGUSR1."""
import os
import signal
import sys
import time

WORK_SECONDS = 12


def stop(*_):
    print("stop asked", flush=True)
    time.sleep(WORK_SECONDS)
    print("work finished", flush=True)
    sys.exit(0)


signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGUSR1, lambda *_: os._exit(3))
print("started with", sys.argv[1:], flush=True)
while True:
    signal.pause()
