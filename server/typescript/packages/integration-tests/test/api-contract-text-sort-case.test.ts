// text-sort-case api-contract conformance (GENERATED lane):
//   1. Real PostgreSQL with a non-C ICU collation (`en-x-icu`) proving `:sensitive` overrides the
//      database's dictionary collation to code-point order and `:insensitive` folds case in code-point
//      order, including multi-key sort, keyset cursor paging (`withNext` / `after`), and refusals.
//   2. Real SQLite (both default `BINARY` collation and `COLLATE NOCASE`) proving identical order.
//   3. `migrate-ts` Postgres index introspection convergence for `index.lookup @expr` on
//      `lower(name COLLATE "C")` and `name COLLATE "C"` (zero drift after apply).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { FastifyInstance } from "fastify";
import pg from "pg";
import { Database } from "bun:sqlite";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { Kysely, PostgresDialect } from "kysely";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { runGen, defineConfig } from "@metaobjectsdev/codegen-ts";
import { entityFile, routesFile } from "@metaobjectsdev/codegen-ts/generators";
import { buildExpectedSchema, diff, emit, introspectPostgres } from "@metaobjectsdev/migrate-ts";
import { API_CONTRACT_TEXT_SORT_CASE_DIR, API_CONTRACT_TEXT_SORT_CASE_SCENARIOS_DIR } from "../src/paths.ts";
import { loadScenarios, runScenario } from "../src/api-contract-scenario.ts";
import { startPostgres } from "../src/postgres-container.ts";
import { startMysql, type MysqlContainerHandle } from "../src/mysql-container.ts";
import { executeSql } from "../src/postgres-sql.ts";
import { pgPoolCloser } from "../src/pg-pool-close.ts";
import mysql from "mysql2/promise";
import { loadMetadataFile } from "../src/load-metadata.ts";
import { serveApi } from "../src/api-lane.ts";

interface TextSortSeed {
  items: Array<{ id: number; name: string; aisle: string; rank: number; note: string | null; grade: string; tier: "low" | "high" }>;
  labels: Array<{ id: number; name: string }>;
}

const TIER = { low: 1, high: 2 } as const;
const SEED = JSON.parse(readFileSync(join(API_CONTRACT_TEXT_SORT_CASE_DIR, "seed.json"), "utf8")) as TextSortSeed;
const META_PATH = join(API_CONTRACT_TEXT_SORT_CASE_DIR, "meta.json");
const SCENARIOS = loadScenarios(API_CONTRACT_TEXT_SORT_CASE_SCENARIOS_DIR);
const here = dirname(fileURLToPath(import.meta.url));

function q(v: string | null): string {
  return v === null ? "NULL" : `'${v.replace(/'/g, "''")}'`;
}

