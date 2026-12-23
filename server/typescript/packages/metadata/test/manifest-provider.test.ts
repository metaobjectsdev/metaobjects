// providerFromManifest (ADR-0071): a model in a vocabulary whose provider code is not
// installed loads with the ordinary loader, strict, and writes out byte for byte.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  InMemoryStringSource,
  MANIFEST_PROVIDER_ID,
  MetaData,
  MetaDataLoader,
  MetaField,
  MetaIdentity,
  applyProviderDefinition,
  buildRegistryManifest,
  canonicalSerialize,
  composeRegistry,
  coreProviders,
  emitRegistryManifest,
  providerFromManifest,
  type FactoryMap,
  type MetaDataTypeProvider,
  type ProviderDefinition,
  type RegistryManifest,
  type TypeRegistry,
} from "../src/index.js";

// --- the sender: a project with its own provider --------------------------------------

const attr = (name: string, subType: string | undefined, more: object = {}) => ({
  type: "attr",
  name,
  ...(subType !== undefined ? { subType } : {}),
  min: 0,
  max: 1,
  description: `The ${name}.`,
  ...more,
});
const child = (type: string, subType: string | string[] = "*", more: object = {}) => ({
  type,
  subType,
  name: "*",
  min: 0,
  max: null,
  ...more,
});

const ACME: ProviderDefinition = {
  provider: "acme-vocabulary",
  types: [
    { type: "*", subType: "*", description: "Common.", children: [attr("costCentre", "string")] },
    {
      type: "policy",
      subType: "retention",
      description: "How long records are kept.",
      rules: "One per record class.",
      example: "policy.retention",
      whenToUse: "When the law sets a period.",
      children: [
        attr("days", "int", { min: 1, allowedValues: [30, 90] }),
        attr("ratio", "double", { allowedValues: [0.5, 1.5] }),
        attr("legalHold", "boolean", { allowedValues: [true] }),
        attr("regions", "string", { isArray: true, allowedValues: ["EU", "US"] }),
        attr("level", undefined, { allowedValues: ["high", 3] }),
        attr("extra", "properties"),
        attr("covers", "string", { ref: { targetType: "object" } }),
        attr("place", "point"),
        child("policy", "step", { min: 1, max: 2 }),
      ],
    },
    { type: "policy", subType: "step", description: "One step.", parents: ["policy.retention"] },
    { type: "attr", subType: "point", description: "A place on a map." },
    { type: "field", subType: "money", extendsBase: true, description: "Money.", children: [attr("unit", "string", { min: 1 })] },
    { type: "layout", subType: "picker", description: "A picker.", children: [attr("displayField", "string", { min: 1 })] },
    { type: "identity", subType: "natural", description: "A business key.", children: [attr("fields", "string", { isArray: true, min: 1 })] },
    { type: "validator", subType: "iban", description: "An IBAN." },
    { type: "view", subType: "map", description: "A map." },
    { type: "source", subType: "queue", extendsBase: true, description: "A queue.", children: [attr("topic", "string")] },
  ],
  extends: [
    { type: "field", subType: "string", children: [attr("searchable", "boolean"), attr("labels", "string", { isArray: true })] },
    { type: "object", subType: "entity", children: [child("policy"), child("identity", "natural"), child("view", "map")] },
    { type: "metadata", subType: "root", children: [child("policy", "retention")] },
  ],
};

class AcmeNode extends MetaData {}
class AcmeField extends MetaField {}

const acmeProvider: MetaDataTypeProvider = {
  id: ACME.provider,
  dependencies: ["metaobjects-core-types"],
  registerTypes(registry) {
    const factories: FactoryMap = {};
    for (const t of ACME.types ?? []) {
      const known = registry.find(t.type, "base")?.factory;
      factories[`${t.type}.${t.subType}`] =
        t.type === "field"
          ? (id, name) => new AcmeField(id, name)
          : t.type === "identity"
            ? (id, name) => new MetaIdentity(id, name)
            : (known ?? ((id, name) => new AcmeNode(id, name)));
    }
    applyProviderDefinition(registry, ACME, factories);
    // A rule only a provider written in code can make: any attribute, as a child.
    registry.extend("policy", "step", {
      childRules: [{ childType: "attr", childSubType: "*", childName: "*" }],
    });
  },
};

