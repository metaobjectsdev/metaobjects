// The settings an environment gives one app, as every platform pack reads them: its own
// variables beside the names contract's, and its public host names.
import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MetaRoot } from "@metaobjectsdev/metadata";
import { loadSettingsFile, resolveAdoptedStore, type Settings } from "@metaobjectsdev/sdk";
import {
  AppSettingsError,
  ERR_SECRET_VALUE_IN_SETTINGS,
  ERR_SETTING_REQUIRED,
  NamesError,
  appVariables,
  estateTargets,
  namesContract,
  namesFindings,
  nodeAddress,
  publicHosts,
  publicPaths,
  resourcePhysicalName,
} from "../src/index.js";
import { ESTATE_CORPUS, estateFiles, loadEstate } from "./estate.js";

const PLANNER = "corvid::wayfinder::Wayfinder.planner";
const scratch = await mkdtemp(join(process.env.DEV_SCRATCH ?? tmpdir(), "mo-delivery-app-settings-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));

type Doc = { environments: Record<string, Record<string, Record<string, unknown>>> };
let n = 0;
async function settings(edit: (doc: Doc) => void = () => {}): Promise<Settings> {
  const doc = JSON.parse(readFileSync(join(ESTATE_CORPUS, "setups/b/settings.json"), "utf8")) as Doc;
  edit(doc);
  const file = join(scratch, `settings-${n++}.json`);
  await writeFile(file, JSON.stringify(doc));
  return loadSettingsFile(file);
}
const withVariables = (variables: Record<string, unknown>): Promise<Settings> =>
  settings((d) => (d.environments["Production"]!["variables"] = { [PLANNER]: variables }));

async function estate(): Promise<MetaRoot> {
  return (await loadEstate(estateFiles())).root!;
}
const contractOf = (root: MetaRoot) => namesContract(root).systems.flatMap((s) => s.apps).find((a) => a.app === PLANNER)!.variables;
const planner = (root: MetaRoot, s: Settings) =>
  estateTargets(root, s).apps.filter((a) => nodeAddress(a.app) === PLANNER && a.environment.name === "Production");

test("an app's own variables join the names contract's, in order of name", async () => {
  const root = await estate();
  const s = await withVariables({ LOG_LEVEL: "info", WORKERS: 4, TRACING: false, MAPS_KEY: { key: "WAYFINDER_MAPS_KEY" } });
  const at = planner(root, s)[0]!;
  const got = appVariables(s, at.environment, at.app, contractOf(root));
  expect(got.map((v) => v.name)).toEqual([...contractOf(root).map((v) => v.name), "LOG_LEVEL", "WORKERS", "TRACING", "MAPS_KEY"].sort());
  const own = (name: string) => got.find((v) => v.name === name);
  expect(own("WORKERS")).toEqual({ name: "WORKERS", of: PLANNER, output: "variable", value: "4" });
  expect(own("TRACING")?.value).toBe("false");
  expect(own("MAPS_KEY")).toEqual({ name: "MAPS_KEY", of: PLANNER, output: "variable", secret: true, key: "WAYFINDER_MAPS_KEY", keySource: "adopted" });
});

test("a variable that already has a meaning is refused, naming both", async () => {
  const root = await estate();
  const s = await withVariables({ DB_HOST: "db.example", RELEASE_COMMIT: "abc" });
  const at = planner(root, s)[0]!;
  let err: unknown;
  try {
    appVariables(s, at.environment, at.app, contractOf(root));
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(NamesError);
  expect((err as Error).message).toContain('variable "DB_HOST"');
  expect((err as Error).message).toContain('variable "RELEASE_COMMIT"');
});

test("the settings refuse a name no environment variable can have, and a key with anything beside it", async () => {
  await expect(withVariables({ "LOG-LEVEL": "info" })).rejects.toThrow("environment variable's name");
  await expect(withVariables({ MAPS_KEY: { key: "K", store: "vault" } })).rejects.toThrow();
});

test("an app's public host is the one of the jurisdiction it runs in, or its one name everywhere", async () => {
  const root = await estate();
  const s = await settings();
  const hosts = Object.fromEntries(planner(root, s).map((a) => [a.target, publicHosts(s, a.environment, a.app, a.locations)]));
  expect(hosts).toEqual({ "railway-eu": ["routes-eu.quillhaven.example"], "railway-us": ["routes-us.quillhaven.example"] });
  const one = await settings((d) => (d.environments["Production"]!["hosts"]![PLANNER] = "routes.quillhaven.example"));
  for (const a of planner(root, one)) expect(publicHosts(one, a.environment, a.app, a.locations)).toEqual(["routes.quillhaven.example"]);
  const none = await settings((d) => delete d.environments["Production"]!["hosts"]![PLANNER]);
  for (const a of planner(root, none)) expect(publicHosts(none, a.environment, a.app, a.locations)).toEqual([]);
});

test("an environment's adopted keys are in its own store when it names one", async () => {
  const named = await settings((d) => ((d.environments["Staging"] as Record<string, unknown>)["secrets"] = { adopted: "datacentre" }));
  expect(resolveAdoptedStore(named, "Staging")).toMatchObject({ name: "datacentre", chosenBy: ["environments", "Staging", "secrets", "adopted"] });
  expect(resolveAdoptedStore(named, "Production")?.name).toBe("partners");
  expect(resolveAdoptedStore(named)?.name).toBe("partners");
  await expect(settings((d) => ((d.environments["Staging"] as Record<string, unknown>)["secrets"] = { adopted: "nowhere" }))).rejects.toThrow(
    'environments.Staging.secrets.adopted names store "nowhere"',
  );
});

test("two environments get two bucket names and a declared consumerGroup wins, while names.json stays unchanged", async () => {
  const root = await estate();
  const s = await loadSettingsFile(join(ESTATE_CORPUS, "setups", "overrides", "settings.json"));
  const contract = namesContract(root);
  const parcels = contract.systems.find((x) => x.system === "quillhaven::parcels::Parcels")!;
  const apiContract = parcels.apps.find((a) => a.app === "quillhaven::parcels::Parcels.api")!.variables;
  const idxContract = parcels.apps.find((a) => a.app === "quillhaven::parcels::Parcels.indexer")!.variables;
  expect(apiContract.find((v) => v.name === "DOCUMENTS_BUCKET")?.value).toBe("parcels-documents");
  expect(idxContract.find((v) => v.name === "EVENTS_GROUP")?.value).toBe("parcels.indexer");

  const targets = estateTargets(root, s);
  const apiProd = targets.apps.find((a) => nodeAddress(a.app) === "quillhaven::parcels::Parcels.api" && a.environment.name === "Production")!;
  const apiStg = targets.apps.find((a) => nodeAddress(a.app) === "quillhaven::parcels::Parcels.api" && a.environment.name === "Staging")!;
  const idxProd = targets.apps.find((a) => nodeAddress(a.app) === "quillhaven::parcels::Parcels.indexer" && a.environment.name === "Production")!;

  expect(appVariables(s, apiProd.environment, apiProd.app, apiContract).find((v) => v.name === "DOCUMENTS_BUCKET")?.value).toBe("quillhaven-prod-documents");
  expect(appVariables(s, apiStg.environment, apiStg.app, apiContract).find((v) => v.name === "DOCUMENTS_BUCKET")?.value).toBe("quillhaven-staging-documents");
  expect(appVariables(s, idxProd.environment, idxProd.app, idxContract).find((v) => v.name === "EVENTS_GROUP")?.value).toBe("parcels.custom-indexer");
  expect(publicPaths(s, apiProd.environment, apiProd.app)).toEqual(["/api/*", "/health"]);
  expect(publicPaths(s, apiStg.environment, apiStg.app)).toEqual([]);
  expect(resourcePhysicalName(s, apiProd.environment, "quillhaven::parcels::Parcels.documents", "parcels-documents")).toBe("quillhaven-prod-documents");
});

test("settings-group precedence: @default < environments.<Env>.settings < environments.<Env>.variables.<app>", async () => {
  const root = await estate();
  const base = await settings();
  const prodPlanner = planner(root, base)[0]!;
  const stgPlanner = estateTargets(root, base).apps.find((a) => nodeAddress(a.app) === PLANNER && a.environment.name === "Staging")!;
  const contract = contractOf(root);

  // Production: settings.json overrides both tenantId and maxStops; mapsApiKey is adopted secret.
  const prodVars = appVariables(base, prodPlanner.environment, prodPlanner.app, contract);
  expect(prodVars.find((v) => v.name === "ROUTING_TENANT_ID")?.value).toBe("quillhaven-prod");
  expect(prodVars.find((v) => v.name === "ROUTING_MAX_STOPS")?.value).toBe("500");
  expect(prodVars.find((v) => v.name === "ROUTING_MAPS_API_KEY")).toMatchObject({ secret: true, key: "ROUTING_MAPS_API_KEY", keySource: "adopted" });

  // Staging: tenantId comes from Staging settings; maxStops falls back to model @default (200).
  const stgVars = appVariables(base, stgPlanner.environment, stgPlanner.app, contract);
  expect(stgVars.find((v) => v.name === "ROUTING_TENANT_ID")?.value).toBe("quillhaven-staging");
  expect(stgVars.find((v) => v.name === "ROUTING_MAX_STOPS")?.value).toBe("200");

  // Per-app environments.<Env>.variables.<app> wins over environments.<Env>.settings and @default, and can override secret key name.
  const overridden = await withVariables({
    ROUTING_MAX_STOPS: 999,
    ROUTING_MAPS_API_KEY: { key: "CUSTOM_MAPS_KEY" },
  });
  const overVars = appVariables(overridden, prodPlanner.environment, prodPlanner.app, contract);
  expect(overVars.find((v) => v.name === "ROUTING_MAX_STOPS")?.value).toBe("999");
  expect(overVars.find((v) => v.name === "ROUTING_MAPS_API_KEY")).toMatchObject({ secret: true, key: "CUSTOM_MAPS_KEY", keySource: "adopted" });
  expect(overVars.filter((v) => v.name === "ROUTING_MAX_STOPS")).toHaveLength(1);
});

test("appVariables refuses a missing @required setting naming the exact key to add, and refuses a plain value for a @secret setting", async () => {
  const root = await estate();
  const missing = await settings((d) => {
    delete (d.environments["Staging"]!["settings"] as Record<string, unknown>)["corvid::wayfinder::Routing.tenantId"];
  });
  const stgPlanner = estateTargets(root, missing).apps.find((a) => nodeAddress(a.app) === PLANNER && a.environment.name === "Staging")!;
  let err: unknown;
  try {
    appVariables(missing, stgPlanner.environment, stgPlanner.app, contractOf(root));
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(AppSettingsError);
  expect((err as AppSettingsError).code).toBe(ERR_SETTING_REQUIRED);
  expect((err as Error).message).toContain('environments.Staging.settings["corvid::wayfinder::Routing.tenantId"]');

  const plainSecret = await settings((d) => {
    (d.environments["Production"]!["settings"] as Record<string, unknown>)["corvid::wayfinder::Routing.mapsApiKey"] = "plaintext";
  });
  const prodPlanner = planner(root, plainSecret)[0]!;
  let secretErr: unknown;
  try {
    appVariables(plainSecret, prodPlanner.environment, prodPlanner.app, contractOf(root));
  } catch (e) {
    secretErr = e;
  }
  expect(secretErr).toBeInstanceOf(AppSettingsError);
  expect((secretErr as AppSettingsError).code).toBe(ERR_SECRET_VALUE_IN_SETTINGS);
});

test("two sources giving one variable name on an app (grant + settings group) are refused by namesContract, naming both", async () => {
  const clashFiles = estateFiles().map((f) => {
    if (!f.id.endsWith("meta.settings.yaml")) return f;
    return {
      ...f,
      yaml: f.yaml.replace(
        "              required: true\n              secret: true\n",
        "              required: true\n              secret: true\n          - field.string:\n              name: host\n              envName: DB_HOST\n",
      ),
    };
  });
  const { root, errors } = await loadEstate(clashFiles);
  expect(errors).toEqual([]);
  let err: unknown;
  try {
    namesContract(root!);
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(NamesError);
  expect((err as NamesError).clashes.join("\n")).toContain('variable "DB_HOST" of corvid::wayfinder::Wayfinder.planner');
  expect((err as NamesError).clashes.join("\n")).toContain("corvid::wayfinder::Wayfinder.db");
  expect((err as NamesError).clashes.join("\n")).toContain("corvid::wayfinder::Routing.host");
});

test("a setting that takes a release variable's name is refused before generation", async () => {
  const files = estateFiles().map((f) =>
    f.id.endsWith("meta.settings.yaml")
      ? {
          ...f,
          yaml: f.yaml.replace(
            "              required: true\n              secret: true\n",
            "              required: true\n              secret: true\n          - field.string:\n              name: commit\n              envName: RELEASE_COMMIT\n",
          ),
        }
      : f,
  );
  const { root, errors } = await loadEstate(files);
  expect(errors).toEqual([]);
  const messages = namesFindings(root!).map((f) => f.message).join("\n");
  expect(messages).toContain('variable "RELEASE_COMMIT"');
  expect(() => namesContract(root!)).toThrow(NamesError);
});

test("a resource.rdb with product sqlite drops host, port, username and password and keeps only the database name", async () => {
  const { heldKeys, loadPlan } = await import("../src/index.js");
  const { resolveApp } = await import("@metaobjectsdev/sdk");
  const { envRef } = await import("../src/index.js");
  const root = await estate();
  const baseContract = contractOf(root);

  // Baseline postgres setup keeps all five DB_* outputs.
  const pgSettings = await settings();
  const pgAt = planner(root, pgSettings)[0]!;
  const pgVars = appVariables(pgSettings, pgAt.environment, pgAt.app, baseContract, { target: pgAt.target });
  expect(pgVars.filter((v) => v.of === "corvid::wayfinder::Wayfinder.db").map((v) => v.name)).toEqual([
    "DB_HOST",
    "DB_NAME",
    "DB_PASSWORD",
    "DB_PORT",
    "DB_USERNAME",
  ]);

  // Setting product: "sqlite" on the resource drops HOST, PORT, USERNAME, PASSWORD and keeps NAME.
  const sqliteByResource = await settings((d) => {
    const doc = d as unknown as { resources?: Record<string, Record<string, unknown>> };
    doc.resources = { ...(doc.resources ?? {}), "corvid::wayfinder::Wayfinder.db": { product: "sqlite", name: "wayfinder_local" } };
  });
  const at = planner(root, sqliteByResource)[0]!;
  const vars = appVariables(sqliteByResource, at.environment, at.app, baseContract, { target: at.target });
  expect(vars.filter((v) => v.of === "corvid::wayfinder::Wayfinder.db")).toEqual([
    { name: "DB_NAME", of: "corvid::wayfinder::Wayfinder.db", output: "name", value: "wayfinder_local" },
  ]);
  expect(heldKeys(vars).some((k) => k.name === "DB_PASSWORD")).toBe(false);

  // With loadKeys: true, loadPlan asks only for the app's other secrets, never for DB_PASSWORD.
  const withLoadKeys = await settings((d) => {
    const doc = d as unknown as {
      resources?: Record<string, Record<string, unknown>>;
      secrets: { stores: Record<string, Record<string, string>>; adopted?: string };
      environments: Record<string, { apps: Record<string, Record<string, unknown>> }>;
    };
    doc.resources = { ...(doc.resources ?? {}), "corvid::wayfinder::Wayfinder.db": { product: "sqlite" } };
    doc.secrets.stores["vault"] = { product: "infisical", project: "routes", env: "prod" };
    doc.secrets.adopted = "vault";
    doc.environments["Production"]!.apps[PLANNER]!["loadKeys"] = true;
  });
  const lkAt = planner(root, withLoadKeys)[0]!;
  const lkVars = appVariables(withLoadKeys, lkAt.environment, lkAt.app, baseContract, { target: lkAt.target });
  const lkValues = resolveApp(withLoadKeys, { app: PLANNER, environment: envRef(lkAt.environment)! });
  const plan = loadPlan({ settings: withLoadKeys, app: lkAt.app, environment: lkAt.environment, target: lkAt.target, values: lkValues, variables: lkVars });
  expect(plan).toBeDefined();
  expect(plan!.keys.map((k) => k.name)).toEqual(["ROUTING_MAPS_API_KEY"]);

  // Setting product: "sqlite" via resourceDefaults.<platform>.rdb also drops server outputs when target is passed.
  const sqliteByDefault = await settings((d) => {
    const doc = d as unknown as { resourceDefaults: Record<string, Record<string, Record<string, unknown>>> };
    doc.resourceDefaults["railway"]!["rdb"] = { product: "sqlite" };
  });
  const defAt = planner(root, sqliteByDefault)[0]!;
  const defVars = appVariables(sqliteByDefault, defAt.environment, defAt.app, baseContract, { target: defAt.target });
  expect(defVars.filter((v) => v.of === "corvid::wayfinder::Wayfinder.db").map((v) => v.name)).toEqual(["DB_NAME"]);
});
