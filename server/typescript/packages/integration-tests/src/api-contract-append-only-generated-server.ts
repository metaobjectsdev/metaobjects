// api-contract-append-only-generated-server.ts — boots the GENERATED service for
// `fixtures/api-contract-conformance/append-only/` behind its emitted Fastify or Hono transport.

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runGen, defineConfig } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import { apiGenerators, serveApi, type ApiLane } from "./api-lane.ts";
import { DEFAULT_PHYSICAL_NAMING } from "@metaobjectsdev/metadata";
import type pg from "pg";
import type { OutputLayout } from "./output-layout.ts";
import { pgPoolCloser } from "./pg-pool-close.ts";
import { executeSql } from "./postgres-sql.ts";
import { loadMetadataFile } from "./load-metadata.ts";

export interface AppendOnlySeed {
  audit_entries: Array<{ id: number; actor: string; message: string }>;
  inherited_entries: Array<{ id: number; origin: string; detail: string }>;
  notes: Array<{ id: number; body: string }>;
}

export interface GeneratedAppendOnlyServerHandle {
  baseUrl: string;
  applySeed(seed: AppendOnlySeed): Promise<void>;
  close(): Promise<void>;
}

export async function startGeneratedAppendOnlyServer(
  connectionUri: string,
  metaPath: string,
  outputLayout: OutputLayout = "flat",
  lane: Exclude<ApiLane, "routes"> = "service",
): Promise<GeneratedAppendOnlyServerHandle> {
  const here = dirname(fileURLToPath(import.meta.url));
  const genTmpRoot = join(here, "..", ".gen-tmp");
  mkdirSync(genTmpRoot, { recursive: true });
  const tmp = mkdtempSync(join(genTmpRoot, "api-contract-append-only-"));

  const root = await loadMetadataFile(metaPath);
  root.physicalNaming = DEFAULT_PHYSICAL_NAMING;
  const lr = await runGen({
    config: defineConfig({
      outDir: tmp,
      extStyle: "none",
      outputLayout,
      dbImport: "./db",
      dialect: "postgres",
      apiPrefix: "/api",
      generators: apiGenerators(lane, [entityFile()], () => []),
    }),
    metadata: root,
  });
  if (lr.warnings.length > 0) throw new Error(`codegen produced warnings: ${lr.warnings.join("; ")}`);

  const bigintTypesImport = pathToFileURL(join(here, "pg-bigint-number-types.ts")).href;
  writeFileSync(
    join(tmp, "db.ts"),
    `
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { bigintAsNumberTypes } from ${JSON.stringify(bigintTypesImport)};
export const pool = new pg.Pool({ connectionString: ${JSON.stringify(connectionUri)}, types: bigintAsNumberTypes });
export const db = drizzle(pool);
`,
    "utf8",
  );

  await executeSql(
    connectionUri,
    `CREATE TABLE IF NOT EXISTS "audit_entries" (
       "id" bigserial PRIMARY KEY,
       "actor" varchar(80) NOT NULL,
       "message" varchar(200) NOT NULL
     );
     CREATE TABLE IF NOT EXISTS "inherited_entries" (
       "id" bigserial PRIMARY KEY,
       "origin" varchar(60) NOT NULL,
       "detail" varchar(200) NOT NULL
     );
     CREATE TABLE IF NOT EXISTS "notes" (
       "id" bigserial PRIMARY KEY,
       "body" varchar(200) NOT NULL
     );`,
  );

  const dbMod = (await import(pathToFileURL(join(tmp, "db.ts")).href)) as { pool: pg.Pool; db: unknown };
  const closePool = pgPoolCloser(dbMod.pool);
  const served = await serveApi(lane, tmp, dbMod.db, async () => {
    throw new Error("the append-only corpus runs on the service lanes only");
  });

  return {
    baseUrl: served.baseUrl,
    applySeed: async (seed: AppendOnlySeed) => {
      await executeSql(connectionUri, `TRUNCATE TABLE "audit_entries", "inherited_entries", "notes" RESTART IDENTITY;`);
      for (const r of seed.audit_entries) {
        await executeSql(connectionUri, `INSERT INTO "audit_entries" ("id","actor","message") VALUES (${r.id}, ${str(r.actor)}, ${str(r.message)})`);
      }
      for (const r of seed.inherited_entries) {
        await executeSql(connectionUri, `INSERT INTO "inherited_entries" ("id","origin","detail") VALUES (${r.id}, ${str(r.origin)}, ${str(r.detail)})`);
      }
      for (const r of seed.notes) {
        await executeSql(connectionUri, `INSERT INTO "notes" ("id","body") VALUES (${r.id}, ${str(r.body)})`);
      }
      await executeSql(connectionUri, `SELECT setval(pg_get_serial_sequence('audit_entries','id'), (SELECT MAX("id") FROM "audit_entries"));`);
      await executeSql(connectionUri, `SELECT setval(pg_get_serial_sequence('inherited_entries','id'), (SELECT MAX("id") FROM "inherited_entries"));`);
      await executeSql(connectionUri, `SELECT setval(pg_get_serial_sequence('notes','id'), (SELECT MAX("id") FROM "notes"));`);
    },
    close: async () => {
      await served.close();
      await closePool();
      rmSync(tmp, { recursive: true, force: true });
    },
  };
}

function str(v: string): string {
  return `'${v.replace(/'/g, "''")}'`;
}