const MODEL = JSON.stringify({
  "metadata.root": {
    package: "acme::shop",
    children: [
      {
        "policy.retention": {
          name: "seven",
          "@days": 90,
          "@ratio": 1.5,
          "@legalHold": true,
          "@regions": ["EU", "US"],
          "@level": 3,
          "@extra": { owner: "legal", rank: 2 },
          "@covers": "Order",
          "@place": "51.9,4.4",
          "@costCentre": "C-1",
          children: [{ "policy.step": { name: "erase", "@title": "Erase" } }],
        },
      },
      { "field.money": { name: "amount", abstract: true, "@unit": "cent" } },
      {
        "object.entity": {
          name: "Order",
          "@costCentre": "C-2",
          children: [
            { "source.rdb": { "@table": "orders" } },
            { "source.queue": { name: "feed", "@topic": "orders" } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "code", "@searchable": true, "@labels": ["a", "b"], children: [{ "validator.iban": {} }] } },
            { "field.money": { name: "total", extends: "amount", "@required": true } },
            { "identity.primary": { "@fields": ["id"], "@generation": "increment" } },
            { "identity.natural": { name: "byCode", "@fields": ["code"] } },
            { "layout.picker": { name: "pick", "@displayField": "code" } },
            { "view.map": { name: "where" } },
            { "policy.retention": { name: "own", "@days": 30, "@level": "high", children: [{ "policy.step": { name: "s1" } }] } },
          ],
        },
      },
    ],
  },
});

