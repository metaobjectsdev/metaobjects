// What the settings add to a unit: each line it writes, and each value systemd would ignore or refuse, which
// is an error that names the setting. tools.test.ts has the files of a project that sets none of them.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { ERR_SYSTEMD_SETTING, SystemdError, systemdTree, type SystemdTreeOptions } from "../src/index.js";
import { LIVE } from "./golden.js";
import { SETTINGS, YAML, lighthouse, settingsFrom } from "./lighthouse.js";

type Values = Record<string, unknown>;
interface Change {
  /** Settings of the service api, and of the jobs tidy (scheduled) and reindex (not), all on a system host. */
  readonly api?: Values;
  readonly tidy?: Values;
  readonly reindex?: Values;
  readonly tiles?: Values;
  /** The service api as units of a user. */
  readonly workstation?: Values;
  readonly store?: Values;
  readonly yaml?: string;
  readonly options?: SystemdTreeOptions;
}

async function tree(change: Change): Promise<Map<string, string>> {
  const s = JSON.parse(SETTINGS) as { secrets: Values; environments: Record<string, { apps: Record<string, Values> }> };
  const apps = (environment: string, name: string, values: Values | undefined): void => {
    if (values === undefined) return;
    const all = s.environments[environment]!.apps;
    all[`lighthouse::Beacon.${name}`] = { ...all[`lighthouse::Beacon.${name}`], ...values };
  };
  for (const name of ["api", "tidy", "reindex", "tiles"] as const) apps("Production", name, change[name]);
  apps("Development", "api", change.workstation);
  if (change.store !== undefined) s.secrets["stores"] = { vault: change.store };
  const files = await systemdTree(await lighthouse(change.yaml ?? YAML), await settingsFrom(JSON.stringify(s)), "ab".repeat(32), ".", change.options);
  return new Map(files.map((f) => [f.path, f.content]));
}

async function refused(change: Change): Promise<string> {
  try {
    await tree(change);
  } catch (e) {
    if (!(e instanceof SystemdError)) throw e;
    expect(e.code).toBe(ERR_SYSTEMD_SETTING);
    return e.message;
  }
  throw new Error("nothing was refused");
}

function file(files: Map<string, string>, end: string): string {
  const all = [...files].filter(([p]) => p.endsWith(end));
  expect(all.map(([p]) => p)).toHaveLength(1);
  return all[0]![1];
}
const lines = (text: string, start: string): string[] => text.split("\n").filter((l) => l.startsWith(start));
const API = "/beacon-production-api.service";
const INFISICAL = { product: "infisical", project: "beacon", env: "prod" };

const before = await tree({});

describe("private files", () => {
  test("systemd hands each over, to every process, the migration and the health command", async () => {
    const files = await tree({ api: { loadCredentials: "store.json:/etc/beacon/store.json  cert.pem:/etc/beacon/cert.pem" } });
    for (const unit of [API, "/beacon-production-api-worker.service", "/beacon-production-api-migrate@.service"]) {
      expect(lines(file(files, unit), "LoadCredential=")).toEqual(["LoadCredential=store.json:/etc/beacon/store.json", "LoadCredential=cert.pem:/etc/beacon/cert.pem"]);
    }
    const host = file(files, "beacon-01/api/host.sh");
    expect(host).toContain("local -a privates=('/etc/beacon/store.json' '/etc/beacon/cert.pem')");
    expect(host).toContain("EnvironmentFile=* | LoadCredential=*)");
    expect(file(files, "beacon-01/api/README.md")).toContain("| `/etc/beacon/store.json` | `$CREDENTIALS_DIRECTORY/store.json` |");
    expect(file(files, "deploy/host/unexpressed.md")).toContain("is handed /etc/beacon/store.json on the host by systemd");
  });

  test("a user's units have them too, from the account's home", async () => {
    const files = await tree({ workstation: { loadCredentials: "store.json:~/.config/beacon/store.json" } });
    expect(file(files, "/beacon-development-api.service")).toContain("\nLoadCredential=store.json:%h/.config/beacon/store.json\n");
    expect(file(files, "workstation/api/host.sh")).toContain(`local -a privates=("$HOME"'/.config/beacon/store.json')`);
  });

  test("one named as a key store's login is what the start script signs in with, and app.env need not hold it", async () => {
    const files = await tree({ store: INFISICAL, api: { loadKeys: true, loadCredentials: "KEYS_VAULT_CLIENT_SECRET:/etc/beacon/login" } });
    expect(lines(file(files, API), "ExecStart=")[0]).toStartWith(
      "ExecStart=/usr/bin/env KEYS_VAULT_CLIENT_SECRET_FILE=${CREDENTIALS_DIRECTORY}/KEYS_VAULT_CLIENT_SECRET /bin/sh /opt/apps/beacon-production-api/current/.release/load-keys.sh ",
    );
    expect(file(files, "beacon-01/api/host.sh")).toContain("local -a logins=(KEYS_VAULT_CLIENT_ID)");
    const readme = file(files, "beacon-01/api/README.md");
    expect(readme).not.toContain("| `KEYS_VAULT_CLIENT_SECRET` |");
    expect(readme).toContain("the start script signs in to the key store with it");
    expect(file(files, "unexpressed.md")).toContain("opens its key store when it starts with KEYS_VAULT_CLIENT_ID from app.env");
  });

  test.each([
    ["store.json", '"store.json" is not "<name>:<file on the host>"'],
    ["store.json:store.json", "is not"],
    ["store.json:/etc/../store.json", "is not"],
    ["a b:/etc/x", '"a" is not'],
    ["x:/etc/a x:/etc/b", '"x" is given twice'],
    [7, "as a text"],
  ])("%p is refused", async (loadCredentials, why) => {
    const said = await refused({ api: { loadCredentials } });
    expect(said).toContain("lighthouse::Beacon.api.loadCredentials is ");
    expect(said).toContain(why);
  });

  test("the name of a key store's own file is taken", async () => {
    const store = { product: "env-file", path: "/etc/beacon/keys.env" };
    expect(await refused({ store, api: { loadKeys: true, loadCredentials: "keys-vault:/etc/beacon/other" } })).toContain("the name of a key store's own file");
  });
});

