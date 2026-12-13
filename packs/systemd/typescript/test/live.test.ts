// The golden deploy scripts run for real when MO_SYSTEMD_LIVE=1 (the `estate` lane), against a
// throwaway container whose PID 1 is systemd (host/Dockerfile) and never against this machine.
//
// The container gets no privilege and nothing of the host's: no --privileged, no added capability,
// no mount, private cgroups (writable inside it only), tmpfs for /run and /tmp, no published port.
// The server's deploy.sh runs here and reaches it through an `ssh` of this test's own, first on
// PATH, that is `docker exec` into that container; the workstation's runs inside it.
//
// One test gives the deployed app a database: a PostgreSQL container beside the host, on Docker's
// default network with no published port, set up by the delivery pack's script (beacon_db.sql).
// That is all this pack shows of a deployed app's resources; the compose pack's live tests try the
// grants. NOT PROVED HERE: object stores, SFTP, files and how a file's completion is signalled,
// Kafka, MongoDB, OpenSearch and RabbitMQ.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GOLDEN, LIVE } from "./golden.js";

const IMAGE = "mo-systemd-host:test";
const prefix = process.env["MO_SYSTEMD_LIVE_PREFIX"] ?? `mo-systemd-live-${process.pid}`;
const container = `${prefix}-host`;
const database = `${prefix}-db`;
const scratch = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-systemd-live-"));
const repo = join(scratch, "repo");
const API = "/opt/apps/beacon-production-api";
const ENV = "DB_HOST=db.lighthouse.example\nDB_PORT=5432\nDB_PASSWORD='p $w\"d'\n";

interface Result {
  readonly status: number | null;
  readonly out: string;
}

