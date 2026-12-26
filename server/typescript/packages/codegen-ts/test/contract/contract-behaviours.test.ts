// FR-022 — what the goldens hold but cannot explain: each behaviour the contract emitters promise,
// stated with a payload a validator takes or refuses, and with the generator options the corpus does
// not vary. The corpus proves the bytes hold. This file proves the bytes mean what the docs say.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { InMemoryStringSource, MetaDataLoader, type MetaObject } from "@metaobjectsdev/metadata";
import { buildOpenApiDocument } from "../../src/contract/build-openapi.js";
import { type ContractCase, contractCases, contractTree, loadCaseModel } from "../../scripts/gen-contract-conformance.js";
import { readTree } from "../../scripts/gen-cube-model-canonical.js";
import { DECIMAL_CANONICAL_PATTERN } from "../../src/contract/field-schema.js";
import { jsonSchemaFile, openApiFile, reportExport, routesFile } from "../../src/generators/index.js";
import { defineConfig, type Generator, runGen } from "../../src/index.js";
import { jsonSchemaFile as refJsonSchemaFile } from "../../src/reference/contract-schema.js";
import { openApiFile as refOpenApiFile } from "../../src/reference/openapi.js";
import { ajvOver, danglingRefs, type JsonDoc } from "./contract-validators.js";
import { makeScratchDir, removeTree } from "../../src/scratch-dir.js";
import { filterAllowlistRules } from "../../src/templates/filter-allowlist.js";
import { DEFAULT_MAX_NESTING, type FilterAllowlist, parseListQuery, parseListQueryString, searchFields } from "@metaobjectsdev/runtime-ts";

const CASES = new Map(contractCases().map((c) => [c.name, c]));

function corpusCase(name: string): ContractCase {
  const c = CASES.get(name);
  if (c === undefined) throw new Error(`no contract case '${name}'`);
  return c;
}

interface RunOptions {
  entityFilter?: string[];
  /** Named targets, each landing in a directory of its own beside the default one. */
  targets?: string[];
}

async function emit(c: ContractCase, generators: Generator[], run: RunOptions = {}): Promise<Map<string, string>> {
  const root = await loadCaseModel(c);
  const dir = makeScratchDir("contract-behaviour-");
  try {
    const outDir = join(dir, "out");
    await runGen({
      config: defineConfig({
        outDir,
        dialect: "postgres",
        dbImport: "./db",
        apiPrefix: "/api",
        generators,
        ...(run.targets !== undefined && { targets: Object.fromEntries(run.targets.map((t) => [t, { outDir: join(dir, t) }])) }),
      }),
      metadata: root,
      genStateDir: join(dir, ".gen-state"),
      ...(run.entityFilter !== undefined && { entityFilter: run.entityFilter }),
    });
    return readTree(outDir);
  } finally {
    removeTree(dir);
  }
}

function jsonAt(tree: ReadonlyMap<string, string>, path: string): JsonDoc {
  const content = tree.get(path);
  if (content === undefined) throw new Error(`${path} was not written; wrote ${[...tree.keys()].join(", ")}`);
  return JSON.parse(content) as JsonDoc;
}

/** A validator for one schema file of a tree, every other schema in the tree loaded for its `$ref`s. */
function validatorOf(tree: ReadonlyMap<string, string>, path: string): (value: unknown) => boolean {
  const schemas = [...tree].filter(([p]) => p.endsWith(".schema.json") && !p.endsWith(".strict.schema.json"));
  const ajv = ajvOver(schemas.map(([, content]) => JSON.parse(content) as JsonDoc));
  const validate = ajv.getSchema(jsonAt(tree, path)["$id"] as string);
  if (validate === undefined) throw new Error(`${path} did not compile`);
  return (value) => validate(value) as boolean;
}

/** Whether the document's report list takes `format`, and answers CSV. */
function reportExportOn(tree: ReadonlyMap<string, string>): boolean {
  const paths = jsonAt(tree, "openapi.json")["paths"] as Record<string, { get: { parameters: { name: string }[]; responses: Record<string, { content: JsonDoc }> } }>;
  const { get } = paths["/api/invoice_totals"]!;
  const format = get.parameters.some((p) => p.name === "format");
  expect("text/csv" in get.responses["200"]!.content).toBe(format);
  return format;
}

const ALL_FIELDS = "schemas/acme/contract/AllFields";
const ADDRESS = "schemas/acme/contract/Address";

