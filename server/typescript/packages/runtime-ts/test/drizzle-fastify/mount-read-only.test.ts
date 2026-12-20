import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import Fastify, { type FastifyInstance } from "fastify";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { sqliteView, integer, text } from "drizzle-orm/sqlite-core";
import { mountReadOnlyCrudRoutes, type MountReadOnlyOptions } from "../../src/drizzle-fastify/mount-read-only.js";
import type { FilterAllowlist, SortAllowlist } from "../../src/drizzle-fastify/filter-allowlist.js";

describe("mountReadOnlyCrudRoutes", () => {
  let fastify: FastifyInstance;
  let client: ReturnType<typeof createClient>;

  beforeAll(async () => {
    client = createClient({ url: ":memory:" });
    await client.execute(`
      CREATE TABLE programs (id INTEGER PRIMARY KEY, title TEXT NOT NULL);
    `);
    await client.execute(`
      CREATE VIEW v_program_summary AS SELECT id, title, 'x' AS extra FROM programs;
    `);
    await client.execute(`INSERT INTO programs (id, title) VALUES (1, 'Alpha'), (2, 'Beta');`);

    const db = drizzle(client);
    const view = sqliteView("v_program_summary", {
      id: integer("id").notNull(),
      title: text("title").notNull(),
      extra: text("extra"),
    }).existing();

    const filterAllowlist: FilterAllowlist = {
      title: { ops: ["eq", "like"], subType: "string", leadingWildcard: true },
    };
    const sortAllowlist: SortAllowlist = { id: { defaultOrder: "asc" } };

    fastify = Fastify();
    mountReadOnlyCrudRoutes({
      fastify,
      path: "/program-summaries",
      db,
      view,
      filterAllowlist,
      sortAllowlist,
      dialect: "sqlite",
    });
    await fastify.ready();
  });

  afterAll(async () => {
    await fastify.close();
    client.close();
  });

  test("GET /program-summaries returns rows", async () => {
    const res = await fastify.inject({ method: "GET", url: "/program-summaries" });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toHaveLength(2);
  });

  test("GET /program-summaries/:id returns one row", async () => {
    const res = await fastify.inject({ method: "GET", url: "/program-summaries/1" });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).title).toBe("Alpha");
  });

  test("POST /program-summaries returns 405", async () => {
    const res = await fastify.inject({
      method: "POST", url: "/program-summaries",
      payload: { title: "Gamma" },
    });
    expect(res.statusCode).toBe(405);
  });

  test("PATCH /program-summaries/1 returns 405", async () => {
    const res = await fastify.inject({
      method: "PATCH", url: "/program-summaries/1",
      payload: { title: "Renamed" },
    });
    expect(res.statusCode).toBe(405);
  });

  test("DELETE /program-summaries/1 returns 405", async () => {
    const res = await fastify.inject({ method: "DELETE", url: "/program-summaries/1" });
    expect(res.statusCode).toBe(405);
  });

  test("filter applies via allowlist", async () => {
    const res = await fastify.inject({
      method: "GET",
      url: "/program-summaries?filter[title]=Alpha",
    });
    expect(res.statusCode).toBe(200);
    const rows = JSON.parse(res.body);
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe("Alpha");
  });

  // A VIEW's columns count as the entity's fields too: `?extra=x` names one that is not
  // filterable, so it is refused rather than ignored.
  test("a bare view-column parameter that is not filterable → 400 filter.bare_field", async () => {
    const res = await fastify.inject({ method: "GET", url: "/program-summaries?extra=x" });
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body);
    expect(body.error).toBe("filter.bare_field");
    expect(body.field).toBe("extra");
    expect(body.filterable).toBe(false);
    expect(body.allowed).toEqual(["title"]);
  });

  test("?limit=abc → 400 pagination.invalid_value", async () => {
    const res = await fastify.inject({ method: "GET", url: "/program-summaries?limit=abc" });
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body);
    expect(body.error).toBe("pagination.invalid_value");
    expect(body.param).toBe("limit");
  });

  test("bare array contract is unchanged when withCount is absent", async () => {
    const res = await fastify.inject({ method: "GET", url: "/program-summaries" });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(Array.isArray(body)).toBe(true);
  });

  test("withCount=1 returns { rows, total } and total reflects the full filtered set", async () => {
    // withCount without a filter — total should be 2 (both rows)
    const res = await fastify.inject({ method: "GET", url: "/program-summaries?withCount=1" });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as { rows: unknown[]; total: number };
    expect(Array.isArray(body.rows)).toBe(true);
    expect(body.rows.length).toBe(2);
    expect(body.total).toBe(2);
  });

  test("withCount=1 with filter — total counts the filtered set, not the whole table", async () => {
    const res = await fastify.inject({
      method: "GET",
      url: "/program-summaries?filter[title]=Alpha&withCount=1",
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as { rows: unknown[]; total: number };
    expect(body.rows).toHaveLength(1);
    expect(body.total).toBe(1);
  });

  test("search= filters rows via OR-like across string fields", async () => {
    // "Alpha" only matches the first row by title
    const res = await fastify.inject({
      method: "GET",
      url: "/program-summaries?search=Alpha&withCount=1",
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as { rows: Array<Record<string, unknown>>; total: number };
    expect(body.total).toBe(1);
    expect((body.rows[0] as { title: string }).title).toBe("Alpha");
  });

  test("search AND filter combine — intersection of both predicates", async () => {
    // search="Alpha" matches first row; filter[title]=Beta matches second row
    // AND combination → 0 results
    const res = await fastify.inject({
      method: "GET",
      url: "/program-summaries?search=Alpha&filter[title]=Beta&withCount=1",
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as { rows: unknown[]; total: number };
    expect(body.total).toBe(0);
  });
});

// An OPAQUE view (empty column map) takes the raw-SQL branch, which pages to at most
// RAW_VIEW_MAX_LIMIT rows. It used to CLAMP a bad bound (`?limit=abc` → 1000, `-5` → 1);
// now a bound that is not an integer in 0..1000 is refused, naming the range.
describe("mountReadOnlyCrudRoutes — raw-SQL (opaque view) page bounds", () => {
  let fastify: FastifyInstance;
  let client: ReturnType<typeof createClient>;

  beforeAll(async () => {
    client = createClient({ url: ":memory:" });
    await client.execute(`CREATE TABLE things (id INTEGER PRIMARY KEY, name TEXT NOT NULL)`);
    await client.execute(`CREATE VIEW v_things AS SELECT id, name FROM things`);
    await client.execute(`INSERT INTO things (id, name) VALUES (1, 'a'), (2, 'b'), (3, 'c')`);
    const db = drizzle(client);
    fastify = Fastify();
    mountReadOnlyCrudRoutes({
      fastify, path: "/things", db, view: sqliteView("v_things", {}).existing(),
      filterAllowlist: {}, sortAllowlist: {}, dialect: "sqlite",
    });
    await fastify.ready();
  });

  afterAll(async () => {
    await fastify.close();
    client.close();
  });

  test("a valid limit/offset pages the rows", async () => {
    const res = await fastify.inject({ method: "GET", url: "/things?limit=1&offset=1" });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual([{ id: 2, name: "b" }]);
  });

  for (const [param, value] of [["limit", "abc"], ["limit", "-5"], ["limit", "1001"], ["offset", "x"]] as const) {
    test(`?${param}=${value} → 400 naming the range`, async () => {
      const res = await fastify.inject({ method: "GET", url: `/things?${param}=${value}` });
      expect(res.statusCode).toBe(400);
      const body = JSON.parse(res.body);
      expect(body.error).toBe("pagination.invalid_value");
      expect(body.param).toBe(param);
      expect(body.expected).toBe(param === "limit" ? "an integer from 0 to 1000" : "a non-negative integer (0 or more)");
    });
  }
});

// A keyless object (an `object.report`, or a projection with no single-column key) has no
// identity to address: `itemRoutes: false` mounts the list and the collection refusal only.
describe("mountReadOnlyCrudRoutes — itemRoutes / resource", () => {
  let client: ReturnType<typeof createClient>;
  const apps: FastifyInstance[] = [];

  beforeAll(async () => {
    client = createClient({ url: ":memory:" });
    await client.execute(`CREATE TABLE sales (id INTEGER PRIMARY KEY, amount INTEGER NOT NULL)`);
    await client.execute(`CREATE VIEW v_totals AS SELECT id, amount FROM sales`);
    await client.execute(`INSERT INTO sales (id, amount) VALUES (1, 10), (2, 20)`);
  });

  afterAll(async () => {
    for (const a of apps) await a.close();
    client.close();
  });

  async function mountView(opts: Partial<MountReadOnlyOptions>): Promise<FastifyInstance> {
    const app = Fastify();
    mountReadOnlyCrudRoutes({
      fastify: app,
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
    await app.ready();
    apps.push(app);
    return app;
  }

  test("itemRoutes: false mounts no /:id route of any verb", async () => {
    const app = await mountView({ itemRoutes: false, resource: "report" });
    expect((await app.inject({ method: "GET", url: "/totals" })).statusCode).toBe(200);
    for (const method of ["GET", "PATCH", "PUT", "DELETE"] as const) {
      expect((await app.inject({ method, url: "/totals/1" })).statusCode).toBe(404);
    }
    const post = await app.inject({ method: "POST", url: "/totals", payload: {} });
    expect(post.statusCode).toBe(405);
    expect(post.json()).toMatchObject({ error: "method_not_allowed" });
    expect(String(post.json().message)).toContain("report");
  });

  test("the default still mounts GET :id and the three item refusals", async () => {
    const app = await mountView({});
    expect((await app.inject({ method: "GET", url: "/totals/1" })).statusCode).toBe(200);
    for (const method of ["PATCH", "PUT", "DELETE"] as const) {
      expect((await app.inject({ method, url: "/totals/1", payload: {} })).statusCode).toBe(405);
    }
    const post = await app.inject({ method: "POST", url: "/totals", payload: {} });
    expect(post.json().message).toBe("POST is not supported on a projection (read-only).");
  });
});

// I1 (whole-branch review): the mount addresses the row by `idColumn`. A view keyed on
// another field must be read by that field, and a view with no such column has no row to
// answer with: the route used to run with no WHERE and return the view's first row.
describe("mountReadOnlyCrudRoutes — GET :id addresses idColumn", () => {
  let client: ReturnType<typeof createClient>;
  const apps: FastifyInstance[] = [];

  beforeAll(async () => {
    client = createClient({ url: ":memory:" });
    await client.execute(`CREATE TABLE products (code TEXT PRIMARY KEY, title TEXT NOT NULL)`);
    await client.execute(`CREATE VIEW v_products AS SELECT code, title FROM products`);
    await client.execute(`INSERT INTO products (code, title) VALUES ('a1', 'First'), ('b2', 'Second'), ('c3', 'Third')`);
  });

  afterAll(async () => {
    for (const a of apps) await a.close();
    client.close();
  });

  async function mountProducts(opts: Partial<MountReadOnlyOptions>): Promise<FastifyInstance> {
    const app = Fastify();
    mountReadOnlyCrudRoutes({
      fastify: app,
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
    await app.ready();
    apps.push(app);
    return app;
  }

  test("a non-`id` idColumn returns the row it names, not the first row", async () => {
    const app = await mountProducts({ idColumn: "code" });
    const second = await app.inject({ method: "GET", url: "/products/b2" });
    expect(second.statusCode).toBe(200);
    expect(JSON.parse(second.body)).toEqual({ code: "b2", title: "Second" });
    const third = await app.inject({ method: "GET", url: "/products/c3" });
    expect(JSON.parse(third.body)).toEqual({ code: "c3", title: "Third" });
    const missing = await app.inject({ method: "GET", url: "/products/zz" });
    expect(missing.statusCode).toBe(404);
    expect(JSON.parse(missing.body)).toEqual({ error: "not_found" });
  });

  test("a view without the id column answers 404, never an unfiltered row", async () => {
    // No idColumn, so the mount looks for `id`, which this view does not have.
    const app = await mountProducts({});
    for (const id of ["a1", "1", "zz"]) {
      const res = await app.inject({ method: "GET", url: `/products/${id}` });
      expect(res.statusCode).toBe(404);
      expect(JSON.parse(res.body)).toEqual({ error: "not_found" });
    }
  });
});

// A report answers every row up to a cap and refuses above it: never a silent page default,
// never a truncated body. Both the column-bearing and the opaque (raw-SQL) view are covered.
describe("mountReadOnlyCrudRoutes — report row cap", () => {
  let client: ReturnType<typeof createClient>;
  const apps: FastifyInstance[] = [];

  beforeAll(async () => {
    client = createClient({ url: ":memory:" });
    await client.execute(`CREATE TABLE days (id INTEGER PRIMARY KEY, n INTEGER NOT NULL)`);
    await client.execute(`CREATE VIEW v_days AS SELECT id, n FROM days`);
    const values = Array.from({ length: 60 }, (_, i) => `(${i + 1}, ${i + 1})`).join(",");
    await client.execute(`INSERT INTO days (id, n) VALUES ${values}`);
  });

  afterAll(async () => {
    for (const a of apps) await a.close();
    client.close();
  });

  const mountReport = async (opaque: boolean, reportMaxRows?: number): Promise<FastifyInstance> => {
    const view = opaque
      ? sqliteView("v_days", {}).existing()
      : sqliteView("v_days", { id: integer("id").notNull(), n: integer("n").notNull() }).existing();
    const app = Fastify();
    mountReadOnlyCrudRoutes({
      fastify: app, path: "/days", db: drizzle(client), view,
      filterAllowlist: { n: { ops: ["eq"], subType: "number", leadingWildcard: false } },
      sortAllowlist: { id: { defaultOrder: "asc" } },
      dialect: "sqlite", itemRoutes: false, resource: "report",
      ...(reportMaxRows !== undefined && { reportMaxRows }),
    });
    await app.ready();
    apps.push(app);
    return app;
  };

  for (const opaque of [false, true]) {
    const kind = opaque ? "opaque view" : "declared columns";
    test(`${kind}: no limit returns every row, past 50`, async () => {
      const app = await mountReport(opaque);
      const res = await app.inject({ method: "GET", url: "/days" });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).toHaveLength(60);
    });

    test(`${kind}: exactly the cap is answered, one more is refused`, async () => {
      const exact = await mountReport(opaque, 60);
      expect(JSON.parse((await exact.inject({ method: "GET", url: "/days" })).body)).toHaveLength(60);
      const over = await mountReport(opaque, 59);
      const res = await over.inject({ method: "GET", url: "/days" });
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body)).toEqual({ error: "report_too_large", maxRows: 59 });
    });

    test(`${kind}: a limit above the cap is refused, one within it pages`, async () => {
      const app = await mountReport(opaque, 10);
      const over = await app.inject({ method: "GET", url: "/days?limit=11" });
      expect(over.statusCode).toBe(400);
      expect(JSON.parse(over.body)).toEqual({ error: "report_too_large", maxRows: 10 });
      const ok = await app.inject({ method: "GET", url: "/days?limit=10&offset=5" });
      expect(JSON.parse(ok.body)).toHaveLength(10);
    });

    for (const url of ["/days?limit=0", "/days?limit=-1", "/days?limit=abc", "/days?offset=-1", "/days?offset=1.5"]) {
      test(`${kind}: ${url} → 400 pagination.invalid_value`, async () => {
        const app = await mountReport(opaque);
        const res = await app.inject({ method: "GET", url });
        expect(res.statusCode).toBe(400);
        expect(JSON.parse(res.body).error).toBe("pagination.invalid_value");
      });
    }

    for (const bad of ["0", "-1", "abc"]) {
      test(`${kind}: ?limit=${bad} says a report limit starts at 1`, async () => {
        const app = await mountReport(opaque, 10);
        const res = await app.inject({ method: "GET", url: `/days?limit=${bad}` });
        expect(JSON.parse(res.body).expected).toBe("an integer from 1 to 10");
      });
    }
  }
});

describe("mountReadOnlyCrudRoutes — default page without api.pagination", () => {
  let fastify: FastifyInstance;
  let client: ReturnType<typeof createClient>;

  beforeAll(async () => {
    client = createClient({ url: ":memory:" });
    await client.execute(`CREATE TABLE sales (id INTEGER PRIMARY KEY, amount INTEGER NOT NULL)`);
    await client.execute(`CREATE VIEW v_totals AS SELECT id, amount FROM sales`);
    for (let i = 1; i <= 55; i++) await client.execute(`INSERT INTO sales (id, amount) VALUES (${i}, ${i * 10})`);
    fastify = Fastify();
    mountReadOnlyCrudRoutes({
      fastify,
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
    await fastify.ready();
  });

  afterAll(async () => {
    await fastify.close();
    client.close();
  });

  test("no ?limit= answers 50 rows, not the whole view", async () => {
    const res = await fastify.inject({ method: "GET", url: "/totals" });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toHaveLength(50);
  });

  test("?limit= at the default ceiling (1000) is accepted, and 1001 is 400 limit_too_large", async () => {
    const ok = await fastify.inject({ method: "GET", url: "/totals?limit=1000" });
    expect(ok.statusCode).toBe(200);
    expect(JSON.parse(ok.body)).toHaveLength(55);
    const over = await fastify.inject({ method: "GET", url: "/totals?limit=1001" });
    expect(over.statusCode).toBe(400);
    expect(JSON.parse(over.body)).toMatchObject({ error: "limit_too_large", maxLimit: 1000 });
  });
});
