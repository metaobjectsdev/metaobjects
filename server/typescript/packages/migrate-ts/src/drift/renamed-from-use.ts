// What `meta verify --db` says about each `@renamedFrom` entry (ADR-0076): whether the one database
// it was given still needs it. An entry is needed only where the comparison read it, which is
// where it plans a rename: everywhere else the new name is there already, or the old one is not.
import { oldRelationNames } from "../expected-renames.js";
import { qualifiedDbName } from "../qualified-name.js";
import type { Change, OldNames, SchemaSnapshot } from "../types.js";

/** One old name written in the model that names a table, column or view of the governed schema. */
export interface RenamedFromUse {
  /** The model item that carries the attribute: `pkg::Object` or `pkg::Object.member`. */
  item: string;
  key: string;
  /** The old name as written. */
  oldName: string;
  /** This database still has the old name: `meta migrate` renames it, and needs the entry to. */
  needed: boolean;
}

export function renamedFromUses(
  expected: SchemaSnapshot,
  actual: SchemaSnapshot,
  changes: readonly Change[],
): RenamedFromUse[] {
  const uses = new Map<string, RenamedFromUse>();
  const note = (old: OldNames | undefined, renamed: boolean): void => {
    for (const c of old?.candidates ?? []) {
      const id = JSON.stringify([c.item, c.key, c.text]);
      const needed = renamed || uses.get(id)?.needed === true;
      uses.set(id, { item: c.item, key: c.key, oldName: c.text, needed });
    }
  };
  const liveViews = new Set(actual.views.map(qualifiedDbName));
  for (const t of expected.tables) {
    const table = qualifiedDbName(t);
    note(t.oldNames, changes.some((c) =>
      c.kind === "rename-table" && qualifiedDbName({ name: c.to, schema: c.schema }) === table));
    for (const column of t.columns) {
      note(column.oldNames, changes.some((c) => c.kind === "rename-column" && c.to === column.name
        && qualifiedDbName({ name: c.table, schema: c.schema }) === table));
    }
  }
  for (const v of expected.views) {
    note(v.oldNames, !liveViews.has(qualifiedDbName(v)) && oldRelationNames(v).some((n) => liveViews.has(n)));
  }
  return [...uses.values()];
}