function sampleRow(): Record<string, unknown> {
  return {
    id: "6f1c2b1e-0d7a-4d55-9c1e-0a4e8f1d2c3b",
    title: "A title", email: null, host: null, quantity: 3, views: null, ratio: null, score: null, amount: null,
    active: null, startsOn: null, startsAt: null, publishedAt: null, wallClock: null, priceCents: null, status: "draft",
    stage: null, homepage: null, looseLink: null, address: null, holdFor: null, shipTo: null, stops: null, tags: null,
    internalNote: null, issuedBy: null, syncedBy: null, createdAt: null, updatedAt: null,
  };
}

describe("a read answers what the wire setting says", () => {
  test("wire.decimals: string fixes the canonical string, and refuses a number", async () => {
    const tree = await contractTree(corpusCase("all-fields-wire-string-omit"));
    const valid = validatorOf(tree, `${ALL_FIELDS}.schema.json`);
    expect(valid({ ...sampleRow(), amount: "19.99" })).toBe(true);
    expect(valid({ ...sampleRow(), amount: 19.99 })).toBe(false);
    expect(valid({ ...sampleRow(), amount: "1e3" })).toBe(false);
  });

  test("the default takes either form, because each server language writes its own", async () => {
    const tree = await contractTree(corpusCase("all-fields"));
    const valid = validatorOf(tree, `${ALL_FIELDS}.schema.json`);
    expect(valid({ ...sampleRow(), amount: "19.99" })).toBe(true);
    expect(valid({ ...sampleRow(), amount: 19.99 })).toBe(true);
    expect(valid({ ...sampleRow(), amount: true })).toBe(false);
  });

  test("a decimal is accepted for a write as a string or a number, in every setting", async () => {
    for (const name of ["all-fields", "all-fields-wire-string-omit", "all-fields-wire-string-emit"]) {
      const tree = await contractTree(corpusCase(name));
      const amount = (jsonAt(tree, `${ALL_FIELDS}.create.schema.json`)["properties"] as Record<string, JsonDoc>)["amount"]!;
      expect(amount["type"], name).toEqual(["string", "number", "null"]);
    }
  });

  test("the canonical decimal pattern is the normalized form", () => {
    const canonical = new RegExp(DECIMAL_CANONICAL_PATTERN);
    for (const ok of ["0", "-1", "19.99", "0.5", "1000"]) expect(canonical.test(ok), ok).toBe(true);
    for (const bad of ["1e3", "+1", "1.", ".5", "01", "1.50"]) expect(canonical.test(bad), bad).toBe(false);
  });

  test("a report's decimal follows the setting, as an entity's does", async () => {
    const decimal = corpusCase("decimal");
    const ledger = "schemas/acme/ledger";
    const pinned = await contractTree({ ...decimal, wire: { decimals: "string" } });
    const native = await contractTree({ ...decimal, wire: { decimals: "native" } });
    const total = (tree: ReadonlyMap<string, string>, object: string): JsonDoc =>
      (jsonAt(tree, `${ledger}/${object}.schema.json`)["properties"] as Record<string, JsonDoc>)["total"]!;
    expect(total(pinned, "EntryTotals")).toEqual({ type: ["string", "null"], pattern: DECIMAL_CANONICAL_PATTERN });
    expect(total(native, "EntryTotals")["type"]).toEqual(["string", "number", "null"]);
    const inDocument = (jsonAt(pinned, "openapi.json")["components"] as { schemas: Record<string, { properties: Record<string, JsonDoc> }> }).schemas;
    expect(inDocument["EntryTotals"]!.properties["total"]).toEqual(total(pinned, "EntryTotals"));
    const strict = (jsonAt(pinned, `${ledger}/EntryTotals.strict.schema.json`)["properties"] as Record<string, JsonDoc>)["total"]!;
    expect(strict["type"]).toEqual(["string", "null"]);
  });

  test("nullMembers: omit leaves a null member out of a value object", async () => {
    const valid = validatorOf(await contractTree(corpusCase("all-fields-wire-string-omit")), `${ADDRESS}.schema.json`);
    expect(valid({ street: "1 Main" })).toBe(true);
    expect(valid({ street: "1 Main", unit: null })).toBe(false);
  });

  test("nullMembers: emit writes every member, null included", async () => {
    const valid = validatorOf(await contractTree(corpusCase("all-fields-wire-string-emit")), `${ADDRESS}.schema.json`);
    expect(valid({ street: "1 Main", unit: null, latitude: null })).toBe(true);
    expect(valid({ street: "1 Main" })).toBe(false);
  });

  test("the default takes either, because the language's serializer decides", async () => {
    const valid = validatorOf(await contractTree(corpusCase("all-fields")), `${ADDRESS}.schema.json`);
    expect(valid({ street: "1 Main" })).toBe(true);
    expect(valid({ street: "1 Main", unit: null })).toBe(true);
  });

  test("a top-level optional field is written null, whatever the setting", async () => {
    for (const name of ["all-fields", "all-fields-wire-string-omit", "all-fields-wire-string-emit"]) {
      const tree = await contractTree(corpusCase(name));
      const valid = validatorOf(tree, `${ALL_FIELDS}.schema.json`);
      const { email: _dropped, ...withoutEmail } = sampleRow();
      expect(valid(sampleRow()), name).toBe(true);
      expect(valid(withoutEmail), name).toBe(false);
    }
  });
});

