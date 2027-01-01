// The doors of `@jsonName` (ADR-0079) that no HTTP request passes, on TypeScript's server side:
// an AI's reply, a prompt's words, the API pages, the security tests, the query functions, the
// readers that need no library, and an audit row. The cases are in
// fixtures/json-name-conformance/doors.
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { proveCase } from "@metaobjectsdev/conformance/proof";
import { samplePayloadForInput, securityTestPlan } from "@metaobjectsdev/codegen-ts";
import { apiClientFile, apiDocsFile, auditEvents, contractTypes, entityFile, extractor, jsonSchemaFile, nodeSqliteQueriesFile, openApiFile, outputPrompt, outputParser, plainContracts, promptRender, queriesFile, renderHelper, reportExport, serviceFile } from "@metaobjectsdev/codegen-ts/generators";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { fromJson, toJson, type JsonNames } from "@metaobjectsdev/metadata/json-names";
import { librarySources } from "@metaobjectsdev/metadata/library";
import { buildExpectedSchema, diff, emit } from "@metaobjectsdev/migrate-ts";
import { compileDoors, DOORS, DOORS_DIR, generateDoors, languageCase, loadDoorsModel, type DoorCase, type GeneratedDoors, type Row } from "../src/json-name-doors.ts";

setDefaultTimeout(120_000);

type Module = Record<string, any>;

const caseOf = (name: string): DoorCase => {
  const found = DOORS.cases.find((c) => c.name === name);
  if (found === undefined) throw new Error(`cases.json has no case ${name}`);
  return found;
};
const proveDoor = (c: DoorCase): void => proveCase(`json-name-conformance/doors/cases#${c.name}`);
const ofKind = (kind: string): readonly DoorCase[] => DOORS.cases.filter((c) => c.kind === kind);

const AUDIT_ENTRY = "metaobjects::audit::AuditEntry";

/** The doors model over the `audit` library, for the row a write leaves behind. */
async function loadAudited(): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    ...librarySources(["audit/db"]),
    new InMemoryStringSource(readFileSync(join(DOORS_DIR, "meta.json"), "utf8")),
  ]);
  expect(errors.map((e) => e.message)).toEqual([]);
  return root;
}

async function tablesOf(root: MetaRoot): Promise<string> {
  const planned = await diff({ expected: { ...buildExpectedSchema(root, { dialect: "sqlite" }), views: [] }, actual: { tables: [], views: [] }, dialect: "sqlite" });
  return emit(planned.changes, { dialect: "sqlite" }).up;
}

const root = await loadDoorsModel();
const audited = await loadAudited();
const generated: GeneratedDoors = await generateDoors(root, [
  entityFile(), queriesFile(), reportExport(), promptRender(), outputParser(), outputPrompt(), extractor(), renderHelper(),
  plainContracts(), nodeSqliteQueriesFile(), apiDocsFile(), jsonSchemaFile(), openApiFile(),
]);
const auditedDoors: GeneratedDoors = await generateDoors(audited, [
  entityFile(), contractTypes(), apiClientFile(), promptRender(), outputParser(), serviceFile({ filter: (o) => o.resolutionKey() !== AUDIT_ENTRY }), auditEvents(),
]);
afterAll(() => { generated.close(); auditedDoors.close(); });

const load = async (from: GeneratedDoors, path: string): Promise<Module> => import(pathToFileURL(join(from.dir, path)).href);
const read = (path: string): string => readFileSync(join(generated.dir, path), "utf8");

/** Database rows of `client`, as the driver hands them over. */
const rows = (client: Database, sql: string): Row[] => client.query(sql).all() as Row[];

test("what is generated here compiles", () => {
  expect(compileDoors(generated.dir)).toEqual([]);
  expect(compileDoors(auditedDoors.dir)).toEqual([]);
});

