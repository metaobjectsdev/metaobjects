// The harbour project run for real, when MO_COMPOSE_LIVE=1 (the `estate` lane): provision.sh
// twice (the second run changes nothing), then each login and cache user is tried with its
// password, and the cache is restarted to show its users survive, and one app writes the volume that another can only read; then deploy.sh, once good, once with an app that fails to start, which brings the good release back, and rollback.sh by hand. PostgreSQL's data is on tmpfs
// with fsync off. The cache's /data is a host directory under DEV_SCRATCH (RAM), which survives
// the container restart the test checks; a tmpfs-backed volume would be emptied by it. The cache
// runs as the test's user, so every file it writes there can be removed. Everything is removed
// when the test ends, pass or fail.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dockerEnv, LIVE, liveProject, removeKept, stageProject } from "./golden.js";
import { checkProcesses } from "./processes-live.js";

const scratch = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-compose-live-"));
const PROJECT = "deploy/docker/production/tides/harbour-01";
const dir = join(scratch, PROJECT);
const project = liveProject("harbour");
const cacheData = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-compose-live-valkey-"));
const uploads = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-compose-live-uploads-"));

// Passwords with a space, quotes, a backslash and a dollar sign: none may reach a command line.
const PASSWORDS: Record<string, string> = {
  TIDES_DB_ADMIN_PASSWORD: `adm "in'\\$1`,
  TIDES_SESSIONS_ADMIN_PASSWORD: `ses "adm\\ $x`,
  TIDES_MIGRATOR_DB_PASSWORD: `mig 'r"\\$`,
  TIDES_SWEEPER_DB_PASSWORD: "sweep er",
  TIDES_SWEEPER_SESSIONS_PASSWORD: `sweep 'kv"\\ $w`,
  TIDES_WEB_DB_PASSWORD: `web "db\\ $y'`,
  TIDES_WEB_SESSIONS_PASSWORD: `web "kv\\ $z'`,
};

const USER = `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`;
const OVERRIDE = `services:
  db:
    command: ["postgres", "-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off"]
    volumes: !reset []
    tmpfs:
      - /var/lib/postgresql/data:size=512m
  sessions:
    user: "${USER}"
    volumes: !override
      - "${cacheData}:/data"
  web:
    user: "${USER}"
    tmpfs: ["/data:size=16m"]
    deploy: !reset null
  sweep:
    user: "${USER}"
    tmpfs: ["/data:size=16m"]
volumes:
  tides-uploads:
    driver_opts: { type: none, o: bind, device: "${uploads}" }
`;

function run(cmd: string, args: string[], extra: Record<string, string> = {}, input?: string) {
  return spawnSync(cmd, args, {
    cwd: dir,
    encoding: "utf8",
    input,
    env: { ...dockerEnv(), COMPOSE_PROJECT_NAME: project, COMPOSE_FILE: "compose.yaml:test-override.yaml", ...PASSWORDS, ...extra },
  });
}

function cleanUp(): void {
  if (LIVE) {
    run("docker", ["compose", "down", "-v", "--remove-orphans"]);
    removeKept(project);
  }
  rmSync(scratch, { recursive: true, force: true });
  rmSync(cacheData, { recursive: true, force: true });
  rmSync(uploads, { recursive: true, force: true });
}

afterAll(cleanUp);

test.skipIf(!LIVE)("provision.sh sets up every login and cache user, twice, and a restart keeps the users", () => {
  try {
    check();
  } finally {
    cleanUp();
  }
}, 240_000);

test.skipIf(!LIVE)("each process starts, passes its health check, finishes its work when stopped and is restarted after a crash", checkProcesses, 240_000);

