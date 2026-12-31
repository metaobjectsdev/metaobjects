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
import { nodeSqliteQueriesFile as refNodeSqliteQueriesFile } from "../src/reference/node-sqlite-queries.js";
import { defineConfig, type OutputLayout } from "../src/metaobjects-config.js";
import { entityFile } from "../src/reference/entity.js";
import { queriesFile } from "../src/reference/queries.js";
import { routesFileHono } from "../src/reference/routes-hono.js";
import { runGen } from "../src/runner.js";
import { removeTree } from "../src/scratch-dir.js";
import { proveCase } from "@metaobjectsdev/conformance/proof";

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
// Write-through count & upsert, projection count, and composite unique-key upsert.
const pUp1 = S.upsertParcelByRef(mine, { ref: "P-UP", storeId: 1 });
const pUp2 = S.upsertParcelByRef(mine, { ref: "P-UP", storeId: 2 });
const sUp1 = S.upsertSlotByRowAndClass(mine, { row: 9, class: "a", sort: 10, limit: 1 });
const sUp2 = S.upsertSlotByRowAndClass(mine, { row: 9, class: "a", sort: 20 });
out.extra.wtAndComp = {
  parcelUpsert: [pUp1.id === pUp2.id, pUp1.storeName, pUp2.storeName],
  parcelCount: S.countParcels(mine, { storeName: "South" }),
  cardCount: S.countStoreCards(mine, { name: "South" }),
  slotUpsert: [sUp1.id === sUp2.id, sUp1.sort, sUp2.sort, sUp2.limit],
};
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

  test("every query function exists under the same name, beside count, unique-key, import and upsert helpers", () => {
    const extras = [
      "countCardPayments", "countCashPayments", "countItems", "countParcels", "countPayments", "countSlots",
      "countStoreCards", "countStores", "countTokens",
      "findCardPaymentByReceipt", "findCardPaymentByToken", "findCashPaymentByReceipt", "findParcelByRef", "findPaymentByReceipt",
      "findSlotByRowAndClass", "findStoreByName", "findStoreCardByName",
      "importCardPayment", "importCashPayment", "importItem", "importParcel", "importSlot", "importStore", "importToken",
      "upsertCardPaymentByReceipt", "upsertCardPaymentByToken", "upsertCashPaymentByReceipt", "upsertParcelByRef",
      "upsertSlotByRowAndClass", "upsertStoreByName",
    ];
    expect(report.functions.mine.filter((f) => !report.functions.theirs.includes(f))).toEqual(extras);
    expect(report.functions.mine.filter((f) => !extras.includes(f))).toEqual(report.functions.theirs);
  });

  test("a unique key finds its row, and a subtype's finder only its own", () => {
    expect(report.extra["byKey"]).toEqual([2, null, 2, 5, null, "South", "1111", "1111", null, "1111"]);
  });

  test("rows with equal sort values come in key order across pages", () => {
    const inserted = [100, 99, 98, 97, 96, 95];
    expect(report.extra["ties"]).toEqual([inserted, inserted]);
  });

  test("write-through count/upsert, projection count, and composite unique-key upsert hold", () => {
    expect(report.extra["wtAndComp"]).toEqual({
      parcelUpsert: [true, "North", "South"],
      parcelCount: 3,
      cardCount: 1,
      slotUpsert: [true, 10, 20, 1],
    });
  });

  test("each call returns what the Drizzle query returns, or is refused where it is", () => {
    expect(report.calls.length).toBeGreaterThan(50);
    const seen = (o: Outcome): unknown => (o.threw === true ? "refused" : comparable(o.value ?? null));
    expect(report.calls.map((c) => [c.name, seen(c.mine)])).toEqual(report.calls.map((c) => [c.name, seen(c.theirs)]));
    proveCase("own/node-sqlite");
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

// ---------------------------------------------------------------------------
// Server-side allFields option, counts, closing PK order without sort,
// import inserts, upserts, and onBadRow skipping over a real node:sqlite DB.
// ---------------------------------------------------------------------------

const CATALOG_MODEL = JSON.stringify({
  "metadata.root": { package: "acme::catalog", children: [
    { "object.value": { name: "Origin", children: [
      { "field.string": { name: "country", "@unique": true } },
      { "field.string": { name: "region", "@filterable": true } },
    ] } },
    { "object.entity": { name: "Book", children: [
      { "source.rdb": { "@table": "books" } },
      id, key,
      { "field.string": { name: "isbn", "@required": true, "@unique": true } },
      { "field.string": { name: "handle", "@unique": true } },
      { "field.string": { name: "title", "@required": true, "@filterable": true } },
      { "field.string": { name: "subtitle" } },
      { "field.int": { name: "pages" } },
      { "field.int": { name: "edition", "@default": 1 } },
      { "field.enum": { name: "shelf", "@values": ["open", "vault"], "@intValueMap": { open: 1, vault: 2 } } },
      { "field.string": { name: "tags", isArray: true } },
      { "field.object": { name: "origin", "@objectRef": "Origin", "@storage": "flattened" } },
      { "field.string": { name: "apiToken", "@secret": true } },
      { "field.string": { name: "passcode", children: [{ "view.password": { name: "pw" } }] } },
      { "field.timestamp": { name: "createdAt", "@autoSet": "onCreate" } },
      { "field.timestamp": { name: "updatedAt", "@autoSet": "onUpdate" } },
      { "identity.secondary": { name: "isbnKey", "@fields": "isbn" } },
      { "identity.secondary": { name: "sameIsbnKey", "@fields": "isbn" } },
      { "identity.secondary": { name: "bigIsbnKey", "@fields": "isbn", "@where": "pages > 100" } },
      { "identity.secondary": { name: "lowerTitleKey", "@expr": "lower(title)" } },
    ] } },
    { "object.entity": { name: "Chapter", children: [
      { "source.rdb": { "@table": "chapters" } },
      { "field.string": { name: "part", "@required": true } },
      { "field.int": { name: "seq", "@required": true } },
      { "field.long": { name: "bookId", "@required": true } },
      { "field.enum": { name: "state", "@values": ["ok", "draft"], "@intValueMap": { ok: 1, draft: 2 } } },
      { "identity.primary": { name: "pk", "@fields": ["part", "seq"] } },
      { "identity.reference": { name: "bookRef", "@fields": "bookId", "@references": "Book" } },
    ] } },
    { "object.entity": { name: "Badge", children: [
      { "source.rdb": { "@table": "badges" } },
      { "field.uuid": { name: "id" } },
      { "field.string": { name: "code", "@required": true } },
      { "field.string": { name: "label" } },
      { "identity.primary": { name: "pk", "@fields": "id", "@generation": "uuid" } },
      { "identity.secondary": { name: "codeKey", "@fields": "code" } },
    ] } },
    { "object.entity": { name: "Tag", children: [
      { "source.rdb": { "@table": "tags" } },
      id, key,
      { "field.string": { name: "slug", "@required": true } },
      { "identity.secondary": { name: "slugKey", "@fields": "slug" } },
    ] } },
    { "object.entity": { name: "Seat", children: [
      { "source.rdb": { "@table": "seats" } },
      { "field.string": { name: "hall", "@required": true } },
      { "field.int": { name: "seatNo", "@required": true } },
      { "field.string": { name: "holder" } },
      { "field.enum": { name: "tier", "@values": ["std", "vip"], "@intValueMap": { std: 1, vip: 2 } } },
      { "identity.primary": { name: "pk", "@fields": ["hall", "seatNo"] } },
      { "identity.secondary": { name: "holderKey", "@fields": "holder" } },
    ] } },
    { "object.entity": { name: "AuditNote", "@appendOnly": true, children: [
      { "source.rdb": { "@table": "audit_notes" } },
      id, key,
      { "field.string": { name: "ref", "@required": true } },
      { "field.string": { name: "digest", "@unique": true } },
      { "identity.secondary": { name: "refKey", "@fields": "ref" } },
    ] } },
    { "object.entity": { name: "Voucher", "@discriminator": "kind", children: [
      { "source.rdb": { "@table": "vouchers" } },
      id, key,
      { "field.enum": { name: "kind", "@values": ["Gift", "Promo"], "@required": true } },
      { "field.int": { name: "cents", "@required": true } },
      { "field.string": { name: "serial" } },
      { "field.string": { name: "barcode", "@unique": true } },
      { "identity.secondary": { name: "serialKey", "@fields": "serial" } },
    ] } },
    { "object.entity": { name: "GiftVoucher", extends: "Voucher", "@discriminatorValue": "Gift", children: [
      { "field.string": { name: "recipient" } },
      { "field.string": { name: "giftCode" } },
      { "field.string": { name: "pinCode", "@unique": true } },
      { "identity.secondary": { name: "giftCodeKey", "@fields": "giftCode" } },
    ] } },
    { "object.entity": { name: "PromoVoucher", extends: "Voucher", "@discriminatorValue": "Promo", children: [
      { "field.string": { name: "campaign" } },
      { "field.string": { name: "promoPin", "@secret": true } },
    ] } },
  ] },
});

const CATALOG_DRIVER = String.raw`
import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import { Hono } from "hono";
import * as allBook from "./all/Book.sqlite";
import * as allChapter from "./all/Chapter.sqlite";
import * as allBadge from "./all/Badge.sqlite";
import * as allTag from "./all/Tag.sqlite";
import * as allSeat from "./all/Seat.sqlite";
import * as allAudit from "./all/AuditNote.sqlite";
import * as allVoucher from "./all/Voucher.sqlite";
import * as defBook from "./def/Book.sqlite";
import { registerBookRoutes } from "./routes/Book.routes.hono";
import SCHEMA from "./schema.json";

const db = new DatabaseSync(":memory:");
db.exec(SCHEMA.sql);
const orm = drizzle(async (sql, params, method) => {
  const statement = db.prepare(sql);
  statement.setReturnArrays(true);
  if (method === "run") { statement.run(...params); return { rows: [] }; }
  const rows = statement.all(...params);
  return { rows: method === "get" ? rows[0] : rows };
});
const app = new Hono();
registerBookRoutes(app, { db: orm });

const caught = (f) => { try { f(); return "accepted"; } catch (e) { return e.constructor.name + ": " + e.message; } };

// 1. Optional field accepts null on insert; normal create refuses a given generated id.
const bNull = allBook.createBook(db, { isbn: "ISBN-1", title: "Empty", subtitle: null, pages: 120, shelf: "open", originCountry: "NO", tags: null });
const createWithGenId = caught(() => allBook.createBook(db, { id: 500, isbn: "ISBN-X", title: "Bad" }));
const createWithGenUuid = caught(() => allBadge.createBadge(db, { id: "11111111-1111-4111-8111-111111111111", code: "BAD" }));

// 2. Import insert keeps a given increment id, uuid, and timestamps, and still auto-generates when omitted.
const bImp = allBook.importBook(db, {
  id: 900, isbn: "ISBN-900", title: "Restored", subtitle: null, pages: 350, shelf: "vault",
  originCountry: "SE", apiToken: "tok-secret", passcode: "pw-secret",
  createdAt: "2001-01-01T00:00:00Z", updatedAt: "2002-01-01T00:00:00Z",
});
const bAutoAfterImport = allBook.importBook(db, { isbn: "ISBN-901", title: "AutoNext", pages: 220, shelf: "open", originCountry: "DK", tags: ["a"] });
const fixedUuid = "11111111-1111-4111-8111-111111111111";
const badgeImp = allBadge.importBadge(db, { id: fixedUuid, code: "B1", label: null });
const badgeAuto = allBadge.importBadge(db, { code: "B2", label: "Two" });
const voucherImp = allVoucher.importGiftVoucher(db, { id: 77, cents: 2500, serial: "S-IMP", recipient: "Ada", giftCode: "GC-77" });

// 3. allFields: filter & sort on unannotated stored fields, no upper limit, secrets stay refused,
//    while the generated web API routes AND default (allFields: false) still refuse those fields.
const byPages = allBook.listBooks(db, { pages: { gte: 200 }, sort: "pages:desc" }).map((b) => [b.id, b.pages]);
const byOrigin = allBook.listBooks(db, { originCountry: "NO" }).map((b) => b.isbn);
const byTagsNull = allBook.listBooks(db, { tags: { isNull: true } }).map((b) => b.id);
const highLimit = allBook.listBooks(db, { limit: 5000 }).length;
const secretFilter = caught(() => allBook.listBooks(db, { apiToken: "tok-secret" }));
const secretSort = caught(() => allBook.listBooks(db, { sort: "apiToken:asc" }));
const pwFilter = caught(() => allBook.listBooks(db, { passcode: "pw-secret" }));
const pwSort = caught(() => allBook.listBooks(db, { sort: "passcode:desc" }));
const jsonEqRefused = caught(() => allBook.listBooks(db, { tags: "a" }));
const defaultPagesRefused = caught(() => defBook.listBooks(db, { pages: { gte: 200 } }));
const defaultLimitRefused = caught(() => defBook.listBooks(db, { limit: 1001 }));
const routePagesFilter = (await app.request("/books?filter[pages][gte]=200")).status;
const routePagesSort = (await app.request("/books?sort=pages:desc")).status;
const routeTitleOk = (await app.request("/books?filter[title][eq]=Restored")).status;

// 4. Count functions take the same filter as their list (ignoring limit/offset/sort) and honour subtype scope.
const countAll = allBook.countBooks(db);
const countFiltered = allBook.countBooks(db, { pages: { gte: 200 }, limit: 1, offset: 1, sort: "pages:desc" });
const countSecretRefused = caught(() => allBook.countBooks(db, { apiToken: "tok-secret" }));
const baseSubSecretRefused = [
  caught(() => allVoucher.listVouchers(db, { promoPin: "1234" })),
  caught(() => allVoucher.listVouchers(db, { sort: "promoPin:asc" })),
  caught(() => allVoucher.countVouchers(db, { promoPin: "1234" })),
];
allVoucher.createPromoVoucher(db, { cents: 500, serial: "S-PROMO", campaign: "Spring" });
const voucherCounts = [
  allVoucher.countVouchers(db),
  allVoucher.countGiftVouchers(db),
  allVoucher.countPromoVouchers(db),
  allVoucher.countGiftVouchers(db, { recipient: "Ada" }),
];

// 5. Upsert by unique key: ON CONFLICT over exact fields; timestamps set onCreate only on insert and onUpdate only on update.
const up1 = allBook.upsertBookByIsbn(db, { isbn: "ISBN-UP", title: "First", subtitle: "Sub1", pages: 100, originCountry: "FI" });
db.prepare("UPDATE books SET created_at = ? WHERE id = ?").run("2020-05-05T00:00:00.000Z", up1.id);
const up2 = allBook.upsertBookByIsbn(db, { isbn: "ISBN-UP", title: "Second", pages: 150 });
const up3 = allBook.upsertBookByIsbn(db, { isbn: "ISBN-UP", title: "Third", subtitle: null });
// Key-only entity upsert (no non-key updatable columns) still returns the existing row.
const t1 = allTag.upsertTagBySlug(db, { slug: "news" });
const t2 = allTag.upsertTagBySlug(db, { slug: "news" });
// TPH subtype upsert: subtype-declared partial index + base-declared unfiltered index + cross-subtype refusal.
const gv1 = allVoucher.upsertGiftVoucherByGiftCode(db, { cents: 1000, giftCode: "GC-UP", recipient: "Bea" });
const gv2 = allVoucher.upsertGiftVoucherByGiftCode(db, { cents: 1500, giftCode: "GC-UP", recipient: "Bea II" });
const gvBase1 = allVoucher.upsertGiftVoucherBySerial(db, { cents: 2000, serial: "S-UP", recipient: "Cal" });
const gvBase2 = allVoucher.upsertGiftVoucherBySerial(db, { cents: 2100, serial: "S-UP" });
const crossSubtypeUpsert = caught(() => allVoucher.upsertGiftVoucherBySerial(db, { cents: 999, serial: "S-PROMO", recipient: "X" }));
const promoUntouched = allVoucher.findPromoVoucherBySerial(db, "S-PROMO")?.cents;
// @unique: true fields get find<Entity>By<Field> and upsert<Entity>By<Field> (regular, TPH subtype, TPH base).
const uh1 = allBook.upsertBookByHandle(db, { isbn: "ISBN-H1", handle: "clean-code", title: "Handle One", pages: 111 });
const uh2 = allBook.upsertBookByHandle(db, { isbn: "ISBN-H1", handle: "clean-code", title: "Handle Two", pages: 222 });
const foundByHandle = allBook.findBookByHandle(db, "clean-code")?.title;
const gp1 = allVoucher.upsertGiftVoucherByPinCode(db, { cents: 400, pinCode: "PIN-1", recipient: "Dan" });
const gp2 = allVoucher.upsertGiftVoucherByPinCode(db, { cents: 450, pinCode: "PIN-1", recipient: "Dan II" });
const foundByPin = allVoucher.findGiftVoucherByPinCode(db, "PIN-1")?.cents;
const gb1 = allVoucher.upsertGiftVoucherByBarcode(db, { cents: 600, barcode: "BC-1", recipient: "Eve" });
const gb2 = allVoucher.upsertGiftVoucherByBarcode(db, { cents: 650, barcode: "BC-1" });
const foundByBarcode = allVoucher.findVoucherByBarcode(db, "BC-1")?.cents;
allVoucher.createPromoVoucher(db, { cents: 700, barcode: "BC-PROMO", campaign: "Fall" });
const crossBarcodeUpsert = caught(() => allVoucher.upsertGiftVoucherByBarcode(db, { cents: 1, barcode: "BC-PROMO" }));

// 6. Order: every list ends with PK order even when NO sort is given (composite PK inserted out of order + reverse index).
db.exec("CREATE INDEX seats_holder_rev ON seats (hall DESC, seat_no DESC)");
allSeat.createSeat(db, { hall: "B", seatNo: 10, holder: "u4", tier: "std" });
allSeat.createSeat(db, { hall: "A", seatNo: 20, holder: "u2", tier: "vip" });
allSeat.createSeat(db, { hall: "A", seatNo: 5, holder: "u1", tier: "std" });
allSeat.createSeat(db, { hall: "B", seatNo: 1, holder: "u3", tier: "vip" });
const seatOrderNoSort = allSeat.listSeats(db).map((s) => s.hall + ":" + s.seatNo);
const seatOrderDefault = allSeat.listSeats(db, { tier: "vip" }).map((s) => s.hall + ":" + s.seatNo);
// Reverse FK finders end ORDER BY with every PK column and support onBadRow.
db.exec("CREATE INDEX chapters_fk_rev ON chapters (book_id ASC, part DESC, seq DESC)");
allChapter.createChapter(db, { part: "B", seq: 10, bookId: bNull.id, state: "ok" });
allChapter.createChapter(db, { part: "A", seq: 20, bookId: bNull.id, state: "ok" });
allChapter.createChapter(db, { part: "A", seq: 5, bookId: bNull.id, state: "draft" });
allChapter.createChapter(db, { part: "B", seq: 1, bookId: bImp.id, state: "ok" });
const revFkOrder = allChapter.findChaptersByBook(db, bNull.id).map((c) => c.part + ":" + c.seq);
const revFkInOrder = allChapter.findChaptersByBookIn(db, [bImp.id, bNull.id]).map((c) => c.part + ":" + c.seq);

// 7. Bad rows: default throws; onBadRow skips corrupt rows and passes key + error.
db.exec("PRAGMA ignore_check_constraints = ON");
db.prepare("UPDATE books SET shelf = 99 WHERE id = ?").run(bAutoAfterImport.id);
const defaultThrowsOnBad = caught(() => allBook.listBooks(db));
const badBooks = [];
const goodBooks = allBook.listBooks(db, { onBadRow: (key, err) => badBooks.push({ key, msg: String(err.message) }) }).map((b) => b.id);
// Reverse FK finder bad row: throws by default, skips & reports composite key with onBadRow.
db.prepare("UPDATE chapters SET state = 88 WHERE part = 'A' AND seq = 20").run();
const revFkThrowsOnBad = caught(() => allChapter.findChaptersByBook(db, bNull.id));
const badChapters = [];
const goodChapters = allChapter.findChaptersByBook(db, bNull.id, { onBadRow: (key, err) => badChapters.push({ key, msg: String(err.message) }) }).map((c) => c.part + ":" + c.seq);
const badChaptersIn = [];
const goodChaptersIn = allChapter.findChaptersByBookIn(db, [bImp.id, bNull.id], { onBadRow: (key, err) => badChaptersIn.push({ key, msg: String(err.message) }) }).map((c) => c.part + ":" + c.seq);
// Composite-PK bad row reports object key { hall, seatNo }.
db.prepare("UPDATE seats SET tier = 77 WHERE hall = 'A' AND seat_no = 20").run();
const badSeats = [];
const goodSeats = allSeat.listSeats(db, { onBadRow: (key, err) => badSeats.push({ key, msg: String(err.message) }) }).map((s) => s.hall + ":" + s.seatNo);
// TPH base bad row (unknown discriminator).
db.prepare("INSERT INTO vouchers (kind, cents, serial) VALUES ('Crypto', 10, 'S-BAD')").run();
const badVoucherId = Number(db.prepare("SELECT id FROM vouchers WHERE serial = 'S-BAD'").get().id);
const badVouchers = [];
const goodVouchers = allVoucher.listVouchers(db, { onBadRow: (key, err) => badVouchers.push({ key, msg: String(err.message) }) }).map((v) => v.id);

console.log(JSON.stringify({
  bNull: { subtitle: bNull.subtitle, tags: bNull.tags, edition: bNull.edition },
  createWithGenId, createWithGenUuid,
  bImp: { id: bImp.id, subtitle: bImp.subtitle, createdAt: bImp.createdAt, updatedAt: bImp.updatedAt },
  bAutoAfterImportId: bAutoAfterImport.id,
  badgeImp, badgeAutoDiffId: badgeAuto.id !== fixedUuid,
  voucherImp: { id: voucherImp.id, kind: voucherImp.kind, recipient: voucherImp.recipient },
  byPages, byOrigin, byTagsNull, highLimit,
  secretFilter, secretSort, pwFilter, pwSort, jsonEqRefused,
  defaultPagesRefused, defaultLimitRefused,
  flattenedUniqueFns: Object.keys(allBook).filter((name) => name.includes("OriginCountry")),
  routePagesFilter, routePagesSort, routeTitleOk,
  countAll, countFiltered, countSecretRefused, baseSubSecretRefused, voucherCounts,
  upsert: {
    sameId: up1.id === up2.id && up2.id === up3.id,
    onInsertCreatedSet: up1.createdAt !== null,
    onInsertUpdatedNull: up1.updatedAt === null,
    onUpdateCreatedKept: up2.createdAt === "2020-05-05T00:00:00.000Z" && up3.createdAt === "2020-05-05T00:00:00.000Z",
    onUpdateUpdatedSet: up2.updatedAt !== null && up3.updatedAt !== null,
    omittedKept: up2.subtitle === "Sub1" && up2.originCountry === "FI",
    explicitNullCleared: up3.subtitle === null && up3.pages === 150,
    titleUpdated: up3.title,
    tagNoOpSameId: t1.id === t2.id,
    tphSubtypeSameId: gv1.id === gv2.id && gv2.cents === 1500 && gv2.recipient === "Bea II",
    tphBaseSameId: gvBase1.id === gvBase2.id && gvBase2.cents === 2100 && gvBase2.recipient === "Cal",
    crossSubtypeUpsert, promoUntouched,
    uniqueField: {
      sameId: uh1.id === uh2.id && uh2.pages === 222 && uh1.updatedAt === null && uh2.updatedAt !== null,
      foundByHandle,
      tphSubSameId: gp1.id === gp2.id && foundByPin === 450 && gp2.recipient === "Dan II",
      tphBaseSameId: gb1.id === gb2.id && foundByBarcode === 650 && gb2.recipient === "Eve",
      crossBarcodeUpsert,
    },
  },
  seatOrderNoSort, seatOrderDefault, revFkOrder, revFkInOrder,
  defaultThrowsOnBad, badBooks, goodBooks, badSeats, goodSeats,
  revFkThrowsOnBad, badChapters, goodChapters, badChaptersIn, goodChaptersIn,
  badVoucherId, badVouchers, goodVouchersHasBad: goodVouchers.includes(badVoucherId),
  auditFns: Object.keys(allAudit).sort(),
  bookFns: Object.keys(allBook).sort(),
}));
`;

describe("allFields, count, deterministic PK order, import insert, upsert and onBadRow", () => {
  test("all new capabilities hold over a real node:sqlite database while web routes stay locked", async () => {
    const dir = scratch();
    const root = await load(CATALOG_MODEL);
    await generate(join(dir, "all"), root, [nodeSqliteQueriesFile({ allFields: true })]);
    await generate(join(dir, "all-ref"), root, [refNodeSqliteQueriesFile({ allFields: true })]);
    for (const f of readdirSync(join(dir, "all")).filter((x) => x.endsWith(".ts"))) {
      expect(readFileSync(join(dir, "all", f), "utf8")).toBe(readFileSync(join(dir, "all-ref", f), "utf8"));
    }
    await generate(join(dir, "def"), root, [nodeSqliteQueriesFile()]);
    await generate(join(dir, "def-explicit"), root, [nodeSqliteQueriesFile({ allFields: false })]);
    // With allFields off, omitted and explicit false are byte-identical.
    for (const f of readdirSync(join(dir, "def")).filter((x) => x.endsWith(".ts"))) {
      expect(readFileSync(join(dir, "def", f), "utf8")).toBe(readFileSync(join(dir, "def-explicit", f), "utf8"));
    }
    const runtimeImport = "@metaobjectsdev/runtime-ts";
    await generate(join(dir, "routes"), root, [entityFile({ runtimeImport }), queriesFile(), routesFileHono({ runtimeImport, filter: (e) => e.name === "Book" })]);
    const empty = { tables: [], views: [] };
    const plan = await planOffline({ metadata: root, dialect: "sqlite", snapshot: empty, views: [] });
    const { up } = emit(plan.diff.changes, { dialect: "sqlite", expectedSchema: plan.expected, actualSchema: empty });
    writeFileSync(join(dir, "schema.json"), JSON.stringify({ sql: up }));
    writeFileSync(join(dir, "driver.ts"), CATALOG_DRIVER);
    const built = await Bun.build({ entrypoints: [join(dir, "driver.ts")], target: "node", conditions: ["bun"], outdir: dir, naming: "driver.mjs" });
    expect(built.success).toBe(true);
    const run = spawnSync("node", [join(dir, "driver.mjs")], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(run.stderr);
    const r = JSON.parse(run.stdout) as Record<string, any>;

    expect(r.bNull).toEqual({ subtitle: null, tags: null, edition: 1 });
    expect(r.createWithGenId).toContain("TypeError: id:");
    expect(r.createWithGenUuid).toContain("TypeError: id:");
    expect(r.bImp).toEqual({ id: 900, subtitle: null, createdAt: "2001-01-01T00:00:00Z", updatedAt: "2002-01-01T00:00:00Z" });
    expect(r.bAutoAfterImportId).toBe(901);
    expect(r.badgeImp).toEqual({ id: "11111111-1111-4111-8111-111111111111", code: "B1", label: null });
    expect(r.badgeAutoDiffId).toBe(true);
    expect(r.voucherImp).toEqual({ id: 77, kind: "Gift", recipient: "Ada" });

    expect(r.byPages).toEqual([[900, 350], [901, 220]]);
    expect(r.byOrigin).toEqual(["ISBN-1"]);
    expect(r.byTagsNull).toEqual([1, 900]);
    expect(r.highLimit).toBe(3);
    expect(r.secretFilter).toContain("RangeError: apiToken: not a filterable field");
    expect(r.secretSort).toContain("RangeError: sort: apiToken is not a sortable field");
    expect(r.pwFilter).toContain("RangeError: passcode: not a filterable field");
    expect(r.pwSort).toContain("RangeError: sort: passcode is not a sortable field");
    expect(r.jsonEqRefused).toContain("RangeError: tags:");
    expect(r.defaultPagesRefused).toContain("RangeError: pages: not a filterable field");
    expect(r.flattenedUniqueFns).toEqual([]);
    expect(r.defaultLimitRefused).toContain("TypeError: limit:");
    expect(r.routePagesFilter).toBe(400);
    expect(r.routePagesSort).toBe(400);
    expect(r.routeTitleOk).toBe(200);

    expect(r.countAll).toBe(3);
    expect(r.countFiltered).toBe(2);
    expect(r.countSecretRefused).toContain("RangeError: apiToken:");
    expect(r.baseSubSecretRefused).toEqual([
      expect.stringContaining("RangeError: promoPin: not a filterable field"),
      expect.stringContaining("RangeError: sort: promoPin is not a sortable field"),
      expect.stringContaining("RangeError: promoPin: not a filterable field"),
    ]);
    expect(r.voucherCounts).toEqual([2, 1, 1, 1]);

    expect(r.upsert).toMatchObject({
      sameId: true,
      onInsertCreatedSet: true,
      onInsertUpdatedNull: true,
      onUpdateCreatedKept: true,
      onUpdateUpdatedSet: true,
      omittedKept: true,
      explicitNullCleared: true,
      titleUpdated: "Third",
      tagNoOpSameId: true,
      tphSubtypeSameId: true,
      tphBaseSameId: true,
      promoUntouched: 500,
    });
    expect(r.upsert.crossSubtypeUpsert).toContain("RangeError:");
    expect(r.upsert.uniqueField).toMatchObject({
      sameId: true,
      foundByHandle: "Handle Two",
      tphSubSameId: true,
      tphBaseSameId: true,
    });
    expect(r.upsert.uniqueField.crossBarcodeUpsert).toContain("RangeError:");

    expect(r.seatOrderNoSort).toEqual(["A:5", "A:20", "B:1", "B:10"]);
    expect(r.seatOrderDefault).toEqual(["A:20", "B:1"]);
    expect(r.revFkOrder).toEqual(["A:5", "A:20", "B:10"]);
    expect(r.revFkInOrder).toEqual(["A:5", "A:20", "B:1", "B:10"]);

    expect(r.defaultThrowsOnBad).toContain("RangeError: shelf:");
    expect(r.badBooks).toHaveLength(1);
    expect(r.badBooks[0].key).toBe(901);
    expect(r.badBooks[0].msg).toContain("shelf");
    expect(r.goodBooks).not.toContain(901);
    expect(r.goodBooks).toContain(900);
    expect(r.badSeats).toHaveLength(1);
    expect(r.badSeats[0].key).toEqual({ hall: "A", seatNo: 20 });
    expect(r.goodSeats).toEqual(["A:5", "B:1", "B:10"]);
    expect(r.revFkThrowsOnBad).toContain("RangeError: state:");
    expect(r.badChapters).toHaveLength(1);
    expect(r.badChapters[0].key).toEqual({ part: "A", seq: 20 });
    expect(r.goodChapters).toEqual(["A:5", "B:10"]);
    expect(r.badChaptersIn).toHaveLength(1);
    expect(r.badChaptersIn[0].key).toEqual({ part: "A", seq: 20 });
    expect(r.goodChaptersIn).toEqual(["A:5", "B:1", "B:10"]);
    expect(r.badVouchers).toHaveLength(1);
    expect(r.badVouchers[0].key).toBe(r.badVoucherId);
    expect(r.goodVouchersHasBad).toBe(false);

    // Append-only entity gets count, findByKey (both identity.secondary and @unique), import, and NO upsert/update/delete.
    expect(r.auditFns).toEqual([
      "countAuditNotes", "createAuditNote", "findAuditNoteByDigest", "findAuditNoteById", "findAuditNoteByRef", "importAuditNote", "listAuditNotes",
    ]);
    // Filtered (@where) and expression (@expr) unique keys get neither finder nor upsert;
    // isbn (both @unique and identity.secondary) emits one pair, and handle (@unique) emits its own pair.
    expect(r.bookFns.filter((n: string) => n.includes("By"))).toEqual([
      "deleteBookById", "findBookByHandle", "findBookById", "findBookByIsbn", "upsertBookByHandle", "upsertBookByIsbn",
    ]);
  }, 60_000);

  test("allFields output compiles under strict TypeScript and omits secret fields and generated create ids from types", async () => {
    const dir = scratch();
    const root = await load(CATALOG_MODEL);
    await generate(dir, root, [nodeSqliteQueriesFile({ allFields: true })]);
    writeFileSync(join(dir, "use.ts"), [
      'import type { DatabaseSync } from "node:sqlite";',
      'import { countBooks, createBook, importBook, listBooks, upsertBookByIsbn, type BookFilter } from "./Book.sqlite";',
      'import { listSeats } from "./Seat.sqlite";',
      "declare const db: DatabaseSync;",
      'export const f: BookFilter = { pages: { gte: 100 }, originCountry: "NO", tags: { isNull: true }, sort: "pages:desc" };',
      "export const n: number = countBooks(db, f);",
      "export const rows = listBooks(db, { ...f, onBadRow: (k, e) => { void k; void e; } });",
      "export const seats = listSeats(db, { onBadRow: (k, e) => { const _h = k.hall; const _s = k.seatNo; void _h; void _s; void e; } });",
      'export const imp = importBook(db, { id: 42, isbn: "a", title: "b", subtitle: null });',
      'export const up = upsertBookByIsbn(db, { isbn: "a", title: "b", subtitle: null });',
      "// @ts-expect-error normal create refuses a generated id",
      'export const badCreate = createBook(db, { id: 42, isbn: "a", title: "b" });',
      "// @ts-expect-error secret field is not filterable even with allFields",
      'export const badSecret: BookFilter = { apiToken: "x" };',
      "// @ts-expect-error view.password field is not sortable even with allFields",
      'export const badPwSort: BookFilter = { sort: "passcode:asc" };',
      "// @ts-expect-error upsert requires its unique key",
      'export const badUpsert = upsertBookByIsbn(db, { title: "b" });',
      "",
    ].join("\n"));
    const allFiles = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts") && !f.startsWith(".metaobjects")).sort();
    const program = ts.createProgram(allFiles.map((f) => join(dir, f)), {
      strict: true, noEmit: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true, noUnusedLocals: true,
      noUnusedParameters: true, noPropertyAccessFromIndexSignature: true, verbatimModuleSyntax: true, isolatedModules: true,
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
      skipLibCheck: true, types: ["bun-types"],
    });
    const diags = ts.getPreEmitDiagnostics(program).map((d) => `${d.file?.fileName.slice(dir.length)}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
    expect(diags).toEqual([]);
  }, 60_000);
});