describe("a file or a text", () => {
  for (const c of ofKind("parse")) {
    test(`${c.name}: the reply arrives under the model's names`, async () => {
      const response = await load(generated, `${c.template}.response.ts`);
      const extractor = await load(generated, `${c.template}.extractor.ts`);
      const strict = response[`parse${c.template}`] as ((text: string) => Row) | undefined;
      if (strict !== undefined) expect(strict(c.text!)).toEqual(c.value!);
      expect(extractor[`extract${c.template}`](root, c.text)).toEqual(c.value);
      expect(extractor[`extractLenient${c.template}`](root, c.text).data).toEqual(c.value);
      proveDoor(c);
    });
  }

  test("text-json-reply: what is wrong with a reply is named as the reply names it", async () => {
    const { safeParseDescribe } = await load(generated, "Describe.response.ts");
    const reply = JSON.parse(caseOf("text-json-reply").text!) as Row;
    const { success, error } = safeParseDescribe(JSON.stringify({ ...reply, one: [{ q: "m1", p: "many" }] }));
    expect(success).toBe(false);
    expect(error.issues.map((i: { path: unknown }) => i.path)).toEqual([["one", 0, "plain-x"]]);
  });

  for (const c of ofKind("output-format")) {
    test(`${c.name}: the prompt asks for the names the parser reads`, async () => {
      const format = await load(generated, `${c.template}.responseFormat.ts`);
      const text = format[`render${c.template}Format`]() as string;
      for (const word of c.has ?? []) expect(text).toContain(word);
      for (const word of c.hasNot ?? []) expect(text).not.toContain(word);
      proveDoor(c);
    });
  }

  for (const c of ofKind("render")) {
    test(`${c.name}: a template speaks the model's names`, async () => {
      const template = readFileSync(join(DOORS_DIR, "templates", "doors", "describe.mustache"), "utf8");
      const provider = { resolve: (ref: string) => (ref === "doors/describe" ? template : undefined) };
      const modules = await Promise.all(["prompts.ts", "Notice.render.ts"].map((p) => load(generated, p)));
      for (const name of c.templates ?? []) {
        const render = modules.map((m) => m[`render${name}`]).find((f) => f !== undefined);
        expect(render, name).toBeFunction();
        expect(render(c.payload, provider), name).toBe(c.text!);
      }
      proveDoor(c);
    });
  }

  for (const c of ofKind("api-pages")) {
    test(`${c.name}: a page gives both names of a field`, () => {
      const page = read(`docs/api/acme/doors/${c.object}.md`);
      for (const [model, json] of c.names ?? []) {
        const lines = page.split("\n").filter((line) => line.startsWith(`| \`${model}\``));
        expect(lines, model).not.toEqual([]);
        expect(lines.filter((line) => !line.includes(`JSON name \`${json}\``)), model).toEqual([]);
      }
      proveDoor(c);
    });
  }

  test("typescript-audit-row: an audit row keeps JSON names and leaves the secret out", async () => {
    const c = languageCase("typescript-audit-row");
    const { client, db } = await load(auditedDoors, "db.ts");
    client.exec(await tablesOf(audited));
    const { createDoorsService } = await load(auditedDoors, "acme/doors/service/index.ts");
    const { auditDoorsEvents } = await load(auditedDoors, "acme/doors/audit/events.ts");
    const service = createDoorsService({
      db, bodies: { relabel: () => ({}), searchLabels: () => ({}) },
      events: auditDoorsEvents({ actor: () => ({ kind: "system" }) }),
    });
    const changed = String(c["changedField"]);
    const recordedAs = String(c["recordedAs"]);

    const item = await service.createItem({ [changed]: "one", contentType: "text/plain", hidden: "s3cret", one: { p: "in", q: "text", plain: "pl" } });
    expect(item.ok, JSON.stringify(item)).toBe(true);
    expect((await service.updateItem(item.value.id, { [changed]: "two" })).ok).toBe(true);
    const bridge = await service.createBridge({ tag: "t", span: 7, pin: "9876", x: "bx" });
    expect(bridge.ok, JSON.stringify(bridge)).toBe(true);

    const trail = rows(client, "SELECT * FROM audit_entry ORDER BY rowid").map((r) => ({
      name: r["object_name"], action: r["action"], before: JSON.parse(String(r["values_before"])), after: JSON.parse(String(r["values_after"])),
    }));
    expect(trail.map((r) => [r.name, r.action])).toEqual([
      ["acme::doors::Item", "create"], ["acme::doors::Item", "update"], ["acme::doors::Bridge", "create"],
    ]);
    const [create, update, subtype] = trail;
    expect(create!.after).toMatchObject({ item_id: 1, [recordedAs]: "one", "content-type": "text/plain", many: { q: "in", p: "text", "plain-x": "pl" } });
    expect(Object.keys(create!.after)).not.toContain("shown");
    expect(JSON.stringify(trail)).not.toContain("s3cret");
    expect([update!.before, update!.after]).toEqual([{ [recordedAs]: "one" }, { [recordedAs]: "two" }]);
    expect(subtype!.after).toMatchObject({ asset_id: 1, "@kind": "Bridge", "tag-x": "t", bridge_span: 7, y: "bx" });
    expect(JSON.stringify(subtype)).not.toContain("9876");
    proveCase(`json-name-conformance/doors/language#${c.name}`);
  });
});

