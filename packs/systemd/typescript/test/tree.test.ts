// systemdTree's refusals and rules that the golden tree does not show on its own.
import { expect, test } from "bun:test";
import { ERR_SYSTEMD_NAME, ERR_SYSTEMD_SCHEDULE, ERR_SYSTEMD_SETTING, ERR_SYSTEMD_UNIT_CLASH, SystemdError, systemdFiles, systemdTree, type HostFile } from "../src/index.js";
import { SETTINGS, YAML, lighthouse, settingsFrom } from "./lighthouse.js";

/** `text` with one piece replaced, which has to be there. */
function edit(text: string, from: string, to: string): string {
  expect(text).toContain(from);
  return text.replace(from, to);
}

async function tree(yaml: string, settings: string): Promise<HostFile[]> {
  return systemdTree(await lighthouse(yaml), await settingsFrom(settings), "ab".repeat(32));
}

async function refusal(yaml: string, settings: string): Promise<SystemdError> {
  try {
    await tree(yaml, settings);
  } catch (e) {
    if (e instanceof SystemdError) return e;
    throw e;
  }
  throw new Error("nothing was refused");
}

const SERVER = '"host": "deploy@beacon-01.lighthouse.example", "scope": "system", "installRoot": "/opt/apps", ';

test("a target that leaves out its host, scope or install root is refused, all three at once", async () => {
  const e = await refusal(YAML, edit(SETTINGS, SERVER, ""));
  expect(e.code).toBe(ERR_SYSTEMD_SETTING);
  expect(e.problems.map((p) => /targets\.beacon-01\.(\w+) is not set/.exec(p.message)?.[1])).toEqual(["host", "scope", "installRoot"]);
});

test.each([
  ["deploy@beacon-01.lighthouse.example", "-oProxyCommand=x", "targets.beacon-01.host"],
  ['"scope": "system"', '"scope": "root"', "targets.beacon-01.scope"],
  ['"/opt/apps"', '"opt/apps"', "targets.beacon-01.installRoot"],
  ['"/opt/apps"', '"/opt/../etc"', "targets.beacon-01.installRoot"],
  ['"/opt/apps"', '"~/apps"', "targets.beacon-01.installRoot"],
  ['"keepReleases": 3', '"keepReleases": 1', "keepReleases"],
  ['"user": "beacon", "keep', '"user": "a b", "keep', "Beacon.api.user"],
])("%s as %s is refused, naming the setting", async (from, to, setting) => {
  const e = await refusal(YAML, edit(SETTINGS, from, to));
  expect(e.code).toBe(ERR_SYSTEMD_SETTING);
  expect(e.message).toContain(setting);
});

test("a schedule with no exact systemd form is refused", async () => {
  const e = await refusal(edit(YAML, '"*/15 3 1,15 * 1"', '"@daily"'), SETTINGS);
  expect(e.code).toBe(ERR_SYSTEMD_SCHEDULE);
  expect(e.message).toContain('app.job Beacon.tidy: systemd has no exact form of @schedule "@daily"');
});

test("two apps that would be one unit on a host are refused, and the same app in two environments is not", async () => {
  const clash = await refusal(edit(YAML, "              name: reindex\n", "              name: apiWorker\n"), SETTINGS);
  expect(clash.code).toBe(ERR_SYSTEMD_UNIT_CLASH);
  expect(clash.message).toContain('would both be unit or directory "beacon-production-api-worker"');
  const oneHost = edit(SETTINGS, '"location": "Coast.North", "target": "workstation"', '"location": "Coast.North", "target": "beacon-01"');
  const units = (await tree(YAML, oneHost)).map((f) => f.path.split("/").pop());
  expect(units).toContain("beacon-production-api.service");
  expect(units).toContain("beacon-development-api.service");
});

test("a target on a platform with another emitter gets nothing", async () => {
  expect(await tree(YAML, edit(SETTINGS, '"emitter": "systemd"', '"emitter": "compose"'))).toEqual([]);
});

test("no file holds a key's value, and every key is named with its store", async () => {
  const files = await tree(YAML, SETTINGS);
  const readme = files.find((f) => f.path.endsWith("beacon-01/api/README.md"))!.content;
  expect(readme).toContain("| `DB_PASSWORD` | key `BEACON_API_DB_PASSWORD` (generated) | store vault");
  for (const f of files.filter((x) => x.path.includes("/release/"))) expect(f.content).not.toContain("DB_PASSWORD=");
});

