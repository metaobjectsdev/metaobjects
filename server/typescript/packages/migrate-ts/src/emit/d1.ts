import type { Change, EmitResult, SchemaSnapshot, SnapshotMeta } from "../types.js";
import { renderSqlite, renderSqlitePart, frameIndexNameMoves, changeTable } from "./sqlite.js";
import { applyD1SafetyPass } from "./d1-safety-pass.js";
import {
  findReferencedRebuilds,
  D1ReferencedTableRebuildError,
  D1CyclicForeignKeyError,
  D1RenamedTableRebuildError,
} from "./d1-fk-refuse.js";
import { buildFkEdges, unionEdges } from "./fk-graph.js";
import { emitD1Cascade } from "./d1-cascade.js";
import { indexNameMoves } from "./index-name-moves.js";

const EMPTY_SCHEMA: SchemaSnapshot = { tables: [], views: [] };

export function renderD1(
  changes: readonly Change[],
  expectedSchema?: SchemaSnapshot,
  actualMeta?: SnapshotMeta,
  /** The actual (introspected) DB schema — enables the #241 FK-cascade rebuild. */
  actualSchema?: SchemaSnapshot,
): EmitResult {
  const sqliteResult = renderSqlite(changes, expectedSchema, actualMeta, actualSchema);

  // Trigger detection: is any recreated table the target of a foreign key in the
  // expected OR actual schema (a self-reference counts)? Only such rebuilds are
  // un-appliable on D1 — the recipe's `PRAGMA foreign_keys = OFF` is a no-op
  // inside D1's implicit transaction, so `DROP TABLE <referenced>` fails (#226).
  const edges = unionEdges(
    buildFkEdges(expectedSchema ?? EMPTY_SCHEMA),
    actualSchema ? buildFkEdges(actualSchema) : new Map<string, Set<string>>(),
  );
  const isReferenced = (t: string): boolean => {
    for (const parents of edges.values()) {
      if (parents.has(t)) return true;
    }
    return false;
  };
  const referenced = [...sqliteResult.recreatedTables].filter(isReferenced);

  // No referenced rebuild → byte-identical to the pre-#241 path.
  if (referenced.length === 0) {
    return {
      up: applyD1SafetyPass(sqliteResult.up),
      down: applyD1SafetyPass(sqliteResult.down),
      recreatedTables: sqliteResult.recreatedTables,
    };
  }

  // A referenced rebuild exists. Without the actual schema we cannot prove a
  // cascade is safe, so refuse exactly as #226 does — never emit an unproven one.
  if (actualSchema === undefined) {
    throw new D1ReferencedTableRebuildError(
      findReferencedRebuilds(sqliteResult.recreatedTables, expectedSchema ?? EMPTY_SCHEMA),
    );
  }

  // recreatedTables non-empty ⇒ renderSqlite already guaranteed expectedSchema.
  const cascade = emitD1Cascade(changes, expectedSchema!, actualSchema, sqliteResult.recreatedTables);
  if ("refuseCycle" in cascade) {
    throw new D1CyclicForeignKeyError(cascade.refuseCycle);
  }

  // Splice: the affected set is rebuilt by the cascade; every other change flows
  // through the native path, emitted AFTER the cascade so renamed parents exist
  // before any native CREATE TABLE referencing them. `defer_foreign_keys = ON`
  // persists across the whole implicit transaction, so FK checks defer to commit
  // where the final state is consistent.
  const { up: cascadeUp, downWarning, renderReverse, affected, handledViews } = cascade;
  const renamedInCascade = changes.filter(
    (c): c is Extract<Change, { kind: "rename-table" }> =>
      c.kind === "rename-table"
      && [c.from, c.to].some((t) => affected.has(t) || referenced.includes(t)),
  );
  if (renamedInCascade.length > 0) {
    throw new D1RenamedTableRebuildError(renamedInCascade.map(({ from, to }) => ({ from, to })));
  }
  // A diff-injected view drop/recreate for a view the cascade already owns must NOT
  // also flow through `rest` — the cascade emits it in the correct order (drop before
  // the table dance, create after), whereas `rest` runs after the whole cascade (#243).
  const viewNameOf = (c: Change): string | undefined => {
    if (c.kind === "drop-view") return c.view;
    if (c.kind === "create-view" || c.kind === "replace-view") return c.view.name;
    return undefined;
  };
  const nonAffected = changes.filter((c) => {
    const t = changeTable(c);
    if (t !== undefined && affected.has(t)) return false;
    const vn = viewNameOf(c);
    if (vn !== undefined && handledViews.has(vn)) return false;
    return true;
  });

  // Any non-affected table that an affected table transitively references in the
  // expected schema must receive its new table/columns/unique indexes BEFORE the
  // cascade copies rows into `__f_<table>`, or SQLite raises `foreign key mismatch`
  // / `no such table` during `INSERT INTO __f_<table>`.
  const parentsOfAffected = ancestorTables(affected, buildFkEdges(expectedSchema!));
  const preCreatedTables = new Set(
    nonAffected
      .filter((c): c is Extract<Change, { kind: "create-table" }> =>
        c.kind === "create-table" && parentsOfAffected.has(c.table.name))
      .map((c) => c.table.name),
  );
  const moves = indexNameMoves(changes);
  // An index redefined on a parent is dropped where it is re-added. A moved one is dropped
  // around the whole migration (frameIndexNameMoves); its old holder may get it back only
  // after the parents' columns, so the change belongs with theirs.
  const freesIndexName = (c: Change): boolean =>
    c.kind === "drop-index"
    && (moves.isDrop(c)
      || nonAffected.some((a) =>
        a.kind === "add-index" && a.table === c.table && a.index.name === c.index && parentsOfAffected.has(a.table)));
  const preChanges: Change[] = nonAffected.filter(freesIndexName);
  const postChanges: Change[] = [];
  for (const c of nonAffected) {
    if (freesIndexName(c)) continue;
    if (isPreCascadeParentChange(c, parentsOfAffected, preCreatedTables)) {
      preChanges.push(c);
    } else {
      postChanges.push(c);
    }
  }

  const preRest = preChanges.length > 0
    ? renderSqlitePart(preChanges, moves, expectedSchema, actualMeta, actualSchema)
    : undefined;
  const postRest = renderSqlitePart(postChanges, moves, expectedSchema, actualMeta, actualSchema);

  const cascadeDown = moves.none ? downWarning : renderReverse(preChanges);
  const whole = frameIndexNameMoves({
    up: [preRest?.up ?? "", cascadeUp, postRest.up].filter((s) => s.length > 0).join("\n\n"),
    down: [postRest.down, cascadeDown, preRest?.down ?? ""].filter((s) => s.length > 0).join("\n\n"),
    recreatedTables: new Set([
      ...affected,
      ...(preRest?.recreatedTables ?? []),
      ...postRest.recreatedTables,
    ]),
  }, moves);

  return { ...whole, up: applyD1SafetyPass(whole.up), down: applyD1SafetyPass(whole.down) };
}

