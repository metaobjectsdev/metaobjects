// The ObjectManager Fastify mount answers a list query the way the Drizzle and Hono mounts do
// (plan R0): `filter[or]` / `filter[and]`, `?search` that ignores case, a `like` that does not,
// and the same refusals with the same bodies. A real ObjectManager over two drivers (the
// in-memory driver and Kysely on libSQL), no fakes: the parse is shared (`parseListQuery`), so
// what this pins is the OM half, which turns the parsed tree into the ObjectManager's `Filter`.
//
// The expected answers are the ones the generated (Drizzle) routes give for the same model and
// seed in fixtures/api-contract-conformance/list-query/: the rows of this seed whose name
// matches, computed by hand below.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import Fastify, { type FastifyInstance } from "fastify";
import { Kysely, sql } from "kysely";
import { LibsqlDialect } from "@libsql/kysely-libsql";
import { createClient } from "@libsql/client";
import { drizzle as drizzleLibsql } from "drizzle-orm/libsql";
import { sqliteTable, integer, text } from "drizzle-orm/sqlite-core";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { ObjectManager } from "../../src/object-manager.js";
import { drizzleDriver, inMemoryDriver, kyselyDriver } from "../../src/drivers/index.js";
import type { PersistenceDriver, Row } from "../../src/persistence-driver.js";
import { mountCrudRoutes } from "../../src/fastify/index.js";
import { encodeMarker } from "../../src/drizzle-fastify/list-marker.js";
import type { FilterAllowlist, SortAllowlist } from "../../src/drizzle-fastify/filter-allowlist.js";

const META = JSON.stringify({
  "metadata.root": {
    package: "acme::stockroom",
    children: [{
      "object.entity": {
        name: "Part",
        children: [
          { "source.rdb": { "@table": "parts" } },
          { "field.long": { name: "id", "@filterable": true } },
          { "field.string": { name: "name", "@filterable": true } },
          { "field.enum": { name: "category", "@values": ["tool", "part", "kit"], "@filterable": true } },
          { "field.int": { name: "stock", "@filterable": true } },
          { "field.string": { name: "notes" } },
          { "identity.primary": { name: "id", "@fields": "id" } },
        ],
      },
    }],
  },
});

// The allowlists codegen emits for this model (`<Entity>FilterAllowlist` / `SortAllowlist`).
const FILTERS = {
  id: { ops: ["eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"], subType: "number", leadingWildcard: false, integer: true },
  name: { ops: ["eq", "ne", "in", "like", "isNull"], subType: "string", leadingWildcard: false },
  category: { ops: ["eq", "ne", "in", "like", "isNull"], subType: "string", leadingWildcard: false, enumValues: ["tool", "part", "kit"] },
  stock: { ops: ["eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"], subType: "number", leadingWildcard: false, integer: true },
} as const satisfies FilterAllowlist;
const SORTS = { id: {}, name: {}, category: {}, stock: {} } as const satisfies SortAllowlist;

const NAMES: Record<number, string> = { 1: "Pump Housing", 2: "pump seal", 3: "Bilge PUMP", 4: "Sump Pump", 5: "Anvil", 6: "Bracket" };
const ROWS: Row[] = Object.entries(NAMES).map(([id, name]) => {
  const n = Number(id);
  return { id: n, name, category: ["tool", "part", "kit"][n % 3]!, stock: n % 4, notes: `bin ${n}` };
});

interface DriverCase {
  name: string;
  build: () => Promise<{ driver: PersistenceDriver; teardown: () => Promise<void> }>;
}

