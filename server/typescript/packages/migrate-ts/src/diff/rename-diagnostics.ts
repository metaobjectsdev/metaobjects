// Diagnostic messages for declared renames that do not match a pending drop+add pair.
// Every message is chosen by exact parsed-name comparison against the model provenance
// and the expected/actual database tables — never by spelling similarity or word lists.

import { DEFAULT_DB_SCHEMA_POSTGRES } from "@metaobjectsdev/metadata";
import type { ColumnProvenance, SchemaProvenance } from "../expected-schema.js";
import { DeclaredRenameError } from "../errors.js";
import { qualifiedDbName } from "../qualified-name.js";
import type { Change, ColumnDescriptor, DeclaredRename, TableDescriptor } from "../types.js";
import { pairTableColumnRenames, suggestTableRenames } from "./rename-suggestions.js";

/** Model and schema facts passed by `diff()` for exact-name rename diagnostics. */
export interface RenameDiagnosticsContext {
  expectedTables: ReadonlyMap<string, TableDescriptor>;
  actualTables: ReadonlyMap<string, TableDescriptor>;
  provenance?: SchemaProvenance;
  columnProvenance?: ColumnProvenance;
  /** Table renames resolved in Pass 1c: qualified old table name → new bare table name. */
  renamedTables?: ReadonlyMap<string, string>;
  /** Live table descriptors carried through Pass 1c renames: qualified new table name → old descriptor. */
  predecessors?: ReadonlyMap<string, TableDescriptor>;
}

interface ObjectMatch { qualifiedTable: string; schema: string; table: string; fqn: string }
interface FieldMatch { column: string; fullField: string }

interface MissingState {
  fromInActual: boolean;
  fromInExpected: boolean;
  toInActual: boolean;
  toInExpected: boolean;
  fromPending: boolean;
  toPending: boolean;
  consumedFrom: boolean;
  consumedTo: boolean;
}

const shortObjectName = (fqn: string): string => {
  const i = fqn.lastIndexOf("::");
  return i >= 0 ? fqn.slice(i + 2) : fqn;
};

const splitQualifiedTable = (qualified: string): { schema: string; table: string } => {
  const dot = qualified.indexOf(".");
  return dot >= 0
    ? { schema: qualified.slice(0, dot), table: qualified.slice(dot + 1) }
    : { schema: DEFAULT_DB_SCHEMA_POSTGRES, table: qualified };
};

const sameSchema = (a: string | undefined, b: string | undefined): boolean =>
  (a ?? DEFAULT_DB_SCHEMA_POSTGRES) === (b ?? DEFAULT_DB_SCHEMA_POSTGRES);

const schemaPrefix = (schema: string | undefined): string =>
  schema !== undefined && schema !== DEFAULT_DB_SCHEMA_POSTGRES ? `${schema}.` : "";

const tableFlag = (from: string, to: string, schema: string | undefined): string =>
  `--rename-table ${schemaPrefix(schema)}${from}=${to}`;

const columnFlag = (table: string, from: string, to: string, schema: string | undefined): string =>
  `--rename-column ${schemaPrefix(schema)}${table}.${from}=${to}`;

const hasCol = (t: TableDescriptor | undefined, name: string): boolean =>
  t !== undefined && t.columns.some((c) => c.name === name);

function formatTableAndColumnsCommand(
  fromTable: string,
  fromCols: readonly ColumnDescriptor[],
  toTable: TableDescriptor,
  schema: string | undefined,
): string {
  const cols = pairTableColumnRenames(fromCols, toTable, schema).filter((c) => c.shapeChange === undefined);
  return [tableFlag(fromTable, toTable.name, schema), ...cols.map((c) => columnFlag(c.table, c.from, c.to, schema))].join(" ");
}

/** Exact parsed-name lookup for a model object (`Customer` or `acme::crm::Customer`). */
function findObjectsByModelName(name: string, schema: string | undefined, ctx: RenameDiagnosticsContext | undefined): ObjectMatch[] {
  if (ctx === undefined) return [];
  const out: ObjectMatch[] = [];
  const seen = new Set<string>();
  const add = (qualifiedTable: string, fqn: string): void => {
    if (!ctx.expectedTables.has(qualifiedTable)) return;
    const { schema: tSchema, table } = splitQualifiedTable(qualifiedTable);
    if (schema !== undefined && tSchema !== schema) return;
    if (name !== fqn && name !== shortObjectName(fqn)) return;
    const key = `${qualifiedTable}|${fqn}`;
    if (!seen.has(key)) { seen.add(key); out.push({ qualifiedTable, schema: tSchema, table, fqn }); }
  };
  for (const [qt, fqn] of ctx.provenance ?? []) add(qt, fqn);
  for (const [qc, full] of ctx.columnProvenance ?? []) {
    const dot = full.indexOf(".");
    const lastDot = qc.lastIndexOf(".");
    if (dot >= 0 && lastDot >= 0) add(qc.slice(0, lastDot), full.slice(0, dot));
  }
  return out;
}

