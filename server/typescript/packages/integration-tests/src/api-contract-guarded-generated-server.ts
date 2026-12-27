// api-contract-guarded-generated-server.ts — boots the GENERATED routes and service artifacts
// of `fixtures/api-contract-conformance/guarded/` under `api.guard: required` (ADR-0066 Amendment 1)
// across all four TypeScript HTTP flavors: flat Fastify (`routes`), flat Hono (`routes-hono`),
// service Fastify (`service`), and service Hono (`service-hono`).

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Hono, type Context } from "hono";
import { runGen, defineConfig } from "@metaobjectsdev/codegen-ts";
import { entityFile, routesFile, routesFileHono } from "@metaobjectsdev/codegen-ts/generators";
import { apiGenerators, serveApi, type ApiLane } from "./api-lane.ts";
import type pg from "pg";
import type { OutputLayout } from "./output-layout.ts";
import { executeSql } from "./postgres-sql.ts";
import { pgPoolCloser } from "./pg-pool-close.ts";
import { applyNearestNaming, loadMetadataFile } from "./load-metadata.ts";

export type GuardedLane = ApiLane | "routes-hono";

export interface GuardedSeed {
  items: Array<{ id: number; name: string; category: string; priceCents: number }>;
  tags: Array<{ id: number; name: string }>;
  item_tags: Array<{ itemId: number; tagId: number }>;
  assets: Array<{ id: number; kind: string; title: string; pages: number | null; durationSec: number | null }>;
}

export interface GeneratedGuardedServerHandle {
  baseUrl: string;
  applySeed(seed: GuardedSeed): Promise<void>;
  close(): Promise<void>;
}

interface Actor {
  readonly name: string;
  readonly grants: readonly string[];
}

const actorFromHeaders = (header: (name: string) => string | undefined): Actor | undefined => {
  const name = header("x-actor");
  if (name === undefined || name === "") return undefined;
  const grants = header("x-grants");
  return { name, grants: grants !== undefined && grants !== "" ? grants.split(",").map((g) => g.trim()) : [] };
};

const policy = {
  allows: (permission: string, actor: Actor | undefined) => actor?.grants.includes(permission) ?? false,
};

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS "items" (
  "id" bigserial PRIMARY KEY,
  "name" varchar(80) NOT NULL,
  "category" varchar(40) NOT NULL,
  "priceCents" bigint NOT NULL
);
CREATE TABLE IF NOT EXISTS "tags" (
  "id" bigserial PRIMARY KEY,
  "name" varchar(40) NOT NULL
);
CREATE TABLE IF NOT EXISTS "item_tags" (
  "itemId" bigint NOT NULL REFERENCES "items"("id"),
  "tagId" bigint NOT NULL REFERENCES "tags"("id"),
  PRIMARY KEY ("itemId", "tagId")
);
CREATE TABLE IF NOT EXISTS "assets" (
  "id" bigserial PRIMARY KEY,
  "kind" varchar(40) NOT NULL,
  "title" varchar(80) NOT NULL,
  "pages" integer,
  "durationSec" integer
);
CREATE OR REPLACE VIEW "v_item_summary" AS
  SELECT "id", "name", "priceCents" FROM "items";
CREATE OR REPLACE VIEW "v_category_totals" AS
  SELECT "category", COUNT("id") AS "items", SUM("priceCents") AS "totalPriceCents"
  FROM "items" GROUP BY "category";
`;

function sqlStr(v: string): string {
  return `'${v.replace(/'/g, "''")}'`;
}

