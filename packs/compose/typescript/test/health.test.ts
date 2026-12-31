// deploy.sh's health checks, run with stand-ins for docker, curl and ssh first on PATH: what each
// service answers, how many copies of it run and when they started come from the environment.
import { afterAll, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOCKER_HOST_SH, healthySh } from "../src/health.js";

const DOCKER = `#!/usr/bin/env bash
case "$*" in
  "context inspect "*) echo "\${STUB_HOST:-unix:///var/run/docker.sock}" ;;
  "compose ps "*) for i in $(seq "\${STUB_COPIES:-1}"); do echo "\${@: -1}-$i"; done ;;
  "inspect "*)
    if [ "\${@: -1}" = "\${STUB_DOWN:-}" ]; then echo
    elif [ -n "\${STUB_RESTARTING:-}" ]; then echo "\${@: -1} $(date +%s%N)"
    else echo "\${@: -1} then"; fi ;;
  "port "*) printf '127.0.0.1:4%s\\n[::1]:5\\n' "\${2##*-}" ;;
  "compose logs "*) echo "the log of \${@: -1}" ;;
esac
`;
const CURL = `#!/usr/bin/env bash
echo "$*" >> "$STUB_LOG"
n=$(wc -l < "$STUB_LOG")
if [ "$n" -gt "\${STUB_BAD:-0}" ]; then printf 204; else printf '%s' "\${STUB_CODE:-503}"; [ "\${STUB_CODE:-}" != 000 ]; fi
`;
const SSH = `#!/usr/bin/env bash
echo "ssh $1 $2" >> "$STUB_LOG.ssh"
bash -c "$3"
`;

const staged: string[] = [];
afterAll(() => {
  for (const dir of staged) rmSync(dir, { recursive: true, force: true });
});

interface Result {
  readonly status: number | null;
  readonly stderr: string;
  readonly asked: string[];
  readonly ssh: string[];
}

function healthy(call: string, env: Record<string, string> = {}): Promise<Result> {
  const dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-compose-health-"));
  staged.push(dir);
  mkdirSync(join(dir, "bin"));
  for (const [name, text] of [["docker", DOCKER], ["curl", CURL], ["ssh", SSH]] as const) writeFileSync(join(dir, "bin", name), text, { mode: 0o755 });
  const log = join(dir, "log");
  const script = ["set -euo pipefail", "name=pilot", 'compose() { docker compose "$@"; }', ...DOCKER_HOST_SH, ...healthySh(5), call, ""].join("\n");
  const read = (f: string): string[] => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n") : []);
  return new Promise((done) => {
    const child = spawn("bash", ["-c", script], { env: { PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`, STUB_LOG: log, ...env }, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += String(d)));
    child.on("close", (status) => done({ status, stderr, asked: read(log), ssh: read(`${log}.ssh`) }));
  });
}

test("a page is asked until it answers 2xx, on the port Docker published", async () => {
  const r = await healthy("healthy board 1 10 8080 /health", { STUB_BAD: "2" });
  expect(r).toMatchObject({ status: 0, stderr: "" });
  expect(r.asked).toHaveLength(3);
  expect(r.asked[0]).toEndWith(" http://127.0.0.1:41/health");
});

test("a page that does not answer 2xx in time ends the script, which names the service and shows its log", async () => {
  const [wrong, none] = await Promise.all([
    healthy("healthy board 1 1 8080 /health", { STUB_BAD: "99" }),
    healthy("healthy board 1 1 8080 /health", { STUB_BAD: "99", STUB_CODE: "000" }),
  ]);
  expect(wrong).toMatchObject({ status: 1, stderr: "pilot: service board was not healthy within 1 seconds (GET /health on port 8080: 503)\nthe log of board\n" });
  expect(none.status).toBe(1);
  expect(none.stderr).toStartWith("pilot: service board was not healthy within 1 seconds (GET /health on port 8080: no answer)\n");
});

test("every copy is asked, and one too few is not healthy", async () => {
  const [both, short] = await Promise.all([
    healthy("healthy board 2 10 8080 /health", { STUB_COPIES: "2" }),
    healthy("healthy board 2 1 8080 /health", { STUB_COPIES: "1" }),
  ]);
  expect(both.status).toBe(0);
  expect(both.asked.map((l) => l.split(" ").at(-1))).toEqual(["http://127.0.0.1:41/health", "http://127.0.0.1:42/health"]);
  expect(short.status).toBe(1);
});

test("a copy that is not running is neither counted nor asked", async () => {
  const r = await healthy("healthy board 1 10 8080 /health", { STUB_COPIES: "2", STUB_DOWN: "board-1" });
  expect(r).toMatchObject({ status: 0, stderr: "" });
  expect(r.asked.map((l) => l.split(" ").at(-1))).toEqual(["http://127.0.0.1:42/health"]);
});

test("a process with no page has to stay up, so one that keeps restarting is named", async () => {
  const [steady, restarting] = await Promise.all([
    healthy("healthy board-worker 1 10 -"),
    healthy("healthy board-worker 1 6 -", { STUB_RESTARTING: "1" }),
  ]);
  expect(steady).toMatchObject({ status: 0, asked: [] });
  expect(restarting).toMatchObject({ status: 1, stderr: "pilot: service board-worker did not stay up for 5 seconds within 6 seconds\nthe log of board-worker\n" });
}, 20_000);

test("a Docker reached over ssh is asked there; one reached over TCP is refused before anything starts", async () => {
  const [ssh, tcp] = await Promise.all([
    healthy("healthy board 1 10 8080 '/a%20b?x=1&y'", { STUB_HOST: "ssh://ops@pilot-01" }),
    healthy("echo started >&2", { STUB_HOST: "tcp://pilot-01:2376" }),
  ]);
  expect(ssh.status).toBe(0);
  expect(ssh.ssh).toEqual(["ssh -n ssh://ops@pilot-01", "ssh -n ssh://ops@pilot-01"]);
  expect(ssh.asked[0]).toEndWith(" http://127.0.0.1:41/a%20b?x=1&y");
  expect(tcp).toMatchObject({ status: 1, stderr: "pilot: Docker is reached at tcp://pilot-01:2376, and nothing can ask a health page there: use DOCKER_HOST=ssh://<host>\n" });
});
