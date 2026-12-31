// JSON names at the metadata-driven border (ADR-0079): ObjectManager works in model names, its
// mount converts what crosses HTTP, and a stored document keeps JSON names under every driver.
import { describe, expect, test } from "bun:test";
import Database from "bun:sqlite";
import Fastify from "fastify";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { customType, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { documentFromJson, documentToJson, type JsonNames } from "@metaobjectsdev/metadata/json-names";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { drizzleDriver, inMemoryDriver } from "../src/drivers/index.js";
import { mountCrudRoutes } from "../src/fastify/index.js";
import { ObjectManager, type PersistenceDriver } from "../src/index.js";
import { jsonBody, jsonQuery, queryInput, sendOpResult } from "../src/service/fastify.js";
import { listRows, Refusal, validateBody } from "../src/service/index.js";

const MODEL = { "metadata.root": { package: "p", children: [
  { "object.value": { name: "Range", children: [
    { "field.int": { name: "from", "@jsonName": "to" } },
    { "field.int": { name: "to", "@jsonName": "from" } },
  ] } },
  { "object.entity": { name: "Item", children: [
    { "source.rdb": { "@table": "items" } },
    { "field.long": { name: "id", "@jsonName": "item_id" } },
    { "field.string": { name: "a", "@jsonName": "b", "@filterable": true } },
    { "field.string": { name: "b", "@jsonName": "a", "@filterable": true } },
    { "field.object": { name: "range", "@objectRef": "Range" } },
    { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
  ] } },
] } };

const Range: JsonNames = { fields: { from: "to", to: "from" } };
const Item: JsonNames = { fields: { id: "item_id", a: "b", b: "a", range: "range" }, nested: { range: { names: () => Range } } };

async function root(): Promise<MetaRoot> {
  const r = await new MetaDataLoader().load([new InMemoryStringSource(JSON.stringify(MODEL))]);
  expect(r.errors).toEqual([]);
  return r.root;
}

const generatedRange = customType<{ data: unknown; driverData: unknown }>({
  dataType: () => "text",
  toDriver: (value) => JSON.stringify(documentToJson({ names: () => Range }, value)),
  fromDriver: (value) => documentFromJson({ names: () => Range }, typeof value === "string" ? JSON.parse(value) : value),
});
const columns = { id: integer("id").primaryKey({ autoIncrement: true }), a: text("a"), b: text("b") };
const items = sqliteTable("items", { ...columns, range: generatedRange("range") });

function database(): Database {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, a TEXT, b TEXT, range TEXT)");
  return db;
}

describe("ObjectManager", () => {
  test("a stored document has JSON names, also in a generated table that converts its own", async () => {
    const db = database();
    const orm = drizzle(db);
    const om = new ObjectManager({ metadata: await root(), driver: drizzleDriver({ db: orm, schema: { items }, dialect: "sqlite" }) as PersistenceDriver });
    const made = await om.create("Item", { a: "A", b: "B", range: { from: 1, to: 2 } });
    expect(made["range"]).toEqual({ from: 1, to: 2 });
    expect(db.query("SELECT range FROM items").get()).toEqual({ range: '{"to":1,"from":2}' });
    expect(orm.select().from(items).all()[0]?.range).toEqual({ from: 1, to: 2 });
    orm.insert(items).values({ a: "x", range: { from: 3, to: 4 } }).run();
    expect((await om.findMany("Item")).map((row) => row["range"])).toEqual([{ from: 1, to: 2 }, { from: 3, to: 4 }]);
  });

  test("the mount converts the body, the reply, the query words and the error paths", async () => {
    const om = new ObjectManager({ metadata: await root(), driver: inMemoryDriver() });
    const app = Fastify();
    const range = z.object({ from: z.number(), to: z.number().max(9) });
    const allow = { a: { ops: ["eq"], kind: "string", leadingWildcard: false }, b: { ops: ["eq"], kind: "string", leadingWildcard: false } } as never;
    mountCrudRoutes({
      fastify: app, path: "/items", entity: "Item", om: async () => om,
      insertSchema: z.object({ a: z.string(), b: z.string(), range }), updateSchema: z.object({ a: z.string().optional() }),
      filterAllowlist: allow, sortAllowlist: { a: {}, b: {} },
    });
    const sent = { b: "A", a: "B", range: { to: 1, from: 2 } };
    const made = await app.inject({ method: "POST", url: "/items", payload: sent });
    expect(made.json()).toEqual({ item_id: 1, ...sent });
    expect(await om.findById("Item", 1)).toEqual({ id: 1, a: "A", b: "B", range: { from: 1, to: 2 } });
    expect((await app.inject("/items/1")).json()).toEqual({ item_id: 1, ...sent });
    expect((await app.inject("/items?filter[b][eq]=A&sort=a:asc")).json()).toEqual([{ item_id: 1, ...sent }]);
    expect((await app.inject("/items?filter[a][eq]=A")).json()).toEqual([]);
    const refused = await app.inject({ method: "POST", url: "/items", payload: { ...sent, range: { to: 1, from: 99 } } });
    expect(refused.json().issues.map((issue: { path: unknown }) => issue.path)).toEqual([["range", "from"]]);
    const patched = await app.inject({ method: "PATCH", url: "/items/1", payload: { b: "A2" } });
    expect(patched.json()).toMatchObject({ b: "A2", a: "B" });
  });
});

describe("a service's transport", () => {
  const schema = z.object({ a: z.string(), b: z.string().optional() });
  const rules = { knownFields: ["a", "b"] };
  function refusal(run: () => unknown): unknown {
    try {
      run();
    } catch (error) {
      if (error instanceof Refusal) return error.body;
      throw error;
    }
    throw new Error("not refused");
  }

  test("the service reads model names and its refusal says the sent ones, through a copy and a hook", () => {
    const body = jsonBody(Item, { b: "A", a: "B" });
    expect(validateBody(schema, body, rules)).toEqual({ a: "A", b: "B" });
    expect(refusal(() => validateBody(schema, { ...(body as object), id: 4 }, rules))).toEqual({ error: "unknown_fields", fields: ["item_id"] });
    const invalid = jsonBody(Item, { b: 1 });
    const issues = (error: unknown) => (error as { issues: { path: unknown }[] }).issues.map((issue) => issue.path);
    expect(issues(refusal(() => validateBody(schema, { ...(invalid as object) }, rules)))).toEqual([["b"]]);
    expect(issues(refusal(() => validateBody(schema, { a: 1 }, rules, invalid)))).toEqual([["b"]]);
    expect(issues(refusal(() => validateBody(schema, { a: 1 }, rules)))).toEqual([["a"]]);
  });

  test("a key that is no JSON name is refused, a sibling's is dropped", () => {
    const names: JsonNames = { fields: { a: "x" } };
    const family: JsonNames = { fields: { a: "x", b: "y" } };
    expect(refusal(() => validateBody(schema, jsonBody(names, { x: "1", a: "2", zz: 1 }), rules))).toEqual({ error: "unknown_fields", fields: ["a", "zz"] });
    expect(validateBody(schema, jsonBody(names, { x: "1", y: "2" }, family), rules)).toEqual({ a: "1" });
    expect(validateBody(schema, jsonBody(names, { x: "1", zz: "2" }), {})).toEqual({ a: "1" });
  });

  test("a list query carries its words' table to listRows; a caller in the process writes field names", async () => {
    const orm = drizzle(database());
    orm.insert(items).values([{ a: "A", b: "B" }, { a: "C", b: "D" }]).run();
    const spec = {
      dialect: "sqlite", idColumn: "id", sortAllowlist: { a: {} },
      filterAllowlist: { a: { ops: ["eq"], kind: "string", leadingWildcard: false } },
    } as never;
    const ids = async (query: Record<string, unknown>) => (await listRows(orm, items, query, spec)).rows.map((row) => row["id"]);
    expect(await ids({ filter: { a: { eq: "A" } } })).toEqual([1]);
    expect(await ids(jsonQuery(Item, { filter: { b: { eq: "A" } } }))).toEqual([1]);
    expect(await ids(jsonQuery(Item, { sort: "b:desc" }))).toEqual([2, 1]);
  });

  test("a query-string input is read by its JSON names, and the reply is written in them", () => {
    expect(queryInput("b=1&a=x&c=2", { a: "number" }, undefined, Item)).toEqual({ b: 1, a: "x", c: "2" });
    const out: unknown[] = [];
    const reply = { code: () => reply, send: (body: unknown) => out.push(body) } as never;
    sendOpResult(reply, { ok: true, value: [{ id: 1, a: "A" }] }, 200, undefined, Item);
    expect(out).toEqual([[{ item_id: 1, b: "A" }]]);
  });
});
