// TypeScript lane of fixtures/json-name-conformance (ADR-0079):
// loads, generates (entities, queries, names, filter allowlist, OpenAPI), typechecks with tsc
// (strict), reads and writes JSON with @jsonName keys (content-type, @type, resolved clashes,
// inherited created_at), verifies DB columns stay derived from model field names, and verifies
// duplicate JSON names fail at load with ERR_JSON_NAME_COLLISION naming both fields.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import Fastify from "fastify";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { fromJson, toJson, type JsonNames } from "@metaobjectsdev/metadata/json-names";
import { proveCase } from "@metaobjectsdev/conformance/proof";
import { defineConfig, runGen, type Generator } from "../src/index.js";
import { contractTypes, serviceRoutesFile } from "../src/generators/index.js";
import { entityFile } from "../src/generators/entity-file.js";
import { namesFile } from "../src/generators/names-file.js";
import { openApiFile } from "../src/generators/openapi-file.js";
import { queriesFile } from "../src/generators/queries-file.js";
import { reportExport } from "../src/generators/report-export-file.js";
import { serviceFile } from "../src/generators/service-file.js";
import { promptRender } from "../src/generators/prompt-render-file.js";
import { Format, InMemoryProvider } from "@metaobjectsdev/render";
import { extractObject } from "@metaobjectsdev/runtime-ts";
import { removeTree } from "../src/scratch-dir.js";
import { COMPILE_TEST_TIMEOUT_MS } from "./compile-timeout.js";

setDefaultTimeout(COMPILE_TEST_TIMEOUT_MS);

const CORPUS = resolve(import.meta.dir, "../../../../../fixtures/json-name-conformance");
const PAYLOAD = JSON.parse(readFileSync(join(CORPUS, "payload.json"), "utf8")) as {
  readonly ApiEnvelope: Record<string, unknown>;
  readonly ApiRecord: Record<string, unknown>;
  readonly expectedColumns: Record<string, string>;
  readonly expectedFilterFields: readonly string[];
  readonly expectedSortFields: readonly string[];
};

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) removeTree(d); });

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collectTsFiles(full));
    else if (entry.endsWith(".ts")) out.push(full);
  }
  return out.sort();
}

type Row = Record<string, unknown>;

interface FullSurfaceCases {
  readonly record: {
    readonly createValid: Row;
    readonly expectedReadKeys: readonly string[];
    readonly forbiddenReadKeys: readonly string[];
    readonly expectedDefaultStatusCode: number;
    readonly swappedAlone: Row;
    readonly patchOnlyRenamed: Row;
    readonly patchNullRequired: Row;
    readonly invalidNested: Row;
    readonly expectedErrorPaths: {
      readonly missingRequired: readonly string[];
      readonly scalarConstraint: readonly string[];
      readonly nestedSingle: readonly unknown[];
      readonly nestedArray: readonly unknown[];
      readonly nestedMap: readonly unknown[];
      readonly groupedCreateView: readonly string[];
    };
    readonly list: Readonly<Record<
      "filterValid" | "filterSwappedString" | "filterSwappedInt" | "filterModelNameRejected" | "sortDefaultOrder" |
      "expectedSortDefaultDir" | "sortSwappedString" | "sortRenamedPk" | "sortModelNameRejected", string>>;
    readonly csv: { readonly expectedHeaders: readonly string[]; readonly forbiddenHeaders: readonly string[] };
  };
  readonly tph: {
    readonly discriminatorJsonName: string;
    readonly bridgeCreate: Row;
    readonly bridgeCreateWithSpoofedKind: Row;
    readonly tunnelCreate: Row;
    readonly expectedTunnelKeys: readonly string[];
    readonly expectedBridgeKeys: readonly string[];
  };
  readonly keyedOp: { readonly operation: string; readonly body: Row };
  readonly templatePrompt: {
    readonly templateBodyModelNames: string;
    readonly payload: { readonly contentType: string; readonly createdAt: string };
    readonly expectedRendered: string;
    readonly jsonReply: string;
    readonly xmlReply: string;
  };
  readonly views: {
    readonly tenant: string;
    readonly ownCustomer: number;
    readonly otherTenantCustomer: number;
    readonly saleCreate: Row;
    readonly expectedViewRow: Row;
  };
  readonly flattened: { readonly tsExpectedFlatKeys: readonly string[]; readonly tsExpectedWarningSubstrings: readonly string[] };
}

