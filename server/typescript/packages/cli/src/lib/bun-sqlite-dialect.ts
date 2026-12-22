// A Kysely SQLite dialect backed by Bun's built-in `bun:sqlite`.
//
// WHY: the standalone `meta` binary is produced with `bun build --compile`,
// which embeds the Bun runtime but CANNOT bundle native node addons. The
// default sqlite driver (`@libsql/kysely-libsql`) loads a platform-native
// `.node` addon (`@libsql/linux-x64-gnu` etc.) via a runtime require that the
// single-file binary's virtual filesystem can't resolve — so libsql fails
// inside the compiled binary with `Cannot find module '@libsql/linux-x64-gnu'`.
//
// `bun:sqlite` ships *inside* the Bun runtime that `--compile` embeds, so it
// needs no on-disk addon. This dialect is therefore the sqlite driver the
// standalone binary uses. The npm/Node distribution uses libsql, or `node:sqlite`
// when libsql is not installed (see buildKyselyFromUrl).
//
// The `bun:sqlite` import is dynamic + typed loosely so the tsc → Node build
// (which has no `bun:sqlite` module) never tries to resolve it statically.

import { isRowReturningSql, SyncSqliteDialect, type SyncSqliteDatabase } from "./sync-sqlite-dialect.js";

/** Minimal structural view of a `bun:sqlite` Database — only what we use. */
interface BunSqliteDatabase {
  query(sql: string): BunSqliteStatement;
  run(sql: string): void;
  close(): void;
}
interface BunSqliteStatement {
  all(...params: readonly unknown[]): unknown[];
  run(...params: readonly unknown[]): { changes: number; lastInsertRowid: number | bigint };
}

/**
 * Open a `bun:sqlite` database for a `file:`/`libsql:` URL (or a bare path).
 * Throws when not running under Bun (no `bun:sqlite` module).
 */
async function openBunSqlite(url: string): Promise<SyncSqliteDatabase> {
  // `bun:sqlite` is a Bun built-in; the dynamic specifier keeps Node/tsc from
  // resolving it. The cast is necessary because there's no ambient type here.
  const mod = (await import("bun:sqlite")) as unknown as {
    Database: new (filename: string) => BunSqliteDatabase;
  };
  // Strip a file:/libsql: scheme to a plain filesystem path; `:memory:` stays.
  let filename = url;
  const schemeMatch = /^(file|libsql):\/\/(.*)$/i.exec(url) ?? /^(file|libsql):(.*)$/i.exec(url);
  if (schemeMatch) filename = schemeMatch[2] ?? "";
  if (filename === "") filename = ":memory:";
  const db = new mod.Database(filename);
  return {
    execute(sql, parameters) {
      const stmt = db.query(sql);
      if (isRowReturningSql(sql)) return { rows: stmt.all(...parameters) };
      const info = stmt.run(...parameters);
      return {
        numAffectedRows: BigInt(info.changes),
        insertId: BigInt(info.lastInsertRowid),
        rows: [],
      };
    },
    close: () => db.close(),
  };
}

/** Kysely Dialect backed by `bun:sqlite`. */
export class BunSqliteDialect extends SyncSqliteDialect {
  constructor(url: string) {
    super({ name: "bun:sqlite", open: openBunSqlite }, url);
  }
}

/** True when running under the Bun runtime (where `bun:sqlite` is available). */
export function isBun(): boolean {
  return typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
}
