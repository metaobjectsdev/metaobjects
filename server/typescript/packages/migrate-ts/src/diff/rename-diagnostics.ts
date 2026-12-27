// Refusal text for a declared rename that the diff did not accept.
//
// One rule: a name the author typed is replaced by a database name only when the model gives it
// exactly one meaning on the NEW side, and a command is printed only when the corrected
// declaration passes the same test the diff applies. Everything else names what this run is
// dropping and adding on ONE table (or which tables it drops and creates) and pairs nothing.
// Every fact sentence is the negation of a test this file just ran.

import { DEFAULT_DB_SCHEMA_POSTGRES } from "@metaobjectsdev/metadata";
import type { ColumnProvenance, SchemaProvenance } from "../expected-schema.js";
import { DeclaredRenameError } from "../errors.js";
import type { Change, ColumnDescriptor, DeclaredRename, TableDescriptor } from "../types.js";
import { formatRenameFlags, sameSchema, shapeDifference, TWO_STEP_RENAME } from "./rename-suggestions.js";

/** Model and schema facts passed by `diff()`. */
export interface RenameDiagnosticsContext {
  expectedTables: ReadonlyMap<string, TableDescriptor>;
  actualTables: ReadonlyMap<string, TableDescriptor>;
  provenance?: SchemaProvenance;
  columnProvenance?: ColumnProvenance;
  /** Table renames resolved in Pass 1c: qualified old table name → new bare table name. */
  renamedTables?: ReadonlyMap<string, string>;
  predecessors?: ReadonlyMap<string, TableDescriptor>;
}

type TableDecl = Extract<DeclaredRename, { kind: "table" }>;
type ColumnDecl = Extract<DeclaredRename, { kind: "column" }>;

const lastSegment = (fqn: string, sep: string): string => {
  const i = fqn.lastIndexOf(sep);
  return i < 0 ? fqn : fqn.slice(i + sep.length);
};
const bare = (qualified: string): string => qualified.slice(qualified.indexOf(".") + 1);
const list = (names: readonly string[]): string => (names.length === 0 ? "none" : names.join(", "));
const withModel = (name: string, node: string, model: string | undefined): string =>
  model === undefined ? name : `${name} (${node} ${model})`;

/** The tables of `schema` whose object has the model name `name`: used only when exactly one. */
function tablesOfObject(name: string, schema: string, ctx: RenameDiagnosticsContext): { id: string; fqn: string }[] {
  return [...(ctx.provenance ?? [])]
    .filter(([id, fqn]) => id.startsWith(`${schema}.`) && (fqn === name || lastSegment(fqn, "::") === name))
    .map(([id, fqn]) => ({ id, fqn }));
}

/** The columns of table `tableId` whose field has the model name `name`: used only when exactly one. */
function columnsOfField(name: string, tableId: string, ctx: RenameDiagnosticsContext): { column: string; field: string }[] {
  return [...(ctx.columnProvenance ?? [])]
    .filter(([id, field]) => id.startsWith(`${tableId}.`) && (field === name || lastSegment(field, ".") === name))
    .map(([id, field]) => ({ column: id.slice(tableId.length + 1), field }));
}

/** A table the model declares and this run leaves out (scope, a dependency's table, `@unmanaged`). */
function leftOutNote(tableId: string, ctx: RenameDiagnosticsContext): string {
  const fqn = ctx.provenance?.get(tableId);
  return fqn === undefined || ctx.expectedTables.has(tableId)
    ? ""
    : ` The model declares it (object ${fqn}), but this run leaves it out (migrate.scope, a dependency's table, or @unmanaged), so no rename flag of this run can reach it.`;
}

const refusal = (d: DeclaredRename, notes: readonly string[], body: string): string =>
  [`${formatRenameFlags([d])} was not applied.`, ...notes, body].join("\n");

/** Form 1 (REPLACE): the corrected flag passed the diff's own test. */
function command(typed: DeclaredRename, notes: readonly string[], fixed: DeclaredRename): DeclaredRenameError {
  const flag = formatRenameFlags([fixed]);
  return new DeclaredRenameError(refusal(typed, notes, `Replace that flag with:\n\n    ${flag}`), flag);
}

/** Form 4 (TWO-STEP): the pair exists, but its shape also changed. */
export function columnShapeRefusal(
  typed: ColumnDecl,
  table: string,
  from: string,
  to: string,
  shape: string,
  notes: readonly string[] = [],
): DeclaredRenameError {
  return new DeclaredRenameError(refusal(typed, notes,
    `${table}.${from} → ${to} also changes its ${shape}. One migration cannot rename a column and change its shape: ${TWO_STEP_RENAME}.`));
}

