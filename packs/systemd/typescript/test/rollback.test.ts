// The golden host.sh of a user-scope app runs for real over several releases in a temporary home, with a
// stand-in for systemd first on PATH: a service is active unless the release that is current is told to fail.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { GOLDEN } from "./golden.js";

const HOST = join(GOLDEN, "deploy/host/development/beacon/workstation/api/host.sh");
const NAME = "beacon-development-api";
const current = `"$(basename "$(readlink "$HOME/apps/${NAME}/current")")"`;
const STUBS: Readonly<Record<string, string>> = {
  systemctl: `#!/usr/bin/env bash
case "$*" in
  *" start "*-migrate@*) [ "\${*: -1}" != "$UNMIGRATED" ] || exit 1 ;;
  *" restart "*) [ ${current} != "$CUT" ] || kill -KILL "$PPID" ;;
  *MainPID*) echo 42 ;;
  *is-active*) case " $BAD " in *" "${current}" "*) exit 3 ;; esac ;;
esac
`,
  // An image is missing from the host, and cannot be fetched, when GONE names it.
  docker: `#!/usr/bin/env bash
case " $GONE " in *" \${*: -1} "*) exit 1 ;; esac
`,
  journalctl: "#!/usr/bin/env bash\n",
  sleep: "#!/usr/bin/env bash\n",
};

const staged: string[] = [];
afterAll(() => {
  for (const dir of staged) rmSync(dir, { recursive: true, force: true });
});

