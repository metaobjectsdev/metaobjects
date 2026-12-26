import type {
  Change, AmbiguousCallback, AmbiguousChange, AmbiguousResolution, AmbiguousTableColumnRename,
  ColumnDescriptor, DeclaredRename, TableDescriptor,
} from "../types.js";
import type { SqlType } from "../sql-type.js";
import { sqlTypeEquals } from "../sql-type.js";
import { DEFAULT_DB_SCHEMA_POSTGRES } from "@metaobjectsdev/metadata";
import type { ColumnProvenance, SchemaProvenance } from "../expected-schema.js";
import { DeclaredRenameError } from "../errors.js";
import { qualifiedDbName } from "../qualified-name.js";
import { schemaSpread } from "../schema-spread.js";
import { pairTableColumnRenames, shapeDifference, suggestTableRenames } from "./rename-suggestions.js";

const TABLE_RENAME_OVERLAP_THRESHOLD = 0.8;

/**
 * Model and schema context passed by `diff()` so declared-rename refusals and
 * ambiguous-rename diagnostics compare parsed names directly against the model and
 * database (no spelling closeness, no word lists).
 */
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

interface ObjectMatch {
  qualifiedTable: string;
  schema: string;
  table: string;
  fqn: string;
}

interface FieldMatch {
  column: string;
  fullField: string;
}

function shortObjectName(fqn: string): string {
  const idx = fqn.lastIndexOf("::");
  return idx >= 0 ? fqn.slice(idx + 2) : fqn;
}

function splitQualifiedTable(qualified: string): { schema: string; table: string } {
  const dot = qualified.indexOf(".");
  return dot >= 0
    ? { schema: qualified.slice(0, dot), table: qualified.slice(dot + 1) }
    : { schema: DEFAULT_DB_SCHEMA_POSTGRES, table: qualified };
}

function flagSchemaPrefix(schema: string | undefined): string {
  return schema !== undefined && schema !== DEFAULT_DB_SCHEMA_POSTGRES ? `${schema}.` : "";
}

function formatTableRenameFlag(from: string, to: string, schema: string | undefined): string {
  return `--rename-table ${flagSchemaPrefix(schema)}${from}=${to}`;
}

function formatColumnRenameFlag(table: string, from: string, to: string, schema: string | undefined): string {
  return `--rename-column ${flagSchemaPrefix(schema)}${table}.${from}=${to}`;
}

function hasColumn(table: TableDescriptor | undefined, name: string): boolean {
  return table !== undefined && table.columns.some((c) => c.name === name);
}

/**
 * Exact parsed-name lookup for a model object (`Customer` or `acme::crm::Customer`) among
 * expected tables. Checks both table owners (`provenance`) and TPH subtype owners recorded
 * in `columnProvenance`. Never uses spelling similarity.
 */
function findObjectsByModelName(
  name: string,
  schema: string | undefined,
  ctx: RenameDiagnosticsContext | undefined,
): ObjectMatch[] {
  if (ctx === undefined) return [];
  const matches: ObjectMatch[] = [];
  const seen = new Set<string>();

  if (ctx.provenance !== undefined) {
    for (const [qualifiedTable, fqn] of ctx.provenance) {
      if (!ctx.expectedTables.has(qualifiedTable)) continue;
      const { schema: tSchema, table } = splitQualifiedTable(qualifiedTable);
      if (schema !== undefined && tSchema !== schema) continue;
      if (name === fqn || name === shortObjectName(fqn)) {
        const key = `${qualifiedTable}|${fqn}`;
        if (!seen.has(key)) {
          seen.add(key);
          matches.push({ qualifiedTable, schema: tSchema, table, fqn });
        }
      }
    }
  }

  if (ctx.columnProvenance !== undefined) {
    for (const [qualifiedCol, fullField] of ctx.columnProvenance) {
      const dot = fullField.indexOf(".");
      if (dot < 0) continue;
      const ownerFqn = fullField.slice(0, dot);
      if (name !== ownerFqn && name !== shortObjectName(ownerFqn)) continue;
      const lastDot = qualifiedCol.lastIndexOf(".");
      if (lastDot < 0) continue;
      const qualifiedTable = qualifiedCol.slice(0, lastDot);
      if (!ctx.expectedTables.has(qualifiedTable)) continue;
      const { schema: tSchema, table } = splitQualifiedTable(qualifiedTable);
      if (schema !== undefined && tSchema !== schema) continue;
      const key = `${qualifiedTable}|${ownerFqn}`;
      if (!seen.has(key)) {
        seen.add(key);
        matches.push({ qualifiedTable, schema: tSchema, table, fqn: ownerFqn });
      }
    }
  }

  return matches;
}

/**
 * Exact parsed-name lookup for a model field (`contactEmail` or
 * `acme::crm::Customer.contactEmail`) on `qualifiedTable`. Excludes columns whose database
 * name is already identical to `fieldName`. Never uses spelling similarity.
 */
function findFieldsByModelName(
  qualifiedTable: string,
  fieldName: string,
  ctx: RenameDiagnosticsContext | undefined,
): FieldMatch[] {
  if (ctx?.columnProvenance === undefined) return [];
  const prefix = `${qualifiedTable}.`;
  const matches: FieldMatch[] = [];
  for (const [qualifiedCol, fullField] of ctx.columnProvenance) {
    if (!qualifiedCol.startsWith(prefix)) continue;
    const column = qualifiedCol.slice(prefix.length);
    if (column === fieldName) continue;
    const dot = fullField.indexOf(".");
    const fieldPath = dot >= 0 ? fullField.slice(dot + 1) : fullField;
    if (fieldName === fieldPath || fieldName === fullField) {
      matches.push({ column, fullField });
    }
  }
  return matches;
}

/**
 * Exact lookup for a flattened value-object field name (e.g. `billingAddress` when columns
 * are stored as `billing_address_street` → `acme::crm::Customer.billingAddress.street`).
 */
function findFlattenedParentMatches(
  qualifiedTable: string,
  fieldName: string,
  ctx: RenameDiagnosticsContext | undefined,
): FieldMatch[] {
  if (ctx?.columnProvenance === undefined) return [];
  const prefix = `${qualifiedTable}.`;
  const matches: FieldMatch[] = [];
  for (const [qualifiedCol, fullField] of ctx.columnProvenance) {
    if (!qualifiedCol.startsWith(prefix)) continue;
    const column = qualifiedCol.slice(prefix.length);
    const dot = fullField.indexOf(".");
    const fieldPath = dot >= 0 ? fullField.slice(dot + 1) : fullField;
    if (fieldPath.startsWith(`${fieldName}.`)) {
      matches.push({ column, fullField });
    }
  }
  return matches;
}

