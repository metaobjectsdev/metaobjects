// What the planner refuses, and what it lists instead of dropping.
import { describe, expect, test } from "bun:test";
import { deliveryNames } from "@metaobjectsdev/pack-delivery";
import { composeTree } from "../../../compose/typescript/src/index.js";
import { quillhaven, setupSettings } from "../../../compose/typescript/test/quillhaven.js";
import { systemdTree } from "../../../systemd/typescript/src/index.js";
import { RailwayError, railwayFiles, railwayTree } from "../src/index.js";
import { SETTINGS, TOLLBRIDGE_YAML, YAML, settingsFrom, switchyard, tollbridge, tollbridgeSettings } from "./switchyard.js";

type Json = string | number | boolean | { [key: string]: Json };
/** A key path in the settings, and its new value; undefined removes it. */
type Change = readonly [path: readonly string[], value: Json | undefined];

const changed = (...changes: readonly Change[]): string => change(SETTINGS, changes);

function change(json: string, changes: readonly Change[]): string {
  const settings = JSON.parse(json) as { [key: string]: Json };
  for (const [path, value] of changes) {
    let at = settings;
    for (const key of path.slice(0, -1)) at = at[key] as { [key: string]: Json };
    if (value === undefined) delete at[path.at(-1)!];
    else at[path.at(-1)!] = value;
  }
  return JSON.stringify(settings);
}

async function tree(settings: string, yaml: string = YAML): Promise<Map<string, string>> {
  return new Map(railwayTree(await switchyard(yaml), await settingsFrom(settings), "ab".repeat(32)).map((f) => [f.path, f.content]));
}

async function problems(settings: string, yaml: string = YAML): Promise<string[]> {
  try {
    await tree(settings, yaml);
  } catch (e) {
    if (e instanceof RailwayError) return e.problems.map((p) => `${p.code}: ${p.message}`);
    throw e;
  }
  return [];
}

const RAILWAY_TS = "deploy/railway/signals/.railway/railway.ts";
const OPENBAO = { product: "openbao", address: "https://bao.switchyard.example" };
const SEALED = { product: "railway-sealed-variables" };
const CONSOLE = "switchyard::Signals.console";
const YARD = "switchyard::Signals.yard";

