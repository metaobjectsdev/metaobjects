// The shared case secret-fields/tph over the generated FLAT HONO routes, on SQLite in
// memory: the Hono routes of a base entity take the column options of the whole hierarchy,
// as the Fastify routes do. The generated Fastify routes of the same model are mounted
// beside them, and a request to the base gets the same answer from both.
//
// The Hono routes are the real artifact: runGen emits them from the corpus model, and
// this file imports the emitted routes file unmodified and mounts it on a Hono app over
// a bun:sqlite database. No container.

import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import Fastify, { type FastifyInstance } from "fastify";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { runGen, defineConfig } from "@metaobjectsdev/codegen-ts";
import { entityFile, routesFile, routesFileHono } from "@metaobjectsdev/codegen-ts/generators";
import { API_CONTRACT_SECRET_FIELDS_TPH_DIR } from "../src/paths.ts";

interface TphRow {
  id: number;
  type: string;
  reference: string;
  quantity: number | null;
  couponAmount: string | null;
  approver: string | null;
  issuedCurrency: string | null;
  autoCreatedAt: string;
  autoUpdatedAt: string;
}

const SEED = JSON.parse(
  readFileSync(join(API_CONTRACT_SECRET_FIELDS_TPH_DIR, "seed.json"), "utf8"),
) as { auths: TphRow[] };
const META_JSON = readFileSync(join(API_CONTRACT_SECRET_FIELDS_TPH_DIR, "meta.json"), "utf8");

describe("api contract secret-fields/tph — Hono base routes take the column options of the whole hierarchy (sqlite)", () => {
  const genTmpRoot = join(dirname(fileURLToPath(import.meta.url)), "..", ".gen-tmp");
  mkdirSync(genTmpRoot, { recursive: true });
  const dir = mkdtempSync(join(genTmpRoot, "api-contract-secret-fields-hono-"));
  let sqlite: Database;
  let app: Hono;
  const fastifyApp: FastifyInstance = Fastify();

  beforeAll(async () => {
    const { root, errors } = await new MetaDataLoader({ strict: true }).load([
      new InMemoryStringSource(META_JSON, { id: "secret-fields-tph.json" }),
    ]);
    if (errors.length > 0) {
      throw new Error(`secret-fields/tph meta.json failed to load: ${errors.map((e) => e.message).join("; ")}`);
    }
    root.physicalNaming = { columns: "literal" };
    await runGen({
      config: defineConfig({
        outDir: dir,
        extStyle: "none",
        outputLayout: "flat",
        dbImport: "./db",
        dialect: "sqlite",
        apiPrefix: "/api",
        generators: [entityFile(), routesFileHono(), routesFile()],
      }),
      metadata: root,
    });

    writeFileSync(
      join(dir, "db.ts"),
      `import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
export const sqlite = new Database(":memory:");
export const db = drizzle(sqlite);
`,
    );
    const mod = (await import(pathToFileURL(join(dir, "db.ts")).href)) as { sqlite: Database; db: unknown };
    sqlite = mod.sqlite;
    // The one physical table of the hierarchy, in the emitted spelling (literal column names).
    sqlite.run(`CREATE TABLE "auths" (
      "id" INTEGER PRIMARY KEY AUTOINCREMENT,
      "type" TEXT,
      "reference" TEXT NOT NULL,
      "issuedCurrency" TEXT,
      "autoCreatedAt" TEXT,
      "autoUpdatedAt" TEXT,
      "quantity" INTEGER,
      "couponAmount" TEXT,
      "approver" TEXT
    )`);
    const columns = Object.keys(SEED.auths[0] as unknown as Record<string, unknown>);
    for (const row of SEED.auths) {
      sqlite.run(
        `INSERT INTO "auths" (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
        columns.map((c) => (row as unknown as Record<string, unknown>)[c] as never),
      );
    }

    // The generated Hono routes of the base entity, mounted unmodified.
    app = new Hono();
    const honoRoutes = (await import(pathToFileURL(join(dir, "Auth.routes.hono.ts")).href)) as Record<string, unknown>;
    (honoRoutes.registerAuthRoutes as (app: Hono, deps: { db: unknown }) => void)(app, { db: mod.db });

    // The generated Fastify routes of the same model, mounted beside them.
    const fastifyRoutes = (await import(pathToFileURL(join(dir, "Auth.routes.ts")).href)) as {
      authRoutes: (app: FastifyInstance) => Promise<void>;
    };
    await fastifyApp.register(fastifyRoutes.authRoutes);
    await fastifyApp.ready();
  });

  afterAll(async () => {
    await fastifyApp.close();
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const storedApprover = (): unknown =>
    (sqlite.query('SELECT approver FROM "auths" WHERE id = 3').get() as { approver: unknown }).approver;

  test("the base's list answers the same from Hono and from Fastify", async () => {
    const honoRes = await app.request("/api/auths");
    expect(honoRes.status).toBe(200);
    const honoRows = (await honoRes.json()) as Array<Record<string, unknown>>;
    const fastifyRes = await fastifyApp.inject({ method: "GET", url: "/api/auths" });
    expect(fastifyRes.statusCode).toBe(200);
    const fastifyRows = JSON.parse(fastifyRes.body) as Array<Record<string, unknown>>;
    expect(honoRows).toEqual(fastifyRows);
    // The column one subtype marks is out of every row of the base's list, on both.
    expect(honoRows.map((r) => r.id)).toEqual([1, 2, 3]);
    for (const row of honoRows) expect(Object.keys(row)).not.toContain("approver");
  });

  test("the base's single row answers the same from Hono and from Fastify", async () => {
    for (const id of [2, 3]) {
      const honoRes = await app.request(`/api/auths/${id}`);
      expect(honoRes.status).toBe(200);
      const honoRow = (await honoRes.json()) as Record<string, unknown>;
      const fastifyRes = await fastifyApp.inject({ method: "GET", url: `/api/auths/${id}` });
      expect(fastifyRes.statusCode).toBe(200);
      expect(honoRow).toEqual(JSON.parse(fastifyRes.body));
      expect(Object.keys(honoRow)).not.toContain("approver");
    }
  });

  test("a write of a column the hierarchy marks takes no effect through the base's routes", async () => {
    // Through the generated Hono base routes: the base's surface does not hold the column,
    // and the stored column is untouched.
    const patch = await app.request("/api/auths/3", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ approver: "someone else" }),
    });
    expect(patch.status).toBe(400);
    expect(storedApprover()).toBe("Dr. Smith");
    // The same write through the generated Fastify subtype routes: ignored, and the
    // stored column is untouched — the way Fastify answers it.
    const fastifyPatch = await fastifyApp.inject({
      method: "PATCH",
      url: "/api/auths/permit/3",
      payload: { approver: "someone else" },
    });
    expect(fastifyPatch.statusCode).toBe(200);
    expect(storedApprover()).toBe("Dr. Smith");
    // An ordinary write through the base answers without the marked column, and stores.
    const ref = await app.request("/api/auths/3", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reference: "REF-3b" }),
    });
    expect(ref.status).toBe(200);
    const echo = (await ref.json()) as Record<string, unknown>;
    expect(Object.keys(echo)).not.toContain("approver");
    expect(
      (sqlite.query('SELECT reference FROM "auths" WHERE id = 3').get() as { reference: unknown }).reference,
    ).toBe("REF-3b");
  });
});