// nodeSqliteQueriesFile(): the generated `<Entity>.sqlite.ts` functions over a real in-memory
// `node:sqlite` database, held to the Drizzle queries and the Hono routes generated from the same
// model. Bun has no `node:sqlite`, so a driver module is bundled and run once by Node; it makes each
// call against both stacks, each with its own database, and prints what came back.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { buildProjectionViews } from "../src/index.js";
import { emit, planOffline } from "@metaobjectsdev/migrate-ts";
import { nodeSqliteQueriesFile } from "../src/generators/node-sqlite-queries-file.js";
import { defineConfig, type OutputLayout } from "../src/metaobjects-config.js";
import { entityFile } from "../src/reference/entity.js";
import { queriesFile } from "../src/reference/queries.js";
import { routesFileHono } from "../src/reference/routes-hono.js";
import { runGen } from "../src/runner.js";
import { removeTree } from "../src/scratch-dir.js";

const key = { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } };
const id = { "field.long": { name: "id" } };
const list = { "@filterable": true, "@sortable": true };

const MODEL = JSON.stringify({
  "metadata.root": { package: "acme::shop", children: [
    { "object.value": { name: "Address", children: [
      { "field.string": { name: "street" } },
      { "field.string": { name: "city", ...list } },
    ] } },
    { "object.value": { name: "Dimensions", children: [
      { "field.int": { name: "width", "@required": true } },
      { "field.string": { name: "unit" } },
    ] } },
    { "object.entity": { name: "Store", children: [
      { "source.rdb": { "@table": "shop_stores" } },
      id, key,
      { "field.string": { name: "name", "@required": true, ...list } },
      { "field.object": { name: "home", "@objectRef": "Address", "@storage": "flattened" } },
      { "identity.secondary": { name: "nameKey", "@fields": "name" } },
    ] } },
    { "object.entity": { name: "Item", children: [
      { "source.rdb": { "@table": "items" } },
      id, key,
      { "field.string": { name: "name", "@required": true, "@column": "item's name", ...list } },
      { "field.long": { name: "storeId", ...list } },
      { "field.int": { name: "score", ...list } },
      { "field.long": { name: "views", ...list } },
      { "field.double": { name: "weight", ...list } },
      { "field.decimal": { name: "price", "@precision": 12, "@scale": 2, ...list } },
      { "field.boolean": { name: "active", "@required": true, "@default": true, ...list } },
      { "field.enum": { name: "status", "@values": ["draft", "live"], ...list } },
      { "field.enum": { name: "level", "@values": ["low", "high"], "@intValueMap": { low: 10, high: 20 }, ...list } },
      { "field.string": { name: "tags", isArray: true } },
      { "field.date": { name: "born", ...list } },
      { "field.timestamp": { name: "seenAt", ...list } },
      { "field.timestamp": { name: "localAt", "@localTime": true, ...list } },
      { "field.duration": { name: "wait" } },
      { "field.int": { name: "rank", "@default": 3 } },
      { "field.object": { name: "size", "@objectRef": "Dimensions", "@storage": "jsonb" } },
      { "field.object": { name: "parts", "@objectRef": "Dimensions", "@storage": "jsonb", isArray: true } },
      { "field.map": { name: "extras", "@valueType": "int" } },
      { "field.timestamp": { name: "createdAt", "@autoSet": "onCreate" } },
      { "field.timestamp": { name: "updatedAt", "@autoSet": "onUpdate" } },
      { "identity.reference": { name: "storeRef", "@fields": "storeId", "@references": "Store" } },
      { "relationship.association": { name: "store", "@cardinality": "one", "@objectRef": "Store" } },
    ] } },
    { "object.entity": { name: "Token", children: [
      { "source.rdb": { "@table": "tokens" } },
      { "field.uuid": { name: "id" } },
      { "field.string": { name: "label" } },
      { "identity.primary": { name: "pk", "@fields": "id", "@generation": "uuid" } },
    ] } },
    // Fields named like the list options they are filtered beside.
    { "object.entity": { name: "Slot", children: [
      { "source.rdb": { "@table": "slots" } },
      id, key,
      { "field.int": { name: "sort", ...list } },
      { "field.int": { name: "limit", ...list } },
      { "field.string": { name: "offset", ...list } },
      // A parameter may not take the name of the finder's own local, or a reserved word.
      { "field.int": { name: "row" } },
      { "field.enum": { name: "class", "@values": ["a", "b"] } },
      { "identity.secondary": { name: "place", "@fields": ["row", "class"] } },
      { "identity.secondary": { name: "samePlace", "@fields": ["row", "class"] } },
      { "identity.secondary": { name: "live", "@fields": ["offset"], "@where": "sort > 0" } },
    ] } },
    { "object.entity": { name: "Parcel", children: [
      { "source.rdb": { "@table": "parcels", "@role": "primary" } },
      { "source.rdb": { "@kind": "view", "@view": "v_parcels", "@role": "replica" } },
      id, key,
      { "field.string": { name: "ref", ...list } },
      { "field.long": { name: "storeId" } },
      { "field.string": { name: "storeName", ...list, children: [{ "origin.passthrough": { "@from": "Store.name", "@via": "Parcel.store" } }] } },
      { "identity.reference": { name: "storeRef", "@fields": "storeId", "@references": "Store" } },
      { "relationship.association": { name: "store", "@cardinality": "one", "@objectRef": "Store" } },
      { "identity.secondary": { name: "refKey", "@fields": "ref" } },
    ] } },
    { "object.projection": { name: "StoreCard", children: [
      { "source.rdb": { "@kind": "view", "@view": "v_store_card" } },
      { "field.long": { name: "id", extends: "Store.id" } },
      { "field.string": { name: "name", extends: "Store.name", ...list } },
      { "identity.primary": { name: "pk", extends: "Store.pk" } },
      { "identity.secondary": { name: "nameKey", extends: "Store.nameKey" } },
    ] } },
    { "object.entity": { name: "Payment", "@discriminator": "kind", children: [
      { "source.rdb": { "@table": "payments" } },
      id, key,
      { "field.enum": { name: "kind", "@values": ["Card", "Cash"], "@required": true, ...list } },
      { "field.int": { name: "cents", "@required": true, ...list } },
      { "field.string": { name: "receipt" } },
      { "identity.secondary": { name: "receiptKey", "@fields": "receipt" } },
    ] } },
    { "object.entity": { name: "CardPayment", extends: "Payment", "@discriminatorValue": "Card", children: [
      { "field.string": { name: "last4", "@required": true, ...list } },
      { "field.string": { name: "token" } },
      { "identity.secondary": { name: "tokenKey", "@fields": "token" } },
    ] } },
    { "object.entity": { name: "CashPayment", extends: "Payment", "@discriminatorValue": "Cash", children: [
      { "field.boolean": { name: "changeGiven" } },
    ] } },
  ] },
});

