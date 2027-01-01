// Shared api-contract conformance for `request-key-filters/`: unmarked single-field primary keys
// and to-many back-references accept `eq` and `in` only, while other operators, ordinary unmarked
// references and credentials are refused. Generated lane over `bun:sqlite`: Hono routes, and Fastify
// routes for the single-table hierarchy, which the Hono generator does not emit.

import { describe, test, beforeAll, afterAll } from "bun:test";
import { proveFile } from "@metaobjectsdev/conformance/proof";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import Fastify, { type FastifyInstance } from "fastify";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { runGen, defineConfig } from "@metaobjectsdev/codegen-ts";
import { entityFile, routesFile, routesFileHono } from "@metaobjectsdev/codegen-ts/generators";
import {
  API_CONTRACT_REQUEST_KEY_FILTERS_DIR,
  API_CONTRACT_REQUEST_KEY_FILTERS_SCENARIOS_DIR,
} from "../src/paths.ts";
import { loadScenarios, assertResponse, parseBodyExact } from "../src/api-contract-scenario.ts";

interface RequestKeyFiltersSeed {
  programs: Array<{ id: number; name: string }>;
  instructors: Array<{ id: number; name: string }>;
  vaults: Array<{ id: number; name: string }>;
  lessons: Array<{
    id: number;
    programId: number;
    instructorId: number | null;
    secretVaultId: number | null;
    name: string;
    status: string;
  }>;
  customers: Array<{ id: number; name: string }>;
  auths: Array<{ id: number; type: string; customerId: number; name: string }>;
}

const SEED = JSON.parse(
  readFileSync(join(API_CONTRACT_REQUEST_KEY_FILTERS_DIR, "seed.json"), "utf8"),
) as RequestKeyFiltersSeed;
const META_JSON = readFileSync(join(API_CONTRACT_REQUEST_KEY_FILTERS_DIR, "meta.json"), "utf8");

describe("api contract request-key-filters — generated Hono routes (sqlite)", () => {
  const genTmpRoot = join(dirname(fileURLToPath(import.meta.url)), "..", ".gen-tmp");
  mkdirSync(genTmpRoot, { recursive: true });
  const dir = mkdtempSync(join(genTmpRoot, "api-contract-request-key-filters-"));
  let app: Hono;
  const tphApp: FastifyInstance = Fastify();

  beforeAll(async () => {
    const { root, errors } = await new MetaDataLoader({ strict: true }).load([
      new InMemoryStringSource(META_JSON, { id: "request-key-filters.json" }),
    ]);
    if (errors.length > 0) {
      throw new Error(`request-key-filters meta.json failed to load: ${errors.map((e) => e.message).join("; ")}`);
    }
    root.physicalNaming = { columns: "literal" };
    await runGen({
      config: defineConfig({
        outDir: dir,
        extStyle: "none",
        dbImport: "./db",
        outputLayout: "flat",
        dialect: "sqlite",
        apiPrefix: "/api",
        generators: [entityFile(), routesFileHono(), routesFile({ filter: (e) => e.name === "Auth" })],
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
    const { sqlite, db } = (await import(pathToFileURL(join(dir, "db.ts")).href)) as { sqlite: Database; db: unknown };
    sqlite.run('CREATE TABLE "programs" ("id" INTEGER PRIMARY KEY, "name" TEXT NOT NULL)');
    sqlite.run('CREATE TABLE "instructors" ("id" INTEGER PRIMARY KEY, "name" TEXT NOT NULL)');
    sqlite.run('CREATE TABLE "vaults" ("id" INTEGER PRIMARY KEY, "name" TEXT NOT NULL)');
    sqlite.run(
      'CREATE TABLE "lessons" ("id" INTEGER PRIMARY KEY, "programId" INTEGER NOT NULL, "instructorId" INTEGER, "secretVaultId" INTEGER, "name" TEXT NOT NULL, "status" TEXT NOT NULL)',
    );
    sqlite.run('CREATE TABLE "customers" ("id" INTEGER PRIMARY KEY, "name" TEXT NOT NULL)');
    sqlite.run(
      'CREATE TABLE "auths" ("id" INTEGER PRIMARY KEY, "type" TEXT NOT NULL, "customerId" INTEGER NOT NULL, "name" TEXT NOT NULL)',
    );
    for (const r of SEED.customers) sqlite.run('INSERT INTO "customers" VALUES (?, ?)', [r.id, r.name]);
    for (const r of SEED.auths) {
      sqlite.run('INSERT INTO "auths" VALUES (?, ?, ?, ?)', [r.id, r.type, r.customerId, r.name]);
    }
    for (const r of SEED.programs) sqlite.run('INSERT INTO "programs" VALUES (?, ?)', [r.id, r.name]);
    for (const r of SEED.instructors) sqlite.run('INSERT INTO "instructors" VALUES (?, ?)', [r.id, r.name]);
    for (const r of SEED.vaults) sqlite.run('INSERT INTO "vaults" VALUES (?, ?)', [r.id, r.name]);
    for (const r of SEED.lessons) {
      sqlite.run('INSERT INTO "lessons" VALUES (?, ?, ?, ?, ?, ?)', [
        r.id,
        r.programId,
        r.instructorId,
        r.secretVaultId,
        r.name,
        r.status,
      ]);
    }

    app = new Hono();
    for (const entity of ["Program", "Instructor", "Vault", "Lesson", "Customer"]) {
      const mod = (await import(pathToFileURL(join(dir, `${entity}.routes.hono.ts`)).href)) as Record<
        string,
        unknown
      >;
      (mod[`register${entity}Routes`] as (app: Hono, deps: { db: unknown }) => void)(app, { db });
    }
    const authRoutes = (await import(pathToFileURL(join(dir, "Auth.routes.ts")).href)) as {
      authRoutes: (app: FastifyInstance) => Promise<void>;
    };
    await tphApp.register(authRoutes.authRoutes);
  });

  afterAll(async () => {
    await tphApp.close();
    rmSync(dir, { recursive: true, force: true });
  });

  for (const scenario of loadScenarios(API_CONTRACT_REQUEST_KEY_FILTERS_SCENARIOS_DIR)) {
    test(scenario.name, async () => {
      for (const req of scenario.requests) {
        const init: RequestInit = { method: req.method };
        if (req.body !== undefined) {
          init.headers = { "content-type": "application/json" };
          init.body = JSON.stringify(req.body);
        }
        let status: number;
        let text: string;
        if (req.path.startsWith("/api/auths")) {
          const res = await tphApp.inject({ method: "GET", url: req.path });
          status = res.statusCode;
          text = res.body;
        } else {
          const res = await app.request(req.path, init);
          status = res.status;
          text = await res.text();
        }
        const parsed = text.length > 0 ? parseBodyExact(text) : null;
        assertResponse(scenario.name, req, status, parsed);
      }
      proveFile(scenario.sourcePath);
    });
  }
});