/** Exact parsed-name lookup for a model field (`contactEmail` or `acme::crm::Customer.contactEmail`). */
function findFieldsByModelName(
  qualifiedTable: string,
  fieldName: string,
  ctx: RenameDiagnosticsContext | undefined,
  prefixMatch = false,
): FieldMatch[] {
  if (ctx?.columnProvenance === undefined) return [];
  const prefix = `${qualifiedTable}.`;
  const out: FieldMatch[] = [];
  for (const [qc, fullField] of ctx.columnProvenance) {
    if (!qc.startsWith(prefix)) continue;
    const column = qc.slice(prefix.length);
    if (!prefixMatch && column === fieldName) continue;
    const dot = fullField.indexOf(".");
    const fieldPath = dot >= 0 ? fullField.slice(dot + 1) : fullField;
    const matched = prefixMatch
      ? fieldPath.startsWith(`${fieldName}.`)
      : (fieldName === fieldPath || fieldName === fullField);
    if (matched) out.push({ column, fullField });
  }
  return out;
}

function isAlreadyApplied(s: MissingState): boolean {
  return !s.fromPending && !s.toPending && !s.consumedFrom && !s.consumedTo
    && !s.fromInActual && !s.fromInExpected && s.toInActual && s.toInExpected;
}

function describeMissing(noun: "table" | "column", fromLabel: string, toLabel: string, s: MissingState): string {
  if (isAlreadyApplied(s)) {
    return `${noun} "${fromLabel}" is not in the database and ${noun} "${toLabel}" already exists `
      + `in both the model and the database. If the rename was already applied, drop the flag`;
  }
  const fromPart = s.consumedFrom
    ? `${noun} "${fromLabel}" is not in the database (already claimed by an earlier rename declaration)`
    : s.fromInActual && s.fromInExpected ? `${noun} "${fromLabel}" is still declared in the metadata`
    : !s.fromInActual ? `${noun} "${fromLabel}" is not in the database`
    : `${noun} "${fromLabel}" is not being dropped`;
  const toPart = s.consumedTo
    ? `${noun} "${toLabel}" is not in the metadata (already claimed by an earlier rename declaration)`
    : s.toInActual && s.toInExpected ? `${noun} "${toLabel}" already exists in the database`
    : !s.toInExpected ? `${noun} "${toLabel}" is not in the metadata`
    : `${noun} "${toLabel}" is not being added`;
  if (!s.fromPending && !s.toPending) return `${fromPart} and ${toPart}`;
  return !s.fromPending ? fromPart : toPart;
}

function fallbackMissing(noun: "table" | "column", fromLabel: string, fromPending: boolean, toLabel: string, toPending: boolean): string {
  if (!fromPending && !toPending) return `${noun} "${fromLabel}" is not being dropped and ${noun} "${toLabel}" is not being added`;
  return !fromPending
    ? `${noun} "${fromLabel}" is not in the database (or is still declared in the metadata)`
    : `${noun} "${toLabel}" is not in the metadata (or already exists in the database)`;
}

function describeObjectMatches(input: string, matches: readonly ObjectMatch[]): string {
  if (matches.length === 1) {
    const m = matches[0]!;
    return `"${input}" is not a table.\nIt is the object ${m.fqn}, which is table ${m.qualifiedTable}.`;
  }
  return `"${input}" is not a table; it matches model objects: `
    + matches.map((m) => `${m.fqn} (table ${m.qualifiedTable})`).join(", ") + ".";
}

function describeFieldMatch(input: string, m: FieldMatch, tableId: string): string {
  return `"${input}" is not a column.\nIt is the field ${m.fullField}, which is column ${m.column}\nof table ${tableId}.`;
}