const DRIVERS: DriverCase[] = [
  {
    name: "inMemoryDriver",
    build: async () => ({
      driver: inMemoryDriver({ seed: { parts: ROWS.map((r) => ({ ...r })) }, pkFields: { parts: ["id"] } }),
      teardown: async () => {},
    }),
  },
  {
    name: "kyselyDriver/libsql-sqlite",
    build: async () => {
      const dir = mkdtempSync(join(process.env["DEV_SCRATCH"] ?? tmpdir(), "om-list-parity-"));
      const db = new Kysely<Record<string, Row>>({ dialect: new LibsqlDialect({ url: `file:${join(dir, "t.db")}` }) });
      await sql.raw(`CREATE TABLE parts (id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, stock INTEGER NOT NULL, notes TEXT)`).execute(db);
      await db.insertInto("parts").values(ROWS).execute();
      return {
        driver: kyselyDriver({ db, dialect: "sqlite" }),
        teardown: async () => {
          await db.destroy();
          rmSync(dir, { recursive: true, force: true });
        },
      };
    },
  },
  {
    name: "drizzleDriver/libsql-sqlite",
    build: async () => {
      const dir = mkdtempSync(join(process.env["DEV_SCRATCH"] ?? tmpdir(), "om-list-parity-drz-"));
      const client = createClient({ url: `file:${join(dir, "t.db")}` });
      const parts = sqliteTable("parts", {
        id: integer("id").primaryKey(),
        name: text("name").notNull(),
        category: text("category").notNull(),
        stock: integer("stock").notNull(),
        notes: text("notes"),
      });
      await client.execute(`CREATE TABLE parts (id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, stock INTEGER NOT NULL, notes TEXT)`);
      const db = drizzleLibsql(client);
      await db.insert(parts).values(ROWS as Array<{ id: number; name: string; category: string; stock: number; notes: string | null }>).execute();
      return {
        driver: drizzleDriver({ db, schema: { parts }, dialect: "sqlite" }),
        teardown: async () => {
          client.close();
          rmSync(dir, { recursive: true, force: true });
        },
      };
    },
  },
];

async function load(): Promise<MetaRoot> {
  const result = await new MetaDataLoader().load([new InMemoryStringSource(META)]);
  expect(result.errors).toEqual([]);
  return result.root as MetaRoot;
}

