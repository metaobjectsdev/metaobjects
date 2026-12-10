// The harbour project run for real, when MO_COMPOSE_LIVE=1 and Docker is present: provision.sh
// twice (the second run changes nothing), then each login and cache user is tried with its
// password, and the cache is restarted to show its users survive. Both servers' data is on tmpfs:
// the database's directory with fsync off, and the cache's named volume backed by a tmpfs that
// outlives a restart of its container. Everything is removed when the test ends.
import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GOLDEN } from "./scenarios.js";

const LIVE = process.env["MO_COMPOSE_LIVE"] === "1" && spawnSync("docker", ["compose", "version"], { stdio: "ignore" }).status === 0;
const scratch = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-compose-live-"));
const dir = join(scratch, "project");
const project = `mo-compose-live-${process.pid}`;

// Passwords with a space, quotes, a backslash and a dollar sign: none may reach a command line.
const PASSWORDS: Record<string, string> = {
  TIDES_DB_ADMIN_PASSWORD: `adm "in'\\$1`,
  TIDES_SESSIONS_ADMIN_PASSWORD: `ses "adm\\ $x`,
  TIDES_MIGRATOR_DB_PASSWORD: `mig 'r"\\$`,
  TIDES_SWEEPER_DB_PASSWORD: "sweep er",
  TIDES_WEB_DB_PASSWORD: `web "db\\ $y'`,
  TIDES_WEB_SESSIONS_PASSWORD: `web "kv\\ $z'`,
};

const OVERRIDE = `services:
  db:
    command: ["postgres", "-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off"]
    volumes: !reset []
    tmpfs:
      - /var/lib/postgresql/data:size=512m
volumes:
  sessions-data:
    driver: local
    driver_opts:
      type: tmpfs
      device: tmpfs
      o: size=64m
`;

function run(cmd: string, args: string[], extra: Record<string, string> = {}, input?: string) {
  return spawnSync(cmd, args, {
    cwd: dir,
    encoding: "utf8",
    input,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, COMPOSE_PROJECT_NAME: project, COMPOSE_FILE: "compose.yaml:test-override.yaml", ...PASSWORDS, ...extra },
  });
}

afterAll(() => {
  if (LIVE) run("docker", ["compose", "down", "-v", "--remove-orphans"]);
  rmSync(scratch, { recursive: true, force: true });
});

test.skipIf(!LIVE)("provision.sh sets up every login and cache user, twice, and a restart keeps the users", () => {
  cpSync(join(GOLDEN, "harbour/deploy/docker/production/tides/harbour-01"), dir, { recursive: true });
  writeFileSync(join(dir, "test-override.yaml"), OVERRIDE);
  for (const attempt of [1, 2]) {
    const r = run("bash", ["provision.sh"]);
    expect({ attempt, status: r.status, stderr: r.status === 0 ? "" : r.stderr }).toEqual({ attempt, status: 0, stderr: "" });
  }
  // Each login connects over TCP with its own password.
  for (const [role, variable] of [["tides_web", "TIDES_WEB_DB_PASSWORD"], ["tides_sweeper", "TIDES_SWEEPER_DB_PASSWORD"], ["tides_migrator", "TIDES_MIGRATOR_DB_PASSWORD"]] as const) {
    const r = run("docker", ["compose", "exec", "-T", "-e", `PGPASSWORD`, "db", "psql", "-h", "127.0.0.1", "-U", role, "-d", "tides_db", "-tAc", "select current_user"], {
      PGPASSWORD: PASSWORDS[variable]!,
    });
    expect(r.stdout.trim()).toBe(role);
  }
  const kv = (): string =>
    run("docker", ["compose", "exec", "-T", "-e", "REDISCLI_AUTH", "sessions", "valkey-cli", "--user", "tides_web", "--no-auth-warning"], {
      REDISCLI_AUTH: PASSWORDS["TIDES_WEB_SESSIONS_PASSWORD"]!,
    }, "SET session:1 a\nSET other b\n").stdout;
  expect(kv()).toMatch(/^OK\n.*NOPERM/s);
  expect(run("docker", ["compose", "restart", "sessions"]).status).toBe(0);
  expect(run("docker", ["compose", "up", "-d", "--wait", "sessions"]).status).toBe(0);
  expect(kv()).toMatch(/^OK\n.*NOPERM/s);
}, 240_000);
