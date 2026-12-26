import type { Change, IndexDescriptor, SchemaSnapshot, TableDescriptor } from "../types.js";
import {
  renderCreateTable,
  renderCreateIndex,
  renderCreateView,
  computeCarryColumns,
  changeTable,
  hasViewBody,
  planReverseCopy,
  renderRestoreView,
  quote,
  type CarryColumns,
} from "./sqlite.js";
import { buildFkEdges, unionEdges, affectedSet, topoOrder } from "./fk-graph.js";
import { liveViewReadsTable } from "../view-reads.js";

/**
 * Prefix for the transient rebuild tables the cascade recipe creates
 * (`__f_<table>`). Distinct from SQLite's own `__new_<table>` recreate temp so
 * the two recipes never collide.
 */
const TEMP_TABLE_PREFIX = "__f_";
/** Prefix for temporary unique indexes created on `__f_<table>` so child INSERTs satisfy non-PK FKs. */
const TEMP_INDEX_PREFIX = "__f_ix_";

/**
 * Result of the D1 FK-cascade emitter: either a validated cascade (with the
 * affected-table set so the dispatcher can partition the remaining changes) or a
 * refusal because the affected tables form a foreign-key cycle.
 */
export type D1CascadeResult =
  | {
      up: string;
      downWarning: string;
      /**
       * The same cascade aimed at the PREVIOUS shapes. `stillApplied` are the changes of
       * this migration the down reverses only after it, so a renamed parent table or column
       * is still under its new name when this runs.
       */
      renderReverse: (stillApplied: readonly Change[]) => string;
      affected: Set<string>;
      handledViews: Set<string>;
    }
  | { refuseCycle: string[] };

/**
 * Emit the D1-legal FK-cascade rebuild for a set of recreated tables and every
 * table transitively referencing them.
 *
 * On remote D1 the plain SQLite recreate-and-copy recipe fails: its `PRAGMA
 * foreign_keys = OFF` is a no-op inside D1's implicit transaction, so dropping a
 * referenced table raises "FOREIGN KEY constraint failed". This emitter instead
 * rebuilds the WHOLE affected set inside one implicit transaction, deferring FK
 * enforcement to commit via `PRAGMA defer_foreign_keys = ON`:
 *
 *   1. `PRAGMA defer_foreign_keys = ON;`
 *   2. CREATE `__f_<t>` for each affected `t` (FKs whose target is also affected
 *      are rewritten to the target's temp name).
 *   3. INSERT the carried columns from each old table into its temp.
 *   4. DROP the old tables referrers-first (reverse topological order).
 *   5. RENAME each temp to the real name parents-first (topological order),
 *      recreating that table's indexes immediately after its rename.
 *
 * No `BEGIN/COMMIT` and no `foreign_keys = OFF/ON` bracket: D1 runs the file in
 * one implicit transaction and the safety pass would strip the former anyway.
 *
 * `renderD1` only calls this when `actualSchema` is present, so it is required.
 */
