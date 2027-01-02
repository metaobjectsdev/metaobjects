// A declared command (or derived transition command) on an object with a read view beside its
// table must answer with every field of that view, read back inside the same transaction while
// keeping the write lock on the base table. Objects without a read view stay unchanged.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { eq } from "drizzle-orm";
import Fastify, { type FastifyInstance } from "fastify";
import { Hono } from "hono";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { defineConfig, runGen } from "../src/index.js";
import { contractTypes, entityFile, serviceFile, serviceRoutesFile, serviceRoutesHonoFile } from "../src/generators/index.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";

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
              "field.enum": {
                name: "status",
                "@values": ["open", "approved", "cancelled", "archived"],
                "@default": "open",
                children: [
                  { "transition.action": { name: "approve", "@from": ["open"], "@to": "approved", "@public": true } },
                  { "transition.action": { name: "cancel", "@from": ["open"], "@to": "cancelled", "@public": true } },
                  { "transition.action": { name: "archive", "@from": ["open", "approved"], "@to": "archived", "@public": true } },
                ],
              },
            },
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
          name: "ApproveOrderInput",
          children: [
            { "field.long": { name: "orderId", extends: "Order.id" } },
            { "field.string": { name: "note", "@maxLength": 80 } },
          ],
        },
      },
      {
        "object.value": {
          name: "AdjustAmountInput",
          children: [
            { "field.long": { name: "orderId", extends: "Order.id" } },
            { "field.int": { name: "amount", "@required": true } },
          ],
        },
      },
      {
        "object.value": {
          name: "RecordReceiptInput",
          children: [
            { "field.long": { name: "orderId", extends: "Order.id" } },
            { "field.string": { name: "note", "@required": true, "@maxLength": 80 } },
          ],
        },
      },
      {
        "object.value": {
          name: "OrderReceipt",
          children: [
            { "field.long": { name: "orderId", "@required": true } },
            { "field.string": { name: "note", "@required": true } },
          ],
        },
      },
      {
        "object.value": {
          name: "BatchApproveInput",
          children: [{ "field.long": { name: "orderIds", extends: "Order.id", isArray: true } }],
        },
      },
      {
        "object.value": {
          name: "BatchApproveOutput",
          children: [{ "field.long": { name: "approvedIds", isArray: true } }],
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
            {
              "operation.command": {
                name: "approveOrder",
                "@inputRef": "ApproveOrderInput",
                "@outputRef": "Order",
                "@transitions": ["approve"],
                "@public": true,
              },
            },
            {
              "operation.command": {
                name: "adjustAmount",
                "@inputRef": "AdjustAmountInput",
                "@outputRef": "Order",
                "@public": true,
              },
            },
            {
              "operation.command": {
                name: "recordReceipt",
                "@inputRef": "RecordReceiptInput",
                "@outputRef": "OrderReceipt",
                "@public": true,
              },
            },
            {
              "operation.command": {
                name: "batchApprove",
                "@inputRef": "BatchApproveInput",
                "@outputRef": "BatchApproveOutput",
                "@public": true,
              },
            },
            {
              "operation.command": {
                name: "purgeOrder",
                "@inputRef": "OrderKeyInput",
                "@public": true,
              },
            },
            {
              "operation.command": {
                name: "deleteReturningOrder",
                "@inputRef": "OrderKeyInput",
                "@outputRef": "Order",
                "@public": true,
              },
            },
            {
              "operation.command": {
                name: "resolveCustomer",
                "@inputRef": "OrderKeyInput",
                "@outputRef": "Customer",
                "@public": true,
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
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL
);
CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open'
);
CREATE VIEW v_order_with_customer AS
SELECT o.id, o.customer_id, o.amount, o.status, c.name AS customer_name
FROM orders o
JOIN customers c ON c.id = o.customer_id
WHERE o.status != 'archived';
`;

async function load(doc: unknown, configure?: (root: MetaRoot) => void): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify(doc), { id: "shop.json" }),
  ]);
  expect(errors.map((e) => e.message)).toEqual([]);
  configure?.(root);
  return root;
}

describe("commands on an object with a read view — SQLite end-to-end", () => {
  let tmp: string;
  let sqlite: Database;
  let fastify: FastifyInstance;
  let hono: Hono;
  let rendered: Record<string, string>;
  // biome-ignore lint/suspicious/noExplicitAny: dynamically imported generated service
  let service: any;

  beforeAll(async () => {
    const genTmpRoot = join(dirname(fileURLToPath(import.meta.url)), "..", ".gen-tmp");
    mkdirSync(genTmpRoot, { recursive: true });
    tmp = mkdtempSync(join(genTmpRoot, "cmd-read-view-"));
    const root = await load(MODEL);
    const out = join(tmp, "gen");
    const result = await runGen({
      config: defineConfig({
        outDir: out,
        extStyle: "none",
        dialect: "sqlite",
        outputLayout: "package",
        generators: [entityFile(), contractTypes(), serviceFile(), serviceRoutesFile(), serviceRoutesHonoFile()],
      }),
      metadata: root,
      projectRoot: tmp,
    });
    expect(result.warnings.filter((w) => !w.includes("two api-layer frameworks"))).toEqual([]);
    const readGen = (rel: string) => readFileSync(join(out, rel), "utf8");
    rendered = {
      "acme/shop/service/inspectOrder.ts": readGen("acme/shop/service/inspectOrder.ts"),
      "acme/shop/service/peekOrder.ts": readGen("acme/shop/service/peekOrder.ts"),
      "acme/shop/service/approveOrder.ts": readGen("acme/shop/service/approveOrder.ts"),
      "acme/shop/service/adjustAmount.ts": readGen("acme/shop/service/adjustAmount.ts"),
      "acme/shop/service/purgeOrder.ts": readGen("acme/shop/service/purgeOrder.ts"),
      "acme/shop/service/recordReceipt.ts": readGen("acme/shop/service/recordReceipt.ts"),
      "acme/shop/service/cancelOrder.ts": readGen("acme/shop/service/cancelOrder.ts"),
      "acme/shop/transport/fastify.ts": readGen("acme/shop/transport/fastify.ts"),
      "acme/shop/transport/hono.ts": readGen("acme/shop/transport/hono.ts"),
    };

    sqlite = new Database(":memory:");
    sqlite.exec(DDL);
    sqlite.run("INSERT INTO customers (id, name) VALUES (1, 'Ada Lovelace'), (2, 'Grace Hopper')");
    const db = drizzle(sqlite);

    const { orders } = await import(pathToFileURL(join(out, "acme/shop/Order.ts")).href);
    const { customers } = await import(pathToFileURL(join(out, "acme/shop/Customer.ts")).href);
    const { createShopService } = await import(pathToFileURL(join(out, "acme/shop/service/index.ts")).href);
    const { shopServiceRoutes } = await import(pathToFileURL(join(out, "acme/shop/transport/fastify.ts")).href);
    const { shopServiceHonoRoutes } = await import(pathToFileURL(join(out, "acme/shop/transport/hono.ts")).href);

    service = createShopService({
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
        // Updates the joined customer name inside the same tx so reading back through the view
        // inside tx observes the uncommitted write.
        approveOrder: async (input: { orderId: number; note?: string }, ctx: { tx: typeof db; row: { id: number; customerId: number } }) => {
          if (input.note) {
            await ctx.tx.update(customers).set({ name: input.note }).where(eq(customers.id, ctx.row.customerId));
          }
          return "approve";
        },
        adjustAmount: async (input: { orderId: number; amount: number }, ctx: { tx: typeof db; row: { id: number } }) => {
          await ctx.tx.update(orders).set({ amount: input.amount }).where(eq(orders.id, ctx.row.id));
        },
        recordReceipt: async (input: { orderId: number; note: string }) => ({
          orderId: input.orderId,
          note: input.note,
        }),
        batchApprove: async (input: { orderIds: number[] }, ctx: { tx: typeof db; rows: readonly { id: number }[] }) => {
          for (const r of ctx.rows) {
            await ctx.tx.update(orders).set({ status: "approved" }).where(eq(orders.id, r.id));
          }
          return { approvedIds: input.orderIds };
        },
        purgeOrder: async (_input: { orderId: number }, ctx: { tx: typeof db; row: { id: number } }) => {
          await ctx.tx.delete(orders).where(eq(orders.id, ctx.row.id));
        },
        deleteReturningOrder: async (_input: { orderId: number }, ctx: { tx: typeof db; row: { id: number } }) => {
          await ctx.tx.delete(orders).where(eq(orders.id, ctx.row.id));
        },
        resolveCustomer: async (_input: { orderId: number }, ctx: { tx: typeof db; row: { customerId: number } }) => {
          const rows = await ctx.tx.select().from(customers).where(eq(customers.id, ctx.row.customerId));
          return rows[0]!;
        },
      },
    });

    fastify = Fastify();
    await fastify.register(shopServiceRoutes, { service });
    await fastify.ready();

    hono = new Hono();
    shopServiceHonoRoutes(hono, { service });
  });

  afterAll(async () => {
    await fastify?.close();
    sqlite?.close();
    removeTree(tmp);
  });

  test("declared command with @transitions answers every field of the read view (service, Fastify, Hono) inside the same tx", async () => {
    const created = await service.createOrder({ customerId: 1, amount: 100 });
    expect(created).toEqual({
      ok: true,
      value: { id: 1, customerId: 1, amount: 100, status: "open", customerName: "Ada Lovelace" },
    });

    const res = await service.approveOrder(1, { note: "Ada Byron" });
    expect(res).toEqual({
      ok: true,
      value: { id: 1, customerId: 1, amount: 100, status: "approved", customerName: "Ada Byron" },
    });

    // Reset customer name and test via Fastify route.
    sqlite.run("UPDATE customers SET name = 'Ada Lovelace' WHERE id = 1");
    const created2 = await service.createOrder({ customerId: 1, amount: 250 });
    const id2 = created2.value.id;
    const fRes = await fastify.inject({
      method: "POST",
      url: `/orders/${id2}/approveOrder`,
      payload: { note: "Ada via Fastify" },
    });
    expect(fRes.statusCode).toBe(200);
    expect(fRes.json()).toEqual({
      id: id2,
      customerId: 1,
      amount: 250,
      status: "approved",
      customerName: "Ada via Fastify",
    });

    // Test via Hono route.
    const created3 = await service.createOrder({ customerId: 2, amount: 300 });
    const id3 = created3.value.id;
    const hRes = await hono.request(`/orders/${id3}/approveOrder`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ note: "Grace via Hono" }),
    });
    expect(hRes.status).toBe(200);
    expect(await hRes.json()).toEqual({
      id: id3,
      customerId: 2,
      amount: 300,
      status: "approved",
      customerName: "Grace via Hono",
    });
  });

  test("declared command without @transitions answers every field of the read view (service, Fastify, Hono)", async () => {
    sqlite.run("UPDATE customers SET name = 'Ada Lovelace' WHERE id = 1");
    const created = await service.createOrder({ customerId: 1, amount: 50 });
    const id = created.value.id;

    const svcRes = await service.adjustAmount(id, { amount: 75 });
    expect(svcRes).toEqual({
      ok: true,
      value: { id, customerId: 1, amount: 75, status: "open", customerName: "Ada Lovelace" },
    });

    const fRes = await fastify.inject({
      method: "POST",
      url: `/orders/${id}/adjustAmount`,
      payload: { amount: 90 },
    });
    expect(fRes.statusCode).toBe(200);
    expect(fRes.json()).toEqual({
      id,
      customerId: 1,
      amount: 90,
      status: "open",
      customerName: "Ada Lovelace",
    });

    const hRes = await hono.request(`/orders/${id}/adjustAmount`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ amount: 95 }),
    });
    expect(hRes.status).toBe(200);
    expect(await hRes.json()).toEqual({
      id,
      customerId: 1,
      amount: 95,
      status: "open",
      customerName: "Ada Lovelace",
    });
  });

  test("derived transition command answers every field of the read view and falls back to table when filtered out of view", async () => {
    sqlite.run("UPDATE customers SET name = 'Grace Hopper' WHERE id = 2");
    const created = await service.createOrder({ customerId: 2, amount: 120 });
    const id = created.value.id;

    const fRes = await fastify.inject({ method: "POST", url: `/orders/${id}/cancel` });
    expect(fRes.statusCode).toBe(200);
    expect(fRes.json()).toEqual({
      id,
      customerId: 2,
      amount: 120,
      status: "cancelled",
      customerName: "Grace Hopper",
    });

    // Archiving excludes the row from v_order_with_customer (WHERE o.status != 'archived'),
    // so readThroughView falls back to the written table row cleanly.
    const created2 = await service.createOrder({ customerId: 2, amount: 130 });
    const id2 = created2.value.id;
    const archived = await service.archiveOrder(id2);
    expect(archived).toEqual({
      ok: true,
      value: { id: id2, customerId: 2, amount: 130, status: "archived" },
    });
  });

  test("commands answering another object, a list in a value object, or deleting their row stay intact", async () => {
    const created = await service.createOrder({ customerId: 1, amount: 10 });
    const id = created.value.id;

    // Another object — value object (OrderReceipt) and another entity (Customer)
    const receipt = await fastify.inject({
      method: "POST",
      url: `/orders/${id}/recordReceipt`,
      payload: { note: "checked" },
    });
    expect(receipt.statusCode).toBe(200);
    expect(receipt.json()).toEqual({ orderId: id, note: "checked" });

    const customerRes = await fastify.inject({
      method: "POST",
      url: `/orders/${id}/resolveCustomer`,
    });
    expect(customerRes.statusCode).toBe(200);
    expect(customerRes.json()).toEqual({ id: 1, name: "Ada Lovelace" });

    // List output (BatchApproveOutput with array)
    const createdB = await service.createOrder({ customerId: 2, amount: 20 });
    const idB = createdB.value.id;
    const batch = await fastify.inject({
      method: "POST",
      url: "/orders/batchApprove",
      payload: { orderIds: [id, idB] },
    });
    expect(batch.statusCode).toBe(200);
    expect(batch.json()).toEqual({ approvedIds: [id, idB] });

    // Delete with no outputRef -> 204
    const purged = await fastify.inject({ method: "POST", url: `/orders/${id}/purgeOrder` });
    expect(purged.statusCode).toBe(204);
    expect(await service.getOrder(id)).toEqual({ ok: false, status: 404, error: { error: "not_found" } });

    // Delete with @outputRef = target -> does not throw, returns undefined / empty 200
    const delRet = await service.deleteReturningOrder(idB);
    expect(delRet).toEqual({ ok: true, value: undefined });
    expect(await service.getOrder(idB)).toEqual({ ok: false, status: 404, error: { error: "not_found" } });
  });

  test("initial load stays on the base table under lock while read-back reads the view in the same tx", () => {
    const approve = rendered["acme/shop/service/approveOrder.ts"]!;
    const adjust = rendered["acme/shop/service/adjustAmount.ts"]!;
    for (const src of [approve, adjust]) {
      expect(src).toContain('loadForWrite(tx, orders, cond, "sqlite")');
      expect(src).toContain('readOne(tx, orderView, keyCondition(orderView, "id", id))');
    }
    const fastifyCode = rendered["acme/shop/transport/fastify.ts"]!;
    const honoCode = rendered["acme/shop/transport/hono.ts"]!;
    for (const transport of [fastifyCode, honoCode]) {
      expect(transport).toContain("orderWriteToWire");
    }
  });

  test("keyed query with rowCheck off loads ctx.row from the read view (SQLite)", async () => {
    sqlite.run("UPDATE customers SET name = 'Ada Lovelace' WHERE id = 1");
    const created = await service.createOrder({ customerId: 1, amount: 42 });
    const id = created.value.id;

    // Both @public and guarded keyed queries read from orderView when rowCheck is off.
    const pub = await service.inspectOrder(id, {});
    expect(pub).toEqual({ ok: true, value: { orderId: id, customerName: "Ada Lovelace" } });

    const guarded = await service.peekOrder(id, {}, { actor: { id: "u1" } });
    expect(guarded).toEqual({ ok: true, value: { orderId: id, customerName: "Ada Lovelace" } });

    for (const rel of ["acme/shop/service/inspectOrder.ts", "acme/shop/service/peekOrder.ts"]) {
      const src = rendered[rel]!;
      expect(src, rel).toContain("readOne(tx, orderView, cond)");
      expect(src, rel).not.toContain("orders");
    }
  });

  test("commands without transitions omit unused outcome local and compile cleanly under noUnusedLocals", () => {
    const adjust = rendered["acme/shop/service/adjustAmount.ts"]!;
    expect(adjust).not.toContain("outcome");
    expect(adjust).not.toContain("@ts-");

    const purge = rendered["acme/shop/service/purgeOrder.ts"]!;
    expect(purge).not.toContain("outcome");

    // Commands with transitions and commands returning a value object still bind outcome.
    expect(rendered["acme/shop/service/approveOrder.ts"]!).toContain("const outcome = await deps.bodies.approveOrder(");
    expect(rendered["acme/shop/service/recordReceipt.ts"]!).toContain("const outcome = await deps.bodies.recordReceipt(");

    for (const rel of [
      "acme/shop/service/inspectOrder.ts",
      "acme/shop/service/peekOrder.ts",
      "acme/shop/service/approveOrder.ts",
      "acme/shop/service/adjustAmount.ts",
      "acme/shop/service/purgeOrder.ts",
      "acme/shop/service/recordReceipt.ts",
      "acme/shop/service/cancelOrder.ts",
    ]) {
      const text = rendered[rel]!;
      const source = ts.createSourceFile(rel, text, ts.ScriptTarget.ES2022, true);
      const host = ts.createCompilerHost({});
      host.getSourceFile = (name) => (name === rel ? source : undefined);
      const program = ts.createProgram([rel], { noUnusedLocals: true, noLib: true, noResolve: true }, host);
      const unused = program
        .getSemanticDiagnostics(source)
        .filter((d) => d.code === 6133 || d.code === 6192 || d.code === 6196);
      expect(unused.map((d) => ts.flattenDiagnosticMessageText(d.messageText, " ")), rel).toEqual([]);
    }
  });
});

describe("objects without a read view — byte-for-byte unchanged & rowCheck/tenancy hygiene", () => {
  test("a plain entity without a read view emits no view import and keeps readOne(tx, table, cond)", async () => {
    const plainModel = {
      "metadata.root": {
        package: "acme::plain",
        children: [
          {
            "object.entity": {
              name: "Item",
              children: [
                { "source.rdb": { "@table": "items" } },
                { "field.long": { name: "id" } },
                { "field.string": { name: "title", "@required": true } },
                {
                  "field.enum": {
                    name: "status",
                    "@values": ["open", "closed"],
                    "@default": "open",
                    children: [
                      { "transition.action": { name: "close", "@from": ["open"], "@to": "closed", "@public": true } },
                    ],
                  },
                },
                PK,
              ],
            },
          },
          {
            "object.value": {
              name: "RenameInput",
              children: [
                { "field.long": { name: "itemId", extends: "Item.id" } },
                { "field.string": { name: "title", "@required": true } },
              ],
            },
          },
          {
            "api.operational": {
              name: "Plain",
              children: [
                {
                  "operation.command": {
                    name: "renameItem",
                    "@inputRef": "RenameInput",
                    "@outputRef": "Item",
                    "@public": true,
                  },
                },
              ],
            },
          },
        ],
      },
    };
    const tmp = makeScratchDir("cmd-plain-");
    try {
      const root = await load(plainModel);
      const out = join(tmp, "gen");
      const r = await runGen({
        config: defineConfig({
          outDir: out,
          extStyle: "none",
          dialect: "postgres",
          generators: [entityFile(), contractTypes(), serviceFile(), serviceRoutesFile(), serviceRoutesHonoFile()],
        }),
        metadata: root,
        projectRoot: tmp,
        dryRun: true,
      });
      const files = Object.fromEntries([...(r.rendered ?? new Map<string, string>())].map(([p, c]) => [p.slice(out.length + 1), c]));
      const rename = files["acme/plain/service/renameItem.ts"]!;
      expect(rename).toContain("return (await readOne(tx, items, cond)) as Item;");
      expect(rename).not.toContain("View");
      expect(rename).not.toContain("readThroughView");
      expect(files["acme/plain/service/closeItem.ts"]!).toContain('const row = (await makeTransition(tx, items, cond, move, "postgres")) as Item;');
      expect(files["acme/plain/transport/fastify.ts"]!).toContain("itemToWire");
      expect(files["acme/plain/transport/fastify.ts"]!).not.toContain("itemWriteToWire");
      expect(files["acme/plain/transport/hono.ts"]!).toContain("itemToWire");
      expect(files["acme/plain/transport/hono.ts"]!).not.toContain("itemWriteToWire");
    } finally {
      removeTree(tmp);
    }
  });

  test("with api.rowCheck on and a read view, generated command files have no unused locals or imports", async () => {
    const tmp = makeScratchDir("cmd-rowcheck-");
    try {
      const root = await load(MODEL, (r) => {
        r.apiGuard = "required";
        r.apiRowCheck = "on";
      });
      const out = join(tmp, "gen");
      const r = await runGen({
        config: defineConfig({
          outDir: out,
          extStyle: "none",
          dialect: "postgres",
          generators: [entityFile(), contractTypes(), serviceFile(), serviceRoutesFile(), serviceRoutesHonoFile()],
        }),
        metadata: root,
        projectRoot: tmp,
        dryRun: true,
      });
      const files = Object.fromEntries([...(r.rendered ?? new Map<string, string>())].map(([p, c]) => [p.slice(out.length + 1), c]));
      for (const rel of [
        "acme/shop/service/inspectOrder.ts",
        "acme/shop/service/peekOrder.ts",
        "acme/shop/service/approveOrder.ts",
        "acme/shop/service/adjustAmount.ts",
        "acme/shop/service/purgeOrder.ts",
        "acme/shop/service/cancelOrder.ts",
      ]) {
        const text = files[rel]!;
        const source = ts.createSourceFile(rel, text, ts.ScriptTarget.ES2022, true);
        const host = ts.createCompilerHost({});
        host.getSourceFile = (name) => (name === rel ? source : undefined);
        const program = ts.createProgram([rel], { noUnusedLocals: true, noLib: true, noResolve: true }, host);
        const unused = program.getSemanticDiagnostics(source).filter((d) => d.code === 6133 || d.code === 6192 || d.code === 6196);
        expect(unused.map((d) => ts.flattenDiagnosticMessageText(d.messageText, " ")), rel).toEqual([]);
      }
      // Both rowCheck on and off read keyed queries from the same view source.
      expect(files["acme/shop/service/inspectOrder.ts"]!).toContain("readOne(tx, orderView, cond)");
      expect(files["acme/shop/service/peekOrder.ts"]!).toContain("readOne(tx, orderView, cond)");
    } finally {
      removeTree(tmp);
    }
  });

  test("with tenancy enabled on a write-through entity, command read-back scopes the read view to the tenant", async () => {
    const tenantModel = {
      "metadata.root": {
        package: "acme::tenanted",
        children: [
          {
            "object.entity": {
              name: "Org",
              children: [
                { "source.rdb": { "@table": "orgs" } },
                { "field.long": { name: "id" } },
                { "field.string": { name: "name", "@required": true } },
                PK,
              ],
            },
          },
          {
            "object.entity": {
              name: "Customer",
              children: [
                { "source.rdb": { "@table": "customers" } },
                { "field.long": { name: "id" } },
                { "field.long": { name: "orgId", "@required": true } },
                { "field.string": { name: "name", "@required": true } },
                PK,
                { "identity.reference": { name: "fkOrg", "@fields": ["orgId"], "@references": "Org" } },
              ],
            },
          },
          {
            "object.entity": {
              name: "Order",
              children: [
                { "source.rdb": { "@role": "primary", "@table": "orders" } },
                { "source.rdb": { "@role": "replica", "@kind": "view", "@view": "v_orders" } },
                { "field.long": { name: "id" } },
                { "field.long": { name: "orgId", "@required": true } },
                { "field.long": { name: "customerId", "@required": true } },
                {
                  "field.enum": {
                    name: "status",
                    "@values": ["open", "approved", "cancelled"],
                    "@default": "open",
                    children: [
                      { "transition.action": { name: "approve", "@from": ["open"], "@to": "approved", "@public": true } },
                      { "transition.action": { name: "cancel", "@from": ["open"], "@to": "cancelled", "@public": true } },
                    ],
                  },
                },
                {
                  "field.string": {
                    name: "customerName",
                    children: [{ "origin.passthrough": { "@from": "Customer.name", "@via": "Order.customer" } }],
                  },
                },
                { "relationship.association": { name: "customer", "@objectRef": "Customer", "@cardinality": "one" } },
                PK,
                { "identity.reference": { name: "fkOrg", "@fields": ["orgId"], "@references": "Org" } },
                { "identity.reference": { name: "fkCustomer", "@fields": ["customerId"], "@references": "Customer" } },
              ],
            },
          },
          {
            "object.value": {
              name: "ApproveOrderInput",
              children: [{ "field.long": { name: "orderId", extends: "Order.id" } }],
            },
          },
          {
            "api.operational": {
              name: "Tenanted",
              children: [
                {
                  "operation.command": {
                    name: "approveOrder",
                    "@inputRef": "ApproveOrderInput",
                    "@outputRef": "Order",
                    "@transitions": ["approve"],
                    "@public": true,
                  },
                },
              ],
            },
          },
        ],
      },
    };
    const tmp = makeScratchDir("cmd-tenant-view-");
    try {
      const root = await load(tenantModel, (r) => {
        r.tenancy = { tenant: "acme::tenanted::Org", shared: [], ownedBy: {}, sharedDefaults: [] };
      });
      const out = join(tmp, "gen");
      const r = await runGen({
        config: defineConfig({
          outDir: out,
          extStyle: "none",
          dialect: "postgres",
          outputLayout: "package",
          generators: [entityFile(), contractTypes(), serviceFile(), serviceRoutesFile(), serviceRoutesHonoFile()],
        }),
        metadata: root,
        projectRoot: tmp,
        dryRun: true,
      });
      const files = Object.fromEntries([...(r.rendered ?? new Map<string, string>())].map(([p, c]) => [p.slice(out.length + 1), c]));
      expect(files["acme/tenanted/service/approveOrder.ts"]!).toContain(
        'readOne(tx, orderView, scoped(keyCondition(orderView, "id", id), tenantScope(orderView, "orgId", tenant)))',
      );
      expect(files["acme/tenanted/service/cancelOrder.ts"]!).toContain(
        'readThroughView(tx, orderView, "id", (await makeTransition(tx, orders, cond, move, "postgres")), tenantScope(orderView, "orgId", tenant))',
      );
    } finally {
      removeTree(tmp);
    }
  });
});
