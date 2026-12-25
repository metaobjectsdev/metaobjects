// Append-only objects (ADR-0074): an `object.entity` marked `@appendOnly: true`.
//
// An append-only entity keeps its reads and its insert path, and loses every generated update,
// delete, upsert-that-updates and lifecycle transition. `@appendOnly` is inherited via `extends`
// like any attribute (ADR-0039 resolving accessor), and objects that share one table (a TPH
// hierarchy or two entities mapping to the same primary `source.rdb` table) are append-only
// together.

import type { MetaObject } from "./core/object/meta-object.js";
import type { MetaRoot } from "./shared/meta-root.js";
import { OBJECT_ATTR_APPEND_ONLY, OBJECT_ATTR_DISCRIMINATOR, OBJECT_SUBTYPE_ENTITY } from "./core/object/object-constants.js";
import { TYPE_SOURCE } from "./shared/base-types.js";
import {
  SOURCE_ATTR_KIND,
  SOURCE_ATTR_RESOURCE,
  SOURCE_ATTR_ROLE,
  SOURCE_KIND_TABLE,
  SOURCE_ROLE_PRIMARY,
  SOURCE_SUBTYPE_RDB,
} from "./persistence/source/source-constants.js";
import { resolveTableName, resolveTableSchema } from "./naming.js";
import { storageLevel } from "./tenancy.js";

interface AppendOnlyIndex {
  /** TPH storage roots that have at least one append-only member. */
  readonly tphLevels: ReadonlySet<MetaObject>;
  /** Physical primary table keys (`resource\0schema\0table`) of append-only entities. */
  readonly tables: ReadonlySet<string>;
}

const INDEX_CACHE = new WeakMap<MetaRoot, AppendOnlyIndex>();

function primaryTableKey(obj: MetaObject): string | undefined {
  // ADR-0039: resolving — children() walks the extends chain.
  const rdb = obj.children().find((s) => {
    if (s.type !== TYPE_SOURCE || s.subType !== SOURCE_SUBTYPE_RDB) return false;
    const role = s.attr(SOURCE_ATTR_ROLE);
    if (role !== undefined && role !== SOURCE_ROLE_PRIMARY) return false;
    const kind = s.attr(SOURCE_ATTR_KIND);
    return kind === undefined || kind === SOURCE_KIND_TABLE;
  });
  if (rdb === undefined) return undefined;
  const resource = rdb.attr(SOURCE_ATTR_RESOURCE);
  const schema = resolveTableSchema(obj) ?? "";
  const table = resolveTableName(obj);
  return `${typeof resource === "string" ? resource : ""}\u0000${schema}\u0000${table}`;
}

function isTphLevel(obj: MetaObject): boolean {
  const level = storageLevel(obj);
  const disc = level.ownAttr(OBJECT_ATTR_DISCRIMINATOR);
  return typeof disc === "string" && disc !== "";
}

function buildIndex(root: MetaRoot): AppendOnlyIndex {
  const cached = INDEX_CACHE.get(root);
  if (cached !== undefined) return cached;
  const tphLevels = new Set<MetaObject>();
  const tables = new Set<string>();
  for (const obj of root.objects()) {
    if (obj.subType !== OBJECT_SUBTYPE_ENTITY) continue;
    // ADR-0039: resolving — inherited @appendOnly: true counts.
    if (obj.attr(OBJECT_ATTR_APPEND_ONLY) !== true) continue;
    if (isTphLevel(obj)) tphLevels.add(storageLevel(obj));
    if (!obj.isAbstract) {
      const key = primaryTableKey(obj);
      if (key !== undefined) tables.add(key);
    }
  }
  const index: AppendOnlyIndex = { tphLevels, tables };
  INDEX_CACHE.set(root, index);
  return index;
}

/**
 * Whether `obj` is append-only (ADR-0074).
 *
 * True for an `object.entity` that carries `@appendOnly: true` (directly or inherited via
 * `extends`), or shares a table with one (either in the same TPH discriminator hierarchy or
 * mapping to the same primary `source.rdb` table).
 */
export function isAppendOnly(obj: MetaObject, root: MetaRoot = obj.root() as MetaRoot): boolean {
  if (obj.subType !== OBJECT_SUBTYPE_ENTITY) return false;
  // ADR-0039: resolving — inherited @appendOnly: true counts.
  if (obj.attr(OBJECT_ATTR_APPEND_ONLY) === true) return true;
  const index = buildIndex(root);
  if (index.tphLevels.size > 0 && isTphLevel(obj) && index.tphLevels.has(storageLevel(obj))) {
    return true;
  }
  if (index.tables.size > 0 && !obj.isAbstract) {
    const key = primaryTableKey(obj);
    if (key !== undefined && index.tables.has(key)) return true;
  }
  return false;
}