function site() {
  const home = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-systemd-rollback-"));
  staged.push(home);
  const app = join(home, "apps", NAME);
  mkdirSync(join(home, "bin"), { recursive: true });
  mkdirSync(join(app, "releases"), { recursive: true });
  for (const [tool, text] of Object.entries(STUBS)) writeFileSync(join(home, "bin", tool), text, { mode: 0o755 });
  const backup = join(home, "apps", "beacon-development-db");
  mkdirSync(backup);
  writeFileSync(join(backup, "backup.sh"), "");
  const variables = (text: string) => writeFileSync(join(app, "app.env"), text);
  variables("DB_PASSWORD=x\n");
  const paused = join(app, "paused");
  const host = (args: readonly string[], bad = "", cut = "", gone = "", unmigrated = "") => {
    const r = spawnSync("bash", [HOST, ...args], {
      encoding: "utf8",
      env: { PATH: `${join(home, "bin")}:${process.env.PATH ?? ""}`, HOME: home, XDG_RUNTIME_DIR: home, BAD: bad, CUT: cut, GONE: gone, UNMIGRATED: unmigrated },
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  /** Copies a release to the host and activates it, as deploy.sh does. */
  const copy = (sha: string, { bad = "", cut = "", image = "", migrationFails = false } = {}) => {
    const release = join(app, "releases", `.incoming-${sha}`, ".release");
    mkdirSync(join(release, "units"), { recursive: true });
    writeFileSync(join(release, "units", `${NAME}.service`), "[Service]\n[Install]\n");
    writeFileSync(join(release, "units", `${NAME}-sweep.timer`), "[Timer]\n[Install]\n");
    if (migrationFails) writeFileSync(join(release, "units", `${NAME}-migrate@.service`), "[Service]\n");
    writeFileSync(join(release, "health"), `${NAME}.service 2 -\n`);
    writeFileSync(join(release, "release.env"), `RELEASE_VERSION=${sha}\n${image && `RELEASE_IMAGE=${image}\n`}`);
    // Each deployment is a second later than the last, as the releases are ordered by it.
    Bun.sleepSync(1100);
    return host(["activate", sha, join(app, "releases", `.incoming-${sha}`)], bad, cut, "", migrationFails ? `${NAME}-migrate@${sha}.service` : "");
  };
  return {
    host,
    copy,
    variables,
    /** What control.sh pause leaves behind: the units it holds, or with none its end. */
    pause: (...units: string[]) => (units.length === 0 ? rmSync(paused) : writeFileSync(paused, `2026-01-01T00:00:00Z ops\n${units.join("\n")}\n`)),
    /** A file where the account's units go, so that no release can be installed. */
    block: () => {
      rmSync(join(home, ".config"), { recursive: true });
      writeFileSync(join(home, ".config"), "");
    },
    unblock: () => rmSync(join(home, ".config")),
    running: () => (existsSync(join(app, "current")) ? basename(readlinkSync(join(app, "current"))) : ""),
    rollback: (wanted = "", bad = "", gone = "") => host(["rollback", wanted, ""], bad, "", gone),
    deploy: (sha: string, bad = "", cut = "") => copy(sha, { bad, cut }),
  };
}

// host.sh refuses user units to root.
const RUNS = spawnSync("flock", ["--version"]).status === 0 && process.getuid?.() !== 0;

test.if(RUNS)("after a deploy that was cut off, the newest good release is started, and the cut one is not taken for good", () => {
  const s = site();
  s.deploy("one");
  s.deploy("two");
  s.deploy("three", "", "three");
  expect(s.running()).toBe("three");
  expect(s.rollback().status).toBe(0);
  expect(s.running()).toBe("two");
  s.deploy("four", "", "four");
  s.deploy("five");
  expect(s.rollback().status).toBe(0);
  expect(s.running()).toBe("two");
}, 30_000);

test.if(RUNS)("good, bad, back, bad again, and back twice: what a rollback left is not chosen", () => {
  const s = site();
  s.deploy("one");
  const only = s.rollback();
  expect([only.status, s.running()]).toEqual([1, "one"]);
  s.deploy("two");
  s.deploy("three");
  s.rollback();
  expect(s.running()).toBe("two");
  expect(s.deploy("four", "four").status).toBe(1);
  expect(s.running()).toBe("two");
  s.rollback();
  expect(s.running()).toBe("one");
  const none = s.rollback();
  expect([none.status, s.running()]).toEqual([1, "one"]);
  expect(none.out).toContain("nothing was changed");
}, 30_000);

test.if(RUNS)("a way back that fails leaves neither release to be chosen, and the one that ran can be named", () => {
  const s = site();
  s.deploy("one");
  s.deploy("two");
  const failed = s.rollback("", "one");
  expect([failed.status, failed.out.includes("THE ROLLBACK FAILED")]).toEqual([1, true]);
  const none = s.rollback();
  expect([none.status, s.running()]).toEqual([1, "one"]);
  expect(s.rollback("two").status).toBe(0);
  expect(s.running()).toBe("two");
}, 30_000);

const SERVICE = `${NAME}.service`;

test.if(RUNS)("a release deployed during a pause is not gone back to, until a deploy has checked it", () => {
  const s = site();
  s.deploy("one");
  s.pause(SERVICE);
  const unchecked = s.deploy("two", "two");
  expect(unchecked.status).toBe(0);
  expect(unchecked.out).toContain(`a pause holds ${SERVICE}, so it was not checked`);
  s.pause();
  const failed = s.deploy("three", "two three");
  expect([failed.status, s.running()]).toEqual([1, "one"]);
  expect(failed.out).toContain("rolling back to one");
  expect(s.rollback().status).toBe(1);

  // Resumed and deployed once more, it is good.
  s.pause(SERVICE);
  s.deploy("four");
  s.pause();
  expect(s.host(["activate", "four", "-"]).status).toBe(0);
  s.deploy("five", "five");
  expect(s.running()).toBe("four");
}, 40_000);

test.if(RUNS)("with only an unchecked release before it, a release that fails goes back to none", () => {
  const s = site();
  s.pause(SERVICE);
  s.deploy("one");
  s.pause();
  const failed = s.deploy("two", "two");
  expect([failed.status, s.running()]).toEqual([1, "two"]);
  expect(failed.out).toContain("there is nothing to go back to");
  expect(s.host(["activate", "two", "-"], "two").status).toBe(1);
}, 40_000);

test.if(RUNS)("a held timer, which nothing checks, does not keep a release from being good", () => {
  const s = site();
  s.pause(`${NAME}-sweep.timer`);
  s.deploy("one");
  s.deploy("two", "two");
  expect(s.running()).toBe("one");
}, 40_000);

test.if(RUNS)("going back or deploying again during a pause keeps the mark a release had, and gives none", () => {
  const s = site();
  s.deploy("one");
  s.deploy("two");
  s.pause(SERVICE);
  const back = s.rollback();
  expect([back.status, s.running()]).toEqual([0, "one"]);
  expect(back.out).not.toContain("passed its health checks");
  expect(s.host(["activate", "one", "-"]).status).toBe(0);
  // The one it left, copied to the host again: still kept, still left.
  expect(s.deploy("two").out).toContain("not kept as good");
  expect(s.host(["kept"]).out).toMatch(/^two /m);
  s.deploy("three", "three");
  // The good one, copied to the host again, is still good.
  s.deploy("one");
  s.pause();
  s.deploy("four", "four");
  expect(s.running()).toBe("one");
}, 40_000);

test.if(RUNS)("a try that stops before anything changed marks nothing, and the next one starts the right release", () => {
  const s = site();
  for (const sha of ["one", "two", "three"]) s.deploy(sha);
  s.block();
  const stopped = s.rollback();
  expect([stopped.status, s.running()]).toEqual([1, "three"]);
  expect(stopped.out).toContain("nothing was changed");
  s.unblock();
  s.rollback();
  expect(s.running()).toBe("two");
}, 40_000);

for (const held of [[], [SERVICE]]) {
  test.if(RUNS)(`a good release copied again whose migration fails is never gone back to${held.length ? ", during a pause" : ""}`, () => {
    const s = site();
    s.deploy("one");
    s.deploy("two");
    if (held.length) s.pause(...held);
    expect(s.copy("one", { migrationFails: true }).status).toBe(1);
    expect([s.rollback().status, s.running()]).toEqual([1, "two"]);
    expect([s.rollback("one").status, s.running()]).toEqual([1, "two"]);
  }, 30_000);
}

test.if(RUNS)("a release that fails does not go back to a copy whose migration failed", () => {
  const s = site();
  s.deploy("one");
  s.pause(SERVICE);
  s.deploy("two");
  s.pause();
  s.copy("one", { migrationFails: true });
  const failed = s.deploy("three", "three");
  expect([failed.status, s.running()]).toEqual([1, "three"]);
  expect(failed.out).toContain("there is nothing to go back to");
}, 30_000);

for (const [image, back] of [["app@sha256:a", "one"], ["app@sha256:b", "two"]] as const) {
  test.if(RUNS)(`copied again during a pause as ${image}, a good release of app@sha256:a leaves ${back} as the way back`, () => {
    const s = site();
    s.copy("one", { image: "app@sha256:a" });
    s.copy("two", { image: "app@sha256:c" });
    s.pause(SERVICE);
    s.copy("one", { image });
    s.pause();
    s.deploy("three", "three");
    expect(s.running()).toBe(back);
  }, 30_000);
}

test.if(RUNS)("with a variable missing, going back changes nothing, and the next try starts the right release", () => {
  const s = site();
  for (const sha of ["one", "two", "three"]) s.deploy(sha);
  s.variables("");
  const stopped = s.rollback();
  expect([stopped.status, s.running()]).toEqual([1, "three"]);
  expect(stopped.out).toContain("does not set DB_PASSWORD");
  expect(stopped.out).toContain("nothing was changed");
  s.variables("DB_PASSWORD=x\n");
  expect([s.rollback().status, s.running()]).toEqual([0, "two"]);
}, 30_000);

test.if(RUNS)("with an image that cannot be fetched, going back changes nothing, and the next try starts the right release", () => {
  const s = site();
  for (const sha of ["one", "two", "three"]) s.copy(sha, { image: `app:${sha}` });
  const stopped = s.rollback("", "", "app:two");
  expect([stopped.status, s.running()]).toEqual([1, "three"]);
  expect(stopped.out).toContain("cannot be fetched");
  expect(stopped.out).toContain("nothing was changed");
  expect([s.rollback().status, s.running()]).toEqual([0, "two"]);
}, 30_000);
