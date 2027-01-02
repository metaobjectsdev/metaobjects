// systemdTree's refusals and rules that the golden tree does not show on its own.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { ERR_SYSTEMD_NAME, ERR_SYSTEMD_SCHEDULE, ERR_SYSTEMD_SETTING, ERR_SYSTEMD_UNIT_CLASH, SystemdError, systemdFiles, systemdTree, type HostFile, type SystemdTreeOptions } from "../src/index.js";
import { LIVE } from "./golden.js";
import { SETTINGS, YAML, lighthouse, settingsFrom } from "./lighthouse.js";

/** `text` with one piece replaced, which has to be there. */
function edit(text: string, from: string, to: string): string {
  expect(text).toContain(from);
  return text.replace(from, to);
}

async function tree(yaml: string, settings: string, options?: SystemdTreeOptions): Promise<HostFile[]> {
  return systemdTree(await lighthouse(yaml), await settingsFrom(settings), "ab".repeat(32), ".", options);
}

async function refusal(yaml: string, settings: string, options?: SystemdTreeOptions): Promise<SystemdError> {
  try {
    await tree(yaml, settings, options);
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
  const oneHost = edit(SETTINGS, '"location": "Coast.North", "target": "workstation"', '"location": "Coast.North", "target": "beacon-01"').replace('"migrate": "python3 dist/migrate.py" }', '"migrate": "python3 dist/migrate.py", "user": "beacon" }');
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
  const clash = await refusal(edit(edit(YAML, "              name: media\n", "              name: tidy\n"), "resource: Beacon.media", "resource: Beacon.tidy").replaceAll("resource: media", "resource: tidy"), SETTINGS);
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
test("app @settings reaches systemd units per environment, secrets go to README/.env, and @phase: build passes to build.command or notes unexpressed", async () => {
  const { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders } = await import("@metaobjectsdev/metadata");
  const { configProvider } = await import("@metaobjectsdev/pack-config");
  const { provider: deliveryProvider } = await import("@metaobjectsdev/pack-delivery");
  const { provider: systemdProvider } = await import("../src/index.js");

  const yaml = `
metadata:
  package: acme
  children:
    - organization.company: { name: Acme }
    - location.jurisdiction: { name: US, countries: [US], children: [ { location.region: { name: East } } ] }
    - environment.stage: { name: Production, owner: Acme, purpose: production }
    - environment.stage: { name: Staging, owner: Acme, purpose: staging }
    - object.settings:
        name: AppCfg
        children:
          - field.string: { name: tenantId, required: true }
          - field.string: { name: apiKey, required: true, secret: true }
          - field.string: { name: buildTag, phase: build, default: dev }
          - field.string: { name: npmToken, phase: build, secret: true }
    - system.software:
        name: Shop
        owner: Acme
        children:
          - app.service:
              name: api
              settings: [AppCfg]
              children:
                - build.command: { name: b, command: "npm run build" }
                - runtime.process: { name: web, command: "node dist/server.js", port: 8080, healthPath: /health }
          - app.service:
              name: worker
              settings: [AppCfg]
              children:
                - build.image: { name: b, repository: registry.example/shop/worker }
    - deployment.system: { name: shop-prod, system: Shop, environment: Production, locations: [US.East] }
    - deployment.system: { name: shop-stg, system: Shop, environment: Staging, locations: [US.East] }
`;
  const registry = composeRegistry([...coreProviders, configProvider, deliveryProvider, systemdProvider]);
  const res = await new MetaDataLoader({ registry, strict: true }).load([new InMemoryStringSource(yaml, { id: "meta.yaml", format: "yaml" })]);
  expect(res.errors).toEqual([]);

  const settings = await settingsFrom(
    JSON.stringify({
      platforms: { host: { emitter: "systemd" } },
      targets: { srv: { platform: "host", country: "US", host: "srv.example", scope: "system", installRoot: "/opt/apps" } },
      placement: [{ location: "US.East", target: "srv" }],
      secrets: { stores: { vault: { product: "openbao" } }, generated: { host: "vault" }, adopted: "vault" },
      environments: {
        Production: {
          apps: { "acme::Shop.worker": { tag: "1.0.0" } },
          settings: { "acme::AppCfg.tenantId": "prod-tenant", "acme::AppCfg.buildTag": "prod-build" },
        },
        Staging: {
          apps: { "acme::Shop.worker": { tag: "1.0.0" } },
          settings: { "acme::AppCfg.tenantId": "stg-tenant" },
        },
      },
    }),
  );
  const files = new Map(systemdTree(res.root, settings, "ab".repeat(32)).map((f) => [f.path, f.content] as const));
  const prodUnit = files.get("deploy/host/production/shop/srv/api/release/units/shop-production-api.service")!;
  const stgUnit = files.get("deploy/host/staging/shop/srv/api/release/units/shop-staging-api.service")!;
  expect(prodUnit).toContain('Environment="APP_CFG_TENANT_ID=prod-tenant"');
  expect(stgUnit).toContain('Environment="APP_CFG_TENANT_ID=stg-tenant"');
  expect(prodUnit).not.toContain("APP_CFG_BUILD_TAG");
  const prodDeploy = files.get("deploy/host/production/shop/srv/api/deploy.sh")!;
  expect(prodDeploy).toContain("BUILD_ENV=('APP_CFG_BUILD_TAG=prod-build')");
  expect(prodDeploy).toContain('env "${BUILD_ENV[@]}" bash -c "$BUILD_COMMAND"');
  const prodHost = files.get("deploy/host/production/shop/srv/api/host.sh")!;
  expect(prodHost).toContain("REQUIRED=(APP_CFG_API_KEY)");
  const prodReadme = files.get("deploy/host/production/shop/srv/api/README.md")!;
  expect(prodReadme).toContain("| `APP_CFG_API_KEY` | key `APP_CFG_API_KEY` (adopted) | store vault");
  const unexpressed = files.get("deploy/host/unexpressed.md")!;
  expect(unexpressed).toContain("`APP_CFG_NPM_TOKEN` (@phase: build): deploy.sh never writes a secret to disk");
  expect(unexpressed).toContain("app.service Shop.worker has build-time settings `APP_CFG_BUILD_TAG`, `APP_CFG_NPM_TOKEN` (@phase: build): it runs a pre-built image");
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

test("a job that is the only user of its queue through a role group (@memberOf) gets its variables and product check on systemd", async () => {
  const { ERR_PRODUCT_UNSET, settingsFindings } = await import("@metaobjectsdev/pack-delivery");
  const grouped = edit(
    edit(
      YAML,
      "          - app.job:\n              name: tidy\n              runsAs: api\n",
      `          - resource.queue:
              name: inbox
          - role.group:
              name: consumers
              children:
                - grant.queue:
                    resource: inbox
                    access: consume
          - role.service:
              name: tidy
              memberOf:
                - consumers
          - app.job:
              name: tidy
              runsAs: tidy
              onMessages:
                - inbox
`,
    ),
    "          - resource.rdb:\n              name: db\n",
    "          - resource.rdb:\n              name: db\n",
  );
  const root = await lighthouse(grouped);

  const noQueueProduct = await settingsFrom(SETTINGS);
  expect(settingsFindings(root, noQueueProduct).some((f) => f.code === ERR_PRODUCT_UNSET && f.message.includes("lighthouse::Beacon.inbox"))).toBe(true);

  const doc = JSON.parse(SETTINGS) as { resourceDefaults: Record<string, Record<string, unknown>> };
  doc.resourceDefaults["host"]!["queue"] = { product: "rabbitmq" };
  const withQueueProduct = await settingsFrom(JSON.stringify(doc));
  expect(settingsFindings(root, withQueueProduct).some((f) => f.code === ERR_PRODUCT_UNSET && f.message.includes("lighthouse::Beacon.inbox"))).toBe(false);

  const files = systemdTree(root, withQueueProduct, "ab".repeat(32));
  const unit = files.find((f) => f.path.endsWith("/production/beacon/beacon-01/tidy/release/units/beacon-production-tidy.service"))!.content;
  expect(unit).toContain('Environment="INBOX_NAME=beacon-inbox"');
  expect(unit).toContain('Environment="INBOX_USERNAME=beacon_tidy"');
  const hostSh = files.find((f) => f.path.endsWith("/production/beacon/beacon-01/tidy/host.sh"))!.content;
  expect(hostSh).toContain("INBOX_PASSWORD");
  const readme = files.find((f) => f.path.endsWith("/production/beacon/beacon-01/tidy/README.md"))!.content;
  expect(readme).toContain("| `INBOX_PASSWORD` | key `BEACON_TIDY_INBOX_PASSWORD` (generated) |");
});

/** The settings with `volume` as Beacon.media's, and `apps` merged into Production's. */
function withMedia(volume: Record<string, unknown>, apps: Record<string, Record<string, unknown>> = {}): string {
  const doc = JSON.parse(SETTINGS) as { resources: Record<string, unknown>; environments: Record<string, { apps: Record<string, Record<string, unknown>> }> };
  doc.resources["lighthouse::Beacon.media"] = volume;
  const all = doc.environments["Production"]!.apps;
  for (const [app, values] of Object.entries(apps)) all[app] = { ...all[app], ...values };
  return JSON.stringify(doc);
}
const TILES_READ = edit(YAML, "              name: tiles\n              runsAs: api\n", "              name: tiles\n              runsAs: reader\n");

test("an image has a volume at its mount path, read only where the grant says read, and mountPath moves it", async () => {
  const files = await tree(TILES_READ, withMedia({ mountPath: "/srv/tiles" }));
  const unit = files.find((f) => f.path.endsWith("units/beacon-production-tiles.service"))!.content;
  expect(unit).toContain('--mount "type=bind,src=/opt/apps/beacon-production-media/data,dst=/srv/tiles,readonly"');
  expect(unit).toContain('Environment="MEDIA_PATH=/srv/tiles"');
  expect(unit).not.toContain("ReadOnlyPaths=");
  // A command runs on the host's own files, so it keeps the directory, and the setting is named as unused.
  expect(files.find((f) => f.path.endsWith("units/beacon-production-api.service"))!.content).toContain('Environment="MEDIA_PATH=/opt/apps/beacon-production-media/data"');
  expect(files.find((f) => f.path.endsWith("unexpressed.md"))!.content).toContain("so the mountPath of resource.volume Beacon.media is not used");
});

test("a volume that is already there is given to its apps by hostPath, and nothing here makes it", async () => {
  const files = await tree(YAML, withMedia({ provision: "existing", hostPath: "/srv/media" }));
  expect(files.some((f) => f.path.includes("/media/"))).toBe(false);
  const unit = files.find((f) => f.path.endsWith("units/beacon-production-api.service"))!.content;
  expect(unit).toContain("AssertPathIsDirectory=/srv/media\n");
  expect(unit).toContain('Environment="MEDIA_PATH=/srv/media"');
  expect(files.find((f) => f.path.endsWith("beacon-01/api/README.md"))!.content).toContain("The directory `/srv/media` has to be there");
});

test("a volume no app uses is still made, and is named as unused", async () => {
  const yaml = YAML.replaceAll(/                - grant\.volume:\n                    resource: media\n                    access: \w+\n/g, "").replace("              name: reader\n              children:\n", "              name: reader\n");
  const files = await tree(yaml, SETTINGS);
  expect(files.some((f) => f.path.endsWith("beacon-01/media/provision.sh"))).toBe(true);
  expect(files.some((f) => f.content.includes("MEDIA_PATH") || f.content.includes("AssertPathIsDirectory"))).toBe(false);
  expect(files.find((f) => f.path.endsWith("unexpressed.md"))!.content).toContain("no app here runs as a role with a grant.volume on it");
});

test.each([
  ["an existing volume with no path", withMedia({ provision: "existing" }), ["Beacon.media", "hostPath is not set"]],
  ["a relative path", withMedia({ provision: "existing", hostPath: "srv/media" }), ["lighthouse::Beacon.media.hostPath", "absolute path"]],
  ["a path with a space", withMedia({ provision: "existing", hostPath: "/srv/my media" }), ["lighthouse::Beacon.media.hostPath"]],
  ["a path of a volume that is not there yet", withMedia({ hostPath: "/srv/media" }), ["lighthouse::Beacon.media.hostPath", 'provision: "existing"']],
  ["a product", withMedia({ product: "nfs" }), ["lighthouse::Beacon.media.product", "remove it"]],
  ["two writers with two accounts", withMedia({}, { "lighthouse::Beacon.tidy": { user: "sweeper" } }), ["Beacon.api.user", "Beacon.tidy.user", "give them one account"]],
  ["an owner who is not the writer", withMedia({ user: "keeper" }), ["lighthouse::Beacon.media.user", "Beacon.api.user"]],
  ["a writer with no account", edit(SETTINGS, '"lighthouse::Beacon.tidy": { "user": "beacon" },', ""), ["Beacon.tidy.user is not set", "writes resource.volume Beacon.media"]],
])("%s is refused, naming the settings", async (_, settings, says) => {
  const e = await refusal(YAML, settings);
  expect(e.code).toBe(ERR_SYSTEMD_SETTING);
  for (const text of says) expect(e.message).toContain(text);
});

/** The `--property=` words host.sh gives systemd-run for a health command, when `unit` is the installed unit and `home` the account's. */
function healthProperties(hostSh: string, unit: HostFile, home: string): string[] {
  const run = /^run_health_cmd\(\) \{[\s\S]*?^\}$/m.exec(hostSh)![0];
  const dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-systemd-health-"));
  try {
    writeFileSync(join(dir, "app.service"), unit.content);
    const script = `systemd_run() { printf '%s\\n' "$@" > "$units/words"; }\n${run}\nunits="$1" IS_IMAGE=''\nrun_health_cmd app.service true`;
    const r = spawnSync("bash", ["-c", script, "bash", dir], { encoding: "utf8", env: { ...process.env, HOME: home } });
    expect(r.stderr).toBe("");
    return readFileSync(join(dir, "words"), "utf8").split("\n").filter((w) => w.startsWith("--property="));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a user unit's health command is given the volume's directory under the account's home", async () => {
  const yaml = edit(YAML, "                    restart: onFailure\n", "                    restart: onFailure\n                    healthCommand: [python3, dist/check.py]\n");
  const files = await tree(yaml, SETTINGS);
  const propertiesOn = (target: string, environment: string): string[] => {
    const hostSh = files.find((f) => f.path.includes(`/${target}/`) && f.path.endsWith("/api/host.sh"))!.content;
    const unit = files.find((f) => f.path.endsWith(`units/beacon-${environment}-api.service`))!;
    return healthProperties(hostSh, unit, "/srv/keeper");
  };
  // systemd-run takes a property's value as it is, so `%h` has to be the home by then.
  expect(propertiesOn("workstation", "development")).toContain('--property=Environment="MEDIA_PATH=/srv/keeper/apps/beacon-development-media/data"');
  expect(propertiesOn("beacon-01", "production")).toContain('--property=Environment="MEDIA_PATH=/opt/apps/beacon-production-media/data"');
});

test("a job with @timeZone writes that zone into its timer and README, and leaves backup timers in UTC", async () => {
  const yaml = edit(
    YAML,
    '              schedule: "*/15 3 1,15 * 1"\n',
    '              schedule: "30 17 * * *"\n              timeZone: America/New_York\n',
  );
  const files = await tree(yaml, SETTINGS);
  const timer = files.find((f) => f.path.endsWith("units/beacon-production-tidy.timer"))!.content;
  expect(timer).toContain('# @schedule "30 17 * * *", in America/New_York.');
  expect(timer).toContain("OnCalendar=*-*-* 17:30:00 America/New_York\n");
  const readme = files.find((f) => f.path.endsWith("beacon-01/tidy/README.md"))!.content;
  expect(readme).toContain("`30 17 * * *` in America/New_York, as `beacon-production-tidy.timer`.");
  const backupTimer = files.find((f) => f.path.endsWith("units/beacon-production-media-backup.timer"))!.content;
  expect(backupTimer).toContain("UTC\n");
});

test.each([
  "Mars/Base",
  "america/new_york",
  "utc",
  "gmt",
  "etc/utc",
  "us/eastern",
  "america/montreal",
  "+05:00",
  "America/New York",
])("an unknown, wrong-case or offset @timeZone (%s) is refused", async (zone) => {
  const yaml = edit(
    YAML,
    '              schedule: "*/15 3 1,15 * 1"\n',
    `              schedule: "30 17 * * *"\n              timeZone: ${JSON.stringify(zone)}\n`,
  );
  const e = await refusal(yaml, SETTINGS);
  expect(e.code).toBe(ERR_SYSTEMD_SCHEDULE);
  expect(e.message).toContain(`app.job Beacon.tidy: @timeZone ${JSON.stringify(zone)} is not an IANA time zone this machine knows`);
});

test("a @timeZone alias spelled as the zone database spells it is written as given", async () => {
  const yaml = edit(
    YAML,
    '              schedule: "*/15 3 1,15 * 1"\n',
    '              schedule: "30 17 * * *"\n              timeZone: Etc/UTC\n',
  );
  const files = await tree(yaml, SETTINGS);
  const timer = files.find((f) => f.path.endsWith("units/beacon-production-tidy.timer"))!.content;
  expect(timer).toContain("OnCalendar=*-*-* 17:30:00 Etc/UTC\n");
});

test("without a zone database on the generating machine, valid Intl zones such as Europe/Kyiv are accepted and unknown zones are still refused", async () => {
  const scratch = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-systemd-no-zoneinfo-"));
  const missing = join(scratch, "zoneinfo");
  try {
    const kyiv = edit(
      YAML,
      '              schedule: "*/15 3 1,15 * 1"\n',
      '              schedule: "30 17 * * *"\n              timeZone: Europe/Kyiv\n',
    );
    const files = await tree(kyiv, SETTINGS, { zoneinfoDir: missing });
    const timer = files.find((f) => f.path.endsWith("units/beacon-production-tidy.timer"))!.content;
    expect(timer).toContain("OnCalendar=*-*-* 17:30:00 Europe/Kyiv\n");

    const unknown = edit(
      YAML,
      '              schedule: "*/15 3 1,15 * 1"\n',
      '              schedule: "30 17 * * *"\n              timeZone: Mars/Base\n',
    );
    const e = await refusal(unknown, SETTINGS, { zoneinfoDir: missing });
    expect(e.code).toBe(ERR_SYSTEMD_SCHEDULE);
    expect(e.message).toContain('app.job Beacon.tidy: @timeZone "Mars/Base" is not an IANA time zone this machine knows');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

const HAS_SYSTEMD_ANALYZE = spawnSync("systemd-analyze", ["--version"]).status === 0;

test("write: job-units writes only each scheduled job's service and timer, with release.env optional", async () => {
  const yaml = edit(
    YAML,
    '              schedule: "*/15 3 1,15 * 1"\n',
    '              schedule: "30 17 * * *"\n              timeZone: America/New_York\n',
  );
  const files = await tree(yaml, SETTINGS, { write: "job-units" });
  expect(files.map((f) => f.path)).toEqual([
    "deploy/host/production/beacon/beacon-01/tidy/release/units/beacon-production-tidy.service",
    "deploy/host/production/beacon/beacon-01/tidy/release/units/beacon-production-tidy.timer",
  ]);
  const service = files[0]!.content;
  const timer = files[1]!.content;
  expect(service).toContain("EnvironmentFile=-/opt/apps/beacon-production-tidy/current/.release/release.env\n");
  expect(timer).toContain("OnCalendar=*-*-* 17:30:00 America/New_York\n");

  if (HAS_SYSTEMD_ANALYZE || LIVE) {
    const scratch = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-systemd-job-units-"));
    try {
      for (const f of files) writeFileSync(join(scratch, basename(f.path)), f.content);
      mkdirSync(join(scratch, "run"), { mode: 0o700 });
      mkdirSync(join(scratch, "systemd"));
      for (const target of ["basic", "sysinit"]) writeFileSync(join(scratch, "systemd", `${target}.target`), "[Unit]\nDescription=stand-in\n");
      const units = files.map((f) => join(scratch, basename(f.path)));
      const r = spawnSync("systemd-analyze", ["--system", "--man=no", "verify", ...units], {
        encoding: "utf8",
        env: { PATH: process.env["PATH"], HOME: scratch, XDG_RUNTIME_DIR: join(scratch, "run"), SYSTEMD_UNIT_PATH: `${scratch}:${join(scratch, "systemd")}` },
      });
      expect(r.stderr).toBe("");
      expect(r.status).toBe(0);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
});

test("write: job-units refuses a scheduled job built as an image", async () => {
  const yaml = edit(
    YAML,
    "          - app.job:\n              name: tidy\n              runsAs: api\n              schedule: \"*/15 3 1,15 * 1\"\n              children:\n                - build.command:\n                    command: sh app/build.sh\n",
    "          - app.job:\n              name: tidy\n              runsAs: api\n              schedule: \"*/15 3 1,15 * 1\"\n              children:\n                - build.image:\n                    repository: registry.lighthouse.example/beacon/tidy\n",
  );
  const doc = JSON.parse(SETTINGS) as { environments: { Production: { apps: Record<string, Record<string, unknown>> } } };
  doc.environments.Production.apps["lighthouse::Beacon.tidy"] = { tag: "1.0.0" };
  const e = await refusal(yaml, JSON.stringify(doc), { write: "job-units" });
  expect(e.code).toBe(ERR_SYSTEMD_SETTING);
  expect(e.message).toContain("job-units needs an app with a build directory; an image is started by its release file");
});

test("write: job-units still refuses an invalid schedule or time zone", async () => {
  const yaml = edit(
    YAML,
    '              schedule: "*/15 3 1,15 * 1"\n',
    '              schedule: "30 17 * * *"\n              timeZone: Mars/Base\n',
  );
  const e = await refusal(yaml, SETTINGS, { write: "job-units" });
  expect(e.code).toBe(ERR_SYSTEMD_SCHEDULE);
  expect(e.message).toContain('app.job Beacon.tidy: @timeZone "Mars/Base"');
});

test("an app without a migrate setting has no migration wording in its generated files, while one with migrate keeps it", async () => {
  const files = await tree(YAML, SETTINGS);
  for (const app of ["tidy", "reindex"]) {
    const appFiles = files.filter((f) => f.path.includes(`/beacon-01/${app}/`));
    expect(appFiles.length).toBeGreaterThan(0);
    for (const f of appFiles) {
      expect(f.content, `${f.path} should not mention migration`).not.toMatch(/migrat/i);
      expect(f.content, `${f.path} should not include migration rollback note`).not.toContain("When the newer release changed a table");
      expect(f.content, `${f.path} should not include ROLLBACK_NOTE`).not.toContain("ROLLBACK_NOTE");
      expect(f.content, `${f.path} should not include BACKUPS`).not.toContain("BACKUPS=");
      expect(f.content, `${f.path} should not include NEEDS_MIGRATE_ENV`).not.toContain("NEEDS_MIGRATE_ENV");
    }
  }

  // A service with no migrate setting also gets no migration wording.
  const noMigrateSettings = edit(SETTINGS, '"migrate": "python3 dist/migrate.py", ', "");
  const noMigrateFiles = await tree(YAML, noMigrateSettings);
  for (const f of noMigrateFiles.filter((x) => x.path.includes("/beacon-01/api/"))) {
    expect(f.content, `${f.path} should not mention migration`).not.toMatch(/migrat/i);
    expect(f.content).not.toContain("When the newer release changed a table");
  }

  // An app with migrate keeps its migration steps and rollback guidance.
  const apiReadme = files.find((f) => f.path.endsWith("/beacon-01/api/README.md"))!.content;
  expect(apiReadme).toContain("Migrates:");
  expect(apiReadme).toContain("### When the newer release changed a table");
  const apiDeploy = files.find((f) => f.path.endsWith("/beacon-01/api/deploy.sh"))!.content;
  expect(apiDeploy).toContain("migrates, swaps");
  expect(apiDeploy).toContain("migrating and restarting it");
  const apiHost = files.find((f) => f.path.endsWith("/beacon-01/api/host.sh"))!.content;
  expect(apiHost).toContain("ROLLBACK_NOTE=");
  expect(apiHost).toContain("BACKUPS=(");
});
