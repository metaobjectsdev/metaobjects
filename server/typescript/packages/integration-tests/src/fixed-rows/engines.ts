// The three databases fixed rows are loaded into, behind one small interface: run a migration the
// way the tool does, and read.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LibsqlDialect } from "@libsql/kysely-libsql";
import { applyPending, diff, emit, splitSqlStatements, type Dialect, type SchemaSnapshot } from "@metaobjectsdev/migrate-ts";
import { Kysely, PostgresDialect, sql } from "kysely";
import { Pool } from "pg";
import { pgPoolCloser } from "../pg-pool-close.ts";
import { startPostgres } from "../postgres-container.ts";
import { startLocalD1 } from "../query-scenario-d1.ts";

type Row = Record<string, unknown>;

export interface Database {
  /** One migration, all of it or none of it. */
  migrate(up: string): Promise<void>;
  query(sql: string): Promise<Row[]>;
  close(): Promise<void>;
}

export interface Engine {
  dialect: Dialect;
  /** An empty database. */
  open(): Promise<Database>;
  stop(): Promise<void>;
}

function throughApply(
  db: Kysely<Record<string, unknown>>,
  dialect: "postgres" | "sqlite",
  close: () => Promise<void>,
  destroyDb: () => Promise<void> = () => db.destroy(),
): Database {
  const dir = mkdtempSync(join(tmpdir(), "fixed-rows-"));
  let count = 0;
  return {
    async migrate(up) {
      const migration = join(dir, `${String(++count).padStart(14, "0")}-step`);
      mkdirSync(migration);
      writeFileSync(join(migration, "up.sql"), up);
      writeFileSync(join(migration, "down.sql"), "-- nothing\n");
      try {
        await applyPending(db, dir, { dryRun: false, dialect });
      } catch (err) {
        rmSync(migration, { recursive: true }); // so that the next step is not held up by it
        throw err;
      }
    },
    query: async (text) => (await sql.raw<Row>(text).execute(db)).rows,
    async close() {
      await destroyDb();
      await close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function sqliteEngine(): Promise<Engine> {
  return {
    dialect: "sqlite",
    async open() {
      const dir = mkdtempSync(join(tmpdir(), "fixed-rows-db-"));
      const db = new Kysely<Record<string, unknown>>({ dialect: new LibsqlDialect({ url: `file:${join(dir, "shop.db")}` }) });
      return throughApply(db, "sqlite", async () => rmSync(dir, { recursive: true, force: true }));
    },
    stop: async () => undefined,
  };
}

/** The server may still be closing the pool's connections when the pool says it has ended. */
async function dropDatabase(admin: Pool, name: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await admin.query(`DROP DATABASE ${name}`);
      return;
    } catch (err) {
      if (attempt === 50) throw err;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}

export async function postgresEngine(): Promise<Engine> {
  const server = await startPostgres();
  const admin = new Pool({ connectionString: server.connectionUri });
  const closeAdmin = pgPoolCloser(admin);
  let count = 0;
  return {
    dialect: "postgres",
    async open() {
      const name = `fixed_rows_${process.pid}_${++count}`;
      await admin.query(`CREATE DATABASE ${name}`);
      const url = new URL(server.connectionUri);
      url.pathname = `/${name}`;
      const pool = new Pool({ connectionString: url.href });
      const db = new Kysely<Record<string, unknown>>({ dialect: new PostgresDialect({ pool }) });
      const closePool = pgPoolCloser(pool, () => db.destroy());
      return throughApply(db, "postgres", () => dropDatabase(admin, name), closePool);
    },
    async stop() {
      await closeAdmin();
      await server.stop();
    },
  };
}

/** D1's own local runtime. `wrangler d1 migrations apply` sends a file as one batch, as this does. */
export async function d1Engine(): Promise<Engine> {
  return {
    dialect: "d1",
    async open() {
      const local = await startLocalD1();
      const d1 = local.d1 as unknown as {
        prepare(text: string): { all(): Promise<{ results: Row[] }> };
        batch(statements: unknown[]): Promise<unknown>;
      };
      return {
        async migrate(up) { await d1.batch(splitSqlStatements(up).map((s) => d1.prepare(s))); },
        query: async (text) => (await d1.prepare(text).all()).results,
        close: () => local.dispose(),
      };
    },
    stop: async () => undefined,
  };
}

/** The script that builds the model's tables in an empty database. */
export async function createTables(expected: SchemaSnapshot, dialect: Dialect): Promise<string> {
  const actual: SchemaSnapshot = { tables: [], views: [] };
  const { changes } = await diff({ expected, actual, dialect });
  return emit(changes, { dialect, expectedSchema: expected, actualSchema: actual }).up;
}
