// Runs the Quillhaven setups (packs/delivery/fixtures/quillhaven/setups/, the fixture README is the
// contract) through the delivery pack's settings rules, beside its placement rules.
//
//   1. Base: the estate, unchanged, against each setup's settings.json raises exactly what
//      setups/expected.json pins for it: the advisories the design states, and no error.
//   2. Cases: each entry of setups/cases.json changes the model (as cases.json does) and the
//      settings (by JSON Pointer), then, for each setup it names, raises exactly its findings.
//
// UPDATE_ESTATE_CONFORMANCE=1 rewrites setups/expected.json instead of comparing. Review the
// diff: it is the contract.
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { modelRulesOf, type ModelRuleFinding } from "@metaobjectsdev/metadata";
import { loadSettingsFile, type Settings, type SettingsKeys } from "@metaobjectsdev/sdk";
import {
  DELIVERY_PROVIDER_ID,
  ERR_NAMES_CLASH,
  ERR_SECRET_STORE_UNSET,
  ERR_SECRET_VALUE_IN_SETTINGS,
  ERR_SETTING_INVALID_VALUE,
  ERR_SETTING_NAMES_NOTHING,
  ERR_SETTING_REQUIRED,
  WARN_SETTING_UNREAD,
  nodeAddress,
  placementFindings,
  settingsFindings,
} from "../src/index.js";
import { changed, type Change } from "./changes.js";
import { ESTATE_CORPUS, estateFiles, loadEstate, type EstateFile } from "./estate.js";

const UPDATE = process.env.UPDATE_ESTATE_CONFORMANCE === "1";
const SETUPS = join(ESTATE_CORPUS, "setups");
const EXPECTED_JSON = join(SETUPS, "expected.json");
const SETUP_NAMES = ["a", "b", "c"] as const;
type SetupName = (typeof SETUP_NAMES)[number];

interface Finding {
  readonly severity: string;
  readonly code: string;
  /** The node's address, or the settings key as a JSON Pointer. */
  readonly at: string;
}

/** An edit to the settings, by JSON Pointer; `set` makes the objects it walks through, `-` appends to an array. */
type SettingsChange = { readonly op: "set"; readonly pointer: string; readonly value: unknown } | { readonly op: "unset"; readonly pointer: string };

interface Case {
  readonly name: string;
  readonly about: string;
  readonly changes?: readonly Change[];
  readonly settings?: readonly SettingsChange[];
  /** The code the case is about. */
  readonly expectError?: string;
  /** Every finding each named setup raises, in order. */
  readonly expect: Readonly<Partial<Record<SetupName, readonly Finding[]>>>;
}

const settingsText = (s: SetupName): string => readFileSync(join(SETUPS, s, "settings.json"), "utf8");

const scratch = await mkdtemp(join(process.env.DEV_SCRATCH ?? tmpdir(), "mo-delivery-settings-"));
afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});
let n = 0;
async function settingsFrom(doc: unknown): Promise<Settings> {
  const file = join(scratch, `settings-${n++}.json`);
  await writeFile(file, JSON.stringify(doc, null, 2));
  return loadSettingsFile(file);
}

function tokens(pointer: string): string[] {
  if (!pointer.startsWith("/")) throw new Error(`"${pointer}" is not a JSON Pointer`);
  return pointer.slice(1).split("/").map((t) => t.replace(/~1/g, "/").replace(/~0/g, "~"));
}

function applySettings(doc: Record<string, unknown>, change: SettingsChange): void {
  const path = tokens(change.pointer);
  const last = path.pop()!;
  let at: unknown = doc;
  for (const t of path) {
    const box = at as Record<string, unknown>;
    if (box[t] === undefined) {
      if (change.op === "unset") throw new Error(`nothing at ${change.pointer} to unset`);
      box[t] = {};
    }
    at = box[t];
  }
  if (Array.isArray(at)) {
    if (change.op === "set" && last === "-") at.push(change.value);
    else if (change.op === "set") at[Number(last)] = change.value;
    else at.splice(Number(last), 1);
    return;
  }
  const box = at as Record<string, unknown>;
  if (change.op === "set") box[last] = change.value;
  else if (!(last in box)) throw new Error(`nothing at ${change.pointer} to unset`);
  else delete box[last];
}

