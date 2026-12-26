// Which drop + add pairs in a change list are a table or column the author RENAMED, and the
// one spelling of the rename text every surface prints. A leaf module (it imports no diff
// hub and no error class) so the rename heuristic, the blocked-change error and the CLI's
// hint text can all read it without an import cycle.
//
// Why it exists: a rename the heuristic did not pair (the names are too far apart, e.g.
// `title` → `summary`) reaches the author as a BLOCKED drop plus an add in the same table.
// The permission that unblocks the drop — `allow.dropColumn` / `--allow drop-column` —
// "fixes" that by deleting the column and every value in it. The declared rename keeps the
// data, but a wrong one moves data under another column's name. So a runnable command is
// printed only when structure leaves one possible pair; otherwise the author chooses.

import type { Change, ColumnDescriptor, DeclaredRename, RenameChoices, TableDescriptor } from "../types.js";
import type { ColumnProvenance, SchemaProvenance } from "../expected-schema.js";
import { sqlTypeEquals } from "../sql-type.js";
import { columnDefaultsEqual } from "../column-default.js";
import { qualifiedDbName } from "../qualified-name.js";
import { DEFAULT_DB_SCHEMA_POSTGRES } from "@metaobjectsdev/metadata";

/** A drop-column + add-column pair in one table that is a rename by structure. */
export interface ColumnRenameSuggestion {
  /** The table both columns belong to (its target database name — the new name when the table is renamed too). */
  table: string;
  schema?: string;
  /** The column being dropped (live database name). */
  from: string;
  /** The column being added (target database name). */
  to: string;
  /**
   * Set when the two sides also differ in default or identity. A declared rename of such a
   * pair is refused (one migration cannot rename and reshape a column), so the hint has to
   * say to rename first with the old shape declared.
   */
  shapeChange?: string;
}

/** A drop-table + create-table pair in one schema that is a rename by structure. */
export interface TableRenameSuggestion {
  schema?: string;
  /** The table being dropped (live database name). */
  from: string;
  /** The table being created (target database name). */
  to: string;
  /**
   * Drop+add column pairs between the dropped table and the created table, keyed by the
   * new table name (`to`) — what `--rename-column` expects when both change in one run.
   */
  columnRenames: ColumnRenameSuggestion[];
  /** The dropped and added columns no pair is certain for: the author chooses. */
  unpairedColumns?: RenameChoices;
}

/** Model names behind the added tables and columns, when the caller has them. */
export interface ModelNames {
  provenance?: SchemaProvenance;
  columnProvenance?: ColumnProvenance;
}

export const TWO_STEP_RENAME =
  "rename first with the old shape still declared, then change the shape in a second migration";

/** Schema equality with an absent schema read as the Postgres default. */
export function sameSchema(a: string | undefined, b: string | undefined): boolean {
  return (a ?? DEFAULT_DB_SCHEMA_POSTGRES) === (b ?? DEFAULT_DB_SCHEMA_POSTGRES);
}

/** The CLI flags for `renames`, spelled with their database names. */
export function formatRenameFlags(renames: readonly DeclaredRename[]): string {
  return renames.map((r) => {
    const prefix = sameSchema(r.schema, undefined) ? "" : `${r.schema}.`;
    return r.kind === "table"
      ? `--rename-table ${prefix}${r.from}=${r.to}`
      : `--rename-column ${prefix}${r.table}.${r.from}=${r.to}`;
  }).join(" ");
}

/**
 * The condition every unconfirmed rename command states (`if <old> became <new>`).
 * Without this condition no unconfirmed command is printed.
 */
export function renameConditionText(renames: readonly DeclaredRename[]): string {
  const hasTable = renames.some((r) => r.kind === "table");
  const parts = renames.map((r) =>
    r.kind === "table" || hasTable
      ? `${r.from} became ${r.to}`
      : `${r.table}.${r.from} became ${r.table}.${r.to}`,
  );
  return `if ${parts.join(" and ")}`;
}

export function columnRenameDecl(r: ColumnRenameSuggestion): DeclaredRename {
  return {
    kind: "column", table: r.table,
    ...(r.schema !== undefined ? { schema: r.schema } : {}),
    from: r.from, to: r.to,
  };
}

/** The table rename plus its column renames that need no second migration. */
export function tableRenameDecls(r: TableRenameSuggestion): DeclaredRename[] {
  return [
    { kind: "table", ...(r.schema !== undefined ? { schema: r.schema } : {}), from: r.from, to: r.to },
    ...r.columnRenames.filter((c) => c.shapeChange === undefined).map(columnRenameDecl),
  ];
}

/** What to print next to a rename command whose columns also change shape. */
export function renameShapeNote(
  table: string,
  renames: readonly { from: string; to: string; shapeChange?: string }[],
): string | undefined {
  const reshaped = renames.filter((r) => r.shapeChange !== undefined);
  if (reshaped.length === 0) return undefined;
  const list = reshaped.map((r) => `${table}.${r.from} → ${r.to} also changes its ${r.shapeChange}`).join("; ");
  return `${list}: ${TWO_STEP_RENAME}`;
}

