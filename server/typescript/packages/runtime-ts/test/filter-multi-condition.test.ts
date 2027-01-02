// Multi-condition filters in ObjectManager: every operator on a field and every key beside
// $and / $or must take part in the query — for reading, counting, updateMany, and deleteMany —
// on real SQLite (Kysely and Drizzle) and the in-memory driver.

import { describe, expect, test } from "bun:test";
import { Kysely, sql } from "kysely";
import { LibsqlDialect } from "@libsql/kysely-libsql";
import { createClient } from "@libsql/client";
import { drizzle as drizzleLibsql } from "drizzle-orm/libsql";
import { sqliteTable, integer, text } from "drizzle-orm/sqlite-core";
import { MetaDataLoader, InMemoryStringSource, type MetaRoot } from "@metaobjectsdev/metadata";
import { ObjectManager, MetadataError } from "../src/index.js";
import { inMemoryDriver, kyselyDriver, drizzleDriver } from "../src/drivers/index.js";
import type { PersistenceDriver, Row } from "../src/persistence-driver.js";

const MODEL = {
  "metadata.root": {
    package: "acme::people",
    children: [{
      "object.entity": {
        name: "Person",
        children: [
          { "source.rdb": { "@table": "people" } },
          { "field.long": { name: "id" } },
          { "identity.primary": { name: "pk", "@fields": ["id"] } },
          { "field.int": { name: "age", "@required": true } },
          {
            "field.enum": {
              name: "status",
              "@required": true,
              "@values": ["OPEN", "PENDING", "CLOSED"],
              "@intValueMap": { OPEN: 1, PENDING: 2, CLOSED: 3 },
            },
          },
          { "field.duration": { name: "span" } },
          { "field.uuid": { name: "externalId" } },
          { "field.string": { name: "note" } },
        ],
      },
    }],
  },
};

const DDL = `CREATE TABLE people (
  id INTEGER PRIMARY KEY,
  age INTEGER NOT NULL,
  status INTEGER NOT NULL,
  span INTEGER,
  external_id TEXT,
  note TEXT
)`;

const drzPeople = sqliteTable("people", {
  id: integer("id").primaryKey(),
  age: integer("age").notNull(),
  status: integer("status").notNull(),
  span: integer("span"),
  externalId: text("external_id"),
  note: text("note"),
});

const UUID_1 = "11111111-1111-4111-8111-111111111111";
const UUID_2 = "22222222-2222-4222-8222-222222222222";
const UUID_3 = "33333333-3333-4333-8333-333333333333";
const UUID_4 = "44444444-4444-4444-8444-444444444444";
const UUID_5 = "55555555-5555-4555-8555-555555555555";

const SEED: Row[] = [
  { id: 1, age: 2, status: "OPEN", span: "PT1M", externalId: UUID_1, note: "keep-low" },
  { id: 2, age: 5, status: "OPEN", span: "PT5M", externalId: UUID_2, note: "keep-five" },
  { id: 3, age: 7, status: "PENDING", span: "PT7M", externalId: UUID_3, note: null },
  { id: 4, age: 10, status: "CLOSED", span: "PT10M", externalId: UUID_4, note: "drop-ten" },
  { id: 5, age: 15, status: "CLOSED", span: "PT20M", externalId: UUID_5, note: "keep-high" },
];

async function loadRoot(): Promise<MetaRoot> {
  const result = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify(MODEL), { id: "people.json" }),
  ]);
  expect(result.errors.map((e) => e.message)).toEqual([]);
  return result.root;
}

const DRIVERS: { name: string; build: () => Promise<PersistenceDriver> }[] = [
  { name: "inMemoryDriver", build: async () => inMemoryDriver({ pkFields: { people: ["id"] } }) },
  {
    name: "kyselyDriver/sqlite",
    build: async () => {
      const db = new Kysely<Record<string, Row>>({ dialect: new LibsqlDialect({ url: ":memory:" }) });
      await sql.raw(DDL).execute(db);
      return kyselyDriver({ db, dialect: "sqlite" });
    },
  },
  {
    name: "drizzleDriver/sqlite",
    build: async () => {
      const client = createClient({ url: ":memory:" });
      await client.execute(DDL);
      return drizzleDriver({ db: drizzleLibsql(client), schema: { people: drzPeople }, dialect: "sqlite" });
    },
  },
];