describe("types the JSON Schema formats do not state", () => {
  test("a time has no offset, so it is a pattern", async () => {
    const valid = validatorOf(await contractTree(corpusCase("all-fields")), `${ALL_FIELDS}.schema.json`);
    expect(valid({ ...sampleRow(), startsAt: "09:30:00" })).toBe(true);
    expect(valid({ ...sampleRow(), startsAt: "09:30:00.250" })).toBe(true);
    expect(valid({ ...sampleRow(), startsAt: "9am" })).toBe(false);
  });

  test("with wire.durations iso, a duration is an ISO-8601 duration of weeks, days, hours, minutes and seconds — never a calendar span", async () => {
    const valid = validatorOf(await contractTree(corpusCase("all-fields-wire-string-omit")), `${ALL_FIELDS}.schema.json`);
    for (const ok of ["PT1H30M", "P1DT2H", "-PT1M30S", "PT0.5S", "PT0S", "P2W", "P1W1DT1H", "PT1.1234567890S"]) {
      expect(valid({ ...sampleRow(), holdFor: ok }), ok).toBe(true);
    }
    // ajv-formats' `duration` alone takes years and months; the pattern refuses them.
    for (const bad of ["P1M", "P1Y", "P1D1W", "1:30:00", "PT1.5H", "pt1h", "PT"]) {
      expect(valid({ ...sampleRow(), holdFor: bad }), bad).toBe(false);
    }
  });

  test("under the default, a duration is the serving language's own form, so any string", async () => {
    const valid = validatorOf(await contractTree(corpusCase("all-fields")), `${ALL_FIELDS}.schema.json`);
    for (const ok of ["PT1H30M", "01:30:00", "1.02:00:00"]) expect(valid({ ...sampleRow(), holdFor: ok }), ok).toBe(true);
    expect(valid({ ...sampleRow(), holdFor: 90 })).toBe(false);
  });

  test("a local timestamp has no offset, and a zoned one must", async () => {
    const valid = validatorOf(await contractTree(corpusCase("all-fields")), `${ALL_FIELDS}.schema.json`);
    expect(valid({ ...sampleRow(), wallClock: "2026-10-30T09:30:00" })).toBe(true);
    expect(valid({ ...sampleRow(), wallClock: "2026-10-30T09:30:00Z" })).toBe(false);
    expect(valid({ ...sampleRow(), publishedAt: "2026-10-30T09:30:00Z" })).toBe(true);
    expect(valid({ ...sampleRow(), publishedAt: "2026-10-30T09:30:00" })).toBe(false);
  });
});

describe("a write takes what a route takes", () => {
  test("a timestamp with no offset is read as UTC, on a write and nowhere else", async () => {
    const tree = await contractTree(corpusCase("all-fields"));
    const create = validatorOf(tree, `${ALL_FIELDS}.create.schema.json`);
    const required = { title: "A title", quantity: 1, status: "draft" };
    expect(create({ ...required, publishedAt: "2026-10-30T09:30:00" })).toBe(true);
    expect(create({ ...required, publishedAt: "2026-10-30T09:30:00Z" })).toBe(true);
    expect(create({ ...required, publishedAt: "2026-10-30T09:30:00+02:00" })).toBe(true);
    expect(create({ ...required, publishedAt: "next tuesday" })).toBe(false);
    expect(validatorOf(tree, `${ALL_FIELDS}.schema.json`)({ ...sampleRow(), publishedAt: "2026-10-30T09:30:00" })).toBe(false);
  });

  test("a report's list route takes format only when the project wires report-export", async () => {
    expect(reportExportOn(await contractTree(corpusCase("report")))).toBe(true);
    expect(reportExportOn(await emit(corpusCase("report"), [openApiFile({ title: "t", version: "1" })]))).toBe(false);
  });

  test("the document states format when report-export lands in another target", async () => {
    for (const factory of [openApiFile, refOpenApiFile]) {
      const tree = await emit(corpusCase("report"), [factory({ title: "t", version: "1" }), reportExport({ target: "api" })], { targets: ["api"] });
      expect(reportExportOn(tree)).toBe(true);
    }
  });
});