export async function startGeneratedGuardedServer(
  connectionUri: string,
  metaPath: string,
  configDir: string,
  outputLayout: OutputLayout = "flat",
  lane: GuardedLane = "routes",
): Promise<GeneratedGuardedServerHandle> {
  const here = dirname(fileURLToPath(import.meta.url));
  const genTmpRoot = join(here, "..", ".gen-tmp");
  mkdirSync(genTmpRoot, { recursive: true });
  const tmp = mkdtempSync(join(genTmpRoot, "api-contract-guarded-"));

  // `applyNearestNaming` loads `guarded/.metaobjects/config.json`:
  // naming.columns="literal", wire format, and api.guard="required".
  const root = applyNearestNaming(await loadMetadataFile(metaPath), configDir);
  const generators =
    lane === "routes-hono"
      ? [entityFile(), routesFileHono({ registerAll: true })]
      : apiGenerators(lane, [entityFile()], () => [routesFile({ registerAll: true })]);

  const lr = await runGen({
    config: defineConfig({
      outDir: tmp,
      extStyle: "none",
      outputLayout,
      dbImport: "./db",
      dialect: "postgres",
      apiPrefix: "/api",
      generators,
    }),
    metadata: root,
  });
  // `routesFileHono` warns by design about skipped TPH subtypes (BookAsset, VideoAsset).
  const unexpectedWarnings =
    lane === "routes-hono"
      ? lr.warnings.filter((w) => !w.includes("TPH subtype"))
      : lr.warnings;
  if (unexpectedWarnings.length > 0) {
    throw new Error(`codegen produced warnings: ${unexpectedWarnings.join("; ")}`);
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

  await executeSql(connectionUri, SCHEMA_SQL);
  const dbMod = (await import(pathToFileURL(join(tmp, "db.ts")).href)) as { pool: pg.Pool; db: unknown };
  const closePool = pgPoolCloser(dbMod.pool);

  let baseUrl: string;
  let closeServer: () => Promise<void>;

  if (lane === "routes-hono") {
    const app = new Hono();
    const indexMod = (await import(pathToFileURL(join(tmp, "routes.index.hono.ts")).href)) as {
      registerAllRoutes: (a: Hono, deps: { db: unknown; policy: typeof policy; getActor: (c: Context) => Actor | undefined }) => void;
    };
    const getActor = (c: Context) => actorFromHeaders((name) => c.req.header(name));
    indexMod.registerAllRoutes(app, { db: dbMod.db, policy, getActor });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch });
    baseUrl = `http://127.0.0.1:${server.port}`;
    closeServer = async () => { await server.stop(true); };
  } else {
    const served = await serveApi(
      lane,
      tmp,
      dbMod.db,
      async (fastify: FastifyInstance) => {
        const indexMod = (await import(pathToFileURL(join(tmp, "routes.index.ts")).href)) as {
          registerAllRoutes: (f: FastifyInstance, opts: { policy: typeof policy; getActor: (req: FastifyRequest) => Actor | undefined }) => Promise<void>;
        };
        const getActor = (req: FastifyRequest) =>
          actorFromHeaders((name) => {
            const v = req.headers[name];
            return typeof v === "string" ? v : undefined;
          });
        await indexMod.registerAllRoutes(fastify, { policy, getActor });
      },
      { deps: { policy }, actor: actorFromHeaders },
    );
    baseUrl = served.baseUrl;
    closeServer = served.close;
  }

  return {
    baseUrl,
    applySeed: async (seed: GuardedSeed) => {
      await executeSql(connectionUri, `TRUNCATE TABLE "item_tags", "items", "tags", "assets" RESTART IDENTITY CASCADE;`);
      for (const it of seed.items) {
        await executeSql(
          connectionUri,
          `INSERT INTO "items" ("id","name","category","priceCents") VALUES (${it.id}, ${sqlStr(it.name)}, ${sqlStr(it.category)}, ${it.priceCents});`,
        );
      }
      for (const t of seed.tags) {
        await executeSql(
          connectionUri,
          `INSERT INTO "tags" ("id","name") VALUES (${t.id}, ${sqlStr(t.name)});`,
        );
      }
      for (const link of seed.item_tags) {
        await executeSql(
          connectionUri,
          `INSERT INTO "item_tags" ("itemId","tagId") VALUES (${link.itemId}, ${link.tagId});`,
        );
      }
      for (const a of seed.assets) {
        await executeSql(
          connectionUri,
          `INSERT INTO "assets" ("id","kind","title","pages","durationSec") VALUES (${a.id}, ${sqlStr(a.kind)}, ${sqlStr(a.title)}, ${a.pages ?? "NULL"}, ${a.durationSec ?? "NULL"});`,
        );
      }
      await executeSql(
        connectionUri,
        `SELECT setval(pg_get_serial_sequence('items','id'), COALESCE((SELECT MAX("id") FROM "items"), 1));
         SELECT setval(pg_get_serial_sequence('tags','id'), COALESCE((SELECT MAX("id") FROM "tags"), 1));
         SELECT setval(pg_get_serial_sequence('assets','id'), COALESCE((SELECT MAX("id") FROM "assets"), 1));`,
      );
    },
    close: async () => {
      await closeServer();
      await closePool();
      rmSync(tmp, { recursive: true, force: true });
    },
  };
}