describe("refused", () => {
  const CASES: readonly [string, Change, string][] = [
    ["a target with no project", [["targets", "signals-production", "project"], undefined], "ERR_RAILWAY_SETTING: targets.signals-production.project is not set"],
    ["a partial Railway would not take", [["targets", "signals-production", "partial"], "two words"], 'ERR_RAILWAY_SETTING: targets.signals-production.partial is "two words"'],
    ["two partials in one file", [["targets", "signals-staging", "partial"], "other"], 'another target of project "signals" gives "signals-estate"'],
    ["a repository that is not owner/name", [["environments", "Production", "apps", CONSOLE, "githubRepo"], "https://github.com/switchyard/signals"], `environments.Production.apps.${CONSOLE}.githubRepo is "https://github.com/switchyard/signals"`],
    ["replicas that are not a count", [["environments", "Production", "apps", CONSOLE, "replicas"], 0], `environments.Production.apps.${CONSOLE}.replicas is 0: give a whole number, 1 or more`],
    ["check suites that are not on or off", [["environments", "Production", "apps", CONSOLE, "checkSuites"], "yes"], 'checkSuites is "yes": give true or false'],
    ["two services of one name", [["environments", "Production", "apps", YARD, "service"], "console"], `ERR_RAILWAY_NAME_CLASH: app.service ${CONSOLE} and app.service ${YARD} would both be service "console"`],
    ["a database and a service of one name", [["environments", "Production", "apps", YARD, "service"], "signals-db"], 'would both be service "signals-db"'],
    ["two projects of one skill", [["targets", "signals-staging", "project"], "Signals"], 'would both be written to .claude/skills/railway-signals/SKILL.md'],
    ["a store keys-axi reads with no project", [["secrets", "stores", "production", "project"], undefined], "secrets.stores.production.project is not set"],
    ["a reader there is not", [["secrets", "stores", "production", "reader"], "vault"], 'secrets.stores.production.reader is "vault"'],
    ["a source Railway has no such thing as", [["environments", "Production", "apps", YARD, "source"], "zip"], `environments.Production.apps.${YARD}.source is "zip": give "repo" or "upload"`],
    ["an upload that also names a repository", [["environments", "Production", "apps", YARD, "source"], "upload"], `environments.Production.apps.${YARD}.source is "upload", and environments.Production.apps.${YARD}.githubRepo names switchyard/signals: a service has one source`],
    ["a repository source with no repository", [["environments", "Staging", "apps", YARD], { source: "repo" }], `environments.Staging.apps.${YARD}.source is "repo", and environments.Staging.apps.${YARD}.githubRepo is not set`],
    ["a source for an app that runs an image", [["environments", "Production", "apps", "switchyard::Signals.lamps", "source"], "upload"], "and the app runs the image registry.switchyard.example/signals/lamps: an image is its own source"],
  ];
  test.each(CASES)("%s", async (_name, change, message) => {
    const found = await problems(changed(change));
    expect(found.join("\n")).toContain(message);
    expect(found).toHaveLength(1);
  });

  test("a schedule Railway cannot keep", async () => {
    const found = await problems(SETTINGS, YAML.replace("*/20 6-22 * * mon-fri", "*/2 * * * *"));
    expect(found.join("\n")).toContain('ERR_RAILWAY_SCHEDULE: app.job Signals.tidy: Railway cannot keep @schedule "*/2 * * * *"');
  });

  test("a scheduled job with a non-UTC @timeZone is refused, while UTC is accepted", async () => {
    const withZone = (zone: string) =>
      YAML.replace(
        'schedule: "*/20 6-22 * * mon-fri"',
        `schedule: "*/20 6-22 * * mon-fri"\n              timeZone: ${zone}`,
      );
    const expected =
      'ERR_RAILWAY_SCHEDULE: app.job Signals.tidy: Railway runs schedules in UTC only, and @timeZone is "America/New_York": remove @timeZone and give @schedule in UTC, or run the job on a platform that keeps a zone';
    const refused = await problems(SETTINGS, withZone("America/New_York"));
    expect(refused).toEqual([expected, expected]);
    expect(await problems(SETTINGS, withZone("UTC"))).toEqual([]);
  });

  test("and every problem is reported at once", async () => {
    const found = await problems(
      changed([["environments", "Production", "apps", CONSOLE, "replicas"], "two"], [["environments", "Staging", "apps", CONSOLE, "githubRepo"], "signals"]),
    );
    expect(found).toHaveLength(2);
  });
});

describe("secrets", () => {
  test("a store of any product is read from the environment", async () => {
    const files = await tree(changed([["secrets", "stores", "production"], OPENBAO], [["secrets", "stores", "staging", "reader"], undefined]));
    expect(files.get("deploy/railway/signals/sync-secrets.sh")).toContain("copy CONSOLE_SESSION_SECRET console production SESSION_SECRET\n");
    expect([...files.values()].join("\n")).not.toMatch(/keys[-_]axi/i);
  });

  test("a store read with keys-axi and one read from the environment do not share a project's scripts", async () => {
    const [found, ...more] = await problems(changed([["secrets", "stores", "production", "reader"], undefined]));
    expect(more).toEqual([]);
    expect(found).toBe('ERR_RAILWAY_SETTING: Railway project "signals": the same scripts read stores production and staging, and only one of them has "reader": "keys-axi": give both the same reader');
  });

  test("in the store Railway itself is, whose values nothing reads back, each is listed with the command that sets it", async () => {
    const files = await tree(changed([["secrets", "stores", "production"], SEALED]));
    expect(files.get("deploy/railway/unexpressed.md")).toContain("`SESSION_SECRET` (key `CONSOLE_SESSION_SECRET` in store production (railway-sealed-variables))");
    expect(files.get("deploy/railway/signals/sync-secrets.sh")).toContain("no key to copy in production");
    expect(files.get("deploy/railway/signals/provision.sh")).toContain("new_password signals-db production signals_yard ");
  });

  test("no value reaches any file: a variable the settings give is written, a key is only named", async () => {
    const ts = (await tree(SETTINGS)).get(RAILWAY_TS)!;
    expect(ts).toContain('LOG_LEVEL: "info"');
    expect(ts).toContain("SESSION_SECRET: preserve(),");
  });
});

