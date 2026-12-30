// What the tests of the sending step share: a project whose settings name a snapshot server, its
// generated files in a git checkout, and stand-ins for the commands that would reach outside.
// `curl` is the real one wherever it is asked for this machine. The four packs that write a
// deploy script run the same checks over theirs.
import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { READER_ENVIRONMENT, READER_KEYS_AXI, STORE_KEY_READER, readableKey, type SecretReader } from "../src/secret-reader.js";

export const TOKEN = "s3nd.the~snapshot+token/42==";
export const TOKEN_KEY = "SNAPSHOT_TOKEN";

export const READERS = [READER_ENVIRONMENT, READER_KEYS_AXI] as const;

/** The settings with a snapshot server at `address`, its token in a store of its own that `reader` reads. */
export function namingServer(settingsJson: string, address: string, reader: SecretReader = READER_ENVIRONMENT): string {
  const settings = JSON.parse(settingsJson) as { secrets?: { stores?: object } };
  return JSON.stringify({
    ...settings,
    secrets: { ...settings.secrets, stores: { ...settings.secrets?.stores, snapshots: { product: "infisical", project: "release-tools", env: "prod", ...(reader === READER_ENVIRONMENT ? {} : { [STORE_KEY_READER]: reader }) } } },
    snapshotServer: { address, key: TOKEN_KEY, store: "snapshots" },
  });
}

/** What the machine that deploys has in its environment for `reader`: the token, or nothing. */
export const holding = (reader: SecretReader, token: string = TOKEN): Readonly<Record<string, string>> => (reader === READER_ENVIRONMENT ? { [TOKEN_KEY]: token } : {});

/** Logs a call with its arguments on one line, then does `then`. */
export const logged = (name: string, then = ""): string => `#!/usr/bin/env bash\necho "${name} $*" | tr "\\n" " " >> "$STUB_LOG"; echo >> "$STUB_LOG"\n${then}\n`;

const REAL_CURL = Bun.which("curl") ?? "curl";
const STAND_INS: Readonly<Record<string, string>> = {
  meta: logged(
    "meta",
    `[ -z "\${STUB_META_SLEEP:-}" ] || sleep "$STUB_META_SLEEP"
if [ -n "\${STUB_META_ERROR:-}" ]; then echo "$STUB_META_ERROR" >&2; exit 1; fi
echo "in $PWD" >> "$STUB_LOG"
while [ "$#" -gt 1 ] && [ "$1" != --out ]; do shift; done
echo '{"snapshot":true}' > "$2"`,
  ),
  // Gives every name asked for a value: the token's own, or the one the test sets.
  "keys-axi": logged(
    "keys-axi",
    `[ -z "\${STUB_KEYS_FAIL:-}" ] || { echo "no such identity"; exit 4; }
[ "$1" = run ] || exit 0
names=()
while [ "$#" -gt 0 ] && [ "$1" != -- ]; do
  if [ "$1" = --only ]; then shift; while [ "$#" -gt 0 ] && [ "$1" != -- ]; do names+=("$1"); shift; done; else shift; fi
done
shift
for n in "\${names[@]}"; do
  if [ "$n" = ${TOKEN_KEY} ]; then export "$n=$STUB_TOKEN"; else export "$n=value-of-$n"; fi
done
exec "$@"`,
  ),
  curl: logged("curl", `case "\${!#}" in http://127.0.0.1:*) exec ${REAL_CURL} "$@" ;; esac`),
};

/** How long one script may run, in seconds: less than any test that runs one is given. */
const RUN_SECONDS = 25;
setDefaultTimeout(30_000);

// Each script runs in a session of its own. Killing its process group would miss what `timeout`
// starts, which makes a group of its own; the session holds both.
const sessions = new Set<number>();
// A killed process that is only waiting to be reaped (state Z) is not running.
const inSession = (sid: number): string[] => spawnSync("ps", ["-s", String(sid), "-o", "stat="], { encoding: "utf8" }).stdout.split("\n").filter((l) => l !== "" && !l.startsWith("Z"));

/** Kills whatever a script left running, and returns how many processes that was. */
export function endSession(sid: number): number {
  const left = inSession(sid).length;
  for (let i = 0; i < 100 && inSession(sid).length > 0; i++) {
    spawnSync("pkill", ["-KILL", "-s", String(sid)]);
    Bun.sleepSync(20);
  }
  if (inSession(sid).length > 0) throw new Error(`processes of session ${sid} outlive a kill`);
  sessions.delete(sid);
  void tellWatcher(`-sid ${sid}`);
  return left;
}