/** Form 2 (CHOOSE): what this run drops and adds in one place, and the flag to fill in. */
function choices(
  typed: DeclaredRename, notes: readonly string[], facts: readonly string[],
  noun: string, where: string, dropped: readonly string[], added: readonly string[], fill: string,
): DeclaredRenameError {
  const lists = `${noun}s this run drops${where}: ${list(dropped)}\n${noun}s this run adds${where}: ${list(added)}`;
  const next = dropped.length === 0 || added.length === 0
    ? `A rename needs one dropped and one added ${noun.toLowerCase()}, so there is nothing to rename here. Remove this flag.`
    : `If one dropped ${noun.toLowerCase()} became one added ${noun.toLowerCase()}, re-run with ${fill}. Otherwise remove this flag.`;
  return new DeclaredRenameError(refusal(typed, notes, [...facts, lists, next].join("\n")));
}

const tableChanges = (changes: readonly Change[], schema: string, ctx: RenameDiagnosticsContext) => ({
  dropped: changes.flatMap((c) => (c.kind === "drop-table" && sameSchema(c.schema, schema) ? [c.table] : [])),
  created: changes.flatMap((c) => (c.kind === "create-table" && sameSchema(c.table.schema, schema)
    ? [withModel(c.table.name, "object", ctx.provenance?.get(`${schema}.${c.table.name}`))] : [])),
});

const tableFill = (d: { schema?: string }, from = "<dropped>", to = "<added>"): string =>
  formatRenameFlags([{ kind: "table", ...(d.schema !== undefined ? { schema: d.schema } : {}), from, to }]);

export function diagnoseTableRenameFailure(
  d: TableDecl,
  drops: readonly { tableName: string; schema: string | undefined }[],
  creates: readonly { table: TableDescriptor }[],
  consumedFromIds: ReadonlySet<string>,
  consumedToIds: ReadonlySet<string>,
  ctx: RenameDiagnosticsContext,
): DeclaredRenameError {
  const schema = d.schema ?? DEFAULT_DB_SCHEMA_POSTGRES;
  const claimed = (ids: ReadonlySet<string>, name: string, notes: readonly string[]): DeclaredRenameError | undefined =>
    ids.has(`${schema}.${name}`)
      ? new DeclaredRenameError(refusal(d, notes,
        `An earlier rename flag in this command already uses table ${schema}.${name}. A table can be renamed once. Remove this flag.`))
      : undefined;
  const typedClaim = claimed(consumedFromIds, d.from, []) ?? claimed(consumedToIds, d.to, []);
  if (typedClaim !== undefined) return typedClaim;
  const dropping = (n: string): boolean => drops.some((x) => x.tableName === n && sameSchema(x.schema, schema));
  const creating = (n: string): boolean => creates.some((x) => x.table.name === n && sameSchema(x.table.schema, schema));

  const notes: string[] = [];
  let to = d.to;
  const isRealTable = ctx.expectedTables.has(`${schema}.${d.to}`);
  const objects = isRealTable ? [] : tablesOfObject(d.to, schema, ctx);
  if (objects.length === 1) {
    to = bare(objects[0]!.id);
    notes.push(`--rename-table takes database table names. "${d.to}" is the object ${objects[0]!.fqn}, which is table ${objects[0]!.id}.`);
    const resolvedClaim = claimed(consumedToIds, to, notes);
    if (resolvedClaim !== undefined) return resolvedClaim;
  }
  if (dropping(d.from) && creating(to)) return command(d, notes, { ...d, to });

  const facts = [
    ...(dropping(d.from) ? [] : [`"${d.from}" is not a table this run drops.${leftOutNote(`${schema}.${d.from}`, ctx)}`]),
    ...(creating(to) ? [] : [`"${to}" is not a table this run creates.${leftOutNote(`${schema}.${to}`, ctx)}`]),
  ];
  return choices(d, notes, facts, "Table", "",
    drops.filter((x) => sameSchema(x.schema, schema)).map((x) => x.tableName),
    creates.filter((x) => sameSchema(x.table.schema, schema))
      .map((x) => withModel(x.table.name, "object", ctx.provenance?.get(`${schema}.${x.table.name}`))),
    tableFill(d));
}