describe("addresses", () => {
  test("the settings' own comes before the private one", async () => {
    const ts = (await tree(changed([["environments", "Production", "addresses", "switchyard::YardApi"], "https://yard.switchyard.example"]))).get(RAILWAY_TS)!;
    expect(ts).toContain('YARD_API_ADDRESS: "https://yard.switchyard.example"');
  });

  test("a provider with no port has no address here, so it is listed", async () => {
    const files = await tree(SETTINGS, YAML.replace("                    port: 8090\n", ""));
    expect(files.get(RAILWAY_TS)).toContain("YARD_API_ADDRESS: preserve()");
    expect(files.get("deploy/railway/unexpressed.md")).toContain("`YARD_API_ADDRESS` (the address of switchyard::YardApi)");
  });
});

describe("builds", () => {
  test("a Dockerfile outside its context is listed, and Railway builds from the root", async () => {
    const files = await tree(SETTINGS, YAML.replace("path: console/Dockerfile", "path: docker/console.Dockerfile"));
    expect(files.get(RAILWAY_TS)).not.toContain("rootDirectory");
    expect(files.get(RAILWAY_TS)).toContain('dockerfilePath: "docker/console.Dockerfile"');
    expect(files.get("deploy/railway/unexpressed.md")).toContain("builds in `console`, and its Dockerfile `docker/console.Dockerfile` is outside it");
  });
});

describe("builds and ports as written", () => {
  test("a Dockerfile path that starts with ./ is still inside its context", async () => {
    const files = await tree(SETTINGS, YAML.replace("path: console/Dockerfile", "path: ./console/Dockerfile"));
    expect(files.get(RAILWAY_TS)).toContain('rootDirectory: "/console"');
    expect(files.get(RAILWAY_TS)).toContain('dockerfilePath: "Dockerfile"');
  });

  test("the port of a second process, which no service runs, is not the service's", async () => {
    const yaml = YAML.replace("                    port: 8080\n", "").replace("command: node dist/worker.js\n", "command: node dist/worker.js\n                    port: 9100\n");
    const ts = (await tree(SETTINGS, yaml)).get(RAILWAY_TS)!;
    expect(ts).not.toContain("9100");
  });

  test("a login no service runs as is listed, where Railway is the store and so keeps its password nowhere", async () => {
    const files = await tree(changed([["secrets", "stores", "production"], SEALED]));
    expect(files.get("deploy/railway/unexpressed.md")).toContain("Login signals_reports of Signals.db: no service here runs as it, so its password is kept nowhere on Railway");
  });
});

