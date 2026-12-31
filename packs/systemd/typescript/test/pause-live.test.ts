// control.sh pause and resume run for real when MO_SYSTEMD_LIVE=1 (the `estate` lane), against a throwaway
// container (buoy.ts): what is not marked @pausable keeps answering, a deploy, a rollback and a reboot keep
// the pause, resume starts the current release, and a host that cannot hold one says so.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { LIGHT, SWEEP, buoy } from "./buoy.js";
import { LIVE } from "./golden.js";
import { ok, run } from "./host.js";

const { container, repo, note, git, script, control, inHost, active, reboot, pastTheMinute, release, up, down } = buoy("pause");
beforeAll(async () => {
  if (LIVE) await up();
}, 300_000);
afterAll(down);

const live = test.skipIf(!LIVE);

const PAUSED_SINCE = String.raw`since \d{4}-\d\d-\d\d \d\d:\d\d UTC by root`;
const units = (): string[] => [LIGHT, `${LIGHT}-worker`, `${SWEEP}.timer`].map(active);

/** Asks the web process every 100 ms, on the host, for as long as `during` runs. Returns how often it answered and how often not. */
async function asked(during: () => void | Promise<void>): Promise<{ ok: number; failed: number }> {
  inHost("rm -f /srv/buoy/asked /srv/buoy/enough");
  ok(run("docker", ["exec", "--detach", container, "bash", "-c", "until [ -e /srv/buoy/enough ]; do curl -s -o /dev/null -m 2 -w '%{http_code}\\n' http://127.0.0.1:8070/health >> /srv/buoy/asked; sleep 0.1; done; touch /srv/buoy/done"]));
  inHost("until [ -s /srv/buoy/asked ]; do sleep 0.1; done");
  await during();
  inHost("touch /srv/buoy/enough; until [ -e /srv/buoy/done ]; do sleep 0.1; done; rm /srv/buoy/done");
  const answers = inHost("cat /srv/buoy/asked").split("\n");
  const counted = { ok: answers.filter((a) => a === "200").length, failed: answers.filter((a) => a !== "200").length };
  note(`# meanwhile the web process was asked ${answers.length} times: ${counted.ok} answered 200, ${counted.failed} did not\n\n`);
  return counted;
}

live("pause holds the marked parts and only those: the web process keeps answering, and a run in hand is left to end", async () => {
  for (const app of ["light", "sweep"]) ok(script(app, "deploy.sh"));
  // Both apps run, and the job has a run in hand.
  expect(units()).toEqual(["active", "active", "active"]);
  inHost(`systemctl start --no-block ${SWEEP}.service; until systemctl show --property=ActiveState --value ${SWEEP}.service | grep -qx activating; do sleep 0.2; done; echo 2 > /srv/buoy/work`);
  const web = inHost(`systemctl show --property=MainPID --value ${LIGHT}`);
  const answers = await asked(() => {
    const light = control("light", "pause");
    expect(light.status).toBe(0);
    expect(light.out).toMatch(/worker +paused +finished its work in [234] s \(limit 5 s\)/);
    expect(light.out).toMatch(new RegExp(`Paused ${PAUSED_SINCE}\\. To continue: bash control\\.sh resume`));
    expect(light.out).not.toMatch(/^ {2}web /m);
    const sweep = control("sweep", "pause");
    expect(sweep.status).toBe(0);
    expect(sweep.out).toMatch(/run +paused +a run started .* UTC is still going/);
  });
  expect(answers.failed).toBe(0);
  expect(answers.ok).toBeGreaterThan(10);
  expect(inHost(`systemctl show --property=MainPID --value ${LIGHT}`)).toBe(web);
  expect(units()).toEqual(["active", "inactive", "inactive"]);
  expect(active(`${SWEEP}.service`)).toBe("activating");

  const status = control("light", "status");
  expect(status.status).toBe(0);
  expect(status.out).toMatch(/web +running .*health ok/);
  expect(status.out).toMatch(new RegExp(`worker +paused +${PAUSED_SINCE}`));
  const record = (): string => inHost(`cat /opt/apps/${LIGHT}/paused`);
  const before = record();
  expect(before.split("\n").slice(1)).toEqual([`${LIGHT}-worker.service`]);
  const again = control("light", "pause");
  expect(again.status).toBe(0);
  expect(again.out).toMatch(new RegExp(`already paused ${PAUSED_SINCE}`));
  expect(record()).toBe(before);
}, 90_000);

live("only resume ends a pause: start and restart leave what is held, and status tells of a part started by hand", () => {
  for (const word of ["start", "restart"]) {
    const one = control("light", word, "worker");
    expect(one.status).toBe(2);
    expect(one.out).toMatch(new RegExp(`worker is paused ${PAUSED_SINCE}: bash control.sh resume`));
    const all = control("light", word);
    expect(all.status).toBe(0);
    expect(all.out).toMatch(/worker +paused/);
    expect(control("sweep", word).status).toBe(2);
  }
  expect(units()).toEqual(["active", "inactive", "inactive"]);
  inHost(`systemctl start ${LIGHT}-worker`);
  const told = control("light", "status");
  expect(told.status).toBe(1);
  expect(told.out).toMatch(/worker +running +but the pause says stopped/);
  expect(control("light", "pause").status).toBe(0);
  inHost(`systemctl enable --quiet ${LIGHT}-worker`);
  expect(control("light", "status").status).toBe(1);
  expect(control("light", "pause").status).toBe(0);
  expect(control("light", "status").status).toBe(0);
}, 90_000);

