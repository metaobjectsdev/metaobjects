// Diagnostic messages for declared renames that do not match a pending drop+add pair.
// Every message is chosen by exact parsed-name comparison against the model provenance
// and the expected/actual database tables — never by spelling similarity or word lists.

import { DEFAULT_DB_SCHEMA_POSTGRES } from "@metaobjectsdev/metadata";
import type { ColumnProvenance, SchemaProvenance } from "../expected-schema.js";
import { DeclaredRenameError } from "../errors.js";
import type { Change, ColumnDescriptor, DeclaredRename, TableDescriptor } from "../types.js";
import {
  describeRenameChoices, formatRenameFlags, pairTableColumnRenames, renameConditionText, renameShapeNote, sameSchema,
  shapeDifference, suggestTableRenames, tableRenameChoices, tableRenameDecls,
} from "./rename-suggestions.js";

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

const hasCol = (t: TableDescriptor | undefined, name: string): boolean =>
  t !== undefined && t.columns.some((c) => c.name === name);

const columnFlag = (table: string, from: string, to: string, schema: string | undefined): string =>
  formatRenameFlags([{ kind: "column", table, ...(schema !== undefined ? { schema } : {}), from, to }]);

/** The note for a command that renames column `from` of the table `tableId` to `to`. */
function columnShapeNote(
  tableName: string,
  tableId: string,
  from: string,
  to: string,
  ctx: RenameDiagnosticsContext,
): string | undefined {
  const live = (ctx.actualTables.get(tableId) ?? ctx.predecessors?.get(tableId))?.columns.find((c) => c.name === from);
  const declared = ctx.expectedTables.get(tableId)?.columns.find((c) => c.name === to);
  const shapeChange = declared !== undefined ? shapeDifference(live, declared) : undefined;
  return renameShapeNote(tableName, [{ from, to, ...(shapeChange !== undefined ? { shapeChange } : {}) }]);
}

/** A refusal that ends in a command. A command that would be refused is not suggested as runnable. */
function rerunError(intro: string, cmd: string, note: string | undefined): DeclaredRenameError {
  const message = `${intro}\n\n    ${cmd}`;
  return note === undefined
    ? new DeclaredRenameError(message, cmd)
    : new DeclaredRenameError(`${message}\n\n${note}`);
}

function tableAndColumnsError(
  intro: string,
  fromTable: string,
  fromCols: readonly ColumnDescriptor[],
  toTable: TableDescriptor,
  schema: string | undefined,
  ctx: RenameDiagnosticsContext,
): DeclaredRenameError {
  const pairing = pairTableColumnRenames(fromCols, toTable, schema, ctx);
  const decls = tableRenameDecls({
    ...(schema !== undefined ? { schema } : {}), from: fromTable, to: toTable.name, ...pairing,
  });
  const cmd = formatRenameFlags(decls);
  const colDecls = decls.slice(1);
  const lead = colDecls.length > 0
    ? `${intro} If ${colDecls.map((c) => `${c.from} became ${c.to}`).join(" and ")}, re-run with:`
    : `${intro} Re-run with:`;
  const notes = [
    renameShapeNote(toTable.name, pairing.columnRenames),
    pairing.unpairedColumns !== undefined
      ? describeRenameChoices("column", pairing.unpairedColumns,
        `Add ${columnFlag(toTable.name, "<old>", "<new>", schema)} for each renamed column`)
      : undefined,
  ].filter((n) => n !== undefined);
  const message = `${lead}\n\n    ${cmd}`;
  return new DeclaredRenameError(notes.length > 0 ? `${message}\n\n${notes.join(" ")}` : message, cmd);
}

/** Exact parsed-name lookup for a model object (`Customer` or `acme::crm::Customer`). */
function findObjectsByModelName(name: string, schema: string | undefined, ctx: RenameDiagnosticsContext): ObjectMatch[] {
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
  ctx: RenameDiagnosticsContext,
  prefixMatch = false,
): FieldMatch[] {
  if (ctx.columnProvenance === undefined) return [];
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
    ? `an earlier rename declaration already claims ${noun} "${fromLabel}"`
    : s.fromInActual && s.fromInExpected ? `${noun} "${fromLabel}" is still declared in the metadata`
    : !s.fromInActual ? `${noun} "${fromLabel}" is not in the database`
    : `${noun} "${fromLabel}" is not being dropped`;
  const toPart = s.consumedTo
    ? `an earlier rename declaration already claims ${noun} "${toLabel}"`
    : s.toInActual && s.toInExpected ? `${noun} "${toLabel}" already exists in the database`
    : !s.toInExpected ? `${noun} "${toLabel}" is not in the metadata`
    : `${noun} "${toLabel}" is not being added`;
  if (!s.fromPending && !s.toPending) return `${fromPart} and ${toPart}`;
  return !s.fromPending ? fromPart : toPart;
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
  ctx: RenameDiagnosticsContext,
): DeclaredRenameError {
  const label = `declared table rename ${d.from} → ${d.to}`;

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
      return tableAndColumnsError(
        `--rename-table takes database table names. ${introParts.join(" ")}`,
        dr.tableName, dr.columns, cr.table, cr.table.schema, ctx,
      );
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
  ctx: RenameDiagnosticsContext,
): DeclaredRenameError {
  const label = `declared column rename ${d.table}.${d.from} → ${d.to}`;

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
          ? [{
            cmd: columnFlag(m.table, rFrom, rTo, exp?.schema ?? m.schema),
            note: columnShapeNote(m.table, m.qualifiedTable, rFrom, rTo, ctx),
          }]
          : [];
      });
      const head = `--rename-column takes database table and column names. ${describeObjectMatches(d.table, objMatches)}`;
      return working.length === 1
        ? rerunError(`${head} Re-run with:`, working[0]!.cmd, working[0]!.note)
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
    return rerunError(
      `${intro.join(" ")} Re-run with:`,
      columnFlag(targetTableName, resolvedFrom, resolvedTo, targetSchema),
      columnShapeNote(targetTableName, targetTableId, resolvedFrom, resolvedTo, ctx),
    );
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
        const sx = fs !== undefined ? { schema: fs } : {};
        const live = actualTable?.columns.find((c) => c.name === d.from);
        const declared = newExp?.columns.find((c) => c.name === rTo);
        const shapeChange = declared !== undefined ? shapeDifference(live, declared) : undefined;
        const decls: DeclaredRename[] = [
          { kind: "table", ...sx, from: tr.from, to: tr.to },
          { kind: "column", table: tr.to, ...sx, from: d.from, to: rTo },
        ];
        const cond = renameConditionText(decls);
        return rerunError(
          `${label} does not apply: table "${d.table}" is not in the metadata (it is being dropped while table "${tr.to}" is created). `
          + `${cond[0]!.toUpperCase()}${cond.slice(1)}, re-run with:`,
          formatRenameFlags(decls),
          renameShapeNote(tr.to, [{ from: d.from, to: rTo, ...(shapeChange !== undefined ? { shapeChange } : {}) }]),
        );
      }
    }
    const dropped = `${label} does not apply: table "${d.table}" is not in the metadata (it is being dropped)`;
    const choices = tr === undefined ? tableRenameChoices(changes, schemaName, ctx) : undefined;
    return new DeclaredRenameError(choices === undefined ? dropped : `${dropped}. ${describeRenameChoices(
      "table", choices, `Re-run with ${formatRenameFlags([{ kind: "table", schema: schemaName, from: "<old>", to: "<new>" }])}`,
    )}`);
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