export function diagnoseTableRenameFailure(
  d: Extract<DeclaredRename, { kind: "table" }>,
  fromPending: boolean,
  toPending: boolean,
  availableDrops: readonly { tableName: string; schema: string | undefined; columns: ColumnDescriptor[] }[],
  availableCreates: readonly { table: TableDescriptor }[],
  consumedFromIds: ReadonlySet<string>,
  consumedToIds: ReadonlySet<string>,
  ctx: RenameDiagnosticsContext | undefined,
): DeclaredRenameError {
  const label = `declared table rename ${d.from} → ${d.to}`;
  if (ctx === undefined) {
    return new DeclaredRenameError(`${label} does not apply: ` + fallbackMissing("table", d.from, fromPending, d.to, toPending));
  }

  const schemaName = d.schema ?? DEFAULT_DB_SCHEMA_POSTGRES;
  const fromId = `${schemaName}.${d.from}`;
  const toId = `${schemaName}.${d.to}`;
  const fromMatches = !ctx.actualTables.has(fromId) && !ctx.expectedTables.has(fromId)
    ? findObjectsByModelName(d.from, d.schema, ctx) : [];
  const toMatches = !ctx.expectedTables.has(toId) && !ctx.actualTables.has(toId)
    ? findObjectsByModelName(d.to, d.schema, ctx) : [];

  if (fromMatches.length > 0 || toMatches.length > 0) {
    const introParts = [
      ...(fromMatches.length > 0 ? [describeObjectMatches(d.from, fromMatches)] : []),
      ...(toMatches.length > 0 ? [describeObjectMatches(d.to, toMatches)] : []),
    ];
    const fromCands = fromMatches.length > 0
      ? fromMatches.map((m) => ({ table: m.table, schema: m.schema }))
      : [{ table: d.from, schema: schemaName }];
    const toCands = toMatches.length > 0
      ? toMatches.map((m) => ({ table: m.table, schema: m.schema }))
      : [{ table: d.to, schema: schemaName }];

    const working: { drop: typeof availableDrops[number]; create: typeof availableCreates[number] }[] = [];
    for (const fc of fromCands) {
      for (const tc of toCands) {
        if (fc.schema !== tc.schema) continue;
        const dr = availableDrops.find((x) => x.tableName === fc.table && sameSchema(x.schema, fc.schema));
        const cr = availableCreates.find((x) => x.table.name === tc.table && sameSchema(x.table.schema, tc.schema));
        if (dr !== undefined && cr !== undefined) working.push({ drop: dr, create: cr });
      }
    }
    if (working.length === 1) {
      const { drop: dr, create: cr } = working[0]!;
      const cmd = formatTableAndColumnsCommand(dr.tableName, dr.columns, cr.table, cr.table.schema);
      return new DeclaredRenameError(`--rename-table takes database table names. ${introParts.join(" ")} Re-run with:\n\n    ${cmd}`, cmd);
    }

    // `to` resolved to one created table while `from` is not in the DB: if one table is dropped in that schema, name it.
    if (toMatches.length === 1 && fromMatches.length === 0) {
      const toObj = toMatches[0]!;
      const cr = availableCreates.find((x) => x.table.name === toObj.table && sameSchema(x.table.schema, toObj.schema));
      if (cr !== undefined) {
        const dropsInSchema = availableDrops.filter((x) => sameSchema(x.schema, toObj.schema));
        if (dropsInSchema.length === 1) {
          const dr = dropsInSchema[0]!;
          const cmd = formatTableAndColumnsCommand(dr.tableName, dr.columns, cr.table, cr.table.schema);
          return new DeclaredRenameError(
            `--rename-table takes database table names. ${introParts.join(" ")} `
            + `"${d.from}" is not a table in the database; the table being dropped is ${qualifiedDbName({ name: dr.tableName, schema: dr.schema })}. `
            + `If that table was renamed, re-run with:\n\n    ${cmd}`,
            cmd,
          );
        }
      }
    }

    if (fromCands.length === 1 && toCands.length === 1) {
      const rFrom = fromCands[0]!.table;
      const rTo = toCands[0]!.table;
      const rSchema = toMatches[0]?.schema ?? fromMatches[0]?.schema ?? schemaName;
      const rFromId = `${rSchema}.${rFrom}`;
      const rToId = `${rSchema}.${rTo}`;
      const detail = describeMissing("table", rFrom, rTo, {
        fromInActual: ctx.actualTables.has(rFromId),
        fromInExpected: ctx.expectedTables.has(rFromId),
        toInActual: ctx.actualTables.has(rToId),
        toInExpected: ctx.expectedTables.has(rToId),
        fromPending: availableDrops.some((x) => x.tableName === rFrom && sameSchema(x.schema, rSchema)),
        toPending: availableCreates.some((x) => x.table.name === rTo && sameSchema(x.table.schema, rSchema)),
        consumedFrom: consumedFromIds.has(rFromId),
        consumedTo: consumedToIds.has(rToId),
      });
      return new DeclaredRenameError(`--rename-table takes database table names. ${introParts.join(" ")} ${detail}`);
    }
    return new DeclaredRenameError(`--rename-table takes database table names. ${introParts.join(" ")}`);
  }

  return new DeclaredRenameError(
    `${label} does not apply: ` + describeMissing("table", d.from, d.to, {
      fromInActual: ctx.actualTables.has(fromId),
      fromInExpected: ctx.expectedTables.has(fromId),
      toInActual: ctx.actualTables.has(toId),
      toInExpected: ctx.expectedTables.has(toId),
      fromPending,
      toPending,
      consumedFrom: consumedFromIds.has(fromId),
      consumedTo: consumedToIds.has(toId),
    }),
  );
}