live("a deploy, a rollback and a reboot keep the pause, and the schedule starts nothing", async () => {
  const runs = inHost("wc -c < /srv/buoy/swept");
  const first = git("rev-parse", "HEAD");
  const second = release("worker.py", (s) => s.replace('"worker is up"', '"worker two is up"'));
  for (const app of ["light", "sweep"]) {
    const r = script(app, "deploy.sh");
    expect(r.status).toBe(0);
    // The worker has a check and the schedule has none, so only the first release was not checked whole.
    expect(r.out.includes(`a pause holds ${LIGHT}-worker.service, so it was not checked`)).toBe(app === "light");
    expect(r.out).toMatch(new RegExp(`paused ${PAUSED_SINCE}: buoy-production-\\S+ left stopped`));
  }
  const current = (): string => inHost(`basename "$(readlink /opt/apps/${LIGHT}/current)"`);
  expect(current()).toBe(second);
  expect(units()).toEqual(["active", "inactive", "inactive"]);

  // A web process that cannot start: the deploy rolls back to the last release that was checked, from before the pause.
  release("web.py", (s) => `raise SystemExit("broken")\n${s}`);
  const failed = script("light", "deploy.sh");
  expect(failed.status).toBe(1);
  expect(failed.out).toContain(`rolled back: release ${first} is running again`);
  expect(current()).toBe(first);
  expect(units()).toEqual(["active", "inactive", "inactive"]);
  // And by hand, to a commit from before the pause.
  ok(script("light", "deploy.sh", first));
  expect(current()).toBe(first);
  expect(units()).toEqual(["active", "inactive", "inactive"]);
  ok(script("light", "deploy.sh", second));

  await reboot();
  expect(units()).toEqual(["active", "inactive", "inactive"]);
  for (const app of ["light", "sweep"]) expect(control(app, "status").status).toBe(0);
  await pastTheMinute();
  expect(inHost("wc -c < /srv/buoy/swept")).toBe(runs);
}, 300_000);

live("a release from before the mark holds what the pause recorded, and a new mark is held by the deploy that brings it", () => {
  const path = `deploy/host/production/buoy/beacon-01/light/release/pausable`;
  const marks = git("show", `HEAD:${path}`);
  release("web.py", (s) => s.replace('raise SystemExit("broken")\n', ""));
  git("rm", "--quiet", path);
  git("commit", "--quiet", "-m", "no mark");
  expect(ok(script("light", "deploy.sh"))).toContain(`${LIGHT}-worker.service left stopped`);
  expect(control("light", "status").status).toBe(0);
  expect(active(`${LIGHT}-worker`)).toBe("inactive");
  writeFileSync(join(repo, path), `${marks}\n${LIGHT}.service\n`);
  git("add", "-A");
  git("commit", "--quiet", "-m", "web marked too");
  ok(script("light", "deploy.sh"));
  expect(units()).toEqual(["inactive", "inactive", "inactive"]);
  writeFileSync(join(repo, path), `${marks}\n`);
  git("commit", "--quiet", "--all", "-m", "the worker alone");
  ok(script("light", "deploy.sh"));
  expect(units()).toEqual(["active", "inactive", "inactive"]);
}, 120_000);

live("resume starts the marked parts on the release that is current, and says so when one does not come up", async () => {
  release("worker.py", (s) => s.replace('"worker two is up"', '"worker three is up"'));
  ok(script("light", "deploy.sh"));
  expect(control("light", "logs", "worker").out).not.toContain("worker three is up");
  const answers = await asked(() => {
    const r = control("light", "resume");
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/worker +running/);
  });
  expect(answers.failed).toBe(0);
  expect(control("light", "logs", "worker").out).toContain("worker three is up");
  expect(control("light", "status").out).not.toContain("Paused");
  const none = control("light", "resume");
  expect(none.status).toBe(0);
  expect(none.out).toContain("not paused");

  const sweep = control("sweep", "resume");
  expect(sweep.status).toBe(0);
  expect(sweep.out).toMatch(/run +scheduled +next run/);
  expect(sweep.out).toContain(`To run run once now: systemctl start ${SWEEP}.service`);
  expect(units()).toEqual(["active", "active", "active"]);
  await reboot();
  expect(units()).toEqual(["active", "active", "active"]);

  expect(control("light", "pause").status).toBe(0);
  release("worker.py", (s) => `raise SystemExit(3)\n${s}`);
  ok(script("light", "deploy.sh"));
  const broken = control("light", "resume");
  expect(broken.status).toBe(1);
  expect(broken.out).toContain("was not healthy within");
}, 300_000);

live("a host that cannot record a pause stops nothing and says so, and with nothing marked pause holds nothing", () => {
  release("worker.py", (s) => s.replace("raise SystemExit(3)\n", ""));
  ok(script("light", "deploy.sh"));
  // A directory where the record goes: root may write anywhere, so a mode would not stop it.
  inHost(`mkdir /opt/apps/${LIGHT}/paused.new`);
  const r = control("light", "pause");
  expect(r.status).toBe(1);
  expect(r.out).toContain("cannot record the pause");
  expect(units().slice(0, 2)).toEqual(["active", "active"]);
  inHost(`rmdir /opt/apps/${LIGHT}/paused.new`);

  git("rm", "--quiet", "deploy/host/production/buoy/beacon-01/light/release/pausable");
  git("commit", "--quiet", "-m", "no mark");
  ok(script("light", "deploy.sh"));
  const nothing = control("light", "pause");
  expect(nothing.status).toBe(2);
  expect(nothing.out).toContain("Nothing here is marked @pausable, so pause holds nothing.");
  expect(units().slice(0, 2)).toEqual(["active", "active"]);
}, 120_000);
