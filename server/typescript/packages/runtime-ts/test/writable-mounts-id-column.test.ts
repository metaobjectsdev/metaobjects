/**
 * `idColumn` — the writable CRUD mounts on a primary key not named `id`.
 *
 * The mounts read the key from the `id` column, so an entity keyed on a natural `code` (text)
 * or an int `rank` answered every item route with a 500: the column they addressed is not on
 * the table. The generated routes now pass `idColumn` when the key field has another name; the
 * cross-port `key-types` api-contract corpus covers it end to end, and this covers each mount's
 * verbs directly (get, create, patch, put, delete, list order).
 */
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import Fastify, { type FastifyInstance } from "fastify";
import { Hono } from "hono";
import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { sqliteTable, integer, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { mountCrudRoutes as mountFastifyCrud } from "../src/drizzle-fastify/index.js";
import { mountCrudRoutes as mountHonoCrud } from "../src/hono/index.js";

const countries = sqliteTable("countries", {
  code: text("code").primaryKey(),
  name: text("name").notNull(),
});
const CountryInsert = z.object({ code: z.string(), name: z.string() });

const levels = sqliteTable("levels", {
  rank: integer("rank").primaryKey(),
  title: text("title").notNull(),
});
const LevelInsert = z.object({ rank: z.number().int(), title: z.string() });

async function seed(client: Client): Promise<void> {
  await client.execute("CREATE TABLE countries (code TEXT PRIMARY KEY, name TEXT NOT NULL)");
  await client.execute("INSERT INTO countries (code, name) VALUES ('FR', 'France'), ('DE', 'Germany')");
  await client.execute("CREATE TABLE levels (rank INTEGER PRIMARY KEY, title TEXT NOT NULL)");
  await client.execute("INSERT INTO levels (rank, title) VALUES (1, 'Bronze'), (2, 'Silver')");
}

interface Call { method: string; url: string; body?: unknown }
type Send = (c: Call) => Promise<{ status: number; body: unknown }>;

/** The same scenarios against either mount. */
function scenarios(label: string, send: () => Send): void {
  describe(label, () => {
    test("GET by a text key returns that row", async () => {
      const r = await send()({ method: "GET", url: "/countries/FR" });
      expect(r).toEqual({ status: 200, body: { code: "FR", name: "France" } });
    });

    test("GET by an int key returns that row, and an unknown key is a 404", async () => {
      expect(await send()({ method: "GET", url: "/levels/2" })).toEqual({ status: 200, body: { rank: 2, title: "Silver" } });
      expect((await send()({ method: "GET", url: "/levels/9" })).status).toBe(404);
    });

    test("POST writes the assigned key and answers the created row", async () => {
      const r = await send()({ method: "POST", url: "/countries", body: { code: "IT", name: "Italy" } });
      expect(r).toEqual({ status: 201, body: { code: "IT", name: "Italy" } });
    });

    test("PATCH and PUT address the row by its key", async () => {
      expect(await send()({ method: "PATCH", url: "/levels/1", body: { title: "Copper" } }))
        .toEqual({ status: 200, body: { rank: 1, title: "Copper" } });
      expect(await send()({ method: "PUT", url: "/countries/DE", body: { code: "DE", name: "Deutschland" } }))
        .toEqual({ status: 200, body: { code: "DE", name: "Deutschland" } });
    });

    test("DELETE removes only that row", async () => {
      expect((await send()({ method: "DELETE", url: "/countries/IT" })).status).toBe(204);
      expect((await send()({ method: "GET", url: "/countries/IT" })).status).toBe(404);
      expect((await send()({ method: "GET", url: "/countries/FR" })).status).toBe(200);
    });

    test("the list answers in key order", async () => {
      const r = await send()({ method: "GET", url: "/levels" });
      expect(r.status).toBe(200);
      expect((r.body as { rank: number }[]).map((row) => row.rank)).toEqual([1, 2]);
    });
  });
}

let fastifyClient: Client;
let app: FastifyInstance;
let honoClient: Client;
let hono: Hono;

beforeAll(async () => {
  fastifyClient = createClient({ url: ":memory:" });
  await seed(fastifyClient);
  const fdb = drizzle(fastifyClient);
  app = Fastify();
  mountFastifyCrud({ fastify: app, path: "/countries", db: fdb, table: countries, idColumn: "code", insertSchema: CountryInsert, updateSchema: CountryInsert.partial() });
  mountFastifyCrud({ fastify: app, path: "/levels", db: fdb, table: levels, idColumn: "rank", insertSchema: LevelInsert, updateSchema: LevelInsert.partial() });
  await app.ready();

  honoClient = createClient({ url: ":memory:" });
  await seed(honoClient);
  const hdb = drizzle(honoClient);
  hono = new Hono();
  mountHonoCrud({ app: hono, path: "/countries", db: hdb, table: countries, idColumn: "code", insertSchema: CountryInsert, updateSchema: CountryInsert.partial() });
  mountHonoCrud({ app: hono, path: "/levels", db: hdb, table: levels, idColumn: "rank", insertSchema: LevelInsert, updateSchema: LevelInsert.partial() });
});
afterAll(async () => {
  await app.close();
  fastifyClient.close();
  honoClient.close();
});

function parse(text: string): unknown {
  return text === "" ? undefined : JSON.parse(text);
}

scenarios("drizzle-fastify mount, idColumn", () => async ({ method, url, body }) => {
  const r = await app.inject({
    method: method as "GET", url,
    ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  return { status: r.statusCode, body: parse(r.body) };
});

scenarios("hono mount, idColumn", () => async ({ method, url, body }) => {
  const r = await hono.request(url, {
    method,
    ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
  return { status: r.status, body: parse(await r.text()) };
});
