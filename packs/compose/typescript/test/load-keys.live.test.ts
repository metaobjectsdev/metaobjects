// `loadKeys` run for real when MO_COMPOSE_LIVE=1 (the `estate` lane), on the pilot project: its apps are shell
// scripts that know nothing of a key store, in a small public image with curl. The store is a made-up one on the
// project's own network, which writes down every request; no real store and no real key is used. The project has
// a name of its own and is removed when it ends.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { LIVE, dockerEnv, liveProject, removeKept } from "./golden.js";
import { keyedPilot } from "./keyed-pilot.js";

const IMAGE = "curlimages/curl:8.11.1";
const STORE_IMAGE = "python:3.12-slim";
const PROJECT = "deploy/docker/production/pilot/pilot-01";
const NAME = liveProject("keys");
const LAMP = `a "b" $HOME 100% 'c' \\n é`;
const HORN = "made-up-horn-value";
const LOCAL = "made-up-local-value";
const SECRET = "made-up-store-secret";

const root = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-compose-live-keys-"));
const dir = join(root, PROJECT);
const outside = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-compose-live-keys-store-"));
const FILE = join(outside, "keys.env");

const STORE = `import http.server, json, time
KEYS = {"BOARD_LAMP": ${JSON.stringify(LAMP)}, "HORN": "${HORN}", "SOMEONE_ELSES": "not-for-pilot"}
class H(http.server.BaseHTTPRequestHandler):
    def say(self, status, body):
        self.send_response(status); self.end_headers(); self.wfile.write(json.dumps(body).encode())
    def do_POST(self):
        login = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        good = login == {"clientId": "pilot", "clientSecret": "${SECRET}"}
        self.say(200 if good else 401, {"accessToken": "a-pass"} if good else {"message": "no"})
    def do_GET(self):
        name = self.path.split("?")[0].rsplit("/", 1)[1]
        if open("/store/mode").read().strip() == "slow": time.sleep(30)
        open("/store/asked", "a").write(name + "\\n")
        if self.headers["Authorization"] != "Bearer a-pass": return self.say(401, {})
        if name not in KEYS: return self.say(404, {"message": "Secret with name '%s' not found" % name})
        self.say(200, {"secret": {"secretKey": name, "secretValue": KEYS[name]}})
    def log_message(self, *a): pass
http.server.ThreadingHTTPServer(("", 8090), H).serve_forever()
`;
const APP = `env > /tmp/env
echo "started $1"
[ "$1" != log ] || exit 7
trap 'echo work finished; exit 0' TERM
while :; do sleep 0.2; done
`;