const SCRATCH = process.env.DEV_SCRATCH ?? tmpdir();
const FOLDER = "pack-sending-";
const OWNER = "owner.pid";

// The hooks below never run when this process is killed. Its watcher does the same work then: a
// shell in a session of its own that reads the sessions and folders in use from a pipe only this
// process holds. The pipe closes when this process ends, however it ends.
const WATCHER = `declare -A sids dirs
while read -r what value; do
  case "$what" in
    +sid) sids[$value]=1 ;;
    -sid) unset "sids[$value]" ;;
    +dir) dirs[$value]=1 ;;
    -dir) unset "dirs[$value]" ;;
  esac
done
for sid in "\${!sids[@]}"; do
  for _ in {1..100}; do pkill -KILL -s "$sid" || break; sleep 0.02; done
done
for dir in "\${!dirs[@]}"; do rm -rf -- "$dir"; done`;

const startWatcher = () => {
  const p = Bun.spawn(["bash", "-c", WATCHER], { stdin: "pipe", stdout: "ignore", stderr: "ignore", detached: true });
  p.unref();
  return p;
};
let watcher: ReturnType<typeof startWatcher> | undefined;
async function tellWatcher(line: string): Promise<void> {
  watcher ??= startWatcher();
  watcher.stdin.write(`${line}\n`);
  await watcher.stdin.flush();
}

const running = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
};

/** Removes the folders of test processes that are gone, for when the watcher was killed too. */
function removeAbandoned(): void {
  for (const name of readdirSync(SCRATCH)) {
    if (!name.startsWith(FOLDER)) continue;
    let pid: number;
    try {
      pid = Number(readFileSync(join(SCRATCH, name, OWNER), "utf8"));
    } catch {
      continue; // it names no owner, or its own test process has just removed it
    }
    if (Number.isInteger(pid) && pid > 0 && !running(pid)) rmSync(join(SCRATCH, name), { recursive: true, force: true });
  }
}

const staged: string[] = [];
let swept = false;
// A test that timed out never came back from its script: end it before its folder goes.
afterEach(() => {
  for (const sid of [...sessions]) endSession(sid);
});
afterAll(() => {
  for (const dir of staged.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
    void tellWatcher(`-dir ${dir}`);
  }
});

export interface Result {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** Each call of a stand-in, as it was given. */
  readonly calls: string[];
}

export interface Checkout {
  /** The project's directory, its generated files under `out/`. */
  readonly project: string;
  readonly commit: string;
  git(...args: string[]): string;
  run(script: string, args?: readonly string[], env?: Readonly<Record<string, string>>, seconds?: number): Promise<Result>;
}

/** The files committed in a checkout, with the stand-ins first on PATH. */
export function checkout(files: ReadonlyMap<string, string>, stubs: Readonly<Record<string, string>> = {}): Checkout {
  if (!swept) removeAbandoned();
  swept = true;
  const home = mkdtempSync(join(SCRATCH, FOLDER));
  writeFileSync(join(home, OWNER), String(process.pid));
  staged.push(home);
  void tellWatcher(`+dir ${home}`);
  const project = join(home, "project");
  const bin = join(home, "bin");
  mkdirSync(bin);
  for (const [name, text] of Object.entries({ ...STAND_INS, ...stubs })) writeFileSync(join(bin, name), text, { mode: 0o755 });
  for (const [path, text] of files) {
    mkdirSync(dirname(join(project, "out", path)), { recursive: true });
    writeFileSync(join(project, "out", path), text);
  }
  const git = (...args: string[]): string =>
    spawnSync("git", ["-C", project, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).stdout.trim();
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "the release");
  git("tag", "v1.2.3");
  const log = join(home, "log");
  return {
    project,
    commit: git("rev-parse", "HEAD"),
    git,
    // Not spawnSync: the server that answers is in this process.
    async run(script, args = [], env = {}, seconds = RUN_SECONDS) {
      rmSync(log, { force: true });
      // The script starts once the watcher knows its session, and not at all without this process.
      const p = Bun.spawn(["bash", "-c", 'read -r && exec bash "$@" </dev/null', "start", join(project, "out", script), ...args], {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        detached: true,
        env: { PATH: `${bin}:${process.env["PATH"]}`, HOME: home, STUB_LOG: log, STUB_TOKEN: TOKEN, REPO: project, ...env },
      });
      sessions.add(p.pid);
      await tellWatcher(`+sid ${p.pid}`);
      p.stdin.write("\n");
      void p.stdin.end();
      let late = false;
      const limit = setTimeout(() => ((late = true), endSession(p.pid)), seconds * 1000);
      const [stdout, stderr, status] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]).finally(() => clearTimeout(limit));
      if (late) throw new Error(`${script} still ran after ${seconds} seconds and was killed: ${stderr}`);
      if (endSession(p.pid) > 0) throw new Error(`${script} ended and left a process running`);
      return { status, stdout, stderr, calls: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [] };
    },
  };
}

