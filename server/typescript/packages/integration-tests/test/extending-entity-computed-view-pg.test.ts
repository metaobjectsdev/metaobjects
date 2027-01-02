/**
 * Real PostgreSQL test: an entity extending another entity and adding a count
 * (`origin.aggregate`) over its own to-many relationship gets a view carrying BOTH
 * that count AND an inherited latest-row (`origin.first`) field from the base, and the
 * generated TypeScript Drizzle queries read both columns cleanly from PostgreSQL.
 */
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  buildExpectedSchema,
  collectUnmanagedNames,
  diff,
  emit,
  introspectPostgres,
  splitSqlStatements,
  viewFingerprint,
} from "@metaobjectsdev/migrate-ts";
import { buildProjectionViews, defineConfig, runGen } from "@metaobjectsdev/codegen-ts";
import { entityFile, queriesFile } from "@metaobjectsdev/codegen-ts/generators";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { drizzle } from "drizzle-orm/node-postgres";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Pool } from "pg";
import { bigintAsNumberTypes } from "../src/pg-bigint-number-types.ts";
import { pgPoolCloser } from "../src/pg-pool-close.ts";
import { startPostgres, type RunningPg } from "../src/postgres-container.ts";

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

let pg: RunningPg;
let k: Kysely<Record<string, unknown>>;
let closeK: (() => Promise<void>) | undefined;
let drizzlePool: Pool;
let root: MetaRoot;
let tmpDir: string;

beforeAll(async () => {
  pg = await startPostgres();
  const pool = new Pool({ connectionString: pg.connectionUri, max: 1 });
  k = new Kysely<Record<string, unknown>>({ dialect: new PostgresDialect({ pool }) });
  closeK = pgPoolCloser(pool, () => k.destroy());
  drizzlePool = new Pool({ connectionString: pg.connectionUri, max: 1, types: bigintAsNumberTypes });

  const loaded = await new MetaDataLoader().load([
    new InMemoryStringSource(JSON.stringify(ORDERS_META), { id: "meta.orders.json" }),
    new InMemoryStringSource(JSON.stringify(FULFILLMENT_META), { id: "meta.fulfillment.json" }),
    new InMemoryStringSource(JSON.stringify(BOARD_META), { id: "meta.board.json" }),
  ]);
  expect(loaded.errors).toEqual([]);
  root = loaded.root;

  const here = dirname(fileURLToPath(import.meta.url));
  const genTmpRoot = join(here, "..", ".gen-tmp");
  mkdirSync(genTmpRoot, { recursive: true });
  tmpDir = mkdtempSync(join(genTmpRoot, "extending-entity-computed-pg-"));
}, 120_000);

afterAll(async () => {
  await drizzlePool?.end().catch(() => {});
  await closeK?.();
  await pg?.stop();
  if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
}, 60_000);