describe("an app reads the same names on every platform", () => {
  const PLANNER = "corvid::wayfinder::Wayfinder.planner";

  test("names.json is byte-identical whichever platform the settings choose", async () => {
    const root = await quillhaven();
    const names = await Promise.all(["b", "c"].map(async (s) => deliveryNames(root, await setupSettings(s)).names));
    expect(new Set([deliveryNames(root).names, ...names]).size).toBe(1);
  });

  test("and Wayfinder's planner gets each of them on Compose, systemd and Railway", async () => {
    const root = await quillhaven();
    const contract = JSON.parse(deliveryNames(root).names) as { systems: { apps: { app: string; variables: { name: string }[] }[] }[] };
    const wanted = contract.systems.flatMap((s) => s.apps).find((a) => a.app === PLANNER)!.variables.map((v) => v.name).sort();
    expect(wanted).toContain("DB_HOST");

    const setupC = await setupSettings("c");
    const b = railwayTree(root, await setupSettings("b"), "ab".repeat(32)).find((f) => f.path === "deploy/railway/wayfinder-eu/.railway/railway.ts")!.content;
    const service = b.slice(b.indexOf('service("wayfinder-planner"'));
    const onRailway = [...service.slice(0, service.indexOf("}),")).matchAll(/^ {12}([A-Z_]+): /gm)].map((m) => m[1]!);
    expect(onRailway.filter((n) => !n.startsWith("RELEASE_")).sort()).toEqual(wanted);

    const compose = composeTree(root, setupC, "ab".repeat(32)).filter((f) => f.path.includes("/production/wayfinder/dc-rotterdam/")).map((f) => f.content).join("\n");
    const composeStaging = composeTree(root, setupC, "ab".repeat(32)).filter((f) => f.path.includes("/staging/wayfinder/lab-rotterdam/")).map((f) => f.content).join("\n");
    const data = structuredClone(setupC.data);
    for (const [name, target] of Object.entries(data.targets ?? {})) Object.assign(target, { host: `${name}.example`, scope: "system", installRoot: "/opt/apps" });
    data.platforms!["docker"]!["emitter"] = "systemd";
    data.environments!["Staging"]!.apps = {
      "corvid::wayfinder::Wayfinder.planner": { tag: "4.2.0" },
      "corvid::wayfinder::Wayfinder.nightlySolve": { tag: "4.2.0" },
    };
    const systemdFiles = systemdTree(root, { ...setupC, data }, "ab".repeat(32));
    const onHosts = systemdFiles
      .filter((f) => f.path.includes("/production/wayfinder/dc-rotterdam/planner/") || f.path.includes("/production/wayfinder/dc-rotterdam/units/"))
      .map((f) => f.content)
      .join("\n");
    const onHostsStaging = systemdFiles
      .filter((f) => f.path.includes("/staging/wayfinder/lab-rotterdam/planner/") || f.path.includes("/staging/wayfinder/lab-rotterdam/units/"))
      .map((f) => f.content)
      .join("\n");
    for (const name of wanted) {
      expect(compose).toMatch(new RegExp(`\\b${name}\\b`));
      expect(onHosts).toMatch(new RegExp(`\\b${name}\\b`));
    }
    // Wayfinder's Routing settings group reaches Railway, Compose and systemd with per-environment values.
    expect(wanted).toEqual(expect.arrayContaining(["ROUTING_MAPS_API_KEY", "ROUTING_MAX_STOPS", "ROUTING_TENANT_ID"]));
    expect(b).toContain('ROUTING_TENANT_ID: "quillhaven-prod"');
    expect(b).toContain('ROUTING_MAX_STOPS: "500"');
    expect(b).toContain("ROUTING_MAPS_API_KEY: preserve()");
    // Giving Staging an image tag on Railway delivers Staging's settings values there too.
    const setupBWithStagingTag = await setupSettings("b");
    const bData = structuredClone(setupBWithStagingTag.data);
    bData.environments!["Staging"]!.apps = {
      "corvid::wayfinder::Wayfinder.planner": { tag: "4.2.0" },
      "corvid::wayfinder::Wayfinder.nightlySolve": { tag: "4.2.0" },
    };
    const bStaging = railwayTree(root, { ...setupBWithStagingTag, data: bData }, "ab".repeat(32))
      .find((f) => f.path === "deploy/railway/wayfinder-eu/.railway/railway.ts")!.content;
    expect(bStaging).toContain('ROUTING_TENANT_ID: "quillhaven-staging"');
    expect(bStaging).toContain('ROUTING_MAX_STOPS: "200"');
    expect(compose).toContain('ROUTING_TENANT_ID: "quillhaven-prod"');
    expect(compose).toContain('ROUTING_MAX_STOPS: "500"');
    expect(composeStaging).toContain('ROUTING_TENANT_ID: "quillhaven-staging"');
    expect(composeStaging).toContain('ROUTING_MAX_STOPS: "200"');
    expect(onHosts).toContain("ROUTING_TENANT_ID=quillhaven-prod");
    expect(onHosts).toContain("ROUTING_MAX_STOPS=500");
    expect(onHostsStaging).toContain("ROUTING_TENANT_ID=quillhaven-staging");
    expect(onHostsStaging).toContain("ROUTING_MAX_STOPS=200");
  });
});