function run(cmd: string, args: readonly string[], options: { input?: string | undefined; cwd?: string; env?: NodeJS.ProcessEnv } = {}): Result {
  const r = spawnSync(cmd, args, { encoding: "utf8", ...options });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

function ok(r: Result): string {
  if (r.status !== 0) throw new Error(`exit ${r.status}:\n${r.out}`);
  return r.out.trim();
}

const git = (...args: string[]): string =>
  ok(run("git", ["-c", "user.name=test", "-c", "user.email=test@lighthouse.example", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-C", repo, ...args]));
const inHost = (script: string, input?: string): Result => run("docker", ["exec", "-i", container, "bash", "-c", script], input === undefined ? {} : { input });
const asKeeper = (script: string): Result =>
  run("docker", ["exec", "-i", "-u", "keeper", "-e", "HOME=/srv/keeper", "-e", "XDG_RUNTIME_DIR=/run/user/1000", container, "bash", "-c", script]);

/** Commits the app with these files changed, and returns the commit. */
function commit(message: string, files: Record<string, string> = {}): string {
  for (const [path, content] of Object.entries(files)) writeFileSync(join(repo, path), content);
  git("add", "-A");
  git("commit", "--quiet", "--allow-empty", "-m", message);
  return git("rev-parse", "HEAD");
}

/** Runs a production app's deploy.sh here, its ssh replaced. */
function deploy(app: string, ref = "HEAD"): Result {
  return run("bash", [join(repo, `deploy/host/production/beacon/beacon-01/${app}/deploy.sh`), ref], {
    env: { PATH: `${join(scratch, "bin")}:${process.env["PATH"]}`, HOME: scratch, TMPDIR: scratch },
  });
}

const answer = (): Record<string, unknown> => JSON.parse(ok(inHost("curl -s http://127.0.0.1:8080/"))) as Record<string, unknown>;
const current = (): string => ok(inHost(`readlink ${API}/current`));
const mainPid = (): string => ok(inHost("systemctl show --property=MainPID --value beacon-production-api.service"));
const releases = (): string[] => ok(inHost(`ls -A ${API}/releases`)).split("\n").sort();

beforeAll(async () => {
  if (!LIVE) return;
  const dockerfile = join(import.meta.dir, "host");
  // Run by its id: another checkout's run may give the tag to its own build at any moment.
  ok(run("docker", ["build", "--quiet", "--tag", IMAGE, "--iidfile", join(scratch, "image"), dockerfile]));
  const image = readFileSync(join(scratch, "image"), "utf8").trim();
  ok(
    run("docker", [
      "run", "--detach", "--rm", "--name", container,
      "--cap-drop", "MKNOD", "--cap-drop", "NET_RAW", "--cgroupns", "private", "--security-opt", "writable-cgroups=true",
      "--tmpfs", "/run", "--tmpfs", "/run/lock", "--tmpfs", "/tmp", "--tmpfs", "/opt:mode=755,size=64m", "--env", "container=docker", image,
    ]),
  );
  for (let i = 0; ; i++) {
    const state = inHost("systemctl is-system-running").out.trim();
    if (state === "running") break;
    if (i === 60) throw new Error(`the container's systemd is "${state}":\n${inHost("systemctl --failed --no-pager").out}`);
    await Bun.sleep(500);
  }
  mkdirSync(join(scratch, "bin"));
  writeFileSync(join(scratch, "bin/ssh"), `#!/bin/sh\nwhile [ "$1" = -o ]; do shift 2; done\n[ "$1" = deploy@beacon-01.lighthouse.example ] || exit 64\nshift\nexec docker exec -i ${container} bash -c "$*"\n`);
  chmodSync(join(scratch, "bin/ssh"), 0o755);
  cpSync(GOLDEN, repo, { recursive: true });
  cpSync(join(import.meta.dir, "host/app"), join(repo, "app"), { recursive: true });
  git("init", "--quiet");
  git("remote", "add", "origin", "https://someone:a-token@git.lighthouse.example/beacon.git");
  commit("one");
  git("tag", "v1.0.0");
}, 300_000);

afterAll(() => {
  if (LIVE) run("docker", ["rm", "--force", "--volumes", container, database]);
  rmSync(scratch, { recursive: true, force: true });
});

const live = test.skipIf(!LIVE);

live("the container has no privilege and nothing of the host's", () => {
  const [c] = JSON.parse(ok(run("docker", ["inspect", container]))) as [{ HostConfig: Record<string, unknown>; Mounts: { Type: string }[] }];
  expect(c.HostConfig).toMatchObject({ Privileged: false, CapAdd: null, Binds: null, Devices: [], PidMode: "", CgroupnsMode: "private" });
  expect(["bridge", "default"]).toContain(c.HostConfig["NetworkMode"] as string);
  expect(c.Mounts.filter((m) => m.Type === "bind")).toEqual([]);
});

live("a server: deploys, swaps, rolls back on a failing health check, and prunes", () => {
  const one = git("rev-parse", "v1.0.0");

  // Nothing is built or copied while the variables' file is missing, incomplete or open to everyone.
  const noFile = deploy("api");
  expect(noFile.status).toBe(1);
  expect(noFile.out).toContain(`${API}/app.env does not exist`);
  ok(inHost(`mkdir -p ${API} && cat > ${API}/app.env`, "DB_HOST=x\n"));
  expect(deploy("api").out).toContain("does not set DB_PASSWORD DB_PORT");
  ok(inHost(`cat > ${API}/app.env`, ENV));
  expect(deploy("api").out).toContain("has mode 644");
  ok(inHost(`chmod 600 ${API}/app.env; test ! -e ${API}/releases`));

  // The first release.
  const first = ok(deploy("api"));
  expect(first).toContain(`release ${one} is running`);
  expect(answer()).toMatchObject({ RELEASE_PROJECT: "lighthouse::Beacon", RELEASE_VERSION: "v1.0.0", RELEASE_COMMIT: one, DB_NAME: "beacon_db", DB_PASSWORD: 'p $w"d' });
  expect(answer()["uid"]).toBe(Number(ok(inHost("id -u beacon"))));
  expect(ok(inHost(`cat ${API}/current/.release/release.env`)).split("\n")).toEqual([
    "RELEASE_PROJECT=lighthouse::Beacon",
    "RELEASE_APP=lighthouse::Beacon.api",
    "RELEASE_ENVIRONMENT=Production",
    "RELEASE_VERSION=v1.0.0",
    `RELEASE_COMMIT=${one}`,
    "RELEASE_REPOSITORY=https://git.lighthouse.example/beacon.git",
    `RELEASE_DEPLOY_COMMIT=${one}`,
  ]);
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

live("a server: the app reads and writes its database as its own role, with a password only app.env holds", async () => {
  const password = `p $w"d-${randomBytes(12).toString("hex")}`;
  ok(
    run("docker", [
      "run", "--detach", "--rm", "--name", database, "--tmpfs", "/var/lib/postgresql:size=2g", "--env", "POSTGRES_PASSWORD",
      "postgres:18", "-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off",
    ], { env: { ...process.env, POSTGRES_PASSWORD: randomBytes(12).toString("hex") } }),
  );
  // Over TCP: the server the image sets itself up with listens on the socket only.
  for (let i = 0; run("docker", ["exec", database, "pg_isready", "-q", "-h", "127.0.0.1", "-U", "postgres"]).status !== 0; i++) {
    if (i === 60) throw new Error(`PostgreSQL did not start:\n${run("docker", ["logs", database]).out}`);
    await Bun.sleep(500);
  }
  const asAdmin = (sql: string): string => ok(run("docker", ["exec", "-i", database, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "postgres"], { input: sql }));
  asAdmin(readFileSync(join(import.meta.dir, "beacon_db.sql"), "utf8"));
  // The model has no owner role, so the administrator migrates; the api's rights come from the script's default privileges.
  asAdmin(`ALTER ROLE beacon_api PASSWORD '${password}';\n\\connect beacon_db\nCREATE TABLE app.lamps (id uuid PRIMARY KEY);\n`);
  const address = ok(run("docker", ["inspect", "--format", "{{.NetworkSettings.Networks.bridge.IPAddress}}", database]));
  const appEnv = (value: string) => ok(inHost(`mkdir -p ${API} && umask 077 && cat > ${API}/app.env`, `DB_HOST=${address}\nDB_PORT=5432\nDB_PASSWORD='${value}'\n`));
  const lamps = (): unknown => JSON.parse(ok(inHost("curl -s http://127.0.0.1:8080/lamps")));

  appEnv(password);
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
  expect(ok(inHost("journalctl --no-pager --output=cat --unit beacon-production-tidy.service"))).toContain("tidied v1.0.0-");
}, 120_000);

// No Docker runs in the container, so a script stands in for it there: what is checked is what
// deploy.sh and the unit ask of it.
const DOCKER = String.raw`#!/bin/sh
case "$1 $2 $4" in
  *RepoDigests*) echo registry.lighthouse.example/beacon/tiles@sha256:abc ;;
  *image.revision*) cat /tmp/image-revision 2>/dev/null || echo ;;
  *image.source*) echo https://git.lighthouse.example/tiles.git ;;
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
  ok(inHost("echo 0123abc > /tmp/image-revision"));
  ok(deploy("tiles"));
  const record = ok(inHost("cat /opt/apps/beacon-production-tiles/current/.release/release.env"));
  expect(record).toContain("RELEASE_VERSION=1.4.0\nRELEASE_COMMIT=0123abc\nRELEASE_REPOSITORY=https://git.lighthouse.example/tiles.git\n");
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
  ok(inHost("systemctl start user@1000.service"));
  const tar = spawnSync("tar", ["-cf", "-", "-C", repo, "."], { maxBuffer: 1 << 28 });
  const copied = spawnSync("docker", ["exec", "-i", "-u", "keeper", container, "sh", "-c", "mkdir /srv/keeper/beacon && tar -xf - --no-same-owner -C /srv/keeper/beacon"], { input: tar.stdout });
  expect(copied.status).toBe(0);
  ok(inHost("systemctl stop beacon-production-api.service")); // it has the port
  ok(asKeeper(`mkdir -p ~/apps/beacon-development-api && umask 077 && printf '%s' ${`'${ENV.replace(/'/g, "'\\''")}'`} > ~/apps/beacon-development-api/app.env`));
  const here = "bash ~/beacon/deploy/host/development/beacon/workstation/api/deploy.sh";

  const good = ok(asKeeper("git -C ~/beacon rev-parse HEAD"));
  expect(ok(asKeeper(here))).toContain(`release ${good} is running`);
  expect(answer()).toMatchObject({ RELEASE_COMMIT: good, uid: 1000 });
  expect(ok(asKeeper("ls ~/.config/systemd/user"))).toContain("beacon-development-api.service");

  ok(asKeeper("cd ~/beacon && echo 503 > app/health && git -c user.name=t -c user.email=t@lighthouse.example commit -qam sick"));
  const failed = asKeeper(here);
  expect(failed.status).toBe(1);
  expect(failed.out).toContain(`rolled back: release ${good} is running again`);
  expect(answer()["RELEASE_COMMIT"]).toBe(good);
  expect(inHost(here.replace("~", "/srv/keeper")).status).not.toBe(0); // and not as root
}, 120_000);