const scratch = mkdtempSync(join(process.env["DEV_SCRATCH"] ?? tmpdir(), "manifest-provider-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

async function load(registry: TypeRegistry, model: string) {
  return new MetaDataLoader({ registry, strict: true }).load([new InMemoryStringSource(model, { id: "model.json" })]);
}

const senderRegistry = (): TypeRegistry => composeRegistry([...coreProviders, acmeProvider], { validate: true });
/** The manifest as a file carries it: through JSON, so nothing of the sender's objects survives. */
const carried = (registry: TypeRegistry = senderRegistry()): RegistryManifest =>
  JSON.parse(emitRegistryManifest(registry)) as RegistryManifest;
const readerRegistry = (manifest: RegistryManifest = carried()): TypeRegistry =>
  composeRegistry([...coreProviders, providerFromManifest(manifest)], { validate: true });

async function senderCanonical(): Promise<string> {
  const { root, errors } = await load(senderRegistry(), MODEL);
  expect(errors.map((e) => e.message)).toEqual([]);
  return canonicalSerialize(root);
}

const errorCodes = (errors: readonly unknown[]): unknown[] => errors.map((e) => (e as { code?: string }).code);
const entity = (children: object[], attrs: object = {}): string =>
  JSON.stringify({ "metadata.root": { package: "p", children: [{ "object.entity": { name: "E", ...attrs, children } }] } });

// --------------------------------------------------------------------------------------

describe("providerFromManifest", () => {
  test("without it the model does not load: the types are unknown", async () => {
    const { errors } = await load(composeRegistry(coreProviders), await senderCanonical());
    expect(errorCodes(errors)).toContain("ERR_UNKNOWN_TYPE");
  });

  test("a second process that has only the manifest loads the model, skips no node, and writes the same bytes", async () => {
    const canonical = await senderCanonical();
    const manifestPath = join(scratch, "manifest.json");
    const modelPath = join(scratch, "model.json");
    writeFileSync(manifestPath, emitRegistryManifest(senderRegistry()));
    writeFileSync(modelPath, canonical);

    const child = Bun.spawnSync([
      process.execPath,
      join(import.meta.dir, "support/load-with-manifest.ts"),
      manifestPath,
      modelPath,
    ]);
    expect(child.stderr.toString()).toBe("");
    const result = JSON.parse(child.stdout.toString()) as { errors: string[]; warnings: unknown[]; canonical: string };
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.canonical).toBe(canonical);
  });

  test("the reader's vocabulary for the new types equals the sender's", () => {
    const sent = carried();
    const read = buildRegistryManifest(readerRegistry(sent));
    expect(read.types.map((t) => `${t.type}.${t.subType}`)).toEqual(sent.types.map((t) => `${t.type}.${t.subType}`));
    const row = (m: RegistryManifest, key: string) => m.types.find((t) => `${t.type}.${t.subType}` === key);
    for (const key of ["policy.step", "attr.point", "field.money", "layout.picker", "identity.natural", "source.queue"]) {
      expect(row(read, key)).toEqual(row(sent, key)!);
    }
    expect(read.commonAttrs).toEqual(sent.commonAttrs);
    expect(read.defaultSubTypes).toEqual(sent.defaultSubTypes);
  });

  test("strict loading stays strict: the carried rules are enforced, and an unknown word is refused", async () => {
    const id = { "field.long": { name: "id" } };
    const policy = (attrs: object) => ({ "policy.retention": { name: "p", ...attrs, children: [{ "policy.step": { name: "s" } }] } });
    const codes = async (children: object[], attrs?: object) => errorCodes((await load(readerRegistry(), entity(children, attrs))).errors);

    expect(await codes([id, policy({ "@days": 30 })])).toEqual([]);
    expect(await codes([id, policy({ "@days": 31 })])).toEqual(["ERR_BAD_ATTR_VALUE"]);
    expect(await codes([id, policy({})])).toEqual(["ERR_MISSING_REQUIRED_ATTR"]);
    expect(await codes([id, policy({ "@days": 30, "@nope": 1 })])).toEqual(["ERR_UNKNOWN_ATTR"]);
    expect(await codes([id], { "@nope": 1 })).toEqual(["ERR_UNKNOWN_ATTR"]);
    expect(await codes([id, { "policy.other": { name: "x" } }])).toEqual(["ERR_UNKNOWN_SUBTYPE"]);
    expect(await codes([id, { "policy.step": { name: "s", children: [policy({ "@days": 30 })] } }])).toEqual(["ERR_CHILD_NOT_ALLOWED"]);
  });

  test("the reader's own definition wins for a type both know, and gains only what it lacks", () => {
    const manifest = carried();
    const string = manifest.types.find((t) => t.type === "field" && t.subType === "string")!;
    string.description = "Another meaning.";
    const maxLength = string.attrs.find((a) => a.name === "maxLength")!;
    maxLength.valueType = "string";
    maxLength.required = true;
    string.attrs.find((a) => a.name === "searchable")!.required = true;

    const own = composeRegistry(coreProviders).find("field", "string")!;
    const read = readerRegistry(manifest);
    const def = read.find("field", "string")!;
    expect(def.description).toBe(own.description);
    expect(def.attributes.slice(0, own.attributes.length)).toEqual(own.attributes);
    const added = def.attributes.slice(own.attributes.length);
    expect(added.map((a) => [a.name, a.required])).toEqual([["labels", false], ["searchable", false]]);
    expect(read.attrOwner("field", "string", "searchable")).toBe(MANIFEST_PROVIDER_ID);
  });

  test("a required attribute new on a known base is optional there and on a new subtype", () => {
    const manifest = carried();
    for (const key of ["field.base", "field.money"]) {
      manifest.types
        .find((t) => `${t.type}.${t.subType}` === key)!
        .attrs.push({ name: "owner", valueType: "string", isArray: false, required: true, description: "The owner." });
    }
    const read = readerRegistry(manifest);
    for (const subType of ["base", "money"]) {
      expect(read.attrsOf("field", subType).find((a) => a.name === "owner")?.required).toBe(false);
    }
  });

  test("the manifest of the reader's own build adds nothing", () => {
    const own = composeRegistry(coreProviders);
    expect(emitRegistryManifest(readerRegistry(carried(own)))).toBe(emitRegistryManifest(own));
  });

  test("the default registry is unchanged afterwards", async () => {
    const before = emitRegistryManifest(composeRegistry(coreProviders));
    readerRegistry();
    expect(emitRegistryManifest(composeRegistry(coreProviders))).toBe(before);
    const { errors } = await new MetaDataLoader({ strict: true }).load([
      new InMemoryStringSource(entity([{ "field.money": { name: "m", "@unit": "cent" } }]), { id: "m.json" }),
    ]);
    expect(errorCodes(errors)).toContain("ERR_UNKNOWN_SUBTYPE");
  });

  test("a reader with its own provider composes with a manifest that uses the same names", async () => {
    // The reader has costCentre on one type, regions as a common attribute, and @unit on field.base.
    const local: MetaDataTypeProvider = {
      id: "reader-local",
      dependencies: ["metaobjects-core-types"],
      registerTypes(registry) {
        const string = (name: string) => ({ name, valueType: "string" as const, required: false, description: name });
        registry.extend("object", "entity", { attributes: [string("costCentre")] });
        registry.extend("field", "base", { attributes: [string("unit")] });
        registry.registerCommonAttrs([{ ...string("regions"), isArray: true }]);
      },
    };
    const registry = composeRegistry([...coreProviders, local, providerFromManifest(carried())], { validate: true });
    const canonical = await senderCanonical();
    const { root, errors } = await load(registry, canonical);
    expect(errors.map((e) => e.message)).toEqual([]);
    expect(canonicalSerialize(root)).toBe(canonical);
    expect(registry.attrOwner("object", "entity", "costCentre")).toBe("reader-local");
    expect(registry.attrOwner("field", "money", "unit")).toBe("reader-local");
  });
});
