// Keyed declared queries on a write-through entity (primary table + replica read view) must load
// ctx.row from the read view on real PostgreSQL regardless of whether api.rowCheck is off or on.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { drizzle } from "drizzle-orm/node-postgres";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Pool } from "pg";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { defineConfig, runGen } from "@metaobjectsdev/codegen-ts";
import { contractTypes, entityFile, serviceFile } from "@metaobjectsdev/codegen-ts/generators";
import { pgPoolCloser } from "../src/pg-pool-close.ts";
import { startPostgres, type RunningPg } from "../src/postgres-container.ts";

const PK = { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } };

const MODEL = {
  "metadata.root": {
    package: "acme::shop",
    children: [
      {
        "object.entity": {
          name: "Customer",
          children: [
            { "source.rdb": { "@table": "customers" } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "name", "@required": true, "@maxLength": 80 } },
            PK,
          ],
        },
      },
      {
        "object.entity": {
          name: "Order",
          children: [
            { "source.rdb": { "@role": "primary", "@table": "orders" } },
            { "source.rdb": { "@role": "replica", "@kind": "view", "@view": "v_order_with_customer" } },
            { "field.long": { name: "id" } },
            { "field.long": { name: "customerId", "@required": true } },
            { "field.int": { name: "amount", "@required": true } },
            {
              "field.string": {
                name: "customerName",
                children: [{ "origin.passthrough": { "@from": "Customer.name", "@via": "Order.customer" } }],
              },
            },
            { "relationship.association": { name: "customer", "@objectRef": "Customer", "@cardinality": "one" } },
            PK,
            { "identity.reference": { name: "fkCustomer", "@fields": ["customerId"], "@references": "Customer" } },
          ],
        },
      },
      {
        "object.value": {
          name: "OrderKeyInput",
          children: [{ "field.long": { name: "orderId", extends: "Order.id" } }],
        },
      },
      {
        "object.value": {
          name: "OrderInspectResult",
          children: [
            { "field.long": { name: "orderId", "@required": true } },
            { "field.string": { name: "customerName", "@required": true } },
          ],
        },
      },
      {
        "api.operational": {
          name: "Shop",
          children: [
            {
              "operation.query": {
                name: "inspectOrder",
                "@inputRef": "OrderKeyInput",
                "@outputRef": "OrderInspectResult",
                "@public": true,
              },
            },
            {
              "operation.query": {
                name: "peekOrder",
                "@inputRef": "OrderKeyInput",
                "@outputRef": "OrderInspectResult",
              },
            },
          ],
        },
      },
    ],
  },
};

const DDL = `
CREATE TABLE customers (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL
);
CREATE TABLE orders (
  id BIGSERIAL PRIMARY KEY,
  customer_id BIGINT NOT NULL REFERENCES customers(id),
  amount INTEGER NOT NULL
);
CREATE VIEW v_order_with_customer AS
SELECT o.id, o.customer_id, o.amount, c.name AS customer_name
FROM orders o
JOIN customers c ON c.id = o.customer_id;
`;

async function load(rowCheck: "off" | "on"): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify(MODEL), { id: "shop.json" }),
  ]);
  expect(errors.map((e) => e.message)).toEqual([]);
  root.apiGuard = "required";
  root.apiRowCheck = rowCheck;
  return root;
}

describe("keyed query on an object with a read view — PostgreSQL", () => {
  let pg: RunningPg;
  let pool: Pool;
  let closePool: (() => Promise<void>) | undefined;
  let tmp: string;
  let orderId: number;

  beforeAll(async () => {
    pg = await startPostgres();
    pool = new Pool({ connectionString: pg.connectionUri });
    closePool = pgPoolCloser(pool, () => pool.end());
    await pool.query(DDL);
    await pool.query("INSERT INTO customers (id, name) VALUES (1, 'Ada Lovelace')");
    const ins = await pool.query<{ id: string }>(
      "INSERT INTO orders (customer_id, amount) VALUES (1, 100) RETURNING id",
    );
    orderId = Number(ins.rows[0]!.id);

    const genTmpRoot = join(dirname(fileURLToPath(import.meta.url)), "..", ".gen-tmp");
    mkdirSync(genTmpRoot, { recursive: true });
    tmp = mkdtempSync(join(genTmpRoot, "query-read-view-pg-"));
  }, 120_000);

  afterAll(async () => {
    await closePool?.();
    await pg?.stop();
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }, 60_000);

  for (const rowCheck of ["off", "on"] as const) {
    test(`rowCheck=${rowCheck}: keyed queries load view-only fields from the replica view`, async () => {
      const sub = join(tmp, `rc-${rowCheck}`);
      const out = join(sub, "gen");
      const root = await load(rowCheck);
      const res = await runGen({
        config: defineConfig({
          outDir: out,
          extStyle: "none",
          dialect: "postgres",
          outputLayout: "package",
          generators: [entityFile(), contractTypes(), serviceFile()],
        }),
        metadata: root,
        projectRoot: sub,
      });
      expect(res.warnings).toEqual([]);

      const { createShopService } = await import(pathToFileURL(join(out, "acme/shop/service/index.ts")).href);
      const db = drizzle(pool);
      const service = createShopService({
        db,
        policy: { allows: () => true },
        bodies: {
          inspectOrder: async (_input: { orderId: number }, ctx: { row: { id: number; customerName?: string } }) => ({
            orderId: ctx.row.id,
            customerName: ctx.row.customerName ?? "<missing>",
          }),
          peekOrder: async (_input: { orderId: number }, ctx: { row: { id: number; customerName?: string } }) => ({
            orderId: ctx.row.id,
            customerName: ctx.row.customerName ?? "<missing>",
          }),
        },
      });

      const pub = await service.inspectOrder(orderId, {});
      expect(pub).toEqual({ ok: true, value: { orderId, customerName: "Ada Lovelace" } });

      const guarded = await service.peekOrder(orderId, {}, { actor: { id: "u1" } });
      expect(guarded).toEqual({ ok: true, value: { orderId, customerName: "Ada Lovelace" } });
    }, 60_000);
  }
});