/**
 * The migration files a D1 run writes, in the order they are applied: one, or two when a
 * renamed table must also be rebuilt with the tables that refer to it. The renames are then a
 * file of their own, and the rest is planned from the database as those leave it.
 */
export function renderD1Files(
  changes: readonly Change[],
  expectedSchema?: SchemaSnapshot,
  actualMeta?: SnapshotMeta,
  actualSchema?: SchemaSnapshot,
): EmitResult[] {
  try {
    return [renderD1(changes, expectedSchema, actualMeta, actualSchema)];
  } catch (err) {
    if (!(err instanceof D1RenamedTableRebuildError) || actualSchema === undefined) throw err;
  }
  const isRename = (c: Change): c is RenameTable => c.kind === "rename-table";
  const renames = changes.filter(isRename);
  const rest = changes.filter((c) => !isRename(c));
  return [
    renderD1(renames, expectedSchema, actualMeta, actualSchema),
    renderD1(rest, expectedSchema, actualMeta, withTablesRenamed(actualSchema, renames)),
  ];
}

type RenameTable = Extract<Change, { kind: "rename-table" }>;

/** `schema` as SQLite leaves it after the renames: foreign keys onto a renamed table follow it. */
function withTablesRenamed(schema: SchemaSnapshot, renames: readonly RenameTable[]): SchemaSnapshot {
  const names = new Map(renames.map((r) => [r.from, r.to] as const));
  return {
    ...schema,
    tables: schema.tables.map((t) => ({
      ...t,
      name: names.get(t.name) ?? t.name,
      foreignKeys: t.foreignKeys.map((fk) => ({ ...fk, refTable: names.get(fk.refTable) ?? fk.refTable })),
    })),
  };
}

/** Non-affected tables transitively referenced by `affected` along `edges` (child → parent). */
function ancestorTables(
  affected: ReadonlySet<string>,
  edges: ReadonlyMap<string, ReadonlySet<string>>,
): Set<string> {
  const ancestors = new Set<string>();
  const queue = [...affected];
  const visited = new Set<string>(affected);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const parent of edges.get(cur) ?? []) {
      if (visited.has(parent)) continue;
      visited.add(parent);
      if (!affected.has(parent)) ancestors.add(parent);
      queue.push(parent);
    }
  }
  return ancestors;
}

/** True for a native change on a non-affected parent that the cascade needs in place first. */
function isPreCascadeParentChange(
  c: Change,
  parentsOfAffected: ReadonlySet<string>,
  preCreatedTables: ReadonlySet<string>,
): boolean {
  switch (c.kind) {
    case "create-table":
      return parentsOfAffected.has(c.table.name);
    case "rename-table":
      return parentsOfAffected.has(c.to);
    case "add-column":
    case "rename-column":
    case "add-index":
      return parentsOfAffected.has(c.table);
    case "add-fk":
    case "drop-fk":
      return preCreatedTables.has(c.table);
    default:
      return false;
  }
}