test("an app's own variables in the settings join the ones its grants give it: a value is in the unit, a key is listed for the host's file", async () => {
  const doc = JSON.parse(SETTINGS) as { secrets: Record<string, unknown>; environments: Record<string, Record<string, unknown>> };
  doc.secrets["adopted"] = "vault";
  doc.environments["Production"]!["variables"] = { "lighthouse::Beacon.api": { LOG_LEVEL: "info", MAPS_KEY: { key: "BEACON_MAPS_KEY" } } };
  const files = await tree(YAML, JSON.stringify(doc));
  const unit = files.find((f) => f.content.includes("LOG_LEVEL"))!;
  expect(unit.content).toContain("LOG_LEVEL=info");
  expect(files.some((f) => f.path.endsWith("README.md") && f.content.includes("BEACON_MAPS_KEY"))).toBe(true);
});

test("a resource is a directory beside the apps: one named like an app is refused", async () => {
  const clash = await refusal(edit(edit(YAML, "              name: media\n", "              name: tidy\n"), "resource: Beacon.media", "resource: Beacon.tidy"), SETTINGS);
  expect(clash.code).toBe(ERR_SYSTEMD_UNIT_CLASH);
  expect(clash.message).toContain('would both be unit or directory "beacon-production-tidy"');
});

test.each([
  ['"user": "beacon" }\n  },', '"user": "a b" }\n  },', "resources.lighthouse::Beacon.ledger.user"],
  ['"version": "18" }', '"version": "18", "port": 70000 }', "resourceDefaults.host.rdb.port"],
  ['"version": "18" }', '"version": "18", "admin": "-oProxy" }', "resourceDefaults.host.rdb.admin"],
])("a resource's %s as %s is refused, naming the setting", async (from, to, setting) => {
  const e = await refusal(YAML, edit(SETTINGS, from, to));
  expect(e.code).toBe(ERR_SYSTEMD_SETTING);
  expect(e.message).toContain(setting);
});

test("a backup schedule with no exact systemd form is refused", async () => {
  const e = await refusal(YAML, edit(SETTINGS, '"backupSchedule": "30 2 * * *"', '"backupSchedule": "@daily"'));
  expect(e.code).toBe(ERR_SYSTEMD_SCHEDULE);
  expect(e.message).toContain("resource.rdb Beacon.ledger");
});

test("a database in a product this pack does not set up, or in a PostgreSQL older than its grants, is a fact and gets no directory", async () => {
  for (const [to, says] of [
    ['"product": "mysql", "version": "8"', "the settings keep it in mysql"],
    ['"product": "postgres", "version": "15"', "needs PostgreSQL 16 or later"],
  ] as const) {
    const files = await tree(YAML, edit(SETTINGS, '"product": "postgres", "version": "18"', to));
    expect(files.some((f) => f.path.includes("/db/"))).toBe(false);
    expect(files.find((f) => f.path.endsWith("unexpressed.md"))!.content).toContain(says);
    // An app that migrates it backs nothing up, and its host keeps it at the address the operator gives.
    const host = files.find((f) => f.path.endsWith("beacon-01/api/host.sh"))!.content;
    expect(host).toContain("BACKUPS=()");
    expect(host).toContain("REQUIRED=(DB_HOST DB_PASSWORD DB_PORT)");
  }
});

test("an app reaches a database in the cluster on its own host on 127.0.0.1, at the cluster's port", async () => {
  const files = await tree(YAML, edit(SETTINGS, '"version": "18" }', '"version": "18", "port": 5433 }'));
  const unit = files.find((f) => f.path.endsWith("units/beacon-production-api.service"))!.content;
  expect(unit).toContain('Environment="DB_HOST=127.0.0.1"');
  expect(unit).toContain('Environment="DB_PORT=5433"');
  expect(files.find((f) => f.path.endsWith("beacon-01/db/host.sh"))!.content).toContain("PORT=5433 ADMIN=postgres DATABASE=beacon_db");
});

