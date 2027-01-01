// An app's own scripts around its migration, and a rollback that refuses when the database has moved on: the files the
// settings add, the values they refuse, and the generated host.sh run for real with a stand-in for systemd, whose
// "database" is a file. service-settings-live.test.ts runs the same on a real systemd.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { ERR_SYSTEMD_SETTING, SystemdError, systemdTree } from "../src/index.js";
import { LIVE } from "./golden.js";
import { SETTINGS, YAML, lighthouse, settingsFrom } from "./lighthouse.js";

type Values = Record<string, unknown>;
/** The estate with more settings on the api, on both its hosts, or on the image tiles. */
async function tree(api: Values, tiles: Values = {}): Promise<Map<string, string>> {
  const s = JSON.parse(SETTINGS) as { environments: Record<string, { apps: Record<string, Values> }> };
  for (const environment of Object.values(s.environments)) Object.assign(environment.apps["lighthouse::Beacon.api"]!, api);
  Object.assign(s.environments["Production"]!.apps["lighthouse::Beacon.tiles"]!, tiles);
  return new Map((await systemdTree(await lighthouse(YAML), await settingsFrom(JSON.stringify(s)), "ab".repeat(32))).map((f) => [f.path, f.content]));
}
async function refused(api: Values): Promise<string> {
  try {
    await tree(api);
  } catch (e) {
    if (!(e instanceof SystemdError)) throw e;
    expect(e.code).toBe(ERR_SYSTEMD_SETTING);
    return e.message;
  }
  throw new Error("nothing was refused");
}
const SCRIPTS = { beforeMigrate: "ops/close.sh ops/drain.sh", afterMigrate: "ops/open.sh" };
const LISTS = { appliedMigrations: "python3 dist/applied.py", knownMigrations: "ls migrations" };
const SYSTEM = "deploy/host/production/beacon/beacon-01/api";
const TILES = "deploy/host/production/beacon/beacon-01/tiles";
const USER = "deploy/host/development/beacon/workstation/api";
const all = await tree({ ...SCRIPTS, ...LISTS }, { ...SCRIPTS, ...LISTS });
const without = await tree({});
const scratch: string[] = [];
const temp = (name: string): string => {
  const dir = mkdtempSync(join(process.env["DEV_SCRATCH"] ?? tmpdir(), `pack-systemd-${name}-`));
  scratch.push(dir);
  return dir;
};
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

