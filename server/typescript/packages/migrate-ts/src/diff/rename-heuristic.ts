import type {
  Change, AmbiguousCallback, AmbiguousChange, AmbiguousResolution, AmbiguousTableColumnRename,
  ColumnDescriptor, DeclaredRename, TableDescriptor,
} from "../types.js";
import type { SqlType } from "../sql-type.js";
import { sqlTypeEquals } from "../sql-type.js";
import { DEFAULT_DB_SCHEMA_POSTGRES } from "@metaobjectsdev/metadata";
import { DeclaredRenameError } from "../errors.js";
import { qualifiedDbName } from "../qualified-name.js";
import { schemaSpread } from "../schema-spread.js";
import {
  columnRenameChoices, pairTableColumnRenames, sameSchema, shapeDifference,
  suggestColumnRenames, suggestTableRenames, tableRenameChoices,
} from "./rename-suggestions.js";
import {
  diagnoseColumnRenameFailure,
  diagnoseTableRenameFailure,
  type RenameDiagnosticsContext,
} from "./rename-diagnostics.js";

export type { RenameDiagnosticsContext } from "./rename-diagnostics.js";

const TABLE_RENAME_OVERLAP_THRESHOLD = 0.8;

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
  declared: readonly DeclaredRename[] | undefined,
  ctx: RenameDiagnosticsContext,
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

  const consumedFromIds = new Set<string>();
  const consumedToIds = new Set<string>();

  // Declared renames first: the author has said these ARE renames, so the pair is resolved
  // without the overlap test and without asking, and the heuristic never sees either half.
  for (const d of declared ?? []) {
    if (d.kind !== "table") continue;
    // A half an earlier declaration already consumed is not pending: two declarations
    // sharing a name would otherwise both claim it, and one create would vanish.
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

  const pending = changes.filter((_, i) => !indicesToRemove.has(i));
  const certain = suggestTableRenames(pending);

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
    const modelName = ctx.provenance?.get(qualifiedTo);
    const sure = certain.find((r) => r.from === drop.tableName && r.to === bestCreate.table.name
      && sameSchema(r.schema, drop.schema));
    const columnRenames: AmbiguousTableColumnRename[] = (sure?.columnRenames ?? []).map((cr) => {
      const colModel = ctx.columnProvenance?.get(`${qualifiedTo}.${cr.to}`);
      return {
        from: cr.from,
        to: cr.to,
        ...(colModel !== undefined ? { modelName: colModel } : {}),
        ...(cr.shapeChange !== undefined ? { shapeChange: cr.shapeChange } : {}),
      };
    });
    const unpairedColumns = sure === undefined ? undefined
      : pairTableColumnRenames(drop.columns, bestCreate.table, drop.schema, ctx).unpairedColumns;
    const choices = sure !== undefined ? undefined : tableRenameChoices(pending, drop.schema, ctx) ?? {
      dropped: [drop.tableName],
      added: [{ name: bestCreate.table.name, ...(modelName !== undefined ? { modelName } : {}) }],
    };

    const q: AmbiguousChange = {
      kind: "possible-table-rename",
      ...(drop.schema !== undefined ? { schema: drop.schema } : {}),
      from: { name: drop.tableName, columnCount: drop.columns.length },
      to: { name: bestCreate.table.name, columnCount: bestCreate.table.columns.length },
      columnOverlap: bestOverlap,
      ...(modelName !== undefined ? { modelName } : {}),
      ...(columnRenames.length > 0 ? { columnRenames } : {}),
      ...(unpairedColumns !== undefined ? { unpairedColumns } : {}),
      ...(choices !== undefined ? { choices } : {}),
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
  declared: readonly DeclaredRename[] | undefined,
  ctx: RenameDiagnosticsContext,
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
  for (const d of declared ?? []) {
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

  const pending = changes.filter((_, i) => !indicesToRemove.has(i));
  const certain = suggestColumnRenames(pending);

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
      const modelName = ctx.columnProvenance?.get(`${qualifiedTable}.${winner.column.name}`);

      const sure = certain.find((r) => r.from === drop.column && r.to === winner.column.name
        && r.table === drop.table && sameSchema(r.schema, drop.schema));
      const choices = sure !== undefined
        ? undefined
        : columnRenameChoices(pending, drop.table, drop.schema, ctx) ?? {
          dropped: [drop.column],
          added: [{ name: winner.column.name, ...(modelName !== undefined ? { modelName } : {}) }],
        };

      const q: AmbiguousChange = {
        kind: "possible-column-rename",
        table: drop.table,
        ...(drop.schema !== undefined ? { schema: drop.schema } : {}),
        from: { name: drop.column, sqlType: drop.sqlType },
        to: { name: winner.column.name, sqlType: winner.column.sqlType },
        ...(modelName !== undefined ? { modelName } : {}),
        ...(sure?.shapeChange !== undefined ? { shapeChange: sure.shapeChange } : {}),
        ...(choices !== undefined ? { choices } : {}),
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
