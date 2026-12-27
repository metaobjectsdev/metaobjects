// Settings (ADR-0070, calls 5 and 13): the separate `.metaobjects/settings.json`, its `extends`
// chain, and the resolver that answers which target, product, size and secret store a node gets,
// and from which layer.
//
// The oracle for the three setup files is the systems design itself: each fixture under
// fixtures/settings/ is one of its three complete settings files, copied unchanged, and every
// expected value below is read off that file by hand (which layer should win is the design's
// layer order: generator, resourceDefaults, resource, purpose, environment).

import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SETTINGS_FILE,
  SettingsError,
  loadSettings,
  loadSettingsFile,
  resolveAdoptedStore,
  resolveCredentialStore,
  resolveDefaultStore,
  resolveSnapshotStore,
  resolveApp,
  resolveGeneratedStore,
  resolveResource,
  resolveTarget,
  type Settings,
  type SettingsErrorCode,
} from "../src/settings.js";

const fixtures = join(import.meta.dir, "fixtures", "settings");
const setup = (name: "a" | "b" | "c"): Promise<Settings> => loadSettingsFile(join(fixtures, `setup-${name}.settings.json`));

const scratchRoot = await mkdtemp(join(process.env.DEV_SCRATCH ?? tmpdir(), "mo-settings-test-"));
afterAll(async () => {
  await rm(scratchRoot, { recursive: true, force: true });
});
let n = 0;
/** A fresh directory with the given files (name -> JSON value) written into it. */
async function dirWith(files: Record<string, unknown>): Promise<string> {
  const dir = join(scratchRoot, `case-${n++}`);
  for (const [name, doc] of Object.entries(files)) {
    const path = join(dir, name);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, JSON.stringify(doc, null, 2));
  }
  return dir;
}

async function codeOf(p: Promise<unknown>): Promise<SettingsErrorCode | "resolved"> {
  try {
    await p;
    return "resolved";
  } catch (err) {
    if (err instanceof SettingsError) return err.code;
    throw err;
  }
}

const PRODUCTION = { name: "Production", purpose: "production" } as const;
const STAGING = { name: "Staging", purpose: "staging" } as const;

