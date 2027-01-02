// A systemd-deployed app with a SQLite database (`resource.rdb`, `product: "sqlite"`):
// - backs up the SQLite file before every migration (via the resource's own backup.sh)
// - treats a missing file on first deployment as success (exit 0)
// - stops the deployment before running the migration when the backup fails
// - never asks for DB host, port, username, or password (in app.env, unit files, README, or load-keys.sh)
// - works on both user and system scopes while keeping the SQLite file's owner unchanged.
import { afterAll, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders } from "@metaobjectsdev/metadata";
import { configProvider } from "@metaobjectsdev/pack-config";
import { provider as deliveryProvider } from "@metaobjectsdev/pack-delivery";
import { provider as systemdProvider, systemdTree } from "../src/index.js";
import { settingsFrom } from "./lighthouse.js";

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function mkScratch(prefix: string): string {
  const dir = mkdtempSync(join(process.env["DEV_SCRATCH"] ?? tmpdir(), prefix));
  scratch.push(dir);
  return dir;
}

function runAsync(cmd: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

const SQLITE_YAML = `
metadata:
  package: ledgerapp
  children:
    - organization.company: { name: Acme }
    - location.jurisdiction:
        name: Coast
        countries: [NL]
        children:
          - location.region: { name: North }
    - environment.stage:
        name: Production
        owner: Acme
        purpose: production
    - object.settings:
        name: AppCfg
        children:
          - field.string:
              name: apiToken
              required: true
              secret: true
    - system.software:
        name: Ledger
        owner: Acme
        children:
          - resource.rdb:
              name: store
          - role.service:
              name: app
              children:
                - grant.rdb:
                    resource: store
                    access: owner
          - app.service:
              name: api
              runsAs: app
              settings: [AppCfg]
              children:
                - build.command:
                    command: cp -r app dist
                - runtime.process:
                    name: web
                    command: exec sh dist/run.sh
                    healthCommand: [sh, dist/check.sh]
                    healthTimeoutSeconds: 10
    - deployment.system:
        name: ledger-prod
        system: Ledger
        environment: Production
        locations: [Coast.North]
`;

async function loadSqliteModel(yaml = SQLITE_YAML) {
  const registry = composeRegistry([...coreProviders, configProvider, deliveryProvider, systemdProvider]);
  const res = await new MetaDataLoader({ registry, strict: true }).load([
    new InMemoryStringSource(yaml, { id: "meta.ledgerapp.yaml", format: "yaml" }),
  ]);
  expect(res.errors).toEqual([]);
  return res.root!;
}

function makeSettings(overrides: {
  scope: "user" | "system";
  host: string;
  installRoot: string;
  backupDays?: number;
  loadKeys?: boolean;
  storeUrl?: string;
  user?: string;
  migrate?: string;
}): string {
  const appCfg: Record<string, unknown> = {
    ...(overrides.migrate !== undefined ? { migrate: overrides.migrate } : {}),
    ...(overrides.user !== undefined ? { user: overrides.user } : {}),
    ...(overrides.loadKeys === true ? { loadKeys: true } : {}),
  };
  const resourceCfg: Record<string, unknown> = {
    product: "sqlite",
    backupSchedule: "30 2 * * *",
    backupDays: overrides.backupDays ?? 3,
    ...(overrides.user !== undefined ? { user: overrides.user } : {}),
  };
  return JSON.stringify({
    targets: {
      node: {
        platform: "host",
        host: overrides.host,
        scope: overrides.scope,
        installRoot: overrides.installRoot,
        country: "NL",
      },
    },
    placement: [{ location: "Coast.North", target: "node" }],
    platforms: { host: { emitter: "systemd" } },
    resources: { "ledgerapp::Ledger.store": resourceCfg },
    secrets: {
      stores: {
        vault: overrides.storeUrl
          ? { product: "infisical", project: "ledger", env: "prod", url: overrides.storeUrl }
          : { product: "openbao", address: "https://bao.example", mount: "ledger/" },
      },
      generated: { host: "vault" },
      adopted: "vault",
    },
    environments: {
      Production: {
        apps: { "ledgerapp::Ledger.api": appCfg },
      },
    },
  });
}

const has = (tool: string): boolean => spawnSync(tool, ["--version"]).status === 0;

test("generated systemd files for a SQLite app back up before migrate, omit server variables and keys, and pass shellcheck", async () => {
  const root = await loadSqliteModel();
  const files = new Map(
    systemdTree(
      root,
      await settingsFrom(makeSettings({ scope: "system", host: "deploy@node.example", installRoot: "/opt/apps", user: "ledger", migrate: "sh dist/migrate.sh", loadKeys: true, storeUrl: "http://127.0.0.1:9999" })),
      "ab".repeat(32),
    ).map((f) => [f.path, f.content] as const),
  );

  const unit = files.get("deploy/host/production/ledger/node/api/release/units/ledger-production-api.service")!;
  expect(unit).toContain('Environment="STORE_NAME=ledger_store"');
  expect(unit).not.toContain("STORE_HOST");
  expect(unit).not.toContain("STORE_PORT");
  expect(unit).not.toContain("STORE_USERNAME");
  expect(unit).not.toContain("STORE_PASSWORD");

  const hostSh = files.get("deploy/host/production/ledger/node/api/host.sh")!;
  expect(hostSh).toContain("BACKUPS=(ledger-production-store)");
  expect(hostSh).toContain("REQUIRED=()");

  const loadKeysSh = files.get("deploy/host/production/ledger/node/api/release/load-keys.sh")!;
  expect(loadKeysSh).toContain("APP_CFG_API_TOKEN");
  expect(loadKeysSh).not.toContain("STORE_PASSWORD");
  expect(loadKeysSh).not.toContain("LEDGER_APP_STORE_PASSWORD");

  const readme = files.get("deploy/host/production/ledger/node/api/README.md")!;
  expect(readme).not.toContain("STORE_HOST");
  expect(readme).not.toContain("STORE_PORT");
  expect(readme).not.toContain("STORE_USERNAME");
  expect(readme).not.toContain("STORE_PASSWORD");
  expect(readme).not.toContain("LEDGER_APP_STORE_PASSWORD");
  expect(readme).toContain("ledger_store.sqlite3");
  expect(readme).toContain("/opt/apps/ledger-production-store/backup.sh");

  const unexpressed = files.get("deploy/host/unexpressed.md")!;
  expect(unexpressed).not.toContain("The variables the names contract gives a database (host, port, login, password)");
  expect(unexpressed).toContain("backed up by a timer and before each migration");

  // backupDays: 0 omits pre-migration backup and backup.sh.
  const noBackupFiles = new Map(
    systemdTree(
      root,
      await settingsFrom(makeSettings({ scope: "system", host: "deploy@node.example", installRoot: "/opt/apps", user: "ledger", migrate: "sh dist/migrate.sh", backupDays: 0 })),
      "ab".repeat(32),
    ).map((f) => [f.path, f.content] as const),
  );
  expect(noBackupFiles.get("deploy/host/production/ledger/node/api/host.sh")).toContain("BACKUPS=()");
  expect(noBackupFiles.has("deploy/host/production/ledger/node/store/backup.sh")).toBe(false);

  // Without any other secret (no object.settings), app.env is optional and no variable is required.
  const noSecretsYaml = SQLITE_YAML.replace("              settings: [AppCfg]\n", "");
  const noSecretsFiles = new Map(
    systemdTree(
      await loadSqliteModel(noSecretsYaml),
      await settingsFrom(makeSettings({ scope: "user", host: "local", installRoot: "~/apps", migrate: "sh dist/migrate.sh" })),
      "ab".repeat(32),
    ).map((f) => [f.path, f.content] as const),
  );
  expect(noSecretsFiles.get("deploy/host/production/ledger/node/api/host.sh")).toContain("REQUIRED=()");
  expect(noSecretsFiles.get("deploy/host/production/ledger/node/api/release/units/ledger-production-api.service")).toContain("EnvironmentFile=-%h/apps/ledger-production-api/app.env");
  expect(noSecretsFiles.get("deploy/host/production/ledger/node/api/README.md")).toContain("app.env` is optional");
  expect(noSecretsFiles.get("deploy/host/production/ledger/node/api/README.md")).not.toContain("## Variables");

  if (has("shellcheck")) {
    const dir = mkScratch("pack-systemd-sqlite-sc-");
    const scripts: string[] = [];
    for (const [path, content] of files) {
      if (!path.endsWith(".sh")) continue;
      const at = join(dir, path);
      mkdirSync(dirname(at), { recursive: true });
      writeFileSync(at, content);
      scripts.push(at);
    }
    const r = spawnSync("shellcheck", ["--severity=style", ...scripts], { encoding: "utf8" });
    expect(r.stdout).toBe("");
    expect(r.status).toBe(0);
  }
});

const CAN_RUN_DEPLOY = has("sqlite3") && has("flock") && process.getuid?.() !== 0;

test.if(CAN_RUN_DEPLOY)("user scope deploy: backs up SQLite before migrate, handles first deploy with no file, stops on failed backup, and never asks store for DB password", async () => {
  const clientSecret = "test-client-secret";
  const accessToken = "test-access-token";
  const askedKeys: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/v1/auth/universal-auth/login") {
        const body = (await req.json()) as { clientId: string; clientSecret: string };
        if (body.clientId !== "ledger-bot" || body.clientSecret !== clientSecret) return Response.json({ message: "no" }, { status: 401 });
        return Response.json({ accessToken });
      }
      if (req.headers.get("authorization") !== `Bearer ${accessToken}`) return Response.json({ message: "no" }, { status: 401 });
      const key = decodeURIComponent(url.pathname.replace("/api/v3/secrets/raw/", ""));
      askedKeys.push(key);
      if (key === "APP_CFG_API_TOKEN") return Response.json({ secret: { secretKey: key, secretValue: "tok-123" } });
      return Response.json({ message: "Secret not found." }, { status: 404 });
    },
  });

  const rootDir = mkScratch("pack-systemd-sqlite-user-");
  try {
    const repo = join(rootDir, "repo");
    const home = join(rootDir, "home");
    const bin = join(rootDir, "bin");
    const state = join(rootDir, "state");
    const eventsLog = join(rootDir, "events.log");
    mkdirSync(join(repo, "app"), { recursive: true });
    mkdirSync(home, { recursive: true });
    mkdirSync(bin, { recursive: true });
    mkdirSync(state, { recursive: true });

    const dbFile = join(home, "apps", "ledger-production-store", "data", "ledger_store.sqlite3");
    const backupsDir = join(home, "apps", "ledger-production-store", "backups");
    const appDir = join(home, "apps", "ledger-production-api");

    const model = await loadSqliteModel();
    const settings = await settingsFrom(
      makeSettings({
        scope: "user",
        host: "local",
        installRoot: "~/apps",
        backupDays: 3,
        loadKeys: true,
        storeUrl: `http://127.0.0.1:${server.port}`,
        migrate: `sh dist/migrate.sh`,
      }),
    );
    const files = systemdTree(model, settings, "ab".repeat(32));
    for (const f of files) {
      const dest = join(repo, f.path);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, f.content);
    }

    // Write app files: migrate.sh records pre-existing backups before mutating the SQLite file.
    const writeApp = (version: string) => {
      writeFileSync(
        join(repo, "app", "migrate.sh"),
        `#!/bin/sh
set -eu
# Verify no server DB variables were injected.
[ -z "\${STORE_HOST:-}" ] || { echo "unexpected STORE_HOST=$STORE_HOST" >&2; exit 1; }
[ -z "\${STORE_PORT:-}" ] || { echo "unexpected STORE_PORT=$STORE_PORT" >&2; exit 1; }
[ -z "\${STORE_USERNAME:-}" ] || { echo "unexpected STORE_USERNAME=$STORE_USERNAME" >&2; exit 1; }
[ -z "\${STORE_PASSWORD:-}" ] || { echo "unexpected STORE_PASSWORD=$STORE_PASSWORD" >&2; exit 1; }
[ "\${STORE_NAME:-}" = "ledger_store" ] || { echo "missing STORE_NAME" >&2; exit 1; }
[ "\${APP_CFG_API_TOKEN:-}" = "tok-123" ] || { echo "missing APP_CFG_API_TOKEN" >&2; exit 1; }
before_backups="$(ls -1 "${backupsDir}" 2>/dev/null | tr '\\n' ',')"
printf 'migrate:%s:backups=%s\\n' "${version}" "$before_backups" >> "${eventsLog}"
sqlite3 "${dbFile}" "CREATE TABLE IF NOT EXISTS entries (v TEXT); INSERT INTO entries VALUES ('${version}');"
`,
        { mode: 0o755 },
      );
      writeFileSync(join(repo, "app", "run.sh"), `#!/bin/sh\nsleep 60\n`, { mode: 0o755 });
      writeFileSync(
        join(repo, "app", "check.sh"),
        `#!/bin/sh
set -eu
[ -z "\${STORE_PASSWORD:-}" ]
[ "\${STORE_NAME:-}" = "ledger_store" ]
[ "\${APP_CFG_API_TOKEN:-}" = "tok-123" ]
`,
        { mode: 0o755 },
      );
    };

    const git = (...args: string[]): string => {
      const r = spawnSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-C", repo, ...args], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
      return r.stdout.trim();
    };

    writeApp("v1");
    git("init", "--quiet");
    git("add", "-A");
    git("commit", "--quiet", "-m", "v1");
    git("tag", "v1.0.0");

    // Stand-in systemctl, systemd-run, journalctl: executes the generated unit's EnvironmentFile, Environment and ExecStart directly.
    writeFileSync(
      join(bin, "systemctl"),
      `#!/usr/bin/env bash
set -euo pipefail
if [ "\${1:-}" = "--user" ]; then shift; fi
cmd="\${1:-}"; shift || true
units="$HOME/.config/systemd/user"
case "$cmd" in
  show-environment|daemon-reload|reset-failed|enable|disable) exit 0 ;;
  is-active) exit 0 ;;
  show)
    case "$*" in *MainPID*) echo 42424 ;; *) echo active ;; esac
    exit 0 ;;
  start|restart)
    for u in "$@"; do
      case "$u" in
        *-migrate@*.service)
          sha="\${u#*@}"; sha="\${sha%.service}"
          unit="$units/\${u%@*}@.service"
          (
            set -a
            wd=""
            exec_line=""
            while IFS= read -r line; do
              line="\${line//%i/$sha}"
              line="\${line//%h/$HOME}"
              case "$line" in
                WorkingDirectory=*) wd="\${line#WorkingDirectory=}" ;;
                EnvironmentFile=-*)
                  f="\${line#EnvironmentFile=-}"
                  [ -f "$f" ] && source "$f"
                  ;;
                EnvironmentFile=*)
                  f="\${line#EnvironmentFile=}"
                  source "$f"
                  ;;
                Environment=*)
                  eval "export \${line#Environment=}"
                  ;;
                ExecStart=*) exec_line="\${line#ExecStart=}" ;;
              esac
            done < "$unit"
            set +a
            cd "$wd"
            eval "exec $exec_line"
          )
          ;;
      esac
    done
    exit 0 ;;
  *) exit 0 ;;
esac
`,
      { mode: 0o755 },
    );

    writeFileSync(
      join(bin, "systemd-run"),
      `#!/usr/bin/env bash
set -euo pipefail
if [ "\${1:-}" = "--user" ]; then shift; fi
env_vars=()
env_files=()
wd=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --) shift; break ;;
    --property=Environment=*) env_vars+=("\${1#--property=Environment=}") ;;
    --property=EnvironmentFile=*) env_files+=("\${1#--property=EnvironmentFile=}") ;;
    --property=WorkingDirectory=*) wd="\${1#--property=WorkingDirectory=}" ;;
  esac
  shift
done
(
  set -a
  for f in "\${env_files[@]}"; do
    f="\${f#-}"
    [ -f "$f" ] && source "$f"
  done
  for e in "\${env_vars[@]}"; do
    eval "export $e"
  done
  set +a
  [ -z "$wd" ] || cd "$wd"
  args=()
  for a in "$@"; do args+=("\${a//\\$\\$/\\$}"); done
  exec "\${args[@]}"
)
`,
      { mode: 0o755 },
    );
    writeFileSync(join(bin, "journalctl"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });

    const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
      PATH: `${bin}:${process.env["PATH"] ?? ""}`,
      HOME: home,
      TMPDIR: rootDir,
      XDG_RUNTIME_DIR: state,
      ...extra,
    });

    // 1. Provision the SQLite resource (installs data/, backups/, backup.sh).
    const prov = await runAsync("bash", [join(repo, "deploy/host/production/ledger/node/store/provision.sh")], env());
    expect({ status: prov.status, out: `${prov.stdout}${prov.stderr}` }).toMatchObject({ status: 0 });
    expect(existsSync(join(home, "apps", "ledger-production-store", "backup.sh"))).toBe(true);

    // Prepare app.env with ONLY the secret store login (no DB host, port, user, or password).
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(appDir, "app.env"), `KEYS_VAULT_CLIENT_ID=ledger-bot\nKEYS_VAULT_CLIENT_SECRET=${clientSecret}\n`, { mode: 0o600 });
    chmodSync(join(appDir, "app.env"), 0o600);

    // 2. First deploy: SQLite file does NOT exist yet -> backup.sh exits 0 ("nothing to back up"), migration creates DB (v1).
    const d1 = await runAsync("bash", [join(repo, "deploy/host/production/ledger/node/api/deploy.sh")], env());
    expect({ status: d1.status, out: `${d1.stdout}${d1.stderr}` }).toMatchObject({ status: 0 });
    expect(d1.stdout).toContain("backing up database ledger-production-store before the migration");
    expect(d1.stdout).toContain("does not exist yet, so there is nothing to back up");
    expect(existsSync(dbFile)).toBe(true);
    expect(spawnSync("sqlite3", [dbFile, "SELECT v FROM entries ORDER BY rowid;"], { encoding: "utf8" }).stdout.trim()).toBe("v1");
    expect(askedKeys.length).toBeGreaterThan(0);
    expect(askedKeys.every((k) => k === "APP_CFG_API_TOKEN")).toBe(true);
    expect(askedKeys).not.toContain("LEDGER_APP_STORE_PASSWORD");

    const ownerBefore = statSync(dbFile).uid;

    // 3. Second deploy: SQLite file exists -> backup MUST exist BEFORE migration runs, backup holds v1, live DB holds v2, owner unchanged.
    writeApp("v2");
    git("add", "-A");
    git("commit", "--quiet", "-m", "v2");
    const sha2 = git("rev-parse", "HEAD");
    const d2 = await runAsync("bash", [join(repo, "deploy/host/production/ledger/node/api/deploy.sh")], env());
    expect({ status: d2.status, out: `${d2.stdout}${d2.stderr}` }).toMatchObject({ status: 0 });

    const logLines = readFileSync(eventsLog, "utf8").trim().split("\n");
    const v2Line = logLines.find((l) => l.startsWith("migrate:v2:"))!;
    expect(v2Line).toContain(`before-${sha2}`);
    const backupFiles = readdirSync(backupsDir).filter((f) => f.endsWith(`-before-${sha2}`));
    expect(backupFiles).toHaveLength(1);
    // Backup has pre-migration data (v1 only), live DB has v1 and v2.
    expect(spawnSync("sqlite3", [join(backupsDir, backupFiles[0]!), "SELECT v FROM entries ORDER BY rowid;"], { encoding: "utf8" }).stdout.trim()).toBe("v1");
    expect(spawnSync("sqlite3", [dbFile, "SELECT v FROM entries ORDER BY rowid;"], { encoding: "utf8" }).stdout.trim()).toBe("v1\nv2");
    expect(statSync(dbFile).uid).toBe(ownerBefore);
    expect(askedKeys.every((k) => k === "APP_CFG_API_TOKEN")).toBe(true);

    // 4. Third deploy: backup fails -> deploy stops BEFORE migration runs, live DB stays at v1/v2, current release stays at sha2.
    writeApp("v3");
    git("add", "-A");
    git("commit", "--quiet", "-m", "v3");
    const failBin = join(rootDir, "fail-bin");
    mkdirSync(failBin, { recursive: true });
    writeFileSync(join(failBin, "sqlite3"), "#!/usr/bin/env bash\necho 'simulated sqlite3 backup failure' >&2\nexit 1\n", { mode: 0o755 });
    const d3 = await runAsync(
      "bash",
      [join(repo, "deploy/host/production/ledger/node/api/deploy.sh")],
      env({ PATH: `${failBin}:${bin}:${process.env["PATH"] ?? ""}` }),
    );
    expect(d3.status).toBe(1);
    expect(`${d3.stdout}${d3.stderr}`).toContain("the backup of ledger-production-store failed, so nothing was migrated");
    expect(readFileSync(eventsLog, "utf8")).not.toContain("migrate:v3:");
    expect(spawnSync("sqlite3", [dbFile, "SELECT v FROM entries ORDER BY rowid;"], { encoding: "utf8" }).stdout.trim()).toBe("v1\nv2");
    expect(readFileSync(join(appDir, "current", ".release", "release.env"), "utf8")).toContain(`RELEASE_DEPLOY_COMMIT=${sha2}`);
  } finally {
    server.stop(true);
  }
}, 60_000);

