import type { Change, EmitResult, Dialect, SchemaSnapshot, SnapshotMeta } from "../types.js";
import { BlockedChangesError } from "../errors.js";
import { renderPostgres } from "./postgres.js";
import { renderSqlite } from "./sqlite.js";
import { renderD1 } from "./d1.js";
// View DDL is rendered by every dialect renderer (see their create/drop/replace-view
// cases): postgres uses CREATE [OR REPLACE] VIEW with schema namespacing; sqlite/d1
// use DROP+CREATE (no CREATE OR REPLACE, no schema). There is no dialect gate here.

export interface EmitOptions {
  dialect: Dialect;
  /**
   * Required when dialect="sqlite" AND any change triggers recreate-and-copy
   * (change-column-type, change-column-nullable, change-column-default, add-fk, drop-fk).
   * Used to look up the post-migration table descriptor for the recreate recipe.
   */
  expectedSchema?: SchemaSnapshot;
  /**
   * Per spec §7.4: if SQLite version < 3.35 (DROP COLUMN) or < 3.25 (RENAME COLUMN),
   * fall back to recreate-and-copy. Unknown/absent version → assume modern.
   */
  actualMeta?: SnapshotMeta;
  /**
   * The schema the migration starts from. SQLite/D1: a rebuilt table's down rebuilds it
   * back to this shape; D1 also builds its actual-and-expected FK graph from it.
   */
  actualSchema?: SchemaSnapshot;
  /**
   * Append-only tables (`@appendOnly: true`, ADR-0074), keyed `${schema}\0${table}` (Postgres).
   * When a migration creates one, UPDATE, DELETE and TRUNCATE are revoked from PUBLIC and every
   * non-owner grantee (stripping what schema-wide ALTER DEFAULT PRIVILEGES would otherwise grant).
   */
  appendOnlyTables?: ReadonlySet<string>;
}

export function emit(changes: Change[], opts: EmitOptions): EmitResult {
  const blocked = changes.filter((c) => c.status.state === "blocked");
  if (blocked.length > 0) throw new BlockedChangesError(blocked, changes);

  switch (opts.dialect) {
    case "postgres": return renderPostgres(changes, opts.appendOnlyTables);
    case "sqlite":   return renderSqlite(changes, opts.expectedSchema, opts.actualMeta, opts.actualSchema);
    case "d1":       return renderD1(changes, opts.expectedSchema, opts.actualMeta, opts.actualSchema);
  }
}