for (const d of DRIVERS) {
  describe(`ObjectManager Fastify list mount — ${d.name}`, () => {
    let app: FastifyInstance;
    let bare: FastifyInstance;
    let teardown: () => Promise<void> = async () => {};

    beforeAll(async () => {
      const built = await d.build();
      teardown = built.teardown;
      const om = new ObjectManager({ metadata: await load(), driver: built.driver });
      const base = { path: "/parts", entity: "Part", insertSchema: z.object({}), updateSchema: z.object({}), om: async () => om, expose: ["list"] as const };
      app = Fastify();
      mountCrudRoutes({
        fastify: app, ...base, filterAllowlist: FILTERS, sortAllowlist: SORTS,
        export: {
          maxRows: 100,
          csv: (rows) => "id,name\r\n" + rows.map((r) => `${String(r["id"])},${String(r["name"])}`).join("\r\n") + "\r\n",
        },
      });
      await app.ready();
      bare = Fastify();
      mountCrudRoutes({ fastify: bare, ...base });
      await bare.ready();
    });

    afterAll(async () => {
      await app.close();
      await bare.close();
      await teardown();
    });

    async function get(url: string, on: FastifyInstance = app): Promise<{ status: number; body: unknown }> {
      const res = await on.inject({ method: "GET", url });
      return { status: res.statusCode, body: res.json() };
    }
    const ids = (body: unknown) => (body as Array<{ id: number }>).map((r) => r.id);

    test("search ignores case and matches anywhere in the text", async () => {
      const r = await get("/parts?search=pump&sort=id:asc");
      expect(r.status).toBe(200);
      expect(ids(r.body)).toEqual([1, 2, 3, 4]);
    });

    test("like is case-sensitive (ADR-0049)", async () => {
      expect(ids((await get("/parts?filter[name][like]=Pump%25&sort=id:asc")).body)).toEqual([1]);
      expect(ids((await get("/parts?filter[name][like]=pump%25&sort=id:asc")).body)).toEqual([2]);
    });

    test("filter[or] matches any branch, ANDed with a sibling condition", async () => {
      const r = await get("/parts?filter[stock][gte]=1&filter[or][0][id][eq]=4&filter[or][1][category][eq]=tool&sort=id:asc");
      expect(r.status).toBe(200);
      // stock >= 1 AND (id = 4 OR category = tool): 3 and 6 are tools in stock; 4 has stock 0.
      expect(ids(r.body)).toEqual([3, 6]);
    });

    test("search and filter are both applied, and withCount counts what they match", async () => {
      const r = await get("/parts?search=PUMP&filter[category][eq]=part&withCount=1&limit=1");
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ total: 2 });
      expect((r.body as { rows: unknown[] }).rows).toHaveLength(1);
    });

    test("with no sort the rows come back in key order", async () => {
      expect(ids((await get("/parts")).body)).toEqual([1, 2, 3, 4, 5, 6]);
    });

    test("a bare field parameter is refused, not ignored", async () => {
      expect(await get("/parts?name=Anvil")).toEqual({ status: 400, body: { error: "filter.bare_field", field: "name", expected: "filter[name][eq]=Anvil" } });
      const notFilterable = await get("/parts?notes=x");
      expect(notFilterable.status).toBe(400);
      expect(notFilterable.body).toMatchObject({ error: "filter.bare_field", field: "notes", filterable: false });
    });

    test("the parse refusals answer the Drizzle mount's bodies", async () => {
      expect(await get("/parts?filter[name][like]=%25pump")).toEqual({ status: 400, body: { error: "filter.leading_wildcard_disallowed", field: "name" } });
      expect(await get("/parts?filter[or][0][or][0][or][0][or][0][or][0][or][0][id][eq]=1")).toEqual({ status: 400, body: { error: "filter.nesting_too_deep", limit: 5 } });
      expect(await get("/parts?filter[stock][gt]=2.5")).toEqual({ status: 400, body: { error: "invalid_filter_value", field: "stock", op: "gt", expected: "integer (a whole number)" } });
      expect((await get("/parts?filter[nope][eq]=1")).body).toMatchObject({ error: "invalid_filter_field", field: "nope" });
      expect(await get("/parts?limit=abc")).toEqual({
        status: 400,
        body: { error: "pagination.invalid_value", param: "limit", value: "abc", expected: "a non-negative integer (0 or more)" },
      });
    });

    test("without a filter allowlist, filter and search are ignored as before", async () => {
      expect(ids((await get("/parts?filter[id][eq]=2&search=zzz&sort=id:asc", bare)).body)).toEqual([1, 2, 3, 4, 5, 6]);
    });

    test("multi-key sort, withMore, withNext/after and CSV export", async () => {
      // Multi-key sort with identity tie-break.
      const sorted = await get("/parts?sort=stock:desc,category:asc");
      expect(sorted.status).toBe(200);
      expect(ids(sorted.body)).toEqual([3, 2, 6, 5, 1, 4]);

      // Fourth sort key and repeated field refused.
      expect(await get("/parts?sort=stock:asc,category:asc,name:asc,id:asc")).toEqual({
        status: 400,
        body: { error: "sort.too_many_keys", limit: 3 },
      });
      const dup = await get("/parts?sort=stock:asc,stock:desc");
      expect(dup.status).toBe(400);
      expect(dup.body).toMatchObject({ error: "invalid_sort", field: "stock" });

      // withMore combines with withCount.
      const more1 = await get("/parts?limit=4&withMore=1&withCount=1");
      expect(more1.status).toBe(200);
      expect(more1.body).toMatchObject({ total: 6, more: true });
      expect(ids((more1.body as { rows: unknown[] }).rows)).toEqual([1, 2, 3, 4]);
      const more2 = await get("/parts?limit=4&offset=4&withMore=1");
      expect(more2.status).toBe(200);
      expect(more2.body).toMatchObject({ more: false });

      // Marker paging walks all 6 rows cleanly with multi-key sort.
      const seen: number[] = [];
      let url = "/parts?sort=stock:desc,category:asc&limit=2&withNext=1";
      for (let guard = 0; guard < 10; guard++) {
        const page = await get(url);
        expect(page.status).toBe(200);
        const body = page.body as { rows: Array<{ id: number }>; next: string | null };
        seen.push(...body.rows.map((r) => r.id));
        if (body.next === null) break;
        url = `/parts?sort=stock:desc,category:asc&limit=2&after=${encodeURIComponent(body.next)}`;
      }
      expect(seen).toEqual([3, 2, 6, 5, 1, 4]);

      // Marker refusals: after+offset, wrong sort, null for non-nullable key (id).
      const first = (await get("/parts?sort=id:asc&limit=2&withNext=1")).body as { next: string };
      expect((await get(`/parts?sort=id:asc&limit=2&offset=2&after=${encodeURIComponent(first.next)}`)).status).toBe(400);
      expect((await get(`/parts?sort=name:asc&limit=2&after=${encodeURIComponent(first.next)}`)).status).toBe(400);
      const nullKeyMarker = encodeMarker([{ field: "id", order: "asc" }], [null]);
      expect((await get(`/parts?sort=id:asc&limit=2&after=${encodeURIComponent(nullKeyMarker)}`)).status).toBe(400);

      // CSV export on the ObjectManager mount.
      const csvRes = await app.inject({ method: "GET", url: "/parts?sort=id:asc&limit=2&format=csv" });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.headers["content-type"]).toBe("text/csv; charset=utf-8");
      expect(csvRes.headers["content-disposition"]).toBe('attachment; filename="parts.csv"');
      expect(csvRes.body).toBe("id,name\r\n1,Pump Housing\r\n2,pump seal\r\n");
    });
  });
}

