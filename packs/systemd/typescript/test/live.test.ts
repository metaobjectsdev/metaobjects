// The golden deploy scripts run for real when MO_SYSTEMD_LIVE=1 (the `estate` lane), against a
// throwaway container whose PID 1 is systemd (host/Dockerfile) and never against this machine.
//
// The container gets no privilege and nothing of the host's (host.ts). The server's deploy.sh runs here
// and reaches it through an `ssh` of this test's own, first on PATH, that is `docker exec` into that
// container; the workstation's runs inside it.
//
// The host already runs a PostgreSQL 18 cluster (on a tmpfs, durability off) that serves another
// app's database. The resources' provision.sh scripts add the estate's database to it, and a SQLite
// file and a volume beside the apps, each run twice: the second run changes nothing, and the other
// app's database is never touched. NOT PROVED HERE: object stores, SFTP, files and how a file's
// completion is signalled, Kafka, MongoDB, OpenSearch and RabbitMQ.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GOLDEN, LIVE } from "./golden.js";
import { IMAGE, ok, run, startHost, type Result } from "./host.js";

const prefix = process.env["MO_SYSTEMD_LIVE_PREFIX"] ?? `mo-systemd-live-${process.pid}`;
const container = `${prefix}-host`;
const scratch = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-systemd-live-"));
const repo = join(scratch, "repo");
const API = "/opt/apps/beacon-production-api";
const ENV = "DB_PASSWORD='p $w\"d'\n";
const SERVER = "deploy/host/production/beacon/beacon-01";
const PGDATA = "/var/lib/postgresql/18/main";
// The workstation's account (test/host/Dockerfile). The container has no user namespace, and the kernel
// counts inotify instances per uid: a uid the machine's own login has can leave the user manager none.
const KEEPER = 47011;