const run = (cmd: string, args: string[], extra: NodeJS.ProcessEnv = {}) => {
  const r = spawnSync(cmd, args, {
    cwd: dir,
    encoding: "utf8",
    maxBuffer: 1 << 26,
    env: { ...dockerEnv(), COMPOSE_PROJECT_NAME: NAME, COMPOSE_FILE: "compose.yaml:test-override.yaml", KEYS_VAULT_CLIENT_ID: "pilot", KEYS_VAULT_CLIENT_SECRET: SECRET, ...extra },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
const docker = (...args: string[]): string => {
  const r = run("docker", args);
  if (r.status !== 0) throw new Error(`docker ${args.join(" ")} failed (${r.status}):\n${r.out}`);
  return r.out.trim();
};
const git = (...args: string[]) => run("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args]);
const mode = (word: string): void => writeFileSync(join(outside, "mode"), word);
const envOf = (service: string): Record<string, string> =>
  Object.fromEntries(docker("compose", "exec", "-T", service, "cat", "/tmp/env").split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));

/** Writes the project as `meta gen` would, with a public image where the estate names one that no registry has, and commits it. */
async function release(message: string, options: Parameters<typeof keyedPilot>[0]): Promise<void> {
  for (const [path, content] of await keyedPilot(options)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content.replaceAll(/registry\.pilotage\.example\/pilot\/(board|log|gauge):3\.0\.0/g, IMAGE));
  }
  const app = `user: "${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}"\n    volumes: ["./app.sh:/app/app.sh:ro"]`;
  writeFileSync(join(dir, "app.sh"), APP);
  writeFileSync(
    join(dir, "test-override.yaml"),
    `services:
  board:
    ${app}
  board-worker:
    ${app}
  log:
    ${app}
  gauge:
    command: ["sleep", "600"]
    entrypoint: []
    ports: !override []
  vault:
    image: ${STORE_IMAGE}
    user: "${process.getuid?.() ?? 0}"
    command: ["python3", "/store/store.py"]
    volumes: ["${outside}:/store"]
    stop_grace_period: 0s
`,
  );
  git("add", "-A");
  expect(git("commit", "-qm", message).status).toBe(0);
}

beforeAll(async () => {
  if (!LIVE) return;
  writeFileSync(join(outside, "store.py"), STORE);
  writeFileSync(join(outside, "asked"), "");
  writeFileSync(FILE, `# the local store\nBOARD_LAMP=${LOCAL}\nHORN='${LOCAL} two'\nSOMEONE_ELSES=not-for-pilot\n`);
  chmodSync(FILE, 0o600);
  mode("well");
  mkdirSync(dir, { recursive: true });
  run("git", ["init", "-q", root]);
  await release("one", {});
  docker("compose", "up", "-d", "vault");
}, 300_000);
afterAll(() => {
  if (LIVE) {
    run("docker", ["compose", "down", "--volumes", "--remove-orphans", "--timeout", "1"]);
    removeKept(NAME);
  }
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
}, 60_000);
const live = test.skipIf(!LIVE);

live("without the store's login nothing is deployed, and the message names its variable", () => {
  const r = run("bash", ["deploy.sh"], { KEYS_VAULT_CLIENT_SECRET: undefined });
  expect(r.status).not.toBe(0);
  expect(r.out).toContain('secret "KEYS_VAULT_CLIENT_SECRET"');
  expect(docker("compose", "ps", "--all", "--services")).not.toContain("board");
}, 60_000);

live("each process gets the app's own keys and no other, and none of what opens the store", () => {
  const r = run("bash", ["deploy.sh"]);
  expect({ status: r.status, out: r.status === 0 ? "" : r.out }).toEqual({ status: 0, out: "" });
  for (const service of ["board", "board-worker"]) {
    const given = envOf(service);
    expect({ LAMP: given["LAMP"], HORN: given["HORN"] }).toEqual({ LAMP, HORN });
    expect(Object.keys(given).filter((n) => /^(KEYS_|mo_)/.test(n))).toEqual([]);
  }
  expect([...new Set(readFileSync(join(outside, "asked"), "utf8").trim().split("\n"))].sort()).toEqual(["BOARD_LAMP", "HORN"]);
}, 120_000);

live("a stop reaches the app itself, and a job's exit code comes back", () => {
  expect(run("bash", ["control.sh", "stop", "board-worker"]).status).toBe(0);
  expect(docker("compose", "logs", "--no-log-prefix", "board-worker")).toEndWith("work finished");
  expect(run("bash", ["control.sh", "start", "board-worker"]).status).toBe(0);
  const job = run("docker", ["compose", "run", "--rm", "--no-deps", "-T", "log"]);
  expect(job.status).toBe(7);
  expect(job.out).toContain("started log");
}, 120_000);

live("a silent store stops the start, naming the setting", () => {
  mode("slow");
  const job = run("docker", ["compose", "run", "--rm", "--no-deps", "-T", "log"]);
  mode("well");
  expect(job.status).toBe(1);
  expect(job.out).toMatch(/start: pilot::Pilot\.log cannot start: store "vault" did not answer within 10 seconds when asked for .*HORN/);
  expect(job.out).not.toContain("started log");
}, 60_000);

live("a release whose required key is in no store does not start, and the last good one runs again with its keys", async () => {
  await release("two", { more: { SIREN: { key: "BOARD_SIREN" } } });
  const r = run("bash", ["deploy.sh"]);
  expect(r.status).not.toBe(0);
  expect(r.out).toMatch(/cannot start: .*SIREN.* is not in store "vault"/);
  expect(r.out).toContain("rolled back");
  expect(envOf("board")["LAMP"]).toBe(LAMP);
}, 180_000);

live("another store is one line in the settings, and a file others can read is refused", async () => {
  await release("three", { adopted: "local", file: FILE });
  const r = run("bash", ["deploy.sh"], { KEYS_VAULT_CLIENT_ID: undefined, KEYS_VAULT_CLIENT_SECRET: undefined });
  expect({ status: r.status, out: r.status === 0 ? "" : r.out }).toEqual({ status: 0, out: "" });
  expect(envOf("board")).toMatchObject({ LAMP: LOCAL, HORN: `${LOCAL} two` });
  chmodSync(FILE, 0o644);
  const job = run("docker", ["compose", "run", "--rm", "--no-deps", "-T", "log"]);
  chmodSync(FILE, 0o600);
  expect(job.status).toBe(1);
  expect(job.out).toContain("can be read or changed by others than its owner");
}, 180_000);

live("no value and no login is in what Docker keeps, shows or logs", () => {
  const ids = docker("compose", "ps", "--all", "--quiet").split("\n");
  const shown = [
    docker("inspect", ...ids),
    docker("compose", "logs", "--no-color"),
    docker("compose", "config"),
    docker("volume", "inspect", ...docker("volume", "ls", "--quiet", "--filter", `label=dev.metaobjects.release-of=${NAME}`).split("\n")),
    ...["board", "board-worker"].map((s) => docker("compose", "exec", "-T", s, "sh", "-c", "cat /proc/[0-9]*/cmdline | tr '\\0' ' '")),
  ].join("\n");
  expect(shown).toContain("started web");
  for (const value of [LAMP, JSON.stringify(LAMP).slice(1, -1), HORN, LOCAL, SECRET, "a-pass"]) expect(shown).not.toContain(value);
}, 60_000);