function check(): void {
  stageProject(scratch, "harbour", PROJECT, { "registry.harbour.example/tides/web:2.1.0": "valkey/valkey:9", "registry.harbour.example/tides/sweep:2.1.0": "valkey/valkey:9" });
  writeFileSync(join(dir, "test-override.yaml"), OVERRIDE);
  for (const attempt of [1, 2]) {
    const r = run("bash", ["provision.sh"]);
    expect({ attempt, status: r.status, stderr: r.status === 0 ? "" : r.stderr }).toEqual({ attempt, status: 0, stderr: "" });
  }
  // Each login connects with its own password, to the container's network address: the image trusts 127.0.0.1.
  const login = (role: string, password: string) =>
    run("docker", ["compose", "exec", "-T", "-e", "PGPASSWORD", "db", "psql", "-h", "db", "-U", role, "-d", "tides_db", "-tAc", "select current_user"], { PGPASSWORD: password });
  for (const [role, variable] of [["tides_web", "TIDES_WEB_DB_PASSWORD"], ["tides_sweeper", "TIDES_SWEEPER_DB_PASSWORD"], ["tides_migrator", "TIDES_MIGRATOR_DB_PASSWORD"]] as const) {
    expect(login(role, PASSWORDS[variable]!).stdout.trim()).toBe(role);
    expect(login(role, "not the password").stderr).toContain("password authentication failed");
  }
  const kv = (user: string, variable: string, commands: string): string =>
    run("docker", ["compose", "exec", "-T", "-e", "REDISCLI_AUTH", "sessions", "valkey-cli", "--user", user, "--no-auth-warning"], {
      REDISCLI_AUTH: PASSWORDS[variable]!,
    }, commands).stdout;
  // The web app writes its own keys and no others; the sweeper reads those keys and writes none.
  const cacheUsers = (): void => {
    expect(kv("tides_web", "TIDES_WEB_SESSIONS_PASSWORD", "SET session:1 a\nSET other b\n")).toMatch(/^OK\n.*NOPERM/s);
    const sweeper = (command: string): string => kv("tides_sweeper", "TIDES_SWEEPER_SESSIONS_PASSWORD", `${command}\n`);
    expect(sweeper("GET session:1").trim()).toBe("a");
    expect(sweeper("GET other")).toContain("NOPERM");
    expect(sweeper("SET session:1 b")).toContain("NOPERM");
  };
  cacheUsers();
  expect(run("docker", ["compose", "restart", "sessions"]).status).toBe(0);
  expect(run("docker", ["compose", "up", "-d", "--wait", "sessions"]).status).toBe(0);
  cacheUsers();

  // A resource.volume of a standing project: what an app writes is there after its container restarts, and after a new one replaces it.
  // The file declares a plain named volume, kept until `down -v`, and mounts it; the override only moves it to RAM.
  const asWritten = Bun.YAML.parse(readFileSync(join(dir, "compose.yaml"), "utf8")) as { volumes: Record<string, unknown> };
  expect(Object.keys(asWritten.volumes)).toContain("tides-uploads");
  expect(asWritten.volumes["tides-uploads"]).toEqual({});
  const web = (...args: string[]): string => {
    const r = run("docker", ["compose", ...args]);
    if (r.status !== 0) throw new Error(`docker compose ${args.join(" ")} failed (${r.status ?? r.signal ?? r.error}):\n${r.stdout}${r.stderr}`);
    return r.stdout.trim();
  };
  web("up", "-d", "--wait", "--no-deps", "web");
  expect(web("exec", "-T", "web", "sh", "-c", 'echo written by the app > "$UPLOADS_PATH/file"')).toBe("");
  // The job whose role only reads it sees the file, and nothing it does can change it.
  const sweep = (script: string) => run("docker", ["compose", "run", "--rm", "--no-deps", "-T", "sweep", "sh", "-c", script]);
  expect(sweep('cat "$UPLOADS_PATH/file"').stdout.trim()).toBe("written by the app");
  const refused = sweep('echo changed > "$UPLOADS_PATH/file"');
  expect(refused.status).not.toBe(0);
  expect(refused.stderr).toContain("Read-only file system");
  web("restart", "web");
  expect(web("exec", "-T", "web", "cat", "/mnt/uploads/file")).toBe("written by the app");
  web("up", "-d", "--wait", "--no-deps", "--force-recreate", "web"); // a restart alone keeps what is in the container itself
  expect(web("exec", "-T", "web", "cat", "/mnt/uploads/file")).toBe("written by the app");
  expect(sweep('cat "$UPLOADS_PATH/file"').stdout.trim()).toBe("written by the app");
  deploys(web);
}