describe("the design's three setup files", () => {
  test("all three load", async () => {
    for (const name of ["a", "b", "c"] as const) {
      const s = await setup(name);
      expect(s.files).toHaveLength(1);
    }
  });

  test("A: Parcels' US database on Amazon in Production takes every layer", async () => {
    const s = await setup("a");
    const r = resolveResource(s, {
      kind: "rdb",
      target: "aws-us-east",
      environment: PRODUCTION,
      provision: "parcels-db-us",
      generatorDefaults: { product: "postgres", version: "18", storageGb: 20 },
    });
    expect(r.target.platform).toBe("aws");
    expect(r.target.platformSettings.emitter).toBe("terraform");
    expect(r.target.target.region).toBe("us-east-1");
    const v = Object.fromEntries([...r.values].map(([k, x]) => [k, [x.value, x.layer]]));
    expect(v).toEqual({
      product: ["aurora-postgresql", "resourceDefaults"],
      version: ["17", "resourceDefaults"],
      storageGb: [20, "generator"],
      backupDays: [35, "purpose"],
      instanceClass: ["db.r8g.xlarge", "environment"],
      writeForwarding: [true, "environment"],
    });
    expect(r.values.get("instanceClass")?.path).toEqual(["environments", "Production", "provisions", "parcels-db-us", "instanceClass"]);
  });

  test("A: the same database in Staging takes the staging purpose's size", async () => {
    const s = await setup("a");
    const r = resolveResource(s, { kind: "rdb", target: "aws-lower-us", environment: STAGING, provision: "parcels-db-us" });
    expect(r.values.get("instanceClass")).toMatchObject({ value: "db.t4g.medium", layer: "purpose" });
    expect(r.values.get("backupDays")).toMatchObject({ value: 7, layer: "purpose" });
    expect(r.values.has("writeForwarding")).toBe(false);
  });

  test("A: apps take the purpose's replicas unless the environment names the app", async () => {
    const s = await setup("a");
    const api = resolveApp(s, { app: "quillhaven::parcels::Parcels.api", environment: PRODUCTION });
    expect(api.get("replicas")).toMatchObject({ value: 6, layer: "environment" });
    expect(api.get("memoryMb")).toMatchObject({ value: 2048, layer: "environment" });
    const rates = resolveApp(s, { app: "quillhaven::rates::Rates.api", environment: PRODUCTION });
    expect(rates.get("replicas")).toMatchObject({ value: 3, layer: "purpose", path: ["purposes", "production", "replicas"] });
    // A purpose's kind block (rdb) is a resource's, never an app's.
    expect(rates.has("rdb")).toBe(false);
    const planner = resolveApp(s, { app: "corvid::wayfinder::Wayfinder.planner", environment: PRODUCTION });
    expect(planner.get("tag")).toMatchObject({ value: "4.2.0", layer: "environment" });
  });

  test("A: one store holds generated and adopted keys", async () => {
    const s = await setup("a");
    expect(resolveGeneratedStore(s, "aws-eu-west")).toMatchObject({ name: "aws", store: { product: "aws-secrets-manager" } });
    expect(resolveAdoptedStore(s)?.name).toBe("aws");
  });

  test("B: three platforms, each with its own products and store", async () => {
    const s = await setup("b");
    const railway = resolveResource(s, { kind: "rdb", target: "railway-eu" });
    expect(railway.target.platformSettings.emitter).toBe("railway-ts");
    expect(railway.values.get("product")?.value).toBe("railway-postgres");
    expect(railway.values.has("version")).toBe(false);
    const dc = resolveResource(s, { kind: "rdb", target: "dc-rotterdam", environment: PRODUCTION });
    expect(dc.target.target.host).toBe("rtm-app-01.dc.quillhaven.example");
    expect(dc.values.get("product")?.value).toBe("postgres");
    expect(dc.values.get("version")?.value).toBe("18");
    expect(dc.values.get("backupDays")).toMatchObject({ value: 35, layer: "purpose" });
    expect(resolveGeneratedStore(s, "dc-rotterdam")).toMatchObject({ name: "datacentre", chosenBy: ["secrets", "generated", "docker"] });
    expect(resolveGeneratedStore(s, "railway-us")?.store.product).toBe("railway-sealed-variables");
    expect(resolveAdoptedStore(s)).toMatchObject({ name: "partners", store: { mount: "partners/" } });
  });

  test("B: a kind the platform has no default for resolves to the generator's", async () => {
    const s = await setup("b");
    const r = resolveResource(s, { kind: "stream", target: "dc-frankfurt", generatorDefaults: { product: "kafka" } });
    expect(r.values.get("product")).toMatchObject({ value: "kafka", layer: "generator", file: undefined });
  });

  test("C: a target's own store comes before its platform's", async () => {
    const s = await setup("c");
    expect(resolveGeneratedStore(s, "laptop")).toMatchObject({
      name: "laptop",
      store: { product: "env-file", path: ".env.local" },
      chosenBy: ["secrets", "targets", "laptop"],
    });
    expect(resolveGeneratedStore(s, "dc-ashburn")?.name).toBe("datacentre");
    const doc = resolveResource(s, { kind: "document", target: "dc-reno" });
    expect(doc.values.get("product")?.value).toBe("mongodb");
    expect(resolveTarget(s, "dc-reno").target.zones).toEqual({ a: "rno-hall1.dc.quillhaven.example", b: "rno-hall2.dc.quillhaven.example" });
    const api = resolveApp(s, { app: "quillhaven::parcels::Parcels.api", environment: PRODUCTION });
    expect(api.get("replicas")).toMatchObject({ value: 4, layer: "environment" });
  });
});