test("provision: existing omits creation, backup and removal of a resource, and still wires its physical name and connection vars", async () => {
  const doc = JSON.parse(SETTINGS) as { environments: Record<string, Record<string, unknown>> };
  doc.environments["Production"]!["resources"] = {
    "lighthouse::Beacon.db": { provision: "existing", name: "beacon_prod_existing" },
  };
  const files = await tree(YAML, JSON.stringify(doc));
  expect(files.some((f) => f.path.includes("beacon-01/db/"))).toBe(false);
  const host = files.find((f) => f.path.endsWith("beacon-01/api/host.sh"))!.content;
  expect(host).toContain("BACKUPS=()");
  expect(host).toContain("REQUIRED=(DB_HOST DB_PASSWORD DB_PORT)");
  const unit = files.find((f) => f.path.endsWith("units/beacon-production-api.service"))!.content;
  expect(unit).toContain('Environment="DB_NAME=beacon_prod_existing"');
  expect(files.find((f) => f.path.endsWith("unexpressed.md"))!.content).toContain('resource.rdb Beacon.db is marked provision: "existing"');
  // In Development Beacon.db is NOT marked existing, so it is still provisioned.
  expect(files.some((f) => f.path.includes("workstation/db/provision.sh"))).toBe(true);
});

test("backupDays: 0 disables backup.sh and backup timer units, and a custom name renames the SQLite file and Postgres SQL", async () => {
  const doc = JSON.parse(SETTINGS) as { resources: Record<string, Record<string, unknown>> };
  doc.resources["lighthouse::Beacon.ledger"]!["backupDays"] = 0;
  doc.resources["lighthouse::Beacon.ledger"]!["name"] = "ledger_custom";
  doc.resources["lighthouse::Beacon.db"] = { name: "beacon_custom_db" };
  const files = await tree(YAML, JSON.stringify(doc));
  expect(files.some((f) => f.path.endsWith("beacon-01/ledger/backup.sh"))).toBe(false);
  expect(files.some((f) => f.path.includes("beacon-production-ledger-backup"))).toBe(false);
  expect(files.find((f) => f.path.endsWith("beacon-01/ledger/README.md"))!.content).toContain("ledger_custom.sqlite3");
  expect(files.some((f) => f.path.endsWith("beacon-01/db/beacon_custom_db.sql"))).toBe(true);
  expect(files.find((f) => f.path.endsWith("units/beacon-production-api.service"))!.content).toContain('Environment="DB_NAME=beacon_custom_db"');
});

test("old backup spellings are refused with the new names, and systemdFiles declares its settingsKeys", async () => {
  await expect(settingsFrom(edit(SETTINGS, '"backupSchedule":', '"backup":'))).rejects.toThrow("backupSchedule");
  await expect(settingsFrom(edit(SETTINGS, '"backupDays":', '"keepBackups":'))).rejects.toThrow("backupDays");
  const keys = systemdFiles().settingsKeys;
  expect(keys?.emitter).toBe("systemd");
  expect(keys?.target).toContain("installRoot");
  expect(keys?.app).toContain("migrate");
  expect(keys?.resource).toContain("backupSchedule");
  expect(keys?.resource).toContain("backupDays");
  expect(keys?.resource).toContain("provision");
  expect(keys?.resource).toContain("name");
});

test("a user unit's backup under ~ names the account's home by systemd's %h specifier, not a literal %%h", async () => {
  const files = await tree(YAML, edit(SETTINGS, '"scope": "system", "installRoot": "/opt/apps"', '"scope": "user", "installRoot": "~/apps"'));
  for (const name of ["beacon-production-ledger", "beacon-production-media"]) {
    const unit = files.find((f) => f.path.endsWith(`units/${name}-backup.service`))!.content;
    expect(unit.split("\n")).toContain(`ExecStart=/bin/bash %h/apps/${name}/backup.sh`);
  }
});

const script = (files: HostFile[], app: string): string => files.find((f) => f.path.endsWith(`/production/beacon/beacon-01/${app}/deploy.sh`))!.content;

test("an image named by its digest is deployed as that digest, with no tag needed", async () => {
  const digest = `sha256:${"cd".repeat(32)}`;
  const sh = script(await tree(YAML, edit(SETTINGS, '"tag": "1.4.0"', `"digest": "${digest}"`)), "tiles");
  expect(sh).toContain(`IMAGE='registry.lighthouse.example/beacon/tiles@${digest}' IMAGE_TAG=''`);
});

test("production is checked in every deploy.sh, and a release tag only where the settings ask for one", async () => {
  const plain = await tree(YAML, SETTINGS);
  for (const app of ["api", "tidy", "tiles"]) expect(script(plain, app)).toContain("CHECKS=(--check production)");
  const asked = await tree(YAML, edit(SETTINGS, '"tag": "1.4.0"', '"tag": "1.4.0", "requireReleaseTag": true'));
  expect(script(asked, "tiles")).toContain("CHECKS=(--check production --require-tag)");
  expect(script(asked, "api")).toContain("CHECKS=(--check production)");
});