async function load(json: string): Promise<MetaRoot> {
  const loaded = await new MetaDataLoader().load([new InMemoryStringSource(json, { id: "model.json" })]);
  expect(loaded.errors.map((e) => e.message)).toEqual([]);
  return loaded.root;
}

/** Generate `root` for SQLite into a scratch directory, and answer the directory. */
async function generate(root: MetaRoot, generators: Generator[], warnings: string[] = []): Promise<string> {
  const dir = mkdtempSync(join(import.meta.dir, "tmp-json-name-full-"));
  dirs.push(dir);
  const result = await runGen({
    config: defineConfig({ outDir: dir, extStyle: "none", dialect: "sqlite", outputLayout: "package", generators }),
    metadata: root,
  });
  warnings.push(...result.warnings);
  return dir;
}

/** What `tsc --strict` says about every module under `dir`. */
function diagnosticsOf(dir: string): string[] {
  const program = ts.createProgram(collectTsFiles(dir), {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
  });
  return ts.getPreEmitDiagnostics(program).map((d) => {
    const loc = d.file ? `${d.file.fileName}:${d.file.getLineAndCharacterOfPosition(d.start ?? 0).line + 1}` : "";
    return `${loc} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
  });
}

type Query = (db: unknown, tenantId: number, ...args: unknown[]) => Promise<unknown>;

/** The generated query functions of a tenant-scoped model whose renamed fields reach tables and views. */
async function tenantAndViewCases(views: FullSurfaceCases["views"]): Promise<void> {
  const root = await load(readFileSync(join(CORPUS, "full-surface", "model", "meta.json-name-views.json"), "utf8"));
  root.tenancy = { tenant: views.tenant, shared: [], ownedBy: {}, sharedDefaults: [] };
  const dir = await generate(root, [entityFile(), queriesFile()]);
  expect(diagnosticsOf(dir)).toEqual([]);
  const queries = async (name: string) =>
    (await import(join(dir, "acme/jsonnameviews", `${name}.queries.ts`))) as Record<string, Query>;

  const sqlite = new Database(":memory:");
  sqlite.run("CREATE TABLE orgs (id INTEGER PRIMARY KEY)");
  sqlite.run("CREATE TABLE customers (id INTEGER PRIMARY KEY, org_id INTEGER)");
  for (const table of ["sales", "invoices"]) {
    sqlite.run(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER, customer_id INTEGER, content_type TEXT NOT NULL)`);
  }
  sqlite.run("CREATE VIEW v_invoices AS SELECT id, org_id, customer_id, content_type FROM invoices");
  sqlite.run("CREATE VIEW v_sale_summary AS SELECT id, org_id, customer_id, content_type FROM sales");
  sqlite.run("INSERT INTO orgs VALUES (1), (2)");
  sqlite.run(`INSERT INTO customers VALUES (${views.ownCustomer}, 1), (${views.otherTenantCustomer}, 2)`);
  const db = drizzle(sqlite);
  // A query function takes and answers model names; the shared case is written in JSON names.
  const { SaleJsonNames: names } = (await import(join(dir, "acme/jsonnameviews/Sale.ts"))) as { SaleJsonNames: JsonNames };
  const model = (value: Row): Row => fromJson(names, value) as Row;
  const create = model(views.saleCreate);
  const foreign = { ...create, ...model({ customer_id: views.otherTenantCustomer }) };

  for (const name of ["Sale", "Invoice"]) {
    const q = await queries(name);
    await expect(q[`create${name}`]!(db, 1, foreign)).rejects.toThrow("no such Customer");
    await q[`create${name}`]!(db, 1, create);
    await expect(q[`update${name}`]!(db, 1, 1, model({ customer_id: views.otherTenantCustomer }))).rejects.toThrow("no such Customer");
  }

  const invoices = await queries("Invoice");
  const row = model(views.expectedViewRow);
  const second = { ...row, ...model({ sale_id: 2 }) };
  expect(await invoices["createInvoice"]!(db, 1, create)).toEqual(second);
  expect(await invoices["findInvoiceById"]!(db, 1, 1)).toEqual(row);
  expect(await invoices["updateInvoice"]!(db, 1, 1, {})).toEqual(row);
  expect(await invoices["updateInvoice"]!(db, 1, 1, model({ "content-type": "text/plain" }))).toEqual({ ...row, ...model({ "content-type": "text/plain" }) });
  expect((await invoices["listInvoices"]!(db, 1)) as Row[]).toContainEqual(second);
  expect((await invoices["findInvoicesByCustomer"]!(db, 1, views.ownCustomer)) as Row[]).toContainEqual(second);

  const summaries = await queries("SaleSummary");
  expect(await summaries["findSaleSummaryById"]!(db, 1, 1)).toEqual(row);
  expect(await summaries["listSaleSummaries"]!(db, 1)).toEqual([row]);
  sqlite.close();
}

