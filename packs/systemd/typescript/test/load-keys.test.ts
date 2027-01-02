// `"loadKeys": true`: what the tree holds for an app that loads its own keys. load-keys-live.test.ts
// runs it on a host, and pack-config's own tests run the start script itself.
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ERR_SYSTEMD_SETTING, SystemdError, systemdTree, type SystemdTreeOptions } from "../src/index.js";
import { LIVE } from "./golden.js";
import { SETTINGS, YAML, lighthouse, settingsFrom } from "./lighthouse.js";

type Apps = Record<string, { loadKeys?: boolean; user?: string }>;
interface Estate {
  secrets: { stores: Record<string, Readonly<Record<string, string>>>; generated?: Record<string, string> };
  environments: Record<"Production" | "Development", { apps: Apps }>;
}
const API = "lighthouse::Beacon.api";
const TIDY = "lighthouse::Beacon.tidy";
const TILES = "lighthouse::Beacon.tiles";

/** The golden estate with every app that has a key loading it, from `store`. */
async function tree(store: Readonly<Record<string, string>>, change: (s: Estate) => void = () => {}, options?: SystemdTreeOptions, yaml = YAML): Promise<Map<string, string>> {
  const s = JSON.parse(SETTINGS) as Estate;
  s.secrets.stores = { vault: store };
  for (const app of [API, TIDY, TILES]) s.environments.Production.apps[app]!.loadKeys = true;
  s.environments.Development.apps[API]!.loadKeys = true;
  change(s);
  const files = await systemdTree(await lighthouse(yaml), await settingsFrom(JSON.stringify(s)), "ab".repeat(32), ".", options);
  return new Map(files.map((f) => [f.path, f.content]));
}
const INFISICAL = { product: "infisical", project: "beacon", env: "prod" };
const FILE = { product: "env-file", path: "/etc/beacon/keys.env" };

/** The one file whose path ends so. */
function file(files: Map<string, string>, end: string): string {
  const all = [...files].filter(([p]) => p.endsWith(end));
  expect(all.map(([p]) => p)).toHaveLength(1);
  return all[0]![1];
}
const line = (text: string, start: string): string | undefined => text.split("\n").find((l) => l.startsWith(start));

const infisical = await tree(INFISICAL);
const local = await tree(FILE);

test("every process, job and migration of the app starts through the release's own start script", () => {
  const current = "/bin/sh /opt/apps/beacon-production-api/current/.release/load-keys.sh /bin/sh -c ";
  const web = file(infisical, "beacon-01/api/release/units/beacon-production-api.service");
  expect(line(web, "ExecStart=")).toStartWith(`ExecStart=${current}`);
  expect(line(file(infisical, "/beacon-production-api-worker.service"), "ExecStart=")).toStartWith(`ExecStart=${current}`);
  // A store that is not up yet is tried again for as long as it takes: five starts in ten seconds would be the last.
  expect(web).toContain("\nRestartSec=5\n");
  expect(line(file(infisical, "/beacon-production-tidy.service"), "ExecStart=")).toContain("/current/.release/load-keys.sh /bin/sh -c ");
  expect(line(file(infisical, "/beacon-production-api-migrate@.service"), "ExecStart=")).toStartWith("ExecStart=/bin/sh /opt/apps/beacon-production-api/releases/%i/.release/load-keys.sh /bin/sh -c ");
});

test("the environment file holds the store's login and none of the app's keys", () => {
  const readme = file(infisical, "beacon-01/api/README.md");
  expect(readme).toContain("| `KEYS_VAULT_CLIENT_ID` | the login of key store vault |");
  expect(readme).not.toContain("| `DB_PASSWORD` | key");
  expect(readme).toContain("| `DB_PASSWORD` | the password of ");
  expect(file(infisical, "beacon-01/api/release/units/beacon-production-api.service")).toContain("\nEnvironmentFile=/opt/apps/beacon-production-api/app.env\n");
  expect(file(infisical, "beacon-01/api/host.sh")).toContain("for name in KEYS_VAULT_CLIENT_ID KEYS_VAULT_CLIENT_SECRET; do");
  const said = file(infisical, "unexpressed.md");
  expect(said).toContain("opens its key store when it starts with KEYS_VAULT_CLIENT_ID, KEYS_VAULT_CLIENT_SECRET");
  expect(said).not.toContain("reads DB_PASSWORD");
});