/** deploy.sh as written. The web app has no health check. */
function deploys(compose: (...args: string[]) => string): void {
  const git = (...args: string[]): string =>
    spawnSync("git", ["-C", scratch, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).stdout.trim();
  git("init", "-q");
  appendFileSync(join(scratch, ".git/info/exclude"), "deploy-override.yaml\n");
  git("add", "-A");
  git("commit", "-qm", "the release");
  const deploy = (override: string) => {
    writeFileSync(join(dir, "deploy-override.yaml"), override);
    return run("bash", ["deploy.sh"], { COMPOSE_FILE: "compose.yaml:test-override.yaml:deploy-override.yaml" });
  };
  const good = deploy(`services:\n  finishes:\n    image: valkey/valkey:9\n    command: ["sh", "-c", "exit 0"]\n`);
  expect({ status: good.status, stderr: good.status === 0 ? "" : good.stderr }).toEqual({ status: 0, stderr: "" });
  const env = compose("exec", "-T", "web", "env");
  expect(env).toContain(`RELEASE_COMMIT=${git("rev-parse", "HEAD")}`);
  expect(env).toContain("RELEASE_APP=harbour::Tides.web");
  // What runs was started by its digest, and the record of it is one command away.
  const record = run("sh", ["../../../../stamp.sh", "show", "compose", project]);
  expect(record.status).toBe(0);
  expect(record.stdout).toMatch(/^ {2}app +harbour::Tides\.web\n {2}environment +harbour::Production$/m);
  expect(record.stdout).toMatch(/^ {2}image +valkey\/valkey@sha256:[0-9a-f]{64}$/m);
  expect(record.stdout).toContain(`deployed-from ${git("rev-parse", "HEAD")}`);
  // A one-off container left stopped is not a stopped service.
  compose("run", "--no-deps", "-T", "web", "true");
  const afterOneOff = run("sh", ["../../../../stamp.sh", "show", "compose", project]);
  expect(afterOneOff.status).toBe(0);
  expect(afterOneOff.stdout).toMatch(new RegExp(`^${project}-web-1$`, "m"));
  expect(afterOneOff.stdout).not.toContain(`${project}-web-run-`);
  // A new file in the checkout is an uncommitted change: production gets nothing.
  const started = compose("ps", "--quiet", "web");
  writeFileSync(join(scratch, "notes.txt"), "not committed");
  const dirty = deploy("services: {}\n");
  expect(dirty.status).not.toBe(0);
  expect(dirty.stderr).toContain("that never goes to production");
  expect(compose("ps", "--quiet", "web")).toBe(started);
  rmSync(join(scratch, "notes.txt"));
  const bad = deploy(`services:\n  web:\n    command: ["sh", "-c", "exit 3"]\n    restart: "no"\n`);
  expect(bad.status).not.toBe(0);
  expect(bad.stderr).toContain("exited (3)");
  // The last good release runs again, with its own command, and nothing it left behind is the failed one's.
  expect(bad.stderr).toMatch(new RegExp(`${project}: rolled back: release .* is running again and passed its health checks\\. Release .* failed\\.`));
  expect(compose("ps", "--quiet", "--status", "running", "web")).not.toBe("");
  expect(compose("exec", "-T", "web", "cat", "/mnt/uploads/file")).toBe("written by the app");
  // A second good release, and back by hand.
  const second = deploy(`services:\n  web:\n    environment: { SECOND: "yes" }\n`);
  expect({ status: second.status, stderr: second.status === 0 ? "" : second.stderr }).toEqual({ status: 0, stderr: "" });
  expect(compose("exec", "-T", "web", "env")).toContain("SECOND=yes");
  expect(run("bash", ["rollback.sh", "--list"]).stdout.trim().split("\n")).toHaveLength(2);
  // A try without one of the passwords stops before it starts anything, and the next one goes to the same release.
  const runs = compose("ps", "--quiet", "web");
  const halted = run("bash", ["rollback.sh"], { TIDES_WEB_DB_PASSWORD: "" });
  expect(halted.status).toBe(1);
  expect(halted.stderr).toContain("nothing was changed");
  expect(compose("ps", "--quiet", "web")).toBe(runs);
  const back = run("bash", ["rollback.sh"]);
  expect({ status: back.status, stderr: back.status === 0 ? "" : back.stderr }).toEqual({ status: 0, stderr: "" });
  expect(compose("exec", "-T", "web", "env")).not.toContain("SECOND=yes");
  expect(run("bash", ["rollback.sh"]).status).toBe(1);
  compose("stop", "--timeout", "1", "web");
  // A stopped container still shows its record, marked as stopped.
  const stopped = run("sh", ["../../../../stamp.sh", "show", "compose", project]);
  expect(stopped.status).toBe(0);
  expect(stopped.stdout).toMatch(new RegExp(`^${project}-web-1 \\(stopped\\)$`, "m"));
  expect(stopped.stdout).toMatch(/^ {2}app +harbour::Tides\.web$/m);
}
