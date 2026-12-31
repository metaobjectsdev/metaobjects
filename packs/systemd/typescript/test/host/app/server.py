"""Answers /health with the status in dist/health, / with what it was given, and /lamps from its database."""
import http.server, json, os, sys, uuid

def lamps():
    """Adds a row and reads it back, connected with nothing but the variables the unit was given."""
    import psycopg2
    env = os.environ
    try:
        with psycopg2.connect(host=env["DB_HOST"], port=env["DB_PORT"], dbname=env["DB_NAME"], user=env["DB_USERNAME"], password=env["DB_PASSWORD"], connect_timeout=5) as db, db.cursor() as c:
            c.execute("INSERT INTO app.lamps (id) VALUES (%s)", (str(uuid.uuid4()),))
            c.execute("SELECT current_user, count(*) FROM app.lamps")
            user, rows = c.fetchone()
            return {"user": user, "rows": rows}
    except psycopg2.Error as e:
        return {"error": str(e)}

class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        status = int(open("dist/health").read()) if self.path == "/health" else 200
        names = ("RELEASE_PROJECT", "RELEASE_VERSION", "RELEASE_COMMIT", "DB_NAME", "DB_PASSWORD")
        given = {n: os.environ.get(n) for n in names} | {"uid": os.getuid()}
        body = json.dumps(lamps() if self.path == "/lamps" else given).encode()
        if status != 200:
            print(f"request {uuid.uuid4().int % 1000} [thread-{os.getpid()}]: health is {status}", flush=True)
        self.send_response(status)
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass

http.server.HTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