describe("what the process may not do", () => {
  test("lockdown writes the standard set, in every unit, and leaves the app's volumes writable", async () => {
    const files = await tree({ api: { lockdown: true } });
    for (const unit of [API, "/beacon-production-api-worker.service", "/beacon-production-api-migrate@.service"]) {
      const text = file(files, unit);
      for (const line of ["NoNewPrivileges=yes", "CapabilityBoundingSet=", "ProtectSystem=strict", "ProtectHome=yes", "PrivateDevices=yes", "SystemCallFilter=@system-service"]) expect(text).toContain(`\n${line}\n`);
      for (const made of lines(text, "AssertPathIsDirectory=")) {
        const path = made.slice("AssertPathIsDirectory=".length);
        expect(text).toMatch(new RegExp(`\n(ReadWritePaths|ReadOnlyPaths)=${path}\n`));
      }
    }
    expect(file(files, "beacon-01/api/README.md")).toContain("systemd-analyze security <unit>");
  });

  test("protections add to it, and take the place of its own of that name", async () => {
    const unit = file(await tree({ api: { lockdown: true, protections: "ProtectHome=read-only; MemoryDenyWriteExecute=yes; ReadWritePaths=/var/lib/beacon; SystemCallFilter=@system-service; SystemCallFilter=~@privileged @resources" } }), API);
    expect(lines(unit, "ProtectHome=")).toEqual(["ProtectHome=read-only"]);
    expect(unit).toContain("\nMemoryDenyWriteExecute=yes\n");
    expect(unit).toContain("\nReadWritePaths=/var/lib/beacon\n");
    expect(lines(unit, "SystemCallFilter=")).toEqual(["SystemCallFilter=@system-service", "SystemCallFilter=~@privileged @resources"]);
  });

  test("they stand alone too, and a user's units take those that work there", async () => {
    expect(lines(file(await tree({ tidy: { protections: "NoNewPrivileges=yes" } }), "/beacon-production-tidy.service"), "Protect")).toEqual([]);
    expect(file(await tree({ workstation: { protections: "RestrictSUIDSGID=yes; UMask=0077" } }), "/beacon-development-api.service")).toContain("\nRestrictSUIDSGID=yes\nUMask=0077\n");
  });

  test.each([
    ["ProtectHme=yes", '"ProtectHme" is not a protection this pack writes'],
    ["ExecStart=/bin/true", '"ExecStart" is not a protection'],
    ["ProtectHome", '"ProtectHome" is not a protection'],
    ["ProtectHome=maybe", "ProtectHome=maybe is not one systemd would keep: give yes, no, read-only or tmpfs"],
    ["ProtectHome=yes; ProtectHome=no", "ProtectHome is given twice"],
    ["NoNewPrivileges=no", "systemd sets it for the other protections"],
    ["SystemCallFilter=@system-services", "systemd's own groups"],
    ["CapabilityBoundingSet=CAP_EVERYTHING", "give nothing at all, or capabilities"],
    ["ReadWritePaths=data", "from the root"],
    ["SystemCallErrorNumber=EPERM", "no effect without a SystemCallFilter"],
    ["IPAddressAllow=localhost", "no effect without an IPAddressDeny"],
    ["CapabilityBoundingSet=; AmbientCapabilities=CAP_NET_BIND_SERVICE", "which CapabilityBoundingSet does not allow"],
  ])("%p is refused", async (protections, why) => {
    const said = await refused({ api: { protections } });
    expect(said).toContain("lighthouse::Beacon.api.protections is ");
    expect(said).toContain(why);
  });

  test("what the account systemd makes is given anyway cannot be taken from it", async () => {
    expect(await refused({ reindex: { protections: "PrivateTmp=no" } })).toContain('PrivateTmp=no is ignored for an app with no "user" setting');
    expect(file(await tree({ tidy: { protections: "PrivateTmp=no" } }), "/beacon-production-tidy.service")).toContain("\nPrivateTmp=no\n");
  });

  test("a user's units cannot be locked down, nor have what systemd ignores there", async () => {
    expect(await refused({ workstation: { protections: "ProtectHome=yes" } })).toContain("ProtectHome does not work in a user's own units");
    expect(await refused({ workstation: { lockdown: true } })).toContain("a user's own units cannot be locked down");
  });
});