describe("app @settings and @phase: build on Railway", () => {
  test("a @phase: build setting on a pre-built image is noted in unexpressed.md", async () => {
    const { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders } = await import("@metaobjectsdev/metadata");
    const { configProvider } = await import("@metaobjectsdev/pack-config");
    const { provider: deliveryProvider } = await import("@metaobjectsdev/pack-delivery");
    const { provider: railwayProvider } = await import("../src/index.js");

    const yaml = `
metadata:
  package: acme
  children:
    - organization.company: { name: Acme }
    - location.jurisdiction: { name: US, countries: [US], children: [ { location.region: { name: East } } ] }
    - environment.stage: { name: Production, owner: Acme, purpose: production }
    - object.settings:
        name: AppCfg
        children:
          - field.string: { name: tenantId, required: true }
          - field.string: { name: commitSha, phase: build, default: dev }
    - system.software:
        name: Shop
        owner: Acme
        children:
          - app.service:
              name: api
              settings: [AppCfg]
              children:
                - build.image: { name: b, repository: registry.example/shop/api }
    - deployment.system: { name: shop-prod, system: Shop, environment: Production, locations: [US.East] }
`;
    const registry = composeRegistry([...coreProviders, configProvider, deliveryProvider, railwayProvider]);
    const res = await new MetaDataLoader({ registry, strict: true }).load([new InMemoryStringSource(yaml, { id: "meta.yaml", format: "yaml" })]);
    expect(res.errors).toEqual([]);
    const settings = await settingsFrom(
      JSON.stringify({
        platforms: { railway: { emitter: "railway-ts" } },
        targets: { prod: { platform: "railway", project: "shop", country: "US" } },
        placement: [{ location: "US.East", target: "prod" }],
        secrets: { stores: { rw: { product: "railway-sealed-variables" } }, generated: { railway: "rw" }, adopted: "rw" },
        environments: {
          Production: {
            apps: { "acme::Shop.api": { tag: "1.0.0" } },
            settings: { "acme::AppCfg.tenantId": "prod-1" },
          },
        },
      }),
    );
    const files = new Map(railwayTree(res.root, settings, "ab".repeat(32)).map((f) => [f.path, f.content] as const));
    expect(files.get("deploy/railway/shop/.railway/railway.ts")).toContain('APP_CFG_TENANT_ID: "prod-1"');
    expect(files.get("deploy/railway/unexpressed.md")).toContain("`APP_CFG_COMMIT_SHA` (@phase: build): it runs a pre-built image");
  });
});

