// `"loadKeys": true`: what the tree holds for an app that loads its own keys. load-keys-live.test.ts
// runs it on a host, and pack-config's own tests run the start script itself.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