describe("limits and order", () => {
  test("memory, restarts and the units to start after", async () => {
    const unit = file(await tree({ api: { memoryHigh: "384M", memoryMax: "512M", restartSeconds: 10, restartLimitCount: 5, restartLimitSeconds: 300, startAfter: "postgresql.service redis.service" } }), API);
    const [head, service] = unit.split("[Service]") as [string, string];
    expect(head).toContain("\nAfter=postgresql.service redis.service\n");
    expect(head).toContain("\nStartLimitIntervalSec=300\nStartLimitBurst=5\n");
    expect(service).toContain("\nMemoryHigh=384M\nMemoryMax=512M\n");
    expect(lines(service, "RestartSec=")).toEqual(["RestartSec=10"]);
  });

  test.each([
    [{ memoryMax: "512" }, ".api.memoryMax is ", "K, M, G or T"],
    [{ memoryMax: "512MB" }, ".api.memoryMax is ", "K, M, G or T"],
    [{ memoryMax: "1G", memoryHigh: "1024M" }, ".api.memoryHigh is ", "is not below memoryMax"],
    [{ memoryMax: "25%", memoryHigh: "50%" }, ".api.memoryHigh is ", "is not below memoryMax"],
    [{ restartLimitCount: 5 }, ".api.restartLimitCount is ", "needs restartLimitSeconds"],
    [{ restartLimitSeconds: 5 }, ".api.restartLimitSeconds is ", "needs restartLimitCount"],
    [{ restartLimitCount: 5, restartLimitSeconds: 10 }, ".api.restartLimitCount is ", "would never be reached"],
    [{ restartSeconds: 1.5 }, ".api.restartSeconds is ", "whole number"],
    [{ startAfter: "postgresql" }, ".api.startAfter is ", "not the whole name of a unit"],
    [{ repeatEvery: "15min" }, ".api.repeatEvery is ", "only an app.job"],
    [{ catchUpMissed: true }, ".api.catchUpMissed is ", "only an app.job"],
    [{ workingDirectory: "/srv/beacon" }, ".api.workingDirectory is ", "only for a project that puts the app there itself"],
    [{ environmentFile: "/srv/beacon/.env" }, ".api.environmentFile is ", "only for a project that puts the app there itself"],
  ] as [Values, string, string][])("%p is refused", async (api, setting, why) => {
    const said = await refused({ api });
    expect(said).toContain(setting);
    expect(said).toContain(why);
  });

  test("a job nothing restarts has no use for a restart limit, and a user's unit cannot wait for the machine's", async () => {
    expect(await refused({ tidy: { restartLimitCount: 3, restartLimitSeconds: 60 } })).toContain("systemd starts no process of this app again when it ends");
    expect(await refused({ workstation: { startAfter: "postgresql.service" } })).toContain("a user's own units cannot wait for the machine's");
  });

  test("the unit of an image takes none that would reach the docker client only", async () => {
    const said = await refused({ tiles: { lockdown: true, memoryMax: "1G", loadCredentials: "x:/etc/x" } });
    for (const setting of ["lockdown", "memoryMax", "loadCredentials"]) expect(said).toContain(`.tiles.${setting} is `);
  });
});

