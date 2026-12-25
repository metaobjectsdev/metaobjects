// The settings an environment gives one app, as every platform pack reads them: its own
// variables beside the names contract's, and its public host names.
import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MetaRoot } from "@metaobjectsdev/metadata";
import { loadSettingsFile, resolveAdoptedStore, type Settings } from "@metaobjectsdev/sdk";
import { NamesError, appVariables, estateTargets, namesContract, nodeAddress, publicHosts, publicPaths, resourcePhysicalName } from "../src/index.js";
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
