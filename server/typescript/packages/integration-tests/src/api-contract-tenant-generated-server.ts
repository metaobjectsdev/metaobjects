// api-contract-tenant-generated-server.ts — boots the GENERATED service of
// `fixtures/api-contract-conformance/tenant/` behind its emitted Fastify or Hono transport, with
// `tenancy` set (ADR-0072), and of `guarded/row-check/`, which sets `api.rowCheck` beside it (ADR-0073).
//
// The schema is the one `meta migrate` would write for the corpus, so a report's view carries the
// owner column the generated reads filter on. What an app writes by hand is supplied here, as the
// corpus README specifies it: the actor resolver, `tenantOf`, the policy and the operation bodies.

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sql, type SQL } from "drizzle-orm";
import type pg from "pg";
import { defineConfig, runGen } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import { apiGenerators, serveApi, type ApiLane } from "./api-lane.ts";
import { generateCanonicalSchemaSql } from "./canonical-schema.ts";
import { loadMetadataFile } from "./load-metadata.ts";
import type { OutputLayout } from "./output-layout.ts";
import { executeSql } from "./postgres-sql.ts";
import { pgPoolCloser } from "./pg-pool-close.ts";

export type TenantLane = Exclude<ApiLane, "routes">;

/** One array of rows per table, in an order that satisfies the foreign keys. */
export type TenantSeed = Record<string, Array<Record<string, string | number | null>>>;

export interface GeneratedTenantServerHandle {
  baseUrl: string;
  applySeed(seed: TenantSeed): Promise<void>;
  close(): Promise<void>;
}

/** The README's actor: a name, the permissions it holds and the tenant it belongs to, if any. */
export interface TenantActor {
  readonly name: string;
  readonly grants: readonly string[];
  readonly tenant: number | undefined;
}

/** The slice of the generated body context the hand-written bodies use. */
export interface TenantBodyCtx {
  readonly tx: unknown;
  /** The caller's tenant, resolved by the shell: a body never works it out itself. */
  readonly tenant: number;
}

const actorFromHeaders = (header: (name: string) => string | undefined): TenantActor | undefined => {
  const name = header("x-actor");
  if (name === undefined || name === "") return undefined;
  const grants = header("x-grants");
  const tenant = header("x-tenant");
  return {
    name,
    grants: grants !== undefined && grants !== "" ? grants.split(",").map((g) => g.trim()) : [],
    tenant: tenant !== undefined && tenant !== "" ? Number(tenant) : undefined,
  };
};

export const exec = (tx: unknown, query: SQL) =>
  (tx as { execute(q: SQL): Promise<{ rows: Array<Record<string, unknown>> }> }).execute(query);

/** What the composition root supplies beside the database: a corpus' own policy and bodies. */
export interface TenantDeps {
  readonly policy: {
    allows(permission: string, actor: TenantActor | undefined, row: unknown, input: unknown): boolean;
  };
  readonly bodies: Readonly<Record<string, unknown>>;
}

const tenantDeps: TenantDeps = {
  policy: { allows: (permission, actor) => actor?.grants.includes(permission) ?? false },
  bodies: {
    renameProject: async (input: { projectId: number; name: string }, ctx: TenantBodyCtx) => {
      await exec(ctx.tx, sql`UPDATE "projects" SET "name" = ${input.name} WHERE "id" = ${input.projectId}`);
    },
    renameProjects: async (input: { name: string }, ctx: TenantBodyCtx & { readonly rows: readonly { id: number }[] }) => {
      for (const row of ctx.rows) await exec(ctx.tx, sql`UPDATE "projects" SET "name" = ${input.name} WHERE "id" = ${row.id}`);
    },
    projectCount: async (ctx: TenantBodyCtx) => {
      const r = await exec(ctx.tx, sql`SELECT count(*)::bigint AS "count" FROM "projects" WHERE "orgId" = ${ctx.tenant}`);
      return { count: Number(r.rows[0]!["count"]) };
    },
  },
};

const literal = (v: string | number | null): string =>
  v === null ? "NULL" : typeof v === "number" ? String(v) : `'${v.replace(/'/g, "''")}'`;

export async function startGeneratedTenantServer(
  connectionUri: string,
  metaPath: string,
  outputLayout: OutputLayout,
  lane: TenantLane,
  deps: TenantDeps = tenantDeps,
): Promise<GeneratedTenantServerHandle> {
  const here = dirname(fileURLToPath(import.meta.url));
  const genTmpRoot = join(here, "..", ".gen-tmp");
  mkdirSync(genTmpRoot, { recursive: true });
  const tmp = mkdtempSync(join(genTmpRoot, "api-contract-tenant-"));

  const root = await loadMetadataFile(metaPath);
  if (root.tenancy === undefined) throw new Error(`${metaPath}: its .metaobjects/config.json sets no tenancy`);
  const run = await runGen({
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
  if (run.warnings.length > 0) throw new Error(`codegen produced warnings: ${run.warnings.join("; ")}`);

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

  await executeSql(connectionUri, `DROP SCHEMA public CASCADE; CREATE SCHEMA public;`);
  await executeSql(connectionUri, await generateCanonicalSchemaSql(root));
  const dbMod = (await import(pathToFileURL(join(tmp, "db.ts")).href)) as { pool: pg.Pool; db: unknown };
  const closePool = pgPoolCloser(dbMod.pool);
  const served = await serveApi(
    lane,
    tmp,
    dbMod.db,
    async () => {
      throw new Error("this corpus runs on the service lanes only: the flat routes refuse its objects");
    },
    { deps: { tenantOf: (actor: TenantActor) => actor.tenant, ...deps }, actor: actorFromHeaders },
  );

  return {
    baseUrl: served.baseUrl,
    applySeed: async (seed) => {
      const tables = Object.keys(seed);
      const statements = [`TRUNCATE TABLE ${tables.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE;`];
      for (const [table, rows] of Object.entries(seed)) {
        for (const row of rows) {
          const columns = Object.keys(row).map((c) => `"${c}"`).join(", ");
          statements.push(`INSERT INTO "${table}" (${columns}) VALUES (${Object.values(row).map(literal).join(", ")});`);
        }
        if (rows.some((r) => "id" in r)) {
          statements.push(`SELECT setval(pg_get_serial_sequence('${table}', 'id'), (SELECT MAX("id") FROM "${table}"));`);
        }
      }
      await executeSql(connectionUri, statements.join("\n"));
    },
    close: async () => {
      await served.close();
      await closePool();
      rmSync(tmp, { recursive: true, force: true });
    },
  };
}