/**
 * Mutates `changes` in place: detects (drop-table, create-table) pairs whose
 * column sets have Jaccard similarity ≥ 0.8. Per spec §6.3.
 *
 * Must run BEFORE detectColumnRenames so a renamed table's columns aren't
 * scanned as orphaned drop/add pairs.
 *
 * Side-channel: diff() attaches `_columns` to drop-table changes so this
 * function has access to the dropped table's column list.
 */
export async function detectTableRenames(
  changes: Change[],
  onAmbiguous: AmbiguousCallback | undefined,
  declared: readonly DeclaredRename[] = [],
  ctx?: RenameDiagnosticsContext,
): Promise<void> {
  const indicesToRemove = new Set<number>();
  const renamesToInsert: { afterIdx: number; change: Change }[] = [];

  // The pending drop/create halves, collected ONCE — as the column pass collects its
  // dropsByTable/addsByTable first: declared renames and the heuristic resolve against
  // the same list, so "is this half pairable" has one definition (including the
  // `_columns` side-channel gate). Side-channel: diff() attaches `_columns` to
  // drop-table changes so the overlap test has the dropped table's column list.
  const drops: {
    idx: number; tableName: string; schema: string | undefined; columns: ColumnDescriptor[];
  }[] = [];
  const creates: { idx: number; table: TableDescriptor }[] = [];

  changes.forEach((c, idx) => {
    if (c.kind === "drop-table") {
      const aug = c as Change & { _columns?: ColumnDescriptor[] };
      if (aug._columns) drops.push({ idx, tableName: c.table, schema: c.schema, columns: aug._columns });
    } else if (c.kind === "create-table") {
      creates.push({ idx, table: c.table });
    }
  });

  // Track halves claimed by earlier declared renames so a duplicate declaration reports
  // truthfully instead of claiming "already applied".
  const consumedFromIds = new Set<string>();
  const consumedToIds = new Set<string>();

  // Declared renames first: the author has said these ARE renames, so the pair is resolved
  // without the overlap test and without asking, and the heuristic never sees either half.
  for (const d of declared) {
    if (d.kind !== "table") continue;
    const drop = drops.find((x) => !indicesToRemove.has(x.idx)
      && x.tableName === d.from && sameSchema(x.schema, d.schema));
    const create = creates.find((x) => !indicesToRemove.has(x.idx)
      && x.table.name === d.to && sameSchema(x.table.schema, d.schema));
    if (drop === undefined || create === undefined) {
      throw diagnoseTableRenameFailure(
        d,
        drop !== undefined,
        create !== undefined,
        drops.filter((x) => !indicesToRemove.has(x.idx)),
        creates.filter((x) => !indicesToRemove.has(x.idx)),
        consumedFromIds,
        consumedToIds,
        ctx,
      );
    }
    indicesToRemove.add(drop.idx).add(create.idx);
    consumedFromIds.add(qualifiedDbName({ name: drop.tableName, schema: drop.schema }));
    consumedToIds.add(qualifiedDbName(create.table));
    renamesToInsert.push({
      afterIdx: drop.idx,
      change: {
        kind: "rename-table", from: d.from, to: d.to,
        ...schemaSpread(drop.schema),
        status: { state: "allowed" },
      },
    });
  }

  const aborted: string[] = [];
  for (const drop of drops) {
    if (indicesToRemove.has(drop.idx)) continue; // consumed by a declared rename
    let bestOverlap = 0;
    let bestCreate: typeof creates[number] | undefined;
    for (const create of creates) {
      if (indicesToRemove.has(create.idx)) continue;
      // Only pair with creates in the SAME schema — cross-schema name collision
      // is not a rename, it's a distinct entity.
      if (!sameSchema(drop.schema, create.table.schema)) continue;
      const overlap = columnSetOverlap(drop.columns, create.table.columns);
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestCreate = create;
      }
    }
    if (!bestCreate || bestOverlap < TABLE_RENAME_OVERLAP_THRESHOLD) continue;

    const qualifiedTo = qualifiedDbName(bestCreate.table);
    const modelName = ctx?.provenance?.get(qualifiedTo);
    const pairedCols = pairTableColumnRenames(drop.columns, bestCreate.table, drop.schema);
    const columnRenames: AmbiguousTableColumnRename[] = pairedCols.map((cr) => {
      const colModel = ctx?.columnProvenance?.get(`${qualifiedTo}.${cr.to}`);
      return {
        from: cr.from,
        to: cr.to,
        ...(colModel !== undefined ? { modelName: colModel } : {}),
        ...(cr.shapeChange !== undefined ? { shapeChange: cr.shapeChange } : {}),
      };
    });

    const q: AmbiguousChange = {
      kind: "possible-table-rename",
      ...(drop.schema !== undefined ? { schema: drop.schema } : {}),
      from: { name: drop.tableName, columnCount: drop.columns.length },
      to: { name: bestCreate.table.name, columnCount: bestCreate.table.columns.length },
      columnOverlap: bestOverlap,
      ...(modelName !== undefined ? { modelName } : {}),
      ...(columnRenames.length > 0 ? { columnRenames } : {}),
    };
    const resolution: AmbiguousResolution = onAmbiguous ? await onAmbiguous(q) : "drop+add";
    if (resolution === "abort") {
      const modelSuffix = modelName !== undefined ? ` (object ${modelName})` : "";
      aborted.push(`${drop.tableName} → ${bestCreate.table.name}${modelSuffix}`);
      continue;
    }
    if (resolution === "rename") {
      indicesToRemove.add(drop.idx);
      indicesToRemove.add(bestCreate.idx);
      const renameChange: Change = {
        kind: "rename-table",
        from: drop.tableName,
        to: bestCreate.table.name,
        ...schemaSpread(drop.schema),
        status: { state: "allowed" },
      };
      renamesToInsert.push({ afterIdx: drop.idx, change: renameChange });
    }
  }

  if (aborted.length > 0) {
    throw new Error(`diff aborted by onAmbiguous: possible rename ${aborted.join("; ")}`);
  }

  if (indicesToRemove.size === 0) return;

  const insertByIdx = new Map<number, Change>();
  for (const r of renamesToInsert) insertByIdx.set(r.afterIdx, r.change);
  const result: Change[] = [];
  for (let i = 0; i < changes.length; i++) {
    if (insertByIdx.has(i)) result.push(insertByIdx.get(i)!);
    if (!indicesToRemove.has(i)) result.push(changes[i]!);
  }
  changes.length = 0;
  changes.push(...result);
}

