// control.sh run for real when MO_SYSTEMD_LIVE=1 (the `estate` lane), against the throwaway container
// of host.ts and never against this machine: every word, one process by name, a stop that waits for
// work and one that cuts it off, and a stop that outlives a reboot, which is a restart of the container.
// A pause has a file of its own, pause-live.test.ts.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { LIGHT, SWEEP, buoy } from "./buoy.js";
import { LIVE } from "./golden.js";
import { ok, run, type Result } from "./host.js";

const { container, script, control, inHost, active, reboot, pastTheMinute, up, down } = buoy("control");
beforeAll(async () => {
  if (LIVE) await up();
}, 300_000);
afterAll(down);

const live = test.skipIf(!LIVE);

const STAYS = 'It stays stopped, also after a reboot, until "start" or the next deploy.';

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
  for (const args of [[], ["hold"], ["pause", "worker"], ["resume", "worker"], ["stop", "web", "worker"], ["status", "--follow"], ["stop", "nobody"], ["stop", "$(touch /srv/buoy/x)"], ["stop", "web; touch /srv/buoy/x"], ["stop", "*"]]) {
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
  await pastTheMinute();
  expect(inHost("wc -c < /srv/buoy/swept")).toBe(runs);

  expect(control("light", "start").status).toBe(0);
  expect(control("light", "stop").status).toBe(0);
  ok(script("light", "deploy.sh"));
  expect(control("light", "status").status).toBe(0);
  expect(control("sweep", "start").status).toBe(0);
  expect(active(`${SWEEP}.timer`)).toBe("active");
}, 360_000);