describe("a product for one resource", () => {
  test("resources.<resource> sits over the platform's default and under the environment's", async () => {
    const base = await setup("a");
    const doc = {
      ...base.data,
      resources: { "quillhaven::rates::Rates.db": { product: "aurora-dsql" } },
      environments: { Production: { provisions: { "rates-db": { version: "16" } } } },
    };
    const s = await loadSettingsFile(join(await dirWith({ "s.json": doc }), "s.json"));
    const r = resolveResource(s, {
      kind: "rdb",
      target: "aws-us-east",
      environment: PRODUCTION,
      resource: "quillhaven::rates::Rates.db",
      provision: "rates-db",
    });
    expect(r.values.get("product")).toMatchObject({ value: "aurora-dsql", layer: "resource", path: ["resources", "quillhaven::rates::Rates.db", "product"] });
    expect(r.values.get("version")).toMatchObject({ value: "16", layer: "environment" });
    const other = resolveResource(s, { kind: "rdb", target: "aws-us-east", resource: "quillhaven::parcels::Parcels.db" });
    expect(other.values.get("product")).toMatchObject({ value: "aurora-postgresql", layer: "resourceDefaults" });
  });
});

describe("extends: a shared estate file under the project's", () => {
  const estate = {
    platforms: { docker: { emitter: "compose" } },
    targets: { lab: { platform: "docker", host: "lab-01", country: "NL" } },
    resourceDefaults: { docker: { rdb: { product: "postgres", version: "18" }, keyValue: { product: "valkey", version: "9" } } },
    purposes: { production: { replicas: 3, rdb: { backupDays: 35 } } },
    secrets: { stores: { vault: { product: "openbao" } }, generated: { docker: "vault" } },
    placement: [{ location: "EU.EuWest", target: "lab" }],
  };

  test("the project wins key by key, and each value names the file that wrote it", async () => {
    const dir = await dirWith({
      "estate/settings.json": estate,
      [`.metaobjects/${SETTINGS_FILE}`]: {
        extends: "../estate/settings.json",
        resourceDefaults: { docker: { rdb: { version: "19" } } },
        purposes: { production: { rdb: { backupDays: 14 } } },
      },
    });
    const s = await loadSettings(join(dir, ".metaobjects"));
    expect(s).toBeDefined();
    const settings = s!;
    const project = join(dir, ".metaobjects", SETTINGS_FILE);
    const estateFile = join(dir, "estate", "settings.json");
    expect(settings.files).toEqual([project, estateFile]);
    const r = resolveResource(settings, { kind: "rdb", target: "lab", environment: PRODUCTION });
    expect(r.values.get("product")).toMatchObject({ value: "postgres", layer: "resourceDefaults", file: estateFile });
    expect(r.values.get("version")).toMatchObject({ value: "19", layer: "resourceDefaults", file: project });
    expect(r.values.get("backupDays")).toMatchObject({ value: 14, layer: "purpose", file: project });
    // Untouched by the project: still the estate's.
    expect(resolveResource(settings, { kind: "keyValue", target: "lab" }).values.get("version")).toMatchObject({ value: "9", file: estateFile });
    expect(resolveApp(settings, { app: "x::S.api", environment: PRODUCTION }).get("replicas")).toMatchObject({ value: 3, file: estateFile });
    expect(resolveGeneratedStore(settings, "lab")).toMatchObject({ name: "vault", file: estateFile });
  });

  test("a chain of three files merges nearest last", async () => {
    const dir = await dirWith({
      "base.json": { ...estate, resourceDefaults: { docker: { rdb: { product: "postgres", version: "16" } } } },
      "estate.json": { extends: "./base.json", resourceDefaults: { docker: { rdb: { version: "17" } } } },
      "project.json": { extends: "./estate.json", purposes: { production: { replicas: 5 } } },
    });
    const s = await loadSettingsFile(join(dir, "project.json"));
    expect(s.files.map((f) => f.slice(dir.length + 1))).toEqual(["project.json", "estate.json", "base.json"]);
    const r = resolveResource(s, { kind: "rdb", target: "lab" });
    expect(r.values.get("version")).toMatchObject({ value: "17", file: join(dir, "estate.json") });
    expect(r.values.get("product")).toMatchObject({ value: "postgres", file: join(dir, "base.json") });
    expect(resolveApp(s, { app: "x::S.api", environment: PRODUCTION }).get("replicas")?.value).toBe(5);
  });

  test("an array replaces the extended file's, never appends to it", async () => {
    const dir = await dirWith({
      "estate.json": estate,
      "project.json": { extends: "./estate.json", placement: [{ location: "US.UsEast", target: "lab" }] },
    });
    const s = await loadSettingsFile(join(dir, "project.json"));
    expect(s.data.placement).toEqual([{ location: "US.UsEast", target: "lab" }]);
    expect(s.originOf(["placement"])).toBe(join(dir, "project.json"));
  });

  test("a package specifier resolves through the project's node_modules", async () => {
    const dir = await dirWith({
      "node_modules/@estate/metaobjects-defaults/package.json": { name: "@estate/metaobjects-defaults", main: "settings.json" },
      "node_modules/@estate/metaobjects-defaults/settings.json": estate,
      [`.metaobjects/${SETTINGS_FILE}`]: { extends: "@estate/metaobjects-defaults" },
    });
    const s = (await loadSettings(join(dir, ".metaobjects")))!;
    expect(resolveResource(s, { kind: "rdb", target: "lab" }).values.get("product")?.value).toBe("postgres");
  });

  test("each file may be partial, but the merged settings must be complete", async () => {
    const dir = await dirWith({
      "estate.json": { platforms: { docker: { emitter: "compose" } } },
      "project.json": { extends: "./estate.json", resourceDefaults: { docker: { rdb: { version: "19" } } } },
    });
    // Neither file names the product, so the merged rdb default has none.
    expect(await codeOf(loadSettingsFile(join(dir, "project.json")))).toBe("ERR_SETTINGS_INVALID");
  });

  test("a relative path to a file that is not there is refused", async () => {
    const missing = await dirWith({ "p.json": { extends: "./nope.json" } });
    expect(await codeOf(loadSettingsFile(join(missing, "p.json")))).toBe("ERR_SETTINGS_EXTENDS_NOT_FOUND");
  });

  test("a package specifier the project cannot resolve is refused", async () => {
    const noPackage = await dirWith({ "p.json": { extends: "@estate/not-installed" } });
    expect(await codeOf(loadSettingsFile(join(noPackage, "p.json")))).toBe("ERR_SETTINGS_EXTENDS_NOT_FOUND");
  });

  test("files that extend each other are refused", async () => {
    const cycle = await dirWith({ "a.json": { extends: "./b.json" }, "b.json": { extends: "./a.json" } });
    expect(await codeOf(loadSettingsFile(join(cycle, "a.json")))).toBe("ERR_SETTINGS_EXTENDS_CYCLE");
  });
});