/**
 * The names an author has to pair by hand. `action` is how the caller's surface declares
 * a rename, with `<old>` and `<new>` left to fill in.
 */
export function describeRenameChoices(noun: "table" | "column", choices: RenameChoices, action: string): string {
  const node = noun === "table" ? "object" : "field";
  const added = choices.added
    .map((a) => (a.modelName === undefined ? a.name : `${a.name} (${node} ${a.modelName})`))
    .join(", ");
  const reshape = noun === "column"
    ? ` If a renamed column also changes its type, nullability, default or identity, ${TWO_STEP_RENAME}.`
    : "";
  return `If this was a rename, you must choose the pair. Dropped ${noun}s: ${choices.dropped.join(", ")}. `
    + `Added ${noun}s: ${added}. ${action}.${reshape}`;
}

/** The first aspect other than the name in which a renamed column's two sides differ. */
export function shapeDifference(live: ColumnDescriptor | undefined, declared: ColumnDescriptor): string | undefined {
  if (live === undefined) return undefined;
  if (!sqlTypeEquals(live.sqlType, declared.sqlType)) {
    return `type (${live.sqlType.kind} → ${declared.sqlType.kind})`;
  }
  if (live.nullable !== declared.nullable) {
    return `nullability (${live.nullable ? "NULL" : "NOT NULL"} → ${declared.nullable ? "NULL" : "NOT NULL"})`;
  }
  if (!columnDefaultsEqual(live.default, declared.default)) return "default";
  if (live.identity !== declared.identity) {
    return `identity (${live.identity ?? "none"} → ${declared.identity ?? "none"})`;
  }
  return undefined;
}

interface ColumnPairing {
  columnRenames: ColumnRenameSuggestion[];
  unpairedColumns?: RenameChoices;
}

/**
 * Pair one table's dropped and added columns. A pair is certain only when it is the one
 * dropped and the one added column of its type and both agree on nullability; spelling and
 * position never decide.
 */
function pairColumns(
  table: string,
  schema: string | undefined,
  dropped: readonly { name: string; live: ColumnDescriptor | undefined }[],
  added: readonly ColumnDescriptor[],
  names: ModelNames,
): ColumnPairing {
  const columnRenames: ColumnRenameSuggestion[] = [];
  for (const { name, live } of dropped) {
    if (live === undefined) continue;
    const candidates = added.filter((a) => sqlTypeEquals(a.sqlType, live.sqlType));
    const rivals = dropped.filter((d) => d.live !== undefined && sqlTypeEquals(d.live.sqlType, live.sqlType));
    const [pick] = candidates;
    if (pick === undefined || candidates.length > 1 || rivals.length > 1 || pick.nullable !== live.nullable) continue;
    const shapeChange = shapeDifference(live, pick);
    columnRenames.push({
      table,
      ...(schema !== undefined ? { schema } : {}),
      from: name,
      to: pick.name,
      ...(shapeChange !== undefined ? { shapeChange } : {}),
    });
  }
  const left = dropped.filter((d) => !columnRenames.some((r) => r.from === d.name)).map((d) => d.name);
  const right = added.filter((a) => !columnRenames.some((r) => r.to === a.name));
  if (left.length === 0 || right.length === 0) return { columnRenames };
  const qualified = qualifiedDbName({ name: table, schema });
  return {
    columnRenames,
    unpairedColumns: {
      dropped: left,
      added: right.map((a) => {
        const modelName = names.columnProvenance?.get(`${qualified}.${a.name}`);
        return { name: a.name, ...(modelName !== undefined ? { modelName } : {}) };
      }),
    },
  };
}

function columnPairings(changes: readonly Change[], names: ModelNames): Map<string, ColumnPairing> {
  const byTable = new Map<string, {
    table: string;
    schema: string | undefined;
    dropped: { name: string; live: ColumnDescriptor | undefined }[];
    added: ColumnDescriptor[];
  }>();
  for (const c of changes) {
    if (c.kind !== "drop-column" && c.kind !== "add-column") continue;
    const key = qualifiedDbName({ name: c.table, schema: c.schema });
    const entry = byTable.get(key) ?? { table: c.table, schema: c.schema, dropped: [], added: [] };
    if (c.kind === "drop-column") entry.dropped.push({ name: c.column, live: c.restore });
    else entry.added.push(c.column);
    byTable.set(key, entry);
  }
  return new Map([...byTable].map(([key, t]) => [key, pairColumns(t.table, t.schema, t.dropped, t.added, names)]));
}

/** The drop-column + add-column pairs that are certain by structure. */
export function suggestColumnRenames(changes: readonly Change[]): ColumnRenameSuggestion[] {
  return [...columnPairings(changes, {}).values()].flatMap((p) => p.columnRenames);
}