const DRIVER = String.raw`
import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { Hono } from "hono";
import * as sStore from "./sqlite/Store.sqlite";
import * as sItem from "./sqlite/Item.sqlite";
import * as sToken from "./sqlite/Token.sqlite";
import * as sSlot from "./sqlite/Slot.sqlite";
import * as sParcel from "./sqlite/Parcel.sqlite";
import * as sCard from "./sqlite/StoreCard.sqlite";
import * as sPayment from "./sqlite/Payment.sqlite";
import * as dStore from "./drizzle/Store.queries";
import * as dItem from "./drizzle/Item.queries";
import * as dToken from "./drizzle/Token.queries";
import * as dSlot from "./drizzle/Slot.queries";
import * as dParcel from "./drizzle/Parcel.queries";
import * as dCard from "./drizzle/StoreCard.queries";
import * as dPayment from "./drizzle/Payment.queries";
import { registerItemRoutes } from "./drizzle/Item.routes.hono";
import { registerPaymentRoutes } from "./drizzle/Payment.routes.hono";
import { registerParcelRoutes } from "./drizzle/Parcel.routes.hono";
import { registerSlotRoutes } from "./drizzle/Slot.routes.hono";
import { registerStoreRoutes } from "./drizzle/Store.routes.hono";
import SCHEMA from "./schema.json";

const mine = new DatabaseSync(":memory:");
const theirs = new DatabaseSync(":memory:");
mine.exec(SCHEMA.sql);
theirs.exec(SCHEMA.sql);
const orm = drizzle(async (sql, params, method) => {
  const statement = theirs.prepare(sql);
  statement.setReturnArrays(true);
  if (method === "run") { statement.run(...params); return { rows: [] }; }
  const rows = statement.all(...params);
  return { rows: method === "get" ? rows[0] : rows };
});
const app = new Hono();
registerItemRoutes(app, { db: orm });
registerPaymentRoutes(app, { db: orm });
registerParcelRoutes(app, { db: orm });
registerStoreRoutes(app, { db: orm });
registerSlotRoutes(app, { db: orm });

const S = { ...sStore, ...sItem, ...sToken, ...sSlot, ...sParcel, ...sCard, ...sPayment };
const D = { ...dStore, ...dItem, ...dToken, ...dSlot, ...dParcel, ...dCard, ...dPayment };
const out = { functions: { mine: Object.keys(S).sort(), theirs: Object.keys(D).sort() }, calls: [], lists: [], refused: {}, extra: {} };
const attempt = async (f) => { try { return { value: await f() }; } catch (e) { return { threw: true, message: String(e.message).slice(0, 200) }; } };
const call = async (fn, ...args) => {
  const a = await attempt(() => S[fn](mine, ...args));
  const b = await attempt(() => D[fn](orm, ...args));
  out.calls.push({ name: fn + JSON.stringify(args), mine: a, theirs: b });
  return a.value;
};
const listed = async (fn, path, query, opts) => {
  const response = await app.request(path + "?limit=50&" + query);
  out.lists.push({ name: fn + " " + query, mine: await attempt(() => S[fn](mine, { limit: 50, ...opts })), status: response.status, theirs: await response.json() });
};
const refused = (name, f) => { try { f(); out.refused[name] = "accepted"; } catch (e) { out.refused[name] = e.constructor.name + ": " + e.message; } };

await call("createStore", { name: "North", homeStreet: "1 Quay", homeCity: "Bergen" });
await call("createStore", { name: "South" });
const full = {
  name: "Lamp", storeId: 1, score: 3, views: 9007199254740991, weight: 1.5, price: "10.50", active: false, status: "live",
  level: "high", tags: ["a", "b"], born: "2020-02-29", seenAt: "2026-01-02T03:04:05.678Z", localAt: "2026-01-02T03:04:05",
  wait: "PT1H30M", size: { width: 4, unit: "cm" }, parts: [{ width: 1 }, { width: 2, unit: "in" }], extras: { a: 1 },
};
await call("createItem", full);
await call("createItem", { name: "a_b*[x]?" , storeId: 2, score: 1, price: 2, status: "draft", level: "low", tags: [], born: "2019-01-01", seenAt: "2025-01-01T02:00:00+02:00" });
await call("createItem", { name: "lamp", storeId: 1, weight: 0.1, price: "0.30" });
await call("createItem", { name: "Desk'); DROP TABLE items;--", score: 7, views: 0 });
await call("createItem", { name: null });
await call("createItem", { name: "bad", score: null });
await call("createItem", { name: "Emptied", rank: null, createdAt: null, updatedAt: null, size: null, tags: null });
await call("createItem", { name: "bad", active: null });
await call("createItem", { score: 1 });
await call("createItem", { name: "bad", status: "gone" });
await call("createItem", { name: "bad", level: "middle" });
await call("createItem", { name: "bad", score: "three" });
await call("createItem", { name: "bad", storeId: 99 });
await call("insertPreservingItem", { name: "Stamped", createdAt: null });
await call("insertPreservingItem", { name: "Old", createdAt: "2001-01-01T00:00:00Z", updatedAt: "2002-01-01T00:00:00Z" });
await call("findItemById", 1);
await call("findItemById", 404);
await call("listItems");
await call("listItems", { limit: 2 });
await call("listItems", { limit: 2, offset: 1 });
await call("updateItem", 2, { name: "Renamed", score: null, active: false, tags: ["z"], size: { width: 9 }, level: "high" });
await call("updateItem", 2, {});
await call("updateItem", 404, { name: "x" });
await call("updateItem", 2, { name: null });
await call("findItemsByStore", 1);
await call("findItemsByStoreIn", [1, 2]);
await call("findItemsByStoreIn", [2]);
await call("findItemsByStoreIn", []);
await call("findStoreById", 1);
await call("updateStore", 1, { homeCity: "Oslo" });
await call("listStores");
await call("listStoreCards");
await call("findStoreCardById", 2);
await call("createParcel", { ref: "P1", storeId: 1 });
await call("createParcel", { ref: "P2" });
await call("updateParcel", 2, { storeId: 2 });
await call("updateParcel", 2, {});
await call("updateParcel", 404, { ref: "x" });
await call("findParcelsByStore", 1);
await call("listParcels");
await call("deleteParcelById", 1);
await call("findParcelById", 1);
await call("createCardPayment", { kind: "Card", cents: 500, last4: "4242" });
await call("createCashPayment", { kind: "Cash", cents: 300, changeGiven: true });
await call("createCashPayment", { kind: "Cash", cents: 100 });
await call("createCardPayment", { kind: "Card", cents: 100 });
await call("listPayments");
await call("findPaymentById", 2);
await call("listCardPayments");
await call("listCashPayments", { limit: 1 });
await call("findCardPaymentById", 1);
await call("findCardPaymentById", 2);
await call("updateCashPaymentById", 2, { cents: 301 });
await call("updateCardPaymentById", 2, { cents: 1 });
await call("deleteCardPaymentById", 2);

const f = (field, op, value) => "filter[" + field + "][" + op + "]=" + encodeURIComponent(value);
const items = (query, opts) => listed("listItems", "/items", query, opts);
await items("sort=score:asc", { sort: "score:asc" });
await items("sort=score:desc", { sort: "score:desc" });
await items("sort=price", { sort: "price" });
await items("sort=name:asc&offset=1", { sort: "name:asc", offset: 1 });
await items(f("name", "eq", "Lamp"), { name: "Lamp" });
await items(f("name", "ne", "Lamp"), { name: { ne: "Lamp" } });
await items(f("name", "like", "La%"), { name: { like: "La%" } });
await items(f("name", "like", "Desk'_;%"), { name: { like: "Desk'_;%" } });
await items(f("name", "in", "Lamp,lamp"), { name: { in: ["Lamp", "lamp"] } });
await items(f("score", "gte", "3") + "&" + f("score", "lt", "7"), { score: { gte: 3, lt: 7 } });
await items(f("score", "isNull", "true"), { score: { isNull: true } });
await items(f("score", "isNull", "false"), { score: { isNull: false } });
await items(f("price", "gt", "0.3"), { price: { gt: "0.3" } });
await items(f("price", "eq", "10.5"), { price: "10.5" });
await items(f("weight", "lte", "1.5"), { weight: { lte: 1.5 } });
await items(f("active", "eq", "false"), { active: false });
await items(f("status", "eq", "live"), { status: "live" });
await items(f("level", "eq", "high"), { level: "high" });
await items(f("born", "gte", "2020-01-01"), { born: { gte: "2020-01-01" } });
await items(f("seenAt", "eq", "2025-01-01T00:00:00Z"), { seenAt: "2025-01-01T00:00:00Z" });
await items(f("seenAt", "gt", "2025-06-01T00:00:00+02:00"), { seenAt: { gt: "2025-06-01T00:00:00+02:00" } });
await items("filter[or][0][name][eq]=Lamp&filter[or][1][score][eq]=7", { or: [{ name: "Lamp" }, { score: 7 }] });
await items("filter[and][0][storeId][eq]=1&filter[and][1][active][eq]=true", { and: [{ storeId: 1 }, { active: true }] });
await listed("listStores", "/stores", f("homeCity", "eq", "Oslo"), { homeCity: "Oslo" });
await listed("listParcels", "/parcels", f("storeName", "eq", "South"), { storeName: "South" });
await listed("listPayments", "/payments", f("cents", "gt", "100") + "&sort=cents:desc", { cents: { gt: 100 }, sort: "cents:desc" });
await call("createSlot", { sort: 1, limit: 10, offset: "a" });
await call("createSlot", { sort: 2, limit: 20, offset: "b" });
await call("createSlot", { sort: 3, limit: 20, offset: "c" });
await listed("listSlots", "/slots", "filter[and][0][limit][eq]=20&sort=sort:desc&offset=1", { and: [{ limit: 20 }], sort: "sort:desc", offset: 1 });
await listed("listSlots", "/slots", "filter[or][0][sort][eq]=1&filter[or][1][offset][eq]=c", { or: [{ sort: 1 }, { offset: "c" }] });

// The same refusals, by the function and by the route.
const bad = async (name, query, opts) => {
  refused(name, () => S.listItems(mine, opts));
  out.extra[name] = (await app.request("/items?" + query)).status;
};
await bad("unknown filter field", f("nope", "eq", "1"), { nope: 1 });
await bad("field that is not filterable", f("wait", "eq", "PT1H"), { wait: "PT1H" });
await bad("SQL as a filter field", f('name" = 1 OR 1=1 --', "eq", "1"), { ['name" = 1 OR 1=1 --']: 1 });
await bad("unknown operator", f("score", "regex", "1"), { score: { regex: 1 } });
await bad("operator the field lacks", f("active", "gt", "true"), { active: { gt: true } });
await bad("unknown sort field", "sort=nope:asc", { sort: "nope:asc" });
await bad("SQL as a sort field", "sort=" + encodeURIComponent("name; DROP TABLE items:asc"), { sort: "name; DROP TABLE items:asc" });
await bad("unknown sort order", "sort=name:up", { sort: "name:up" });
await bad("leading wildcard", f("name", "like", "%amp"), { name: { like: "%amp" } });
await bad("unknown enum member", f("status", "eq", "gone"), { status: "gone" });
refused("inherited object key", () => S.listItems(mine, { constructor: 1 }));
refused("limit over the ceiling", () => S.listItems(mine, { limit: 1001 }));
refused("limit at the ceiling", () => S.listItems(mine, { limit: 1000 }));
refused("negative offset", () => S.listItems(mine, { offset: -1 }));
refused("too many IN values", () => S.listItems(mine, { score: { in: Array.from({ length: 101 }, (_, i) => i) } }));

// Drizzle's own OFFSET without a LIMIT is a SQLite syntax error, so this has no counterpart.
out.extra.offsetAlone = S.listItems(mine, { offset: 3 }).map((i) => i.id);
// Backslash-escaped LIKE wildcards match literally in both node:sqlite and Drizzle.
await call("createItem", { name: "%off_1\\x" });
const w1Id = out.calls.at(-1).mine.value.id;
await call("createItem", { name: "%offX1x" });
const w2Id = out.calls.at(-1).mine.value.id;
await items(f("name", "like", "\\%off\\_1\\x"), { name: { like: "\\%off\\_1\\x" } });
await items(f("name", "like", "\\%off_1%"), { name: { like: "\\%off_1%" } });
await call("deleteItemById", w1Id);
await call("deleteItemById", w2Id);
// The create names the subtype, whatever kind the data carries.
out.extra.pinned = S.createCashPayment(mine, { kind: "Card", cents: 1 }).kind;
const token = S.createToken(mine, { label: "t" });
out.extra.uuid = token.id;
out.extra.uuidFound = S.findTokenById(mine, token.id);
mine.exec("UPDATE items SET views = 9007199254740993 WHERE id = 1");
refused("an integer no number holds", () => S.findItemById(mine, 1));
refused("a stored int no member has", () => { mine.exec("PRAGMA ignore_check_constraints = ON; UPDATE items SET level = 99 WHERE id = 3"); S.findItemById(mine, 3); });
mine.exec("UPDATE items SET price = 1e21 WHERE id = 4");
out.extra.bigDecimal = S.findItemById(mine, 4).price;
// Keys, which the Drizzle module has no finder for.
S.createCardPayment(mine, { cents: 7, last4: "1111", receipt: "R1", token: "T1" });
S.createSlot(mine, { sort: 4, row: 5, class: "a" });
S.createSlot(mine, { sort: 5, row: 5, class: "b" });
S.createParcel(mine, { ref: "P9", storeId: 2 });
out.extra.byKey = [
  S.findStoreByName(mine, "South")?.id, S.findStoreByName(mine, "Nowhere"), S.findStoreCardByName(mine, "South")?.id,
  S.findSlotByRowAndClass(mine, 5, "b")?.sort, S.findSlotByRowAndClass(mine, 5, "c' OR 1=1")?.sort,
  S.findParcelByRef(mine, "P9")?.storeName,
  S.findPaymentByReceipt(mine, "R1")?.last4, S.findCardPaymentByReceipt(mine, "R1")?.last4, S.findCashPaymentByReceipt(mine, "R1"),
  S.findCardPaymentByToken(mine, "T1")?.last4,
].map((v) => v ?? null);
// Pages over equal sort values, joined, are the rows in key order, although an index holds them otherwise.
mine.exec("CREATE INDEX slot_ties ON slots (\"limit\" ASC, id DESC)");
for (let i = 0; i < 6; i += 1) S.createSlot(mine, { limit: 77, sort: 100 - i });
const paged = (sort) => [0, 2, 4].flatMap((offset) => S.listSlots(mine, { and: [{ limit: 77 }], sort, limit: 2, offset })).map((r) => r.sort);
out.extra.ties = [paged("limit:asc"), paged("limit:desc")];
out.extra.itemsLeft = mine.prepare("SELECT count(*) AS n FROM items").get().n;
console.log(JSON.stringify(out));
`;