function shape(f: ModelRuleFinding): Finding {
  return { severity: f.severity, code: f.code, at: f.node !== undefined ? nodeAddress(f.node) : (f.path ?? "") };
}

async function verify(files: readonly EstateFile[], settings: Settings): Promise<Finding[]> {
  const { root, errors } = await loadEstate(files);
  if (root === undefined) throw new Error(`the estate does not load:\n${errors.map((e) => `${e.code}: ${e.message}`).join("\n")}`);
  return [...placementFindings(root), ...settingsFindings(root, settings)].map(shape);
}

describe("Quillhaven setups: settings", () => {
  test("the delivery provider registers the settings rule, so meta verify runs it", async () => {
    const { root } = await loadEstate(estateFiles());
    expect(modelRulesOf(root!).map((r) => [r.providerId, r.rule.id])).toContainEqual([DELIVERY_PROVIDER_ID, "settings"]);
  });

  test("the setups are the design's three settings files, as the sdk's settings tests read them", () => {
    const sdk = join(import.meta.dir, "../../../../server/typescript/packages/sdk/test/fixtures/settings");
    for (const s of SETUP_NAMES) expect(settingsText(s)).toBe(readFileSync(join(sdk, `setup-${s}.settings.json`), "utf8"));
  });

  test("without settings the rule says nothing", async () => {
    const { root } = await loadEstate(estateFiles());
    expect(settingsFindings(root!, undefined)).toEqual([]);
  });

  test("each setup passes the unchanged estate with the advisories expected.json pins", async () => {
    const got: Record<string, Finding[]> = {};
    for (const s of SETUP_NAMES) got[s] = await verify(estateFiles(), await settingsFrom(JSON.parse(settingsText(s))));
    const text = JSON.stringify(got, null, 2) + "\n";
    if (UPDATE) {
      writeFileSync(EXPECTED_JSON, text);
      return;
    }
    for (const s of SETUP_NAMES) expect(got[s]!.filter((f) => f.severity === "error")).toEqual([]);
    expect(text).toBe(readFileSync(EXPECTED_JSON, "utf8"));
  });

  const cases = (JSON.parse(readFileSync(join(SETUPS, "cases.json"), "utf8")) as { cases: Case[] }).cases;
  test("every case changes a file the estate holds and names a setup", () => {
    const ids = new Set(estateFiles().map((f) => f.id));
    for (const c of cases) {
      for (const ch of c.changes ?? []) expect(ids.has(ch.file)).toBe(true);
      expect(Object.keys(c.expect).length).toBeGreaterThan(0);
      for (const s of Object.keys(c.expect)) expect(SETUP_NAMES as readonly string[]).toContain(s);
    }
  });

  for (const c of cases) {
    for (const [s, want] of Object.entries(c.expect) as [SetupName, readonly Finding[]][]) {
      test(`${c.name} (setup ${s.toUpperCase()})`, async () => {
        const doc = JSON.parse(settingsText(s)) as Record<string, unknown>;
        for (const ch of c.settings ?? []) applySettings(doc, ch);
        const got = await verify(changed(c.changes ?? []), await settingsFrom(doc));
        if (c.expectError !== undefined && want.some((f) => f.code === c.expectError)) expect(got.map((f) => f.code)).toContain(c.expectError);
        expect(got).toEqual([...want]);
      });
    }
  }
});