test("an image needs nothing for it and never gets the store's login: the script runs around the docker client", () => {
  const unit = file(infisical, "/beacon-production-tiles.service");
  const start = line(unit, "ExecStart=")!;
  expect(start).toStartWith("ExecStart=/bin/sh /opt/apps/beacon-production-tiles/current/.release/load-keys.sh /usr/bin/env docker run ");
  expect(start).toContain(" --env DB_PASSWORD ");
  expect(unit).not.toContain("KEYS_VAULT");
});

test("a private file is handed to the app by systemd, and read as it is where that is not possible", () => {
  const hand = "LoadCredential=keys-vault:/etc/beacon/keys.env";
  expect(file(local, "beacon-01/api/release/units/beacon-production-api.service")).toContain(`\n${hand}\n`);
  expect(file(local, "/beacon-production-api-migrate@.service")).toContain(`\n${hand}\n`);
  for (const unit of ["/beacon-production-tiles.service", "/beacon-development-api.service"]) {
    expect(file(local, unit)).not.toContain("LoadCredential=");
    expect(file(local, unit)).toContain("/current/.release/load-keys.sh ");
  }
  const host = file(local, "beacon-01/api/host.sh");
  expect(host).toContain("local -a files=('/etc/beacon/keys.env')");
  expect(host).not.toContain("KEYS_VAULT");
  expect(file(local, "beacon-01/api/README.md")).toContain("owned by root, mode 600; a file others can read is refused");
});

test("the login and the private file are looked at where a rollback looks too, before anything changes", () => {
  const looks = (host: string): string => host.slice(host.indexOf("has_variables() {"), host.indexOf("\ncheck() {"));
  expect(looks(file(infisical, "beacon-01/api/host.sh"))).toContain("which the app opens its key store with");
  expect(looks(file(local, "beacon-01/api/host.sh"))).toContain("local -a files=('/etc/beacon/keys.env')");
});

test("a migration's own file cannot be meant to win over a loaded key without a word", () => {
  expect(file(infisical, "beacon-01/api/host.sh")).toContain('|| stop "$dir/migrate.env sets $name');
  expect(file(infisical, "beacon-01/tiles/host.sh")).not.toContain('|| stop "$dir/migrate.env sets $name');
});

