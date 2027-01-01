// The small estate the live tests of control.sh deploy, on a throwaway container of its own (host.ts), and
// what they do to it. The golden estate will not do: it needs a database.
//
// Everything the scripts print is appended to the file MO_CONTROL_TRANSCRIPT names, with the test's name on
// its end, when it is set.
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { systemdTree } from "../src/index.js";
import { hostUp, ok, run, startHost, type Result } from "./host.js";
import { YAML, lighthouse, settingsFrom } from "./lighthouse.js";

// The lighthouse's places and environments, with a system of its own.
export const ESTATE = `${YAML.slice(0, YAML.indexOf("    - system.software:"))}    - system.software:
        name: Buoy
        owner: Lighthouse
        children:
          - app.service:
              name: light
              children:
                - build.command:
                    command: cp -r app dist
                - runtime.process:
                    name: web
                    command: exec python3 -u dist/web.py
                    port: 8070
                    healthPath: /health
                    healthTimeoutSeconds: 5
                    drainSeconds: 5
                - runtime.process:
                    name: worker
                    command: exec python3 -u dist/worker.py
                    drainSeconds: 5
                    restart: onFailure
                    pausable: true
          - app.job:
              name: sweep
              schedule: "* * * * *"
              children:
                - build.command:
                    command: cp -r app dist
                - runtime.process:
                    name: run
                    command: exec python3 -u dist/sweep.py
                    drainSeconds: 5
                    pausable: true
    - object.value:
        name: Lamp
        children:
          - field.string:
              name: name
    - deployment.system:
        name: buoy-production
        system: Buoy
        environment: Production
        locations:
          - Coast.North
`;
export const SETTINGS = JSON.stringify({
  targets: { "beacon-01": { platform: "host", host: "deploy@beacon-01.lighthouse.example", scope: "system", installRoot: "/opt/apps", country: "NL" } },
  placement: [{ purpose: "production", location: "Coast.North", target: "beacon-01" }],
  platforms: { host: { emitter: "systemd" } },
  environments: { Production: { apps: { "lighthouse::Buoy.light": { user: "beacon" }, "lighthouse::Buoy.sweep": { user: "beacon" } } } },
});
// /srv/buoy holds what a test changes: the health answer, and how long the work in hand takes.
const APP: Record<string, string> = {
  "web.py": `import http.server
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(int(open("/srv/buoy/health").read()))
        self.end_headers()
    def log_message(self, *a): pass
print("web is up", flush=True)
http.server.HTTPServer(("127.0.0.1", 8070), H).serve_forever()
`,
  "worker.py": `import signal, sys, time
def stop(*a):
    print("stop asked", flush=True)
    time.sleep(float(open("/srv/buoy/work").read()))
    print("work finished", flush=True)
    sys.exit(0)
signal.signal(signal.SIGTERM, stop)
print("worker is up", flush=True)
while True: signal.pause()
`,
  "check.py": `import os, pwd, sys
assert os.getuid() == pwd.getpwnam("beacon").pw_uid
assert sys.argv[1:] == ["$HOME", "100%"]
assert os.environ["LAMP"] == "a b"
assert os.environ["GREETING"] == 'say "hi" 100% $HOME'
assert os.environ["RELEASE_APP"] == "lighthouse::Buoy.light"
assert os.path.isfile("dist/worker.py")
assert sys.stdin.read() == ""
`,
  "sweep.py": `import time
open("/srv/buoy/swept", "a").write("x")
print("sweeping", flush=True)
time.sleep(600)
`,
};

export const LIGHT = "buoy-production-light";
export const SWEEP = "buoy-production-sweep";

/** The estate on a container of its own, which `up` starts and `down` removes. */
export function buoy(name: string, estate: string = ESTATE, settings: string = SETTINGS, files: Readonly<Record<string, string>> = {}, hostArgs: readonly string[] = []) {
  const container = `${process.env["MO_SYSTEMD_LIVE_PREFIX"] ?? `mo-systemd-live-${process.pid}`}-${name}`;
  const scratch = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), `pack-systemd-${name}-`));
  const repo = join(scratch, "repo");
  const app: Record<string, string> = { ...APP, ...files };
  const note = (text: string): void => {
    const file = process.env["MO_CONTROL_TRANSCRIPT"];
    if (file !== undefined) appendFileSync(`${file}.${name}`, text);
  };
  const git = (...args: string[]): string => ok(run("git", ["-c", "user.name=test", "-c", "user.email=test@lighthouse.example", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-C", repo, ...args]));
  const viaSsh = (): NodeJS.ProcessEnv => ({ PATH: `${join(scratch, "bin")}:${process.env["PATH"]}`, HOME: scratch, TMPDIR: scratch });
  function script(app: string, name: string, ...args: string[]): Result {
    const r = run("bash", [join(repo, `deploy/host/production/buoy/beacon-01/${app}/${name}`), ...args], { env: viaSsh() });
    note(`$ bash ${app}/${name} ${args.map((a) => (/^[\w-]+$/.test(a) ? a : `'${a}'`)).join(" ")}\n${r.out}[exit ${r.status}]\n\n`);
    return r;
  }
  const control = (app: string, ...args: string[]): Result => script(app, "control.sh", ...args);
  const inHost = (cmd: string): string => ok(run("docker", ["exec", "-i", container, "bash", "-c", cmd]));
  const active = (unit: string): string => run("docker", ["exec", container, "systemctl", "is-active", unit]).out.trim();
  async function reboot(): Promise<void> {
    ok(run("docker", ["restart", "--time", "20", container]));
    await hostUp(container);
    note("# the host was restarted\n\n");
  }
  /** Waits until the schedule, which is every minute, would have started the job. */
  const pastTheMinute = (): Promise<void> => Bun.sleep(63_000 - (Date.now() % 60_000));
  /** Commits a change of the app, or a new file of it, as the next release. */
  function release(file: string, change: (text: string) => string): string {
    app[file] = change(app[file] ?? "");
    writeFileSync(join(repo, "app", file), app[file]);
    git("add", "-A");
    git("commit", "--quiet", "-m", `a new ${file}`);
    return git("rev-parse", "HEAD");
  }

  async function up(): Promise<void> {
    // /opt is the container's own layer here, not a tmpfs: an app has to be there after the reboot.
    await startHost(container, scratch, hostArgs);
    inHost("mkdir /srv/buoy && echo 200 > /srv/buoy/health && echo 2 > /srv/buoy/work && chmod 777 /srv/buoy");
    const written = [...(await systemdTree(await lighthouse(estate), await settingsFrom(settings), "ab".repeat(32))).map((f) => [f.path, f.content] as const), ...Object.entries(app).map(([n, c]) => [`app/${n}`, c] as const)];
    for (const [path, content] of written) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      // A script of the app's own is committed as one that may be run.
      writeFileSync(join(repo, path), content, { mode: path.startsWith("app/") && path.endsWith(".sh") ? 0o755 : 0o644 });
    }
    git("init", "--quiet");
    git("add", "-A");
    git("commit", "--quiet", "-m", "one");
    git("tag", "v1.0.0");
  }
  function down(): void {
    run("docker", ["rm", "--force", "--volumes", container]);
    rmSync(scratch, { recursive: true, force: true });
  }
  return { container, repo, note, git, script, control, inHost, active, reboot, pastTheMinute, release, up, down };
}