describe("api contract text-sort-case — PostgreSQL (non-C collation en-x-icu)", () => {
  let pgContainer: Awaited<ReturnType<typeof startPostgres>> | null = null;
  let tmp = "";
  let pool: pg.Pool | null = null;
  let closePool: (() => Promise<void>) | null = null;
  let served: Awaited<ReturnType<typeof serveApi>> | null = null;

  beforeAll(async () => {
    pgContainer = await startPostgres();
    const genTmpRoot = join(here, "..", ".gen-tmp");
    mkdirSync(genTmpRoot, { recursive: true });
    tmp = mkdtempSync(join(genTmpRoot, "api-contract-text-sort-pg-"));

    const root = await loadMetadataFile(META_PATH);
    await runGen({
      config: defineConfig({
        outDir: tmp,
        extStyle: "none",
        dbImport: "./db",
        dialect: "postgres",
        apiPrefix: "/api",
        generators: [entityFile(), routesFile()],
      }),
      metadata: root,
    });

    const bigintTypesImport = pathToFileURL(join(here, "..", "src", "pg-bigint-number-types.ts")).href;
    writeFileSync(
      join(tmp, "db.ts"),
      `import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { bigintAsNumberTypes } from ${JSON.stringify(bigintTypesImport)};
export const pool = new pg.Pool({ connectionString: ${JSON.stringify(pgContainer.connectionUri)}, types: bigintAsNumberTypes });
export const db = drizzle(pool);
`,
      "utf8",
    );

    // Every text column explicitly uses a non-C dictionary collation (`en-x-icu`), where
    // bare `ORDER BY name` sorts `apple, Apricot, banana, Banana` rather than ASCII/code-point order.
    await executeSql(
      pgContainer.connectionUri,
      `CREATE TABLE "items" (
         "id" bigserial PRIMARY KEY,
         "name" varchar(100) COLLATE "en-x-icu" NOT NULL,
         "aisle" varchar(40) COLLATE "en-x-icu" NOT NULL,
         "rank" integer NOT NULL,
         "note" varchar(100) COLLATE "en-x-icu",
         "memo" varchar(100) COLLATE "en-x-icu",
         "grade" varchar(10) COLLATE "en-x-icu" NOT NULL CHECK ("grade" IN ('Alpha', 'beta', 'Delta', 'gamma')),
         "tier" integer NOT NULL CHECK ("tier" IN (1, 2))
       );
       CREATE TABLE "labels" (
         "id" bigserial PRIMARY KEY,
         "name" varchar(100) COLLATE "en-x-icu" NOT NULL
       );`,
    );

    const dbMod = (await import(pathToFileURL(join(tmp, "db.ts")).href)) as { pool: pg.Pool; db: unknown };
    pool = dbMod.pool;
    closePool = pgPoolCloser(dbMod.pool);
    served = await serveApi("routes", tmp, dbMod.db, async (fastify) => {
      const itemMod = (await import(pathToFileURL(join(tmp, "Item.routes.ts")).href)) as Record<string, (f: FastifyInstance) => Promise<void>>;
      const labelMod = (await import(pathToFileURL(join(tmp, "Label.routes.ts")).href)) as Record<string, (f: FastifyInstance) => Promise<void>>;
      await fastify.register(itemMod["itemRoutes"]!);
      await fastify.register(labelMod["labelRoutes"]!);
    });
  }, 120_000);

  afterAll(async () => {
    if (served) await served.close();
    if (closePool) await closePool();
    if (pgContainer) await pgContainer.stop();
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  async function reseed(): Promise<void> {
    const itemVals = SEED.items
      .map((r) => `(${r.id}, ${q(r.name)}, ${q(r.aisle)}, ${r.rank}, ${q(r.note)}, ${q(r.grade)}, ${TIER[r.tier]})`)
      .join(", ");
    const labelVals = SEED.labels.map((r) => `(${r.id}, ${q(r.name)})`).join(", ");
    await executeSql(
      pgContainer!.connectionUri,
      `TRUNCATE TABLE "items", "labels" RESTART IDENTITY;
       INSERT INTO "items" ("id","name","aisle","rank","note","grade","tier") VALUES ${itemVals};
       INSERT INTO "labels" ("id","name") VALUES ${labelVals};`,
    );
  }

  test("table genuinely uses non-C collation by default (bare ORDER BY gives dictionary order)", async () => {
    await reseed();
    const res = await pool!.query<{ name: string }>('SELECT "name" FROM "items" ORDER BY "name" ASC, "id" ASC');
    // Under en-x-icu, lowercase 'a'/'b' sort with uppercase 'A'/'B', unlike C/binary order (Apricot, Banana, apple, banana).
    expect(res.rows.map((r) => r.name)).toEqual(["apple", "Apricot", "banana", "Banana"]);
  });

  for (const scenario of SCENARIOS) {
    test(scenario.name, async () => {
      await reseed();
      await runScenario(scenario, served!.baseUrl);
    }, { timeout: 60_000 });
  }

  test("migrate-ts converges with zero drift on @textSortCase expression and COLLATE \"C\" indexes", async () => {
    const doc = JSON.stringify({
      "metadata.root": {
        package: "acme::idx",
        children: [{
          "object.entity": {
            name: "CatalogItem",
            children: [
              { "source.rdb": { "@table": "catalog_items", "@schema": "idxtest" } },
              { "field.long": { name: "id" } },
              { "field.string": { name: "name", "@sortable": true } },
              { "identity.primary": { name: "id", "@fields": ["id"], "@generation": "increment" } },
              { "index.lookup": { name: "catalogItemByNameLower", "@expr": 'lower(name COLLATE "C")' } },
              { "index.lookup": { name: "catalogItemByNameSensitive", "@expr": 'name COLLATE "C"' } },
            ],
          },
        }],
      },
    });
    const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(doc, { id: "idx" })]);
    expect(errors).toEqual([]);
    await executeSql(pgContainer!.connectionUri, 'CREATE SCHEMA IF NOT EXISTS "idxtest";');
    const expected = buildExpectedSchema(root, { dialect: "postgres" });
    const k = new Kysely<unknown>({ dialect: new PostgresDialect({ pool: pool! }) });
    const empty = { tables: [], views: [] };
    const plan = emit((await diff({ expected, actual: empty })).changes, { dialect: "postgres" });
    await executeSql(pgContainer!.connectionUri, plan.up);
    const live = await introspectPostgres(k);
    const scopedLive = {
      tables: live.tables.filter((t) => t.schema === "idxtest"),
      views: live.views.filter((v) => v.schema === "idxtest"),
    };
    const after = await diff({ expected, actual: scopedLive });
    expect(after.changes).toEqual([]);
  });
});