const git = (...args: string[]): string =>
  ok(run("git", ["-c", "user.name=test", "-c", "user.email=test@lighthouse.example", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-C", repo, ...args]));
const inHost = (script: string, input?: string): Result => run("docker", ["exec", "-i", container, "bash", "-c", script], input === undefined ? {} : { input });
const asKeeper = (script: string): Result =>
  run("docker", ["exec", "-i", "-u", "keeper", "-e", "HOME=/srv/keeper", "-e", `XDG_RUNTIME_DIR=/run/user/${KEEPER}`, container, "bash", "-c", script]);

/** Commits the app with these files changed, and returns the commit. */
function commit(message: string, files: Record<string, string> = {}): string {
  for (const [path, content] of Object.entries(files)) writeFileSync(join(repo, path), content);
  git("add", "-A");
  git("commit", "--quiet", "--allow-empty", "-m", message);
  return git("rev-parse", "HEAD");
}

const viaSsh = (): NodeJS.ProcessEnv => ({ PATH: `${join(scratch, "bin")}:${process.env["PATH"]}`, HOME: scratch, TMPDIR: scratch });

/** Runs a production app's deploy.sh here, its ssh replaced. */
function deploy(app: string, ref = "HEAD"): Result {
  return run("bash", [join(repo, `${SERVER}/${app}/deploy.sh`), ref], { env: viaSsh() });
}

/** The command a production app's README gives to show the running release's record. */
function showCommand(app: string): string {
  const line = readFileSync(join(repo, `${SERVER}/${app}/README.md`), "utf8").split("\n").find((l) => l.includes("stamp.sh") && l.includes("show file"));
  if (line === undefined) throw new Error(`${app}'s README has no command that shows the record`);
  return `cd ${repo}/${SERVER}/${app} && ${line.trim()}`;
}

/** Runs a production resource's provision.sh here, its ssh replaced. */
function provision(resource: string): Result {
  return run("bash", [join(repo, `${SERVER}/${resource}/provision.sh`)], { env: viaSsh() });
}

/** psql in the cluster on the host, as its administrator: one row a line, fields split by |. */
const sql = (query: string, db = "postgres"): string => ok(inHost(`runuser -u postgres -- psql -X -At -v ON_ERROR_STOP=1 -d ${db}`, query));

/** Everything provisioning can change in the cluster: roles and their password hashes, memberships, databases, schemas and default privileges. */
function catalog(): string {
  return [
    sql("SELECT rolname, rolcanlogin, coalesce(rolpassword, '') FROM pg_authid ORDER BY 1;"),
    sql("SELECT r.rolname, m.rolname, a.admin_option, a.inherit_option, a.set_option FROM pg_auth_members a JOIN pg_roles r ON r.oid = a.roleid JOIN pg_roles m ON m.oid = a.member ORDER BY 1, 2;"),
    sql("SELECT datname, pg_get_userbyid(datdba), coalesce(datacl::text, '') FROM pg_database ORDER BY 1;"),
    sql("SELECT nspname, pg_get_userbyid(nspowner), coalesce(nspacl::text, '') FROM pg_namespace ORDER BY 1;", "beacon_db"),
    sql("SELECT pg_get_userbyid(defaclrole), defaclnamespace::regnamespace, defaclobjtype, defaclacl::text FROM pg_default_acl ORDER BY 1, 2, 3;", "beacon_db"),
  ].join("\n");
}

/** Every file under these paths, with its modification time, mode and owner. */
const files = (...paths: string[]): string => ok(inHost(`find ${paths.join(" ")} -printf '%p %T@ %m %u\\n' | sort`));

const answer = (): Record<string, unknown> => JSON.parse(ok(inHost("curl -s http://127.0.0.1:8080/"))) as Record<string, unknown>;
const current = (): string => ok(inHost(`readlink ${API}/current`));
const mainPid = (): string => ok(inHost("systemctl show --property=MainPID --value beacon-production-api.service"));
const releases = (): string[] => ok(inHost(`ls -A ${API}/releases`)).split("\n").sort();

beforeAll(async () => {
  if (!LIVE) return;
  await startHost(container, scratch, ["--rm", "--tmpfs", "/opt:mode=755,size=64m", "--tmpfs", "/var/lib/postgresql:size=2g"]);
  // The cluster the host already runs: its administrator is postgres over the local socket (and
  // keeper, the workstation's account, may act as it), apps log in with a password over TCP.
  ok(
    inHost(String.raw`set -e
      install -d -o postgres -g postgres -m 700 ${PGDATA}
      install -d -o postgres -g postgres -m 2775 /run/postgresql
      runuser -u postgres -- /usr/lib/postgresql/18/bin/initdb -D ${PGDATA} -U postgres --auth-local=peer --auth-host=scram-sha-256 >/dev/null
      printf 'local all postgres peer map=admins\nlocal all all peer\nhost all all 127.0.0.1/32 scram-sha-256\n' > ${PGDATA}/pg_hba.conf
      printf 'admins postgres postgres\nadmins keeper postgres\n' > ${PGDATA}/pg_ident.conf
      systemd-run --quiet --unit=cluster --property=User=postgres /usr/lib/postgresql/18/bin/postgres -D ${PGDATA} \
        -c listen_addresses=127.0.0.1 -c fsync=off -c synchronous_commit=off -c full_page_writes=off
      for i in $(seq 60); do runuser -u postgres -- pg_isready -q && exit 0; sleep 0.5; done
      exit 1`),
  );
  // And another app's database in it, which nothing here may touch.
  sql("CREATE ROLE harbour_app LOGIN PASSWORD 'theirs';\nCREATE DATABASE harbour OWNER harbour_app;\n");
  sql("SET ROLE harbour_app;\nCREATE TABLE berths (id int PRIMARY KEY, name text);\nINSERT INTO berths VALUES (1, 'north'), (2, 'south');\n", "harbour");
  cpSync(GOLDEN, repo, { recursive: true });
  cpSync(join(import.meta.dir, "host/app"), join(repo, "app"), { recursive: true });
  git("init", "--quiet");
  git("remote", "add", "origin", "https://someone:a-token@git.lighthouse.example/beacon.git");
  commit("one");
  git("tag", "v1.0.0");
}, 300_000);

afterAll(() => {
  if (LIVE) run("docker", ["rm", "--force", "--volumes", container]);
  rmSync(scratch, { recursive: true, force: true });
});

const live = test.skipIf(!LIVE);

live("the container has no privilege and nothing of the host's", () => {
  const [c] = JSON.parse(ok(run("docker", ["inspect", container]))) as [{ HostConfig: Record<string, unknown>; Mounts: { Type: string }[] }];
  expect(c.HostConfig).toMatchObject({ Privileged: false, CapAdd: null, Binds: null, Devices: [], PidMode: "", CgroupnsMode: "private" });
  expect(["bridge", "default"]).toContain(c.HostConfig["NetworkMode"] as string);
  expect(c.Mounts.filter((m) => m.Type === "bind")).toEqual([]);
});

live("a server: provisioning adds the database to the cluster already there, twice, and touches no other", () => {
  const theirs = (): string => [sql("SELECT datname, pg_get_userbyid(datdba), coalesce(datacl::text, '') FROM pg_database WHERE datname = 'harbour';"), sql("SELECT * FROM berths ORDER BY id;", "harbour"), sql("SELECT rolname, rolpassword FROM pg_authid WHERE rolname = 'harbour_app';")].join("\n");
  const before = theirs();

  // With no app.env yet, the database, its roles and grants are made, and the password is left unset.
  ok(inHost(`rm -rf ${API}`));
  const first = ok(provision("db"));
  expect(first).toContain(`${API}/app.env does not set DB_PASSWORD, so the password of beacon_api is not set`);
  expect(first).toContain("no app on this host runs as beacon_migrator");
  expect(sql("SELECT datname, pg_get_userbyid(datdba) FROM pg_database WHERE datname = 'beacon_db';")).toBe("beacon_db|beacon_migrator");

  // With it, the login gets the password the app's unit will read.
  ok(inHost(`mkdir -p ${API} && umask 077 && cat > ${API}/app.env`, ENV));
  expect(ok(provision("db"))).toContain(`setting the password of beacon_api to DB_PASSWORD of ${API}/app.env`);
  expect(ok(inHost(`PGPASSWORD='p $w"d' psql -X -At -h 127.0.0.1 -U beacon_api -d beacon_db -c 'SELECT current_user'`))).toBe("beacon_api");

  // Run again, it changes nothing: not a role, grant or password hash, not a file.
  const catalogBefore = catalog();
  const filesBefore = files("/opt/apps/beacon-production-db");
  const again = ok(provision("db"));
  expect(again).not.toContain("setting the password");
  expect(catalog()).toBe(catalogBefore);
  expect(files("/opt/apps/beacon-production-db")).toBe(filesBefore);
  expect(theirs()).toBe(before);

  // The schema's owner migrates; what it creates the api may read and write (the script's default privileges).
  sql("SET ROLE beacon_migrator;\nCREATE TABLE app.lamps (id uuid PRIMARY KEY);\n", "beacon_db");
  ok(inHost(`rm -rf ${API}`));
}, 120_000);

live("a server: a SQLite file and a volume get a directory and a backup timer, twice, and the second run changes nothing", () => {
  const kept = ["/opt/apps/beacon-production-ledger", "/opt/apps/beacon-production-media", "/etc/systemd/system/beacon-production-ledger-backup.service", "/etc/systemd/system/beacon-production-ledger-backup.timer", "/etc/systemd/system/beacon-production-media-backup.service", "/etc/systemd/system/beacon-production-media-backup.timer"];
  ok(provision("ledger"));
  ok(provision("media"));
  expect(ok(inHost("systemctl is-active beacon-production-ledger-backup.timer beacon-production-media-backup.timer"))).toBe("active\nactive");
  expect(ok(inHost("stat -c %U /opt/apps/beacon-production-ledger/data"))).toBe("beacon");
  const before = files(...kept);
  ok(provision("ledger"));
  ok(provision("media"));
  expect(files(...kept)).toBe(before);

  // With no `user` setting the directory is root's, and an operator hands it to the app's account.
  const hostScript = join(repo, `${SERVER}/ledger/host.sh`);
  const withUser = readFileSync(hostScript, "utf8");
  expect(withUser).toContain(" OWNER=beacon");
  writeFileSync(hostScript, withUser.replace(" OWNER=beacon", " OWNER=''"));
  ok(inHost("rm -rf /opt/apps/beacon-production-ledger/data"));
  ok(provision("ledger"));
  expect(ok(inHost("stat -c %U /opt/apps/beacon-production-ledger/data"))).toBe("root");
  ok(inHost("chown beacon: /opt/apps/beacon-production-ledger/data"));

  // The timer's service backs up what the app wrote, in write-ahead mode, as the database file's owner.
  expect(ok(inHost("runuser -u beacon -- sqlite3 /opt/apps/beacon-production-ledger/data/beacon_ledger.sqlite3 'PRAGMA journal_mode=WAL; CREATE TABLE entries (n int); INSERT INTO entries VALUES (42);'"))).toBe("wal");
  ok(inHost("echo a-photo > /opt/apps/beacon-production-media/data/photo.jpg"));
  try {
    ok(inHost("install -o beacon -m 600 /dev/null /run/sqlite3-user && printf '#!/bin/sh\\nid -un > /run/sqlite3-user\\nexec /usr/bin/sqlite3 \"$@\"\\n' > /usr/local/bin/sqlite3 && chmod 755 /usr/local/bin/sqlite3"));
    ok(inHost("systemctl start beacon-production-ledger-backup.service beacon-production-media-backup.service"));
    expect(ok(inHost("cat /run/sqlite3-user"))).toBe("beacon");
    ok(inHost("chown root /opt/apps/beacon-production-ledger/data/beacon_ledger.sqlite3 && bash /opt/apps/beacon-production-ledger/backup.sh rootowned"));
    expect(ok(inHost("cat /run/sqlite3-user"))).toBe("root");
    const nameless = inHost("chown 54321 /opt/apps/beacon-production-ledger/data/beacon_ledger.sqlite3 && bash /opt/apps/beacon-production-ledger/backup.sh nameless");
    expect(nameless.status).toBe(1);
    expect(nameless.out).toContain("belongs to user id 54321, which has no name on this host");
    ok(inHost("chown beacon /opt/apps/beacon-production-ledger/data/beacon_ledger.sqlite3"));
  } finally {
    inHost("rm -f /usr/local/bin/sqlite3 /run/sqlite3-user");
  }
  expect(ok(inHost("sqlite3 /opt/apps/beacon-production-ledger/backups/beacon_ledger.sqlite3-*-scheduled 'SELECT n FROM entries'"))).toBe("42");
  expect(ok(inHost("stat -c '%U %a' /opt/apps/beacon-production-ledger/backups/beacon_ledger.sqlite3-*-scheduled"))).toBe("root 600");
  expect(ok(inHost("find /opt/apps/beacon-production-ledger -maxdepth 1 -name '.backup.*'"))).toBe("");
  expect(ok(inHost("tar -tzf /opt/apps/beacon-production-media/backups/data-*-scheduled.tar.gz"))).toContain("./photo.jpg");
  // The app writes again after the backup, including while holding a WAL connection open.
  expect(ok(inHost("runuser -u beacon -- sqlite3 /opt/apps/beacon-production-ledger/data/beacon_ledger.sqlite3 'INSERT INTO entries VALUES (43); SELECT n FROM entries ORDER BY n;'"))).toBe("42\n43");
  ok(
    inHost(String.raw`python3 -c '
import os, pwd, subprocess
db = "/opt/apps/beacon-production-ledger/data/beacon_ledger.sqlite3"
pw = pwd.getpwnam("beacon")
p = subprocess.Popen(
  ["runuser", "-u", "beacon", "--", "python3", "-c",
   "import sqlite3, sys; c = sqlite3.connect(sys.argv[1]); c.execute(\"PRAGMA wal_autocheckpoint=0\"); c.execute(\"INSERT INTO entries VALUES (44)\"); c.commit(); print(\"ready\", flush=True); sys.stdin.readline(); c.execute(\"INSERT INTO entries VALUES (45)\"); c.commit(); c.close()",
   db],
  stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
)
try:
  assert p.stdout.readline().strip() == "ready"
  subprocess.run(["bash", "/opt/apps/beacon-production-ledger/backup.sh", "livewal"], check=True)
  owners = {os.stat(os.path.join(os.path.dirname(db), f)).st_uid for f in os.listdir(os.path.dirname(db))}
  assert owners == {pw.pw_uid}, owners
  p.stdin.write("go\n"); p.stdin.flush()
  assert p.wait() == 0
finally:
  if p.poll() is None: p.kill(); p.wait()
'`),
  );
  expect(ok(inHost("runuser -u beacon -- sqlite3 /opt/apps/beacon-production-ledger/data/beacon_ledger.sqlite3 'SELECT n FROM entries ORDER BY n;'"))).toBe("42\n43\n44\n45");
  expect(ok(inHost("sqlite3 /opt/apps/beacon-production-ledger/backups/beacon_ledger.sqlite3-*-livewal 'SELECT n FROM entries ORDER BY n'"))).toBe("42\n43\n44");
  expect(ok(inHost("stat -c '%U %a' /opt/apps/beacon-production-ledger/backups/beacon_ledger.sqlite3-*-livewal"))).toBe("root 600");
  // Only root reads them, and backups older than backupDays (3) are pruned while recent ones stay.
  expect(ok(inHost("stat -c %a /opt/apps/beacon-production-ledger/backups"))).toBe("700");
  ok(inHost("touch -d '4 days ago' /opt/apps/beacon-production-ledger/backups/beacon_ledger.sqlite3-*-scheduled"));
  ok(inHost("bash /opt/apps/beacon-production-ledger/backup.sh fresh"));
  const keptLedgers = ok(inHost("ls /opt/apps/beacon-production-ledger/backups")).split("\n").map((f) => f.replace(/-\d{8}T\d{6}Z-/, "-"));
  expect(keptLedgers).not.toContain("beacon_ledger.sqlite3-scheduled");
  expect(keptLedgers).toContain("beacon_ledger.sqlite3-fresh");
}, 120_000);

live("a server: deploys, swaps, rolls back on a failing health check, and prunes", () => {
  const one = git("rev-parse", "v1.0.0");

  // Nothing is built or copied while the variables' file is missing, incomplete or open to everyone.
  const noFile = deploy("api");
  expect(noFile.status).toBe(1);
  expect(noFile.out).toContain(`${API}/app.env does not exist`);
  ok(inHost(`mkdir -p ${API} && cat > ${API}/app.env`, "DB_HOST=x\n"));
  expect(deploy("api").out).toContain("does not set DB_PASSWORD");
  ok(inHost(`cat > ${API}/app.env`, ENV));
  expect(deploy("api").out).toContain("has mode 644");
  ok(inHost(`chmod 600 ${API}/app.env; test ! -e ${API}/releases`));

  // The first release.
  const first = ok(deploy("api"));
  expect(first).toContain(`release ${one} is running`);
  // The database was dumped before the migration.
  expect(first).toContain("backing up database beacon-production-db before the migration");
  expect(ok(inHost(`ls /opt/apps/beacon-production-db/backups`))).toMatch(new RegExp(`^beacon_db-\\d{8}T\\d{6}Z-before-${one}\\.dump$`));
  expect(answer()).toMatchObject({ RELEASE_PROJECT: "lighthouse::Beacon", RELEASE_VERSION: "1.0.0", RELEASE_COMMIT: one, DB_NAME: "beacon_db", DB_PASSWORD: 'p $w"d' });
  expect(answer()["uid"]).toBe(Number(ok(inHost("id -u beacon"))));
  expect(ok(inHost(`cat ${API}/current/.release/release.env`)).split("\n")).toEqual([
    "RELEASE_PROJECT=lighthouse::Beacon",
    "RELEASE_APP=lighthouse::Beacon.api",
    "RELEASE_ENVIRONMENT=Production",
    expect.stringMatching(/^RELEASE_DEPLOYMENT=lighthouse::/),
    "RELEASE_VERSION=1.0.0",
    `RELEASE_COMMIT=${one}`,
    "RELEASE_REPOSITORY=https://git.lighthouse.example/beacon.git",
    `RELEASE_DEPLOY_COMMIT=${one}`,
    expect.stringMatching(/^RELEASE_DEPLOYED=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/),
  ]);
  // The record of what runs, read on the host by the one command the README gives.
  const record = JSON.parse(ok(run("bash", ["-c", showCommand("api")], { env: viaSsh() }))) as Record<string, string>;
  expect(record).toEqual({
    system: "lighthouse::Beacon",
    app: "lighthouse::Beacon.api",
    deployment: expect.stringMatching(/^lighthouse::/),
    owner: "Lighthouse",
    source: "https://git.lighthouse.example/beacon.git",
    revision: one,
    version: "1.0.0",
    created: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/),
    model: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
    metamodelVersion: expect.any(String),
    managedBy: "metaobjects",
  });
  expect(ok(inHost("systemctl is-enabled beacon-production-api.service beacon-production-api-worker.service"))).toBe("enabled\nenabled");
  expect(ok(inHost("tr '\\0' '\\n' < /proc/$(systemctl show --property=MainPID --value beacon-production-api-worker.service)/cmdline")).split("\n").slice(-2)).toEqual(["100%", "beacon_api"]);

  // The second replaces it.
  const two = commit("two");
  ok(deploy("api"));
  expect(current()).toBe(`releases/${two}`);
  expect(answer()["RELEASE_COMMIT"]).toBe(two);

  // A release that answers 500 is rolled back; its migration is not.
  const sick = commit("sick", { "app/health": "500\n" });
  const failed = deploy("api");
  expect(failed.status).toBe(1);
  expect(failed.out).toContain("GET http://127.0.0.1:8080/health: 500");
  expect(failed.out).toContain(`rolled back: release ${two} is running again`);
  expect(failed.out).toContain("A rollback swaps code only: the database schema stays as the migration left it.");
  expect(current()).toBe(`releases/${two}`);
  expect(answer()["RELEASE_COMMIT"]).toBe(two);
  expect(ok(inHost("cat /tmp/migrations-*")).split("\n")).toEqual([one, two, sick]);
  // Its log shows each kind of line once, not the 500 of every health check.
  expect(failed.out).toMatch(/^ {4}\(and \d+ more like it\)$/m);

  // Back by hand: the release before, started as it is, with no migration; then forward to a named one with deploy.sh.
  const rollback = (...args: string[]): Result => run("bash", [join(repo, SERVER, "api/rollback.sh"), ...args], { env: viaSsh() });
  expect(ok(rollback("--list")).split("\n")).toEqual([expect.stringMatching(new RegExp(`\\(commit ${two.slice(0, 12)}\\), deployed .*, running$`)), expect.stringMatching(new RegExp(`\\(commit ${one.slice(0, 12)}\\), deployed .*Z$`))]);
  const unknown = rollback("9.9.9");
  expect([unknown.status, unknown.out.includes("9.9.9 is not kept here. No such release to go back to is kept, so nothing was changed.")]).toEqual([1, true]);
  expect(ok(rollback())).toContain(`rolled back: release 1.0.0 (commit ${one.slice(0, 12)}) is running and passed its health checks.`);
  expect(answer()["RELEASE_COMMIT"]).toBe(one);
  expect(rollback().status).toBe(1); // nothing before it
  // As after a restored database: the app is stopped, and the release asked for is the current one.
  ok(run("bash", [join(repo, SERVER, "api/control.sh"), "stop"], { env: viaSsh() }));
  expect(ok(rollback("1.0.0"))).toContain(`release 1.0.0 (commit ${one.slice(0, 12)}) is running and passed its health checks.`);
  expect(ok(inHost("cat /tmp/migrations-*")).split("\n")).toEqual([one, two, sick]);
  ok(run("bash", [join(repo, SERVER, "api/deploy.sh"), two], { env: viaSsh() }));
  expect(rollback("v1.0.0").status).toBe(0); // a tag is the commit it names here
  ok(run("bash", [join(repo, SERVER, "api/deploy.sh"), two], { env: viaSsh() }));

  // A build or a migration that fails never reaches the running process.
  const pid = mainPid();
  commit("does not build", { "app/health": "200\n", "app/build.sh": "exit 3\n" });
  expect(deploy("api").status).toBe(3);
  commit("does not migrate", { "app/build.sh": git("show", "v1.0.0:app/build.sh"), "app/migration-fails": "" });
  const unmigrated = deploy("api");
  expect(unmigrated.status).toBe(1);
  expect(unmigrated.out).toContain(`The running release (${two}) was not touched`);
  expect(mainPid()).toBe(pid);

  // Three releases are kept: the running one and the two before it.
  rmSync(join(repo, "app/migration-fails"));
  const kept = ["five", "six", "seven"].map((m) => {
    const c = commit(m);
    ok(deploy("api"));
    return c;
  });
  expect(releases()).toEqual([...kept].sort());
  expect(answer()["RELEASE_COMMIT"]).toBe(kept[2]);
  // Every migration was dumped first; backups older than backupDays (7) are pruned on the next dump.
  expect(ok(inHost("ls /opt/apps/beacon-production-db/backups")).split("\n").length).toBeGreaterThanOrEqual(7);
  ok(inHost("touch -d '8 days ago' /opt/apps/beacon-production-db/backups/*.dump"));
  ok(inHost("bash /opt/apps/beacon-production-db/backup.sh recent"));
  expect(ok(inHost("ls /opt/apps/beacon-production-db/backups")).split("\n")).toHaveLength(1);

  // Neither a copy still arriving nor a modification time makes it remove the release it replaces.
  ok(inHost(`cd ${API}/releases && mkdir -p .incoming-x/.release && touch .incoming-x/.release/release.env && touch -d 2100-01-01 .incoming-x/.release && touch -d 2000-01-01 ${kept[2]}/.release`));
  const eight = commit("eight");
  ok(deploy("api"));
  expect(releases()).toEqual([".incoming-x", ...[kept[1]!, kept[2]!, eight].sort()]);
  ok(inHost(`rm -rf ${API}/releases/.incoming-x`));

  // An earlier commit is deployed by name, and the running one again without a build.
  ok(deploy("api", kept[0]!));
  expect(answer()["RELEASE_COMMIT"]).toBe(kept[0]);
  expect(ok(deploy("api", kept[0]!))).toContain("is the running release");
}, 240_000);

live("a server: the app reads and writes its database as its own role, with a password only app.env holds", () => {
  const password = `p $w"d-${randomBytes(12).toString("hex")}`;
  const appEnv = (value: string) => ok(inHost(`mkdir -p ${API} && umask 077 && cat > ${API}/app.env`, `DB_PASSWORD='${value}'\n`));
  const lamps = (): unknown => JSON.parse(ok(inHost("curl -s http://127.0.0.1:8080/lamps")));

  // A new password in app.env: provisioning again gives it to the login, and the unit reaches the cluster on 127.0.0.1.
  appEnv(password);
  expect(ok(provision("db"))).toContain("setting the password of beacon_api");
  commit("reads its lamps");
  expect(ok(deploy("api"))).not.toContain(password);
  expect(lamps()).toEqual({ user: "beacon_api", rows: 1 });
  expect(lamps()).toEqual({ user: "beacon_api", rows: 2 });

  // The password is in app.env and in no other file of the host's, nor on any command line.
  expect(ok(inHost("grep --recursive --files-with-matches --fixed-strings --devices=skip --file=- /opt /etc /srv /usr/local", `${password}\n`))).toBe(`${API}/app.env`);
  expect(ok(inHost("cat /proc/[0-9]*/cmdline | tr '\\0' '\\n'"))).not.toContain(password);
  // And it is what lets the app in: with another one there, PostgreSQL refuses the same release.
  appEnv("not the password");
  ok(inHost("systemctl restart beacon-production-api.service"));
  ok(inHost("curl -s --retry 20 --retry-connrefused --retry-delay 1 http://127.0.0.1:8080/health"));
  expect(lamps()).toEqual({ error: expect.stringContaining('password authentication failed for user "beacon_api"') });
  ok(inHost(`cat > ${API}/app.env`, ENV));
}, 180_000);

live("a server: a scheduled job's timer waits, and its service runs the release", () => {
  ok(inHost("mkdir -p /opt/apps/beacon-production-tidy && umask 077 && cat > /opt/apps/beacon-production-tidy/app.env", ENV));
  ok(deploy("tidy"));
  expect(ok(inHost("systemctl is-active beacon-production-tidy.timer"))).toBe("active");
  expect(inHost("systemctl is-active beacon-production-tidy.service").out.trim()).toBe("inactive");
  ok(inHost("systemctl start beacon-production-tidy.service"));
  expect(ok(inHost("journalctl --no-pager --output=cat --unit beacon-production-tidy.service"))).toContain("tidied 1.0.0-");
}, 120_000);

// No Docker runs in the container, so a script stands in for it there: what is checked is what
// deploy.sh and the unit ask of it.
const DOCKER = String.raw`#!/bin/sh
case "$1 $2 $4" in
  *RepoDigests*) echo registry.lighthouse.example/beacon/tiles@sha256:abc ;;
  *image.revision*) cat /tmp/image-revision 2>/dev/null || echo ;;
  *image.source*) echo https://git.lighthouse.example/tiles.git ;;
  *image.version*) cat /tmp/image-version 2>/dev/null || echo ;;
  *image.created*) echo 2026-01-31T09:30:00Z ;;
  *metaobjects.model*) echo sha256:feed ;;
  "run "*) case "$*" in *-migrate-*) echo "$@" > /tmp/docker-migrate; exit 0 ;; esac; echo "$@" > /tmp/docker-run; mkdir -p /tmp/tiles; : > /tmp/tiles/ready; exec python3 -m http.server 8090 --directory /tmp/tiles ;;
esac
`;

live("a server: an image runs by its digest, and its release names the commit it was built from", () => {
  ok(inHost("cat > /usr/local/bin/docker && chmod 755 /usr/local/bin/docker", DOCKER));
  const dir = "/opt/apps/beacon-production-tiles";
  ok(inHost(`mkdir -p ${dir} && umask 077 && cat > ${dir}/app.env`, ENV));
  expect(deploy("tiles").out).toContain(`${dir}/migrate.env does not exist`);
  ok(inHost(`touch ${dir}/migrate.env && chmod 644 ${dir}/migrate.env`));
  expect(deploy("tiles").out).toContain(`${dir}/migrate.env has mode 644`);
  ok(inHost(`chmod 600 ${dir}/migrate.env`));
  const unlabelled = deploy("tiles");
  expect(unlabelled.status).toBe(1);
  expect(unlabelled.out).toContain("does not say which commit it was built from");
  const built = "0123abcd".repeat(5);
  ok(inHost(`echo ${built} > /tmp/image-revision; echo 1.4.0-dirty > /tmp/image-version`));
  const dirty = deploy("tiles");
  expect(dirty.status).toBe(1);
  expect(dirty.out).toContain("has uncommitted changes (version 1.4.0-dirty): that never goes to production");
  expect(inHost(`test -e ${dir}/current`).status).not.toBe(0);
  ok(inHost("echo 1.4.0 > /tmp/image-version"));
  ok(deploy("tiles"));
  const record = ok(inHost("cat /opt/apps/beacon-production-tiles/current/.release/release.env"));
  expect(record).toContain(`RELEASE_VERSION=1.4.0\nRELEASE_COMMIT=${built}\nRELEASE_REPOSITORY=https://git.lighthouse.example/tiles.git\n`);
  expect(JSON.parse(ok(run("bash", ["-c", showCommand("tiles")], { env: viaSsh() })))).toMatchObject({ app: "lighthouse::Beacon.tiles", revision: built, version: "1.4.0", created: "2026-01-31T09:30:00Z", model: "sha256:feed" });
  expect(record).toContain("RELEASE_IMAGE=registry.lighthouse.example/beacon/tiles@sha256:abc");
  expect(ok(inHost("cat /tmp/docker-run"))).toEndWith("--env RELEASE_VERSION registry.lighthouse.example/beacon/tiles@sha256:abc");
  expect(ok(inHost("cat /tmp/docker-migrate"))).toContain(`--name beacon-production-tiles-migrate-${git("rev-parse", "HEAD")} `);
}, 120_000);

live("an image's migration gets migrate.env's value as written, over the one the unit has", () => {
  const release = join(GOLDEN, "deploy/host/production/beacon/beacon-01/tiles/release");
  const unit = readFileSync(join(release, "units/beacon-production-tiles-migrate@.service"), "utf8");
  const password = `p $w"d`;
  const migrateEnv = join(scratch, "migrate.env");
  writeFileSync(migrateEnv, `DB_PASSWORD=${password}\n`);
  const args = [...unit.matchAll(/--env-file (\S+)/g)].flatMap(([, path]) => ["--env-file", path!.endsWith("/migrate.env") ? migrateEnv : join(release, "migrate.names")]);
  const got = ok(
    run("docker", ["run", "--rm", "--network", "none", ...args, "--entrypoint", "printenv", IMAGE, "DB_PASSWORD", "DB_HOST", "RELEASE_APP"], {
      env: { ...process.env, DB_PASSWORD: "the app's", DB_HOST: "db.lighthouse.example", RELEASE_APP: "lighthouse::Beacon.tiles" },
    }),
  );
  expect(got.split("\n")).toEqual([password, "db.lighthouse.example", "lighthouse::Beacon.tiles"]);
}, 60_000);

live("a workstation: user units, no root, deploy and roll back", () => {
  ok(inHost(`systemctl start user@${KEEPER}.service`));
  const tar = spawnSync("tar", ["-cf", "-", "-C", repo, "."], { maxBuffer: 1 << 28 });
  const copied = spawnSync("docker", ["exec", "-i", "-u", "keeper", container, "sh", "-c", "mkdir /srv/keeper/beacon && tar -xf - --no-same-owner -C /srv/keeper/beacon"], { input: tar.stdout });
  expect(copied.status).toBe(0);
  ok(inHost("systemctl stop beacon-production-api.service")); // it has the port
  ok(asKeeper(`mkdir -p ~/apps/beacon-development-api && umask 077 && printf '%s' ${`'${ENV.replace(/'/g, "'\\''")}'`} > ~/apps/beacon-development-api/app.env`));
  const here = "bash ~/beacon/deploy/host/development/beacon/workstation/api/deploy.sh";
  // The workstation's database is in the same cluster, provisioned as the account, which may act as its administrator.
  const provisioned = ok(asKeeper("PATH=/usr/bin:/bin bash ~/beacon/deploy/host/development/beacon/workstation/db/provision.sh"));
  expect(provisioned).toContain("provisioned: /srv/keeper/apps/beacon-development-db");
  ok(asKeeper("PATH=/usr/bin:/bin bash ~/beacon/deploy/host/development/beacon/workstation/media/provision.sh"));

  const good = ok(asKeeper("git -C ~/beacon rev-parse HEAD"));
  expect(ok(asKeeper(here))).toContain(`release ${good} is running`);
  expect(answer()).toMatchObject({ RELEASE_COMMIT: good, uid: KEEPER });
  expect(ok(asKeeper("ls ~/.config/systemd/user"))).toContain("beacon-development-api.service");

  ok(asKeeper("cd ~/beacon && echo 503 > app/health && git -c user.name=t -c user.email=t@lighthouse.example commit -qam sick"));
  const failed = asKeeper(here);
  expect(failed.status).toBe(1);
  expect(failed.out).toContain(`rolled back: release ${good} is running again`);
  expect(answer()["RELEASE_COMMIT"]).toBe(good);
  expect(inHost(here.replace("~", "/srv/keeper")).status).not.toBe(0); // and not as root
}, 120_000);
