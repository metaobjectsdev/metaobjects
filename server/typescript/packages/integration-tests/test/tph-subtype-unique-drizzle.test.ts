// Real-database parity proof: for one sample TPH model, the subtype unique rules
// declared in the generated Drizzle table equal the ones `meta migrate` creates
// on BOTH real Postgres 16 and real SQLite.
//
// For each database engine:
//   1. Provision database A from `meta migrate` (`buildExpectedSchema` + `diff` + `emit`).
//   2. Generate the Drizzle table via `runGen` (`entityFile()`), import it, and read every
//      index through Drizzle's own `getTableConfig`.
//   3. Provision database B with the same base table (no indexes) plus CREATE [UNIQUE] INDEX
//      statements built directly from Drizzle's `getTableConfig(table).indexes` (name, unique,
//      columns in order or SQL expr, WHERE predicate, method).
//   4. Introspect both real databases with `@metaobjectsdev/migrate-ts` and diff them:
//      `diff({ expected: actualA, actual: actualB, dialect, exprCanonProbe })` reports ZERO changes!
//   5. Prove live enforcement on both databases: duplicate subtype rows are rejected with a
//      unique constraint violation while duplicate sibling rows succeed.

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { Kysely, PostgresDialect } from "kysely";
import { LibsqlDialect } from "@libsql/kysely-libsql";
import { is, SQL, StringChunk } from "drizzle-orm";
import { getTableConfig as getPgTableConfig } from "drizzle-orm/pg-core";
import { getTableConfig as getSqliteTableConfig } from "drizzle-orm/sqlite-core";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import {
  buildExpectedSchema,
  diff,
  emit,
  introspectPostgres,
  introspectSqlite,
  postgresExprCanonProbe,
} from "@metaobjectsdev/migrate-ts";
import { defineConfig, runGen } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import { pgPoolCloser } from "../src/pg-pool-close.ts";
import { startPostgres } from "../src/postgres-container.ts";
import { executeSql } from "../src/postgres-sql.ts";