function diagnoseTableRenameFailure(
  d: Extract<DeclaredRename, { kind: "table" }>,
  fromPending: boolean,
  toPending: boolean,
  availableDrops: readonly { tableName: string; schema: string | undefined; columns: ColumnDescriptor[] }[],
  availableCreates: readonly { table: TableDescriptor }[],
  consumedFromIds: ReadonlySet<string>,
  consumedToIds: ReadonlySet<string>,
  ctx: RenameDiagnosticsContext | undefined,
): DeclaredRenameError {
  const schemaName = d.schema ?? DEFAULT_DB_SCHEMA_POSTGRES;
  const fromId = `${schemaName}.${d.from}`;
  const toId = `${schemaName}.${d.to}`;
  const fromInActual = ctx?.actualTables.has(fromId) ?? false;
  const fromInExpected = ctx?.expectedTables.has(fromId) ?? false;
  const toInActual = ctx?.actualTables.has(toId) ?? false;
  const toInExpected = ctx?.expectedTables.has(toId) ?? false;
  const consumedFrom = consumedFromIds.has(fromId);
  const consumedTo = consumedToIds.has(toId);

  const toObjMatches = !toInExpected && !toInActual ? findObjectsByModelName(d.to, d.schema, ctx) : [];
  const fromObjMatches = !fromInActual && !fromInExpected ? findObjectsByModelName(d.from, d.schema, ctx) : [];

  if (toObjMatches.length > 0 || fromObjMatches.length > 0) {
    if (toObjMatches.length > 1 || fromObjMatches.length > 1) {
      const parts: string[] = [];
      if (fromObjMatches.length > 1) {
        parts.push(
          `"${d.from}" is not a table; it matches model objects: `
          + fromObjMatches.map((m) => `${m.fqn} (table ${m.qualifiedTable})`).join(", ") + ".",
        );
      } else if (fromObjMatches.length === 1) {
        const m = fromObjMatches[0]!;
        parts.push(`"${d.from}" is not a table. It is the object ${m.fqn}, which is table ${m.qualifiedTable}.`);
      }
      if (toObjMatches.length > 1) {
        parts.push(
          `"${d.to}" is not a table; it matches model objects: `
          + toObjMatches.map((m) => `${m.fqn} (table ${m.qualifiedTable})`).join(", ") + ".",
        );
      } else if (toObjMatches.length === 1) {
        const m = toObjMatches[0]!;
        parts.push(`"${d.to}" is not a table. It is the object ${m.fqn}, which is table ${m.qualifiedTable}.`);
      }
      // If exactly one (from, to) pair among the matched objects is pending, offer it.
      const fromCandidates = fromObjMatches.length > 0
        ? fromObjMatches.map((m) => ({ table: m.table, schema: m.schema }))
        : [{ table: d.from, schema: schemaName }];
      const toCandidates = toObjMatches.length > 0
        ? toObjMatches.map((m) => ({ table: m.table, schema: m.schema }))
        : [{ table: d.to, schema: schemaName }];
      const workingPairs: { drop: typeof availableDrops[number]; create: typeof availableCreates[number] }[] = [];
      for (const fc of fromCandidates) {
        for (const tc of toCandidates) {
          if (fc.schema !== tc.schema) continue;
          const dr = availableDrops.find((x) => x.tableName === fc.table && sameSchema(x.schema, fc.schema));
          const cr = availableCreates.find((x) => x.table.name === tc.table && sameSchema(x.table.schema, tc.schema));
          if (dr !== undefined && cr !== undefined) workingPairs.push({ drop: dr, create: cr });
        }
      }
      if (workingPairs.length === 1) {
        const { drop: dr, create: cr } = workingPairs[0]!;
        const flagSchema = cr.table.schema;
        const cmd = formatTableAndColumnsCommand(dr.tableName, dr.columns, cr.table, flagSchema);
        return new DeclaredRenameError(
          `--rename-table takes database table names. ${parts.join(" ")} Re-run with:\n\n    ${cmd}`,
          cmd,
        );
      }
      return new DeclaredRenameError(`--rename-table takes database table names. ${parts.join(" ")}`);
    }

    const toObj = toObjMatches[0];
    const fromObj = fromObjMatches[0];
    const parts: string[] = [];
    if (fromObj !== undefined) {
      parts.push(`"${d.from}" is not a table.\nIt is the object ${fromObj.fqn}, which is table ${fromObj.qualifiedTable}.`);
    }
    if (toObj !== undefined) {
      parts.push(`"${d.to}" is not a table.\nIt is the object ${toObj.fqn}, which is table ${toObj.qualifiedTable}.`);
    }

    const resolvedSchema = toObj?.schema ?? fromObj?.schema ?? schemaName;
    const resolvedFrom = fromObj?.table ?? d.from;
    const resolvedTo = toObj?.table ?? d.to;
    const resolvedDrop = availableDrops.find((x) => x.tableName === resolvedFrom && sameSchema(x.schema, resolvedSchema));
    const resolvedCreate = availableCreates.find((x) => x.table.name === resolvedTo && sameSchema(x.table.schema, resolvedSchema));

    if (resolvedDrop !== undefined && resolvedCreate !== undefined) {
      const cmd = formatTableAndColumnsCommand(
        resolvedDrop.tableName, resolvedDrop.columns, resolvedCreate.table, resolvedCreate.table.schema,
      );
      return new DeclaredRenameError(
        `--rename-table takes database table names. ${parts.join(" ")} Re-run with:\n\n    ${cmd}`,
        cmd,
      );
    }

    // `to` resolved to a table being created, and `from` is not in the database (e.g. old
    // object name no longer in metadata). If exactly one table is being dropped in that
    // schema, name it factually without guessing by spelling.
    if (resolvedCreate !== undefined && resolvedDrop === undefined) {
      const sameSchemaDrops = availableDrops.filter((x) => sameSchema(x.schema, resolvedSchema));
      if (sameSchemaDrops.length === 1) {
        const onlyDrop = sameSchemaDrops[0]!;
        const dropQualified = qualifiedDbName({ name: onlyDrop.tableName, schema: onlyDrop.schema });
        const cmd = formatTableAndColumnsCommand(
          onlyDrop.tableName, onlyDrop.columns, resolvedCreate.table, resolvedCreate.table.schema,
        );
        return new DeclaredRenameError(
          `--rename-table takes database table names. ${parts.join(" ")} `
          + `"${d.from}" is not a table in the database; the table being dropped is ${dropQualified}. `
          + `If that table was renamed, re-run with:\n\n    ${cmd}`,
          cmd,
        );
      }
      if (sameSchemaDrops.length > 1) {
        const list = sameSchemaDrops.map((x) => qualifiedDbName({ name: x.tableName, schema: x.schema })).join(", ");
        return new DeclaredRenameError(
          `--rename-table takes database table names. ${parts.join(" ")} `
          + `"${d.from}" is not a table in the database (tables being dropped: ${list}).`,
        );
      }
    }

    const resolvedFromId = `${resolvedSchema}.${resolvedFrom}`;
    const resolvedToId = `${resolvedSchema}.${resolvedTo}`;
    const alreadyApplied =
      ctx !== undefined
      && !consumedFromIds.has(resolvedFromId)
      && !consumedToIds.has(resolvedToId)
      && !ctx.actualTables.has(resolvedFromId)
      && !ctx.expectedTables.has(resolvedFromId)
      && ctx.actualTables.has(resolvedToId)
      && ctx.expectedTables.has(resolvedToId);
    if (alreadyApplied) {
      return new DeclaredRenameError(
        `--rename-table takes database table names. ${parts.join(" ")} `
        + `Table "${resolvedFrom}" is not in the database and table "${resolvedToId}" already exists in both `
        + `the model and the database. If the rename was already applied, drop the flag`,
      );
    }

    const detail = describeTableMissingState(
      resolvedFrom, resolvedTo,
      ctx?.actualTables.has(resolvedFromId) ?? false,
      ctx?.expectedTables.has(resolvedFromId) ?? false,
      ctx?.actualTables.has(resolvedToId) ?? false,
      ctx?.expectedTables.has(resolvedToId) ?? false,
      resolvedDrop !== undefined,
      resolvedCreate !== undefined,
      consumedFromIds.has(resolvedFromId),
      consumedToIds.has(resolvedToId),
    );
    return new DeclaredRenameError(`--rename-table takes database table names. ${parts.join(" ")} ${detail}`);
  }

  const label = `declared table rename ${d.from} → ${d.to}`;
  if (ctx === undefined) {
    return new DeclaredRenameError(`${label} does not apply: ` + fallbackUnresolvedReason(
      `table "${d.from}"`, fromPending, `table "${d.to}"`, toPending,
    ));
  }

  const alreadyApplied =
    !fromPending && !toPending && !consumedFrom && !consumedTo
    && !fromInActual && !fromInExpected && toInActual && toInExpected;
  if (alreadyApplied) {
    return new DeclaredRenameError(
      `${label} does not apply: table "${d.from}" is not in the database and table "${d.to}" already exists `
      + `in both the model and the database. If the rename was already applied, drop the flag`,
    );
  }

  return new DeclaredRenameError(
    `${label} does not apply: ` + describeTableMissingState(
      d.from, d.to, fromInActual, fromInExpected, toInActual, toInExpected,
      fromPending, toPending, consumedFrom, consumedTo,
    ),
  );
}

