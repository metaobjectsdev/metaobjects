// The requests the generated screens make, against the generated routes, on a model that marks
// no field @filterable: a reference is read with `filter[<pk>][in]`, and a related list and its
// "See all" filter by the parent. Everything here is generated code, mounted on bun:sqlite.

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Database } from "bun:sqlite";
import { Hono } from "hono";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { runGen, defineConfig } from "../src/index.js";
import { entityFile, routesFileHono } from "../src/generators/index.js";
import { removeTree } from "../src/scratch-dir.js";

const id = [
  { "field.long": { name: "id" } },
  { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
];

const MODEL = {
  "metadata.root": { package: "learn", children: [
    { "object.entity": { name: "Program", children: [
      { "source.rdb": { "@table": "programs" } },
      ...id,
      { "field.string": { name: "title", "@required": true } },
      { "relationship.composition": { name: "lessons", "@objectRef": "Lesson", "@cardinality": "many" } },
    ] } },
    { "object.entity": { name: "Lesson", children: [
      { "source.rdb": { "@table": "lessons" } },
      ...id,
      { "field.long": { name: "programId", "@required": true } },
      { "field.string": { name: "title", "@required": true } },
      { "identity.reference": { name: "fkProgram", "@fields": "programId", "@references": "Program" } },
    ] } },
  ] },
};

const dir = mkdtempSync(join(import.meta.dir, "tmp-request-keys-"));
afterAll(() => removeTree(dir));

let app: Hono;
beforeAll(async () => {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify(MODEL), { id: "learn.json" }),
  ]);
  expect(errors).toEqual([]);
  await runGen({
    config: defineConfig({
      outDir: dir,
      extStyle: "none",
      dbImport: "~/server/db",
      outputLayout: "flat",
      dialect: "sqlite",
      generators: [entityFile(), routesFileHono()],
    }),
    metadata: root,
  });

  const sqlite = new Database(":memory:");
  sqlite.run("CREATE TABLE programs (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)");
  sqlite.run("CREATE TABLE lessons (id INTEGER PRIMARY KEY AUTOINCREMENT, program_id INTEGER NOT NULL, title TEXT NOT NULL)");
  sqlite.run("INSERT INTO programs (title) VALUES ('Strength'), ('Mobility')");
  sqlite.run("INSERT INTO lessons (program_id, title) VALUES (1, 'Squat'), (2, 'Hips'), (1, 'Press')");

  const db = drizzle(sqlite);
  app = new Hono();
  for (const entity of ["Program", "Lesson"]) {
    const routes = (await import(pathToFileURL(join(dir, `${entity}.routes.hono.ts`)).href)) as Record<string, unknown>;
    (routes[`register${entity}Routes`] as (app: Hono, deps: { db: unknown }) => void)(app, { db });
  }
});

async function get(url: string): Promise<{ status: number; titles: string[] }> {
  const res = await app.request(url);
  const body = (await res.json()) as unknown;
  const rows = Array.isArray(body) ? body : ((body as { rows?: unknown[] }).rows ?? []);
  return { status: res.status, titles: (rows as { title: string }[]).map((r) => r.title).sort() };
}

describe("generated routes answer the generated screens with no field marked @filterable", () => {
  test("a reference is read by its ids", async () => {
    expect(await get("/programs?filter[id][in]=1,2")).toEqual({ status: 200, titles: ["Mobility", "Strength"] });
  });

  test("a related list and its See all filter by the parent", async () => {
    expect(await get("/lessons?filter[programId]=1&limit=20&withCount=1")).toEqual({ status: 200, titles: ["Press", "Squat"] });
    expect(await get("/lessons?filter[programId][eq]=2")).toEqual({ status: 200, titles: ["Hips"] });
  });

  test("another unmarked field, another operator and sorting by a key are still refused", async () => {
    expect((await get("/lessons?filter[title][eq]=Squat")).status).toBe(400);
    expect((await get("/lessons?filter[programId][gt]=1")).status).toBe(400);
    expect((await get("/lessons?sort=programId:asc")).status).toBe(400);
  });
});
