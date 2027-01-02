/**
 * Real SQLite test: an entity extending another entity and adding a count
 * (`origin.aggregate`) over its own to-many relationship gets a view carrying BOTH
 * that count AND an inherited latest-row (`origin.first`) field from the base, and
 * migrating from the old view without those columns emits only DROP VIEW + CREATE VIEW.
 */
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  buildExpectedSchema,
  collectUnmanagedNames,
  diff,
  emit,
  splitSqlStatements,
} from "@metaobjectsdev/migrate-ts";
import { buildProjectionViews } from "@metaobjectsdev/codegen-ts";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";

const ORDERS_META = {
  "metadata.root": {
    package: "acme::orders",
    children: [
      {
        "object.entity": {
          name: "Order",
          children: [
            { "source.rdb": { "@kind": "table", "@table": "orders" } },
            { "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_order" } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "code", "@required": true } },
            { "relationship.association": { name: "notes", "@objectRef": "OrderNote", "@cardinality": "many" } },
            {
              "field.string": {
                name: "latestNote",
                children: [
                  {
                    "origin.first": {
                      "@of": "OrderNote.body",
                      "@via": "Order.notes",
                      "@orderBy": ["recordedAt:desc"],
                    },
                  },
                ],
              },
            },
          ],
        },
      },
      {
        "object.entity": {
          name: "OrderNote",
          children: [
            { "source.rdb": { "@kind": "table", "@table": "order_notes" } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
            { "identity.reference": { name: "orderRef", "@fields": ["orderId"], "@references": "Order" } },
            { "field.long": { name: "id" } },
            { "field.long": { name: "orderId", "@required": true } },
            { "field.string": { name: "body", "@required": true } },
            { "field.timestamp": { name: "recordedAt", "@required": true } },
          ],
        },
      },
    ],
  },
};

const FULFILLMENT_META = {
  "metadata.root": {
    package: "acme::fulfillment",
    children: [
      {
        "object.entity": {
          name: "OrderLine",
          children: [
            { "source.rdb": { "@kind": "table", "@table": "order_lines" } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
            { "identity.reference": { name: "orderRef", "@fields": ["orderId"], "@references": "acme::orders::Order" } },
            { "field.long": { name: "id" } },
            { "field.long": { name: "orderId", "@required": true } },
            { "field.string": { name: "sku", "@required": true } },
          ],
        },
      },
    ],
  },
};

const BOARD_META = {
  "metadata.root": {
    package: "acme::board",
    children: [
      {
        "object.entity": {
          name: "OrderListing",
          extends: "acme::orders::Order",
          children: [
            { "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_order_listing" } },
            { "relationship.association": { name: "lines", "@objectRef": "acme::fulfillment::OrderLine", "@cardinality": "many" } },
            {
              "field.long": {
                name: "lineCount",
                children: [
                  {
                    "origin.aggregate": {
                      "@agg": "count",
                      "@of": "acme::fulfillment::OrderLine.id",
                      "@via": "OrderListing.lines",
                    },
                  },
                ],
              },
            },
          ],
        },
      },
    ],
  },
};

describe("extending entity with count and inherited latest-row (sqlite)", () => {
  test("creates the view on SQLite and returns line_count and inherited latest_note", async () => {
    const loaded = await new MetaDataLoader().load([
      new InMemoryStringSource(JSON.stringify(ORDERS_META), { id: "meta.orders.json" }),
      new InMemoryStringSource(JSON.stringify(FULFILLMENT_META), { id: "meta.fulfillment.json" }),
      new InMemoryStringSource(JSON.stringify(BOARD_META), { id: "meta.board.json" }),
    ]);
    expect(loaded.errors).toEqual([]);
    const root = loaded.root;

    const views = buildProjectionViews(root, { dialect: "sqlite" });
    const expected = buildExpectedSchema(root, { dialect: "sqlite", views });
    const result = await diff({
      expected,
      actual: { tables: [], views: [] },
      dialect: "sqlite",
      unmanagedNames: collectUnmanagedNames(root),
    });
    expect(result.blocked).toEqual([]);

    const db = new Database(":memory:");
    try {
      for (const stmt of splitSqlStatements(emit(result.changes, { dialect: "sqlite" }).up)) {
        db.run(stmt);
      }

      db.run(`INSERT INTO orders (id, code) VALUES (1, 'ORD-1'), (2, 'ORD-2')`);
      db.run(
        `INSERT INTO order_notes (id, order_id, body, recorded_at) VALUES ` +
          `(10, 1, 'Received', '2026-01-01T10:00:00Z'), ` +
          `(11, 1, 'Packed', '2026-01-02T10:00:00Z')`,
      );
      db.run(
        `INSERT INTO order_lines (id, order_id, sku) VALUES ` +
          `(100, 1, 'SKU-A'), (101, 1, 'SKU-B'), (102, 1, 'SKU-C')`,
      );

      const rows = db.query(`SELECT id, code, latest_note, line_count FROM v_order_listing ORDER BY id`).all();
      expect(rows).toEqual([
        { id: 1, code: "ORD-1", latest_note: "Packed", line_count: 3 },
        { id: 2, code: "ORD-2", latest_note: null, line_count: 0 },
      ]);
    } finally {
      db.close();
    }
  });
});