export function emitD1Cascade(
  changes: readonly Change[],
  expectedSchema: SchemaSnapshot,
  actualSchema: SchemaSnapshot,
  recreatedTables: ReadonlySet<string>,
): D1CascadeResult {
  const edges = unionEdges(buildFkEdges(expectedSchema), buildFkEdges(actualSchema));
  const affectedAll = affectedSet(recreatedTables, edges);

  // Restrict to tables that EXIST in the actual DB. `affectedSet` walks the
  // expected edges too, so a brand-new table (created this migration) with an FK
  // into a rebuilt table is pulled in as a referrer — but it cannot be
  // INSERT...SELECTed or DROPped. New tables flow through the native "rest" path,
  // emitted after the cascade so the renamed parent already exists.
  const actualNames = new Set(actualSchema.tables.map((t) => t.name));
  const affected = new Set<string>([...affectedAll].filter((t) => actualNames.has(t)));

  const { order, cycle } = topoOrder(affected, edges);
  if (cycle) return { refuseCycle: cycle };

  const expectedByName = new Map(expectedSchema.tables.map((t) => [t.name, t] as const));
  const expectedTable = (name: string): TableDescriptor => {
    const d = expectedByName.get(name);
    if (!d) throw new Error(`expectedSchema missing table "${name}" needed for D1 FK-cascade`);
    return d;
  };
  // Views reading any affected table are stranded by the DROP/RENAME dance (a plain
  // recreate-and-copy of a base table breaks a dependent view mid-transaction, #243).
  // Drop them before the rebuild and recreate them after every table is back at its
  // final name. The dispatcher filters any diff-injected view change for these from the
  // native "rest" so they are not emitted twice / out of order.
  //
  // A view in the database is stranded by every affected table ITS body reads, and that
  // body may read one the expected view's `dependsOn` leaves out: a table the new body no
  // longer reads, or one an `@sql` body joins (ADR-0043). Such a view is the cascade's too
  // when the model still declares it (recreated below) or this migration drops it.
  const liveReaders = new Set(
    actualSchema.views
      .filter((v) => [...affected].some((t) => liveViewReadsTable(v, t)))
      .map((v) => v.name),
  );
  const changesOn = (t: string): Change[] => changes.filter((c) => changeTable(c) === t);
  const affectedViews = expectedSchema.views.filter((v) =>
    liveReaders.has(v.name) || (v.dependsOn ?? []).some((t) => affected.has(t)),
  );
  const handledViews = new Set(affectedViews.map((v) => v.name));
  for (const c of changes) {
    if (c.kind === "drop-view" && liveReaders.has(c.view)) handledViews.add(c.view);
  }

  const up = renderCascadeRebuild({
    order,
    affected,
    shapeOf: expectedTable,
    // A referrer-only table has no changes → carry every expected column.
    carryOf: (t) => computeCarryColumns(changesOn(t), expectedTable(t)),
    dropViews: [...handledViews],
    createViews: affectedViews.map(renderCreateView),
  });

  // The down the dispatcher uses unless an index name moves between tables: the cascade is
  // left in place. Name exactly which tables are left as they are, and which changes.
  // (D1 has no `meta migrate --rollback`; this sidecar is the hand-reversal brief.)
  const downWarning = [
    `-- WARNING: this down does NOT reverse the D1 foreign-key cascade rebuild of`,
    `-- ${order.map(quote).join(", ")}. Reverse by hand from the pre-migration schema:`,
    ...changes
      .filter((c) => { const t = changeTable(c); return t !== undefined && affected.has(t); })
      .map((c) => `--   ${c.kind} on ${quote(changeTable(c) as string)}`),
    `-- Rows are not lost by the rebuild itself; values in any column it dropped are.`,
  ].join("\n");

  const renderReverse = (stillApplied: readonly Change[]): string => {
    const actualByName = new Map(actualSchema.tables.map((t) => [t.name, t] as const));
    const previousTable = (name: string): TableDescriptor =>
      withCurrentParentNames(actualByName.get(name)!, affected, stillApplied);
    const copies = new Map(order.map((t) =>
      [t, planReverseCopy(t, changesOn(t), expectedTable(t), actualByName.get(t)!)] as const));
    const header = [
      `-- Reverses the D1 foreign-key cascade rebuild of ${order.map(quote).join(", ")}:`,
      `-- restores the previous shapes and copies the rows back.`,
      ...order.flatMap((t) => copies.get(t)!.notes.map((n) => `-- NOTE: ${quote(t)}: ${n}`)),
    ];
    const recipe = renderCascadeRebuild({
      order,
      affected,
      shapeOf: previousTable,
      carryOf: (t) => copies.get(t)!.carry,
      dropViews: [...handledViews],
      createViews: actualSchema.views
        .filter((v) => handledViews.has(v.name) && hasViewBody(v))
        .map(renderRestoreView),
    });
    return `${header.join("\n")}\n${recipe}`;
  };

  return { up, downWarning, renderReverse, affected, handledViews };
}

/**
 * `table` with its foreign keys naming the parents outside the cascade as they are called
 * right now. SQLite puts the old names back when the renames are reversed.
 */
function withCurrentParentNames(
  table: TableDescriptor,
  affected: ReadonlySet<string>,
  stillApplied: readonly Change[],
): TableDescriptor {
  const foreignKeys = table.foreignKeys.map((fk) => {
    if (affected.has(fk.refTable)) return fk;
    let refTable = fk.refTable;
    for (const c of stillApplied) if (c.kind === "rename-table" && c.from === fk.refTable) refTable = c.to;
    const renamed = new Map<string, string>();
    for (const c of stillApplied) if (c.kind === "rename-column" && c.table === refTable) renamed.set(c.from, c.to);
    return { ...fk, refTable, refColumns: fk.refColumns.map((col) => renamed.get(col) ?? col) };
  });
  return { ...table, foreignKeys };
}

interface CascadeRebuild {
  /** The affected tables, parents first. */
  order: readonly string[];
  affected: ReadonlySet<string>;
  /** The shape each table is rebuilt to. */
  shapeOf: (table: string) => TableDescriptor;
  carryOf: (table: string) => CarryColumns;
  dropViews: readonly string[];
  /** Rendered `CREATE VIEW` statements. */
  createViews: readonly string[];
}

