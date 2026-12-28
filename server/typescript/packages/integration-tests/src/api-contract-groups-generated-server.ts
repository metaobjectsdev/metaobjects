// api-contract-groups-generated-server.ts — boots the GENERATED routes of the shared
// `fixtures/api-contract-conformance/groups/` model over HTTP against Postgres.

import type { FastifyInstance } from "fastify";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runGen, defineConfig } from "@metaobjectsdev/codegen-ts";
import { indexEmitted, type OutputLayout } from "./output-layout.ts";
import { entityFile, routesFile } from "@metaobjectsdev/codegen-ts/generators";
import pg from "pg";
import { pgPoolCloser } from "./pg-pool-close.ts";
import { executeSql } from "./postgres-sql.ts";
import { DEFAULT_PHYSICAL_NAMING } from "@metaobjectsdev/metadata";
import { generateGroupsApiSchemaSql } from "./gen-api-contract-groups-schema.ts";
import { loadMetadataFile } from "./load-metadata.ts";
import { apiGenerators, serveApi, type ApiLane } from "./api-lane.ts";

export interface GroupsSeed {
  categories: Array<{ id: number; name: string }>;
  contacts: Array<{ id: number; name: string; email: string; note?: string | null; internalCode?: string | null }>;
  articles: Array<{ id: number; categoryId: number; title: string; tag?: string | null; internalFlag?: string | null; internalNote?: string | null }>;
  plain_notes: Array<{ id: number; title: string; body?: string | null }>;
}

export interface GeneratedGroupsServerHandle {
  baseUrl: string;
  applySeed(seed: GroupsSeed): Promise<void>;
  close(): Promise<void>;
}

export async function startGeneratedGroupsServer(
  connectionUri: string,
  metaPath: string,
  outputLayout: OutputLayout = "flat",
  lane: ApiLane = "routes",
): Promise<GeneratedGroupsServerHandle> {
  const here = dirname(fileURLToPath(import.meta.url));
  const genTmpRoot = join(here, "..", ".gen-tmp");
  mkdirSync(genTmpRoot, { recursive: true });
  const tmp = mkdtempSync(join(genTmpRoot, "api-contract-groups-"));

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
  const dbModule = `
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { bigintAsNumberTypes } from ${JSON.stringify(bigintTypesImport)};
export const pool = new pg.Pool({ connectionString: ${JSON.stringify(connectionUri)}, types: bigintAsNumberTypes });
export const db = drizzle(pool);
`;
  writeFileSync(join(tmp, "db.ts"), dbModule, "utf8");

  await executeSql(connectionUri, await generateGroupsApiSchemaSql(root));

  const dbMod = (await import(pathToFileURL(join(tmp, "db.ts")).href)) as { pool: pg.Pool; db: unknown };
  const closePool = pgPoolCloser(dbMod.pool);
  const served = await serveApi(lane, tmp, dbMod.db, async (fastify) => {
    const plugins = [
      ["Category", "categoryRoutes"],
      ["Contact", "contactRoutes"],
      ["Article", "articleRoutes"],
      ["ArticleListing", "articleListingRoutes"],
      ["PlainNote", "plainNoteRoutes"],
    ] as const;
    for (const [file, plugin] of plugins) {
      const mod = (await import(pathToFileURL(emitted.locate(`${file}.routes.ts`)).href)) as Record<
        string, (f: FastifyInstance) => Promise<void>
      >;
      await fastify.register(mod[plugin]!);
    }
  });
  const baseUrl = served.baseUrl;

  return {
    baseUrl,
    applySeed: async (seed: GroupsSeed) => {
      await seedGroups(connectionUri, seed);
    },
    close: async () => {
      await served.close();
      await closePool();
      rmSync(tmp, { recursive: true, force: true });
    },
  };
}

export async function seedGroups(connectionUri: string, seed: GroupsSeed): Promise<void> {
  for (const c of seed.categories) {
    await executeSql(connectionUri, `INSERT INTO "categories" ("id","name") VALUES (${c.id}, ${sqlVal(c.name)})`);
  }
  for (const c of seed.contacts) {
    await executeSql(
      connectionUri,
      `INSERT INTO "contacts" ("id","name","email","note","internal_code") VALUES (${c.id}, ${sqlVal(c.name)}, ${sqlVal(c.email)}, ${sqlVal(c.note)}, ${sqlVal(c.internalCode)})`,
    );
  }
  for (const a of seed.articles) {
    await executeSql(
      connectionUri,
      `INSERT INTO "articles" ("id","category_id","title","tag","internal_flag","internal_note") VALUES (${a.id}, ${a.categoryId}, ${sqlVal(a.title)}, ${sqlVal(a.tag)}, ${sqlVal(a.internalFlag)}, ${sqlVal(a.internalNote)})`,
    );
  }
  for (const p of seed.plain_notes) {
    await executeSql(
      connectionUri,
      `INSERT INTO "plain_notes" ("id","title","body") VALUES (${p.id}, ${sqlVal(p.title)}, ${sqlVal(p.body)})`,
    );
  }
  for (const table of ["categories", "contacts", "articles", "plain_notes"]) {
    await executeSql(
      connectionUri,
      `SELECT setval(pg_get_serial_sequence('${table}', 'id'), (SELECT MAX("id") FROM "${table}"))`,
    );
  }
}

function sqlVal(v: string | null | undefined): string {
  if (v === null || v === undefined) return "NULL";
  return `'${v.replace(/'/g, "''")}'`;
}
