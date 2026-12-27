// @autoSet stamping in ObjectManager: onCreate stamps on create only and cannot be
// overwritten on update; onUpdate stamps on every write (create, createMany, update,
// updateMany, guardedUpdate), overriding any caller-supplied value.

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kysely, sql } from "kysely";
import { LibsqlDialect } from "@libsql/kysely-libsql";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { ObjectManager } from "../src/index.js";
import { inMemoryDriver, kyselyDriver } from "../src/drivers/index.js";
import type { Row } from "../src/persistence-driver.js";

const MODEL = {
  "metadata.root": {
    package: "acme",
    children: [
      {
        "object.entity": {
          name: "StampedBase",
          abstract: true,
          children: [
            { "field.long": { name: "id" } },
            { "field.timestamp": { name: "createdAt", "@required": true, "@autoSet": "onCreate" } },
            { "field.timestamp": { name: "updatedAt", "@required": true, "@autoSet": "onUpdate" } },
            { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Note",
          extends: "StampedBase",
          children: [
            { "source.rdb": { "@table": "notes" } },
            { "field.string": { name: "title", "@required": true } },
            { "field.enum": { name: "status", "@required": true, "@values": ["DRAFT", "PUBLISHED"], "@default": "DRAFT" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Entry",
          children: [
            { "source.rdb": { "@table": "entries" } },
            { "field.long": { name: "id" } },
            { "field.timestamp": { name: "createdAt", "@required": true, "@autoSet": "onCreate" } },
            { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "TemporalKinds",
          children: [
            { "source.rdb": { "@table": "temporal_kinds" } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "label", "@required": true } },
            { "field.date": { name: "createdDate", "@required": true, "@autoSet": "onCreate" } },
            { "field.time": { name: "updatedTime", "@required": true, "@autoSet": "onUpdate" } },
            { "field.timestamp": { name: "localStamp", "@required": true, "@localTime": true, "@autoSet": "onCreate" } },
            { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
          ],
        },
      },
    ],
  },
};

const OLD = "2000-01-01T00:00:00.000Z";
const SPOOF = "2005-05-05T00:00:00.000Z";
const ISO_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIME = /^\d{2}:\d{2}:\d{2}\.\d{3}$/;

const dir = mkdtempSync(join(process.env["DEV_SCRATCH"] ?? tmpdir(), "om-autoset-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function assertRecent(value: unknown, beforeMs: number, afterMs: number): void {
  expect(typeof value).toBe("string");
  expect(value as string).toMatch(ISO_TS);
  const ms = Date.parse(value as string);
  expect(ms).toBeGreaterThanOrEqual(beforeMs);
  expect(ms).toBeLessThanOrEqual(afterMs);
}

async function loadRoot() {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify(MODEL)),
  ]);
  expect(errors.map((e) => e.message)).toEqual([]);
  return root;
}

async function sqliteManager(name: string): Promise<{ om: ObjectManager; db: Kysely<Record<string, Row>> }> {
  const root = await loadRoot();
  const db = new Kysely<Record<string, Row>>({
    dialect: new LibsqlDialect({ url: `file:${join(dir, name)}.db` }),
  });
  await sql.raw(
    "CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'DRAFT', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
  ).execute(db);
  await sql.raw(
    "CREATE TABLE temporal_kinds (id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT NOT NULL, created_date TEXT NOT NULL, updated_time TEXT NOT NULL, local_stamp TEXT NOT NULL)",
  ).execute(db);
  await sql.raw("CREATE TABLE entries (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL)").execute(db);
  return { om: new ObjectManager({ metadata: root, driver: kyselyDriver({ db, dialect: "sqlite" }) }), db };
}

describe("ObjectManager @autoSet stamping", () => {
  test("create stamps onCreate and onUpdate when omitted and overrides caller values", async () => {
    const { om, db } = await sqliteManager("create");
    try {
      const t0 = Date.now();
      const created = await om.create("Note", { title: "Omitted" });
      const t1 = Date.now();
      assertRecent(created["createdAt"], t0, t1);
      assertRecent(created["updatedAt"], t0, t1);
      expect(created["createdAt"]).toBe(created["updatedAt"]);

      const t2 = Date.now();
      const overridden = await om.create("Note", {
        title: "Override",
        createdAt: OLD,
        updatedAt: OLD,
      });
      const t3 = Date.now();
      assertRecent(overridden["createdAt"], t2, t3);
      assertRecent(overridden["updatedAt"], t2, t3);
      expect(overridden["createdAt"]).toBe(overridden["updatedAt"]);
      expect(overridden["createdAt"]).not.toBe(OLD);
    } finally {
      await db.destroy();
    }
  });

  test("createMany stamps onCreate and onUpdate on every row", async () => {
    const { om, db } = await sqliteManager("create-many");
    try {
      const t0 = Date.now();
      const rows = await om.createMany("Note", [
        { title: "Bulk A" },
        { title: "Bulk B", createdAt: OLD, updatedAt: OLD },
      ]);
      const t1 = Date.now();
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        assertRecent(row["createdAt"], t0, t1);
        assertRecent(row["updatedAt"], t0, t1);
        expect(row["createdAt"]).toBe(row["updatedAt"]);
      }
    } finally {
      await db.destroy();
    }
  });

  test("update preserves onCreate (ignoring caller) and stamps onUpdate", async () => {
    const { om, db } = await sqliteManager("update");
    try {
      await sql.raw(
        `INSERT INTO notes (id, title, status, created_at, updated_at) VALUES (10, 'Seed', 'DRAFT', '${OLD}', '${OLD}')`,
      ).execute(db);

      const t0 = Date.now();
      const updated = await om.update("Note", 10, {
        title: "Edited",
        createdAt: SPOOF,
        updatedAt: SPOOF,
      });
      const t1 = Date.now();
      expect(updated).not.toBeNull();
      expect(updated!["title"]).toBe("Edited");
      expect(updated!["createdAt"]).toBe(OLD);
      assertRecent(updated!["updatedAt"], t0, t1);
      expect(updated!["updatedAt"]).not.toBe(SPOOF);
    } finally {
      await db.destroy();
    }
  });

  test("updateMany preserves onCreate and stamps onUpdate on matching rows only", async () => {
    const { om, db } = await sqliteManager("update-many");
    try {
      await sql.raw(
        `INSERT INTO notes (id, title, status, created_at, updated_at) VALUES ` +
          `(1, 'One', 'DRAFT', '${OLD}', '${OLD}'), ` +
          `(2, 'Two', 'DRAFT', '${OLD}', '${OLD}'), ` +
          `(3, 'Three', 'PUBLISHED', '${OLD}', '${OLD}')`,
      ).execute(db);

      const t0 = Date.now();
      const count = await om.updateMany("Note", { status: { $eq: "DRAFT" } }, {
        title: "BulkEdited",
        createdAt: SPOOF,
        updatedAt: SPOOF,
      });
      const t1 = Date.now();
      expect(count).toBe(2);

      const rows = await om.findMany("Note", undefined, { orderBy: ["id", "asc"] });
      expect(rows[0]!["createdAt"]).toBe(OLD);
      assertRecent(rows[0]!["updatedAt"], t0, t1);
      expect(rows[1]!["createdAt"]).toBe(OLD);
      assertRecent(rows[1]!["updatedAt"], t0, t1);
      expect(rows[2]!["createdAt"]).toBe(OLD);
      expect(rows[2]!["updatedAt"]).toBe(OLD);
    } finally {
      await db.destroy();
    }
  });

  test("update of onCreate fields only answers the stored record", async () => {
    const { om, db } = await sqliteManager("update-empty");
    try {
      await sql.raw(`INSERT INTO entries (id, created_at) VALUES (1, '${OLD}')`).execute(db);
      expect(await om.update("Entry", 1, { createdAt: SPOOF })).toEqual({ id: 1, createdAt: OLD });
    } finally {
      await db.destroy();
    }
  });

  test("updateMany of onCreate fields only writes nothing and counts 0", async () => {
    const { om, db } = await sqliteManager("update-many-empty");
    try {
      await sql.raw(`INSERT INTO entries (id, created_at) VALUES (1, '${OLD}')`).execute(db);
      expect(await om.updateMany("Entry", { id: 1 }, { createdAt: SPOOF })).toBe(0);
      expect((await om.findById("Entry", 1))!["createdAt"]).toBe(OLD);
    } finally {
      await db.destroy();
    }
  });

  test("guardedUpdate stamps onUpdate while preserving onCreate", async () => {
    const { om, db } = await sqliteManager("guarded");
    try {
      await sql.raw(
        `INSERT INTO notes (id, title, status, created_at, updated_at) VALUES (1, 'Draft', 'DRAFT', '${OLD}', '${OLD}')`,
      ).execute(db);

      const t0 = Date.now();
      const moved = await om.guardedUpdate("Note", 1, { field: "status", from: ["DRAFT"], to: "PUBLISHED" });
      const t1 = Date.now();
      expect(moved).not.toBeNull();
      expect(moved!["status"]).toBe("PUBLISHED");
      expect(moved!["createdAt"]).toBe(OLD);
      assertRecent(moved!["updatedAt"], t0, t1);
    } finally {
      await db.destroy();
    }
  });

  test("stamps field.date, field.time, and @localTime field.timestamp in their wire formats", async () => {
    const root = await loadRoot();
    const om = new ObjectManager({ metadata: root, driver: inMemoryDriver() });
    const created = await om.create("TemporalKinds", { label: "t1" });
    expect(created["createdDate"]).toMatch(ISO_DATE);
    expect(created["updatedTime"]).toMatch(ISO_TIME);
    expect(created["localStamp"]).toMatch(ISO_TS);

    const updated = await om.update("TemporalKinds", created["id"], {
      label: "t2",
      createdDate: "1999-01-01",
      updatedTime: "00:00:00.000",
    });
    expect(updated!["createdDate"]).toBe(created["createdDate"]);
    expect(updated!["updatedTime"]).toMatch(ISO_TIME);
  });
});