export function diagnoseColumnRenameFailure(
  d: Extract<DeclaredRename, { kind: "column" }>,
  fromPending: boolean,
  toPending: boolean,
  dropsByTable: ReadonlyMap<string, readonly { column: string }[]>,
  addsByTable: ReadonlyMap<string, readonly { column: ColumnDescriptor }[]>,
  consumedDrops: ReadonlySet<string>,
  consumedAdds: ReadonlySet<string>,
  changes: readonly Change[],
  ctx: RenameDiagnosticsContext | undefined,
): DeclaredRenameError {
  const label = `declared column rename ${d.table}.${d.from} → ${d.to}`;
  if (ctx === undefined) {
    return new DeclaredRenameError(`${label} does not apply: ` + fallbackMissing("column", `${d.table}.${d.from}`, fromPending, `${d.table}.${d.to}`, toPending));
  }

  const schemaName = d.schema ?? DEFAULT_DB_SCHEMA_POSTGRES;
  const rawTableId = `${schemaName}.${d.table}`;
  const renamedTo = ctx.renamedTables?.get(rawTableId);
  const rawExpected = ctx.expectedTables.get(rawTableId);
  const rawActual = ctx.actualTables.get(rawTableId) ?? ctx.predecessors?.get(rawTableId);

  // Resolve target table: renamed in Pass 1c, a model object name, or the given database table name.
  let targetTableId = rawTableId;
  let targetTableName = d.table;
  let targetSchema = d.schema;
  const intro: string[] = [];

  if (renamedTo !== undefined) {
    targetTableName = renamedTo;
    targetTableId = `${schemaName}.${renamedTo}`;
    targetSchema = ctx.expectedTables.get(targetTableId)?.schema ?? d.schema;
    intro.push(
      `--rename-column uses the table's new database name when the table is renamed in the same run. `
      + `Table "${rawTableId}" is being renamed to "${targetTableId}".`,
    );
  } else if (rawExpected === undefined && rawActual === undefined) {
    const objMatches = findObjectsByModelName(d.table, d.schema, ctx);
    if (objMatches.length > 1) {
      const working = objMatches.flatMap((m) => {
        const exp = ctx.expectedTables.get(m.qualifiedTable);
        const tf = !hasCol(exp, d.to) ? findFieldsByModelName(m.qualifiedTable, d.to, ctx) : [];
        const ff = !hasCol(exp, d.from) ? findFieldsByModelName(m.qualifiedTable, d.from, ctx) : [];
        const rFrom = ff.length === 1 ? ff[0]!.column : d.from;
        const rTo = tf.length === 1 ? tf[0]!.column : d.to;
        return dropsByTable.get(m.qualifiedTable)?.some((x) => x.column === rFrom)
          && addsByTable.get(m.qualifiedTable)?.some((x) => x.column.name === rTo)
          ? [columnFlag(m.table, rFrom, rTo, exp?.schema ?? (m.schema !== DEFAULT_DB_SCHEMA_POSTGRES ? m.schema : undefined))]
          : [];
      });
      const head = `--rename-column takes database table and column names. ${describeObjectMatches(d.table, objMatches)}`;
      return working.length === 1
        ? new DeclaredRenameError(`${head} Re-run with:\n\n    ${working[0]!}`, working[0]!)
        : new DeclaredRenameError(head);
    }
    if (objMatches.length === 1) {
      const obj = objMatches[0]!;
      targetTableId = obj.qualifiedTable;
      targetTableName = obj.table;
      targetSchema = ctx.expectedTables.get(obj.qualifiedTable)?.schema
        ?? (obj.schema !== DEFAULT_DB_SCHEMA_POSTGRES ? obj.schema : undefined);
      intro.push(`--rename-column takes database table and column names. ${describeObjectMatches(d.table, objMatches)}`);
    }
  }

  const expectedTable = ctx.expectedTables.get(targetTableId);
  const actualTable = ctx.actualTables.get(targetTableId) ?? ctx.predecessors?.get(targetTableId);
  if (expectedTable !== undefined && targetSchema === undefined) targetSchema = expectedTable.schema;

  // Resolve `from` and `to` against model field names on the resolved table.
  const fromField = expectedTable !== undefined && !hasCol(expectedTable, d.from)
    ? findFieldsByModelName(targetTableId, d.from, ctx)[0] : undefined;
  const toField = expectedTable !== undefined && !hasCol(expectedTable, d.to)
    ? findFieldsByModelName(targetTableId, d.to, ctx)[0] : undefined;
  const resolvedFrom = fromField?.column ?? d.from;
  const resolvedTo = toField?.column ?? d.to;

  if (fromField !== undefined) {
    intro.push(`${intro.length === 0 ? "--rename-column takes database column names. " : ""}${describeFieldMatch(d.from, fromField, targetTableId)}`);
  }
  if (toField !== undefined) {
    intro.push(`${intro.length === 0 ? "--rename-column takes database column names. " : ""}${describeFieldMatch(d.to, toField, targetTableId)}`);
  }

  // Flattened value-object field name (maps to multiple columns).
  if (toField === undefined && expectedTable !== undefined && !hasCol(expectedTable, d.to)) {
    const flat = findFieldsByModelName(targetTableId, d.to, ctx, true);
    if (flat.length > 0) {
      const cols = flat.map((f) => `${f.column} (${f.fullField})`).join(", ");
      return new DeclaredRenameError(
        `--rename-column takes database column names. "${d.to}" is not a column.\n`
        + `It is a flattened value-object field on table ${targetTableId}, mapped to columns: ${cols}.`,
      );
    }
  }

  const resolvedDrop = dropsByTable.get(targetTableId)?.some((x) => x.column === resolvedFrom) ?? false;
  const resolvedAdd = addsByTable.get(targetTableId)?.some((x) => x.column.name === resolvedTo) ?? false;

  if (intro.length > 0 && resolvedDrop && resolvedAdd) {
    const cmd = columnFlag(targetTableName, resolvedFrom, resolvedTo, targetSchema);
    return new DeclaredRenameError(`${intro.join(" ")} Re-run with:\n\n    ${cmd}`, cmd);
  }

  // Missing table cases (never "already applied").
  if (expectedTable === undefined && actualTable === undefined) {
    return new DeclaredRenameError(`${label} does not apply: table "${d.table}" is not in the metadata or the database`);
  }
  if (expectedTable === undefined) {
    const tr = suggestTableRenames(changes).find((r) => r.from === d.table && sameSchema(r.schema, schemaName));
    if (tr !== undefined) {
      const newId = `${schemaName}.${tr.to}`;
      const newExp = ctx.expectedTables.get(newId);
      const tf = !hasCol(newExp, d.to) ? findFieldsByModelName(newId, d.to, ctx)[0] : undefined;
      const rTo = tf?.column ?? d.to;
      if (hasCol(actualTable, d.from) && hasCol(newExp, rTo) && !hasCol(newExp, d.from)) {
        const fs = newExp?.schema ?? d.schema;
        const cmd = `${tableFlag(tr.from, tr.to, fs)} ${columnFlag(tr.to, d.from, rTo, fs)}`;
        return new DeclaredRenameError(
          `${label} does not apply: table "${d.table}" is not in the metadata (it is being dropped while table "${tr.to}" is created). `
          + `If both were renamed, re-run with:\n\n    ${cmd}`,
          cmd,
        );
      }
    }
    return new DeclaredRenameError(`${label} does not apply: table "${d.table}" is not in the metadata (it is being dropped)`);
  }
  if (actualTable === undefined) {
    const prefix = intro.length > 0 ? `${intro.join(" ")} ` : `${label} does not apply: `;
    return new DeclaredRenameError(`${prefix}table "${targetTableName}" is not in the database (it is being created)`);
  }

  const detail = describeMissing("column", `${targetTableName}.${resolvedFrom}`, `${targetTableName}.${resolvedTo}`, {
    fromInActual: hasCol(actualTable, resolvedFrom),
    fromInExpected: hasCol(expectedTable, resolvedFrom),
    toInActual: hasCol(actualTable, resolvedTo),
    toInExpected: hasCol(expectedTable, resolvedTo),
    fromPending: resolvedDrop,
    toPending: resolvedAdd,
    consumedFrom: consumedDrops.has(`${targetTableId}.${resolvedFrom}`),
    consumedTo: consumedAdds.has(`${targetTableId}.${resolvedTo}`),
  });
  return new DeclaredRenameError(intro.length > 0 ? `${intro.join(" ")} ${detail}` : `${label} does not apply: ${detail}`);
}