describe("the files", () => {
  test("an app that sets none of them, or empties them, gets the same files byte for byte", async () => {
    const emptied = await tree({ beforeMigrate: "", afterMigrate: "", appliedMigrations: "", knownMigrations: "" });
    expect([...emptied]).toEqual([...without]);
    expect([...without.keys()].filter((p) => /before-migrate|after-migrate|-migrations@|migrate\.steps/.test(p))).toEqual([]);
    for (const [path, text] of without) if (path.endsWith("host.sh")) expect(text).not.toMatch(/may_go_back|run_scripts/);
  });

  test("a script runs as the app does, and not with what only the migration reads", () => {
    const unit = all.get(`${SYSTEM}/release/units/beacon-production-api-before-migrate-2@.service`)!;
    expect(unit).toContain('\nExecStart=/bin/sh -c "exec ./ops/drain.sh"\n');
    expect(unit).toContain("\nUser=beacon\n");
    expect(unit).toContain("\nWorkingDirectory=/opt/apps/beacon-production-api/releases/%i\n");
    expect(unit).not.toContain("migrate.env");
    const own = (text: string): string[] => text.split("\n").filter((l) => /^(User|Environment|EnvironmentFile|LoadCredential)=/.test(l)).map((l) => l.replace("/releases/%i/", "/current/"));
    expect(own(unit)).toEqual(own(without.get(`${SYSTEM}/release/units/beacon-production-api.service`)!));
    expect(all.get(`${SYSTEM}/release/migrate.steps`)!.split("\n").filter((l) => l !== "" && !l.startsWith("#"))).toEqual([
      "before beacon-production-api-before-migrate-1 ops/close.sh",
      "before beacon-production-api-before-migrate-2 ops/drain.sh",
      "after beacon-production-api-after-migrate-1 ops/open.sh",
    ]);
  });

  test("an image runs them inside itself, and nothing docker prints is taken for a change", () => {
    expect(all.get(`${TILES}/release/units/beacon-production-tiles-after-migrate-1@.service`)).toMatch(/--entrypoint \/bin\/sh \$\{RELEASE_IMAGE\} -c "exec \.\/ops\/open\.sh"/);
    const applied = all.get(`${TILES}/release/units/beacon-production-tiles-applied-migrations@.service`)!;
    expect(applied).toContain("\nStandardOutput=file:/opt/apps/beacon-production-tiles/releases/%i/.release/migrations.applied\n");
    for (const which of ["applied", "known"]) expect(all.get(`${TILES}/release/units/beacon-production-tiles-${which}-migrations@.service`)).toContain("\nStandardError=journal\n");
    expect(applied.match(/docker rm --force \S+ >\/dev\/null"$/gm)).toHaveLength(2);
    expect(applied).not.toMatch(/env docker rm/);
  });

  test("the app's guide has the order, and what stops a rollback", () => {
    const readme = all.get(`${SYSTEM}/README.md`)!;
    expect(readme).toContain("runs `ops/close.sh`, then runs `ops/drain.sh`, then runs `python3 dist/migrate.py` in the new release, then runs `ops/open.sh`.");
    expect(readme).toContain("### When the database has moved on");
    expect(readme).toContain("| 3 | `ops/open.sh` | after the migration |");
  });

  test.each([
    [{ beforeMigrate: "ops/close.sh --now" }, '"--now" is not the path of a script'],
    [{ beforeMigrate: "../close.sh" }, "is not the path of a script"],
    [{ afterMigrate: "/bin/true" }, "is not the path of a script"],
    [{ afterMigrate: "ops/$(id).sh" }, "is not the path of a script"],
    [{ afterMigrate: "a.sh a.sh" }, "names a.sh twice"],
    [{ beforeMigrate: 3 }, "give scripts of your repository"],
    [{ migrate: undefined, beforeMigrate: "a.sh" }, "it needs migrate beside it"],
    [{ knownMigrations: "ls migrations" }, "it needs appliedMigrations beside it"],
    [{ appliedMigrations: "list" }, "it needs knownMigrations beside it"],
  ] as const)("%j is refused", async (values, message) => {
    expect(await refused(values)).toContain(message);
  });

  const has = (tool: string): boolean => spawnSync(tool, ["--version"]).status === 0;
  test.skipIf(!has("shellcheck") && !LIVE)("shellcheck passes host.sh with either half and with both", async () => {
    const dir = temp("steps");
    const files = [all, await tree(SCRIPTS), await tree(LISTS)].map((t, i) => {
      writeFileSync(join(dir, `${i}.sh`), t.get(`${SYSTEM}/host.sh`)!);
      return join(dir, `${i}.sh`);
    });
    expect(spawnSync("shellcheck", ["--severity=style", ...files], { encoding: "utf8" }).stdout).toBe("");
  }, 60_000);

  test.skipIf(!has("systemd-analyze") && !LIVE)("systemd reads every unit without a word", () => {
    const dir = temp("units");
    for (const target of ["basic", "sysinit", "network-online"]) writeFileSync(join(dir, `${target}.target`), "[Unit]\nDescription=stand-in\n");
    const units = [...all].filter(([p]) => p.includes("/beacon-01/") && p.includes("@.service")).map(([path, text]) => {
      const at = join(dir, basename(path).replace("@.", "@0123abc."));
      writeFileSync(at, text);
      return at;
    });
    expect(units).toHaveLength(12);
    const r = spawnSync("systemd-analyze", ["--man=no", "verify", ...units], { encoding: "utf8", env: { PATH: process.env["PATH"], HOME: dir, SYSTEMD_UNIT_PATH: dir } });
    expect(r.stderr).toBe("");
  }, 60_000);
});

// ── the host's half, with a stand-in for systemd ──

const NAME = "beacon-development-api";
const STUBS: Readonly<Record<string, string>> = {
  systemctl: `#!/usr/bin/env bash
app="$HOME/apps/${NAME}"
sha="\${*: -1}"; sha="\${sha##*@}"; sha="\${sha%.service}"
case "$*" in
  *" start "*-known-migrations@*) cat "$app/releases/$sha/changes" > "$app/releases/$sha/.release/migrations.known" ;;
  *" start "*-applied-migrations@*) [ -z "$NO_DATABASE" ] || exit 1; cat "$HOME/database" > "$app/releases/$sha/.release/migrations.applied" ;;
  *" start "*-migrate@*) echo migrate >> "$HOME/ran"; [ "$FAILS" != migrate ] || exit 1; sort -u "$app/releases/$sha/changes" "$HOME/database" -o "$HOME/database" ;;
  *" start "*@*) unit="\${*: -1}"; unit="\${unit%@*}"; echo "\${unit#${NAME}-}" >> "$HOME/ran"; [ "$FAILS" != "\${unit#${NAME}-}" ] || exit 1 ;;
  *MainPID*) echo 42 ;;
  *is-active*) [ "$(basename "$(readlink "$app/current")")" != "$BAD" ] || exit 3 ;;
esac
`,
  journalctl: "#!/usr/bin/env bash\necho a private value\n",
  sleep: "#!/usr/bin/env bash\n",
};

interface Run { readonly status: number | null; readonly out: string }
async function site(first: Values = { ...SCRIPTS, ...LISTS }) {
  const home = temp("moved");
  const app = join(home, "apps", NAME);
  for (const dir of ["bin", `apps/${NAME}/releases`, "apps/beacon-development-db"]) mkdirSync(join(home, dir), { recursive: true });
  for (const [tool, text] of Object.entries(STUBS)) writeFileSync(join(home, "bin", tool), text, { mode: 0o755 });
  writeFileSync(join(home, "apps/beacon-development-db/backup.sh"), "");
  writeFileSync(join(app, "app.env"), "DB_PASSWORD=x\n");
  writeFileSync(join(home, "database"), "");
  writeFileSync(join(home, "host.sh"), (await tree(first)).get(`${USER}/host.sh`)!);
  const host = (args: readonly string[], env: Record<string, string> = {}): Run => {
    writeFileSync(join(home, "ran"), "");
    const r = spawnSync("bash", ["-c", 'exec bash "$@" 2>&1', "bash", join(home, "host.sh"), ...args], {
      encoding: "utf8",
      env: { PATH: `${join(home, "bin")}:${process.env.PATH ?? ""}`, HOME: home, XDG_RUNTIME_DIR: home, BAD: "", FAILS: "", NO_DATABASE: "", ...env },
    });
    return { status: r.status, out: r.stdout };
  };
  /** Copies a release that knows these changes to the host and activates it, as deploy.sh does. */
  const deploy = async (sha: string, changes: readonly string[], env: Record<string, string> = {}, settings = first, mode = 0o755): Promise<Run> => {
    const staging = join(app, "releases", `.incoming-${sha}`);
    for (const [path, text] of await tree(settings)) {
      if (!path.startsWith(`${USER}/release/`)) continue;
      const at = join(staging, ".release", path.slice(`${USER}/release/`.length));
      mkdirSync(dirname(at), { recursive: true });
      writeFileSync(at, text);
    }
    mkdirSync(join(staging, "ops"));
    for (const script of ["close", "drain", "open"]) {
      writeFileSync(join(staging, `ops/${script}.sh`), "");
      chmodSync(join(staging, `ops/${script}.sh`), mode);
    }
    writeFileSync(join(staging, "changes"), changes.map((c) => `${c}\n`).join(""));
    writeFileSync(join(staging, ".release/health"), `${NAME}.service 2 -\n`);
    writeFileSync(join(staging, ".release/release.env"), `RELEASE_VERSION=${sha}\n`);
    Bun.sleepSync(1100); // the releases are ordered by the second they were deployed in
    return host(["activate", sha, staging], env);
  };
  const files = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => !f.isDirectory()).map((f) => join(f.parentPath, f.name)).sort();
  return {
    deploy,
    host,
    back: (wanted = "", env: Record<string, string> = {}): Run => host(["rollback", wanted, ""], env),
    running: () => (existsSync(join(app, "current")) ? basename(readlinkSync(join(app, "current"))) : ""),
    ran: () => readFileSync(join(home, "ran"), "utf8").split("\n").filter((l) => l !== ""),
    database: (...changes: string[]) => writeFileSync(join(home, "database"), changes.map((c) => `${c}\n`).join("")),
    applied: () => readFileSync(join(home, "database"), "utf8").split("\n").filter((l) => l !== ""),
    /** The units and the links, with what they say: what a refusal must not change. */
    installed: () => [...files(join(home, ".config/systemd/user")).map((f) => `${f} ${readFileSync(f, "utf8")}`), readlinkSync(join(app, "current")), ...files(app).filter((f) => !f.endsWith("migrations.applied"))],
  };
}
const lastLine = (out: string): string | undefined => out.split("\n").findLast((l) => l !== "");
const ORDER = ["before-migrate-1", "before-migrate-2", "migrate", "after-migrate-1"];

// host.sh refuses user units to root.
const RUNS = spawnSync("flock", ["--version"]).status === 0 && process.getuid?.() !== 0;
const onHost = (name: string, body: () => Promise<void>): void => void test.if(RUNS)(name, body, 40_000);

describe("the host's half", () => {
  onHost("the scripts run in the declared order, around the migration", async () => {
    const s = await site();
    expect((await s.deploy("one", ["a"])).status).toBe(0);
    expect(s.ran()).toEqual(ORDER);
  });

  onHost("a first release runs them on a host that has no directory for units yet", async () => {
    const s = await site(SCRIPTS);
    expect((await s.deploy("one", ["a"])).status).toBe(0);
    expect(s.ran()).toEqual(ORDER);
  });

  onHost("one before that fails stops the deployment, names itself, and leaves the database alone", async () => {
    const s = await site();
    await s.deploy("one", ["a"]);
    const r = await s.deploy("two", ["a", "b"], { FAILS: "before-migrate-2" });
    expect([r.status, s.running(), s.applied(), s.ran()]).toEqual([1, "one", ["a"], ORDER.slice(0, 2)]);
    expect(r.out).toContain("ops/drain.sh FAILED, so the deployment stopped. These ran before it: ops/close.sh. The migration did not run");
    expect(r.out).toContain("The running release (one) was not touched.");
    expect(r.out).not.toContain("a private value");
  });

  onHost("one after that fails says the database has been changed", async () => {
    const s = await site();
    await s.deploy("one", ["a"]);
    const r = await s.deploy("two", ["a", "b"], { FAILS: "after-migrate-1" });
    expect([r.status, s.running(), s.applied()]).toEqual([1, "one", ["a", "b"]]);
    expect(r.out).toContain("ops/open.sh FAILED, so the deployment stopped. THE DATABASE HAS BEEN CHANGED");
    expect(r.out).toContain("The running release (one) was not touched, and it now runs on the changed database.");
    expect(r.out).not.toContain("a private value");
    expect((await s.deploy("two", ["a", "b"])).status).toBe(0);
  });

  onHost("a migration that fails says the scripts before it have run, and a first release has none to leave running", async () => {
    const s = await site();
    expect((await s.deploy("one", ["a"], { FAILS: "migrate" })).out).toContain("as the failed migration left it, and the scripts before it have run.");
    expect((await s.deploy("one", ["a"], { FAILS: "after-migrate-1" })).out).toContain("The running release (none) was not touched. Mend");
  });

  onHost("a script that may not be run stops before anything", async () => {
    const s = await site();
    const r = await s.deploy("one", ["a"], {}, undefined, 0o644);
    expect([r.status, s.ran()]).toEqual([1, []]);
    expect(r.out).toContain("git add --chmod=+x ops/close.sh");
  });

  onHost("with no change in between going back works, and after one it changes nothing and names it", async () => {
    const s = await site();
    await s.deploy("one", ["a"]);
    await s.deploy("two", ["a"]);
    expect([s.back().status, s.running()]).toEqual([0, "one"]);
    await s.deploy("three", ["a", "b", "c"]);
    const then = s.installed();
    const r = s.back();
    expect([r.status, s.running()]).toEqual([1, "three"]);
    expect(r.out).toContain("the database has moved on. Release one (commit one) does not know these changes:\n  b\n  c\n");
    expect(r.out).toContain("bash deploy.sh one");
    expect(r.out).toContain("nothing was changed");
    expect(s.installed()).toEqual(then);
    // With the backup from before put back, the same words go back.
    s.database("a");
    expect([s.back().status, s.running()]).toEqual([0, "one"]);
  });

  onHost("a release that is not healthy is not replaced by one the database has left behind", async () => {
    const s = await site();
    await s.deploy("one", ["a"]);
    const r = await s.deploy("two", ["a", "b"], { BAD: "two" });
    expect([r.status, s.running()]).toEqual([1, "two"]);
    expect(lastLine(r.out)).toBe(`${NAME}: THE APP STAYS DOWN: release two failed its start, and deploy.sh does not go back past a database change. Mend the fault, commit, and run: bash deploy.sh`);
    const same = await s.deploy("three", ["a", "b"], {});
    expect([same.status, s.running()]).toEqual([0, "three"]);
    const failed = await s.deploy("four", ["a", "b"], { BAD: "four" });
    expect([failed.status, s.running()]).toEqual([1, "three"]);
  });

  onHost("a failed start ends by saying the app stays down when it cannot be told what the older release knows", async () => {
    const s = await site();
    await s.deploy("one", ["a"]);
    const r = await s.deploy("two", ["a"], { BAD: "two", NO_DATABASE: "1" });
    expect([r.status, s.running()]).toEqual([1, "two"]);
    expect(lastLine(r.out)).toBe(`${NAME}: THE APP STAYS DOWN: release two failed its start, and it could not be told whether release one knows every database change, so deploy.sh did not go back. Mend the fault, commit, and run: bash deploy.sh`);
  });

  onHost("the release from before the settings knows what the database had then", async () => {
    const s = await site();
    s.database("a");
    await s.deploy("old", [], {}, {});
    await s.deploy("new", ["a"]);
    expect([s.back().status, s.running()]).toEqual([0, "old"]);
    // The old release cannot ask the database, so the one that is gone to does.
    expect([s.back("new").status, s.running()]).toEqual([0, "new"]);
    await s.deploy("newer", ["a", "b"]);
    const r = s.back("old");
    expect([r.status, s.running()]).toEqual([1, "newer"]);
    expect(r.out).toContain("Release old (commit old) does not know these changes:\n  b\n");
  });

  onHost("when it cannot be told, nothing goes back", async () => {
    const s = await site();
    await s.deploy("old", [], {}, {});
    const first = await s.deploy("one", ["a"], { NO_DATABASE: "1" });
    expect(first.status).toBe(0);
    expect(first.out).toContain("what release old knows cannot be told");
    await s.deploy("two", ["a"]);
    for (const r of [s.back("", { NO_DATABASE: "1" }), s.back("old")]) {
      expect(r.status).toBe(1);
      expect(r.out).toContain("cannot be told, for the reason above");
    }
    s.database();
    expect(s.back().out).toContain("prints none, and release one (commit one) knows some");
    s.database("a", "password = x");
    const odd = s.back();
    expect(odd.out).toContain("something else than one name a line");
    expect(odd.out).not.toContain("password");
    expect(s.running()).toBe("two");
  });
});
