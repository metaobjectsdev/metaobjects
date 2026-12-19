/**
 * The auth and access-rule recipe printed in generated routes files and
 * `docs/recipes/guarding-generated-routes.md`, EXECUTED.
 *
 * Part 1 — guarding stock CRUD mounts with the framework's own hook (Fastify parent-scope
 * `preHandler`, `mountReadOnlyCrudRoutes` `routeOptions`, Hono `app.use(..., requireAuth)`
 * with the load-bearing trailing wildcard). An unguarded sibling `/health` route proves
 * the guard is scoped rather than global.
 *
 * Part 2 — owner-scoped rows: narrow stock CRUD with `expose` (so unexposed stock verbs
 * answer 404) and serve owner-scoped reads through a declared `operation.query` with
 * `@permission` via the service runtime (`checkPermission` + `handlerContext` / `ctx.actor`),
 * never a hand-typed permission check in a route handler. Proves:
 *   - unexposed stock verbs answer 404;
 *   - a caller without the declared permission answers 403 `forbidden` from `Policy.allows`;
 *   - an authorized caller sees only their own rows, filtered by `ctx.actor`.
 *
 * If you change a recipe's shape, change this test first and watch it go red.
 */
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import Fastify, { type FastifyInstance } from "fastify";
import { Hono } from "hono";
import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { eq } from "drizzle-orm";
import { sqliteTable, sqliteView, integer, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { mountCrudRoutes } from "../src/drizzle-fastify/index.js";
import { mountReadOnlyCrudRoutes } from "../src/drizzle-fastify/mount-read-only.js";
import { mountCrudRoutes as mountHonoCrud } from "../src/hono/index.js";
import type { FilterAllowlist, SortAllowlist } from "../src/drizzle-fastify/filter-allowlist.js";
import {
  checkPermission,
  handlerContext,
  inReadScope,
  type Policy,
} from "../src/service/index.js";

const InsertSchema = z.object({ id: z.number().optional(), title: z.string() });
const UpdateSchema = InsertSchema.partial();

const secretsTable = () =>
  sqliteTable("secrets", {
    id: integer("id").primaryKey(),
    title: text("title").notNull(),
  });

const notesTable = () =>
  sqliteTable("notes", {
    id: integer("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    title: text("title").notNull(),
  });

async function seed(client: Client): Promise<void> {
  await client.execute(`CREATE TABLE secrets (id INTEGER PRIMARY KEY, title TEXT NOT NULL)`);
  await client.execute(`INSERT INTO secrets (id, title) VALUES (1, 'classified')`);
  await client.execute(`CREATE VIEW v_secrets AS SELECT id, title FROM secrets`);
}

async function seedNotes(client: Client): Promise<void> {
  await client.execute(
    `CREATE TABLE notes (id INTEGER PRIMARY KEY, owner_id TEXT NOT NULL, title TEXT NOT NULL)`,
  );
  await client.execute(`INSERT INTO notes (id, owner_id, title) VALUES (1, 'alice', 'Alice private note')`);
  await client.execute(`INSERT INTO notes (id, owner_id, title) VALUES (2, 'bob', 'Bob private note')`);
}

/** The hook an adopter supplies. 401s anything without an Authorization header. */
// biome-ignore lint/suspicious/noExplicitAny: fastify hook signature varies by scope generics
const requireAuth = async (req: any, reply: any) => {
  if (!req.headers.authorization) {
    reply.code(401);
    return reply.send({ error: "unauthorized" });
  }
};

// ---------------------------------------------------------------------------
// Fastify — the stock-route guard recipe emitted for every handler:
//
//   app.register(async (s) => {
//     s.addHook("preHandler", requireAuth);
//     await registerSecretRoutes(s);
//   });
// ---------------------------------------------------------------------------
describe("fastify — a parent-scope preHandler guards the generated mount", () => {
  let client: Client;
  let app: FastifyInstance;

  /** Byte-for-byte the shape `renderRoutesFile` emits under an apiPrefix. */
  async function registerSecretRoutes(fastify: FastifyInstance): Promise<void> {
    // biome-ignore lint/suspicious/noExplicitAny: drizzle client is dynamically typed here
    const db = drizzle(client) as any;
    await fastify.register(
      async (instance) => {
        mountCrudRoutes({
          fastify: instance,
          path: "/secrets",
          db,
          table: secretsTable(),
          insertSchema: InsertSchema,
          updateSchema: UpdateSchema,
          dialect: "sqlite",
        });
      },
      { prefix: "/api" },
    );
  }

  beforeAll(async () => {
    client = createClient({ url: ":memory:" });
    await seed(client);
    app = Fastify();
    await app.register(async (s) => {
      s.addHook("preHandler", requireAuth);
      await registerSecretRoutes(s);
    });
    // A sibling route OUTSIDE the guarded scope — proves the hook is scoped.
    app.get("/health", async () => ({ ok: true }));
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    client.close();
  });

  const verbs: ReadonlyArray<[string, string]> = [
    ["GET", "/api/secrets"],
    ["GET", "/api/secrets/1"],
    ["POST", "/api/secrets"],
    ["PATCH", "/api/secrets/1"],
    ["DELETE", "/api/secrets/1"],
  ];

  for (const [method, url] of verbs) {
    test(`${method} ${url} is 401 without the header`, async () => {
      const hasBody = method === "POST" || method === "PATCH";
      const res = await app.inject({
        method: method as "GET",
        url,
        ...(hasBody
          ? { headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "x" }) }
          : {}),
      });
      expect(res.statusCode).toBe(401);
    });
  }

  test("GET /api/secrets serves the rows once the header is present", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/secrets",
      headers: { authorization: "token" },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toHaveLength(1);
  });

  test("a route outside the scope stays open — the guard is scoped, not global", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// Fastify projection mount — `routeOptions` parity.
// ---------------------------------------------------------------------------
describe("fastify — mountReadOnlyCrudRoutes honors routeOptions", () => {
  let client: Client;
  let app: FastifyInstance;

  beforeAll(async () => {
    client = createClient({ url: ":memory:" });
    await seed(client);
    const view = sqliteView("v_secrets", {
      id: integer("id").notNull(),
      title: text("title").notNull(),
    }).existing();
    const filterAllowlist: FilterAllowlist = {
      title: { ops: ["eq"], subType: "string", leadingWildcard: true },
    };
    const sortAllowlist: SortAllowlist = { id: { defaultOrder: "asc" } };

    app = Fastify();
    mountReadOnlyCrudRoutes({
      fastify: app,
      path: "/secret-summaries",
      db: drizzle(client),
      view,
      filterAllowlist,
      sortAllowlist,
      dialect: "sqlite",
      routeOptions: { preHandler: requireAuth },
    });
    app.get("/health", async () => ({ ok: true }));
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    client.close();
  });

  test("GET list is 401 without the header", async () => {
    const res = await app.inject({ method: "GET", url: "/secret-summaries" });
    expect(res.statusCode).toBe(401);
  });

  test("GET :id is 401 without the header", async () => {
    const res = await app.inject({ method: "GET", url: "/secret-summaries/1" });
    expect(res.statusCode).toBe(401);
  });

  test("the hook runs before the 405 rejection on a write verb", async () => {
    const res = await app.inject({ method: "POST", url: "/secret-summaries", payload: {} });
    expect(res.statusCode).toBe(401);
  });

  test("with the header, the read serves normally", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/secret-summaries",
      headers: { authorization: "token" },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toHaveLength(1);
  });

  test("a route mounted beside it stays open", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// Hono — the stock-route guard recipe emitted for every generated Hono handler:
//
//   app.use(`${Secret.$path}/*`, requireAuth);   // matches the collection path too
//   registerSecretRoutes(app, { db });
// ---------------------------------------------------------------------------
describe("hono — app.use with a trailing wildcard guards the generated mount", () => {
  let client: Client;
  // biome-ignore lint/suspicious/noExplicitAny: consumer-defined Hono bindings/variables
  let app: Hono<any, any, any>;

  // biome-ignore lint/suspicious/noExplicitAny: mirrors the emitted handler signature
  function registerSecretRoutes(a: Hono<any, any, any>, deps: { db: unknown }): void {
    mountHonoCrud({
      app: a,
      path: "/api/secrets",
      // biome-ignore lint/suspicious/noExplicitAny: drizzle client is dynamically typed here
      db: deps.db as any,
      table: secretsTable(),
      insertSchema: InsertSchema,
      updateSchema: UpdateSchema,
      dialect: "sqlite",
    });
  }

  beforeAll(async () => {
    client = createClient({ url: ":memory:" });
    await seed(client);
    app = new Hono();
    app.use("/api/secrets/*", async (c, next) => {
      if (!c.req.header("authorization")) return c.json({ error: "unauthorized" }, 401);
      await next();
    });
    registerSecretRoutes(app, { db: drizzle(client) });
    app.get("/health", (c) => c.json({ ok: true }));
  });
  afterAll(() => {
    client.close();
  });

  const verbs: ReadonlyArray<[string, string]> = [
    ["GET", "/api/secrets"],
    ["GET", "/api/secrets/1"],
    ["POST", "/api/secrets"],
    ["PATCH", "/api/secrets/1"],
    ["DELETE", "/api/secrets/1"],
  ];

  for (const [method, url] of verbs) {
    test(`${method} ${url} is 401 without the header`, async () => {
      const hasBody = method === "POST" || method === "PATCH";
      const res = await app.request(url, {
        method,
        ...(hasBody
          ? { headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "x" }) }
          : {}),
      });
      expect(res.status).toBe(401);
    });
  }

  test("GET /api/secrets serves the rows once the header is present", async () => {
    const res = await app.request("/api/secrets", { headers: { authorization: "token" } });
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveLength(1);
  });

  test("a route outside the wildcard stays open", async () => {
    const res = await app.request("/health");
    expect(res.status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// Owner-scoped rows — the recipe for user-owned entities:
//   1. Narrow stock CRUD with `expose` (here: stock `list` / `delete` omitted so
//      stock CRUD cannot dump every user's rows).
//   2. Declare an owner-scoped `operation.query` (`myNotes`) with `@permission: notes.readOwn`,
//      served by `service` + `service-routes`: the generated shell calls `checkPermission`
//      against the project's `Policy` and passes `ctx.actor` to the operation body, which
//      filters the query by `ctx.actor.id`.
// ---------------------------------------------------------------------------
describe("owner-scoped rows — narrow stock CRUD with expose + declared operation with @permission and ctx.actor", () => {
  interface Actor {
    id: string;
    grants: readonly string[];
  }
  type NotePermission = "notes.readOwn";

  const policy: Policy<NotePermission, Actor, ReturnType<typeof drizzle>> = {
    allows: (permission, actor) => actor !== undefined && actor.grants.includes(permission),
  };

  function actorFromHeaders(headers: Record<string, string | string[] | undefined>): Actor | undefined {
    const id = typeof headers["x-actor"] === "string" ? headers["x-actor"] : undefined;
    if (!id) return undefined;
    const rawGrants = typeof headers["x-grants"] === "string" ? headers["x-grants"] : "";
    const grants = rawGrants ? rawGrants.split(",").map((g) => g.trim()).filter(Boolean) : [];
    return { id, grants };
  }

  let client: Client;
  let app: FastifyInstance;

  beforeAll(async () => {
    client = createClient({ url: ":memory:" });
    await seedNotes(client);
    const db = drizzle(client);
    const notes = notesTable();

    // The operation body the adopter writes: receives `ctx.actor` after the generated
    // service shell has enforced `@permission: notes.readOwn`.
    const myNotesBody = async (ctx: { tx: typeof db; actor: Actor | undefined }) =>
      ctx.tx.select().from(notes).where(eq(notes.ownerId, ctx.actor!.id));

    // Mirrors what `service` + `service-routes` emit for `operation.query myNotes`
    // (`@permission: notes.readOwn`): resolve actor -> checkPermission -> run body.
    async function runMyNotes(actor: Actor | undefined) {
      return inReadScope(db, undefined, async (readDb) => {
        await checkPermission(policy, "notes.readOwn", actor, undefined, undefined, readDb);
        return myNotesBody(handlerContext(readDb, actor));
      });
    }

    app = Fastify();
    // 1. Narrowed stock CRUD: `list` and `delete` omitted via `expose`.
    await app.register(async (s) => {
      s.addHook("preHandler", requireAuth);
      mountCrudRoutes({
        fastify: s,
        path: "/api/notes",
        // biome-ignore lint/suspicious/noExplicitAny: drizzle client is dynamically typed here
        db: db as any,
        table: notes,
        insertSchema: z.object({ id: z.number().optional(), ownerId: z.string(), title: z.string() }),
        updateSchema: z.object({ title: z.string() }).partial(),
        dialect: "sqlite",
        expose: ["create"],
      });
    });

    // 2. Declared operation route (`/api/notes/my_notes`).
    app.get("/api/notes/my_notes", async (req, reply) => {
      const res = await runMyNotes(actorFromHeaders(req.headers));
      if (!res.ok) return reply.code(res.status).send(res.error);
      return reply.code(200).send(res.value);
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    client.close();
  });

  test("omitted stock list verb answers 404 even with credentials", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/notes",
      headers: { authorization: "token" },
    });
    expect(res.statusCode).toBe(404);
  });

  test("declared operation answers 403 forbidden when the caller lacks @permission", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/notes/my_notes",
      headers: { "x-actor": "alice", "x-grants": "" },
    });
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body)).toEqual({ error: "forbidden" });
  });

  test("declared operation returns only Alice's rows via ctx.actor when permitted", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/notes/my_notes",
      headers: { "x-actor": "alice", "x-grants": "notes.readOwn" },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual([{ id: 1, ownerId: "alice", title: "Alice private note" }]);
  });

  test("declared operation returns only Bob's rows via ctx.actor when permitted", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/notes/my_notes",
      headers: { "x-actor": "bob", "x-grants": "notes.readOwn" },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual([{ id: 2, ownerId: "bob", title: "Bob private note" }]);
  });
});