describe("the three shapes", () => {
  test("an update takes null for an optional field, and not for a required one", async () => {
    const valid = validatorOf(await contractTree(corpusCase("all-fields")), `${ALL_FIELDS}.update.schema.json`);
    expect(valid({})).toBe(true);
    expect(valid({ email: null })).toBe(true);
    expect(valid({ title: null })).toBe(false);
  });

  test("a create leaves an optional field out or takes null for it, and refuses null for a required one", async () => {
    const valid = validatorOf(await contractTree(corpusCase("all-fields")), `${ALL_FIELDS}.create.schema.json`);
    const title = "A title";
    const status = "draft";
    expect(valid({ title, quantity: 1, status })).toBe(true);
    expect(valid({ title, quantity: 1, status, email: null })).toBe(true);
    expect(valid({ title: null, quantity: 1, status })).toBe(false);
    expect(valid({ quantity: 1, status })).toBe(false);
  });

  test("validators hold on a write: length, pattern and range", async () => {
    const valid = validatorOf(await contractTree(corpusCase("all-fields")), `${ALL_FIELDS}.create.schema.json`);
    const status = "draft";
    expect(valid({ title: "Abcd", quantity: 1, status })).toBe(true);
    expect(valid({ title: "Ab", quantity: 1, status })).toBe(false);
    expect(valid({ title: "lowercase", quantity: 1, status })).toBe(false);
    expect(valid({ title: "A title", quantity: 1001, status })).toBe(false);
  });

  test("a credential is on no shape, and @formExclude is only on the read", async () => {
    const tree = await contractTree(corpusCase("secret-fields"));
    const keysOf = (path: string): string[] => Object.keys(jsonAt(tree, path)["properties"] as JsonDoc);
    const account = "schemas/acme/secrets/Account";
    expect(keysOf(`${account}.schema.json`)).toEqual(["id", "name", "tokenHash", "role"]);
    expect(keysOf(`${account}.create.schema.json`)).toEqual(["name"]);
    expect(keysOf(`${account}.update.schema.json`)).toEqual(["name"]);
    expect(tree.get("openapi.json")).not.toContain("pinHash");
  });

  test("a mark on one subtype's column holds on every subtype, as the routes hold it", async () => {
    const c = corpusCase("tph-shared-marks");
    const tree = await contractTree(c);
    const keysOf = (path: string): string[] => Object.keys(jsonAt(tree, path)["properties"] as JsonDoc);
    const coupon = "schemas/acme/auth/CouponAuth";
    const bridge = "schemas/acme/auth/BridgeAuth";
    const row = { id: 1, type: "Coupon", reference: "R-1", auditRef: "A-1" };
    expect(validatorOf(tree, `${coupon}.schema.json`)(row)).toBe(true);
    expect(keysOf(`${coupon}.schema.json`)).not.toContain("token");
    expect(keysOf(`${bridge}.schema.json`)).not.toContain("token");
    for (const shape of ["create", "update"]) {
      expect(keysOf(`${coupon}.${shape}.schema.json`)).toEqual(["reference"]);
      expect(keysOf(`${bridge}.${shape}.schema.json`)).toEqual(["reference"]);
    }

    const routes = [...(await emit(c, [routesFile()])).values()].join("\n");
    expect(routes).toContain(`hiddenColumns: ["token"]`);
    expect(routes).toContain(`writeDeniedColumns: ["token", "auditRef"]`);
  });

  test("a projection and a report read, and nothing writes them", async () => {
    const tree = await contractTree(corpusCase("projection"));
    const paths = [...tree.keys()];
    expect(paths.some((p) => p.endsWith(".create.schema.json") && p.includes("Summary"))).toBe(false);
    const doc = jsonAt(tree, "openapi.json");
    for (const [path, item] of Object.entries(doc["paths"] as Record<string, JsonDoc>)) {
      if (!path.includes("summar")) continue;
      expect(Object.keys(item).filter((verb) => verb !== "parameters"), path).toEqual(["get"]);
    }
  });
});