test("a database whose login the app loads says so, instead of that nobody runs as it", async () => {
  const files = await tree(INFISICAL);
  const host = file(files, "beacon-01/db/host.sh");
  expect(host).toMatch(/LOGINS=\(.*' ?- beacon-production-api'|LOGINS=\(.*- beacon-production-api/);
  expect(host).toContain("loads the password of $login from its key store when it starts");
  expect(file(files, "beacon-01/db/README.md")).toContain("beacon-production-api loads its password from its key store when it starts");
});

test("an app that does not ask for it is written as before, beside one that does", async () => {
  const all = await tree(INFISICAL, (s) => {
    for (const app of [API, TIDY, TILES]) delete s.environments.Production.apps[app]!.loadKeys;
    delete s.environments.Development.apps[API]!.loadKeys;
  });
  expect([...all.keys()].filter((p) => p.endsWith("load-keys.sh"))).toEqual([]);
  const one = await tree(INFISICAL, (s) => {
    for (const app of [TIDY, TILES]) delete s.environments.Production.apps[app]!.loadKeys;
    delete s.environments.Development.apps[API]!.loadKeys;
  });
  for (const [path, content] of all) if (path.includes("/tidy/") || path.includes("/tiles/")) expect(one.get(path)).toBe(content);
});

test("a tree of job units alone has the script its units start through", async () => {
  const files = await tree(INFISICAL, undefined, { write: "job-units" });
  expect(file(files, "tidy/release/load-keys.sh")).toContain("DB_PASSWORD");
  expect(file(files, "/beacon-production-tidy.service")).toContain("/current/.release/load-keys.sh ");
});

test("an app with nothing to load, and a store that cannot be found, are refused with the app's name", async () => {
  const refused = async (change: (s: Estate) => void): Promise<SystemdError> => {
    try {
      await tree(INFISICAL, change);
    } catch (e) {
      if (e instanceof SystemdError) return e;
      throw e;
    }
    throw new Error("nothing was refused");
  };
  const none = await refused((s) => (s.environments.Production.apps["lighthouse::Beacon.reindex"] = { user: "beacon", loadKeys: true }));
  expect(none.code).toBe(ERR_SYSTEMD_SETTING);
  expect(none.message).toContain('lighthouse::Beacon.reindex in Production: "loadKeys" is on, and the app has no secret');
  const nowhere = await refused((s) => (s.secrets.generated = {}));
  expect(nowhere.message).toContain("(DB_PASSWORD) has no key store: set secrets.targets.beacon-01, or secrets.generated");
});

const has = (tool: string): boolean => spawnSync(tool, ["--version"]).status === 0;
test.skipIf(!has("shellcheck") && !LIVE)("shellcheck passes every script that differs", () => {
  const dir = mkdtempSync(join(process.env["DEV_SCRATCH"] ?? tmpdir(), "pack-systemd-load-"));
  try {
    const scripts: string[] = [];
    for (const [i, files] of [infisical, local].entries()) {
      for (const [path, content] of files) {
        if (!path.endsWith("host.sh") && !path.endsWith("load-keys.sh")) continue;
        const at = join(dir, String(i), path);
        mkdirSync(dirname(at), { recursive: true });
        writeFileSync(at, content);
        scripts.push(at);
      }
    }
    const r = spawnSync("shellcheck", ["--severity=style", ...scripts], { encoding: "utf8" });
    expect(r.stdout).toBe("");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

test("a process with no check counts as up only after the store had its time to answer", async () => {
  expect(file(infisical, "beacon-01/api/host.sh")).toContain('[ "$steady" -lt 15 ]');
  expect(file(infisical, "unexpressed.md")).toContain("stays up for 15 seconds");
});

const RUNS_USER_HOST = spawnSync("flock", ["--version"]).status === 0 && process.getuid?.() !== 0;

test.if(RUNS_USER_HOST)("a health command wait loads keys once across several checks, passes the keys, keeps the per-check limit, and leaks no value", async () => {
  const secretPass = "made-up-db-password-secret";
  const clientSecret = "made-up-client-secret";
  const accessToken = "made-up-access-token";
  const stats = { logins: 0, asked: [] as string[], loginDelayMs: 0 };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/api/v1/auth/universal-auth/login") {
        stats.logins++;
        await Bun.sleep(stats.loginDelayMs);
        const body = (await req.json()) as { clientId: string; clientSecret: string };
        if (body.clientId !== "buoy" || body.clientSecret !== clientSecret) return Response.json({ message: "no" }, { status: 401 });
        return Response.json({ accessToken });
      }
      if (req.headers.get("authorization") !== `Bearer ${accessToken}`) return Response.json({ message: "no" }, { status: 401 });
      const key = decodeURIComponent(url.pathname.replace("/api/v3/secrets/raw/", ""));
      stats.asked.push(key);
      if (key === "BEACON_API_DB_PASSWORD") return Response.json({ secret: { secretKey: key, secretValue: secretPass } });
      return Response.json({ message: "Secret not found." }, { status: 404 });
    },
  });
  const scratch = mkdtempSync(join(process.env["DEV_SCRATCH"] ?? tmpdir(), "pack-systemd-health-wait-"));
  try {
    const withHealth = YAML.replace(
      "                    healthPath: /health\n                    healthTimeoutSeconds: 10\n",
      "                    healthCommand:\n                      - python3\n                      - check.py\n                    healthTimeoutSeconds: 15\n",
    ).replace(
      '                - runtime.process:\n                    name: worker\n                    command: exec python3 -u dist/worker.py "100%" "$DB_USERNAME"\n                    restart: onFailure\n                    pausable: true\n',
      "",
    );
    expect(withHealth).toContain("healthCommand:");
    expect(withHealth).not.toContain("healthPath: /health");
    const files = await tree({ product: "infisical", project: "beacon", env: "dev", url: `http://127.0.0.1:${server.port}` }, () => {}, undefined, withHealth);
    const prefix = "deploy/host/development/beacon/workstation/api/";
    const hostSh = files.get(`${prefix}host.sh`)!;
    const loadKeysSh = files.get(`${prefix}release/load-keys.sh`)!;
    const unitText = files.get(`${prefix}release/units/beacon-development-api.service`)!;
    const healthText = files.get(`${prefix}release/health`)!;

    // Also confirm shellcheck passes on the generated host.sh (with and without loadCredentials holding a login).
    if (has("shellcheck") || LIVE) {
      const scFile = join(scratch, "host-check.sh");
      writeFileSync(scFile, hostSh);
      const sc = spawnSync("shellcheck", ["--shell=bash", "--severity=style", scFile], { encoding: "utf8" });
      expect(sc.stdout).toBe("");
      expect(sc.status).toBe(0);
      const handedFiles = await tree(
        { product: "infisical", project: "beacon", env: "dev", url: `http://127.0.0.1:${server.port}` },
        (s) => {
          (s.environments.Production.apps[API] as Record<string, unknown>)["loadCredentials"] = "KEYS_VAULT_CLIENT_SECRET:/etc/beacon/login";
        },
        undefined,
        withHealth,
      );
      const scHanded = join(scratch, "host-handed.sh");
      writeFileSync(scHanded, handedFiles.get("deploy/host/production/beacon/beacon-01/api/host.sh")!);
      const sc2 = spawnSync("shellcheck", ["--shell=bash", "--severity=style", scHanded], { encoding: "utf8" });
      expect(sc2.stdout).toBe("");
      expect(sc2.status).toBe(0);
    }

    const name = "beacon-development-api";
    const appDir = join(scratch, "apps", name);
    const binDir = join(scratch, "bin");
    const cmdLog = join(scratch, "cmd.log");
    const countFile = join(scratch, "attempts");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(join(appDir, "releases"), { recursive: true });
    writeFileSync(join(appDir, "app.env"), `KEYS_VAULT_CLIENT_ID=buoy\nKEYS_VAULT_CLIENT_SECRET=${clientSecret}\n`, { mode: 0o600 });
    chmodSync(join(appDir, "app.env"), 0o600);
    writeFileSync(countFile, "0");

    // Stub systemctl, journalctl, sleep (fast), and systemd-run (parses --property and execs command).
    writeFileSync(join(binDir, "systemctl"), `#!/usr/bin/env bash
case "$*" in
  *MainPID*) echo 42 ;;
  *is-active*) exit 0 ;;
  *) exit 0 ;;
esac
`, { mode: 0o755 });
    writeFileSync(join(binDir, "journalctl"), "#!/usr/bin/env bash\n", { mode: 0o755 });
    writeFileSync(join(binDir, "sleep"), "#!/usr/bin/env bash\n/bin/sleep 0.05\n", { mode: 0o755 });
    writeFileSync(join(binDir, "systemd-run"), `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> ${JSON.stringify(cmdLog)}
workdir=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --) shift; break ;;
    --property=WorkingDirectory=*) workdir="\${1#--property=WorkingDirectory=}" ;;
    --property=EnvironmentFile=*)
      f="\${1#--property=EnvironmentFile=}"
      f="\${f#-}"
      if [ -f "$f" ]; then
        set -a
        # shellcheck disable=SC1090
        source "$f"
        set +a
      fi ;;
    --property=Environment=*)
      kv="\${1#--property=Environment=}"
      kv="\${kv#\\"}"
      kv="\${kv%\\"}"
      export "$kv" ;;
  esac
  shift
done
[ -z "$workdir" ] || cd "$workdir"
args=()
for a in "$@"; do args+=("\${a//\\$\\$/\\$}"); done
exec "\${args[@]}"
`, { mode: 0o755 });

    const stage = (sha: string, checkPy: string, customHealth?: string) => {
      const incoming = join(appDir, "releases", `.incoming-${sha}`);
      const rel = join(incoming, ".release");
      mkdirSync(join(rel, "units"), { recursive: true });
      writeFileSync(join(rel, "load-keys.sh"), loadKeysSh);
      writeFileSync(join(rel, "units", `${name}.service`), unitText);
      writeFileSync(join(rel, "health"), customHealth ?? healthText);
      writeFileSync(join(rel, "release.env"), `RELEASE_VERSION=${sha}\n`);
      writeFileSync(join(incoming, "check.py"), checkPy);
      return incoming;
    };

    const runHost = (args: readonly string[]): Promise<{ code: number | null; out: string }> =>
      new Promise((resolve) => {
        const child = spawn("bash", [join(scratch, "host.sh"), ...args], {
          env: { PATH: `${binDir}:${process.env["PATH"] ?? ""}`, HOME: scratch, XDG_RUNTIME_DIR: scratch, ATTEMPTS_FILE: countFile },
        });
        let out = "";
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (out += d));
        child.on("close", (code) => resolve({ code, out }));
      });

    writeFileSync(join(scratch, "host.sh"), hostSh);
    const incoming = stage("one", `import os, sys
assert os.environ.get("DB_PASSWORD") == ${JSON.stringify(secretPass)}, "missing DB_PASSWORD"
assert not any(k.startswith(("KEYS_", "mo_")) for k in os.environ), "leaked internal vars"
p = os.environ["ATTEMPTS_FILE"]
n = int(open(p).read().strip()) + 1
open(p, "w").write(str(n))
sys.exit(0 if n >= 4 else 1)
`);

    const res = await runHost(["activate", "one", incoming]);
    expect({ code: res.code, out: res.out }).toMatchObject({ code: 0 });
    expect(Number(readFileSync(countFile, "utf8").trim())).toBe(4);
    expect(stats.logins).toBe(1);
    expect(stats.asked).toEqual(["BEACON_API_DB_PASSWORD"]);

    // No secret value appeared in output or recorded command lines.
    const seen = res.out + readFileSync(cmdLog, "utf8");
    for (const secret of [secretPass, clientSecret, accessToken]) expect(seen).not.toContain(secret);

    // Per-check 5-second limit still holds: a hanging health command is cut off around 5s, not 30s,
    // with 1 login for the failing wait and 1 for the automatic rollback to release one.
    stats.logins = 0;
    stats.asked.length = 0;
    const hanging = stage("hang", "import time; time.sleep(30)\n", `${name}.service 3 cmd 'python3' 'check.py'\n`);
    const began = Date.now();
    const hung = await runHost(["activate", "hang", hanging]);
    const elapsedMs = Date.now() - began;
    expect(hung.code).toBe(1);
    expect(hung.out).toContain("was not healthy within 3 seconds (health command failed)");
    expect(hung.out).toContain("rolling back to one");
    expect(elapsedMs).toBeLessThan(12_000);
    expect(stats.logins).toBe(2);

    // Fast-failing store login fails cleanly with the health timeout message (no unbound-variable crash).
    writeFileSync(join(appDir, "app.env"), "KEYS_VAULT_CLIENT_ID=buoy\nKEYS_VAULT_CLIENT_SECRET=wrong\n", { mode: 0o600 });
    chmodSync(join(appDir, "app.env"), 0o600);
    const badLogin = stage("badlogin", "import sys; sys.exit(0)\n", `${name}.service 1 cmd 'python3' 'check.py'\n`);
    const refused = await runHost(["activate", "badlogin", badLogin]);
    expect(refused.code).toBe(1);
    expect(refused.out).toContain("was not healthy within 1 seconds (health command failed)");

    // A store slower than the health timeout still gets the keys to one check.
    writeFileSync(join(appDir, "app.env"), `KEYS_VAULT_CLIENT_ID=buoy\nKEYS_VAULT_CLIENT_SECRET=${clientSecret}\n`, { mode: 0o600 });
    stats.loginDelayMs = 3_000;
    const slow = stage("slow", "import sys; sys.exit(0)\n", `${name}.service 1 cmd 'python3' 'check.py'\n`);
    const waited = await runHost(["activate", "slow", slow]);
    expect({ code: waited.code, out: waited.out }).toMatchObject({ code: 0 });
  } finally {
    server.stop(true);
    rmSync(scratch, { recursive: true, force: true });
  }
}, 30_000);
