// Which runtime constant the `entity` generator exports for each enum field.
//
// One answer for everything that NAMES the constant without emitting it: the agent schema
// page's constant column and `meta verify`'s enum-literal advisory. The naming itself stays
// with the emitters (`enumUnionAliasName`, `sharedEnumZodConstName`), so a name printed here
// is the name an import resolves.

import { FIELD_SUBTYPE_ENUM, OBJECT_ATTR_DISCRIMINATOR } from "@metaobjectsdev/metadata";
import type { MetaData, MetaRoot } from "@metaobjectsdev/metadata";
import { enumValues } from "./enum-meta.js";
import { sharedEnumForField } from "./enum-shared.js";
import { sharedEnumZodConstName } from "./templates/enums-file.js";
import { enumUnionAliasName } from "./templates/inferred-types.js";

/**
 * `<object FQN>.<field>` to the constant's name (`OrderStatusEnum`), for every enum field that
 * has one. A `@provided` enum has none: its type is hand-written code this package never sees.
 * An inherited TPH discriminator enum is listed once on its declaring base, not per subtype.
 *
 * `emittedName` is the run's own object naming (`RenderContext.valueObjectEmittedName`), which
 * qualifies two value objects that share a short name. Default: the object's name.
 */
export function enumConstantNames(
  root: MetaRoot,
  emittedName: (obj: MetaData) => string = (obj) => obj.name,
): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  for (const obj of root.objects()) {
    const discriminator = obj.attr(OBJECT_ATTR_DISCRIMINATOR);
    for (const field of obj.fields()) {
      if (field.subType !== FIELD_SUBTYPE_ENUM || (enumValues(field) ?? []).length === 0) continue;
      if (field.name === discriminator && field.parent !== obj) continue;
      if (sharedEnumForField(field)?.provided === true) continue;
      out.set(`${obj.resolutionKey()}.${field.name}`, sharedEnumZodConstName(enumUnionAliasName(emittedName(obj), field)));
    }
  }
  return out;
}
