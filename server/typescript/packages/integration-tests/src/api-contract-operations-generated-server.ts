// api-contract-operations-generated-server.ts — boots the GENERATED service of the operations
// corpus (declared operations of one `api.operational`, ADR-0066 §1; ADR-0067 layers 4 and 5)
// behind its emitted Fastify or Hono transport, and drives it against
// `fixtures/api-contract-conformance/operations/`.
//
// The shells are generated; what an app writes by hand is supplied here, exactly as the corpus
// README specifies it, so every port's lane implements the same behaviour: the actor resolver,
// the policy and the nine operation bodies.

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runGen, defineConfig, type Generator } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import { apiGenerators, serveApi, type ApiLane } from "./api-lane.ts";
import { DEFAULT_PHYSICAL_NAMING } from "@metaobjectsdev/metadata";
import { sql, type SQL } from "drizzle-orm";
import type pg from "pg";
import type { OutputLayout } from "./output-layout.ts";
import { executeSql } from "./postgres-sql.ts";
import { pgPoolCloser } from "./pg-pool-close.ts";
import { applyNearestNaming, loadMetadataFile } from "./load-metadata.ts";

export interface OperationsSeed {
  notes: Array<{ id: number; title: string; pinned: boolean; editKey: string }>;
}

export interface GeneratedOperationsServerHandle {
  baseUrl: string;
  /** Where the generated tree was written: the API client, when asked for, is under it. */
  genDir: string;
  applySeed(seed: OperationsSeed): Promise<void>;
  close(): Promise<void>;
}

/** The README's actor: a name and the permissions it holds, from two request headers. */
interface Actor {
  readonly name: string;
  readonly grants: readonly string[];
}

interface Sqlish {
  execute(query: SQL): Promise<{ rows: Array<Record<string, unknown>> }>;
}

/** The slice of the generated body context the hand-written bodies use. */
interface Ctx {
  readonly tx: unknown;
  readonly actor: Actor | undefined;
  /** The target row of a keyed operation, loaded by the shell. */
  readonly row?: { id: number; title: string };
  /** The target rows of an operation that takes a list of keys, loaded by the shell. */
  readonly rows?: readonly { id: number }[];
  refuse(code: string, details?: Record<string, unknown>): never;
}

const exec = (tx: unknown, query: SQL) => (tx as Sqlish).execute(query);

const noteCount = async (ctx: Ctx) => {
  const r = await exec(
    ctx.tx,
    sql`SELECT count(*)::bigint AS "count", count(*) FILTER (WHERE "pinned")::bigint AS "pinned" FROM "notes"`,
  );
  return { count: Number(r.rows[0]!["count"]), pinned: Number(r.rows[0]!["pinned"]) };
};

const digest = (id: number, title: string) => ({ id, title, length: title.length });

/** Generate the corpus's service and transport, and mount them. */
export async function startGeneratedOperationsServer(
  connectionUri: string,
  metaPath: string,
  configDir: string,
  outputLayout: OutputLayout = "flat",
  lane: Exclude<ApiLane, "routes"> = "service",
  /** Generators run beside the service tier, such as the API client a round trip calls it with. */
  extra: Generator[] = [],
): Promise<GeneratedOperationsServerHandle> {
  const here = dirname(fileURLToPath(import.meta.url));
  const genTmpRoot = join(here, "..", ".gen-tmp");
  mkdirSync(genTmpRoot, { recursive: true });
  const tmp = mkdtempSync(join(genTmpRoot, "api-contract-operations-"));

  const root = applyNearestNaming(await loadMetadataFile(metaPath), configDir);
  root.physicalNaming = DEFAULT_PHYSICAL_NAMING;
  const lr = await runGen({
    config: defineConfig({
      outDir: tmp,
      extStyle: "none",
      outputLayout,
      dbImport: "./db",
      dialect: "postgres",
      apiPrefix: "/api",
      generators: [...apiGenerators(lane, [entityFile()], () => []), ...extra],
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
    `CREATE TABLE IF NOT EXISTS "notes" (
       "id" bigserial PRIMARY KEY,
       "title" varchar(80) NOT NULL,
       "pinned" boolean NOT NULL,
       "edit_key" varchar(40)
     );`,
  );

  const dbMod = (await import(pathToFileURL(join(tmp, "db.ts")).href)) as { pool: pg.Pool; db: unknown };
  const closePool = pgPoolCloser(dbMod.pool);
  const deps = {
    // Allowed exactly when the actor holds the permission by name.
    policy: { allows: (permission: string, actor: Actor | undefined) => actor?.grants.includes(permission) ?? false },
    bodies: {
      noteCount,
      searchNotes: async (input: { q: string }, ctx: Ctx) => {
        const r = await exec(ctx.tx, sql`SELECT count(*)::bigint AS "hits" FROM "notes" WHERE lower("title") LIKE ${`%${input.q.toLowerCase()}%`}`);
        return { hits: Number(r.rows[0]!["hits"]) };
      },
      postMessage: (input: { to: string; text: string }, ctx: Ctx) => {
        if (input.to === "nobody") ctx.refuse("recipient_unknown");
        return { to: input.to, length: input.text.length };
      },
      clearDrafts: (_ctx: Ctx) => undefined,
      renameNote: async (input: { noteId: number; title: string }, ctx: Ctx) => {
        if (ctx.row!.title === input.title) ctx.refuse("title_unchanged");
        await exec(ctx.tx, sql`UPDATE "notes" SET "title" = ${input.title} WHERE "id" = ${input.noteId}`);
        return digest(input.noteId, input.title);
      },
      pinNotes: async (_input: { noteIds: number[] }, ctx: Ctx) => {
        for (const row of ctx.rows!) await exec(ctx.tx, sql`UPDATE "notes" SET "pinned" = true WHERE "id" = ${row.id}`);
        return noteCount(ctx);
      },
      noteDigest: (_input: { noteId: number }, ctx: Ctx) => digest(ctx.row!.id, ctx.row!.title),
      noteRecord: (_input: { noteId: number }, ctx: Ctx) => ctx.row!,
      noteRecords: async (_query: unknown, ctx: Ctx) => {
        const r = await exec(ctx.tx, sql`SELECT "id", "title", "pinned", "edit_key" AS "editKey" FROM "notes" ORDER BY "id"`);
        return r.rows.map((row) => ({ ...row, id: Number(row["id"]) }));
      },
    },
  };

  const actor = (header: (name: string) => string | undefined): Actor | undefined => {
    const name = header("x-actor");
    if (name === undefined || name === "") return undefined;
    const grants = header("x-grants");
    return { name, grants: grants !== undefined && grants !== "" ? grants.split(",").map((g) => g.trim()) : [] };
  };

  const served = await serveApi(lane, tmp, dbMod.db, async () => {
    throw new Error("the operations corpus runs on the service lanes only");
  }, { deps, actor });

  return {
    baseUrl: served.baseUrl,
    genDir: tmp,
    applySeed: async (seed: OperationsSeed) => {
      await executeSql(connectionUri, `TRUNCATE TABLE "notes" RESTART IDENTITY;`);
      for (const n of seed.notes) {
        await executeSql(connectionUri, `INSERT INTO "notes" ("id","title","pinned","edit_key") VALUES (${n.id}, '${n.title.replace(/'/g, "''")}', ${n.pinned}, '${n.editKey}')`);
      }
      await executeSql(connectionUri, `SELECT setval(pg_get_serial_sequence('notes','id'), (SELECT MAX("id") FROM "notes"));`);
    },
    close: async () => {
      await served.close();
      await closePool();
      rmSync(tmp, { recursive: true, force: true });
    },
  };
}
