"""The board's web part, for the live test: a health page, and a crash on SIGUSR1."""
import os
import signal
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer


class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        well = self.path == "/health" and "BOARD_UNWELL" not in os.environ
        self.send_response(200 if well else 503)
        self.send_header("Content-Length", "0")
        self.end_headers()


signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
signal.signal(signal.SIGUSR1, lambda *_: os._exit(3))
HTTPServer(("", int(sys.argv[1])), Page).serve_forever()
