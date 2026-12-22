// A Kysely SQLite dialect backed by Node's built-in `node:sqlite`.
//
// WHY: a project whose SQLite access is `node:sqlite` has no native driver installed and should not
// need one to run `meta migrate --db` or `meta verify --db`. buildKyselyFromUrl uses this dialect on
// Node when `@libsql/kysely-libsql` is not installed and the database is local. An installed libsql
// keeps winning, so an existing project sees no change.
//
// The `node:sqlite` import is dynamic + typed loosely: the module is absent from older Node versions
// and from Bun, and the published `@types/node` range predates parts of its API.

import { isRowReturningSql, SyncSqliteDialect, type SyncSqliteDatabase } from "./sync-sqlite-dialect.js";

/** The first Node version that has `node:sqlite` without a command-line flag. */
export const NODE_SQLITE_MIN_VERSION = "22.13";

/** Minimal structural view of a `node:sqlite` DatabaseSync — only what we use. */
interface NodeSqliteDatabase {
  prepare(sql: string): NodeSqliteStatement;
  close(): void;
}
interface NodeSqliteStatement {
  setReadBigInts(enabled: boolean): void;
  /** Node 22.16 / 23.11 and later. Empty for a statement that returns no rows. */
  columns?(): readonly unknown[];
  all(...params: readonly unknown[]): Record<string, unknown>[];
  run(...params: readonly unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
}
interface NodeSqliteModule {
  DatabaseSync: new (
    path: string,
    options?: { enableForeignKeyConstraints?: boolean },
  ) => NodeSqliteDatabase;
}

async function loadNodeSqlite(): Promise<NodeSqliteModule> {
  // Held in a variable so neither tsc nor a bundler resolves the specifier.
  const specifier = "node:sqlite";
  return (await import(specifier)) as unknown as NodeSqliteModule;
}

/** True when this runtime has `node:sqlite`. */
export async function hasNodeSqlite(): Promise<boolean> {
  try {
    await loadNodeSqlite();
    return true;
  } catch {
    return false;
  }
}

/** A `file:` URL or `:memory:`. Anything else names a server, which only libsql can reach. */
export function isLocalSqliteUrl(url: string): boolean {
  return url === ":memory:" || /^file:/i.test(url);
}

/**
 * The filesystem path a local URL names, read as libsql reads it: percent escapes are decoded, and a
 * query string is refused rather than ignored, since its options would silently not apply.
 */
export function localSqlitePath(url: string): string {
  if (url === ":memory:") return url;
  const [, rest = "", query] = /^file:([^?#]*)([?#].*)?$/i.exec(url) ?? [];
  if (query !== undefined) {
    throw new Error(`unsupported SQLite URL '${url}': node:sqlite opens a plain file path, without '${query}'`);
  }
  const path = decodeURIComponent(rest.replace(/^\/\/(?:localhost(?=\/))?/i, ""));
  if (path === "") return ":memory:";
  // file:///C:/app.db names C:/app.db.
  return /^\/[a-z]:\//i.test(path) ? path.slice(1) : path;
}

/** The value `node:sqlite` binds for `value`. It refuses booleans and dates, which libsql converts. */
function toBindable(value: unknown): unknown {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof Date) return value.getTime();
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return value;
}

/** Integers are read as bigint so none loses precision; one that fits a number is given as a number. */
function fromColumn(value: unknown): unknown {
  if (typeof value !== "bigint") return value;
  const asNumber = Number(value);
  return Number.isSafeInteger(asNumber) ? asNumber : value;
}

async function openNodeSqlite(url: string): Promise<SyncSqliteDatabase> {
  const { DatabaseSync } = await loadNodeSqlite();
  const db = new DatabaseSync(localSqlitePath(url), { enableForeignKeyConstraints: true });
  return {
    execute(sql, parameters) {
      const stmt = db.prepare(sql);
      stmt.setReadBigInts(true);
      const params = parameters.map(toBindable);
      if (stmt.columns !== undefined ? stmt.columns().length > 0 : isRowReturningSql(sql)) {
        const rows = stmt.all(...params).map((row) =>
          Object.fromEntries(Object.entries(row).map(([column, value]) => [column, fromColumn(value)])),
        );
        return { rows };
      }
      const info = stmt.run(...params);
      return {
        numAffectedRows: BigInt(info.changes),
        insertId: BigInt(info.lastInsertRowid),
        rows: [],
      };
    },
    close: () => db.close(),
  };
}

/** Kysely Dialect backed by `node:sqlite`. */
export class NodeSqliteDialect extends SyncSqliteDialect {
  constructor(url: string) {
    super({ name: "node:sqlite", open: openNodeSqlite }, url);
  }
}