describe("what a settings file may not say", () => {
  const minimal = { platforms: { docker: { emitter: "compose" } }, targets: { lab: { platform: "docker", country: "NL" } } };
  const load = async (doc: unknown) => codeOf(loadSettingsFile(join(await dirWith({ "s.json": doc }), "s.json")));

  test("a project with no settings file has no settings", async () => {
    expect(await loadSettings(await dirWith({}))).toBeUndefined();
  });

  test("the minimal file loads", async () => {
    expect(await load(minimal)).toBe("resolved");
  });

  test("an unknown top-level key, a purpose outside the closed set, and a nested size are refused", async () => {
    expect(await load({ ...minimal, target: {} })).toBe("ERR_SETTINGS_INVALID");
    expect(await load({ ...minimal, purposes: { prod: { replicas: 1 } } })).toBe("ERR_SETTINGS_INVALID");
    expect(await load({ ...minimal, environments: { Production: { apps: { "x::S.api": { size: { cpu: 1 } } } } } })).toBe("ERR_SETTINGS_INVALID");
    expect(await load({ ...minimal, environments: { Production: { provision: {} } } })).toBe("ERR_SETTINGS_INVALID");
    expect(await load({ ...minimal, resourceDefaults: { docker: { rdb: { version: "18" } } } })).toBe("ERR_SETTINGS_INVALID");
  });

  test("a target on an undeclared platform is refused", async () => {
    expect(await load({ ...minimal, targets: { cloud: { platform: "aws", country: "IE" } } })).toBe("ERR_SETTINGS_UNKNOWN_PLATFORM");
  });

  test("a resourceDefaults or secrets.generated key that is not a declared platform is refused", async () => {
    expect(await load({ ...minimal, resourceDefaults: { dokcer: { rdb: { product: "postgres" } } } })).toBe("ERR_SETTINGS_UNKNOWN_PLATFORM");
    const stores = { stores: { vault: { product: "openbao" } } };
    expect(await load({ ...minimal, secrets: { ...stores, generated: { dokcer: "vault" } } })).toBe("ERR_SETTINGS_UNKNOWN_PLATFORM");
  });

  test("a name inherited from Object.prototype is not a declared platform, store or target", async () => {
    expect(await load({ ...minimal, targets: { cloud: { platform: "constructor", country: "IE" } } })).toBe("ERR_SETTINGS_UNKNOWN_PLATFORM");
    const stores = { stores: { vault: { product: "openbao" } } };
    expect(await load({ ...minimal, secrets: { ...stores, adopted: "toString" } })).toBe("ERR_SETTINGS_UNKNOWN_STORE");
    expect(await load({ ...minimal, secrets: { ...stores, targets: { constructor: "vault" } } })).toBe("ERR_SETTINGS_UNKNOWN_TARGET");
    const s = await loadSettingsFile(join(await dirWith({ "s.json": minimal }), "s.json"));
    expect(() => resolveTarget(s, "constructor")).toThrow("ERR_SETTINGS_UNKNOWN_TARGET");
  });

  test("secrets may name only declared stores and targets", async () => {
    const stores = { stores: { vault: { product: "openbao" } } };
    expect(await load({ ...minimal, secrets: { ...stores, generated: { docker: "vault" }, adopted: "vault" } })).toBe("resolved");
    expect(await load({ ...minimal, secrets: { ...stores, generated: { docker: "elsewhere" } } })).toBe("ERR_SETTINGS_UNKNOWN_STORE");
    expect(await load({ ...minimal, secrets: { ...stores, adopted: "elsewhere" } })).toBe("ERR_SETTINGS_UNKNOWN_STORE");
    expect(await load({ ...minimal, secrets: { ...stores, targets: { nowhere: "vault" } } })).toBe("ERR_SETTINGS_UNKNOWN_TARGET");
  });

  test("a credential's store names a declared store, and resolves before the store for adopted keys", async () => {
    const stores = { stores: { vault: { product: "openbao" }, partners: { product: "infisical", project: "partners" } }, adopted: "vault" };
    const credentials = { "acme::Shop.payKey": { key: "PAY_KEY", store: "partners" }, "acme::Shop.mailKey": { key: "MAIL_KEY" } };
    expect(await load({ ...minimal, secrets: stores, credentials })).toBe("resolved");
    expect(await load({ ...minimal, secrets: stores, credentials: { "acme::Shop.payKey": { store: "elsewhere" } } })).toBe("ERR_SETTINGS_UNKNOWN_STORE");
    expect(await load({ ...minimal, credentials: { "acme::Shop.payKey": { store: "toString" } } })).toBe("ERR_SETTINGS_UNKNOWN_STORE");
    expect(await load({ ...minimal, credentials: { "acme::Shop.payKey": { value: "s3cret" } } })).toBe("ERR_SETTINGS_INVALID");
    const s = await loadSettingsFile(join(await dirWith({ "s.json": { ...minimal, secrets: stores, credentials } }), "s.json"));
    expect(resolveCredentialStore(s, "acme::Shop.payKey")).toMatchObject({ name: "partners", chosenBy: ["credentials", "acme::Shop.payKey", "store"] });
    expect(resolveCredentialStore(s, "acme::Shop.mailKey")).toMatchObject({ name: "vault", chosenBy: ["secrets", "adopted"] });
  });

  test("snapshotServer takes an address, a key's name and a declared store, and nothing else", async () => {
    const secrets = { stores: { keys: { product: "infisical", project: "acme-app" }, ops: { product: "infisical", project: "acme-ops" } }, default: "keys" };
    const snapshotServer = { address: "https://snapshots.example.com/in", key: "SNAPSHOT_TOKEN" };
    expect(await load({ ...minimal, secrets, snapshotServer })).toBe("resolved");
    expect(await load({ ...minimal, secrets, snapshotServer: { address: snapshotServer.address } })).toBe("ERR_SETTINGS_INVALID");
    expect(await load({ ...minimal, secrets, snapshotServer: { key: "SNAPSHOT_TOKEN" } })).toBe("ERR_SETTINGS_INVALID");
    expect(await load({ ...minimal, secrets, snapshotServer: { ...snapshotServer, token: "s3cret" } })).toBe("ERR_SETTINGS_INVALID");
    expect(await load({ ...minimal, secrets, snapshotServer: { ...snapshotServer, store: "elsewhere" } })).toBe("ERR_SETTINGS_UNKNOWN_STORE");
    expect(await load({ ...minimal, snapshotServer: { ...snapshotServer, store: "toString" } })).toBe("ERR_SETTINGS_UNKNOWN_STORE");
    const from = async (json: object) => loadSettingsFile(join(await dirWith({ "s.json": { ...minimal, ...json } }), "s.json"));
    expect(resolveSnapshotStore(await from({ secrets, snapshotServer: { ...snapshotServer, store: "ops" } }))).toMatchObject({ name: "ops", chosenBy: ["snapshotServer", "store"] });
    expect(resolveSnapshotStore(await from({ secrets, snapshotServer }))).toMatchObject({ name: "keys", chosenBy: ["secrets", "default"] });
    expect(resolveSnapshotStore(await from({ snapshotServer }))).toBeUndefined();
  });

  test("secrets.default names a declared store, exactly, and resolves to it", async () => {
    const stores = { stores: { keys: { product: "infisical", project: "acme-app" } } };
    expect(await load({ ...minimal, secrets: { ...stores, default: "keys" } })).toBe("resolved");
    expect(await load({ ...minimal, secrets: { ...stores, default: "Keys" } })).toBe("ERR_SETTINGS_UNKNOWN_STORE");
    expect(await load({ ...minimal, secrets: { ...stores, default: "toString" } })).toBe("ERR_SETTINGS_UNKNOWN_STORE");
    const s = await loadSettingsFile(join(await dirWith({ "s.json": { ...minimal, secrets: { ...stores, default: "keys" } } }), "s.json"));
    expect(resolveDefaultStore(s)).toMatchObject({ name: "keys", store: { project: "acme-app" }, chosenBy: ["secrets", "default"] });
    expect(resolveDefaultStore(await loadSettingsFile(join(await dirWith({ "s.json": { ...minimal, secrets: stores } }), "s.json")))).toBeUndefined();
  });

  test("a placement rule takes only location, purpose, environment, system and a declared target", async () => {
    expect(await load({ ...minimal, placement: [{ location: "EU.EuWest", target: "lab" }, { purpose: "development", target: "lab" }] })).toBe("resolved");
    expect(await load({ ...minimal, placement: [{ location: "EU.EuWest", target: "lab", zone: "a" }] })).toBe("ERR_SETTINGS_INVALID");
    expect(await load({ ...minimal, placement: [{ purpose: "prod", target: "lab" }] })).toBe("ERR_SETTINGS_INVALID");
    expect(await load({ ...minimal, placement: [{ location: "EU.EuWest" }] })).toBe("ERR_SETTINGS_INVALID");
    expect(await load({ ...minimal, placement: [{ location: "EU.EuWest", target: "elsewhere" }] })).toBe("ERR_SETTINGS_UNKNOWN_TARGET");
  });

  test("resolving onto a target the settings do not declare is refused", async () => {
    const s = await setup("c");
    expect(() => resolveResource(s, { kind: "rdb", target: "aws-eu-west" })).toThrow("ERR_SETTINGS_UNKNOWN_TARGET");
  });

  test("top-level apps.<app> applies across environments, under purpose and environment", async () => {
    const doc = {
      ...minimal,
      apps: { "x::S.api": { replicas: 2, memoryMb: 1024, consumerGroup: "s.custom" } },
      purposes: { production: { replicas: 3 }, staging: { replicas: 1 } },
      environments: {
        Production: { apps: { "x::S.api": { replicas: 6 } } },
        Staging: {},
      },
    };
    const s = await loadSettingsFile(join(await dirWith({ "s.json": doc }), "s.json"));
    const bare = resolveApp(s, { app: "x::S.api" });
    expect(bare.get("replicas")).toMatchObject({ value: 2, layer: "app", path: ["apps", "x::S.api", "replicas"] });
    expect(bare.get("memoryMb")).toMatchObject({ value: 1024, layer: "app" });
    const prod = resolveApp(s, { app: "x::S.api", environment: PRODUCTION });
    expect(prod.get("replicas")).toMatchObject({ value: 6, layer: "environment" });
    expect(prod.get("memoryMb")).toMatchObject({ value: 1024, layer: "app" });
    expect(prod.get("consumerGroup")).toMatchObject({ value: "s.custom", layer: "app" });
    const stg = resolveApp(s, { app: "x::S.api", environment: STAGING });
    expect(stg.get("replicas")).toMatchObject({ value: 1, layer: "purpose" });
    expect(stg.get("memoryMb")).toMatchObject({ value: 1024, layer: "app" });
  });

  test("environments.<Env>.resources.<res> sits above purpose and resource, and below provisions.<prov>", async () => {
    const doc = {
      ...minimal,
      resourceDefaults: { docker: { rdb: { product: "postgres", version: "18" } } },
      resources: { "x::S.db": { name: "default_db", backupDays: 7 } },
      purposes: { production: { rdb: { backupDays: 30 } } },
      environments: {
        Production: {
          resources: { "x::S.db": { name: "prod_db", backupDays: 14, provision: "existing" } },
          provisions: { "s-db-us": { name: "prod_us_db" } },
        },
        Staging: {
          resources: { "x::S.db": { name: "staging_db" } },
        },
      },
    };
    const s = await loadSettingsFile(join(await dirWith({ "s.json": doc }), "s.json"));
    const prodRes = resolveResource(s, { kind: "rdb", target: "lab", environment: PRODUCTION, resource: "x::S.db" });
    expect(prodRes.values.get("name")).toMatchObject({ value: "prod_db", layer: "environment", path: ["environments", "Production", "resources", "x::S.db", "name"] });
    expect(prodRes.values.get("backupDays")).toMatchObject({ value: 14, layer: "environment" });
    expect(prodRes.values.get("provision")).toMatchObject({ value: "existing", layer: "environment" });
    const prodProv = resolveResource(s, { kind: "rdb", target: "lab", environment: PRODUCTION, resource: "x::S.db", provision: "s-db-us" });
    expect(prodProv.values.get("name")).toMatchObject({ value: "prod_us_db", layer: "environment", path: ["environments", "Production", "provisions", "s-db-us", "name"] });
    expect(prodProv.values.get("provision")).toMatchObject({ value: "existing", layer: "environment" });
    const stgRes = resolveResource(s, { kind: "rdb", target: "lab", environment: STAGING, resource: "x::S.db" });
    expect(stgRes.values.get("name")).toMatchObject({ value: "staging_db", layer: "environment" });
    expect(stgRes.values.get("provision")).toBeUndefined();
  });

  test("environments.<Env>.paths accepts a list of route paths beside hosts", async () => {
    const doc = {
      ...minimal,
      environments: {
        Production: {
          hosts: { "x::S.api": "api.example" },
          paths: { "x::S.api": ["/api/*", "/v2/*"] },
        },
      },
    };
    const s = await loadSettingsFile(join(await dirWith({ "s.json": doc }), "s.json"));
    expect(s.data.environments?.Production?.paths?.["x::S.api"]).toEqual(["/api/*", "/v2/*"]);
    expect(await load({ ...minimal, environments: { Production: { paths: { "x::S.api": [""] } } } })).toBe("ERR_SETTINGS_INVALID");
  });

  test("provision accepts only create or existing", async () => {
    expect(await load({ ...minimal, resources: { "x::S.db": { provision: "create" } } })).toBe("resolved");
    expect(await load({ ...minimal, resources: { "x::S.db": { provision: "existing" } } })).toBe("resolved");
    expect(await load({ ...minimal, environments: { Production: { resources: { "x::S.db": { provision: "existing" } } } } })).toBe("resolved");
    expect(await load({ ...minimal, environments: { Production: { provisions: { "s-db": { provision: "existing" } } } } })).toBe("resolved");
    expect(await load({ ...minimal, resources: { "x::S.db": { provision: "elsewhere" } } })).toBe("ERR_SETTINGS_INVALID");
    expect(await load({ ...minimal, resources: { "x::S.db": { provision: true } } })).toBe("ERR_SETTINGS_INVALID");
    expect(await load({ ...minimal, environments: { Production: { provisions: { "s-db": { provision: "external" } } } } })).toBe("ERR_SETTINGS_INVALID");
  });

  test("a resource's physical name must be safe to write into a script or a file path", async () => {
    const named = (name: string) => load({ ...minimal, resources: { "x::S.db": { name } } });
    for (const name of ["shop_prod", "shop-prod-documents", "events.fifo"]) expect(await named(name)).toBe("resolved");
    for (const name of ["", "my db", "a;id", "$(id)", "../evil", "a/b", "-rf"]) expect(await named(name)).toBe("ERR_SETTINGS_INVALID");
    expect(await load({ ...minimal, environments: { Production: { provisions: { "s-db": { name: "a;id" } } } } })).toBe("ERR_SETTINGS_INVALID");
  });

  test("old backup spellings are refused with a message naming the new ones", async () => {
    await expect(loadSettingsFile(join(await dirWith({ "s.json": { ...minimal, resources: { "x::S.db": { backup: "0 3 * * *" } } } }), "s.json"))).rejects.toThrow("backupSchedule");
    await expect(loadSettingsFile(join(await dirWith({ "s.json": { ...minimal, resources: { "x::S.db": { keepBackups: 7 } } } }), "s.json"))).rejects.toThrow("backupDays");
    await expect(loadSettingsFile(join(await dirWith({ "s.json": { ...minimal, purposes: { production: { rdb: { keepBackups: 7 } } } } }), "s.json"))).rejects.toThrow("backupDays");
    expect(await load({ ...minimal, resources: { "x::S.db": { backupSchedule: "0 3 * * *", backupDays: 7 } } })).toBe("resolved");
    expect(await load({ ...minimal, resources: { "x::S.db": { backupDays: 0 } } })).toBe("resolved");
    expect(await load({ ...minimal, resources: { "x::S.db": { backupDays: -1 } } })).toBe("ERR_SETTINGS_INVALID");
    expect(await load({ ...minimal, resources: { "x::S.db": { backupDays: 1.5 } } })).toBe("ERR_SETTINGS_INVALID");
    expect(await load({ ...minimal, resources: { "x::S.db": { backupSchedule: "" } } })).toBe("ERR_SETTINGS_INVALID");
  });

  test("environments.<Env>.settings accepts plain values and { key } references, merges across extends, and rejects nested values", async () => {
    const baseDoc = {
      ...minimal,
      environments: {
        Production: {
          settings: {
            "acme::Routing.tenantId": "prod-tenant",
            "acme::Routing.maxStops": 500,
            "acme::Routing.debug": false,
            "acme::Routing.mapsApiKey": { key: "PROD_MAPS_KEY" },
          },
        },
        Staging: {
          settings: {
            "acme::Routing.tenantId": "staging-tenant",
          },
        },
      },
    };
    const dir = await dirWith({
      "base.json": baseDoc,
      "override.json": {
        extends: "./base.json",
        environments: {
          Production: {
            settings: {
              "acme::Routing.maxStops": 750,
            },
          },
        },
      },
    });
    const s = await loadSettingsFile(join(dir, "override.json"));
    expect(s.data.environments?.Production?.settings).toEqual({
      "acme::Routing.tenantId": "prod-tenant",
      "acme::Routing.maxStops": 750,
      "acme::Routing.debug": false,
      "acme::Routing.mapsApiKey": { key: "PROD_MAPS_KEY" },
    });
    expect(s.originOf(["environments", "Production", "settings", "acme::Routing.maxStops"])).toBe(join(dir, "override.json"));
    expect(s.originOf(["environments", "Production", "settings", "acme::Routing.tenantId"])).toBe(join(dir, "base.json"));
    expect(await load({ ...minimal, environments: { Production: { settings: { "acme::G.x": { key: "K", extra: "bad" } } } } })).toBe("ERR_SETTINGS_INVALID");
    expect(await load({ ...minimal, environments: { Production: { settings: { "acme::G.x": ["a"] } } } })).toBe("ERR_SETTINGS_INVALID");
  });
});