export interface Received {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | null;
  readonly contentType: string | null;
  readonly body: string;
}

export interface SnapshotServer {
  readonly address: string;
  readonly received: Received[];
  stop(): void;
}

/** A server on this machine that answers each request with `answer`. */
export function snapshotServer(answer: (n: number) => Response | Promise<Response> = () => new Response(null, { status: 204 })): SnapshotServer {
  const received: Received[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      received.push({
        method: req.method,
        path: new URL(req.url).pathname,
        authorization: req.headers.get("authorization"),
        contentType: req.headers.get("content-type"),
        body: await req.text(),
      });
      return answer(received.length);
    },
  });
  return { address: `http://127.0.0.1:${server.port}/snapshots`, received, stop: () => void server.stop(true) };
}

/** An address nothing listens on: a port that was just given back. */
export function closedAddress(): string {
  const server = snapshotServer();
  server.stop();
  return server.address;
}

/** The token is in nothing printed and in no command's arguments. */
export function keptToken(r: Result): void {
  expect(`${r.stdout}${r.stderr}${r.calls.join("\n")}`).not.toContain(TOKEN);
}

/** One line on stderr that says what was not sent, and that nothing else failed. */
export function warnings(r: Result): string[] {
  return r.stderr.split("\n").filter((l) => l.startsWith("warning: the metadata snapshot of "));
}

export interface Placement {
  /** The files the pack writes for its estate under these settings, by path. */
  render(settingsJson: string): Promise<ReadonlyMap<string, string>>;
  readonly settings: string;
  /** The deploy script that is run, and what it is given. */
  readonly script: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  /** Stand-ins for the commands the deployment itself runs. */
  readonly stubs: Readonly<Record<string, string>>;
  /** What makes the deployment itself fail, and the exit status it fails with. */
  readonly failing: { readonly env: Readonly<Record<string, string>>; readonly status: number };
  /** The start of a call the deployment makes before anything is sent. */
  readonly deploys: string;
  /** The system, organization and environment `meta` is told. */
  readonly names: { readonly system: string; readonly organization: string; readonly environment: string };
}