describe("what a project's run changes", () => {
  test("openapi writes the same bytes for a run narrowed to one entity", async () => {
    const c = corpusCase("m2m");
    const whole = await emit(c, [openApiFile({ title: "t", version: "1" })]);
    const root = await loadCaseModel(c);
    const first = root.objects()[0]!.name;
    const narrowed = await emit(c, [openApiFile({ title: "t", version: "1" })], { entityFilter: [first] });
    expect(narrowed.get("openapi.json")).toBe(whole.get("openapi.json")!);
  });

  for (const [label, factory] of [["jsonSchemaFile", jsonSchemaFile], ["the reference jsonSchemaFile", refJsonSchemaFile]] as const) {
    test(`${label} writes only the named entity's schema on a narrowed run`, async () => {
      const c = corpusCase("m2m");
      const whole = await emit(c, [factory()]);
      const named = (await loadCaseModel(c)).objects()[0]!.name;
      const narrowed = await emit(c, [factory()], { entityFilter: [named] });
      const ownFile = [...narrowed.keys()].filter((p) => p.endsWith(`/${named}.schema.json`));
      expect(ownFile.length).toBe(1);
      expect(narrowed.size).toBeLessThan(whole.size);
      for (const [path, content] of narrowed) expect(whole.get(path), path).toBe(content);
      const others = [...whole.keys()].filter((p) => p.endsWith(".schema.json") && !p.endsWith(`/${named}.schema.json`) && !narrowed.has(p));
      expect(others.length).toBeGreaterThan(0);
    });
  }

  test("a generator filter narrows the document, and keeps what a kept object references", async () => {
    const c = corpusCase("all-fields");
    const onlyAllFields = (o: MetaObject): boolean => o.name === "AllFields";
    const tree = await emit(c, [openApiFile({ title: "t", version: "1", filter: onlyAllFields })]);
    const doc = jsonAt(tree, "openapi.json");
    expect(Object.keys(doc["paths"] as JsonDoc)).toEqual(["/api/all_fields", "/api/all_fields/{id}"]);
    expect(Object.keys((doc["components"] as { schemas: JsonDoc }).schemas)).toContain("Address");
    expect(Object.keys((doc["components"] as { schemas: JsonDoc }).schemas)).not.toContain("Bag");
  });

  test("a filter that drops a traversal's target keeps the target's component", async () => {
    const tree = await emit(corpusCase("m2m"), [openApiFile({ title: "t", version: "1", filter: (o) => o.name === "Post" })]);
    const doc = jsonAt(tree, "openapi.json");
    expect(Object.keys(doc["paths"] as JsonDoc)).toContain("/api/posts/{id}/tags");
    expect(danglingRefs(doc)).toEqual([]);
  });

  test("a filter that keeps only a TPH base keeps each subtype's write shapes", async () => {
    const tree = await emit(corpusCase("tph"), [openApiFile({ title: "t", version: "1", filter: (o) => o.name === "Auth" })]);
    const doc = jsonAt(tree, "openapi.json");
    expect(Object.keys(doc["paths"] as JsonDoc).length).toBeGreaterThan(2);
    expect(danglingRefs(doc)).toEqual([]);
  });

  test("an optional member that is already nullable is not made nullable twice", async () => {
    const tree = await emit(corpusCase("nullable-members"), [jsonSchemaFile({ profile: "strict" })]);
    const reading = (jsonAt(tree, "schemas/acme/contract/SensorSummary.strict.schema.json")["properties"] as Record<string, { properties: Record<string, JsonDoc> }>)["reading"]!;
    expect(reading.properties["unit"]!["type"]).toEqual(["string", "null"]);
    expect(reading.properties["grade"]!["type"]).toEqual(["string", "null"]);
    expect(reading.properties["grade"]!["enum"]).toEqual(["LOW", "HIGH", null]);
    expect(reading.properties["place"]!["type"]).toEqual(["object", "null"]);
  });

  test("a schema filter keeps a file for what a kept object references, so no $ref dangles", async () => {
    const c = corpusCase("all-fields");
    const tree = await emit(c, [jsonSchemaFile({ filter: (o) => o.name === "AllFields" })]);
    expect(tree.has("schemas/acme/contract/Address.schema.json")).toBe(true);
    expect(tree.has("schemas/acme/contract/Bag.schema.json")).toBe(false);
    validatorOf(tree, `${ALL_FIELDS}.schema.json`);
  });

  test("expose narrows the document to the verbs the project mounts", async () => {
    const tree = await emit(corpusCase("blog"), [openApiFile({ title: "t", version: "1", expose: ["list", "get"] })]);
    const paths = jsonAt(tree, "openapi.json")["paths"] as Record<string, JsonDoc>;
    const verbsOf = (path: string): string[] => Object.keys(paths[path]!).filter((key) => key !== "parameters");
    expect(verbsOf("/api/authors")).toEqual(["get"]);
    expect(verbsOf("/api/authors/{id}")).toEqual(["get"]);
  });

  test("title, version, servers and security are options, and pass through untouched", async () => {
    const tree = await emit(corpusCase("blog"), [openApiFile({
      title: "Blog API",
      version: "2.1.0",
      description: "The blog.",
      servers: [{ url: "https://api.example.com" }],
      securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
      security: [{ bearer: [] }],
    })]);
    const doc = jsonAt(tree, "openapi.json");
    expect(doc["info"]).toEqual({ title: "Blog API", version: "2.1.0", description: "The blog." });
    expect(doc["servers"]).toEqual([{ url: "https://api.example.com" }]);
    expect(doc["security"]).toEqual([{ bearer: [] }]);
    expect((doc["components"] as JsonDoc)["securitySchemes"]).toEqual({ bearer: { type: "http", scheme: "bearer" } });
  });

  test("the strict profile writes only .strict files", async () => {
    const tree = await emit(corpusCase("blog"), [jsonSchemaFile({ profile: "strict" })]);
    const schemas = [...tree.keys()].filter((p) => p.endsWith(".json"));
    expect(schemas.length).toBeGreaterThan(0);
    for (const p of schemas) expect(p.endsWith(".strict.schema.json"), p).toBe(true);
  });

  test("maxIntegerEnumValues moves the widest integer range written as an enum", async () => {
    const file = "schemas/acme/review/ReviewDraft.strict.schema.json";
    const enumsAt = async (generator: Generator): Promise<Record<string, unknown>> => {
      const tree = await emit(corpusCase("strict-small-integer"), [generator]);
      const properties = jsonAt(tree, file)["properties"] as Record<string, JsonDoc>;
      return Object.fromEntries(Object.entries(properties).filter(([, s]) => s["enum"] !== undefined).map(([n, s]) => [n, s["enum"]]));
    };
    for (const make of [jsonSchemaFile, refJsonSchemaFile]) {
      expect(await enumsAt(make({ profile: "strict", maxIntegerEnumValues: 3 }))).toEqual({ effort: [-1, 0, 1, null] });
      expect(await enumsAt(make({ profile: "strict", maxIntegerEnumValues: 0 }))).toEqual({});
      expect(Object.keys(await enumsAt(make({ profile: "strict", maxIntegerEnumValues: 17 })))).toContain("pastTheLimit");
    }
  });
});