interface Outcome { readonly value?: unknown; readonly threw?: true; readonly message?: string }
interface Report {
  readonly functions: { readonly mine: string[]; readonly theirs: string[] };
  readonly calls: { readonly name: string; readonly mine: Outcome; readonly theirs: Outcome }[];
  readonly lists: { readonly name: string; readonly mine: Outcome; readonly status: number; readonly theirs: unknown }[];
  readonly refused: Record<string, string>;
  readonly extra: Record<string, unknown>;
}

async function load(model: string = MODEL): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([new InMemoryStringSource(model, { id: "shop.json" })]);
  expect(errors).toEqual([]);
  return root;
}

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => removeTree(d)));

function scratch(): string {
  const dir = mkdtempSync(join(import.meta.dir, "tmp-node-sqlite-"));
  dirs.push(dir);
  return dir;
}

async function generate(outDir: string, root: MetaRoot, generators: ReturnType<typeof entityFile>[], outputLayout: OutputLayout = "flat"): Promise<void> {
  await runGen({
    config: defineConfig({ outDir, dialect: "sqlite", extStyle: "none", dbImport: "../db", outputLayout, generators }),
    metadata: root,
    projectRoot: outDir,
  });
}

/** SQLite's NUMERIC gives Drizzle a number where these functions give the declared text. */
function comparable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(comparable);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => {
    if (k === "price" && v !== null) return [k, Number(v)];
    // Stamped at each stack's own moment; an imported (preserved) one is in the past.
    if ((k === "createdAt" || k === "updatedAt") && typeof v === "string" && v > "2020") return [k, "now"];
    return [k, comparable(v)];
  }));
}