/** The dropped and added columns of one table that the author has to pair by hand. */
export function columnRenameChoices(
  changes: readonly Change[],
  table: string,
  schema: string | undefined,
  names: ModelNames = {},
): RenameChoices | undefined {
  return columnPairings(changes, names).get(qualifiedDbName({ name: table, schema }))?.unpairedColumns;
}

/**
 * Pair the columns present only in `fromCols` with those present only in `toTable`. Each
 * pair is keyed by `toTable.name` — the target database table name that `--rename-column`
 * requires when the table is renamed in the same run.
 */
export function pairTableColumnRenames(
  fromCols: readonly ColumnDescriptor[],
  toTable: TableDescriptor,
  schema?: string,
  names: ModelNames = {},
): ColumnPairing {
  const newNames = new Set(toTable.columns.map((c) => c.name));
  const oldNames = new Set(fromCols.map((c) => c.name));
  return pairColumns(
    toTable.name,
    schema,
    fromCols.filter((c) => !newNames.has(c.name)).map((c) => ({ name: c.name, live: c })),
    toTable.columns.filter((c) => !oldNames.has(c.name)),
    names,
  );
}

function sharedColumnCount(a: readonly ColumnDescriptor[], b: readonly ColumnDescriptor[]): number {
  const bByName = new Map(b.map((c) => [c.name, c]));
  return a.filter((col) => {
    const other = bByName.get(col.name);
    return other !== undefined && shapeDifference(col, other) === undefined;
  }).length;
}

function nonPkColumns(table: TableDescriptor): ColumnDescriptor[] {
  const pk = new Set(table.primaryKey);
  return table.columns.filter((c) => !pk.has(c.name));
}

/**
 * Shared non-PK column count by exact name and shape, or 0 unless MORE THAN HALF of the
 * non-primary-key columns of EACH table match the other. Primary-key columns never count:
 * two unrelated tables that share only `id` score 0.
 */
function qualifiedSharedNonPkCount(a: TableDescriptor, b: TableDescriptor): number {
  const aNonPk = nonPkColumns(a);
  const bNonPk = nonPkColumns(b);
  if (aNonPk.length === 0 || bNonPk.length === 0) return 0;
  const shared = sharedColumnCount(aNonPk, bNonPk);
  return shared * 2 > aNonPk.length && shared * 2 > bNonPk.length ? shared : 0;
}

/** The one item with the highest score above zero, or undefined on a tie. */
function soleBest<T>(items: readonly T[], score: (item: T) => number): T | undefined {
  const best = Math.max(0, ...items.map(score));
  const top = items.filter((item) => score(item) === best);
  return best > 0 && top.length === 1 ? top[0] : undefined;
}

/**
 * The drop-table + create-table pairs that are certain by structure: more than half of the
 * non-primary-key columns of each table match the other by exact name and shape (primary keys
 * never count), and each is the other's single best match in both directions.
 */
export function suggestTableRenames(changes: readonly Change[], names: ModelNames = {}): TableRenameSuggestion[] {
  const drops = changes.flatMap((c) => (c.kind === "drop-table" ? [c] : []));
  const creates = changes.flatMap((c) => (c.kind === "create-table" ? [c] : []));
  const score = (d: (typeof drops)[number], cr: (typeof creates)[number]): number =>
    d.restore !== undefined && sameSchema(d.schema, cr.schema ?? cr.table.schema)
      ? qualifiedSharedNonPkCount(d.restore, cr.table)
      : 0;

  const out: TableRenameSuggestion[] = [];
  for (const d of drops) {
    const pick = soleBest(creates, (cr) => score(d, cr));
    if (d.restore === undefined || pick === undefined) continue;
    if (soleBest(drops, (other) => score(other, pick)) !== d) continue;
    const schema = d.schema ?? pick.schema ?? pick.table.schema;
    out.push({
      ...(schema !== undefined ? { schema } : {}),
      from: d.table,
      to: pick.table.name,
      ...pairTableColumnRenames(d.restore.columns, pick.table, schema, names),
    });
  }
  return out;
}

/** The dropped and added tables of one schema that the author has to pair by hand. */
export function tableRenameChoices(
  changes: readonly Change[],
  schema: string | undefined,
  names: ModelNames = {},
): RenameChoices | undefined {
  const certain = suggestTableRenames(changes).filter((r) => sameSchema(r.schema, schema));
  const dropped = changes.flatMap((c) =>
    c.kind === "drop-table" && sameSchema(c.schema, schema) && !certain.some((r) => r.from === c.table)
      ? [c.table] : []);
  const added = changes.flatMap((c) => {
    if (c.kind !== "create-table" || !sameSchema(c.schema ?? c.table.schema, schema)) return [];
    if (certain.some((r) => r.to === c.table.name)) return [];
    const modelName = names.provenance?.get(qualifiedDbName(c.table));
    return [{ name: c.table.name, ...(modelName !== undefined ? { modelName } : {}) }];
  });
  return dropped.length > 0 && added.length > 0 ? { dropped, added } : undefined;
}