test("client-calls: the API client takes and answers JSON names, as the published schemas describe them", async () => {
  const { cases } = JSON.parse(readFileSync(join(DOORS_DIR, "screens.json"), "utf8")) as { cases: Row[] };
  const c = cases.find((entry) => entry["name"] === "client-calls")!;
  const { createLabelsClient } = await load(auditedDoors, "acme/doors/client/LabelsClient.ts");
  const asked: Row[] = [];
  const client = createLabelsClient({
    baseUrl: "http://service",
    fetch: async (url: string, init: RequestInit) => {
      asked.push({ url, method: init.method, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify(c["reply"]), { status: 200 });
    },
  });
  expect(await client[c["operation"] as string](c["id"], c["input"])).toEqual({ ok: true, status: 200, value: c["reply"] });
  expect(asked).toEqual([{ url: `http://service${c["path"]}`, method: "PUT", body: c["sent"] }]);

  const keys = (schema: { properties: Row }): string[] => Object.keys(schema.properties).sort();
  const wanted = [...(c["create"] as string[])].sort();
  expect(keys(JSON.parse(read("schemas/acme/doors/Item.create.schema.json")))).toEqual(wanted);
  expect(keys(JSON.parse(read("openapi.json")).components.schemas["ItemCreate"])).toEqual(wanted);
  proveCase("json-name-conformance/doors/screens#client-calls");
});

describe("rows, without a route", () => {
  test("typescript-query-rows: query functions and export files use the model's names", async () => {
    const c = languageCase("typescript-query-rows");
    const row = c["row"] as Row;
    const { client, db } = await load(generated, "db.ts");
    client.exec(await tablesOf(root));
    const { createItem, findItemById, listItems, updateItem } = await load(generated, "acme/doors/Item.queries.ts");
    const { ItemExport } = await load(generated, "acme/doors/Item.export.ts");

    const { id: _, ...values } = row;
    const { id } = await createItem(db, { ...values, one: { p: "in", q: "text", plain: "pl" } });
    expect(await findItemById(db, id)).toMatchObject({ ...values, id, one: { p: "in", q: "text", plain: "pl" } });
    // The stored document keeps its JSON names, as every language writes it.
    expect(JSON.parse(String(rows(client, "SELECT one FROM items")[0]!["one"]))).toEqual({ q: "in", p: "text", "plain-x": "pl" });
    expect(await updateItem(db, id, { a: "three" })).toMatchObject({ a: "three", b: row["b"] });
    await updateItem(db, id, { a: row["a"] });

    const [header, line] = (ItemExport.csv(await listItems(db)) as string).split(/\r?\n/);
    const cells = new Map(header!.split(",").map((name, i) => [name, line!.split(",")[i]]));
    const { ItemExportColumns } = await load(generated, "acme/doors/Item.export.ts");
    for (const { name, header: jsonName } of ItemExportColumns as { name: string; header: string }[]) {
      expect(cells.get(jsonName), jsonName).toBe(String(row[name]));
    }
    proveCase(`json-name-conformance/doors/language#${c.name}`);
  });

  test("typescript-reads-without-a-library: the plain readers and node:sqlite read the same row", async () => {
    // `node:sqlite` is Node's, so Node runs this half: it stores what the plain reader took, and
    // hands back its own row beside the text it stored.
    const { ItemJsonNames } = (await load(generated, "acme/doors/Item.ts")) as { ItemJsonNames: JsonNames };
    const { parseItemCreate, parseItem } = await load(generated, "acme/doors/Item.plain.ts");
    const sent = { b: "one", a: "label", txt: 5, num: "five", "content-type": "text/plain", "geo.lat": "51.5", many: { q: "in", p: "text", "plain-x": "pl" }, "bag-x": { p: { q: "bp", p: "bag", "plain-x": "pb" } } };
    const taken = parseItemCreate(sent);
    expect(taken).toMatchObject({ ok: true, value: sent });
    expect(parseItemCreate({ a: "x", "content-type": "t", many: {} })).toMatchObject({ ok: false });

    writeFileSync(join(generated.dir, "driver.ts"), `
import { DatabaseSync } from "node:sqlite";
import * as items from "./acme/doors/Item.sqlite";
const db = new DatabaseSync(":memory:");
db.exec(${JSON.stringify(await tablesOf(root))});
const made = items.createItem(db, ${JSON.stringify(fromJson(ItemJsonNames, taken.value))});
const patched = items.updateItem(db, made.id, { num: 6, one: { p: "in", q: "changed", plain: "pl" } });
const stored = db.prepare("SELECT one, bag FROM items").get();
console.log(JSON.stringify({ made, patched, listed: items.listItems(db, { num: { eq: 6 } }), stored: [JSON.parse(stored.one), JSON.parse(stored.bag)] }));
`);
    const built = await Bun.build({ entrypoints: [join(generated.dir, "driver.ts")], target: "node", conditions: ["bun"], outdir: generated.dir, naming: "driver.mjs" });
    expect(built.success).toBe(true);
    const run = spawnSync("node", [join(generated.dir, "driver.mjs")], { encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
    const { made, patched, listed, stored } = JSON.parse(run.stdout) as { made: Row; patched: Row; listed: Row[]; stored: Row[] };
    expect(made).toMatchObject({ a: "one", b: "label", num: 5, txt: "five", geoLat: "51.5", one: { p: "in", q: "text", plain: "pl" }, bag: { p: { p: "bp", q: "bag", plain: "pb" } } });
    expect(patched).toMatchObject({ a: "one", num: 6, one: { p: "in", q: "changed", plain: "pl" } });
    expect(listed).toEqual([patched]);
    expect(stored).toEqual([{ q: "in", p: "changed", "plain-x": "pl" }, { p: { q: "bp", p: "bag", "plain-x": "pb" } }]);
    // The row, on its way out, is what the plain reader of a reply takes.
    expect(parseItem(toJson(ItemJsonNames, made))).toMatchObject({ ok: true, value: sent });
    proveCase("json-name-conformance/doors/language#typescript-reads-without-a-library");
  });
});

describe("a body the generated tests send", () => {
  for (const c of ofKind("security-tests")) {
    test(`${c.name}: a create body is keyed by JSON name`, () => {
      const object = root.findObject(c.object!)!;
      expect(Object.keys(samplePayloadForInput(object)).sort()).toEqual([...c.createBodyKeys!].sort());
      // The plan sends that sample to a declared operation; a derived create gets an empty body.
      const { routes } = securityTestPlan(root, { apiPrefix: DOORS.apiPrefix });
      expect(Object.keys(routes.find((r) => r.operationName === "relabel")!.sampleBody!)).toEqual(["q"]);
      proveDoor(c);
    });
  }
});