describe("json-name conformance (TypeScript)", () => {
  test("loads, generates, compiles, round-trips JSON with @jsonName, preserves DB columns, and updates filter/sort/OpenAPI", async () => {
    const modelJson = readFileSync(join(CORPUS, "model", "meta.json-name.json"), "utf8");
    const loaded = await new MetaDataLoader().load([
      new InMemoryStringSource(modelJson, { id: "meta.json-name.json" }),
    ]);
    expect(loaded.errors.map((e) => e.message)).toEqual([]);

    const dir = mkdtempSync(join(import.meta.dir, "tmp-json-name-"));
    dirs.push(dir);
    await runGen({
      config: defineConfig({
        outDir: dir,
        extStyle: "none",
        dialect: "postgres",
        outputLayout: "package",
        generators: [entityFile(), queriesFile(), namesFile(), openApiFile()],
      }),
      metadata: loaded.root,
    });

    expect(collectTsFiles(dir).length).toBeGreaterThan(0);
    expect(diagnosticsOf(dir)).toEqual([]);

    // Read & write JSON round-trip on ApiEnvelope (content-type, @type, resolved clashes, created_at).
    const envMod = await import(join(dir, "acme/jsonname/ApiEnvelope.ts")) as {
      ApiEnvelopeJsonNames: JsonNames;
      ApiEnvelopeInsertSchema: { parse: (v: unknown) => Record<string, unknown> };
    };
    const envParsed = envMod.ApiEnvelopeInsertSchema.parse(fromJson(envMod.ApiEnvelopeJsonNames, PAYLOAD.ApiEnvelope));
    expect(envParsed).toMatchObject({ contentType: PAYLOAD.ApiEnvelope["content-type"], atType: PAYLOAD.ApiEnvelope["@type"] });
    expect(JSON.parse(JSON.stringify(toJson(envMod.ApiEnvelopeJsonNames, envParsed)))).toEqual(PAYLOAD.ApiEnvelope);

    // Read & write JSON round-trip on ApiRecord (including inherited created_at).
    const recMod = await import(join(dir, "acme/jsonname/ApiRecord.ts")) as {
      ApiRecordJsonNames: JsonNames;
      ApiRecordInsertSchema: { parse: (v: unknown) => Record<string, unknown> };
      ApiRecordFilterAllowlist: Record<string, unknown>;
      ApiRecordSortAllowlist: Record<string, unknown>;
    };
    const { id: _ignoredId, ...recordCreatePayload } = PAYLOAD.ApiRecord;
    const recParsed = recMod.ApiRecordInsertSchema.parse(fromJson(recMod.ApiRecordJsonNames, recordCreatePayload));
    expect(JSON.parse(JSON.stringify(toJson(recMod.ApiRecordJsonNames, recParsed)))).toEqual(recordCreatePayload);

    // Database columns stay derived from model field names (or @column), never @jsonName.
    const namesMod = await import(join(dir, "acme/jsonname/ApiRecord.names.ts")) as {
      ApiRecordNames: { fields: Record<string, { column: string }> };
    };
    for (const [field, expectedCol] of Object.entries(PAYLOAD.expectedColumns)) {
      expect(namesMod.ApiRecordNames.fields[field]?.column).toBe(expectedCol);
    }

    // The allowlists are keyed by model name; the names table turns a query word into one.
    const jsonNameOf = (model: string): string => recMod.ApiRecordJsonNames.fields[model] ?? model;
    for (const f of PAYLOAD.expectedFilterFields) {
      expect(Object.keys(recMod.ApiRecordFilterAllowlist).map(jsonNameOf)).toContain(f);
    }
    for (const s of PAYLOAD.expectedSortFields) {
      expect(Object.keys(recMod.ApiRecordSortAllowlist).map(jsonNameOf)).toContain(s);
    }

    // OpenAPI schemas use @jsonName property keys.
    const spec = JSON.parse(readFileSync(join(dir, "openapi.json"), "utf8")) as {
      components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
    };
    const schemas = spec.components.schemas;
    const envProps = Object.keys(schemas.ApiEnvelope?.properties ?? {});
    expect(envProps).toContain("content-type");
    expect(envProps).toContain("@type");
    expect(envProps).toContain("created_at");
    expect(envProps).toContain("class");
    expect(envProps).toContain("class_");
    expect(envProps).not.toContain("contentType");
    expect(envProps).not.toContain("atType");
    proveCase("json-name-conformance/payload");
  });

  test("rejects duplicate JSON names at load with ERR_JSON_NAME_COLLISION naming both fields", async () => {
    const collisionJson = readFileSync(join(CORPUS, "collisions", "duplicate-json-name.json"), "utf8");
    const loaded = await new MetaDataLoader().load([
      new InMemoryStringSource(collisionJson, { id: "duplicate-json-name.json" }),
    ]);
    const err = loaded.errors.find((e) => (e as { code?: string }).code === "ERR_JSON_NAME_COLLISION");
    expect(err).toBeDefined();
    expect(err?.message).toContain("code");
    expect(err?.message).toContain("statusCode");
  });

  test("answers every full-surface case of cases.json: generated routes on SQLite, prompts, extraction, flattened storage", async () => {
    const cases = JSON.parse(readFileSync(join(CORPUS, "full-surface", "cases.json"), "utf8")) as FullSurfaceCases;
    const { record, tph, keyedOp, templatePrompt, flattened } = cases;
    const fullJson = readFileSync(join(CORPUS, "full-surface", "model", "meta.json-name-full.json"), "utf8");
    const root = await load(fullJson);

    // Type-check the generated modules. The `labels` map is left out: an entity named `Record` with a
    // field.map column does not compile whether or not any field has a @jsonName.
    const typed = await generate(await load(fullJson.split("\n").filter((l) => !l.includes('"field.map"')).join("\n")), [
      entityFile(), queriesFile(), contractTypes(), reportExport(), openApiFile(), promptRender(),
    ]);
    expect(diagnosticsOf(typed)).toEqual([]);

    const dir = await generate(root, [
      entityFile(), queriesFile(), contractTypes(), serviceFile(), serviceRoutesFile(), reportExport(), promptRender(),
    ]);
    const pkg = join(dir, "acme/jsonnamefull");
    const { createJsonnamefullService } = (await import(join(pkg, "service/index.ts"))) as {
      createJsonnamefullService: (deps: Record<string, unknown>) => unknown;
    };
    const { jsonnamefullServiceRoutes } = (await import(join(pkg, "transport/fastify.ts"))) as {
      jsonnamefullServiceRoutes: (app: unknown, opts: Record<string, unknown>) => Promise<void>;
    };

    const sqlite = new Database(":memory:");
    sqlite.run(`CREATE TABLE full_records (id INTEGER PRIMARY KEY AUTOINCREMENT, content_type TEXT NOT NULL, at_type TEXT NOT NULL,
      dollar_tag TEXT, created_at TEXT, updated_at TEXT, status_code INTEGER DEFAULT 200, unit_price TEXT, code INTEGER,
      status_label TEXT, class TEXT, public_class TEXT, envelope TEXT, items TEXT, labels TEXT, order_state TEXT DEFAULT 'draft')`);
    sqlite.run("CREATE TABLE grouped_records (id INTEGER PRIMARY KEY AUTOINCREMENT, display_name TEXT NOT NULL, envelope TEXT)");
    sqlite.run("CREATE TABLE assets (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, created_at TEXT NOT NULL, span INTEGER)");

    const archived: Row[] = [];
    const service = createJsonnamefullService({
      db: drizzle(sqlite),
      policy: { allows: () => true },
      bodies: {
        archiveRecord: (input: Row) => (archived.push(input), { recordId: input["recordId"], archivedAt: "2026-12-31T00:00:00Z" }),
      },
    });
    const app = Fastify();
    await app.register(jsonnamefullServiceRoutes as never, { service } as never);

    const send = async (method: "GET" | "POST" | "PATCH", url: string, body?: unknown) => {
      const res = await app.inject({ method, url, ...(body === undefined ? {} : { payload: body as object }) });
      return { status: res.statusCode, text: res.body, body: () => res.json() as Row };
    };
    const ok = async (method: "GET" | "POST" | "PATCH", url: string, status: number, body?: unknown): Promise<Row> => {
      const res = await send(method, url, body);
      expect(res.status, `${method} ${url}: ${res.text}`).toBe(status);
      return res.body();
    };
    const pathsOf = async (url: string, body: unknown): Promise<unknown[]> =>
      ((await ok("POST", url, 400, body))["issues"] as { path: unknown }[]).map((issue) => issue.path);
    const idsOf = async (query: string): Promise<unknown[]> =>
      ((await ok("GET", `/records?${query}`, 200)) as unknown as Row[]).map((row) => row["record_id"]);

    // Read and write.
    const created = await ok("POST", "/records", 201, record.createValid);
    for (const key of record.expectedReadKeys) expect(Object.keys(created)).toContain(key);
    for (const key of record.forbiddenReadKeys) expect(Object.keys(created)).not.toContain(key);
    expect(created["status-code"]).toBe(record.expectedDefaultStatusCode);
    for (const key of ["content-type", "legacy_code", "code", "class", "api_envelope", "line_items", "meta_labels"]) {
      expect(created[key]).toEqual(record.createValid[key]);
    }
    await Bun.sleep(5);
    await ok("POST", "/records", 201, { ...record.createValid, "content-type": "text/plain", code: "zebra-label", legacy_code: 7 });

    // List: filter, sort, keyset paging, CSV.
    const { list, csv } = record;
    expect(await idsOf(list.filterValid)).toEqual([1]);
    expect(await idsOf(list.filterSwappedString)).toEqual([1]);
    expect(await idsOf(list.filterSwappedInt)).toEqual([1]);
    expect((await send("GET", `/records?${list.filterModelNameRejected}`)).status).toBe(400);
    expect((await send("GET", `/records?sort=${list.sortModelNameRejected}`)).status).toBe(400);
    expect(list.expectedSortDefaultDir).toBe("desc");
    expect(await idsOf(`sort=${list.sortDefaultOrder}`)).toEqual([2, 1]);
    expect(await idsOf(`sort=${list.sortSwappedString}`)).toEqual([1, 2]);
    const first = await ok("GET", `/records?sort=${list.sortRenamedPk}&limit=1&withNext=1`, 200);
    expect((first["rows"] as Row[]).map((row) => row["record_id"])).toEqual([2]);
    const second = await ok("GET", `/records?sort=${list.sortRenamedPk}&limit=1&after=${first["next"] as string}`, 200);
    expect((second["rows"] as Row[]).map((row) => row["record_id"])).toEqual([1]);
    const exported = await send("GET", "/records?format=csv");
    expect(exported.status, exported.text).toBe(200);
    const header = exported.text.split("\r\n")[0]!.replace(/^\uFEFF/, "").split(",");
    for (const name of csv.expectedHeaders) expect(header).toContain(name);
    for (const name of csv.forbiddenHeaders) expect(header).not.toContain(name);
    expect(exported.text).toContain("public-tier");

    const patched = await ok("PATCH", "/records/1", 200, record.patchOnlyRenamed);
    expect(patched["content-type"]).toBe(record.patchOnlyRenamed["content-type"]);
    expect(patched["created_at"]).toBe(created["created_at"]);
    expect((await send("PATCH", "/records/1", record.patchNullRequired)).status).toBe(400);
    expect((await send("PATCH", "/records/1", { contentType: "text/plain" })).status).toBe(400);

    // Error paths.
    const missing = await pathsOf("/records", {});
    for (const name of record.expectedErrorPaths.missingRequired) expect(missing).toContainEqual([name]);
    expect(await pathsOf("/records", { ...record.createValid, "content-type": "x".repeat(41) }))
      .toContainEqual(record.expectedErrorPaths.scalarConstraint);
    const nested = await pathsOf("/records", record.invalidNested);
    for (const path of [record.expectedErrorPaths.nestedSingle, record.expectedErrorPaths.nestedArray, record.expectedErrorPaths.nestedMap]) {
      expect(nested).toContainEqual(path);
    }
    expect(await pathsOf("/grouped_records", { display_name: "ab" })).toContainEqual(record.expectedErrorPaths.groupedCreateView);

    // A swapped pair sent alone binds the one field whose JSON name it is.
    const alone = await ok("POST", "/records", 201, record.swappedAlone);
    expect(alone["code"]).toBe(record.swappedAlone["code"]);
    expect(alone["legacy_code"] ?? null).toBeNull();

    // Lifecycle condition and keyed operation.
    expect((await ok("POST", "/records/1/activate", 200))["order_state"]).toBe("active");
    await ok("POST", `/records/1/${keyedOp.operation}`, 200, keyedOp.body);
    // An operation's body takes model names: `recordId` came from the path, `reason` as `archive_reason`.
    expect(archived).toEqual([{ recordId: 1, reason: keyedOp.body["archive_reason"] }]);

    // Table per hierarchy.
    const bridge = await ok("POST", "/assets/bridge", 201, tph.bridgeCreateWithSpoofedKind);
    expect(Object.keys(bridge).sort()).toEqual([...tph.expectedBridgeKeys].sort());
    expect(bridge[tph.discriminatorJsonName]).toBe("Bridge");
    const moved = await ok("PATCH", `/assets/bridge/${bridge["asset_id"] as number}`, 200, { [tph.discriminatorJsonName]: "Tunnel", bridge_span: 150 });
    expect(moved).toMatchObject({ [tph.discriminatorJsonName]: "Bridge", bridge_span: 150 });
    await ok("POST", "/assets/bridge", 201, tph.bridgeCreate);
    const tunnel = await ok("POST", "/assets/tunnel", 201, tph.tunnelCreate);
    expect(Object.keys(tunnel).sort()).toEqual([...tph.expectedTunnelKeys].sort());
    expect(tunnel["span"]).toBe(tph.tunnelCreate["span"]);
    await app.close();
    sqlite.close();

    // Prompts keep model names in the template; a JSON reply uses JSON names, an XML reply model names.
    const prompts = (await import(join(dir, "prompts.ts"))) as {
      renderSummarizeJson: (payload: Row, provider: InMemoryProvider) => string;
    };
    const provider = new InMemoryProvider({ "prompts/summarize.mustache": templatePrompt.templateBodyModelNames });
    const { contentType, createdAt } = templatePrompt.payload;
    expect(await prompts.renderSummarizeJson({ contentType, createdAt }, provider))
      .toBe(templatePrompt.expectedRendered);
    const envelope = root.findObject("acme::jsonnamefull::Envelope")!;
    for (const [reply, format] of [[templatePrompt.jsonReply, Format.JSON], [templatePrompt.xmlReply, Format.XML]] as const) {
      const value = extractObject(envelope, reply, format).data!;
      expect(Object.fromEntries(envelope.fields().map((f) => [f.name, f.getValue(value)])))
        .toEqual({ mimeType: "text/plain", atType: "Note", dollarTag: "ok" });
    }

    // @storage: flattened keeps <field><Member> keys and warns, naming the field.
    const warnings: string[] = [];
    const flat = await generate(await load(readFileSync(join(CORPUS, "full-surface", "model", "meta.json-name-flattened.json"), "utf8")),
      [entityFile(), queriesFile()], warnings);
    for (const part of flattened.tsExpectedWarningSubstrings) {
      expect(warnings.some((w) => w.includes(part)), `no warning names ${part}`).toBe(true);
    }
    const order = (await import(join(flat, "acme/jsonnameflat/FlatOrder.ts"))) as Record<string, unknown>;
    const orderTable = Object.values(order).find((v) => typeof v === "object" && v !== null && "billToStreet" in v);
    expect(orderTable).toBeDefined();
    for (const key of flattened.tsExpectedFlatKeys.filter((k) => k !== "order_id")) expect(Object.keys(orderTable as object)).toContain(key);
    await tenantAndViewCases(cases.views);
    proveCase("json-name-conformance/full-surface/cases");
  });
});