describe("the document states what the routes do beyond the happy path", () => {
  type Operation = { description?: string; parameters?: Array<{ name: string; description?: string; schema?: JsonDoc }>; requestBody?: { description?: string }; responses?: Record<string, { description?: string }> };
  const operation = (doc: JsonDoc, path: string, method: string): Operation =>
    (((doc["paths"] as JsonDoc)[path] as JsonDoc)[method]) as Operation;
  const document = async (name: string): Promise<JsonDoc> => jsonAt(await emit(corpusCase(name), [openApiFile({ title: "t", version: "1" })]), "openapi.json");

  test("a project's page size is the limit's default and maximum, and absent it the defaults are 50 and 1000", async () => {
    const limitOf = (doc: JsonDoc) => operation(doc, "/api/authors", "get").parameters?.find((p) => p.name === "limit")?.schema;
    expect(limitOf(await document("api-settings"))).toEqual({ type: "integer", minimum: 0, maximum: 1000, default: 50 });
    expect(limitOf(await document("blog"))).toEqual({ type: "integer", minimum: 0, maximum: 1000, default: 50 });
  });

  test("a write says an undeclared key is refused by default, and dropped under api.unknownFields: drop", async () => {
    const reject = operation(await document("blog"), "/api/authors", "post");
    expect(reject.requestBody?.description).toContain("unknown_fields");
    expect(reject.responses?.["400"]?.description).toContain("unknown_fields");
    const drop = operation(await document("api-settings-drop"), "/api/authors", "post");
    expect(drop.requestBody?.description).toContain("dropped");
    expect(drop.responses?.["400"]?.description).not.toContain("unknown_fields");
    expect(drop.responses?.["400"]?.description).toContain("validation");
  });

  test("every item verb states invalid_id, and the collection POST does not", async () => {
    const doc = await document("blog");
    for (const method of ["get", "patch", "put", "delete"]) {
      expect(operation(doc, "/api/authors/{id}", method).responses?.["400"]?.description, method).toContain("invalid_id");
    }
    expect(operation(doc, "/api/authors", "post").responses?.["400"]?.description).not.toContain("invalid_id");
  });

  test("the error envelope carries the validation issues and the undeclared keys", async () => {
    const error = ((await document("blog"))["components"] as { schemas: Record<string, { properties: Record<string, unknown> }> }).schemas["ApiError"];
    expect(Object.keys(error?.properties ?? {})).toEqual(["error", "message", "field", "fields", "issues", "maxLimit"]);
  });

  test("a read-only resource says a write answers 405, though 405 is no operation", async () => {
    const doc = await document("projection");
    expect(operation(doc, "/api/invoice_ledgers", "get").description).toContain("405");
    expect(operation(doc, "/api/invoices", "get").description).toBeUndefined();
    expect(Object.keys((doc["paths"] as JsonDoc)["/api/invoice_ledgers"] as JsonDoc)).toEqual(["get"]);
  });

  test("api.guard: required adds bearer security, 401 and 403 to every guarded route", async () => {
    const doc = await document("guarded");
    const schemes = (doc["components"] as { securitySchemes?: Record<string, { type: string; scheme: string }> }).securitySchemes;
    expect(schemes?.["bearer"]?.type).toBe("http");
    expect(schemes?.["bearer"]?.scheme).toBe("bearer");
    for (const [path, method, perm] of [
      ["/api/items", "get", "acme::catalog.Item.list"],
      ["/api/items/{id}", "get", "acme::catalog.Item.get"],
      ["/api/items", "post", "acme::catalog.Item.create"],
      ["/api/items/{id}", "patch", "acme::catalog.Item.update"],
      ["/api/items/{id}", "put", "acme::catalog.Item.update"],
      ["/api/items/{id}", "delete", "acme::catalog.Item.delete"],
      ["/api/items/{id}/tags", "get", "acme::catalog.Tag.list"],
      ["/api/item_summaries", "get", "acme::catalog.ItemSummary.list"],
      ["/api/item_summaries/{id}", "get", "acme::catalog.ItemSummary.get"],
      ["/api/category_totals", "get", "acme::catalog.CategoryTotals.list"],
      ["/api/assets", "get", "acme::catalog.Asset.list"],
      ["/api/assets/book", "post", "acme::catalog.BookAsset.create"],
    ] as const) {
      const op = operation(doc, path, method) as { security?: unknown; responses?: Record<string, { description?: string }> };
      expect(op.security, `${method} ${path}`).toEqual([{ bearer: [] }]);
      expect(op.responses?.["401"]?.description, `${method} ${path}`).toContain("unauthenticated");
      expect(op.responses?.["403"]?.description, `${method} ${path}`).toContain(perm);
    }
  });
});

