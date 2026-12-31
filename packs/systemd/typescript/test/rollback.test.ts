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
  *" restart "*) [ ${current} != "$CUT" ] || kill -KILL "$PPID" ;;
  *MainPID*) echo 42 ;;
  *is-active*) case " $BAD " in *" "${current}" "*) exit 3 ;; esac ;;
esac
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
  const host = (args: readonly string[], bad = "", cut = "") => {
    const r = spawnSync("bash", [HOST, ...args], {
      encoding: "utf8",
      env: { PATH: `${join(home, "bin")}:${process.env.PATH ?? ""}`, HOME: home, XDG_RUNTIME_DIR: home, BAD: bad, CUT: cut },
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  return {
    host,
    running: () => (existsSync(join(app, "current")) ? basename(readlinkSync(join(app, "current"))) : ""),
    rollback: (wanted = "", bad = "") => host(["rollback", wanted, ""], bad),
    deploy: (sha: string, bad = "", cut = "") => {
      const release = join(app, "releases", `.incoming-${sha}`, ".release");
      mkdirSync(join(release, "units"), { recursive: true });
      writeFileSync(join(release, "units", `${NAME}.service`), "[Service]\n[Install]\n");
      writeFileSync(join(release, "health"), `${NAME}.service 2 -\n`);
      writeFileSync(join(release, "release.env"), `RELEASE_VERSION=${sha}\n`);
      // Each deployment is a second later than the last, as the releases are ordered by it.
      Bun.sleepSync(1100);
      return host(["activate", sha, join(app, "releases", `.incoming-${sha}`)], bad, cut);
    },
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