test.each(["$(touch x)", "a;b", "`id`", "a b", "../x", "-x"])("a process called %p is refused: units and scripts carry its name", async (name) => {
  const e = await refusal(edit(YAML, "                    name: worker\n", `                    name: ${JSON.stringify(name)}\n`), SETTINGS);
  expect(e.code).toBe(ERR_SYSTEMD_NAME);
  expect(e.message).toContain(`${name}": units and scripts carry these names`);
});

test("a release lists the units a pause holds: a worker's service, a scheduled job's timer, and nothing where nothing is marked", async () => {
  const listed = (files: HostFile[], app: string): string | undefined => files.find((f) => f.path.endsWith(`/production/beacon/beacon-01/${app}/release/pausable`))?.content;
  const marked = await tree(YAML, SETTINGS);
  expect(listed(marked, "api")).toMatch(/^[^#\n]*worker[^\n]*\.service\n(?![^#])/m);
  expect(listed(marked, "tidy")).toMatch(/^[^#\n]*tidy[^\n]*\.timer\n(?![^#])/m);
  expect(listed(marked, "tiles")).toBeUndefined();
  const none = await tree(YAML.replaceAll(/^ +pausable: true\n/gm, ""), SETTINGS);
  expect(none.filter((f) => f.path.endsWith("/release/pausable"))).toEqual([]);
});

test("@healthCommand writes a cmd line in release/health and names it in the README", async () => {
  const withCmd = edit(
    YAML,
    "                    name: worker\n",
    "                    name: worker\n                    healthCommand:\n                      - python3\n                      - check.py\n                      - --ok\n",
  );
  const files = await tree(withCmd, SETTINGS);
  const health = files.find((f) => f.path.endsWith("/production/beacon/beacon-01/api/release/health"))!.content;
  expect(health).toContain("beacon-production-api-worker.service 60 cmd 'python3' 'check.py' '--ok'");
  const host = files.find((f) => f.path.endsWith("/production/beacon/beacon-01/api/host.sh"))!.content;
  expect(host).toMatch(/^TOOLS=\(.*\)$/m);
  expect(host).not.toMatch(/^TOOLS=.*runuser/m);
  const readme = files.find((f) => f.path.endsWith("/production/beacon/beacon-01/api/README.md"))!.content;
  expect(readme).toContain("`python3 check.py --ok`");
});

test("job triggers (@onMessages, @onFiles) are listed in unexpressed.md", async () => {
  const withTriggers = edit(
    YAML,
    "          - app.job:\n              name: tidy\n",
    "          - resource.queue:\n              name: inbox\n          - resource.objectStore:\n              name: drops\n          - app.job:\n              name: tidy\n              onMessages:\n                - inbox\n              onFiles:\n                - drops\n",
  );
  const files = await tree(withTriggers, SETTINGS);
  const unexpressed = files.find((f) => f.path.endsWith("unexpressed.md"))!.content;
  expect(unexpressed).toContain("app.job Beacon.tidy declares @onMessages lighthouse::Beacon.inbox, @onFiles lighthouse::Beacon.drops");
});

test("an app holding a token for another system's database creates nothing of that system and only gets adopted variables", async () => {
  const withToken = edit(
    edit(
      YAML,
      "    - system.software:\n        name: Beacon\n",
      `    - system.software:\n        name: Archive\n        owner: Lighthouse\n        children:\n          - resource.rdb:\n              name: vault\n          - role.token:\n              name: beaconReader\n              heldBy: Beacon\n              children:\n                - grant.rdb:\n                    resource: vault\n                    access: read\n\n    - system.software:\n        name: Beacon\n`,
    ),
    "          - role.service:\n              name: api\n",
    "          - role.service:\n              name: api\n              holds:\n                - Archive.beaconReader\n",
  );
  const files = await tree(withToken, SETTINGS);
  expect(files.some((f) => f.path.includes("/archive/"))).toBe(false);
  const readme = files.find((f) => f.path.endsWith("/production/beacon/beacon-01/api/README.md"))!.content;
  expect(readme).toContain("`ARCHIVE_VAULT_PASSWORD`");
  expect(readme).toContain("`ARCHIVE_BEACON_READER_VAULT_PASSWORD` (adopted)");
});