for (const sqliteCollation of ["BINARY", "NOCASE"] as const) {
  describe(`api contract text-sort-case — SQLite (column COLLATE ${sqliteCollation})`, () => {
    let tmp = "";
    let sqlite: Database | null = null;
    let served: Awaited<ReturnType<typeof serveApi>> | null = null;

    beforeAll(async () => {
      const genTmpRoot = join(here, "..", ".gen-tmp");
      mkdirSync(genTmpRoot, { recursive: true });
      tmp = mkdtempSync(join(genTmpRoot, `api-contract-text-sort-sqlite-${sqliteCollation.toLowerCase()}-`));

      const root = await loadMetadataFile(META_PATH);
      await runGen({
        config: defineConfig({
          outDir: tmp,
          extStyle: "none",
          dbImport: "./db",
          dialect: "sqlite",
          apiPrefix: "/api",
          generators: [entityFile(), routesFile()],
        }),
        metadata: root,
      });

      const dbPath = join(tmp, "test.sqlite");
      sqlite = new Database(dbPath);
      sqlite.exec(`
        CREATE TABLE "items" (
          "id" INTEGER PRIMARY KEY AUTOINCREMENT,
          "name" TEXT COLLATE ${sqliteCollation} NOT NULL,
          "aisle" TEXT COLLATE ${sqliteCollation} NOT NULL,
          "rank" INTEGER NOT NULL,
          "note" TEXT COLLATE ${sqliteCollation},
          "memo" TEXT COLLATE ${sqliteCollation},
          "grade" TEXT COLLATE ${sqliteCollation} NOT NULL CHECK ("grade" IN ('Alpha', 'beta', 'Delta', 'gamma')),
          "tier" INTEGER NOT NULL CHECK ("tier" IN (1, 2))
        );
        CREATE TABLE "labels" (
          "id" INTEGER PRIMARY KEY AUTOINCREMENT,
          "name" TEXT COLLATE ${sqliteCollation} NOT NULL
        );
      `);
      writeFileSync(
        join(tmp, "db.ts"),
        `import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
export const sqlite = new Database(${JSON.stringify(dbPath)});
export const db = drizzle(sqlite);
`,
        "utf8",
      );

      const dbMod = (await import(pathToFileURL(join(tmp, "db.ts")).href)) as { sqlite: Database; db: unknown };
      const appDb = dbMod.db;
      served = await serveApi("routes", tmp, appDb, async (fastify) => {
        const itemMod = (await import(pathToFileURL(join(tmp, "Item.routes.ts")).href)) as Record<string, (f: FastifyInstance) => Promise<void>>;
        const labelMod = (await import(pathToFileURL(join(tmp, "Label.routes.ts")).href)) as Record<string, (f: FastifyInstance) => Promise<void>>;
        await fastify.register(itemMod["itemRoutes"]!);
        await fastify.register(labelMod["labelRoutes"]!);
      });
    }, 60_000);

    afterAll(async () => {
      if (served) await served.close();
      if (sqlite) sqlite.close();
      if (tmp) rmSync(tmp, { recursive: true, force: true });
    });

    function reseed(): void {
      sqlite!.exec('DELETE FROM "items"; DELETE FROM "labels";');
      const insItem = sqlite!.prepare(
        'INSERT INTO "items" ("id","name","aisle","rank","note","grade","tier") VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      for (const r of SEED.items) insItem.run(r.id, r.name, r.aisle, r.rank, r.note, r.grade, TIER[r.tier]);
      const insLabel = sqlite!.prepare('INSERT INTO "labels" ("id","name") VALUES (?, ?)');
      for (const r of SEED.labels) insLabel.run(r.id, r.name);
    }

    for (const scenario of SCENARIOS) {
      test(scenario.name, async () => {
        reseed();
        await runScenario(scenario, served!.baseUrl);
      });
    }
  });
}

describe("api contract text-sort-case — MySQL 8.4 (utf8mb4_0900_ai_ci)", () => {
  let mysqlContainer: MysqlContainerHandle | null = null;
  let admin: mysql.Connection | null = null;
  let tmp = "";
  let pool: mysql.Pool | null = null;
  let served: Awaited<ReturnType<typeof serveApi>> | null = null;

  beforeAll(async () => {
    mysqlContainer = await startMysql();
    const genTmpRoot = join(here, "..", ".gen-tmp");
    mkdirSync(genTmpRoot, { recursive: true });
    tmp = mkdtempSync(join(genTmpRoot, "api-contract-text-sort-mysql-"));

    const root = await loadMetadataFile(META_PATH);
    await runGen({
      config: defineConfig({
        outDir: tmp,
        extStyle: "none",
        dbImport: "./db",
        dialect: "mysql",
        apiPrefix: "/api",
        generators: [entityFile(), routesFile()],
      }),
      metadata: root,
    });

    writeFileSync(
      join(tmp, "db.ts"),
      `import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
export const pool = mysql.createPool(${JSON.stringify(mysqlContainer.url)});
export const db = drizzle(pool);
`,
      "utf8",
    );

    admin = await mysql.createConnection(mysqlContainer.url);
    await admin.query("DROP TABLE IF EXISTS `items`");
    await admin.query("DROP TABLE IF EXISTS `labels`");
    await admin.query(`
      CREATE TABLE \`items\` (
        \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
        \`name\` VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NOT NULL,
        \`aisle\` VARCHAR(40) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NOT NULL,
        \`rank\` INT NOT NULL,
        \`note\` VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NULL,
        \`memo\` VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NULL,
        \`grade\` VARCHAR(10) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NOT NULL,
        \`tier\` INT NOT NULL
      )
    `);
    await admin.query(`
      CREATE TABLE \`labels\` (
        \`id\` BIGINT AUTO_INCREMENT PRIMARY KEY,
        \`name\` VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NOT NULL
      )
    `);

    const dbMod = (await import(pathToFileURL(join(tmp, "db.ts")).href)) as { pool: mysql.Pool; db: unknown };
    pool = dbMod.pool;
    served = await serveApi("routes", tmp, dbMod.db, async (fastify) => {
      const itemMod = (await import(pathToFileURL(join(tmp, "Item.routes.ts")).href)) as Record<string, (f: FastifyInstance) => Promise<void>>;
      const labelMod = (await import(pathToFileURL(join(tmp, "Label.routes.ts")).href)) as Record<string, (f: FastifyInstance) => Promise<void>>;
      await fastify.register(itemMod["itemRoutes"]!);
      await fastify.register(labelMod["labelRoutes"]!);
    });
  }, 240_000);

  afterAll(async () => {
    if (served) await served.close();
    if (pool) await pool.end();
    if (admin) await admin.end();
    if (mysqlContainer) await mysqlContainer.stop();
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }, 60_000);

  async function reseed(): Promise<void> {
    await admin!.query("TRUNCATE TABLE `items`");
    await admin!.query("TRUNCATE TABLE `labels`");
    for (const r of SEED.items) {
      await admin!.execute(
        "INSERT INTO `items` (`id`,`name`,`aisle`,`rank`,`note`,`grade`,`tier`) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [r.id, r.name, r.aisle, r.rank, r.note, r.grade, TIER[r.tier]],
      );
    }
    for (const r of SEED.labels) {
      await admin!.execute("INSERT INTO `labels` (`id`,`name`) VALUES (?, ?)", [r.id, r.name]);
    }
  }

  test("MySQL table genuinely defaults to case-insensitive collation (bare ORDER BY gives apple, Apricot, banana, Banana)", async () => {
    await reseed();
    const [rows] = await admin!.query<Array<mysql.RowDataPacket & { name: string }>>(
      "SELECT `name` FROM `items` ORDER BY `name` ASC, `id` ASC",
    );
    expect(rows.map((r) => r.name)).toEqual(["apple", "Apricot", "banana", "Banana"]);
  });

  for (const scenario of SCENARIOS) {
    test(scenario.name, async () => {
      await reseed();
      await runScenario(scenario, served!.baseUrl);
    }, { timeout: 60_000 });
  }
});