/** The checks every pack's deploy script passes when the settings name a server. */
export function checkPlacement(p: Placement): void {
  const run = async (address: string, env: Readonly<Record<string, string>> = {}, reader: SecretReader = READER_ENVIRONMENT): Promise<{ r: Result; repo: Checkout }> => {
    const repo = checkout(await p.render(namingServer(p.settings, address, reader)), p.stubs);
    return { r: await repo.run(p.script, p.args, { ...p.env, ...holding(reader), ...env }), repo };
  };

  test.each(READERS)("the snapshot is sent once, last, from the project's directory, its token read from %s", async (reader) => {
    const server = snapshotServer();
    try {
      const { r, repo } = await run(server.address, {}, reader);
      expect(`${r.stdout}${r.stderr}`).not.toMatch(/warning:|FAIL/);
      expect(r.status).toBe(0);
      expect(server.received).toEqual([
        { method: "POST", path: "/snapshots", authorization: `Bearer ${TOKEN}`, contentType: "application/json", body: '{"snapshot":true}\n' },
      ]);
      const last = r.calls.slice(reader === READER_KEYS_AXI ? -4 : -3);
      const [meta, at] = last;
      expect(meta).toStartWith(`meta metadata-snapshot --application ${p.names.system} --environment ${p.names.environment} --out `);
      expect(meta!.trimEnd()).toEndWith(` --organization ${p.names.organization} --commit ${repo.commit} --build-version 1.2.3`);
      expect(at).toBe(`in ${repo.project}`);
      if (reader === READER_KEYS_AXI) expect(last[2]).toStartWith(`keys-axi run --project release-tools --env prod --only ${TOKEN_KEY} -- bash -c`);
      expect(last.at(-1)).toStartWith("curl -q --config - ");
      expect(r.calls.slice(0, -last.length).some((c) => c.startsWith(p.deploys))).toBe(true);
      expect(r.stdout.trimEnd().split("\n").at(-1)).toBe(`sent the metadata snapshot of ${p.names.system} in ${p.names.environment} to ${server.address}`);
      keptToken(r);
    } finally {
      server.stop();
    }
  }, 30_000);

  test("a server that is down is a warning, and the script succeeds", async () => {
    const address = closedAddress();
    const { r } = await run(address);
    expect(r.status).toBe(0);
    expect(warnings(r)).toEqual([
      `warning: the metadata snapshot of ${p.names.system} in ${p.names.environment} was not sent to ${address}: the server could not be reached (curl exit status 7), tried 3 times. The deployment itself succeeded.`,
    ]);
    keptToken(r);
  }, 30_000);

  test("a deployment that fails keeps its exit status, and sends nothing", async () => {
    const server = snapshotServer();
    try {
      const { r } = await run(server.address, p.failing.env);
      expect(r.status).toBe(p.failing.status);
      expect(server.received).toEqual([]);
      expect(r.calls.filter((c) => c.startsWith("meta "))).toEqual([]);
      expect(warnings(r)).toEqual([]);
    } finally {
      server.stop();
    }
  }, 30_000);

  test("by default no script asks for a tool that is not public, and no name a script sets is one a key may have", async () => {
    const settings = JSON.parse(namingServer(p.settings, "https://snapshots.example.com/in")) as { secrets: { stores: Record<string, Record<string, string>> } };
    for (const store of Object.values(settings.secrets.stores)) delete store[STORE_KEY_READER];
    for (const [path, text] of await p.render(JSON.stringify(settings))) {
      expect({ path, asks: /keys[-_]axi/i.test(text) }).toEqual({ path, asks: false });
      // A key of a name one of these assigns would be overwritten before it is read. Left out: what
      // the test models name themselves, and what a script sets for one command from a value it has read.
      if (!/\/(deploy|doctor|provision|sync-secrets|wrangler)\.sh$/.test(path)) continue;
      const set = [...text.matchAll(/(?:^|[;(\s])([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]!).filter((n) => !/_IMAGE$|^SITE_URL$|^ON_ERROR_STOP$|^REDISCLI_AUTH$|^CLOUDFLARE_API_TOKEN$/.test(n));
      expect({ path, free: set.filter((key) => readableKey({ reader: READER_ENVIRONMENT, key })) }).toEqual({ path, free: [] });
    }
  });

  test("only the deploy scripts and what describes them differ from a project that names no server", async () => {
    const without = await p.render(p.settings);
    const named = await p.render(namingServer(p.settings, "https://snapshots.example.com/in"));
    expect([...named.keys()]).toEqual([...without.keys()]);
    const changed = [...named].filter(([path, text]) => text !== without.get(path)).map(([path]) => path);
    expect(changed.filter((path) => !/\/(deploy\.sh|README\.md|SKILL\.md)$/.test(path))).toEqual([]);
    const scripts = [...named.keys()].filter((path) => path.endsWith("/deploy.sh"));
    expect(changed.filter((path) => path.endsWith("/deploy.sh"))).toEqual(scripts);
    for (const path of scripts) {
      expect(without.get(path)).not.toContain("snapshot");
      // The last command of the script, or of each environment's branch.
      const text = named.get(path)!;
      const ends = [...text.matchAll(/^ +(.*)\n +;;$/gm)].map((m) => m[1]!).filter((l) => l.includes("send_snapshot"));
      const branches = [...text.slice(text.lastIndexOf('\ncase "$ENVIRONMENT" in')).matchAll(/^ {4};;$/gm)].length;
      if (text.trimEnd().endsWith("\nesac")) expect(ends.length).toBe(branches);
      else expect(text.trimEnd().replace(/\n\}\n\nmain .*$/, "").split("\n").at(-1)).toMatch(/^ *send_snapshot .* \|\| true$/);
    }
  });

  test.skipIf(Bun.which("shellcheck") === null)("ShellCheck finds nothing in the scripts that send", async () => {
    for (const reader of READERS) {
      const files = await p.render(namingServer(p.settings, "https://snapshots.example.com/in", reader));
      const repo = checkout(files);
      const scripts = [...files.keys()].filter((f) => f.endsWith("/deploy.sh")).map((f) => join(repo.project, "out", f));
      const r = spawnSync("shellcheck", ["--shell=bash", "--severity=style", ...scripts], { encoding: "utf8" });
      expect(r.stdout).toBe("");
      expect(r.status).toBe(0);
    }
  }, 60_000);
}