describe("extending entity with count and inherited latest-row (postgres)", () => {
  test("creates the view and reads both lineCount and inherited latestNote through generated code", async () => {
    const views = buildProjectionViews(root, { dialect: "postgres" });
    const expected = buildExpectedSchema(root, { views });
    const result = await diff({
      expected,
      actual: await introspectPostgres(k),
      dialect: "postgres",
      unmanagedNames: collectUnmanagedNames(root),
    });
    expect(result.blocked).toEqual([]);
    for (const stmt of splitSqlStatements(emit(result.changes, { dialect: "postgres" }).up)) {
      await sql.raw(stmt).execute(k);
    }

    const gen = await runGen({
      metadata: root,
      config: defineConfig({
        outDir: tmpDir,
        extStyle: "none",
        dialect: "postgres",
        generators: [entityFile(), queriesFile()],
      }),
    });
    expect(gen.warnings).toEqual([]);

    await sql.raw(`INSERT INTO orders (id, code) VALUES (1, 'ORD-1'), (2, 'ORD-2')`).execute(k);
    await sql.raw(
      `INSERT INTO order_notes (id, order_id, body, recorded_at) VALUES ` +
        `(10, 1, 'Received', '2026-01-01T10:00:00Z'), ` +
        `(11, 1, 'Packed', '2026-01-02T10:00:00Z')`,
    ).execute(k);
    await sql.raw(
      `INSERT INTO order_lines (id, order_id, sku) VALUES ` +
        `(100, 1, 'SKU-A'), (101, 1, 'SKU-B'), (102, 1, 'SKU-C')`,
    ).execute(k);

    const queriesUrl = pathToFileURL(join(tmpDir, "OrderListing.queries.ts")).href;
    const queries = await import(queriesUrl) as {
      findOrderListingById: (db: unknown, id: number) => Promise<{
        id: number; code: string; latestNote: string | null; lineCount: number | null;
      } | null>;
      listOrderListings: (db: unknown) => Promise<Array<{
        id: number; code: string; latestNote: string | null; lineCount: number | null;
      }>>;
    };

    const db = drizzle(drizzlePool);
    const first = await queries.findOrderListingById(db, 1);
    const second = await queries.findOrderListingById(db, 2);
    const all = (await queries.listOrderListings(db)).sort((a, b) => a.id - b.id);

    expect(first).toEqual({ id: 1, code: "ORD-1", latestNote: "Packed", lineCount: 3 });
    expect(second).toEqual({ id: 2, code: "ORD-2", latestNote: null, lineCount: 0 });
    expect(all).toEqual([
      { id: 1, code: "ORD-1", latestNote: "Packed", lineCount: 3 },
      { id: 2, code: "ORD-2", latestNote: null, lineCount: 0 },
    ]);

    // Simulate an existing application whose v_order_listing was created before the fix
    // (without latest_note or line_count): migrating to the current model plans ONLY a
    // view drop + create with no table changes, and generated reads work again afterward.
    const oldBody = "SELECT o.id AS id, o.code AS code FROM orders o";
    await sql.raw(`DROP VIEW "v_order_listing"`).execute(k);
    await sql.raw(`CREATE VIEW "v_order_listing" AS ${oldBody}`).execute(k);
    await sql.raw(`COMMENT ON VIEW "v_order_listing" IS 'metaobjects:v1:sha256:${viewFingerprint(oldBody)}'`).execute(k);

    const upgrade = await diff({
      expected,
      actual: await introspectPostgres(k),
      dialect: "postgres",
      unmanagedNames: collectUnmanagedNames(root),
    });
    expect(upgrade.blocked).toEqual([]);
    expect(upgrade.changes.map((c) => c.kind)).toEqual(["drop-view", "create-view"]);
    for (const stmt of splitSqlStatements(emit(upgrade.changes, { dialect: "postgres" }).up)) {
      await sql.raw(stmt).execute(k);
    }
    expect(await queries.findOrderListingById(db, 1)).toEqual({
      id: 1, code: "ORD-1", latestNote: "Packed", lineCount: 3,
    });
  }, 60_000);

  test("two tables holding rows with the same ids: refuses base-table ref (even inherited) and counts only own-table rows", async () => {
    const own = (name: string) => ({ "source.rdb": { "@table": name } });
    const key = [
      { "identity.primary": { name: "pk", "@fields": ["id"] } },
      { "field.long": { name: "id" } },
    ];
    const ref = (name: string, fk: string, target: string) => [
      { "field.long": { name: fk } },
      { "identity.reference": { name, "@fields": [fk], "@references": target } },
    ];
    const load = async (noteRefs: unknown[], onBase = false) => {
      const countField = {
        "field.long": {
          name: "noteCount",
          children: [
            {
              "origin.aggregate": {
                "@agg": "count",
                "@of": "AccountNote.id",
                "@via": onBase ? "Account.notes" : "PremiumAccount.notes",
              },
            },
          ],
        },
      };
      const loaded = await new MetaDataLoader().load([
        new InMemoryStringSource(
          JSON.stringify({
            "metadata.root": {
              package: "acme::accounts",
              children: [
                {
                  "object.entity": {
                    name: "Account",
                    children: [
                      own("accounts"),
                      ...(onBase ? [{ "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_account" } }] : []),
                      ...key,
                      { "relationship.association": { name: "notes", "@objectRef": "AccountNote", "@cardinality": "many" } },
                      ...(onBase ? [countField] : []),
                    ],
                  },
                },
                {
                  "object.entity": {
                    name: "PremiumAccount",
                    extends: "Account",
                    children: [
                      own("premium_accounts"),
                      { "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_premium_account" } },
                      ...(onBase ? [] : [countField]),
                    ],
                  },
                },
                { "object.entity": { name: "AccountNote", children: [own("account_notes"), ...key, ...noteRefs] } },
              ],
            },
          }),
          { id: "meta.accounts.json" },
        ),
      ]);
      expect(loaded.errors).toEqual([]);
      return loaded.root;
    };

    // Both own-headed and inherited base-headed counts are refused when AccountNote only references Account.
    const ownHead = await load(ref("accountRef", "accountId", "Account"), false);
    expect(() => buildProjectionViews(ownHead, { dialect: "postgres" })).toThrow(
      /PremiumAccount\.noteCount \(@via "acme::accounts::PremiumAccount\.notes"\):.*"AccountNote\.accountRef"/,
    );
    const inheritedHead = await load(ref("accountRef", "accountId", "Account"), true);
    expect(() => buildProjectionViews(inheritedHead, { dialect: "postgres" })).toThrow(
      /PremiumAccount\.noteCount \(@via "acme::accounts::Account\.notes"\):.*"AccountNote\.accountRef"/,
    );

    // With a dedicated reference to PremiumAccount, both tables hold rows with ids 1 and 2;
    // notes attached to accounts(1) and accounts(2) must never leak into v_premium_account.
    const both = await load([
      ...ref("accountRef", "accountId", "Account"),
      ...ref("premiumRef", "premiumId", "PremiumAccount"),
    ]);
    const expected = buildExpectedSchema(both, { views: buildProjectionViews(both, { dialect: "postgres" }) });
    const result = await diff({ expected, actual: { tables: [], views: [] }, dialect: "postgres" });
    for (const stmt of splitSqlStatements(emit(result.changes, { dialect: "postgres" }).up)) {
      await sql.raw(stmt).execute(k);
    }
    await sql.raw(`INSERT INTO accounts (id) VALUES (1), (2)`).execute(k);
    await sql.raw(`INSERT INTO premium_accounts (id) VALUES (1), (2)`).execute(k);
    await sql.raw(
      `INSERT INTO account_notes (id, account_id, premium_id) VALUES ` +
        `(10, 1, NULL), (11, 1, NULL), (12, 1, NULL), (13, 2, 1)`,
    ).execute(k);

    const rows = await sql.raw(
      `SELECT id::int AS id, note_count::int AS n FROM v_premium_account ORDER BY id`,
    ).execute(k);
    expect(rows.rows).toEqual([
      { id: 1, n: 1 },
      { id: 2, n: 0 },
    ]);
  }, 60_000);
});