describe("existing resources, physical names, backups and settingsKeys", () => {
  test("provision: existing omits the database from railway.ts and provision.sh, and still wires its variables and physical name", async () => {
    const files = await tree(
      changed([
        ["environments", "Production", "resources"],
        { "switchyard::Signals.db": { provision: "existing", name: "signals_prod_existing" } },
      ]),
    );
    const ts = files.get(RAILWAY_TS)!;
    const prodBranch = ts.slice(ts.indexOf('ctx.environment === "production"'), ts.indexOf('ctx.environment === "staging"'));
    const stgBranch = ts.slice(ts.indexOf('ctx.environment === "staging"'));
    expect(prodBranch).not.toContain('postgres("signals-db"');
    expect(prodBranch).toContain('DB_NAME: "signals_prod_existing"');
    expect(prodBranch).toContain("DB_HOST: preserve()");
    expect(prodBranch).toContain("DB_PORT: preserve()");
    expect(stgBranch).toContain('postgres("signals-db"');
    expect(files.get("deploy/railway/unexpressed.md")).toContain('resource.rdb Signals.db is marked provision: "existing"');

    // Marked existing across all environments: no provision.sh at all.
    const allExisting = await tree(changed([["resources"], { "switchyard::Signals.db": { provision: "existing" } }]));
    expect(allExisting.has("deploy/railway/signals/provision.sh")).toBe(false);
    expect(allExisting.get(RAILWAY_TS)).not.toContain('postgres("signals-db"');
  });

  test("a custom physical name on a created database updates provision/<db>.sql and DB_NAME", async () => {
    const files = await tree(
      changed([
        ["environments", "Production", "resources"],
        { "switchyard::Signals.db": { name: "signals_custom_db" } },
      ]),
    );
    expect(files.get(RAILWAY_TS)).toContain('DB_NAME: "signals_custom_db"');
    expect(files.has("deploy/railway/signals/provision/signals_custom_db.sql")).toBe(true);
    expect(files.get("deploy/railway/signals/provision/signals_custom_db.sql")).toContain("CREATE DATABASE signals_custom_db");
  });

  test("backupSchedule and backupDays are noted in unexpressed.md", async () => {
    const files = await tree(
      changed([
        ["resources"],
        { "switchyard::Signals.db": { backupSchedule: "0 3 * * *", backupDays: 14 } },
      ]),
    );
    const notes = files.get("deploy/railway/unexpressed.md")!;
    expect(notes).toContain("`backupDays` 14");
    expect(notes).toContain('`backupSchedule` "0 3 * * *"');
  });

  test("railwayFiles declares its settingsKeys", () => {
    const keys = railwayFiles().settingsKeys;
    expect(keys?.emitter).toBe("railway-ts");
    expect(keys?.target).toContain("project");
    expect(keys?.app).toContain("githubRepo");
    expect(keys?.resource).toContain("provision");
    expect(keys?.resource).toContain("name");
  });

  test("@healthCommand and job triggers are listed in unexpressed.md", async () => {
    const { switchyard, YAML: switchyardYaml, settingsFrom } = await import("./switchyard.js");
    const editedYaml = switchyardYaml.replace(
      "                - runtime.process:\n                    name: run\n",
      "                - runtime.process:\n                    name: run\n                    healthCommand:\n                      - worker\n                      - --check\n",
    ).replace(
      "          - app.job:\n              name: tidy\n",
      "          - resource.queue:\n              name: inbox\n          - app.job:\n              name: tidy\n              onMessages:\n                - inbox\n",
    );
    expect(editedYaml).not.toBe(switchyardYaml);
    const { railwayTree } = await import("../src/index.js");
    const files = railwayTree(await switchyard(editedYaml), await settingsFrom(), "0".repeat(64));
    const notes = files.find((f) => f.path === "deploy/railway/unexpressed.md")!.content;
    expect(notes).toContain("@healthCommand");
    expect(notes).toContain("worker --check");
    expect(notes).toContain("@onMessages");
    expect(notes).toContain("inbox");
  });

  test("an app holding a token for another system's database creates no Railway database for that system and only gets adopted variables", async () => {
    const withToken = YAML
      .replace(
        "    - system.software:\n        name: Times\n        owner: Timetable\n        children:\n",
        `    - system.software:\n        name: Times\n        owner: Timetable\n        children:\n          - resource.rdb:\n              name: archive\n          - role.token:\n              name: signalsReader\n              heldBy: Signals\n              children:\n                - grant.rdb:\n                    resource: archive\n                    access: read\n`,
      )
      .replace(
        "          - role.service:\n              name: console\n",
        "          - role.service:\n              name: console\n              holds:\n                - Times.signalsReader\n",
      );
    expect(withToken).not.toBe(YAML);
    expect(withToken).toContain("Times.signalsReader");
    const files = railwayTree(await switchyard(withToken), await settingsFrom(), "0".repeat(64));
    const railwayTs = files.find((f) => f.path.endsWith("/railway.ts"))!.content;
    // No Railway database or provisioning SQL is created for Times.archive.
    expect(files.some((f) => f.path.includes("times_archive"))).toBe(false);
    expect(railwayTs).not.toContain("times-archive");
    // The holding app still receives the adopted variables for Times.archive.
    expect(railwayTs).toContain("TIMES_ARCHIVE_NAME");
    expect(railwayTs).toContain("times_archive");
    expect(railwayTs).toContain("TIMES_ARCHIVE_PASSWORD");
  });

  test("a job that is the only user of its queue through a role group (@memberOf) gets its variables and product check on Railway", async () => {
    const { ERR_PRODUCT_UNSET, settingsFindings } = await import("@metaobjectsdev/pack-delivery");
    const grouped = YAML.replace(
      "          - app.job:\n              name: tidy\n              runsAs: yard\n",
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
    );
    expect(grouped).not.toBe(YAML);
    const root = await switchyard(grouped);

    const noQueueProduct = await settingsFrom(changed([["resourceDefaults", "railway", "queue"], undefined]));
    expect(settingsFindings(root, noQueueProduct).some((f) => f.code === ERR_PRODUCT_UNSET && f.message.includes("switchyard::Signals.inbox"))).toBe(true);

    const withQueueProduct = await settingsFrom();
    expect(settingsFindings(root, withQueueProduct).some((f) => f.code === ERR_PRODUCT_UNSET && f.message.includes("switchyard::Signals.inbox"))).toBe(false);
    const files = railwayTree(root, withQueueProduct, "0".repeat(64));
    const railwayTs = files.find((f) => f.path.endsWith("/railway.ts"))!.content;
    expect(railwayTs).toContain("INBOX_NAME");
    expect(railwayTs).toContain("signals-inbox");
    expect(railwayTs).toContain("INBOX_USERNAME");
    expect(railwayTs).toContain("signals_tidy");
    expect(railwayTs).toContain("INBOX_PASSWORD");
  });
});