export function diagnoseColumnRenameFailure(
  d: ColumnDecl,
  dropsByTable: ReadonlyMap<string, readonly { column: string; restore?: ColumnDescriptor | undefined }[]>,
  addsByTable: ReadonlyMap<string, readonly { column: ColumnDescriptor }[]>,
  consumedDrops: ReadonlySet<string>,
  consumedAdds: ReadonlySet<string>,
  changes: readonly Change[],
  ctx: RenameDiagnosticsContext,
): DeclaredRenameError {
  const schema = d.schema ?? DEFAULT_DB_SCHEMA_POSTGRES;
  const notes: string[] = [];
  /** A table whose columns this run compares: on both sides, or renamed by a flag of this command. */
  const compared = (id: string): boolean =>
    ctx.expectedTables.has(id) && (ctx.actualTables.has(id) || ctx.predecessors?.has(id) === true);

  // The table: as typed; else the new name a --rename-table of this command gives it; else the
  // one table of the one object with that model name.
  let table = d.table;
  const typedId = `${schema}.${d.table}`;
  const renamedTo = ctx.renamedTables?.get(typedId);
  const objects = ctx.expectedTables.has(typedId) || ctx.actualTables.has(typedId)
    ? [] : tablesOfObject(d.table, schema, ctx);
  if (compared(typedId)) {
    // as typed
  } else if (renamedTo !== undefined) {
    table = renamedTo;
    notes.push(`A --rename-table flag of this command renames table ${typedId} to ${schema}.${renamedTo}. --rename-column takes the table's new name.`);
  } else if (objects.length === 1) {
    table = bare(objects[0]!.id);
    notes.push(`--rename-column takes database names. "${d.table}" is the object ${objects[0]!.fqn}, which is table ${objects[0]!.id}.`);
  }
  const tableId = `${schema}.${table}`;

  if (!compared(tableId)) {
    const state = ctx.expectedTables.has(tableId) ? "is a table this run creates, so it has no column to rename yet"
      : ctx.actualTables.has(tableId) ? "is a table this run drops"
      : "is not a table this run compares";
    const t = tableChanges(changes, schema, ctx);
    const altered = [...new Set([...dropsByTable.keys(), ...addsByTable.keys()])]
      .filter((id) => id.startsWith(`${schema}.`)).map(bare);
    const fact = `"${table}" ${state}.${leftOutNote(tableId, ctx)}`;
    if (ctx.expectedTables.has(tableId) || ctx.actualTables.has(tableId)) {
      return choices(d, notes, [fact], "Table", "", t.dropped, t.created,
        `${tableFill(d)} placed before this flag, and write this flag with the added table's name`);
    }
    const named = altered.length + t.dropped.length + t.created.length > 0;
    return new DeclaredRenameError(refusal(d, notes, [
      fact,
      `Tables where this run drops or adds columns: ${list(altered)}`,
      `Tables this run drops: ${list(t.dropped)}`,
      `Tables this run adds: ${list(t.created)}`,
      named ? "If you meant one of the tables listed, re-run this flag with that table's name. Otherwise remove this flag." : "Remove this flag.",
    ].join("\n")));
  }

  const claimed = (ids: ReadonlySet<string>, name: string): DeclaredRenameError | undefined =>
    ids.has(`${tableId}.${name}`)
      ? new DeclaredRenameError(refusal(d, notes,
        `An earlier rename flag in this command already uses column ${table}.${name}. A column can be renamed once. Remove this flag.`))
      : undefined;
  const typedClaim = claimed(consumedDrops, d.from) ?? claimed(consumedAdds, d.to);
  if (typedClaim !== undefined) return typedClaim;

  const drops = dropsByTable.get(tableId) ?? [];
  const adds = addsByTable.get(tableId) ?? [];
  let to = d.to;
  const isRealCol = ctx.expectedTables.get(tableId)?.columns.some((c) => c.name === d.to) === true;
  const fields = isRealCol ? [] : columnsOfField(d.to, tableId, ctx);
  if (fields.length === 1) {
    to = fields[0]!.column;
    notes.push(`--rename-column takes database names. "${d.to}" is the field ${fields[0]!.field}, which is column ${to} of table ${tableId}.`);
    const resolvedClaim = claimed(consumedAdds, to);
    if (resolvedClaim !== undefined) return resolvedClaim;
  }
  const drop = drops.find((x) => x.column === d.from);
  const add = adds.find((x) => x.column.name === to);
  const fixed: ColumnDecl = { ...d, table, to };

  if (drop !== undefined && add !== undefined) {
    const shape = shapeDifference(drop.restore, add.column);
    if (shape === undefined) return command(d, notes, fixed);
    return columnShapeRefusal(d, table, d.from, to, shape, notes);
  }
  const facts = [
    ...(drop === undefined ? [`"${d.from}" is not a column this run drops from table ${tableId}.`] : []),
    ...(add === undefined ? [`"${to}" is not a column this run adds to table ${tableId}.`] : []),
  ];
  return choices(d, notes, facts, "Column", ` on table ${tableId}`,
    drops.map((x) => x.column),
    adds.map((x) => withModel(x.column.name, "field", ctx.columnProvenance?.get(`${tableId}.${x.column.name}`))),
    formatRenameFlags([{ ...fixed, from: "<dropped>", to: "<added>" }]));
}
