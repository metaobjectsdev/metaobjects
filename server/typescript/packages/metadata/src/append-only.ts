// Append-only objects (ADR-0074, preview): the `appendOnly` setting in .metaobjects/config.json,
// carried on the loaded root beside the other project settings. A listed object keeps its insert
// path and loses every generated update and delete, a lifecycle transition included, because a
// transition is an update.
//
// The refusals here are generator errors, never loader errors: a model is valid with or without
// the setting, and a project that lists nothing never reaches this module's checks.

import type { MetaData } from "./shared/meta-data.js";
import type { MetaRoot } from "./shared/meta-root.js";
import type { MetaObject } from "./core/object/meta-object.js";
import { storageLevel } from "./tenancy.js";

/** The `appendOnly` list of `.metaobjects/config.json`: objects by full name. */
export const CONFIG_KEY_APPEND_ONLY = "appendOnly";

/** The setting cannot be applied to this model. A generator turns it into its own error. */
export class AppendOnlyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AppendOnlyError";
  }
}

/** The append-only list of the tree `node` belongs to; empty when the project lists none. */
export function appendOnlyOf(node: MetaData): readonly string[] {
  return (node.root() as { appendOnly?: readonly string[] | undefined }).appendOnly ?? [];
}

const bindings = new WeakMap<readonly string[], { root: MetaRoot; levels: ReadonlySet<MetaObject> }>();

/** The listed objects, each at the level of its hierarchy that owns the table. */
function listedLevels(root: MetaRoot): ReadonlySet<MetaObject> {
  const names = appendOnlyOf(root);
  const cached = bindings.get(names);
  if (cached !== undefined && cached.root === root) return cached.levels;
  const levels = new Set<MetaObject>();
  for (const name of names) {
    const obj = root.findObject(name);
    if (obj === undefined) {
      throw new AppendOnlyError(
        `${CONFIG_KEY_APPEND_ONLY} names '${name}', which is no object in the model. ` +
          `Use its full name, for example "acme::ledger::Entry".`,
      );
    }
    levels.add(storageLevel(obj));
  }
  bindings.set(names, { root, levels });
  return levels;
}

/**
 * Whether the project lists `obj` as append-only. Types that share one table are append-only
 * together: listing one of them lists the table, since a row is reachable through each.
 */
export function isAppendOnly(obj: MetaObject, root: MetaRoot): boolean {
  if (appendOnlyOf(root).length === 0) return false;
  return listedLevels(root).has(storageLevel(obj));
}