describe("volumes", () => {
  const GRANT = "                - grant.volume:\n                    resource: receipts\n                    access: readWrite\n";
  const GATE = "tollbridge::Tolls.gate";
  const RECEIPTS = "tollbridge::Tolls.receipts";
  const KIOSK_GRANT = '                    keyPrefix: "kiosk:"\n                    access: read\n';

  async function tolls(yaml: string, ...changes: readonly Change[]): Promise<{ ts: string; notes: string }> {
    const files = new Map(railwayTree(await tollbridge(yaml), await settingsFrom(change(tollbridgeSettings(), changes)), "ab".repeat(32)).map((f) => [f.path, f.content]));
    return { ts: files.get("deploy/railway/tolls/.railway/railway.ts")!, notes: files.get("deploy/railway/unexpressed.md")! };
  }
  async function refused(yaml: string, ...changes: readonly Change[]): Promise<string[]> {
    try {
      await tolls(yaml, ...changes);
    } catch (e) {
      if (e instanceof RailwayError) return e.problems.map((p) => `${p.code}: ${p.message}`);
      throw e;
    }
    return [];
  }
  function edit(from: string, to: string): string {
    expect(TOLLBRIDGE_YAML.split(from)).toHaveLength(2);
    return TOLLBRIDGE_YAML.replace(from, to);
  }
  const shared = edit(KIOSK_GRANT, KIOSK_GRANT + GRANT);

  test("two apps on one volume are refused, with the ways out", async () => {
    const found = await refused(shared);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("ERR_RAILWAY_VOLUME: resource.volume Tolls.receipts in Production is used by app.service Tolls.gate and app.service Tolls.kiosk: Railway mounts a volume on one service.");
    expect(found[0]).toContain("resource.objectStore");
  });

  test("and so they are when the volume exists already", async () => {
    expect((await refused(shared, [["resources"], { [RECEIPTS]: { provision: "existing" } }])).join("\n")).toContain("ERR_RAILWAY_VOLUME");
  });

  test("two volumes on one app are refused", async () => {
    const yaml = edit(GRANT, GRANT + GRANT.replace("receipts", "photos")).replace("              name: receipts\n", "              name: receipts\n          - resource.volume:\n              name: photos\n");
    expect(await refused(yaml)).toEqual([expect.stringContaining("ERR_RAILWAY_VOLUME: app.service Tolls.gate in Production uses resource.volume Tolls.photos and resource.volume Tolls.receipts: a Railway service has one volume.")]);
  });

  test("several copies of an app with a volume are refused; one is not", async () => {
    const replicas = ["environments", "Production", "apps", GATE, "replicas"];
    expect(await refused(TOLLBRIDGE_YAML, [replicas, 2])).toEqual([expect.stringContaining(`ERR_RAILWAY_VOLUME: app.service Tolls.gate in Production uses resource.volume Tolls.receipts, and environments.Production.apps.${GATE}.replicas is 2`)]);
    expect(await refused(TOLLBRIDGE_YAML, [replicas, 1])).toEqual([]);
  });

  test("the settings give the volume's name, size and path", async () => {
    const { ts } = await tolls(TOLLBRIDGE_YAML, [["resources"], { [RECEIPTS]: { name: "old-disk", sizeMB: 2048, mountPath: "/var/receipts" } }]);
    expect(ts).toContain('"old-disk": volume("old-disk", { region: "europe-west4-drams3a", sizeMB: 2048 }),');
    expect(ts).toContain('"/var/receipts": volumes["old-disk"],');
    expect(ts).toContain('RECEIPTS_PATH: "/var/receipts",');
  });

  test.each([
    ["sizeMB", 0, "sizeMB is 0: give a whole number of megabytes, 1 or more"],
    ["product", "nfs", 'product is "nfs": this pack makes resource.volume Tolls.receipts a volume of Railway\'s own'],
  ] as const)("a volume's %s it cannot use is refused", async (key, value, message) => {
    expect(await refused(TOLLBRIDGE_YAML, [["resources"], { [RECEIPTS]: { [key]: value } }])).toEqual([expect.stringContaining(`ERR_RAILWAY_SETTING: resources.${RECEIPTS}.${message}`)]);
  });

  test("two volumes of one Railway name are refused", async () => {
    const yaml = shared.replace("              name: receipts\n", "              name: receipts\n          - resource.volume:\n              name: photos\n");
    const at = yaml.lastIndexOf("resource: receipts");
    const two = yaml.slice(0, at) + "resource: photos" + yaml.slice(at + "resource: receipts".length);
    expect((await tolls(two)).ts).toContain('"tolls-photos": volume(');
    expect(await refused(two, [["resources"], { [RECEIPTS]: { name: "tolls-photos" } }])).toEqual([expect.stringContaining('ERR_RAILWAY_NAME_CLASH: resource.volume tollbridge::Tolls.receipts and resource.volume tollbridge::Tolls.photos would both be volume "tolls-photos"')]);
  });

  test("an existing volume is not declared or mounted, and its app still gets the path", async () => {
    const { ts, notes } = await tolls(TOLLBRIDGE_YAML, [["resources"], { [RECEIPTS]: { provision: "existing", mountPath: "/data" } }]);
    expect(ts).not.toContain("volume(");
    expect(ts).not.toContain("volumeMounts");
    expect(ts).toContain('RECEIPTS_PATH: "/data",');
    expect(notes).toContain("Attach it to app.service Tolls.gate's service by hand at `/data`");
  });

  test("a volume no app uses is not declared, and the file reads as it did", async () => {
    const { ts, notes } = await tolls(edit(GRANT, ""));
    expect(ts).not.toContain("olume");
    expect(ts).not.toContain("RECEIPTS_PATH");
    expect(notes).toContain("resource.volume Tolls.receipts is not declared: no app here runs as a role with a grant.volume on it");
  });

  test("read access is not enforced, and is listed", async () => {
    const { notes } = await tolls(edit(GRANT, GRANT.replace("readWrite", "read")));
    expect(notes).toContain("resource.volume Tolls.receipts is granted to app.service Tolls.gate with access read, and nothing enforces it");
    expect((await tolls(TOLLBRIDGE_YAML)).notes).not.toContain("with access read");
  });

  test.each([
    [{ backupSchedule: "0 3 * * *" }, "Turn on Daily, which Railway runs at a time of its own and keeps for 6 days"],
    [{ backupSchedule: "0 3 * * sun", backupDays: 30 }, "Turn on Weekly, which Railway runs at a time of its own and keeps for 27 days"],
    [{ backupSchedule: "0 3 1 * *" }, "Turn on Monthly, which Railway runs at a time of its own and keeps for 89 days"],
    [{ backupSchedule: "0 */6 * * *" }, "Turn on the nearest of Railway's own"],
    [{ backupDays: 7 }, "Turn on the nearest of Railway's own"],
    [{ backupDays: 0 }, "has its backups off"],
  ])("backups %j are a step by hand, never a line the SDK drops", async (values, step) => {
    const { ts, notes } = await tolls(TOLLBRIDGE_YAML, [["resources"], { [RECEIPTS]: values }]);
    expect(notes).toContain(step);
    expect(ts).not.toContain("backupSchedules");
  });

  test("an app that is not declared yet keeps its volume in the file", async () => {
    const yaml = edit("                - build.dockerfile:\n                    path: gate/Dockerfile\n                    context: gate\n", "                - build.image:\n                    repository: registry.tollbridge.example/gate\n");
    const { ts } = await tolls(yaml, [["environments", "Production", "apps", GATE], {}]);
    expect(ts).not.toContain('service("tolls-gate"');
    expect(ts).toContain('volume("tolls-receipts"');
    expect(ts).toContain("...Object.values(volumes),");
  });
});

test("a resource.rdb with product sqlite drops host, port, username and password on Railway and keeps only the database name", async () => {
  const files = await tree(changed([["resourceDefaults", "railway", "rdb"], { product: "sqlite" }]));
  const ts = files.get(RAILWAY_TS)!;
  const notes = files.get("deploy/railway/unexpressed.md")!;
  expect(ts).toContain('DB_NAME: "signals_db"');
  expect(ts).not.toContain("DB_HOST");
  expect(ts).not.toContain("DB_PORT");
  expect(ts).not.toContain("DB_USERNAME");
  expect(ts).not.toContain("DB_PASSWORD");
  expect(notes).not.toContain("DB_PASSWORD");
  expect(notes).not.toContain("SIGNALS_YARD_DB_PASSWORD");
});