describe("node:sqlite queries match the generated Drizzle queries and routes", () => {
  let report: Report;
  beforeAll(async () => {
    const dir = scratch();
    const root = await load();
    await generate(join(dir, "sqlite"), root, [nodeSqliteQueriesFile()]);
    const runtimeImport = "@metaobjectsdev/runtime-ts";
    await generate(join(dir, "drizzle"), root, [entityFile({ runtimeImport }), queriesFile(), routesFileHono({ runtimeImport })]);
    const empty = { tables: [], views: [] };
    const plan = await planOffline({
      metadata: root, dialect: "sqlite", snapshot: empty, views: buildProjectionViews(root, { dialect: "sqlite" }),
    });
    const { up } = emit(plan.diff.changes, { dialect: "sqlite", expectedSchema: plan.expected, actualSchema: empty });
    writeFileSync(join(dir, "schema.json"), JSON.stringify({ sql: up }));
    writeFileSync(join(dir, "driver.ts"), DRIVER);
    const built = await Bun.build({ entrypoints: [join(dir, "driver.ts")], target: "node", conditions: ["bun"], outdir: dir, naming: "driver.mjs" });
    expect(built.success).toBe(true);
    const run = spawnSync("node", [join(dir, "driver.mjs")], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(run.stderr);
    report = JSON.parse(run.stdout) as Report;
  }, 60_000);

  test("every query function exists under the same name, beside a finder for each unique key", () => {
    const keyed = [
      "findCardPaymentByReceipt", "findCardPaymentByToken", "findCashPaymentByReceipt", "findParcelByRef", "findPaymentByReceipt",
      "findSlotByRowAndClass", "findStoreByName", "findStoreCardByName",
    ];
    expect(report.functions.mine.filter((f) => !report.functions.theirs.includes(f))).toEqual(keyed);
    expect(report.functions.mine.filter((f) => !keyed.includes(f))).toEqual(report.functions.theirs);
  });

  test("a unique key finds its row, and a subtype's finder only its own", () => {
    expect(report.extra["byKey"]).toEqual([2, null, 2, 5, null, "South", "1111", "1111", null, "1111"]);
  });

  test("rows with equal sort values come in key order across pages", () => {
    const inserted = [100, 99, 98, 97, 96, 95];
    expect(report.extra["ties"]).toEqual([inserted, inserted]);
  });

  test("each call returns what the Drizzle query returns, or is refused where it is", () => {
    expect(report.calls.length).toBeGreaterThan(50);
    const seen = (o: Outcome): unknown => (o.threw === true ? "refused" : comparable(o.value ?? null));
    expect(report.calls.map((c) => [c.name, seen(c.mine)])).toEqual(report.calls.map((c) => [c.name, seen(c.theirs)]));
  });

  test("a list filters, sorts and pages as the generated route does", () => {
    for (const l of report.lists) expect([l.name, l.status]).toEqual([l.name, 200]);
    // A base's route sends each row the other subtypes' columns too, as nulls; its query does not.
    const rows = (l: { readonly name: string }, value: unknown): unknown =>
      l.name.startsWith("listPayments") ? (value as object[]).map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null))) : comparable(value);
    expect(report.lists.map((l) => [l.name, rows(l, l.mine.value ?? [l.mine])])).toEqual(report.lists.map((l) => [l.name, rows(l, l.theirs)]));
    // Guard against a run of equal, empty answers.
    expect(report.lists.filter((l) => (l.theirs as unknown[]).length === 0)).toEqual([]);
  });

  test("a list refuses what the route refuses, and no name reaches the SQL", () => {
    expect(Object.entries(report.refused).filter(([, outcome]) => outcome === "accepted").map(([name]) => name)).toEqual(["limit at the ceiling"]);
    for (const [name, status] of Object.entries(report.extra).filter(([, v]) => typeof v === "number" && v >= 200)) {
      expect([name, status]).toEqual([name, 400]);
    }
    expect(report.extra["itemsLeft"]).toBe(8);
  });

  test("an offset needs no limit, and a subtype's create pins its discriminator", () => {
    expect(report.extra["offsetAlone"]).toEqual([4, 5, 6, 7, 8]);
    expect(report.extra["pinned"]).toBe("Cash");
  });

  test("values keep their declared types", () => {
    expect(report.extra["uuid"]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4/);
    expect(report.extra["uuidFound"]).toEqual({ id: report.extra["uuid"], label: "t" });
    expect(report.extra["bigDecimal"]).toBe("1000000000000000000000");
    expect(report.calls.find((c) => c.name === "findItemById[1]")!.mine.value).toMatchObject({ price: "10.5", views: 9007199254740991, wait: "PT1H30M" });
  });
});