function formatTableAndColumnsCommand(
  fromTable: string,
  fromCols: readonly ColumnDescriptor[],
  toTable: TableDescriptor,
  schema: string | undefined,
): string {
  const colRenames = pairTableColumnRenames(fromCols, toTable, schema)
    .filter((cr) => cr.shapeChange === undefined);
  return [
    formatTableRenameFlag(fromTable, toTable.name, schema),
    ...colRenames.map((cr) => formatColumnRenameFlag(cr.table, cr.from, cr.to, schema)),
  ].join(" ");
}

function describeTableMissingState(
  from: string,
  to: string,
  fromInActual: boolean,
  fromInExpected: boolean,
  toInActual: boolean,
  toInExpected: boolean,
  fromPending: boolean,
  toPending: boolean,
  consumedFrom: boolean,
  consumedTo: boolean,
): string {
  const describeFrom = (): string => {
    if (consumedFrom) return `table "${from}" is not in the database (already claimed by an earlier rename declaration)`;
    if (fromInActual && fromInExpected) return `table "${from}" is still declared in the metadata`;
    if (!fromInActual) return `table "${from}" is not in the database`;
    return `table "${from}" is not being dropped`;
  };
  const describeTo = (): string => {
    if (consumedTo) return `table "${to}" is not in the metadata (already claimed by an earlier rename declaration)`;
    if (toInActual && toInExpected) return `table "${to}" already exists in the database`;
    if (!toInExpected) return `table "${to}" is not in the metadata`;
    return `table "${to}" is not being created`;
  };
  if (!fromPending && !toPending) return `${describeFrom()} and ${describeTo()}`;
  if (!fromPending) return describeFrom();
  return describeTo();
}

/** Fallback when `detectTableRenames` / `detectColumnRenames` is called directly without `ctx`. */
function fallbackUnresolvedReason(from: string, fromPending: boolean, to: string, toPending: boolean): string {
  if (!fromPending && !toPending) {
    return `${from} is not being dropped and ${to} is not being added`;
  }
  if (!fromPending) return `${from} is not in the database (or is still declared in the metadata)`;
  return `${to} is not in the metadata (or already exists in the database)`;
}

/**
 * Compare two schema strings, treating undefined as equivalent to "public" (Postgres default).
 * Used by the table-rename heuristic to avoid pairing drops and creates across schemas.
 */
function sameSchema(a: string | undefined, b: string | undefined): boolean {
  return (a ?? DEFAULT_DB_SCHEMA_POSTGRES) === (b ?? DEFAULT_DB_SCHEMA_POSTGRES);
}

function columnSetOverlap(a: ColumnDescriptor[], b: ColumnDescriptor[]): number {
  const aSet = new Set(a.map(colSig));
  const bSet = new Set(b.map(colSig));
  let intersection = 0;
  for (const x of aSet) if (bSet.has(x)) intersection++;
  const union = aSet.size + bSet.size - intersection;
  if (union === 0) return 0;
  return intersection / union;
}

function colSig(c: ColumnDescriptor): string {
  return `${c.name}|${c.sqlType.kind}|${c.nullable}`;
}

/**
 * Mutates `changes` in place: detects (drop-column 'old', add-column 'new') pairs
 * on the same table that match the rename heuristic. Per spec §6.2.
 *
 * For each candidate: invokes onAmbiguous (default 'drop+add' if absent).
 * - 'rename'  → replace the pair with a single rename-column Change.
 * - 'drop+add'→ leave both as-is.
 * - 'abort'   → throw.
 */