describe("ERR_SECRET_VALUE_IN_SETTINGS with object.settings (@secret)", () => {
  test("a plain value for a @secret setting fails; a { key } reference or non-secret setting passes", async () => {
    const { MetaDataLoader, InMemoryStringSource, composeRegistry, coreProviders } = await import("@metaobjectsdev/metadata");
    const { configProvider } = await import("../../../config/typescript/src/index.js");
    const { provider: deliveryProvider, ERR_SECRET_VALUE_IN_SETTINGS } = await import("../src/index.js");

    const modelYaml = `
metadata:
  package: acme
  children:
    - organization.company: { name: Acme }
    - location.jurisdiction:
        name: US
        countries: [US]
        children:
          - location.region: { name: UsEast }
    - environment.stage:
        name: Production
        owner: Acme
        purpose: production
    - system.software:
        name: Shop
        owner: Acme
        children:
          - app.service: { name: api }
    - deployment.system:
        name: shop-prod
        system: Shop
        environment: Production
        locations: [US.UsEast]
    - object.settings:
        name: Stripe
        children:
          - field.string: { name: apiKey, secret: true }
          - field.string: { name: webhookSecret, secret: true, envName: STRIPE_HOOK_SECRET }
          - field.string: { name: mode }
`;
    const registry = composeRegistry([...coreProviders, configProvider, deliveryProvider]);
    const res = await new MetaDataLoader({ registry, strict: true }).load([
      new InMemoryStringSource(modelYaml, { id: "meta.acme.yaml", format: "yaml" }),
    ]);
    expect(res.errors).toEqual([]);

    const baseDoc = {
      platforms: { docker: { emitter: "compose" } },
      targets: { prod: { platform: "docker", country: "US" } },
      placement: [{ location: "US.UsEast", target: "prod" }],
      secrets: { stores: { vault: { product: "openbao" } }, generated: { docker: "vault" }, adopted: "vault" },
    };

    const bad = await settingsFrom({
      ...baseDoc,
      environments: {
        Production: {
          variables: {
            "acme::Shop.api": {
              STRIPE_API_KEY: "sk_live_plaintext",
              STRIPE_HOOK_SECRET: "whsec_plaintext",
              STRIPE_MODE: "live",
            },
          },
        },
      },
    });
    const badFindings = settingsFindings(res.root, bad);
    expect(badFindings.map((f) => [f.severity, f.code, f.path])).toEqual([
      ["error", ERR_SECRET_VALUE_IN_SETTINGS, "/environments/Production/variables/acme::Shop.api/STRIPE_API_KEY"],
      ["error", ERR_SECRET_VALUE_IN_SETTINGS, "/environments/Production/variables/acme::Shop.api/STRIPE_HOOK_SECRET"],
    ]);

    const clean = await settingsFrom({
      ...baseDoc,
      environments: {
        Production: {
          variables: {
            "acme::Shop.api": {
              STRIPE_API_KEY: { key: "ACME_STRIPE_API_KEY" },
              STRIPE_HOOK_SECRET: { key: "ACME_STRIPE_HOOK_SECRET" },
              STRIPE_MODE: "live",
            },
          },
        },
      },
    });
    expect(settingsFindings(res.root, clean)).toEqual([]);
  });
});

