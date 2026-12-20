/**
 * Derived CRUD route guard and the 401/403 rule (ADR-0066 Amendment 1 §§2–3).
 *
 * Proves:
 * - `checkPermission` in `runtime-ts/service` answers 401 `unauthenticated` with no actor and
 *   403 `forbidden` when an actor is present and refused.
 * - `mountCrudRoutes`, `mountReadOnlyCrudRoutes`, and `mountM2mRoute` on Fastify, and
 *   `mountCrudRoutes` and `mountReadOnlyCrudRoutes` on Hono, ask the policy per verb, map PUT to
 *   `update`, keep projection writes 405 before any permission check, and fail closed at mount
 *   time if a guard omits a mounted verb's permission.
 */
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import Fastify from "fastify";
import { Hono } from "hono";
import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { sqliteTable, sqliteView, integer, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import {
  mountCrudRoutes as mountFastifyCrud,
  mountReadOnlyCrudRoutes as mountFastifyReadOnly,
  mountM2mRoute,
} from "../src/drizzle-fastify/index.js";
import {
  mountCrudRoutes as mountHonoCrud,
  mountReadOnlyCrudRoutes as mountHonoReadOnly,
} from "../src/hono/index.js";
import { checkPermission, Refusal, FORBIDDEN, UNAUTHENTICATED } from "../src/service/index.js";

interface Actor {
  readonly name: string;
  readonly grants: readonly string[];
}

const policy = {
  allows: (permission: string, actor: Actor | undefined) => actor?.grants.includes(permission) ?? false,
};

function actorFromHeaders(header: (name: string) => string | undefined): Actor | undefined {
  const name = header("x-actor");
  if (!name) return undefined;
  const grants = header("x-grants");
  return { name, grants: grants ? grants.split(",").map((s) => s.trim()) : [] };
}

const InsertSchema = z.object({ name: z.string() });
const UpdateSchema = InsertSchema.partial();

const items = sqliteTable("items", { id: integer("id").primaryKey(), name: text("name").notNull() });
const tags = sqliteTable("tags", { id: integer("id").primaryKey(), name: text("name").notNull() });
const itemTags = sqliteTable("item_tags", { itemId: integer("item_id").notNull(), tagId: integer("tag_id").notNull() });
const itemsView = sqliteView("v_items", { id: integer("id").notNull(), name: text("name").notNull() }).existing();

const PERMS = {
  list: "acme::shop.Item.list",
  get: "acme::shop.Item.get",
  create: "acme::shop.Item.create",
  update: "acme::shop.Item.update",
  delete: "acme::shop.Item.delete",
} as const;

async function createDb(): Promise<Client> {
  const client = createClient({ url: ":memory:" });
  await client.execute(`CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)`);
  await client.execute(`CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT NOT NULL)`);
  await client.execute(`CREATE TABLE item_tags (item_id INTEGER NOT NULL, tag_id INTEGER NOT NULL)`);
  await client.execute(`CREATE VIEW v_items AS SELECT id, name FROM items`);
  await client.execute(`INSERT INTO items (id, name) VALUES (1, 'Widget'), (2, 'Bolt')`);
  await client.execute(`INSERT INTO tags (id, name) VALUES (10, 'featured')`);
  await client.execute(`INSERT INTO item_tags (item_id, tag_id) VALUES (1, 10)`);
  return client;
}

describe("service checkPermission 401/403 rule", () => {
  test("no actor (undefined or null) throws 401 unauthenticated", async () => {
    for (const actor of [undefined, null as unknown as Actor | undefined]) {
      let caught: unknown;
      try {
        await checkPermission(policy, "acme::shop.Item.list", actor, undefined, undefined, {});
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(Refusal);
      expect((caught as Refusal).status).toBe(401);
      expect((caught as Refusal).body).toEqual({ error: UNAUTHENTICATED });
    }
  });

  test("present actor without permission throws 403 forbidden", async () => {
    let caught: unknown;
    try {
      await checkPermission(policy, "acme::shop.Item.list", { name: "ann", grants: ["acme::shop.Item.get"] }, undefined, undefined, {});
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Refusal);
    expect((caught as Refusal).status).toBe(403);
    expect((caught as Refusal).body).toEqual({ error: FORBIDDEN });
  });

  test("present actor holding permission resolves", async () => {
    await expect(
      checkPermission(policy, "acme::shop.Item.list", { name: "ann", grants: ["acme::shop.Item.list"] }, undefined, undefined, {}),
    ).resolves.toBeUndefined();
  });
});

type Send = (method: string, url: string, opts?: { headers?: Record<string, string>; body?: unknown }) => Promise<{ status: number; body: unknown }>;
type Harness = { send: Send; close: () => Promise<void> };

function guardedRouteSuite(name: string, setup: () => Promise<Harness>, opts: { hasM2m?: boolean } = {}) {
  describe(name, () => {
    let h: Harness;
    beforeEach(async () => { h = await setup(); });
    afterEach(async () => { await h.close(); });

    const cases: Array<{ label: string; method: string; url: string; perm: string; okStatus: number; body?: unknown }> = [
      { label: "list", method: "GET", url: "/items", perm: PERMS.list, okStatus: 200 },
      { label: "get", method: "GET", url: "/items/1", perm: PERMS.get, okStatus: 200 },
      { label: "create", method: "POST", url: "/items", perm: PERMS.create, okStatus: 201, body: { name: "Nut" } },
      { label: "patch", method: "PATCH", url: "/items/1", perm: PERMS.update, okStatus: 200, body: { name: "Widget2" } },
      { label: "put asks update", method: "PUT", url: "/items/1", perm: PERMS.update, okStatus: 200, body: { name: "Widget3" } },
      { label: "delete", method: "DELETE", url: "/items/2", perm: PERMS.delete, okStatus: 204 },
      { label: "projection list", method: "GET", url: "/item_summaries", perm: "acme::shop.ItemSummary.list", okStatus: 200 },
      { label: "projection get", method: "GET", url: "/item_summaries/1", perm: "acme::shop.ItemSummary.get", okStatus: 200 },
      ...(opts.hasM2m ? [{ label: "m2m traversal asks target list", method: "GET", url: "/items/1/tags", perm: "acme::shop.Tag.list", okStatus: 200 }] : []),
    ];

    for (const c of cases) {
      test(`${c.label}: 401 without actor, 403 with wrong grant, ${c.okStatus} with exact grant`, async () => {
        const unauth = await h.send(c.method, c.url, { body: c.body });
        expect(unauth.status).toBe(401);
        expect(unauth.body).toEqual({ error: "unauthenticated" });

        const wrong = await h.send(c.method, c.url, {
          headers: { "x-actor": "ann", "x-grants": "acme::shop.Other.read" },
          body: c.body,
        });
        expect(wrong.status).toBe(403);
        expect(wrong.body).toEqual({ error: "forbidden" });

        const ok = await h.send(c.method, c.url, {
          headers: { "x-actor": "ann", "x-grants": c.perm },
          body: c.body,
        });
        expect(ok.status).toBe(c.okStatus);
      });
    }

    test("projection write verbs answer 405 before any permission check even with no actor", async () => {
      for (const [method, url] of [["POST", "/item_summaries"], ["PATCH", "/item_summaries/1"], ["PUT", "/item_summaries/1"], ["DELETE", "/item_summaries/1"]] as const) {
        const r = await h.send(method, url, { body: { name: "Nope" } });
        expect(r.status).toBe(405);
        expect((r.body as { error: string }).error).toBe("method_not_allowed");
      }
    });
  });
}

guardedRouteSuite("Fastify guarded mounts", async () => {
  const client = await createDb();
  const db = drizzle(client);
  const fastify = Fastify();
  const getActor = (req: { headers: Record<string, string | string[] | undefined> }) =>
    actorFromHeaders((k) => {
      const v = req.headers[k];
      return typeof v === "string" ? v : undefined;
    });
  mountFastifyCrud({
    fastify,
    path: "/items",
    db,
    table: items,
    insertSchema: InsertSchema,
    updateSchema: UpdateSchema,
    dialect: "sqlite",
    guard: { policy, getActor, permissions: PERMS },
  });
  mountFastifyReadOnly({
    fastify,
    path: "/item_summaries",
    db,
    view: itemsView,
    filterAllowlist: {},
    sortAllowlist: {},
    dialect: "sqlite",
    guard: { policy, getActor, permissions: { list: "acme::shop.ItemSummary.list", get: "acme::shop.ItemSummary.get" } },
  });
  mountM2mRoute({
    fastify,
    path: "/items",
    relationName: "tags",
    db,
    junctionTable: itemTags,
    targetTable: tags,
    sourceColumn: "item_id",
    targetColumn: "tag_id",
    symmetric: false,
    guard: { policy, getActor, permission: "acme::shop.Tag.list" },
  });
  await fastify.ready();
  return {
    send: async (method, url, opts) => {
      const res = await fastify.inject({
        method: method as "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
        url,
        headers: { ...(opts?.body !== undefined ? { "content-type": "application/json" } : {}), ...(opts?.headers ?? {}) },
        ...(opts?.body !== undefined ? { payload: JSON.stringify(opts.body) } : {}),
      });
      return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
    },
    close: async () => { await fastify.close(); client.close(); },
  };
}, { hasM2m: true });

guardedRouteSuite("Hono guarded mounts", async () => {
  const client = await createDb();
  const db = drizzle(client);
  const app = new Hono();
  const getActor = (c: { req: { header: (name: string) => string | undefined } }) =>
    actorFromHeaders((k) => c.req.header(k));
  mountHonoCrud({
    app,
    path: "/items",
    db,
    table: items,
    insertSchema: InsertSchema,
    updateSchema: UpdateSchema,
    dialect: "sqlite",
    guard: { policy, getActor, permissions: PERMS },
  });
  mountHonoReadOnly({
    app,
    path: "/item_summaries",
    db,
    view: itemsView,
    filterAllowlist: {},
    sortAllowlist: {},
    dialect: "sqlite",
    guard: { policy, getActor, permissions: { list: "acme::shop.ItemSummary.list", get: "acme::shop.ItemSummary.get" } },
  });
  return {
    send: async (method, url, opts) => {
      const res = await app.request(url, {
        method,
        headers: { ...(opts?.body !== undefined ? { "content-type": "application/json" } : {}), ...(opts?.headers ?? {}) },
        ...(opts?.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      });
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    },
    close: async () => { client.close(); },
  };
});

describe("guard fails closed at mount time when a mounted verb has no permission name", () => {
  test("Fastify mountCrudRoutes throws if a mounted verb is missing from guard.permissions", () => {
    const fastify = Fastify();
    expect(() =>
      mountFastifyCrud({
        fastify,
        path: "/items",
        db: {},
        table: items,
        insertSchema: InsertSchema,
        updateSchema: UpdateSchema,
        dialect: "sqlite",
        guard: { policy, getActor: () => undefined, permissions: { list: PERMS.list } },
      }),
    ).toThrow(/verb "get"/);
  });

  test("Hono mountCrudRoutes throws if a mounted verb is missing from guard.permissions", () => {
    const app = new Hono();
    expect(() =>
      mountHonoCrud({
        app,
        path: "/items",
        db: {},
        table: items,
        insertSchema: InsertSchema,
        updateSchema: UpdateSchema,
        dialect: "sqlite",
        guard: { policy, getActor: () => undefined, permissions: { list: PERMS.list } },
      }),
    ).toThrow(/verb "get"/);
  });
});
