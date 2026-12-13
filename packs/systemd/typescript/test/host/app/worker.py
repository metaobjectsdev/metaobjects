"""Writes the words it was started with, then waits."""
import signal, sys

print("worker", sys.argv[1:], flush=True)
signal.pause()
