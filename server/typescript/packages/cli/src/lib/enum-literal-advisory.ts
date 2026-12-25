// Which declared enum members an authored file could be retyping, for the `enum-literal` rule of
// the anti-pattern scan (anti-patterns.ts). The model half lives here so the scan stays a plain
// text walk over a prepared list.

import { FIELD_SUBTYPE_ENUM } from "@metaobjectsdev/metadata";
import type { MetaRoot } from "@metaobjectsdev/metadata";
import { enumConstantNames, enumValues, pluralize } from "@metaobjectsdev/codegen-ts";

/** The `entity` generator's catalog name and the shipped factory's: it exports the constants. */
const ENTITY_GENERATOR_NAMES: ReadonlySet<string> = new Set(["entity", "entity-file"]);

export interface EnumLiteralField {
  /** The field's name, the property an object literal or a comparison spells. */
  readonly field: string;
  readonly members: ReadonlySet<string>;
  /** The generated constant (`OrderStatusEnum`). */
  readonly constant: string;
  /** True for source that names the owning object, its collection or the constant. */
  readonly mentionedIn: (text: string) => boolean;
}

/**
 * The model's enum fields that have a generated constant. None when the project does not wire the
 * `entity` generator (there is no constant to import) and none for a dependency's object.
 */
export function enumLiteralFields(
  root: MetaRoot,
  activeGeneratorNames: readonly string[],
  imported?: (fqn: string) => boolean,
): EnumLiteralField[] {
  if (!activeGeneratorNames.some((n) => ENTITY_GENERATOR_NAMES.has(n))) return [];
  const constants = enumConstantNames(root);
  const out: EnumLiteralField[] = [];
  for (const obj of root.objects()) {
    if (imported?.(obj.resolutionKey()) === true) continue;
    // `Order`, `order`, `orders`, `OrderStatusEnum`: a word that starts another one
    // (`orderBy`) is not a mention.
    const lower = obj.name.charAt(0).toLowerCase() + obj.name.slice(1);
    const plural = pluralize(obj.name);
    const words = [obj.name, lower, plural, plural.charAt(0).toLowerCase() + plural.slice(1)];
    for (const field of obj.fields()) {
      if (field.subType !== FIELD_SUBTYPE_ENUM) continue;
      const constant = constants.get(`${obj.resolutionKey()}.${field.name}`);
      const members = enumValues(field);
      if (constant === undefined || members === undefined) continue;
      const mention = new RegExp(`\\b(?:${[...words, constant].join("|")})\\b`);
      out.push({ field: field.name, members: new Set(members), constant, mentionedIn: (text) => mention.test(text) });
    }
  }
  return out;
}