describe("the reference copies", () => {
  for (const c of contractCases()) {
    if (c.name.startsWith("error-")) continue;
    test(`${c.name}: the copy a project ejects writes the same tree`, async () => {
      const packaged = await contractTree(c);
      const owned = await contractTree(c, { jsonSchemaFile: refJsonSchemaFile, openApiFile: refOpenApiFile });
      expect(owned).toEqual(packaged);
    });
  }
});

// The list-query parameters (ADR-0068). The oracle is runtime-ts's own parser, which is what the
// generated route answers with: the fields the document says `?search` matches must be the fields
// the parser searches over the allowlist the routes generator writes, and the combinator grammar
// the document gives must be one the parser takes, to the depth it serves.
describe("the list query in the document", () => {
  interface Param { name: string; description?: string; style?: string }
  async function listParams(caseName: string, path: string): Promise<Param[]> {
    const tree = await contractTree(corpusCase(caseName));
    const paths = jsonAt(tree, "openapi.json")["paths"] as Record<string, { get: { parameters: Param[] } }>;
    return paths[path]!.get.parameters;
  }
  async function objectOf(caseName: string, name: string): Promise<MetaObject> {
    const root = await loadCaseModel(corpusCase(caseName));
    const obj = root.objects().find((o) => o.name === name);
    if (obj === undefined) throw new Error(`no object ${name}`);
    return obj;
  }

  // The rules the routes generator writes into `<Entity>FilterAllowlist`. Codegen keeps the rule
  // structural (ops as strings); the generated file narrows each with `as const`, so this does too.
  async function allowlistOf(caseName: string, name: string): Promise<FilterAllowlist> {
    return Object.fromEntries(filterAllowlistRules(await objectOf(caseName, name))) as unknown as FilterAllowlist;
  }

  test("search names exactly the fields the runtime searches, and leaves the uuid key out", async () => {
    const params = await listParams("all-fields", "/api/all_fields");
    const search = params.find((p) => p.name === "search");
    const named = /across (.*), ORed together/.exec(search?.description ?? "")?.[1]?.split(", ") ?? [];
    const allowlist = await allowlistOf("all-fields", "AllFields");
    expect(named).toEqual(searchFields(allowlist));
    expect(named.length).toBeGreaterThan(0);
    expect(Object.keys(allowlist)).toContain("id");
    expect(named).not.toContain("id");
  });

  test("the combinators parse as the document spells them, to the depth it states", async () => {
    const params = await listParams("all-fields", "/api/all_fields");
    const or = params.find((p) => p.name === "filter[or]");
    expect(or?.style).toBe("deepObject");
    expect(params.some((p) => p.name === "filter[and]")).toBe(true);
    expect(or?.description).toContain(`${DEFAULT_MAX_NESTING} levels are served`);
    const allowlist = await allowlistOf("all-fields", "AllFields");
    const parse = (raw: string) => parseListQuery({ query: parseListQueryString(raw), allowlist, sortAllowlist: {} });
    expect(parse("filter[or][0][title][eq]=a&filter[or][1][views][gt]=1").filter).toBeDefined();
    const nested = (levels: number) => "filter" + "[or][0]".repeat(levels) + "[title][eq]=a";
    expect(() => parse(nested(DEFAULT_MAX_NESTING))).not.toThrow();
    expect(() => parse(nested(DEFAULT_MAX_NESTING + 1))).toThrow();
  });

  test("a list with no filterable field offers neither search nor a combinator", async () => {
    // An entity with a single-field PK (`Bag`) exposes its PK key filter and combinators, but never `search`.
    const tree = await contractTree(corpusCase("all-fields"));
    const paths = jsonAt(tree, "openapi.json")["paths"] as Record<string, { get?: { operationId: string; parameters: Param[] } }>;
    const bag = Object.values(paths).find((p) => p.get?.operationId === "listBag")!.get!;
    expect(bag.parameters.filter((p) => p.name === "search")).toEqual([]);
    expect(bag.parameters.filter((p) => p.name.startsWith("filter[")).map((p) => p.name)).toEqual([
      "filter[id]",
      "filter[id][eq]",
      "filter[id][in]",
      "filter[or]",
      "filter[and]",
    ]);

    // A keyless view with no `@filterable` field has an empty allowlist, so it offers neither search nor combinators.
    const { root, errors } = await new MetaDataLoader({ strict: true }).load([
      new InMemoryStringSource(JSON.stringify({
        "metadata.root": {
          package: "acme",
          children: [{
            "object.projection": {
              name: "PlainView",
              children: [
                { "source.rdb": { "@kind": "view", "@view": "v_plain" } },
                { "field.string": { name: "label" } },
              ],
            },
          }],
        },
      })),
    ]);
    expect(errors).toEqual([]);
    const doc = buildOpenApiDocument({ objects: root.objects(), root, apiPrefix: "/api", relationMap: new Map(), reportExport: false }) as {
      paths: Record<string, { get?: { operationId: string; parameters: Param[] } }>;
    };
    const plain = Object.values(doc.paths).find((p) => p.get?.operationId === "listPlainView")!.get!;
    expect(plain.parameters.filter((p) => p.name === "search" || p.name.startsWith("filter["))).toEqual([]);
  });
});
