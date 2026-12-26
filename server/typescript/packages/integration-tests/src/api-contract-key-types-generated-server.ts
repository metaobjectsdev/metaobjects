// api-contract-key-types-generated-server.ts — boots the GENERATED Ticket routes (the
// deployed artifact) over HTTP and drives them against the key-types corpus.
//
// Same shape as api-contract-secret-fields-generated-server.ts: runGen over the corpus meta into
// a temp dir, provision the table the emitted Drizzle binding reads, mount the EMITTED routes.

import type { FastifyInstance } from "fastify";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runGen, defineConfig } from "@metaobjectsdev/codegen-ts";
import { indexEmitted, type OutputLayout } from "./output-layout.ts";
import { entityFile, routesFile } from "@metaobjectsdev/codegen-ts/generators";
import { apiGenerators, serveApi, type ApiLane } from "./api-lane.ts";
import type pg from "pg";
import { executeSql } from "./postgres-sql.ts";
import { pgPoolCloser } from "./pg-pool-close.ts";
import { DEFAULT_PHYSICAL_NAMING } from "@metaobjectsdev/metadata";
import { loadMetadataFile } from "./load-metadata.ts";

export interface KeyTypesSeed {
  devices: Array<{ id: string; label: string }>;
  countries: Array<{ code: string; name: string }>;
  levels: Array<{ rank: number; title: string }>;
}

export interface GeneratedKeyTypesServerHandle {
  baseUrl: string;
  applySeed(seed: KeyTypesSeed): Promise<void>;
  close(): Promise<void>;
}

export async function startGeneratedKeyTypesServer(
  connectionUri: string,
  metaPath: string,
  outputLayout: OutputLayout = "flat",
  lane: ApiLane = "routes",
): Promise<GeneratedKeyTypesServerHandle> {
  const here = dirname(fileURLToPath(import.meta.url));
  const genTmpRoot = join(here, "..", ".gen-tmp");
  mkdirSync(genTmpRoot, { recursive: true });
  const tmp = mkdtempSync(join(genTmpRoot, "api-contract-key-types-"));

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
      generators: apiGenerators(lane, [entityFile()], () => [routesFile()]),
    }),
    metadata: root,
  });
  const emitted = indexEmitted(tmp, lr.files, outputLayout);
  if (lr.warnings.length > 0) {
    throw new Error(`codegen produced warnings: ${lr.warnings.join("; ")}`);
  }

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
    `CREATE TABLE IF NOT EXISTS "devices" ("id" uuid PRIMARY KEY, "label" varchar(100) NOT NULL);
     CREATE TABLE IF NOT EXISTS "countries" ("code" varchar(3) PRIMARY KEY, "name" varchar(100) NOT NULL);
     CREATE TABLE IF NOT EXISTS "levels" ("rank" integer PRIMARY KEY, "title" varchar(100) NOT NULL);`,
  );

  const dbMod = (await import(pathToFileURL(join(tmp, "db.ts")).href)) as { pool: pg.Pool; db: unknown };
  const closePool = pgPoolCloser(dbMod.pool);

  const served = await serveApi(lane, tmp, dbMod.db, async (fastify) => {
    for (const [file, fn] of [["Device", "deviceRoutes"], ["Country", "countryRoutes"], ["Level", "levelRoutes"]] as const) {
      const mod = (await import(pathToFileURL(emitted.locate(`${file}.routes.ts`)).href)) as Record<
        string,
        (f: FastifyInstance) => Promise<void>
      >;
      await fastify.register(mod[fn]!);
    }
  });
  const baseUrl = served.baseUrl;

  return {
    baseUrl,
    applySeed: async (seed: KeyTypesSeed) => {
      await executeSql(connectionUri, `TRUNCATE TABLE "devices", "countries", "levels";`);
      for (const r of seed.devices)
        await executeSql(connectionUri, `INSERT INTO "devices" ("id","label") VALUES (${str(r.id)}, ${str(r.label)})`);
      for (const r of seed.countries)
        await executeSql(connectionUri, `INSERT INTO "countries" ("code","name") VALUES (${str(r.code)}, ${str(r.name)})`);
      for (const r of seed.levels)
        await executeSql(connectionUri, `INSERT INTO "levels" ("rank","title") VALUES (${r.rank}, ${str(r.title)})`);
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