describe("timers", () => {
  test("a job without a schedule repeats at an interval, and is then a process with a timer everywhere", async () => {
    const files = await tree({ reindex: { repeatEvery: "15min", repeatFirstAfter: "2min" } });
    const timer = file(files, "/beacon-production-reindex.timer");
    expect(timer).toContain("\nOnActiveSec=2min\nOnUnitActiveSec=15min\n");
    expect(timer).not.toContain("OnCalendar=");
    expect(file(files, "reindex/release/processes")).toMatch(/^timer /m);
    expect(file(files, "reindex/host.sh")).toContain("systemctl list-timers");
    expect(file(files, "reindex/README.md")).toContain("Every 15min");
    expect(file(before, "unexpressed.md")).toContain("has no schedule");
    expect(file(files, "unexpressed.md")).not.toContain("has no schedule");
  });

  test("a missed run is made up when that is asked for, and the files say so", async () => {
    const files = await tree({ tidy: { catchUpMissed: true } });
    expect(file(files, "/beacon-production-tidy.timer")).toContain("\nPersistent=true\n");
    expect(file(files, "tidy/README.md")).toContain("made up when it is on again");
    expect(file(files, "tidy/host.sh")).toContain("A run missed during the pause is made up now.");
    expect(file(before, "/beacon-production-tidy.timer")).not.toContain("Persistent=");
  });

  test.each([
    [{ tidy: { repeatEvery: "15min" } }, "the job has a @schedule in the model"],
    [{ reindex: { repeatEvery: "15 minutes" } }, 'such as "15min"'],
    [{ reindex: { repeatFirstAfter: "15min" } }, "it needs repeatEvery beside it"],
    [{ reindex: { catchUpMissed: true } }, "the job has no @schedule"],
    [{ reindex: { repeatEvery: "1h", catchUpMissed: true } }, "a job with repeatEvery runs again soon"],
    [{ tidy: { catchUpMissed: "yes" } }, "give true or false"],
  ] as [Change, string][])("%p is refused", async (change, why) => {
    expect(await refused(change)).toContain(why);
  });
});

describe("an app that is in a directory of its own", () => {
  const place = { workingDirectory: "/srv/beacon", environmentFile: "/srv/beacon/.env" };

  test('"units" writes each app\'s units alone, services too, in that directory', async () => {
    const options = { write: "units" } as const;
    const built = YAML.replace("                - build.image:\n                    repository: registry.lighthouse.example/beacon/tiles\n", "                - build.command:\n                    command: sh app/build.sh\n");
    const files = await tree({ yaml: built, api: place, tiles: { tag: undefined }, options });
    expect([...files.keys()].every((p) => p.includes("/release/units/"))).toBe(true);
    const unit = file(files, API);
    expect(unit).toContain("\nWorkingDirectory=/srv/beacon\n");
    expect(unit).toContain("\nEnvironmentFile=/srv/beacon/.env\n");
    file(files, "/beacon-production-tidy.timer");
    file(files, "/beacon-production-reindex.service");

    expect(await refused({ options })).toContain("app.service Beacon.tiles in Production: units needs an app with a build directory");
  });

  test('"job-units" keeps the job\'s own directory and settings file, and the script it signs in with', async () => {
    const files = await tree({
      store: INFISICAL,
      tidy: { ...place, loadKeys: true, catchUpMissed: true, startAfter: "postgresql.service", loadCredentials: "KEYS_VAULT_CLIENT_ID:/etc/beacon/id KEYS_VAULT_CLIENT_SECRET:/etc/beacon/secret" },
      options: { write: "job-units" },
    });
    const unit = file(files, "/beacon-production-tidy.service");
    expect(unit).toContain("\nWorkingDirectory=/srv/beacon\n");
    expect(unit).toContain("\nEnvironmentFile=/srv/beacon/.env\n");
    expect(unit).toContain("\nEnvironmentFile=-/srv/beacon/.release/release.env\n");
    expect(unit).toContain(" /bin/sh /srv/beacon/.release/load-keys.sh /bin/sh -c ");
    expect(unit).toContain("\nAfter=postgresql.service\n");
    expect(unit).not.toContain("/opt/apps/beacon-production-tidy");
    expect([...files.keys()].filter((p) => p.endsWith("load-keys.sh"))).toHaveLength(1);
  });

  test("a directory the protections hide is refused", async () => {
    expect(await refused({ tidy: { workingDirectory: "/root/app", lockdown: true }, options: { write: "job-units" } })).toContain("ProtectHome=yes hides /root/app");
    expect(await refused({ tidy: { workingDirectory: "srv", lockdown: true }, options: { write: "job-units" } })).toContain("give a directory from the root");
  });
});