/** The recipe {@link emitD1Cascade} documents, aimed at the shapes `shapeOf` gives. */
function renderCascadeRebuild({
  order, affected, shapeOf, carryOf, dropViews, createViews,
}: CascadeRebuild): string {
  const temp = (name: string): string => TEMP_TABLE_PREFIX + name;
  const stmts: string[] = [];

  for (const view of dropViews) stmts.push(`DROP VIEW IF EXISTS ${quote(view)};`);

  // Defer FK enforcement to commit — the D1-legal alternative to the (no-op) OFF bracket.
  stmts.push("PRAGMA defer_foreign_keys = ON;");

  // Non-PK unique indexes on affected tables that another affected table's FK targets.
  // SQLite does not inline secondary UNIQUE indexes into CREATE TABLE, so without a
  // temporary unique index on `__f_<parent>` before `INSERT INTO __f_<child>`, SQLite
  // raises `foreign key mismatch` during the copy. Dropped right after the real index
  // is recreated on the renamed parent.
  const tempIndexesByTable = collectReferencedNonPkUniqueIndexes(order, shapeOf);

  // CREATE temps. FK targets inside the affected set are rewritten to their temp
  // name (forward-refs are fine — SQLite resolves FK targets lazily); targets
  // outside the set keep their real name.
  for (const t of order) {
    const src = shapeOf(t);
    const clone: TableDescriptor = {
      ...src,
      name: temp(t),
      foreignKeys: src.foreignKeys.map((fk) =>
        affected.has(fk.refTable) ? { ...fk, refTable: temp(fk.refTable) } : fk,
      ),
    };
    stmts.push(renderCreateTable(clone));
    for (const ix of tempIndexesByTable.get(t) ?? []) {
      stmts.push(renderCreateIndex(temp(t), { ...ix, name: `${TEMP_INDEX_PREFIX}${ix.name}` }));
    }
  }

  // INSERT carried columns.
  for (const t of order) {
    const { insertCols, selectCols } = carryOf(t);
    if (insertCols.length > 0) {
      stmts.push(
        `INSERT INTO ${quote(temp(t))} (${insertCols.map(quote).join(", ")}) ` +
          `SELECT ${selectCols.map(quote).join(", ")} FROM ${quote(t)};`,
      );
    }
  }

  // DROP referrers-first (reverse topological order).
  for (const t of [...order].reverse()) {
    stmts.push(`DROP TABLE ${quote(t)};`);
  }

  // RENAME parents-first; recreate each table's indexes immediately after rename,
  // then drop any temporary unique index once its real replacement exists.
  for (const t of order) {
    stmts.push(`ALTER TABLE ${quote(temp(t))} RENAME TO ${quote(t)};`);
    for (const ix of shapeOf(t).indexes) {
      stmts.push(renderCreateIndex(t, ix));
    }
    for (const ix of tempIndexesByTable.get(t) ?? []) {
      stmts.push(`DROP INDEX ${quote(`${TEMP_INDEX_PREFIX}${ix.name}`)};`);
    }
  }

  // Recreate the dependent views now that every affected table is back at its final name.
  stmts.push(...createViews);

  return stmts.join("\n\n");
}

/**
 * Plain unique indexes on tables in `order` that back an FK of some table in `order`
 * (other than the target's primary key, which is already inline on `__f_<parent>`).
 */
function collectReferencedNonPkUniqueIndexes(
  order: readonly string[],
  expectedTable: (name: string) => TableDescriptor,
): Map<string, IndexDescriptor[]> {
  const inOrder = new Set(order);
  const colSet = (cols: readonly string[]): string => [...cols].sort().join("\u001f");
  const result = new Map<string, IndexDescriptor[]>();

  for (const t of order) {
    for (const fk of expectedTable(t).foreignKeys) {
      if (!inOrder.has(fk.refTable)) continue;
      const parent = expectedTable(fk.refTable);
      const wanted = colSet(fk.refColumns);
      if (parent.primaryKey.length > 0 && colSet(parent.primaryKey) === wanted) continue;
      const match = parent.indexes.find(
        (ix) => ix.unique && ix.where === undefined && ix.expr === undefined && colSet(ix.columns) === wanted,
      );
      if (match === undefined) continue;
      const list = result.get(parent.name) ?? [];
      if (!list.some((existing) => existing.name === match.name)) {
        list.push(match);
        result.set(parent.name, list);
      }
    }
  }
  return result;
}