export async function detectColumnRenames(
  changes: Change[],
  onAmbiguous: AmbiguousCallback | undefined,
  declared: readonly DeclaredRename[] = [],
  ctx?: RenameDiagnosticsContext,
): Promise<void> {
  // Group drop-columns and add-columns by (schema, table) — same table name in
  // different schemas must not cross-pair. Key: schema-or-public . table.
  // Drop-columns carry side-channel _sqlType/_nullable fields added by diff().
  type TableKey = string;                  // "schema.table"; "public.<n>" if schema undefined
  type DropEntry = {
    idx: number; table: string; schema: string | undefined;
    column: string; sqlType: SqlType; nullable: boolean;
    // The live descriptor, carried so the declared loop can compare shapes without a
    // cast back into `changes`.
    restore: ColumnDescriptor | undefined;
  };
  type AddEntry = {
    idx: number; table: string; schema: string | undefined;
    column: ColumnDescriptor;
  };
  const keyOf = (table: string, schema: string | undefined): TableKey =>
    (schema ?? DEFAULT_DB_SCHEMA_POSTGRES) + "." + table;

  const dropsByTable = new Map<TableKey, DropEntry[]>();
  const addsByTable = new Map<TableKey, AddEntry[]>();

  changes.forEach((c, idx) => {
    if (c.kind === "drop-column") {
      const aug = c as Change & { _sqlType?: SqlType; _nullable?: boolean };
      if (aug._sqlType !== undefined && aug._nullable !== undefined) {
        const k = keyOf(c.table, c.schema);
        let arr = dropsByTable.get(k);
        if (!arr) { arr = []; dropsByTable.set(k, arr); }
        arr.push({
          idx, table: c.table, schema: c.schema,
          column: c.column, sqlType: aug._sqlType, nullable: aug._nullable,
          restore: c.restore,
        });
      }
    } else if (c.kind === "add-column") {
      const k = keyOf(c.table, c.schema);
      let arr = addsByTable.get(k);
      if (!arr) { arr = []; addsByTable.set(k, arr); }
      arr.push({ idx, table: c.table, schema: c.schema, column: c.column });
    }
  });

  const indicesToRemove = new Set<number>();
  const renamesToInsert: { afterIdx: number; change: Change }[] = [];
  const consumedDrops = new Set<string>();
  const consumedAdds = new Set<string>();

  // Declared renames first, as for tables. The pair must differ ONLY by name: the emitter
  // runs column alterations (stage 2) before renames (stage 3) and keys them by the new
  // name, so a type/nullability/default change cannot ride along in the same migration.
  for (const d of declared) {
    if (d.kind !== "column") continue;
    const k = keyOf(d.table, d.schema);
    const drop = dropsByTable.get(k)?.find((x) => x.column === d.from);
    const add = addsByTable.get(k)?.find((x) => x.column.name === d.to);
    const label = `declared column rename ${d.table}.${d.from} → ${d.to}`;
    if (drop === undefined || add === undefined) {
      throw diagnoseColumnRenameFailure(
        d,
        drop !== undefined,
        add !== undefined,
        dropsByTable,
        addsByTable,
        consumedDrops,
        consumedAdds,
        changes,
        ctx,
      );
    }
    const shapeChange = shapeDifference(drop.restore, add.column);
    if (shapeChange !== undefined) {
      throw new DeclaredRenameError(
        `${label} also changes its ${shapeChange}. One migration cannot rename a column and `
        + `change its shape: migrate the rename first with the old shape still declared, then `
        + `change the shape in a second migration`,
      );
    }
    indicesToRemove.add(drop.idx).add(add.idx);
    consumedDrops.add(`${k}.${d.from}`);
    consumedAdds.add(`${k}.${d.to}`);
    renamesToInsert.push({
      afterIdx: drop.idx,
      change: {
        kind: "rename-column", table: drop.table,
        ...schemaSpread(drop.schema),
        from: d.from, to: d.to, status: { state: "allowed" },
      },
    });
    dropsByTable.set(k, dropsByTable.get(k)!.filter((x) => x !== drop));
    addsByTable.set(k, addsByTable.get(k)!.filter((x) => x !== add));
  }

  const aborted: string[] = [];
  for (const [k, drops] of dropsByTable) {
    const adds = addsByTable.get(k) ?? [];
    for (const drop of drops) {
      // Find candidate adds matching same sqlType + same nullable + Levenshtein threshold.
      const candidates = adds.filter((a) =>
        sqlTypeEquals(a.column.sqlType, drop.sqlType)
        && a.column.nullable === drop.nullable
        && withinLevenshteinThreshold(drop.column, a.column.name),
      );
      if (candidates.length === 0) continue;

      // Pick the closest candidate (smallest distance).
      candidates.sort((a, b) =>
        levenshtein(drop.column, a.column.name) - levenshtein(drop.column, b.column.name),
      );
      const winner = candidates[0]!;

      const qualifiedTable = qualifiedDbName({ name: drop.table, schema: drop.schema });
      const modelName = ctx?.columnProvenance?.get(`${qualifiedTable}.${winner.column.name}`);

      const q: AmbiguousChange = {
        kind: "possible-column-rename",
        table: drop.table,
        ...(drop.schema !== undefined ? { schema: drop.schema } : {}),
        from: { name: drop.column, sqlType: drop.sqlType },
        to: { name: winner.column.name, sqlType: winner.column.sqlType },
        ...(modelName !== undefined ? { modelName } : {}),
      };

      const resolution: AmbiguousResolution = onAmbiguous
        ? await onAmbiguous(q)
        : "drop+add";

      if (resolution === "abort") {
        const modelSuffix = modelName !== undefined ? ` (field ${modelName})` : "";
        aborted.push(`${drop.table}.${drop.column} → ${drop.table}.${winner.column.name}${modelSuffix}`);
        continue;
      }
      if (resolution === "rename") {
        indicesToRemove.add(drop.idx);
        indicesToRemove.add(winner.idx);
        const renameChange: Change = {
          kind: "rename-column",
          table: drop.table,
          ...schemaSpread(drop.schema),
          from: drop.column,
          to: winner.column.name,
          status: { state: "allowed" },
        };
        renamesToInsert.push({ afterIdx: drop.idx, change: renameChange });
        // Remove winner from adds so it isn't paired again.
        const wIdx = adds.indexOf(winner);
        if (wIdx >= 0) adds.splice(wIdx, 1);
      }
      // 'drop+add' → no-op
    }
  }

  if (aborted.length > 0) {
    throw new Error(`diff aborted by onAmbiguous: possible rename ${aborted.join("; ")}`);
  }

  if (indicesToRemove.size === 0) return;

  // Build new array: filter out removed, insert renames at the right positions.
  const insertByIdx = new Map<number, Change>();
  for (const r of renamesToInsert) insertByIdx.set(r.afterIdx, r.change);

  const result: Change[] = [];
  for (let i = 0; i < changes.length; i++) {
    if (insertByIdx.has(i)) result.push(insertByIdx.get(i)!);  // insert rename in place of drop
    if (!indicesToRemove.has(i)) result.push(changes[i]!);
  }
  changes.length = 0;
  changes.push(...result);
}

