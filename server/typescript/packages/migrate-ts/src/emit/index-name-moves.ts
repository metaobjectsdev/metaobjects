import type { Change } from "../types.js";

type DropIndex = Extract<Change, { kind: "drop-index" }>;

/**
 * The index names one migration takes from one table and gives to another.
 *
 * SQLite (and so D1) keeps index names per DATABASE, not per table, so a name must be free
 * before anything creates it again. The one rule, for both emitters and both directions:
 * every moved name is dropped before the first statement that could reuse it. The up opens by
 * dropping them from their old holders, the down by dropping them from their new ones. That
 * order needs no other sorting, and it covers two tables that swap names.
 */
export interface IndexNameMoves {
  /** True when no name moves: the emitters then write exactly what they always did. */
  readonly none: boolean;
  /** Names as their old holders spell them, dropped first by the up. */
  readonly oldNames: readonly string[];
  /** Names as their new holders spell them, dropped first by the down. */
  readonly newNames: readonly string[];
  /** The `drop-index` half of a move. */
  isDrop(c: Change): boolean;
  /** The `add-index` half of a move. */
  isAdd(c: Change): boolean;
  /**
   * Moved indexes the down can give back at once: the old holder has all their columns under
   * their old names already. The rest wait until the down has put those columns back.
   */
  readonly restorableFirst: ReadonlySet<DropIndex>;
}

/** SQLite compares identifiers without regard to ASCII case. */
const fold = (name: string): string => name.toLowerCase();

export function indexNameMoves(changes: readonly Change[]): IndexNameMoves {
  const newHolder = new Map<string, { table: string; name: string }>();
  for (const c of changes) {
    if (c.kind === "add-index") newHolder.set(fold(c.index.name), { table: c.table, name: c.index.name });
  }

  const drops = new Set<DropIndex>();
  const oldNames = new Map<string, string>();
  const noteOldHolder = (table: string, name: string): boolean => {
    const to = newHolder.get(fold(name));
    if (to === undefined || to.table === table) return false;
    oldNames.set(fold(name), name);
    return true;
  };
  for (const c of changes) {
    if (c.kind === "drop-index" && noteOldHolder(c.table, c.index)) drops.add(c);
    // A dropped table's indexes go with it, without a drop-index of their own.
    if (c.kind === "drop-table") for (const ix of c.restore?.indexes ?? []) noteOldHolder(c.table, ix.name);
  }

  return {
    none: oldNames.size === 0,
    oldNames: [...oldNames.values()],
    newNames: [...oldNames.keys()].map((k) => newHolder.get(k)!.name),
    isDrop: (c) => c.kind === "drop-index" && drops.has(c),
    isAdd: (c) => c.kind === "add-index" && oldNames.has(fold(c.index.name)),
    restorableFirst: new Set([...drops].filter((c) => hasItsOldColumns(c, changes))),
  };
}

function hasItsOldColumns(drop: DropIndex, changes: readonly Change[]): boolean {
  const ix = drop.restore;
  if (ix === undefined) return false;
  return !changes.some((c) => {
    if ((c.kind !== "drop-column" && c.kind !== "rename-column") || c.table !== drop.table) return false;
    // An expression or a WHERE may name any column, so it counts as naming this one.
    return ix.expr !== undefined || ix.where !== undefined
      || ix.columns.includes(c.kind === "drop-column" ? c.column : c.from);
  });
}
