// A small made-up key store for the live tests, which writes down every request. No real store and no real key is used.
/** Python that serves `keys` on 127.0.0.1:8090 to the login buoy. /srv/store/mode says how it behaves: well, slow, or the name of a key it lacks. */
export const storeOf = (keys: Readonly<Record<string, string>>, secret: string): string => `import http.server, json, time
KEYS = ${JSON.stringify(keys)}
class H(http.server.BaseHTTPRequestHandler):
    def say(self, status, body):
        self.send_response(status); self.end_headers(); self.wfile.write(json.dumps(body).encode())
    def do_POST(self):
        login = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        good = login == {"clientId": "buoy", "clientSecret": "${secret}"}
        if good: open("/srv/store/logins", "a").write("1\\n")
        self.say(200 if good else 401, {"accessToken": "a-pass"} if good else {"message": "no"})
    def do_GET(self):
        mode = open("/srv/store/mode").read().strip()
        if mode == "slow": time.sleep(30)
        name = self.path.split("?")[0].rsplit("/", 1)[1]
        open("/srv/store/asked", "a").write(name + "\\n")
        if self.headers["Authorization"] != "Bearer a-pass": return self.say(401, {})
        if name == mode or name not in KEYS: return self.say(404, {"message": "Secret with name '%s' not found" % name})
        self.say(200, {"secret": {"secretKey": name, "secretValue": KEYS[name]}})
    def log_message(self, *a): pass
http.server.ThreadingHTTPServer(("127.0.0.1", 8090), H).serve_forever()
`;
