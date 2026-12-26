// The CSV of an entity list has the rows of the list, in the order the list shows them: also when
// the request says how text is ordered (`sort=name:asc:insensitive`), on both HTTP mounts.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import Fastify from "fastify";
import { Hono } from "hono";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { z } from "zod";
import { mountCrudRoutes as mountFastify } from "../../src/drizzle-fastify/index.js";
import { mountCrudRoutes as mountHono } from "../../src/hono/index.js";
import type { FilterAllowlist } from "../../src/drizzle-fastify/filter-allowlist.js";

const parts = sqliteTable("parts", { id: integer("id").primaryKey(), name: text("name").notNull() });
const NAMES = ["bolt", "Anvil", "Clamp", "anvil", "Bolt", "axle"];

describe("the order of a list's CSV", () => {
  const client = createClient({ url: ":memory:" });
  const db = drizzle(client);
  beforeAll(async () => {
    await client.execute("CREATE TABLE parts (id INTEGER PRIMARY KEY, name TEXT NOT NULL)");
    await db.insert(parts).values(NAMES.map((name, i) => ({ id: i + 1, name })));
  });
  afterAll(() => client.close());

  const schema = z.object({ name: z.string() });
  const common = {
    path: "/parts", db, table: parts, insertSchema: schema, updateSchema: schema, expose: ["list" as const],
    filterAllowlist: { name: { ops: ["eq", "like"], subType: "string", leadingWildcard: false } } as FilterAllowlist,
    sortAllowlist: { id: {}, name: { textSortCases: ["insensitive", "sensitive"] as const } },
    export: { maxRows: 100, csv: (rows: readonly Record<string, unknown>[]) => `id\r\n${rows.map((r) => `${String(r["id"])}\r\n`).join("")}` },
  };
  const mounts: [string, () => Promise<(url: string) => Promise<string>>][] = [
    ["fastify", async () => {
      const app = Fastify();
      mountFastify({ fastify: app, ...common });
      await app.ready();
      return async (url) => (await app.inject({ method: "GET", url })).body;
    }],
    ["hono", async () => {
      const app = new Hono();
      mountHono({ app, ...common });
      return async (url) => (await app.request(url)).text();
    }],
  ];

  for (const [name, mount] of mounts) {
    // Expected by hand from NAMES; the key settles two names that differ only in case.
    test.each([
      ["name:asc:insensitive,id:asc", [2, 4, 6, 1, 5, 3]],
      ["name:desc:insensitive,id:asc", [3, 1, 5, 6, 2, 4]],
      ["name:asc:sensitive", [2, 5, 3, 4, 6, 1]],
    ])(`${name}: %s`, async (sort, ids) => {
      const get = await mount();
      const list = JSON.parse(await get(`/parts?sort=${sort}`)) as { id: number }[];
      expect(list.map((r) => r.id)).toEqual(ids);
      expect(await get(`/parts?sort=${sort}&format=csv`)).toBe(`id\r\n${ids.map((id) => `${id}\r\n`).join("")}`);
    });
  }
});
