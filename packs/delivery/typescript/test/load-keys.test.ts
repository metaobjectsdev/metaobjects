// What `"loadKeys": true` makes of an app's settings: which keys it loads, from which stores, and
// what is said when it cannot. What the script does when it runs is pack-config's own test.
import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MetaRoot } from "@metaobjectsdev/metadata";
import { loadSettingsFile, resolveApp, type Settings } from "@metaobjectsdev/sdk";
import { LoadKeysError, appVariables, envRef, estateTargets, heldKeys, isLoaded, keyFiles, loadPlan, loadReadme, loadScript, namesContract, nodeAddress, type LoadPlan, type NameVariable } from "../src/index.js";
import { ESTATE_CORPUS, estateFiles, loadEstate } from "./estate.js";

const PLANNER = "corvid::wayfinder::Wayfinder.planner";
const scratch = await mkdtemp(join(process.env.DEV_SCRATCH ?? tmpdir(), "mo-delivery-load-keys-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));

type Stores = Record<string, Record<string, string>>;
interface Edit {
  readonly stores: Stores;
  readonly generated?: string;
  readonly adopted?: string;
  readonly variables?: Record<string, unknown>;
  readonly loadKeys?: boolean;
  readonly where?: "app" | "purpose";
}
let n = 0;
async function settings({ stores, generated, adopted, variables, loadKeys = true, where = "app" }: Edit): Promise<Settings> {
  const doc = JSON.parse(readFileSync(join(ESTATE_CORPUS, "setups/b/settings.json"), "utf8"));
  Object.assign(doc.secrets.stores, stores);
  if (generated !== undefined) doc.secrets.generated.railway = generated;
  if (adopted !== undefined) doc.secrets.adopted = adopted;
  if (variables !== undefined) doc.environments.Production.variables = { [PLANNER]: variables };
  if (where === "app") doc.environments.Production.apps[PLANNER].loadKeys = loadKeys;
  else doc.purposes.production.loadKeys = loadKeys;
  const file = join(scratch, `settings-${n++}.json`);
  await writeFile(file, JSON.stringify(doc));
  return loadSettingsFile(file);
}

const root: MetaRoot = (await loadEstate(estateFiles())).root!;
const contract = namesContract(root).systems.flatMap((s) => s.apps).find((a) => a.app === PLANNER)!.variables;
function planOf(s: Settings): { plan: LoadPlan | undefined; variables: readonly NameVariable[] } {
  const at = estateTargets(root, s).apps.find((a) => nodeAddress(a.app) === PLANNER && a.environment.name === "Production")!;
  const variables = appVariables(s, at.environment, at.app, contract);
  const values = resolveApp(s, { app: PLANNER, environment: envRef(at.environment)! });
  return { plan: loadPlan({ settings: s, app: at.app, environment: at.environment, target: at.target, values, variables }), variables };
}
const problems = async (edit: Edit): Promise<readonly string[]> => {
  const s = await settings(edit);
  try {
    planOf(s);
  } catch (e) {
    expect(e).toBeInstanceOf(LoadKeysError);
    return (e as LoadKeysError).problems;
  }
  throw new Error("a plan was made");
};

const VAULT = { vault: { product: "infisical", project: "routes", env: "prod" } };

test("nothing is loaded unless the settings say so", async () => {
  expect(planOf(await settings({ stores: VAULT, generated: "vault", adopted: "vault", loadKeys: false })).plan).toBeUndefined();
});

test("a purpose can say it for every app", async () => {
  expect(planOf(await settings({ stores: VAULT, generated: "vault", adopted: "vault", where: "purpose" })).plan).toBeDefined();
});

test("every secret of the app is loaded, each from its own store, and nothing else is", async () => {
  const s = await settings({ stores: { ...VAULT, local: { product: "env-file", path: "/etc/routes/keys.env" } }, generated: "vault", adopted: "local" });
  const { plan, variables } = planOf(s);
  const secrets = variables.filter((v) => v.secret === true);
  expect(plan!.keys.map((k) => k.name)).toEqual(secrets.map((v) => v.name).sort());
  for (const v of secrets) expect(plan!.keys.find((k) => k.name === v.name)!.store).toBe(v.keySource === "adopted" ? "local" : "vault");
  expect(plan!.keys.some((k) => k.store === "vault") && plan!.keys.some((k) => k.store === "local")).toBe(true);
  expect(plan!.keys.find((k) => k.name === "ROUTING_MAPS_API_KEY")).toMatchObject({ what: expect.stringMatching(/^setting .*mapsApiKey$/), required: true });
  expect(plan!.logins).toEqual([
    { variable: "KEYS_VAULT_CLIENT_ID", store: "vault" },
    { variable: "KEYS_VAULT_CLIENT_SECRET", store: "vault" },
  ]);
  expect(keyFiles(plan)).toEqual([{ store: "local", path: "/etc/routes/keys.env" }]);
  expect(isLoaded(plan, "ROUTING_MAPS_API_KEY")).toBe(true);
  expect(isLoaded(plan, "ROUTING_TENANT_ID")).toBe(false);
  const script = loadScript(plan!, ["# made for a test"]);
  expect(script).toStartWith("#!/bin/sh\n# made for a test\n");
  expect(script).not.toContain("ROUTING_TENANT_ID");
  const readme = loadReadme(plan!).join("\n");
  for (const k of plan!.keys) expect(readme).toContain(`| \`${k.name}\` |`);
});

test("changing the store changes where a key is asked for, and no key and no name", async () => {
  const inVault = planOf(await settings({ stores: VAULT, generated: "vault", adopted: "vault" })).plan!;
  const inFile = planOf(await settings({ stores: { local: { product: "env-file", path: "/etc/k" } }, generated: "local", adopted: "local" })).plan!;
  const names = (p: LoadPlan) => p.keys.map(({ store: _, ...k }) => k);
  expect(names(inFile)).toEqual(names(inVault));
});

test("two stores may be one project's same environment: a key is asked for in its own store", async () => {
  const s = await settings({ stores: { ours: { product: "infisical", project: "routes", env: "prod" }, theirs: { product: "infisical", project: "routes", env: "prod" } }, generated: "ours", adopted: "theirs" });
  expect(planOf(s).plan!.stores.map((x) => x.name)).toEqual(["ours", "theirs"]);
});

test("a secret in a store that no service can ask is left to the host", async () => {
  const { plan, variables } = planOf(await settings({ stores: VAULT, adopted: "vault" }));
  const generated = variables.find((v) => v.secret === true && v.keySource === "generated")!;
  expect(isLoaded(plan, generated.name)).toBe(false);
  expect(isLoaded(plan, "ROUTING_MAPS_API_KEY")).toBe(true);
});

test("an app whose keys are all elsewhere is told that the setting does nothing", async () => {
  expect(await problems({ stores: {} })).toEqual([expect.stringContaining('"loadKeys" is on, and the app has no secret in a store that can be asked')]);
});

test("a variable a store is opened with is refused as the app's own", async () => {
  expect((await problems({ stores: VAULT, generated: "vault", adopted: "vault", variables: { KEYS_VAULT_CLIENT_ID: "x" } })).join("\n")).toContain("variable KEYS_VAULT_CLIENT_ID");
});

test("a store that lacks what a start needs is named, with every other problem", async () => {
  const got = await problems({ stores: { vault: { product: "infisical" }, local: { product: "env-file", path: "keys.env" } }, generated: "vault", adopted: "local" });
  expect(got.join("\n")).toContain('secrets.stores.vault: an infisical store needs "project"');
  expect(got.join("\n")).toContain('secrets.stores.local.path is "keys.env"');
});

test("an optional setting keeps its default, and a platform that holds the keys checks the same ones", async () => {
  const s = await settings({ stores: VAULT, generated: "vault", adopted: "vault", variables: { ROUTING_MAX_STOPS: { key: "MAX_STOPS" } } });
  const { plan, variables } = planOf(s);
  expect(plan!.keys.find((k) => k.name === "ROUTING_MAX_STOPS")).toMatchObject({ key: "MAX_STOPS", required: false, default: "200" });
  expect(heldKeys(variables)).toEqual(plan!.keys.map(({ store: _, ...k }) => k));
});
