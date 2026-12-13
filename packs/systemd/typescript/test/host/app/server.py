"""Answers /health with the status in dist/health, and / with what it was given."""
import http.server, json, os, sys

class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        status = int(open("dist/health").read()) if self.path == "/health" else 200
        names = ("RELEASE_PROJECT", "RELEASE_VERSION", "RELEASE_COMMIT", "DB_NAME", "DB_PASSWORD")
        body = json.dumps({n: os.environ.get(n) for n in names} | {"uid": os.getuid()}).encode()
        self.send_response(status)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass

http.server.HTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
