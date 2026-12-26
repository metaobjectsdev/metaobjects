// What the planner refuses, and what it lists instead of dropping.
import { describe, expect, test } from "bun:test";
import { deliveryNames } from "@metaobjectsdev/pack-delivery";
import { composeTree } from "../../../compose/typescript/src/index.js";
import { quillhaven, setupSettings } from "../../../compose/typescript/test/quillhaven.js";
import { systemdTree } from "../../../systemd/typescript/src/index.js";
import { RailwayError, railwayFiles, railwayTree } from "../src/index.js";
import { SETTINGS, YAML, settingsFrom, switchyard } from "./switchyard.js";

type Json = string | number | boolean | { [key: string]: Json };
/** A key path in the settings, and its new value; undefined removes it. */
type Change = readonly [path: readonly string[], value: Json | undefined];

function changed(...changes: readonly Change[]): string {
  const settings = JSON.parse(SETTINGS) as { [key: string]: Json };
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
    ["an Infisical store with no project", [["secrets", "stores", "production", "project"], undefined], "secrets.stores.production.project is not set"],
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

  test("and every problem is reported at once", async () => {
    const found = await problems(
      changed([["environments", "Production", "apps", CONSOLE, "replicas"], "two"], [["environments", "Staging", "apps", CONSOLE, "githubRepo"], "signals"]),
    );
    expect(found).toHaveLength(2);
  });
});

describe("secrets", () => {
  test("in a store no script reads, each is listed with the command that sets it", async () => {
    const files = await tree(changed([["secrets", "stores", "production"], { product: "openbao", address: "https://bao.switchyard.example" }]));
    expect(files.get("deploy/railway/unexpressed.md")).toContain("`SESSION_SECRET` (key `CONSOLE_SESSION_SECRET` in store production (openbao, address https://bao.switchyard.example))");
    expect(files.get("deploy/railway/signals/sync-secrets.sh")).toContain("no key to copy in production");
    expect(files.get("deploy/railway/unexpressed.md")).toContain("Login signals_yard of Signals.db: its password is key `SIGNALS_YARD_DB_PASSWORD` in store production");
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

  test("a login no service runs as still names the store that keeps its password", async () => {
    const files = await tree(changed([["secrets", "stores", "production"], { product: "openbao", address: "https://bao.switchyard.example" }]));
    expect(files.get("deploy/railway/unexpressed.md")).toContain("Login signals_reports of Signals.db: its password is key `SIGNALS_REPORTS_DB_PASSWORD` in store production");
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
    const data = structuredClone(setupC.data);
    for (const [name, target] of Object.entries(data.targets ?? {})) Object.assign(target, { host: `${name}.example`, scope: "system", installRoot: "/opt/apps" });
    data.platforms!["docker"]!["emitter"] = "systemd";
    const onHosts = systemdTree(root, { ...setupC, data }, "ab".repeat(32))
      .filter((f) => f.path.includes("/production/wayfinder/dc-rotterdam/planner/") || f.path.includes("/production/wayfinder/dc-rotterdam/units/"))
      .map((f) => f.content)
      .join("\n");
    for (const name of wanted) {
      expect(compose).toMatch(new RegExp(`\\b${name}\\b`));
      expect(onHosts).toMatch(new RegExp(`\\b${name}\\b`));
    }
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
});