const has = (tool: string): boolean => spawnSync(tool, ["--version"]).status === 0;
const ALL = {
  store: INFISICAL,
  api: { loadKeys: true, loadCredentials: "KEYS_VAULT_CLIENT_SECRET:/etc/beacon/login store.json:/etc/beacon/store.json", lockdown: true, protections: "MemoryDenyWriteExecute=yes; TasksMax=100", memoryHigh: "384M", memoryMax: "512M", restartSeconds: 10, restartLimitCount: 5, restartLimitSeconds: 300, startAfter: "postgresql.service" },
  tidy: { lockdown: true, catchUpMissed: true, loadCredentials: "store.json:/etc/beacon/store.json" },
  reindex: { repeatEvery: "15min", lockdown: true },
  workstation: { loadCredentials: "store.json:~/.config/beacon/store.json", protections: "RestrictSUIDSGID=yes" },
} satisfies Change;

describe("the tools that read them", () => {
  test.skipIf(!has("systemd-analyze") && !LIVE)("systemd reads every unit without a word", async () => {
    const files = await tree(ALL);
    const scratch = mkdtempSync(join(process.env["DEV_SCRATCH"] ?? tmpdir(), "pack-systemd-settings-"));
    try {
      mkdirSync(join(scratch, "run"), { mode: 0o700 });
      for (const scope of ["beacon-01", "workstation"]) {
        const dir = join(scratch, scope);
        mkdirSync(join(dir, "systemd"), { recursive: true });
        for (const target of ["basic", "sysinit"]) writeFileSync(join(dir, "systemd", `${target}.target`), "[Unit]\nDescription=stand-in\n");
        const units = [...files].filter(([p]) => p.includes(`/${scope}/`) && p.includes("/units/"));
        for (const [path, text] of units) writeFileSync(join(dir, basename(path).replace("@.", "@0123abc.")), text);
        const r = spawnSync("systemd-analyze", [scope === "workstation" ? "--user" : "--system", "--man=no", "verify", ...units.map(([p]) => join(dir, basename(p).replace("@.", "@0123abc.")))], {
          encoding: "utf8",
          env: { PATH: process.env["PATH"], HOME: scratch, XDG_RUNTIME_DIR: join(scratch, "run"), SYSTEMD_UNIT_PATH: `${dir}:${join(dir, "systemd")}` },
        });
        expect(r.stderr).toBe("");
        expect(r.status).toBe(0);
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  test.skipIf(!has("shellcheck") && !LIVE)("shellcheck passes every script", async () => {
    const files = await tree(ALL);
    const scratch = mkdtempSync(join(process.env["DEV_SCRATCH"] ?? tmpdir(), "pack-systemd-settings-"));
    try {
      const scripts = [...files].filter(([p]) => p.endsWith("host.sh")).map(([path, text]) => {
        const at = join(scratch, path);
        mkdirSync(dirname(at), { recursive: true });
        writeFileSync(at, text);
        return at;
      });
      expect(spawnSync("shellcheck", ["--severity=style", ...scripts], { encoding: "utf8" }).stdout).toBe("");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 60_000);
});

test("the README's examples are accepted, and it names every line lockdown writes", async () => {
  const readme = readFileSync(join(import.meta.dir, "../../README.md"), "utf8");
  const block = (start: string): Record<string, Values> => {
    const from = readme.indexOf(start);
    return JSON.parse(`{${readme.slice(from, readme.indexOf("\n```", from))}}`) as Record<string, Values>;
  };
  const first = block('"lighthouse::Beacon.api": {\n  "user"');
  const files = await tree({ api: first["lighthouse::Beacon.api"]!, tidy: first["lighthouse::Beacon.tidy"]! });
  expect(file(files, API)).toContain("\nMemoryDenyWriteExecute=yes\n");
  const own = block('"lighthouse::Beacon.tidy": {\n  "user"');
  const units = await tree({ store: INFISICAL, tidy: own["lighthouse::Beacon.tidy"]!, options: { write: "job-units" } });
  expect(file(units, "/beacon-production-tidy.service")).toContain("\nWorkingDirectory=/srv/tidy\n");
  const locked = file(await tree({ api: { lockdown: true } }), API).split("from the settings.\n")[1]!.split("\nExec")[0]!.split("\n").filter((l) => /^[A-Z]\w+=/.test(l) && !l.startsWith("ReadWritePaths="));
  expect(locked).toHaveLength(21);
  const said = readme.slice(readme.indexOf("**What `lockdown` writes**"));
  for (const line of locked) expect(said).toContain(`\`${line.slice(0, line.indexOf("=") + 1)}`);
});