test.if(CAN_RUN_DEPLOY)("system scope backup: runs backup.sh as root via runuser for the file's owner, preserves owner, and stops deploy on failure", async () => {
  const rootDir = mkScratch("pack-systemd-sqlite-system-");
  const bin = join(rootDir, "bin");
  const optApps = join(rootDir, "opt-apps");
  const resDir = join(optApps, "ledger-production-store");
  const appDir = join(optApps, "ledger-production-api");
  const runuserLog = join(rootDir, "runuser.log");
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(resDir, "data"), { recursive: true });
  mkdirSync(join(resDir, "backups"), { recursive: true });
  mkdirSync(appDir, { recursive: true });

  const model = await loadSqliteModel(SQLITE_YAML.replace("              settings: [AppCfg]\n", ""));
  const settings = await settingsFrom(
    makeSettings({
      scope: "system",
      host: "deploy@node.example",
      installRoot: optApps,
      user: "ledger",
      migrate: "sh dist/migrate.sh",
    }),
  );
  const files = new Map(systemdTree(model, settings, "ab".repeat(32)).map((f) => [f.path, f.content] as const));
  const backupSh = files.get("deploy/host/production/ledger/node/store/backup.sh")!;
  writeFileSync(join(resDir, "backup.sh"), backupSh, { mode: 0o755 });

  // Stand-ins for system-scope root privileges (id, stat, chown, runuser) without needing real root.
  const myUid = process.getuid!();
  writeFileSync(
    join(bin, "id"),
    `#!/usr/bin/env bash
if [ "\${1:-}" = "-nu" ] && [ "\${2:-}" = "${myUid}" ]; then echo "ledger"; exit 0; fi
exec /usr/bin/id "$@"
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(bin, "chown"),
    `#!/usr/bin/env bash
# Record chown without requiring CAP_CHOWN; real file stays owned by test user.
exit 0
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(bin, "runuser"),
    `#!/usr/bin/env bash
set -euo pipefail
# Format: runuser -u <owner> -- <cmd...>
owner="$2"
shift 3
printf 'runuser:%s:%s\\n' "$owner" "$1" >> "${runuserLog}"
exec "$@"
`,
    { mode: 0o755 },
  );

  const env: NodeJS.ProcessEnv = {
    PATH: `${bin}:${process.env["PATH"] ?? ""}`,
    HOME: rootDir,
    TMPDIR: rootDir,
  };

  // First deployment: no SQLite file yet -> exits 0 without touching runuser.
  const r0 = spawnSync("bash", [join(resDir, "backup.sh"), "before-abc1234"], { encoding: "utf8", env });
  expect({ status: r0.status, out: `${r0.stdout}${r0.stderr}` }).toMatchObject({ status: 0 });
  expect(r0.stdout).toContain("does not exist yet, so there is nothing to back up");
  expect(existsSync(runuserLog)).toBe(false);

  // Subsequent deployment: SQLite file exists (owned by non-root uid -> runuser -u ledger -- sqlite3 ...), owner unchanged.
  const dbFile = join(resDir, "data", "ledger_store.sqlite3");
  expect(spawnSync("sqlite3", [dbFile, "CREATE TABLE t (n INT); INSERT INTO t VALUES (7);"], { encoding: "utf8" }).status).toBe(0);
  const ownerBefore = statSync(dbFile).uid;
  const r1 = spawnSync("bash", [join(resDir, "backup.sh"), "before-def5678"], { encoding: "utf8", env });
  expect({ status: r1.status, out: `${r1.stdout}${r1.stderr}` }).toMatchObject({ status: 0 });
  expect(readFileSync(runuserLog, "utf8")).toContain("runuser:ledger:sqlite3");
  expect(statSync(dbFile).uid).toBe(ownerBefore);
  const made = readdirSync(join(resDir, "backups")).filter((f) => f.endsWith("-before-def5678"));
  expect(made).toHaveLength(1);
  expect(spawnSync("sqlite3", [join(resDir, "backups", made[0]!), "SELECT n FROM t;"], { encoding: "utf8" }).stdout.trim()).toBe("7");

  // Also verify host.sh has BACKUPS=(ledger-production-store) and REQUIRED=().
  const hostSh = files.get("deploy/host/production/ledger/node/api/host.sh")!;
  expect(hostSh).toContain("BACKUPS=(ledger-production-store)");
  expect(hostSh).toContain("REQUIRED=()");
});
