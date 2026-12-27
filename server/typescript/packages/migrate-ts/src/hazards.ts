import type { Change, DataHazard } from "./types.js";
import { qualifiedDbName } from "./qualified-name.js";
import { schemaSpread } from "./schema-spread.js";

/**
 * The data hazard `c` carries, if any: a change that applies to an empty table and fails
 * on a populated one (see {@link DataHazard}). `add-column` and `add-check` only ever
 * target an existing table — a new table's columns and CHECKs ride on its create-table.
 * `add-index` is also emitted for brand-new tables, so callers pass `createdTables` to
 * skip indexes on newly created tables.
 * Used by `diff()` to build `DiffResult.hazards` and by the Postgres emitter, which writes
 * the preparation step above the statement — its own leaf module (like column-default.ts)
 * so the emitter does not reach into the diff hub for it.
 */
export function dataHazardOf(c: Change, createdTables?: ReadonlySet<string>): DataHazard | undefined {
  switch (c.kind) {
    case "add-column": {
      const col = c.column;
      if (col.nullable || col.default !== undefined || col.identity !== undefined) return undefined;
      return { kind: "add-required-column", table: c.table, ...schemaSpread(c.schema), column: col.name };
    }
    case "change-column-nullable":
      if (c.to) return undefined;
      return { kind: "set-not-null", table: c.table, ...schemaSpread(c.schema), column: c.column };
    case "add-check":
      // Carried through a rename-column: the rows already satisfy the very same rule.
      if (c.carriedByRename === true) return undefined;
      // Re-spelled for older SQLite: the rows already satisfy the very same rule.
      if (c.respelled === true) return undefined;
      return {
        kind: "add-check", table: c.table, ...schemaSpread(c.schema),
        check: c.check.name, expression: c.check.expression,
      };
    case "add-index":
      if (!c.index.unique) return undefined;
      if (c.carriedByRename === true) return undefined;
      if (createdTables?.has(qualifiedDbName({ name: c.table, schema: c.schema })) === true) return undefined;
      if (c.index.columns.length === 0 && c.index.expr === undefined) return undefined;
      return {
        kind: "add-unique-index",
        table: c.table,
        ...schemaSpread(c.schema),
        index: c.index.name,
        columns: [...c.index.columns],
        ...(c.index.expr !== undefined ? { expr: c.index.expr } : {}),
        ...(c.index.where !== undefined ? { where: c.index.where } : {}),
      };
    default:
      return undefined;
  }
}