describe("settings homes and unread-key detection", () => {
  test("overrides setup passes settings rules with no errors and paths is not read as a jurisdiction", async () => {
    const { root } = await loadEstate(estateFiles());
    const s = await loadSettingsFile(join(SETUPS, "overrides", "settings.json"));
    const findings = settingsFindings(root!, s);
    expect(findings.filter((f) => f.severity === "error")).toEqual([]);
  });

  test("unknown keys in top-level apps, environments.<Env>.resources and environments.<Env>.paths raise ERR_SETTING_NAMES_NOTHING", async () => {
    const { root } = await loadEstate(estateFiles());
    const doc = JSON.parse(settingsText("c")) as Record<string, unknown>;
    doc["apps"] = { "quillhaven::parcels::Parcels.missingApp": { replicas: 1 } };
    const envs = doc["environments"] as Record<string, Record<string, unknown>>;
    envs["Production"]!["resources"] = { "quillhaven::parcels::Parcels.missingRes": { name: "x" } };
    envs["Production"]!["paths"] = { "quillhaven::parcels::Parcels.missingPathApp": ["/api/*"] };
    const findings = settingsFindings(root!, await settingsFrom(doc));
    const namesNothing = findings.filter((f) => f.code === ERR_SETTING_NAMES_NOTHING).map((f) => f.path);
    expect(namesNothing).toEqual([
      "/environments/Production/resources/quillhaven::parcels::Parcels.missingRes",
      "/environments/Production/paths/quillhaven::parcels::Parcels.missingPathApp",
      "/apps/quillhaven::parcels::Parcels.missingApp",
    ]);
  });

  test("WARN_SETTING_UNREAD reports the file, the key and the nearest known key when no installed generator reads it", async () => {
    const { root } = await loadEstate(estateFiles());
    const composeKeys: SettingsKeys = {
      emitter: "compose",
      target: ["host"],
      app: ["replicas", "tag", "digest", "requireReleaseTag", "requireImageDigest", "consumerGroup"],
      resource: ["product", "version", "name", "provision", "backupSchedule", "backupDays"],
      stores: { "env-file": ["path"] },
    };
    const base = JSON.parse(settingsText("c")) as Record<string, unknown>;
    delete (base["platforms"] as Record<string, Record<string, unknown>>)["docker"]!["schedule"];
    delete (base["platforms"] as Record<string, Record<string, unknown>>)["docker"]!["traffic"];
    const baseFile = join(scratch, "unread-base.json");
    await writeFile(baseFile, JSON.stringify(base, null, 2));
    const projectFile = join(scratch, "unread-project.json");
    await writeFile(
      projectFile,
      JSON.stringify(
        {
          extends: "./unread-base.json",
          targets: { laptop: { hosts: "local" } },
          apps: { "quillhaven::parcels::Parcels.api": { replica: 2 } },
          environments: {
            Production: {
              resources: { "quillhaven::ledger::Ledger.db": { provisioned: "existing" } },
            },
          },
        },
        null,
        2,
      ),
    );
    const s = await loadSettingsFile(projectFile);
    const unread = settingsFindings(root!, s, [composeKeys]).filter((f) => f.code === WARN_SETTING_UNREAD);
    expect(unread.map((f) => f.path)).toEqual([
      "/targets/laptop/hosts",
      "/apps/quillhaven::parcels::Parcels.api/replica",
      "/environments/Production/resources/quillhaven::ledger::Ledger.db/provisioned",
    ]);
    for (const f of unread) expect(f.message).toContain(projectFile);
    expect(unread[0]!.message).toContain('nearest known key: "host"');
    expect(unread[1]!.message).toContain('nearest known key: "replicas"');
    expect(unread[2]!.message).toContain('nearest known key: "provision"');

    // Clean settings with declared keys produce zero unread findings.
    const clean = await loadSettingsFile(baseFile);
    expect(settingsFindings(root!, clean, [composeKeys]).filter((f) => f.code === WARN_SETTING_UNREAD)).toEqual([]);
  });
});