describe("the emitted modules", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts") && !f.startsWith(".metaobjects")).sort();

  const diagnostics = (dir: string, of: readonly string[]): string[] => {
    const program = ts.createProgram(of.map((f) => join(dir, f)), {
      strict: true, noEmit: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true, noUnusedLocals: true,
      noUnusedParameters: true, noPropertyAccessFromIndexSignature: true, verbatimModuleSyntax: true, isolatedModules: true,
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
      skipLibCheck: true, types: ["bun-types"],
    });
    return ts.getPreEmitDiagnostics(program).map((d) => `${d.file?.fileName.slice(dir.length)}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
  };

  for (const layout of ["flat", "package"] as const) {
    test(`${layout} layout: import only the DatabaseSync type and compile under the strictest settings`, async () => {
      const dir = scratch();
      await generate(dir, await load(), [nodeSqliteQueriesFile()], layout);
      const at = layout === "flat" ? "" : "acme/shop/";
      expect(files(dir)).toEqual([
        ...["Item", "Parcel", "Payment", "Slot", "Store", "StoreCard", "Token"].map((n) => `${at}${n}.sqlite.ts`), "node-sqlite-support.ts",
      ].sort());
      for (const f of files(dir)) {
        const imports = [...readFileSync(join(dir, f), "utf8").matchAll(/^(.*) from "([^".][^"]*)";$/gm)].map((m) => m[0]);
        expect([f, imports]).toEqual([f, ['import type { DatabaseSync } from "node:sqlite";']]);
      }
      writeFileSync(join(dir, "use.ts"), [
        `import type { SlotFilter } from "./${at}Slot.sqlite";`,
        'export const named: SlotFilter = { limit: 5, sort: "sort:desc", and: [{ sort: { gt: 1 }, offset: "a", or: [{ limit: 20 }] }] };',
        "// @ts-expect-error a page is not taken in a branch, where the name is the field's",
        'export const paged: SlotFilter = { and: [{ sort: "sort:desc" }] };',
        'import type { DatabaseSync } from "node:sqlite";',
        `import { createItem, type ItemCreate } from "./${at}Item.sqlite";`,
        "declare const db: DatabaseSync;",
        "// A create type hands project code no null; the create function takes it, and takes null.",
        "export const typed = (item: ItemCreate): unknown => createItem(db, item);",
        'export const nulls = (): unknown => createItem(db, { name: "a", score: null, createdAt: null });',
        "// @ts-expect-error the create type itself holds none",
        'export const held: ItemCreate = { name: "a", score: null };',
        "// @ts-expect-error a required field takes none anywhere",
        "export const required = (): unknown => createItem(db, { name: null });",
        "",
      ].join("\n"));
      expect(diagnostics(dir, files(dir))).toEqual([]);
    }, 60_000);
  }

  test("a unique key named like a reverse finder declares no second function", async () => {
    const dir = scratch();
    const model = JSON.stringify({
      "metadata.root": { package: "acme::news", children: [
        { "object.entity": { name: "Owner", children: [
          { "source.rdb": { "@table": "owners" } },
          { "field.string": { name: "code" } },
          { "identity.primary": { name: "pk", "@fields": "code" } },
        ] } },
        { "object.entity": { name: "NewsSettings", children: [
          { "source.rdb": { "@table": "news_settings" } },
          id, key,
          { "field.string": { name: "ownerCode" } },
          { "field.string": { name: "ownerCodeIn" } },
          { "identity.reference": { name: "ownerRef", "@fields": "ownerCode", "@references": "Owner" } },
          { "identity.secondary": { name: "ownerKey", "@fields": "ownerCode" } },
          { "identity.secondary": { name: "ownerInKey", "@fields": "ownerCodeIn" } },
        ] } },
      ] },
    });
    await generate(dir, await load(model), [nodeSqliteQueriesFile()]);
    expect(diagnostics(dir, files(dir))).toEqual([]);
  }, 60_000);

  test("the filter option narrows the objects, and none covered writes no support module", async () => {
    const dir = scratch();
    await generate(dir, await load(), [nodeSqliteQueriesFile({ filter: (e) => e.name === "Token" })]);
    expect(files(dir)).toEqual(["Token.sqlite.ts", "node-sqlite-support.ts"]);
    const none = scratch();
    await generate(none, await load(), [nodeSqliteQueriesFile({ filter: () => false })]);
    expect(files(none)).toEqual([]);
  });

  test("another dialect is refused by name", async () => {
    const dir = scratch();
    const root = await load();
    const run = runGen({
      config: defineConfig({ outDir: dir, dialect: "postgres", dbImport: "../db", generators: [nodeSqliteQueriesFile()] }),
      metadata: root, projectRoot: dir,
    });
    expect(run).rejects.toThrow('the config\'s dialect is "postgres"');
  });
});

const COMPOSITE_MODEL = JSON.stringify({
  "metadata.root": { package: "acme::school", children: [
    { "object.entity": { name: "Enrollment", children: [
      { "source.rdb": { "@table": "enrollments" } },
      { "field.long": { name: "tenantId" } },
      id,
      { "field.string": { name: "note", "@required": true } },
      { "identity.primary": { name: "pk", "@fields": ["tenantId", "id"] } },
    ] } },
    { "object.entity": { name: "Doc", "@discriminator": "kind", children: [
      { "source.rdb": { "@table": "docs" } },
      { "field.long": { name: "tenantId" } },
      id,
      { "field.enum": { name: "kind", "@values": ["Memo"], "@required": true } },
      { "field.string": { name: "note", "@required": true } },
      { "identity.primary": { name: "pk", "@fields": ["tenantId", "id"] } },
    ] } },
    { "object.entity": { name: "Memo", extends: "Doc", "@discriminatorValue": "Memo" } },
  ] },
});

const COMPOSITE_DRIVER = String.raw`
import { DatabaseSync } from "node:sqlite";
import * as E from "./sqlite/Enrollment.sqlite";
import * as D from "./sqlite/Doc.sqlite";
import SCHEMA from "./schema.json";

const db = new DatabaseSync(":memory:");
db.exec(SCHEMA.sql);
for (const tenantId of [1, 2]) {
  E.createEnrollment(db, { tenantId, id: 7, note: "e" + tenantId });
  D.createMemo(db, { tenantId, id: 7, kind: "Memo", note: "d" + tenantId });
}
const notes = (table) => db.prepare("SELECT note FROM " + table + " ORDER BY tenant_id").all().map((r) => r.note);
console.log(JSON.stringify({
  found: [E.findEnrollmentById(db, 2, 7)?.note, E.findEnrollmentById(db, 3, 7), D.findMemoById(db, 2, 7)?.note, D.findDocById(db, 2, 7)?.note],
  updated: [E.updateEnrollment(db, 2, 7, { note: "changed" })?.note, D.updateMemoById(db, 2, 7, { note: "changed" })?.note],
  afterUpdate: [notes("enrollments"), notes("docs")],
  deleted: [E.deleteEnrollmentById(db, 2, 7), D.deleteMemoById(db, 2, 7)],
  afterDelete: [notes("enrollments"), notes("docs")],
}));
`;

describe("node:sqlite queries over a two-part key", () => {
  test("find, update and delete touch only the row that matches both parts", async () => {
    const dir = scratch();
    const root = await load(COMPOSITE_MODEL);
    await generate(join(dir, "sqlite"), root, [nodeSqliteQueriesFile()]);
    const empty = { tables: [], views: [] };
    const plan = await planOffline({ metadata: root, dialect: "sqlite", snapshot: empty, views: [] });
    const { up } = emit(plan.diff.changes, { dialect: "sqlite", expectedSchema: plan.expected, actualSchema: empty });
    writeFileSync(join(dir, "schema.json"), JSON.stringify({ sql: up }));
    writeFileSync(join(dir, "driver.ts"), COMPOSITE_DRIVER);
    const built = await Bun.build({ entrypoints: [join(dir, "driver.ts")], target: "node", conditions: ["bun"], outdir: dir, naming: "driver.mjs" });
    expect(built.success).toBe(true);
    const run = spawnSync("node", [join(dir, "driver.mjs")], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(run.stderr);
    expect(JSON.parse(run.stdout)).toEqual({
      found: ["e2", null, "d2", "d2"],
      updated: ["changed", "changed"],
      afterUpdate: [["e1", "changed"], ["d1", "changed"]],
      deleted: [true, true],
      afterDelete: [["e1"], ["d1"]],
    });
  }, 60_000);
});
