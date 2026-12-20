// Hono twin of the read-only mount's itemRoutes / resource tests (drizzle-fastify/mount-read-only.test.ts).

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { Hono } from "hono";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { sqliteView, integer, text } from "drizzle-orm/sqlite-core";
import { mountReadOnlyCrudRoutes, type MountReadOnlyOptions } from "../../src/hono/mount-read-only.js";

describe("hono mountReadOnlyCrudRoutes — itemRoutes / resource", () => {
  let client: ReturnType<typeof createClient>;

  beforeAll(async () => {
    client = createClient({ url: ":memory:" });
    await client.execute(`CREATE TABLE sales (id INTEGER PRIMARY KEY, amount INTEGER NOT NULL)`);
    await client.execute(`CREATE VIEW v_totals AS SELECT id, amount FROM sales`);
    await client.execute(`INSERT INTO sales (id, amount) VALUES (1, 10), (2, 20)`);
  });

  afterAll(() => {
    client.close();
  });

  function mountView(opts: Partial<MountReadOnlyOptions>): Hono {
    const app = new Hono();
    mountReadOnlyCrudRoutes({
      app,
      path: "/totals",
      db: drizzle(client),
      view: sqliteView("v_totals", {
        id: integer("id").notNull(),
        amount: integer("amount").notNull(),
      }).existing(),
      filterAllowlist: {},
      sortAllowlist: {},
      dialect: "sqlite",
      ...opts,
    });
    return app;
  }

  test("itemRoutes: false mounts no /:id route of any verb", async () => {
    const app = mountView({ itemRoutes: false, resource: "report" });
    expect((await app.request("/totals")).status).toBe(200);
    for (const method of ["GET", "PATCH", "PUT", "DELETE"]) {
      expect((await app.request("/totals/1", { method })).status).toBe(404);
    }
    const post = await app.request("/totals", { method: "POST", body: "{}" });
    expect(post.status).toBe(405);
    const body = (await post.json()) as { error: string; message: string };
    expect(body.error).toBe("method_not_allowed");
    expect(body.message).toContain("report");
  });

  test("the default still mounts GET :id and the three item refusals", async () => {
    const app = mountView({});
    expect((await app.request("/totals/1")).status).toBe(200);
    for (const method of ["PATCH", "PUT", "DELETE"]) {
      expect((await app.request("/totals/1", { method })).status).toBe(405);
    }
    const post = await app.request("/totals", { method: "POST", body: "{}" });
    const body = (await post.json()) as { message: string };
    expect(body.message).toBe("POST is not supported on a projection (read-only).");
  });
});

// Hono twin of the Fastify idColumn tests: GET :id reads by `idColumn`, and a view with no
// such column answers 404 instead of running with no WHERE.
describe("hono mountReadOnlyCrudRoutes — GET :id addresses idColumn", () => {
  let client: ReturnType<typeof createClient>;

  beforeAll(async () => {
    client = createClient({ url: ":memory:" });
    await client.execute(`CREATE TABLE products (code TEXT PRIMARY KEY, title TEXT NOT NULL)`);
    await client.execute(`CREATE VIEW v_products AS SELECT code, title FROM products`);
    await client.execute(`INSERT INTO products (code, title) VALUES ('a1', 'First'), ('b2', 'Second'), ('c3', 'Third')`);
  });

  afterAll(() => {
    client.close();
  });

  function mountProducts(opts: Partial<MountReadOnlyOptions>): Hono {
    const app = new Hono();
    mountReadOnlyCrudRoutes({
      app,
      path: "/products",
      db: drizzle(client),
      view: sqliteView("v_products", {
        code: text("code").notNull(),
        title: text("title").notNull(),
      }).existing(),
      filterAllowlist: {},
      sortAllowlist: {},
      dialect: "sqlite",
      ...opts,
    });
    return app;
  }

  test("a non-`id` idColumn returns the row it names, not the first row", async () => {
    const app = mountProducts({ idColumn: "code" });
    const second = await app.request("/products/b2");
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ code: "b2", title: "Second" });
    expect(await (await app.request("/products/c3")).json()).toEqual({ code: "c3", title: "Third" });
    const missing = await app.request("/products/zz");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not_found" });
  });

  test("a view without the id column answers 404, never an unfiltered row", async () => {
    const app = mountProducts({});
    for (const id of ["a1", "1", "zz"]) {
      const res = await app.request(`/products/${id}`);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    }
  });
});

describe("hono mountReadOnlyCrudRoutes — default page without api.pagination", () => {
  let client: ReturnType<typeof createClient>;
  let app: Hono;

  beforeAll(async () => {
    client = createClient({ url: ":memory:" });
    await client.execute(`CREATE TABLE sales (id INTEGER PRIMARY KEY, amount INTEGER NOT NULL)`);
    await client.execute(`CREATE VIEW v_totals AS SELECT id, amount FROM sales`);
    for (let i = 1; i <= 55; i++) await client.execute(`INSERT INTO sales (id, amount) VALUES (${i}, ${i * 10})`);
    app = new Hono();
    mountReadOnlyCrudRoutes({
      app,
      path: "/totals",
      db: drizzle(client),
      view: sqliteView("v_totals", {
        id: integer("id").notNull(),
        amount: integer("amount").notNull(),
      }).existing(),
      filterAllowlist: {},
      sortAllowlist: { id: { defaultOrder: "asc" } },
      dialect: "sqlite",
    });
  });

  afterAll(() => {
    client.close();
  });

  test("no ?limit= answers 50 rows, not the whole view", async () => {
    const res = await app.request("/totals");
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveLength(50);
  });

  test("?limit= at the default ceiling (1000) is accepted, and 1001 is 400 limit_too_large", async () => {
    const ok = await app.request("/totals?limit=1000");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toHaveLength(55);
    const over = await app.request("/totals?limit=1001");
    expect(over.status).toBe(400);
    expect(await over.json()).toMatchObject({ error: "limit_too_large", maxLimit: 1000 });
  });
});
