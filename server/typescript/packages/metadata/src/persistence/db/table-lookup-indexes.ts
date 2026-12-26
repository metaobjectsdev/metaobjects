// Which `index.lookup` declarations belong on an entity's physical table.
//
// Pure model walk (reads no database or migration state), so both `migrate-ts` and
// `codegen-ts` (including ejected Drizzle templates) share this one rule without pulling
// database packages into codegen.

import type { MetaIndex } from "../../core/index/meta-index.js";
import type { MetaObject } from "../../core/object/meta-object.js";
import {
  OBJECT_ATTR_DISCRIMINATOR,
  OBJECT_ATTR_DISCRIMINATOR_VALUE,
} from "../../core/object/object-constants.js";
import { TYPE_OBJECT } from "../../shared/base-types.js";
import type { MetaData } from "../../shared/meta-data.js";
import { isMetaObject } from "../../shared/node-guards.js";

/** One `index.lookup` folded onto a table, with the object that declared it and the holder that reached it. */
export interface TableLookupIndex {
  readonly lookup: MetaIndex;
  /** The declaring object (`entity`, an abstract intermediate level, or a concrete TPH subtype). */
  readonly declarer: MetaObject;
  /** `entity` or the concrete TPH subtype through which `lookup` reached this table. */
  readonly holder: MetaObject;
}

function discriminatorBaseOf(entity: MetaData): MetaData | undefined {
  let ancestor = entity.superResolved;
  while (ancestor !== undefined) {
    // ADR-0039 category 3: super-resolution walk — read each ancestor's OWN @discriminator.
    if (ancestor.ownAttr(OBJECT_ATTR_DISCRIMINATOR) !== undefined) return ancestor;
    ancestor = ancestor.superResolved;
  }
  return undefined;
}

function tphConcreteSubtypes(base: MetaObject, root: MetaData): MetaObject[] {
  // ADR-0039: effective attr — @discriminator may be inherited.
  if (base.attr(OBJECT_ATTR_DISCRIMINATOR) === undefined) return [];
  // ADR-0039: effective children — resolve rather than rely on root being unextended.
  return root.children().filter(
    (c): c is MetaObject =>
      c.type === TYPE_OBJECT &&
      !c.isAbstract &&
      // ADR-0039: effective attr — @discriminatorValue may be inherited (sub-subtype).
      c.attr(OBJECT_ATTR_DISCRIMINATOR_VALUE) !== undefined &&
      discriminatorBaseOf(c) === base,
  );
}

/**
 * Every `index.lookup` belonging on `entity`'s physical table: `entity`'s own effective
 * lookup indexes plus — when `entity` is a TPH `@discriminator` base — every concrete
 * subtype's effective lookup indexes at any depth (including abstract intermediate levels).
 * An index inherited from the base, an abstract intermediate, or a parent subtype is the
 * same `MetaIndex` node and is returned once; distinct declarations on sibling subtypes (or
 * a subtype and the base) stay separate so collision checks see them both.
 *
 * Shared by `migrate-ts` and `codegen-ts` so the migrated database and generated Drizzle
 * table agree on the exact same set of indexes.
 */
export function tableLookupIndexesOf(entity: MetaObject, root: MetaData): TableLookupIndex[] {
  const holders: MetaObject[] = [entity];
  if (entity.attr(OBJECT_ATTR_DISCRIMINATOR) !== undefined) {
    holders.push(...tphConcreteSubtypes(entity, root));
  }
  const seen = new Set<MetaData>();
  const out: TableLookupIndex[] = [];
  for (const holder of holders) {
    for (const lookup of holder.lookupIndexes()) {
      if (seen.has(lookup)) continue;
      seen.add(lookup);
      const declarer =
        holder !== entity && lookup.parent !== undefined && isMetaObject(lookup.parent)
          ? lookup.parent
          : holder;
      out.push({ lookup, declarer, holder });
    }
  }
  return out;
}
