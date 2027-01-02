/**
 * When an existing application's view gains the previously missing inherited/own computed
 * columns, the migration is an ordinary view change (drop and create the view) and leaves
 * every table, column, index and foreign key untouched.
 */
import { describe, expect, test } from "bun:test";
import { diff } from "../../src/diff/index.js";
import { emit } from "../../src/emit/index.js";
import { viewFingerprint } from "../../src/view-fingerprint.js";
import type { SchemaSnapshot, ViewDescriptor } from "../../src/types.js";

const OLD_BODY = [
  "  SELECT",
  "    o.id AS id,",
  "    o.code AS code",
  "  FROM orders o",
].join("\n");

const NEW_BODY = [
  "  SELECT",
  "    o.id AS id,",
  "    o.code AS code,",
  "    (SELECT o1.body FROM order_notes o1 WHERE o1.order_id = o.id ORDER BY o1.recorded_at DESC NULLS LAST, o1.id ASC LIMIT 1) AS latest_note,",
  "    COUNT(DISTINCT o0.id) AS line_count",
  "  FROM orders o",
  "  LEFT OUTER JOIN order_lines o0 ON o0.order_id = o.id",
  "  GROUP BY o.id, o.code",
].join("\n");

function snapshotWith(view: ViewDescriptor): SchemaSnapshot {
  return {
    tables: [
      {
        name: "orders",
        columns: [
          { name: "id", sqlType: { kind: "integer", bits: 64 }, nullable: false },
          { name: "code", sqlType: { kind: "text" }, nullable: false },
        ],
        indexes: [],
        foreignKeys: [],
        primaryKey: ["id"],
        checks: [],
      },
      {
        name: "order_notes",
        columns: [
          { name: "id", sqlType: { kind: "integer", bits: 64 }, nullable: false },
          { name: "order_id", sqlType: { kind: "integer", bits: 64 }, nullable: false },
          { name: "body", sqlType: { kind: "text" }, nullable: false },
          { name: "recorded_at", sqlType: { kind: "timestamp", withTimezone: true }, nullable: false },
        ],
        indexes: [],
        foreignKeys: [{ name: "order_notes_order_id_fk", columns: ["order_id"], refTable: "orders", refColumns: ["id"] }],
        primaryKey: ["id"],
        checks: [],
      },
      {
        name: "order_lines",
        columns: [
          { name: "id", sqlType: { kind: "integer", bits: 64 }, nullable: false },
          { name: "order_id", sqlType: { kind: "integer", bits: 64 }, nullable: false },
          { name: "sku", sqlType: { kind: "text" }, nullable: false },
        ],
        indexes: [],
        foreignKeys: [{ name: "order_lines_order_id_fk", columns: ["order_id"], refTable: "orders", refColumns: ["id"] }],
        primaryKey: ["id"],
        checks: [],
      },
    ],
    views: [view],
  };
}

describe("existing view gaining inherited and own computed columns migrates cleanly", () => {
  test("postgres: offline diff plans only drop-view + create-view with zero table changes", async () => {
    const oldSnap = snapshotWith({
      name: "v_order_listing",
      sql: OLD_BODY,
      fingerprint: viewFingerprint(OLD_BODY),
      dependsOn: ["orders"],
    });
    const newSnap = snapshotWith({
      name: "v_order_listing",
      sql: NEW_BODY,
      fingerprint: viewFingerprint(NEW_BODY),
      dependsOn: ["orders", "order_lines", "order_notes"],
    });

    const result = await diff(newSnap, oldSnap, { dialect: "postgres" });
    expect(result.blocked).toEqual([]);
    expect(result.changes.map((c) => c.kind)).toEqual(["drop-view", "create-view"]);

    const ddl = emit(result.changes, { dialect: "postgres" }).up;
    expect(ddl).toContain('DROP VIEW IF EXISTS "v_order_listing"');
    expect(ddl).toContain('CREATE VIEW "v_order_listing" AS');
    expect(ddl).toContain("AS latest_note");
    expect(ddl).toContain("AS line_count");
    expect(ddl).not.toMatch(/ALTER TABLE|CREATE TABLE|DROP TABLE/);
  });

  for (const dialect of ["sqlite", "d1"] as const) {
    test(`${dialect}: diff emits DROP VIEW + CREATE VIEW and touches no tables`, async () => {
      const oldSnap = snapshotWith({
        name: "v_order_listing",
        sql: `CREATE VIEW "v_order_listing" AS\n${OLD_BODY}`,
        dependsOn: ["orders"],
      });
      const newSnap = snapshotWith({
        name: "v_order_listing",
        sql: NEW_BODY,
        fingerprint: viewFingerprint(NEW_BODY),
        dependsOn: ["orders", "order_lines", "order_notes"],
      });

      const result = await diff(newSnap, oldSnap, { dialect });
      expect(result.blocked).toEqual([]);
      expect(result.changes.map((c) => c.kind)).toEqual(["replace-view"]);

      const ddl = emit(result.changes, { dialect }).up;
      expect(ddl).toContain('DROP VIEW IF EXISTS "v_order_listing"');
      expect(ddl).toContain('CREATE VIEW "v_order_listing" AS');
      expect(ddl).toContain("AS latest_note");
      expect(ddl).toContain("AS line_count");
      expect(ddl).not.toMatch(/ALTER TABLE|CREATE TABLE|DROP TABLE/);
    });
  }
});