test("ObjectManager findPage fails loudly when a driver ignores spec.exact", async () => {
  const inner = inMemoryDriver({ seed: { parts: ROWS.map((r) => ({ ...r })) }, pkFields: { parts: ["id"] } });
  const blind: PersistenceDriver = {
    ...inner,
    selectMany: (spec) => {
      const { exact: _drop, ...rest } = spec;
      return inner.selectMany(rest);
    },
  };
  const om = new ObjectManager({ metadata: await load(), driver: blind });
  await expect(
    om.findPage("Part", undefined, {
      limit: 2,
      orderBy: [["id", "asc"]],
      exactFields: [{ field: "id", alias: "__mo_k0", kind: "bigint" }],
    }),
  ).rejects.toThrow("did not return exact marker column");
});

describe("ObjectManager Fastify list mount — default page without api.pagination", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const rows: Row[] = Array.from({ length: 55 }, (_, i) => ({ id: i + 1, name: `part ${i + 1}`, category: "tool", stock: 1, notes: null }));
    const driver = inMemoryDriver({ seed: { parts: rows }, pkFields: { parts: ["id"] } });
    const om = new ObjectManager({ metadata: await load(), driver });
    app = Fastify();
    mountCrudRoutes({
      fastify: app, path: "/parts", entity: "Part", insertSchema: z.object({}), updateSchema: z.object({}),
      om: async () => om, expose: ["list"] as const,
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  test("no ?limit= answers 50 rows, not the whole table", async () => {
    const res = await app.inject({ method: "GET", url: "/parts" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveLength(50);
  });

  test("?limit= at the default ceiling (1000) is accepted, and 1001 is 400 limit_too_large", async () => {
    const ok = await app.inject({ method: "GET", url: "/parts?limit=1000" });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toHaveLength(55);
    const over = await app.inject({ method: "GET", url: "/parts?limit=1001" });
    expect(over.statusCode).toBe(400);
    expect(over.json()).toEqual({
      error: "limit_too_large",
      maxLimit: 1000,
      message: "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit.",
    });
  });
});

describe("LIKE wildcard escaping across in-memory, Kysely SQLite, and Drizzle SQLite", () => {
  const SPECIAL: Row[] = [
    { id: 1, name: "A_10", category: "tool", stock: 1, notes: null },
    { id: 2, name: "AX10", category: "tool", stock: 1, notes: null },
    { id: 3, name: "100%Pure", category: "tool", stock: 1, notes: null },
    { id: 4, name: "1000Pure", category: "tool", stock: 1, notes: null },
    { id: 5, name: "%off-deal", category: "tool", stock: 1, notes: null },
    { id: 6, name: "xoff-deal", category: "tool", stock: 1, notes: null },
    { id: 7, name: "a\\b", category: "tool", stock: 1, notes: null },
    { id: 8, name: "a\\_b", category: "tool", stock: 1, notes: null },
    { id: 9, name: "a\\xb", category: "tool", stock: 1, notes: null },
    { id: 10, name: "axb", category: "tool", stock: 1, notes: null },
    { id: 11, name: "end\\", category: "tool", stock: 1, notes: null },
  ];

  const CASES: readonly [string, () => Promise<{ driver: PersistenceDriver; close: () => Promise<void> }>][] = [
    ["in-memory", async () => ({
      driver: inMemoryDriver({ seed: { parts: SPECIAL.map((r) => ({ ...r })) }, pkFields: { parts: ["id"] } }),
      close: async () => {},
    })],
    ["kysely-sqlite", async () => {
      const dir = mkdtempSync(join(tmpdir(), "mo-like-esc-kysely-"));
      const url = `file:${join(dir, "t.db")}`;
      const db = new Kysely<Record<string, Row>>({ dialect: new LibsqlDialect({ url }) });
      await sql`CREATE TABLE parts (id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, stock INTEGER NOT NULL, notes TEXT)`.execute(db);
      for (const r of SPECIAL) await db.insertInto("parts").values(r).execute();
      return {
        driver: kyselyDriver({ db, dialect: "sqlite" }),
        close: async () => { await db.destroy(); rmSync(dir, { recursive: true, force: true }); },
      };
    }],
    ["drizzle-sqlite", async () => {
      const dir = mkdtempSync(join(tmpdir(), "mo-like-esc-drizzle-"));
      const client = createClient({ url: `file:${join(dir, "t.db")}` });
      await client.execute("CREATE TABLE parts (id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, stock INTEGER NOT NULL, notes TEXT)");
      const parts = sqliteTable("parts", {
        id: integer("id").primaryKey(),
        name: text("name").notNull(),
        category: text("category").notNull(),
        stock: integer("stock").notNull(),
        notes: text("notes"),
      });
      const db = drizzleLibsql(client, { schema: { parts } });
      await db.insert(parts).values(SPECIAL as any);
      return {
        driver: drizzleDriver({ db, schema: { parts }, dialect: "sqlite" }),
        close: async () => { client.close(); rmSync(dir, { recursive: true, force: true }); },
      };
    }],
  ];

  for (const [label, create] of CASES) {
    test(`${label}: escaped _, %, leading %, and backslash match literally`, async () => {
      const { driver, close } = await create();
      const om = new ObjectManager({ metadata: await load(), driver });
      const app = Fastify();
      mountCrudRoutes({
        fastify: app, path: "/parts", entity: "Part", insertSchema: z.object({}), updateSchema: z.object({}),
        om: async () => om, filterAllowlist: FILTERS, sortAllowlist: SORTS, expose: ["list"] as const,
      });
      await app.ready();
      try {
        const ids = async (q: string) => {
          const r = await app.inject({ method: "GET", url: `/parts?${q}&sort=id:asc` });
          expect(r.statusCode).toBe(200);
          return (r.json() as { id: number }[]).map((x) => x.id);
        };
        expect(await ids("filter[name][like]=A%5C_1%25")).toEqual([1]);
        expect(await ids("filter[name][like]=A_1%25")).toEqual([1, 2]);
        expect(await ids("filter[name][like]=100%5C%25%25")).toEqual([3]);
        expect(await ids("filter[name][like]=100%25")).toEqual([3, 4]);
        expect(await ids("filter[name][like]=%5C%25off%25")).toEqual([5]);
        expect(await ids("filter[name][like]=a%5C%5Cb")).toEqual([7]);
        expect(await ids("filter[name][like]=a%5C%5C_b")).toEqual([8, 9]);
        expect(await ids("filter[name][like]=a%5C%5C%5C_b")).toEqual([8]);
        expect(await ids("filter[name][like]=a%5Cxb")).toEqual([9]);
        expect(await ids("filter[name][like]=end%5C")).toEqual([11]);

        const refused = await app.inject({ method: "GET", url: "/parts?filter[name][like]=%25off%25" });
        expect(refused.statusCode).toBe(400);
        expect(refused.json()).toEqual({ error: "filter.leading_wildcard_disallowed", field: "name" });
      } finally {
        await app.close();
        await close();
      }
    });
  }
});