function diagnoseColumnRenameFailure(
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
  const schemaName = d.schema ?? DEFAULT_DB_SCHEMA_POSTGRES;
  const tableId = `${schemaName}.${d.table}`;
  const label = `declared column rename ${d.table}.${d.from} → ${d.to}`;

  if (ctx === undefined) {
    return new DeclaredRenameError(`${label} does not apply: ` + fallbackUnresolvedReason(
      `column "${d.table}.${d.from}"`, fromPending, `column "${d.table}.${d.to}"`, toPending,
    ));
  }

  const expectedTable = ctx.expectedTables.get(tableId);
  const actualTable = ctx.actualTables.get(tableId) ?? ctx.predecessors?.get(tableId);

  // 1. Old table name passed in --rename-column when the table is renamed in this same run.
  const renamedTo = ctx.renamedTables?.get(tableId);
  if (renamedTo !== undefined) {
    const newTableId = `${schemaName}.${renamedTo}`;
    const newExpected = ctx.expectedTables.get(newTableId);
    const flagSchema = newExpected?.schema ?? d.schema;
    const toFields = !hasColumn(newExpected, d.to) ? findFieldsByModelName(newTableId, d.to, ctx) : [];
    const fromFields = !hasColumn(newExpected, d.from) ? findFieldsByModelName(newTableId, d.from, ctx) : [];
    const toField = toFields.length === 1 ? toFields[0] : undefined;
    const fromField = fromFields.length === 1 ? fromFields[0] : undefined;
    const resolvedFrom = fromField?.column ?? d.from;
    const resolvedTo = toField?.column ?? d.to;
    const newDrop = dropsByTable.get(newTableId)?.find((x) => x.column === resolvedFrom);
    const newAdd = addsByTable.get(newTableId)?.find((x) => x.column.name === resolvedTo);
    const parts = [
      `--rename-column uses the table's new database name when the table is renamed in the same run. `
      + `Table "${tableId}" is being renamed to "${newTableId}".`,
    ];
    if (fromField !== undefined) {
      parts.push(`"${d.from}" is not a column — it is the field ${fromField.fullField}, which is column ${fromField.column} of table ${newTableId}.`);
    }
    if (toField !== undefined) {
      parts.push(`"${d.to}" is not a column — it is the field ${toField.fullField}, which is column ${toField.column} of table ${newTableId}.`);
    }
    if (newDrop !== undefined && newAdd !== undefined) {
      const cmd = formatColumnRenameFlag(renamedTo, resolvedFrom, resolvedTo, flagSchema);
      return new DeclaredRenameError(`${parts.join(" ")} Re-run with:\n\n    ${cmd}`, cmd);
    }
    return new DeclaredRenameError(parts.join(" "));
  }

  // 2. Model object name passed instead of the database table name (e.g. `Customer.email=...`).
  if (expectedTable === undefined && actualTable === undefined) {
    const objMatches = findObjectsByModelName(d.table, d.schema, ctx);
    if (objMatches.length === 1) {
      const obj = objMatches[0]!;
      const objExpected = ctx.expectedTables.get(obj.qualifiedTable);
      const objActual = ctx.actualTables.get(obj.qualifiedTable) ?? ctx.predecessors?.get(obj.qualifiedTable);
      const flagSchema = objExpected?.schema ?? (obj.schema !== DEFAULT_DB_SCHEMA_POSTGRES ? obj.schema : undefined);

      const toFields = !hasColumn(objExpected, d.to) ? findFieldsByModelName(obj.qualifiedTable, d.to, ctx) : [];
      const fromFields = !hasColumn(objExpected, d.from) ? findFieldsByModelName(obj.qualifiedTable, d.from, ctx) : [];
      const toField = toFields.length === 1 ? toFields[0] : undefined;
      const fromField = fromFields.length === 1 ? fromFields[0] : undefined;
      const resolvedFrom = fromField?.column ?? d.from;
      const resolvedTo = toField?.column ?? d.to;

      const baseLines = [
        `--rename-column takes database table and column names. "${d.table}" is not a table.\n`
        + `It is the object ${obj.fqn}, which is table ${obj.qualifiedTable}.`,
      ];
      if (fromField !== undefined) {
        baseLines.push(`"${d.from}" is not a column — it is the field ${fromField.fullField}, which is column ${fromField.column} of table ${obj.qualifiedTable}.`);
      }
      if (toField !== undefined) {
        baseLines.push(`"${d.to}" is not a column — it is the field ${toField.fullField}, which is column ${toField.column} of table ${obj.qualifiedTable}.`);
      }
      const base = baseLines.join(" ");

      const objDrop = dropsByTable.get(obj.qualifiedTable)?.find((x) => x.column === resolvedFrom);
      const objAdd = addsByTable.get(obj.qualifiedTable)?.find((x) => x.column.name === resolvedTo);
      if (objDrop !== undefined && objAdd !== undefined) {
        const cmd = formatColumnRenameFlag(obj.table, resolvedFrom, resolvedTo, flagSchema);
        return new DeclaredRenameError(`${base} Re-run with:\n\n    ${cmd}`, cmd);
      }

      // Table itself is being created alongside a dropped table (both table and column renamed).
      if (objExpected !== undefined && objActual === undefined) {
        const tableSuggestion = suggestTableRenames(changes).find(
          (r) => r.to === obj.table && sameSchema(r.schema, obj.schema),
        );
        if (tableSuggestion !== undefined) {
          const dropActual = ctx.actualTables.get(qualifiedDbName({ name: tableSuggestion.from, schema: tableSuggestion.schema }));
          if (hasColumn(dropActual, resolvedFrom) && hasColumn(objExpected, resolvedTo) && !hasColumn(objExpected, resolvedFrom)) {
            const cmd = `${formatTableRenameFlag(tableSuggestion.from, tableSuggestion.to, flagSchema)} `
              + `${formatColumnRenameFlag(tableSuggestion.to, resolvedFrom, resolvedTo, flagSchema)}`;
            const droppedQualified = qualifiedDbName({ name: tableSuggestion.from, schema: tableSuggestion.schema });
            return new DeclaredRenameError(
              `${base} Table ${obj.qualifiedTable} is not in the database (table ${droppedQualified} is being dropped). `
              + `If both were renamed, re-run with:\n\n    ${cmd}`,
              cmd,
            );
          }
        }
        return new DeclaredRenameError(`${base} Table "${obj.table}" is not in the database (it is being created).`);
      }

      const objAlreadyApplied =
        objExpected !== undefined && objActual !== undefined
        && !consumedDrops.has(`${obj.qualifiedTable}.${resolvedFrom}`)
        && !consumedAdds.has(`${obj.qualifiedTable}.${resolvedTo}`)
        && !hasColumn(objActual, resolvedFrom) && !hasColumn(objExpected, resolvedFrom)
        && hasColumn(objActual, resolvedTo) && hasColumn(objExpected, resolvedTo);
      if (objAlreadyApplied) {
        return new DeclaredRenameError(
          `${base} Column "${obj.table}.${resolvedFrom}" is not in the database and column "${obj.table}.${resolvedTo}" `
          + `already exists in both the model and the database. If the rename was already applied, drop the flag`,
        );
      }

      const detail = describeColumnMissingState(
        obj.table, resolvedFrom, resolvedTo, objExpected, objActual,
        objDrop !== undefined, objAdd !== undefined,
        consumedDrops.has(`${obj.qualifiedTable}.${resolvedFrom}`),
        consumedAdds.has(`${obj.qualifiedTable}.${resolvedTo}`),
      );
      return new DeclaredRenameError(`${base} ${detail}`);
    }

    if (objMatches.length > 1) {
      const list = objMatches.map((m) => `${m.fqn} (table ${m.qualifiedTable})`).join(", ");
      const working: string[] = [];
      for (const m of objMatches) {
        const mExpected = ctx.expectedTables.get(m.qualifiedTable);
        const flagSchema = mExpected?.schema ?? (m.schema !== DEFAULT_DB_SCHEMA_POSTGRES ? m.schema : undefined);
        const tf = !hasColumn(mExpected, d.to) ? findFieldsByModelName(m.qualifiedTable, d.to, ctx) : [];
        const ff = !hasColumn(mExpected, d.from) ? findFieldsByModelName(m.qualifiedTable, d.from, ctx) : [];
        const rFrom = ff.length === 1 ? ff[0]!.column : d.from;
        const rTo = tf.length === 1 ? tf[0]!.column : d.to;
        if (
          dropsByTable.get(m.qualifiedTable)?.some((x) => x.column === rFrom)
          && addsByTable.get(m.qualifiedTable)?.some((x) => x.column.name === rTo)
        ) {
          working.push(formatColumnRenameFlag(m.table, rFrom, rTo, flagSchema));
        }
      }
      if (working.length === 1) {
        const cmd = working[0]!;
        return new DeclaredRenameError(
          `--rename-column takes database table and column names. "${d.table}" is not a table; `
          + `it matches model objects: ${list}. Re-run with:\n\n    ${cmd}`,
          cmd,
        );
      }
      return new DeclaredRenameError(
        `--rename-column takes database table and column names. "${d.table}" is not a table; `
        + `it matches model objects: ${list}.`,
      );
    }
  }

  // 3. Model field name passed instead of the database column name (e.g. `customers.email=contactEmail`).
  if (expectedTable !== undefined) {
    const flagSchema = expectedTable.schema ?? d.schema;
    const toFields = !hasColumn(expectedTable, d.to) ? findFieldsByModelName(tableId, d.to, ctx) : [];
    const fromFields = !hasColumn(expectedTable, d.from) ? findFieldsByModelName(tableId, d.from, ctx) : [];

    if (toFields.length > 0 || fromFields.length > 0) {
      const toField = toFields.length === 1 ? toFields[0] : undefined;
      const fromField = fromFields.length === 1 ? fromFields[0] : undefined;
      const resolvedFrom = fromField?.column ?? d.from;
      const resolvedTo = toField?.column ?? d.to;
      const resolvedDrop = dropsByTable.get(tableId)?.find((x) => x.column === resolvedFrom);
      const resolvedAdd = addsByTable.get(tableId)?.find((x) => x.column.name === resolvedTo);

      let intro: string;
      if (toField !== undefined && fromField === undefined) {
        intro =
          `--rename-column takes database column names. "${d.to}" is not a column.\n`
          + `It is the field ${toField.fullField}, which is column ${toField.column}\n`
          + `of table ${tableId}.`;
      } else if (fromField !== undefined && toField === undefined) {
        intro =
          `--rename-column takes database column names. "${d.from}" is not a column.\n`
          + `It is the field ${fromField.fullField}, which is column ${fromField.column}\n`
          + `of table ${tableId}.`;
      } else if (fromField !== undefined && toField !== undefined) {
        intro =
          `--rename-column takes database column names. "${d.from}" is not a column `
          + `(it is the field ${fromField.fullField}, column ${fromField.column} of table ${tableId}) `
          + `and "${d.to}" is not a column (it is the field ${toField.fullField}, column ${toField.column} of table ${tableId}).`;
      } else {
        const list = [...fromFields, ...toFields].map((f) => `${f.fullField} (column ${f.column})`).join(", ");
        intro = `--rename-column takes database column names. Matched model fields on table ${tableId}: ${list}.`;
      }

      if (resolvedDrop !== undefined && resolvedAdd !== undefined) {
        const cmd = formatColumnRenameFlag(d.table, resolvedFrom, resolvedTo, flagSchema);
        return new DeclaredRenameError(`${intro} Re-run with:\n\n    ${cmd}`, cmd);
      }

      const alreadyApplied =
        actualTable !== undefined
        && !consumedDrops.has(`${tableId}.${resolvedFrom}`)
        && !consumedAdds.has(`${tableId}.${resolvedTo}`)
        && !hasColumn(actualTable, resolvedFrom) && !hasColumn(expectedTable, resolvedFrom)
        && hasColumn(actualTable, resolvedTo) && hasColumn(expectedTable, resolvedTo);
      if (alreadyApplied) {
        return new DeclaredRenameError(
          `${intro} Column "${d.table}.${resolvedFrom}" is not in the database and column "${d.table}.${resolvedTo}" `
          + `already exists in both the model and the database. If the rename was already applied, drop the flag`,
        );
      }

      if (actualTable === undefined) {
        return new DeclaredRenameError(`${intro} Table "${d.table}" is not in the database (it is being created).`);
      }

      const detail = describeColumnMissingState(
        d.table, resolvedFrom, resolvedTo, expectedTable, actualTable,
        resolvedDrop !== undefined, resolvedAdd !== undefined,
        consumedDrops.has(`${tableId}.${resolvedFrom}`),
        consumedAdds.has(`${tableId}.${resolvedTo}`),
      );
      return new DeclaredRenameError(`${intro} ${detail}`);
    }

    // Flattened value-object parent field name (e.g. `billingAddress` → `billing_address_street`, `billing_address_city`).
    if (!hasColumn(expectedTable, d.to)) {
      const flatTo = findFlattenedParentMatches(tableId, d.to, ctx);
      if (flatTo.length > 0) {
        const cols = flatTo.map((f) => `${f.column} (${f.fullField})`).join(", ");
        return new DeclaredRenameError(
          `--rename-column takes database column names. "${d.to}" is not a column.\n`
          + `It is a flattened value-object field on table ${tableId}, mapped to columns: ${cols}.`,
        );
      }
    }
  }

  // 4. Table is being dropped (renamed without `--rename-table`).
  if (expectedTable === undefined && actualTable !== undefined) {
    const tableSuggestion = suggestTableRenames(changes).find(
      (r) => r.from === d.table && sameSchema(r.schema, schemaName),
    );
    if (tableSuggestion !== undefined) {
      const targetId = `${schemaName}.${tableSuggestion.to}`;
      const targetTable = ctx.expectedTables.get(targetId);
      const flagSchema = targetTable?.schema ?? d.schema;
      const toFields = !hasColumn(targetTable, d.to) ? findFieldsByModelName(targetId, d.to, ctx) : [];
      const toField = toFields.length === 1 ? toFields[0] : undefined;
      const resolvedTo = toField?.column ?? d.to;
      if (hasColumn(actualTable, d.from) && hasColumn(targetTable, resolvedTo) && !hasColumn(targetTable, d.from)) {
        const cmd = `${formatTableRenameFlag(tableSuggestion.from, tableSuggestion.to, flagSchema)} `
          + `${formatColumnRenameFlag(tableSuggestion.to, d.from, resolvedTo, flagSchema)}`;
        const fieldNote = toField !== undefined
          ? ` "${d.to}" is the field ${toField.fullField}, which is column ${toField.column} of table ${targetId}.`
          : "";
        return new DeclaredRenameError(
          `${label} does not apply: table "${d.table}" is not in the metadata `
          + `(it is being dropped while table "${tableSuggestion.to}" is created).${fieldNote} `
          + `If both were renamed, re-run with:\n\n    ${cmd}`,
          cmd,
        );
      }
    }
    return new DeclaredRenameError(`${label} does not apply: table "${d.table}" is not in the metadata (it is being dropped)`);
  }

  // 5. Fallback: exact comparison against expectedTables and actualTables.
  if (expectedTable === undefined && actualTable === undefined) {
    return new DeclaredRenameError(`${label} does not apply: table "${d.table}" is not in the metadata or the database`);
  }
  if (actualTable === undefined) {
    return new DeclaredRenameError(`${label} does not apply: table "${d.table}" is not in the database (it is being created)`);
  }

  const consumedDrop = consumedDrops.has(`${tableId}.${d.from}`);
  const consumedAdd = consumedAdds.has(`${tableId}.${d.to}`);
  const alreadyApplied =
    !fromPending && !toPending && !consumedDrop && !consumedAdd
    && !hasColumn(actualTable, d.from) && !hasColumn(expectedTable, d.from)
    && hasColumn(actualTable, d.to) && hasColumn(expectedTable, d.to);
  if (alreadyApplied) {
    return new DeclaredRenameError(
      `${label} does not apply: column "${d.table}.${d.from}" is not in the database and column "${d.table}.${d.to}" `
      + `already exists in both the model and the database. If the rename was already applied, drop the flag`,
    );
  }

  return new DeclaredRenameError(
    `${label} does not apply: ` + describeColumnMissingState(
      d.table, d.from, d.to, expectedTable, actualTable, fromPending, toPending, consumedDrop, consumedAdd,
    ),
  );
}