const SAMPLE_MODEL = JSON.stringify({
  "metadata.root": {
    package: "fleet",
    children: [
      {
        "object.entity": {
          name: "Vehicle",
          "@discriminator": "kind",
          children: [
            { "source.rdb": { "@table": "vehicles" } },
            { "field.long": { name: "id" } },
            {
              "field.enum": {
                name: "kind",
                "@values": ["FreightTruck", "HeavyRig", "PassengerVan"],
                "@required": true,
              },
            },
            { "field.string": { name: "plateNumber", "@column": "reg_plate" } },
            { "field.string": { name: "fleetTag" } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
            { "identity.secondary": { name: "vehicleByFleetTag", "@fields": ["fleetTag"] } },
          ],
        },
      },
      {
        "object.entity": {
          name: "CommercialVehicle",
          extends: "Vehicle",
          abstract: true,
          children: [
            { "field.string": { name: "permitCode", "@unique": true } },
            { "field.string": { name: "depotCode" } },
            {
              "identity.secondary": {
                name: "commercialByDepotPlate",
                "@fields": ["depotCode", "plateNumber"],
              },
            },
          ],
        },
      },
      {
        "object.entity": {
          name: "FreightTruck",
          extends: "CommercialVehicle",
          "@discriminatorValue": "FreightTruck",
          children: [
            { "field.string": { name: "dispatchCode" } },
            { "field.string": { name: "usdotCode" } },
            { "identity.secondary": { name: "truckByDispatch", "@fields": ["dispatchCode"] } },
            { "identity.secondary": { name: "truckUsdotNorm", "@expr": "coalesce(usdot_code, '')" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "HeavyRig",
          extends: "FreightTruck",
          "@discriminatorValue": "HeavyRig",
          children: [
            { "field.string": { name: "axleCert", "@unique": true } },
          ],
        },
      },
      {
        "object.entity": {
          name: "PassengerVan",
          extends: "Vehicle",
          "@discriminatorValue": "PassengerVan",
          children: [
            { "field.string": { name: "dispatchCode" } },
          ],
        },
      },
    ],
  },
});

function sqlToText(value: SQL | undefined): string | undefined {
  if (value === undefined) return undefined;
  return value.queryChunks
    .map((chunk) => (chunk instanceof StringChunk ? chunk.value.join("") : String(chunk)))
    .join("");
}

function quoteIdent(id: string): string {
  return `"${id.replace(/"/g, '""')}"`;
}

/** Build CREATE [UNIQUE] INDEX statements directly from Drizzle's own getTableConfig(). */
function indexDdlFromDrizzleTable(table: unknown, dialect: "postgres" | "sqlite"): string[] {
  const cfg =
    dialect === "postgres"
      ? getPgTableConfig(table as Parameters<typeof getPgTableConfig>[0])
      : getSqliteTableConfig(table as Parameters<typeof getSqliteTableConfig>[0]);
  return cfg.indexes.map((idx) => {
    const uniqueKw = idx.config.unique ? "UNIQUE " : "";
    const method =
      dialect === "postgres" && "method" in idx.config && typeof idx.config.method === "string" && idx.config.method !== "btree"
        ? ` USING ${idx.config.method}`
        : "";
    const keyList = idx.config.columns
      .map((col) => {
        if (is(col, SQL)) return `(${sqlToText(col) ?? ""})`;
        const name = (col as { name: string }).name;
        return quoteIdent(name);
      })
      .join(", ");
    const whereText = sqlToText(idx.config.where);
    const whereClause = whereText !== undefined ? ` WHERE (${whereText})` : "";
    return `CREATE ${uniqueKw}INDEX ${quoteIdent(idx.config.name ?? "")} ON ${quoteIdent(cfg.name)}${method} (${keyList})${whereClause};`;
  });
}

async function loadSample(): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader().load([
    new InMemoryStringSource(SAMPLE_MODEL, { id: "fleet.json" }),
  ]);
  expect(errors).toEqual([]);
  return root;
}

async function generateVehicleTable(root: MetaRoot, dialect: "postgres" | "sqlite"): Promise<{ dir: string; table: unknown }> {
  const here = dirname(fileURLToPath(import.meta.url));
  const genTmpRoot = join(here, "..", ".gen-tmp");
  mkdirSync(genTmpRoot, { recursive: true });
  const dir = mkdtempSync(join(genTmpRoot, `tph-uq-db-${dialect}-`));
  await runGen({
    config: defineConfig({
      outDir: dir,
      dialect,
      extStyle: "none",
      outputLayout: "flat",
      dbImport: "./db",
      generators: [entityFile()],
    }),
    metadata: root,
  });
  const mod = (await import(pathToFileURL(join(dir, "Vehicle.ts")).href)) as Record<string, unknown>;
  return { dir, table: mod.vehicles };
}

describe("TPH subtype unique rules: Drizzle table == meta migrate on real databases", () => {
  test("SQLite: Drizzle table indexes produce the exact same real DB schema and enforcement as meta migrate", async () => {
    const root = await loadSample();
    const expected = buildExpectedSchema(root, { dialect: "sqlite" });
    const fullPlan = await diff({ expected, actual: { tables: [], views: [] }, dialect: "sqlite" });
    const fullDdl = emit(fullPlan.changes, { dialect: "sqlite" });

    // Table-only snapshot (no indexes) so DB B proves the indexes come solely from Drizzle.
    const tableOnly = {
      ...expected,
      tables: expected.tables.map((t) => ({ ...t, indexes: [] })),
    };
    const basePlan = await diff({ expected: tableOnly, actual: { tables: [], views: [] }, dialect: "sqlite" });
    const baseDdl = emit(basePlan.changes, { dialect: "sqlite" });

    const { dir, table } = await generateVehicleTable(root, "sqlite");
    const drizzleIndexSql = indexDdlFromDrizzleTable(table, "sqlite");

    const dbAPath = join(dir, "migrate.db");
    const dbBPath = join(dir, "drizzle.db");
    const dbA = new Kysely<any>({ dialect: new LibsqlDialect({ url: `file:${dbAPath}` }) });
    const dbB = new Kysely<any>({ dialect: new LibsqlDialect({ url: `file:${dbBPath}` }) });
    try {
      const execBatch = async (db: Kysely<any>, sqlText: string) => {
        for (const stmt of sqlText.split(";").map((s) => s.trim()).filter(Boolean)) {
          await db.executeQuery({ sql: stmt, parameters: [], query: { kind: "SelectQueryNode" } as any });
        }
      };
      await execBatch(dbA, fullDdl.up);
      await execBatch(dbB, baseDdl.up);
      for (const stmt of drizzleIndexSql) await execBatch(dbB, stmt);

      const actualA = await introspectSqlite(dbA);
      const actualB = await introspectSqlite(dbB);

      // Zero diff between meta migrate's live DB and the Drizzle-derived live DB!
      const abDiff = await diff({ expected: actualA, actual: actualB, dialect: "sqlite" });
      expect(abDiff.changes).toEqual([]);
      const expectedVsB = await diff({ expected, actual: actualB, dialect: "sqlite" });
      expect(expectedVsB.changes).toEqual([]);

      // Live enforcement on both DBs: duplicate FreightTruck/HeavyRig rejected, PassengerVan allowed.
      for (const db of [dbA, dbB]) {
        await execBatch(
          db,
          `INSERT INTO vehicles (id, kind, reg_plate, fleet_tag, permit_code, depot_code, dispatch_code, usdot_code)
           VALUES (1, 'FreightTruck', 'PLT-1', 'T1', 'PRM-1', 'DEP-1', 'DISP-1', 'USDOT-1')`,
        );
        // HeavyRig inherits FreightTruck & CommercialVehicle unique rules: same permit_code fails.
        await expect(
          execBatch(
            db,
            `INSERT INTO vehicles (id, kind, reg_plate, fleet_tag, permit_code, depot_code, dispatch_code, usdot_code)
             VALUES (2, 'HeavyRig', 'PLT-2', 'T2', 'PRM-1', 'DEP-2', 'DISP-2', 'USDOT-2')`,
          ),
        ).rejects.toThrow(/UNIQUE/i);
        // Duplicate FreightTruck with NULL usdot_code hits coalesced expression unique index.
        await execBatch(
          db,
          `INSERT INTO vehicles (id, kind, reg_plate, fleet_tag, permit_code, depot_code, dispatch_code, usdot_code)
           VALUES (3, 'FreightTruck', 'PLT-3', 'T3', 'PRM-3', 'DEP-3', 'DISP-3', NULL)`,
        );
        await expect(
          execBatch(
            db,
            `INSERT INTO vehicles (id, kind, reg_plate, fleet_tag, permit_code, depot_code, dispatch_code, usdot_code)
             VALUES (4, 'FreightTruck', 'PLT-4', 'T4', 'PRM-4', 'DEP-4', 'DISP-4', NULL)`,
          ),
        ).rejects.toThrow(/UNIQUE/i);
        // PassengerVan rows are NOT bound by FreightTruck / CommercialVehicle rules.
        await execBatch(
          db,
          `INSERT INTO vehicles (id, kind, reg_plate, fleet_tag, dispatch_code)
           VALUES (5, 'PassengerVan', 'PLT-1', 'T5', 'DISP-1')`,
        );
        await execBatch(
          db,
          `INSERT INTO vehicles (id, kind, reg_plate, fleet_tag, dispatch_code)
           VALUES (6, 'PassengerVan', 'PLT-1', 'T6', 'DISP-1')`,
        );
      }
    } finally {
      await dbA.destroy();
      await dbB.destroy();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("Postgres: Drizzle table indexes produce the exact same real DB schema and enforcement as meta migrate", async () => {
    const root = await loadSample();
    const expected = buildExpectedSchema(root, { dialect: "postgres" });
    const fullPlan = await diff({ expected, actual: { tables: [], views: [] }, dialect: "postgres" });
    const fullDdl = emit(fullPlan.changes, { dialect: "postgres" });

    const tableOnly = {
      ...expected,
      tables: expected.tables.map((t) => ({ ...t, indexes: [] })),
    };
    const basePlan = await diff({ expected: tableOnly, actual: { tables: [], views: [] }, dialect: "postgres" });
    const baseDdl = emit(basePlan.changes, { dialect: "postgres" });

    const { dir, table } = await generateVehicleTable(root, "postgres");
    const drizzleIndexSql = indexDdlFromDrizzleTable(table, "postgres");

    const pgContainer = await startPostgres();
    const admin = new pg.Client({ connectionString: pgContainer.connectionUri });
    await admin.connect();
    const dbMigrateName = "tph_uq_migrate";
    const dbDrizzleName = "tph_uq_drizzle";
    await admin.query(`CREATE DATABASE "${dbMigrateName}"`);
    await admin.query(`CREATE DATABASE "${dbDrizzleName}"`);
    const urlFor = (dbName: string): string => {
      const u = new URL(pgContainer.connectionUri);
      u.pathname = `/${dbName}`;
      return u.toString();
    };
    const uriA = urlFor(dbMigrateName);
    const uriB = urlFor(dbDrizzleName);
    const poolA = new pg.Pool({ connectionString: uriA });
    const poolB = new pg.Pool({ connectionString: uriB });
    const dbA = new Kysely<any>({ dialect: new PostgresDialect({ pool: poolA }) });
    const dbB = new Kysely<any>({ dialect: new PostgresDialect({ pool: poolB }) });
    // The forced drops below must not meet a connection that is still closing (57P01).
    const closeA = pgPoolCloser(poolA, () => dbA.destroy());
    const closeB = pgPoolCloser(poolB, () => dbB.destroy());
    try {
      await executeSql(uriA, fullDdl.up);
      await executeSql(uriB, [baseDdl.up, ...drizzleIndexSql].join("\n"));

      const actualA = await introspectPostgres(dbA);
      const actualB = await introspectPostgres(dbB);

      const probeA = postgresExprCanonProbe(dbA);
      const probeB = postgresExprCanonProbe(dbB);
      const abDiff = await diff({ expected: actualA, actual: actualB, dialect: "postgres", exprCanonProbe: probeA });
      expect(abDiff.changes).toEqual([]);
      const expectedVsB = await diff({ expected, actual: actualB, dialect: "postgres", exprCanonProbe: probeB });
      expect(expectedVsB.changes).toEqual([]);

      // Live enforcement on both real Postgres databases.
      for (const uri of [uriA, uriB]) {
        await executeSql(
          uri,
          `INSERT INTO vehicles (id, kind, reg_plate, fleet_tag, permit_code, depot_code, dispatch_code, usdot_code)
           VALUES (1, 'FreightTruck', 'PLT-1', 'T1', 'PRM-1', 'DEP-1', 'DISP-1', 'USDOT-1')`,
        );
        await expect(
          executeSql(
            uri,
            `INSERT INTO vehicles (id, kind, reg_plate, fleet_tag, permit_code, depot_code, dispatch_code, usdot_code)
             VALUES (2, 'HeavyRig', 'PLT-2', 'T2', 'PRM-1', 'DEP-2', 'DISP-2', 'USDOT-2')`,
          ),
        ).rejects.toThrow(/duplicate key|unique/i);
        await executeSql(
          uri,
          `INSERT INTO vehicles (id, kind, reg_plate, fleet_tag, permit_code, depot_code, dispatch_code, usdot_code)
           VALUES (3, 'FreightTruck', 'PLT-3', 'T3', 'PRM-3', 'DEP-3', 'DISP-3', NULL)`,
        );
        await expect(
          executeSql(
            uri,
            `INSERT INTO vehicles (id, kind, reg_plate, fleet_tag, permit_code, depot_code, dispatch_code, usdot_code)
             VALUES (4, 'FreightTruck', 'PLT-4', 'T4', 'PRM-4', 'DEP-4', 'DISP-4', NULL)`,
          ),
        ).rejects.toThrow(/duplicate key|unique/i);
        await executeSql(
          uri,
          `INSERT INTO vehicles (id, kind, reg_plate, fleet_tag, dispatch_code)
           VALUES (5, 'PassengerVan', 'PLT-1', 'T5', 'DISP-1')`,
        );
        await executeSql(
          uri,
          `INSERT INTO vehicles (id, kind, reg_plate, fleet_tag, dispatch_code)
           VALUES (6, 'PassengerVan', 'PLT-1', 'T6', 'DISP-1')`,
        );
      }
    } finally {
      await closeA();
      await closeB();
      await admin.query(`DROP DATABASE IF EXISTS "${dbMigrateName}" WITH (FORCE)`);
      await admin.query(`DROP DATABASE IF EXISTS "${dbDrizzleName}" WITH (FORCE)`);
      await admin.end();
      await pgContainer.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