describe("environments.<Env>.settings and app @settings rules", () => {
  test("validates types, validators, cross-field validators, abstract keys, required settings, clashes, and adopted store", async () => {
    const { MetaDataLoader, InMemoryStringSource, composeRegistry, coreProviders } = await import("@metaobjectsdev/metadata");
    const { configProvider } = await import("@metaobjectsdev/pack-config");
    const { provider: deliveryProvider } = await import("../src/index.js");

    const modelYaml = `
metadata:
  package: acme
  children:
    - organization.company: { name: Acme }
    - location.jurisdiction:
        name: US
        countries: [US]
        children:
          - location.region: { name: UsEast }
    - environment.stage: { name: Production, owner: Acme, purpose: production }
    - environment.stage: { name: Staging, owner: Acme, purpose: staging }
    - object.settings:
        name: BaseCfg
        abstract: true
        children:
          - field.string: { name: tenantId, required: true }
    - object.settings:
        name: ShopCfg
        extends: BaseCfg
        children:
          - field.int:
              name: minWorkers
              default: 2
              children:
                - validator.numeric: { name: pos, min: 1 }
          - field.int: { name: maxWorkers, default: 8 }
          - field.string: { name: signingKey, required: true, secret: true }
          - validator.comparison: { name: bounds, left: minWorkers, op: lte, right: maxWorkers }
    - system.software:
        name: Shop
        owner: Acme
        children:
          - app.service: { name: api, settings: [ShopCfg] }
    - deployment.system: { name: shop-prod, system: Shop, environment: Production, locations: [US.UsEast] }
    - deployment.system: { name: shop-stg, system: Shop, environment: Staging, locations: [US.UsEast] }
`;
    const registry = composeRegistry([...coreProviders, configProvider, deliveryProvider]);
    const res = await new MetaDataLoader({ registry, strict: true }).load([
      new InMemoryStringSource(modelYaml, { id: "meta.acme.yaml", format: "yaml" }),
    ]);
    expect(res.errors).toEqual([]);

    const baseDoc = {
      platforms: { docker: { emitter: "compose" } },
      targets: { prod: { platform: "docker", country: "US" } },
      placement: [{ location: "US.UsEast", target: "prod" }],
      secrets: { stores: { vault: { product: "openbao" } }, generated: { docker: "vault" }, adopted: "vault" },
    };

    // Valid across both environments.
    const clean = await settingsFrom({
      ...baseDoc,
      environments: {
        Production: { settings: { "acme::ShopCfg.tenantId": "prod-1", "acme::ShopCfg.minWorkers": 4, "acme::ShopCfg.maxWorkers": 16 } },
        Staging: { settings: { "acme::ShopCfg.tenantId": "stg-1" } },
      },
    });
    expect(settingsFindings(res.root, clean)).toEqual([]);

    // Abstract group key, wrong type, validator breach, cross-field breach, plain secret, missing required in Staging.
    const bad = await settingsFrom({
      ...baseDoc,
      environments: {
        Production: {
          settings: {
            "acme::BaseCfg.tenantId": "nope",
            "acme::ShopCfg.tenantId": 42,
            "acme::ShopCfg.minWorkers": 0,
            "acme::ShopCfg.maxWorkers": -5,
            "acme::ShopCfg.signingKey": "plaintext",
          },
        },
        Staging: {},
      },
    });
    const findings = settingsFindings(res.root, bad);
    const codesAndPaths = findings.map((f) => [f.code, f.path]);
    expect(codesAndPaths).toContainEqual([ERR_SETTING_NAMES_NOTHING, "/environments/Production/settings/acme::BaseCfg.tenantId"]);
    expect(codesAndPaths).toContainEqual([ERR_SETTING_INVALID_VALUE, "/environments/Production/settings/acme::ShopCfg.tenantId"]);
    expect(codesAndPaths).toContainEqual([ERR_SETTING_INVALID_VALUE, "/environments/Production/settings/acme::ShopCfg.minWorkers"]);
    expect(codesAndPaths).toContainEqual([ERR_SETTING_INVALID_VALUE, "/environments/Production/settings"]);
    expect(codesAndPaths).toContainEqual([ERR_SECRET_VALUE_IN_SETTINGS, "/environments/Production/settings/acme::ShopCfg.signingKey"]);
    expect(codesAndPaths).toContainEqual([ERR_SETTING_REQUIRED, "/environments/Staging/settings/acme::ShopCfg.tenantId"]);
    const reqFinding = findings.find((f) => f.code === ERR_SETTING_REQUIRED)!;
    expect(reqFinding.message).toContain('environments.Staging.settings["acme::ShopCfg.tenantId"]');

    // Per-app override in variables.<app> with wrong type is also validated.
    const badOverride = await settingsFrom({
      ...baseDoc,
      environments: {
        Production: {
          settings: { "acme::ShopCfg.tenantId": "prod-1" },
          variables: { "acme::Shop.api": { SHOP_CFG_MIN_WORKERS: 0 } },
        },
        Staging: { settings: { "acme::ShopCfg.tenantId": "stg-1" } },
      },
    });
    expect(settingsFindings(res.root, badOverride).map((f) => [f.code, f.path])).toEqual([
      [ERR_SETTING_INVALID_VALUE, "/environments/Production/variables/acme::Shop.api/SHOP_CFG_MIN_WORKERS"],
    ]);

    // Cross-field validators see the app's own override.
    const crossOverride = await settingsFrom({
      ...baseDoc,
      environments: {
        Production: {
          settings: { "acme::ShopCfg.tenantId": "prod-1" },
          variables: { "acme::Shop.api": { SHOP_CFG_MIN_WORKERS: 20 } },
        },
        Staging: { settings: { "acme::ShopCfg.tenantId": "stg-1" } },
      },
    });
    expect(settingsFindings(res.root, crossOverride).map((f) => [f.code, f.path])).toEqual([
      [ERR_SETTING_INVALID_VALUE, "/environments/Production/variables/acme::Shop.api"],
    ]);

    // Missing adopted store when a deployed app has a @secret setting.
    const noAdopted = await settingsFrom({
      ...baseDoc,
      secrets: { stores: { vault: { product: "openbao" } }, generated: { docker: "vault" } },
      environments: {
        Production: { settings: { "acme::ShopCfg.tenantId": "prod-1" } },
        Staging: { settings: { "acme::ShopCfg.tenantId": "stg-1" } },
      },
    });
    expect(settingsFindings(res.root, noAdopted).map((f) => f.code)).toEqual([ERR_SECRET_STORE_UNSET]);

    // Two sources giving one variable name on an app -> ERR_NAMES_CLASH.
    const clashYaml = modelYaml.replace(
      "          - field.int: { name: maxWorkers, default: 8 }",
      "          - field.int: { name: maxWorkers, default: 8 }\n          - field.string: { name: dup, envName: SHOP_CFG_TENANT_ID }",
    );
    const clashRes = await new MetaDataLoader({ registry, strict: true }).load([
      new InMemoryStringSource(clashYaml, { id: "meta.clash.yaml", format: "yaml" }),
    ]);
    expect(clashRes.errors).toEqual([]);
    expect(settingsFindings(clashRes.root, clean).map((f) => f.code)).toContain(ERR_NAMES_CLASH);
  });

  test("cross-field rules involving @secret fields do not report unprovable errors in either direction, while provable violations and per-app atLeastOne overrides work", async () => {
    const { MetaDataLoader, InMemoryStringSource, composeRegistry, coreProviders } = await import("@metaobjectsdev/metadata");
    const { configProvider } = await import("@metaobjectsdev/pack-config");
    const { provider: deliveryProvider } = await import("../src/index.js");

    const modelYaml = `
metadata:
  package: acme
  children:
    - organization.company: { name: Acme }
    - location.jurisdiction:
        name: US
        countries: [US]
        children:
          - location.region: { name: UsEast }
    - environment.stage: { name: Production, owner: Acme, purpose: production }
    - object.settings:
        name: MapsCfg
        children:
          - field.string: { name: provider, default: none }
          - field.string: { name: apiKey, secret: true }
          - field.string: { name: backupKey, secret: true }
          - field.string: { name: endpoint }
          - field.string: { name: plainAuthA }
          - field.string: { name: plainAuthB }
          - field.string: { name: fallbackHost }
          - field.string: { name: fallbackUrl }
          - validator.presentIff: { name: secretForMaps, field: apiKey, when: provider, equals: maps }
          - validator.presentIff: { name: endpointForMaps, field: endpoint, when: provider, equals: maps }
          - validator.requiredWhen: { name: reqSecretForMaps, field: backupKey, when: provider, equals: maps }
          - validator.exactlyOne: { name: twoSecrets, fields: [apiKey, backupKey] }
          - validator.exactlyOne: { name: mixedAuth, fields: [apiKey, plainAuthA, plainAuthB] }
          - validator.atLeastOne: { name: someFallback, fields: [fallbackHost, fallbackUrl] }
          - validator.atLeastOne: { name: secretOrPlain, fields: [apiKey, plainAuthA] }
    - system.software:
        name: Maps
        owner: Acme
        children:
          - app.service: { name: api, settings: [MapsCfg] }
    - deployment.system: { name: maps-prod, system: Maps, environment: Production, locations: [US.UsEast] }
`;
    const registry = composeRegistry([...coreProviders, configProvider, deliveryProvider]);
    const res = await new MetaDataLoader({ registry, strict: true }).load([
      new InMemoryStringSource(modelYaml, { id: "meta.maps.yaml", format: "yaml" }),
    ]);
    expect(res.errors).toEqual([]);

    const baseDoc = {
      platforms: { docker: { emitter: "compose" } },
      targets: { prod: { platform: "docker", country: "US" } },
      placement: [{ location: "US.UsEast", target: "prod" }],
      secrets: { stores: { vault: { product: "openbao" } }, generated: { docker: "vault" }, adopted: "vault" },
    };

    // Direction 1 (secret could be unset): provider=none must NOT refuse presentIff(apiKey) or
    // exactlyOne([apiKey, backupKey]) or exactlyOne([apiKey, plainAuthA, plainAuthB]) with plainAuthA set.
    // Also proves per-app override in variables.<app> satisfies atLeastOne(someFallback).
    const providerNone = await settingsFrom({
      ...baseDoc,
      environments: {
        Production: {
          settings: { "acme::MapsCfg.provider": "none", "acme::MapsCfg.plainAuthA": "tok" },
          variables: { "acme::Maps.api": { MAPS_CFG_FALLBACK_HOST: "fallback.example" } },
        },
      },
    });
    expect(settingsFindings(res.root, providerNone)).toEqual([]);

    // Direction 2 (secret could be set): provider=maps must NOT refuse presentIff(apiKey),
    // requiredWhen(backupKey), exactlyOne([apiKey, plainAuthA, plainAuthB]) with no plain set,
    // or atLeastOne([apiKey, plainAuthA]) with no plain set.
    const providerMaps = await settingsFrom({
      ...baseDoc,
      environments: {
        Production: {
          settings: {
            "acme::MapsCfg.provider": "maps",
            "acme::MapsCfg.endpoint": "https://maps.example",
            "acme::MapsCfg.fallbackUrl": "https://fallback.example",
          },
        },
      },
    });
    expect(settingsFindings(res.root, providerMaps)).toEqual([]);

    // Provable violations still fail:
    // - non-secret endpoint set when provider=none (presentIff)
    // - both plainAuthA and plainAuthB set in exactlyOne([apiKey, plainAuthA, plainAuthB])
    // - neither fallbackHost nor fallbackUrl set in atLeastOne([fallbackHost, fallbackUrl])
    const provablyBad = await settingsFrom({
      ...baseDoc,
      environments: {
        Production: {
          settings: {
            "acme::MapsCfg.provider": "none",
            "acme::MapsCfg.endpoint": "https://maps.example",
            "acme::MapsCfg.plainAuthA": "a",
            "acme::MapsCfg.plainAuthB": "b",
          },
        },
      },
    });
    const badMessages = settingsFindings(res.root, provablyBad).map((f) => f.message).join("\n");
    expect(badMessages).toContain('validator.presentIff "endpointForMaps"');
    expect(badMessages).toContain('validator.exactlyOne "mixedAuth"');
    expect(badMessages).toContain('validator.atLeastOne "someFallback"');
    expect(badMessages).not.toContain("secretForMaps");
    expect(badMessages).not.toContain("twoSecrets");

    // Non-secret presentIff missing when provider=maps still fails too.
    const missingEndpoint = await settingsFrom({
      ...baseDoc,
      environments: {
        Production: {
          settings: {
            "acme::MapsCfg.provider": "maps",
            "acme::MapsCfg.fallbackHost": "fallback.example",
          },
        },
      },
    });
    expect(settingsFindings(res.root, missingEndpoint).map((f) => f.message).join("\n")).toContain(
      'validator.presentIff "endpointForMaps"',
    );
  });
});
