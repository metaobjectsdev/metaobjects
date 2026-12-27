// api-contract-extended-generated-server.ts — boots the GENERATED routes of an entity (Order)
// and of the entity that extends it (OrderListing) over HTTP, on one database.
//
// OrderListing adds only a read-only view and one field joined from Customer. It declares no
// table: its writes go through Order's, its reads through `v_order_listing`. The database is
// provisioned by the real migration, so this lane also proves the migration makes one table and
// one view for the pair.

import type { FastifyInstance } from "fastify";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runGen, defineConfig } from "@metaobjectsdev/codegen-ts";
import { indexEmitted, type OutputLayout } from "./output-layout.ts";
import { entityFile, routesFile } from "@metaobjectsdev/codegen-ts/generators";
import pg from "pg";
import { executeSql } from "./postgres-sql.ts";
import { pgPoolCloser } from "./pg-pool-close.ts";
import { DEFAULT_PHYSICAL_NAMING } from "@metaobjectsdev/metadata";
import { generateExtendedApiSchemaSql } from "./gen-api-contract-extended-schema.ts";
import { loadMetadataFile } from "./load-metadata.ts";
import { apiGenerators, serveApi, type ApiLane } from "./api-lane.ts";

export interface ExtendedSeed {
  customers: Array<{ id: number; name: string }>;
  orders: Array<{ id: number; customerId: number; note: string }>;
}

export interface GeneratedExtendedServerHandle {
  baseUrl: string;
  applySeed(seed: ExtendedSeed): Promise<void>;
  close(): Promise<void>;
}

export async function startGeneratedExtendedServer(
  connectionUri: string,
  metaPath: string,
  outputLayout: OutputLayout = "flat",
  lane: ApiLane = "routes",
): Promise<GeneratedExtendedServerHandle> {
  const here = dirname(fileURLToPath(import.meta.url));
  const genTmpRoot = join(here, "..", ".gen-tmp");
  mkdirSync(genTmpRoot, { recursive: true });
  const tmp = mkdtempSync(join(genTmpRoot, "api-contract-extended-"));

  // 1. Emit the real artifacts for the extended model.
  const root = await loadMetadataFile(metaPath);
  // The generated Drizzle tables' default spelling (snake_case), not the corpus's literal-column
  // naming: the migration below reads the same root, so the two agree (ADR-0058).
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

  // 2. db module the emitted routes import (`import { db } from "./db"`).
  const bigintTypesImport = pathToFileURL(join(here, "pg-bigint-number-types.ts")).href;
  const dbModule = `
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { bigintAsNumberTypes } from ${JSON.stringify(bigintTypesImport)};
export const pool = new pg.Pool({ connectionString: ${JSON.stringify(connectionUri)}, types: bigintAsNumberTypes });
export const db = drizzle(pool);
`;
  writeFileSync(join(tmp, "db.ts"), dbModule, "utf8");

  // 3. Provision the database with the migration `meta migrate` writes for this model: the pair
  //    must come out as one `orders` table and one `v_order_listing` view.
  await executeSql(connectionUri, await generateExtendedApiSchemaSql(root));

  // 4. Import the EMITTED API unmodified and mount it: both objects' routes, or the service behind
  //    its transport.
  const dbMod = (await import(pathToFileURL(join(tmp, "db.ts")).href)) as { pool: pg.Pool; db: unknown };
  const closePool = pgPoolCloser(dbMod.pool);
  const served = await serveApi(lane, tmp, dbMod.db, async (fastify) => {
    for (const [file, plugin] of [["Order", "orderRoutes"], ["OrderListing", "orderListingRoutes"]] as const) {
      const mod = (await import(pathToFileURL(emitted.locate(`${file}.routes.ts`)).href)) as Record<
        string, (f: FastifyInstance) => Promise<void>
      >;
      await fastify.register(mod[plugin]!);
    }
  });
  const baseUrl = served.baseUrl;

  return {
    baseUrl,
    applySeed: async (seed: ExtendedSeed) => {
      await seedExtended(connectionUri, seed);
    },
    close: async () => {
      await served.close();
      await closePool();
      rmSync(tmp, { recursive: true, force: true });
    },
  };
}

/** Insert the corpus seed into the base tables and move the id sequences past it. The added
 *  customerName is never seeded: the view produces it on read. */
export async function seedExtended(connectionUri: string, seed: ExtendedSeed): Promise<void> {
  for (const c of seed.customers)
    await executeSql(connectionUri, `INSERT INTO "customers" ("id","name") VALUES (${c.id}, ${str(c.name)})`);
  for (const o of seed.orders)
    await executeSql(connectionUri, `INSERT INTO "orders" ("id","customer_id","note") VALUES (${o.id}, ${o.customerId}, ${str(o.note)})`);
  for (const table of ["customers", "orders"])
    await executeSql(connectionUri, `SELECT setval(pg_get_serial_sequence('${table}', 'id'), (SELECT MAX("id") FROM "${table}"))`);
}

function str(v: string): string {
  return `'${v.replace(/'/g, "''")}'`;
}
