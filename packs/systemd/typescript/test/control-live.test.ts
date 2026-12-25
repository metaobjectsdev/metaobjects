// control.sh run for real when MO_SYSTEMD_LIVE=1 (the `estate` lane), against the throwaway container
// of host.ts and never against this machine: every word, one process by name, a stop that waits for
// work and one that cuts it off, and a stop that outlives a reboot, which is a restart of the container.
//
// The apps are this file's own small estate, because the golden one needs a database. Everything the
// scripts printed is appended to the file MO_CONTROL_TRANSCRIPT names, when it is set.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { systemdTree } from "../src/index.js";
import { LIVE } from "./golden.js";
import { hostUp, ok, run, startHost, type Result } from "./host.js";
import { YAML, lighthouse, settingsFrom } from "./lighthouse.js";

const container = `${process.env["MO_SYSTEMD_LIVE_PREFIX"] ?? `mo-systemd-live-${process.pid}`}-control`;
const scratch = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-systemd-control-"));
const repo = join(scratch, "repo");

// The lighthouse's places and environments, with a system of its own.
const ESTATE = `${YAML.slice(0, YAML.indexOf("    - system.software:"))}    - system.software:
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
const SETTINGS = JSON.stringify({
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
  "sweep.py": `import time
open("/srv/buoy/swept", "a").write("x")
print("sweeping", flush=True)
time.sleep(600)
`,
};

const viaSsh = (): NodeJS.ProcessEnv => ({ PATH: `${join(scratch, "bin")}:${process.env["PATH"]}`, HOME: scratch, TMPDIR: scratch });
const note = (text: string): void => {
  const file = process.env["MO_CONTROL_TRANSCRIPT"];
  if (file !== undefined) appendFileSync(file, text);
};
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

const LIGHT = "buoy-production-light";
const SWEEP = "buoy-production-sweep";
const STAYS = 'It stays stopped, also after a reboot, until "start" or the next deploy.';

beforeAll(async () => {
  if (!LIVE) return;
  // /opt is the container's own layer here, not a tmpfs: an app has to be there after the reboot.
  await startHost(container, scratch, []);
  inHost("mkdir /srv/buoy && echo 200 > /srv/buoy/health && echo 2 > /srv/buoy/work && chmod 777 /srv/buoy");
  const files = [...(await systemdTree(await lighthouse(ESTATE), await settingsFrom(SETTINGS), "ab".repeat(32))).map((f) => [f.path, f.content] as const), ...Object.entries(APP).map(([n, c]) => [`app/${n}`, c] as const)];
  for (const [path, content] of files) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  const git = (...args: string[]) => ok(run("git", ["-c", "user.name=test", "-c", "user.email=test@lighthouse.example", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-C", repo, ...args]));
  git("init", "--quiet");
  git("add", "-A");
  git("commit", "--quiet", "-m", "one");
  git("tag", "v1.0.0");
}, 300_000);

afterAll(() => {
  if (LIVE) run("docker", ["rm", "--force", "--volumes", container]);
  rmSync(scratch, { recursive: true, force: true });
});

const live = test.skipIf(!LIVE);

live("before a deploy there is nothing to start, and the script says so", () => {
  expect(inHost("command -v node bun meta || echo none")).toBe("none");
  for (const word of ["status", "start", "stop", "logs"]) {
    const r = control("light", word);
    expect({ word, status: r.status }).toEqual({ word, status: 1 });
    expect(r.out).toContain("deploy.sh");
  }
}, 60_000);

live("status and logs say what runs, and change nothing", () => {
  ok(script("light", "deploy.sh"));
  const snapshot = (): string =>
    inHost(`systemctl show --property=ActiveState,SubState,MainPID,NRestarts,InvocationID,UnitFileState,ActiveEnterTimestamp '${LIGHT}*'; find /opt /etc/systemd /srv -printf '%p %T@ %C@ %m %u\\n' | sort`);
  const before = snapshot();
  const status = control("light", "status");
  expect(status.status).toBe(0);
  expect(status.out).toMatch(/^buoy-production-light on beacon-01\n  web +running +since .* UTC  health ok\n  worker +running +since .* UTC\n  release +1\.0\.0 +deployed \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ  deployment \S+/);
  const one = control("light", "status", "worker");
  expect(one.status).toBe(0);
  expect(one.out).not.toContain("web");
  const logs = control("light", "logs");
  expect(logs.status).toBe(0);
  expect(logs.out).toContain("web is up");
  expect(logs.out).toContain("worker is up");
  expect(control("light", "logs", "web").out).not.toContain("worker is up");
  inHost("echo 503 > /srv/buoy/health");
  const unwell = control("light", "status");
  expect(unwell.status).toBe(1);
  expect(unwell.out).toContain("503");
  inHost("echo 200 > /srv/buoy/health");
  const files = (s: string): string => s.replaceAll(/^\/srv\/buoy\/health .*$/gm, "");
  expect(files(snapshot())).toBe(files(before));
}, 60_000);

live("stop and start keep the release and its record, and share one lock with deploy.sh", () => {
  const dir = `/opt/apps/${LIGHT}`;
  const release = (): string => inHost(`readlink ${dir}/current; cd ${dir}/current/.release && cat processes build-info.json release.env`);
  const before = release();
  expect(before).toContain('"version": "1.0.0"');
  expect(control("light", "stop").status).toBe(0);
  expect(control("light", "start").status).toBe(0);
  expect(release()).toBe(before);

  const held = (name: string, ...args: string[]): Result => {
    ok(run("docker", ["exec", "--detach", container, "flock", `${dir}/.lock`, "sleep", "30"]));
    inHost(`until ! flock -n ${dir}/.lock true; do sleep 0.1; done`);
    const r = script("light", name, ...args);
    inHost(`pkill -x sleep; until flock -n ${dir}/.lock true; do sleep 0.1; done`);
    return r;
  };
  for (const r of [held("control.sh", "stop"), held("deploy.sh")]) {
    expect(r.status).toBe(1);
    expect(r.out).toContain("at work");
  }
  expect(control("light", "status").status).toBe(0);
}, 90_000);

live("a wrong word, an unknown process and one that would be a command are refused", () => {
  for (const args of [[], ["pause"], ["stop", "web", "worker"], ["status", "--follow"], ["stop", "nobody"], ["stop", "$(touch /srv/buoy/x)"], ["stop", "web; touch /srv/buoy/x"], ["stop", "*"]]) {
    expect({ args, status: control("light", ...args).status }).toEqual({ args, status: 2 });
  }
  expect(inHost("test ! -e /srv/buoy/x && systemctl is-active buoy-production-light buoy-production-light-worker")).toBe("active\nactive");
}, 60_000);

live("one process by name: the other keeps running", () => {
  const webBefore = inHost(`systemctl show --property=MainPID --value ${LIGHT}`);
  const stopped = control("light", "stop", "worker");
  expect(stopped.status).toBe(0);
  expect(stopped.out).toMatch(/worker +stopped +finished its work in [234] s \(limit 5 s\)/);
  expect(control("light", "status").status).toBe(1);
  expect(control("light", "start", "worker").status).toBe(0);
  expect(control("light", "restart", "worker").status).toBe(0);
  expect(inHost(`systemctl show --property=MainPID --value ${LIGHT}`)).toBe(webBefore);
  expect(control("light", "restart").status).toBe(0);
  expect(inHost(`systemctl show --property=MainPID --value ${LIGHT}`)).not.toBe(webBefore);
}, 60_000);

live("work longer than the stated time is cut off, and stop says so", () => {
  inHost("echo 60 > /srv/buoy/work");
  const r = control("light", "stop", "worker");
  expect(r.out).toMatch(/worker +stopped +was cut off after [5-9] s \(limit 5 s\), before its work was finished/);
  inHost("echo 1 > /srv/buoy/work");
  expect(control("light", "start").status).toBe(0);
}, 60_000);

live("a stopped app and a stopped job stay stopped after a reboot, until start or the next deploy", async () => {
  ok(script("sweep", "deploy.sh"));
  expect(control("sweep", "status").status).toBe(0);
  // What runs comes back by itself.
  await reboot();
  expect(control("light", "status").status).toBe(0);
  expect(active(`${SWEEP}.timer`)).toBe("active");
  // The job's timer starts it within the minute; stop ends that run and the timer.
  for (let i = 0; active(`${SWEEP}.service`) !== "activating" && active(`${SWEEP}.service`) !== "active"; i++) {
    if (i === 80) throw new Error("the timer never started the job");
    await Bun.sleep(1000);
  }
  expect(control("sweep", "logs").out).toContain("sweeping");
  const runs = inHost("wc -c < /srv/buoy/swept");

  for (const app of ["light", "sweep"]) {
    const r = control(app, "stop");
    expect(r.status).toBe(0);
    expect(r.out).toContain(STAYS);
  }
  await reboot();
  for (const app of ["light", "sweep"]) expect(control(app, "status").status).toBe(1);
  expect([LIGHT, `${LIGHT}-worker`, `${SWEEP}.timer`, `${SWEEP}.service`].map(active)).toEqual(["inactive", "inactive", "inactive", "inactive"]);
  // A whole minute passes, in which the schedule would have started the job.
  await Bun.sleep(62_000);
  expect(inHost("wc -c < /srv/buoy/swept")).toBe(runs);

  expect(control("light", "start").status).toBe(0);
  expect(control("light", "stop").status).toBe(0);
  ok(script("light", "deploy.sh"));
  expect(control("light", "status").status).toBe(0);
  expect(control("sweep", "start").status).toBe(0);
  expect(active(`${SWEEP}.timer`)).toBe("active");
}, 360_000);