function describeColumnMissingState(
  table: string,
  from: string,
  to: string,
  expectedTable: TableDescriptor | undefined,
  actualTable: TableDescriptor | undefined,
  fromPending: boolean,
  toPending: boolean,
  consumedDrop: boolean,
  consumedAdd: boolean,
): string {
  const fromInActual = hasColumn(actualTable, from);
  const fromInExpected = hasColumn(expectedTable, from);
  const toInActual = hasColumn(actualTable, to);
  const toInExpected = hasColumn(expectedTable, to);
  const describeFrom = (): string => {
    if (consumedDrop) return `column "${table}.${from}" is not in the database (already claimed by an earlier rename declaration)`;
    if (fromInActual && fromInExpected) return `column "${table}.${from}" is still declared in the metadata`;
    if (!fromInActual) return `column "${table}.${from}" is not in the database`;
    return `column "${table}.${from}" is not being dropped`;
  };
  const describeTo = (): string => {
    if (consumedAdd) return `column "${table}.${to}" is not in the metadata (already claimed by an earlier rename declaration)`;
    if (toInActual && toInExpected) return `column "${table}.${to}" already exists in the database`;
    if (!toInExpected) return `column "${table}.${to}" is not in the metadata`;
    return `column "${table}.${to}" is not being added`;
  };
  if (!fromPending && !toPending) return `${describeFrom()} and ${describeTo()}`;
  if (!fromPending) return describeFrom();
  return describeTo();
}

function withinLevenshteinThreshold(a: string, b: string): boolean {
  const minLen = Math.min(a.length, b.length);
  const threshold = Math.max(2, Math.floor(minLen / 3));
  return levenshtein(a, b) <= threshold;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = new Array<number>(b.length + 1).fill(0);
  let curr = new Array<number>(b.length + 1).fill(0);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(curr[j - 1]! + 1, prev[j]! + 1, prev[j - 1]! + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[b.length]!;
}