for (const d of DRIVERS) {
  describe(`multi-condition filters on ${d.name}`, () => {
    async function seeded(): Promise<ObjectManager> {
      const om = new ObjectManager({ metadata: await loadRoot(), driver: await d.build() });
      for (const row of SEED) await om.create("Person", row);
      return om;
    }

    const idsOf = (rows: Row[]): number[] => rows.map((r) => Number(r["id"])).sort((a, b) => a - b);

    test("findMany and findFirst keep two and three conditions on one field", async () => {
      const om = await seeded();

      const band = await om.findMany("Person", { age: { $gte: 5, $lte: 10 } });
      expect(idsOf(band)).toEqual([2, 3, 4]);

      const bandWithoutSeven = await om.findMany("Person", { age: { $gte: 5, $lte: 10, $ne: 7 } });
      expect(idsOf(bandWithoutSeven)).toEqual([2, 4]);

      const first = await om.findFirst(
        "Person",
        { age: { $gte: 5, $lte: 10, $ne: 5 } },
        { orderBy: ["age", "asc"] },
      );
      expect(Number(first?.["id"])).toBe(3);
    });

    test("count keeps two and three conditions on one field", async () => {
      const om = await seeded();

      expect(await om.count("Person", { age: { $gte: 5, $lte: 10 } })).toBe(3);
      expect(await om.count("Person", { age: { $gte: 5, $lte: 10, $ne: 7 } })).toBe(2);
    });

    test("updateMany keeps two and three conditions on one field", async () => {
      const om1 = await seeded();
      const n2 = await om1.updateMany("Person", { age: { $gte: 5, $lte: 10 } }, { note: "in-band" });
      expect(n2).toBe(3);
      const updated2 = await om1.findMany("Person", { note: "in-band" });
      expect(idsOf(updated2)).toEqual([2, 3, 4]);
      expect((await om1.findById("Person", 5))?.["note"]).toBe("keep-high");

      const om2 = await seeded();
      const n3 = await om2.updateMany("Person", { age: { $gte: 5, $lte: 10, $ne: 7 } }, { note: "ends" });
      expect(n3).toBe(2);
      const updated3 = await om2.findMany("Person", { note: "ends" });
      expect(idsOf(updated3)).toEqual([2, 4]);
      expect((await om2.findById("Person", 3))?.["note"]).toBeNull();
      expect((await om2.findById("Person", 5))?.["note"]).toBe("keep-high");
    });

    test("deleteMany keeps two and three conditions on one field", async () => {
      const om1 = await seeded();
      const d2 = await om1.deleteMany("Person", { age: { $gte: 5, $lte: 10 } });
      expect(d2).toBe(3);
      expect(idsOf(await om1.findMany("Person"))).toEqual([1, 5]);

      const om2 = await seeded();
      const d3 = await om2.deleteMany("Person", { age: { $gte: 5, $lte: 10, $ne: 7 } });
      expect(d3).toBe(2);
      expect(idsOf(await om2.findMany("Person"))).toEqual([1, 3, 5]);
    });

    test("$or and $and keep sibling keys on the same filter object across reads, count, updateMany, deleteMany", async () => {
      const om = await seeded();

      // $or beside a field: rows 1 (age 2, OPEN) and 5 (age 15, CLOSED); only row 1 is OPEN.
      const orFilter = { $or: [{ age: 2 }, { age: 15 }], status: "OPEN" };
      expect(idsOf(await om.findMany("Person", orFilter))).toEqual([1]);
      expect(await om.count("Person", orFilter)).toBe(1);

      // $and beside a field: ages [5, 10] are 2, 3, 4; only row 2 is OPEN.
      const andFilter = { $and: [{ age: { $gte: 5 } }, { age: { $lte: 10 } }], status: "OPEN" };
      expect(idsOf(await om.findMany("Person", andFilter))).toEqual([2]);
      expect(await om.count("Person", andFilter)).toBe(1);

      // Both $and and $or beside a field on one object.
      const bothFilter = {
        $and: [{ age: { $gte: 5, $lte: 15 } }],
        $or: [{ status: "OPEN" }, { status: "CLOSED" }],
        note: { $like: "keep%" },
      };
      expect(idsOf(await om.findMany("Person", bothFilter))).toEqual([2, 5]);

      // updateMany with $or beside a field must not touch CLOSED row 5.
      const updated = await om.updateMany("Person", orFilter, { note: "or-updated" });
      expect(updated).toBe(1);
      expect((await om.findById("Person", 1))?.["note"]).toBe("or-updated");
      expect((await om.findById("Person", 5))?.["note"]).toBe("keep-high");

      // deleteMany with $or beside a field must not delete CLOSED row 5.
      const deleted = await om.deleteMany("Person", orFilter);
      expect(deleted).toBe(1);
      expect(idsOf(await om.findMany("Person"))).toEqual([2, 3, 4, 5]);
    });

    test("null under $eq / $ne, int-backed enum, duration, and uuid encoding work with multiple operators", async () => {
      const om = await seeded();

      // $eq: null and $ne: null alone and paired with another operator
      expect(idsOf(await om.findMany("Person", { note: { $eq: null } }))).toEqual([3]);
      expect(idsOf(await om.findMany("Person", { note: { $ne: null, $like: "keep%" } }))).toEqual([1, 2, 5]);

      // int-backed enum with two operators
      expect(idsOf(await om.findMany("Person", { status: { $in: ["OPEN", "PENDING"], $ne: "PENDING" } }))).toEqual([1, 2]);

      // duration range with two operators
      expect(idsOf(await om.findMany("Person", { span: { $gte: "PT5M", $lte: "PT10M" } }))).toEqual([2, 3, 4]);

      // uuid with two operators
      expect(idsOf(await om.findMany("Person", { externalId: { $in: [UUID_2, UUID_3, UUID_4], $ne: UUID_3 } }))).toEqual([2, 4]);
    });

    test("unknown operator beside a known operator is refused by name", async () => {
      const om = await seeded();
      const bad = { age: { $gte: 5, $foo: 1 } } as never;

      await expect(om.findMany("Person", bad)).rejects.toThrow(MetadataError);
      await expect(om.findMany("Person", bad)).rejects.toThrow(/\$foo/);
      await expect(om.count("Person", bad)).rejects.toThrow(/\$foo/);
      await expect(om.updateMany("Person", bad, { note: "x" })).rejects.toThrow(/\$foo/);
      await expect(om.deleteMany("Person", bad)).rejects.toThrow(/\$foo/);
    });

    test("$and: undefined and $or: undefined are refused by name on findMany and deleteMany, alone and beside a field", async () => {
      const om = await seeded();
      const cases: Array<[string, Record<string, unknown>]> = [
        ["$and", { $and: undefined }],
        ["$or", { $or: undefined }],
        ["$and", { status: "OPEN", $and: undefined }],
        ["$or", { status: "OPEN", $or: undefined }],
      ];

      for (const [key, filter] of cases) {
        const pattern = new RegExp(`\\${key}`);
        await expect(om.findMany("Person", filter as never)).rejects.toThrow(MetadataError);
        await expect(om.findMany("Person", filter as never)).rejects.toThrow(pattern);
        await expect(om.deleteMany("Person", filter as never)).rejects.toThrow(MetadataError);
        await expect(om.deleteMany("Person", filter as never)).rejects.toThrow(pattern);
      }

      // None of the refused deleteMany calls may delete any row.
      expect(idsOf(await om.findMany("Person"))).toEqual([1, 2, 3, 4, 5]);
    });
  });
}
