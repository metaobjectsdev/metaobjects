// The names table of a loaded object (ADR-0079): which JSON name each field has, which fields hold a
// document of another type, and the subtypes of a discriminator base. `jsonNamesOf` builds the table a
// metadata-driven caller converts with; the TypeScript code generator writes the same description as
// source text. Nothing else reads `@jsonName` to convert a value.

import type { MetaData } from "../../shared/meta-data.js";
import { isMetaObject } from "../../shared/node-guards.js";
import { refTarget } from "../../naming-refs.js";
import type { JsonNames, NestedJsonNames } from "../../json-names.js";
import type { MetaField } from "../field/meta-field.js";
import { FIELD_ATTR_OBJECT_REF, FIELD_SUBTYPE_MAP } from "../field/field-constants.js";
import type { MetaObject } from "./meta-object.js";
import { OBJECT_ATTR_DISCRIMINATOR, OBJECT_ATTR_DISCRIMINATOR_VALUE } from "./object-constants.js";

/** How one object's fields are named in JSON. */
export interface JsonNamesPlan {
  /** Every field, in the order the object lists them. */
  readonly fields: readonly { readonly name: string; readonly jsonName: string }[];
  /** The fields holding a document of a type with renamed fields. */
  readonly nested: readonly { readonly name: string; readonly target: MetaObject; readonly map: boolean }[];
  /** Set on a discriminator base with concrete subtypes. */
  readonly hierarchy?: {
    readonly discriminator: string;
    readonly subtypes: readonly { readonly value: string; readonly entity: MetaObject }[];
  };
}

/** The fields an object has on the caller's surface; a code generator that flattens a value object
 *  into its members passes its own. */
export type FieldsOf = (obj: MetaObject) => readonly MetaField[];

const effectiveFields: FieldsOf = (obj) => obj.fields();

/** The plan of an object, or undefined when no name in it, in its hierarchy or in a document it holds
 *  is changed: such an object needs no table, and its generated code has none. */
export function jsonNamesPlanOf(obj: MetaObject, fieldsOf: FieldsOf = effectiveFields): JsonNamesPlan | undefined {
  if (!isRenamed(obj, fieldsOf, new Set())) return undefined;
  const fields = fieldsOf(obj);
  const nested = fields.flatMap((field) => {
    const target = documentTypeOf(field);
    return target === undefined || !isRenamed(target, fieldsOf, new Set())
      ? []
      : [{ name: field.name, target, map: field.subType === FIELD_SUBTYPE_MAP }];
  });
  const discriminator = declaredDiscriminator(obj);
  const subtypes = discriminator === undefined ? [] : subtypesOf(obj);
  return {
    fields: fields.map((field) => ({ name: field.name, jsonName: field.effectiveJsonName })),
    nested,
    ...(discriminator === undefined || subtypes.length === 0 ? {} : { hierarchy: { discriminator, subtypes } }),
  };
}

/** The names table of a loaded object, or undefined when every name is the model's. */
export function jsonNamesOf(obj: MetaObject): JsonNames | undefined {
  return tableOf(obj, new Map());
}

/** The names of the document `field` holds, or undefined when it holds none or their names are the model's. */
export function documentNamesOf(field: MetaField): NestedJsonNames | undefined {
  const target = documentTypeOf(field);
  const names = target === undefined ? undefined : jsonNamesOf(target);
  return names === undefined ? undefined : { names: () => names, ...(field.subType === FIELD_SUBTYPE_MAP ? { map: true } : {}) };
}

function tableOf(obj: MetaObject, built: Map<MetaObject, JsonNames>): JsonNames | undefined {
  const known = built.get(obj);
  if (known !== undefined) return known;
  const plan = jsonNamesPlanOf(obj);
  if (plan === undefined) return undefined;
  const nested: Record<string, NestedJsonNames> = {};
  const subtypes: Record<string, JsonNames> = {};
  const table: JsonNames = {
    fields: Object.fromEntries(plan.fields.map((field) => [field.name, field.jsonName])),
    ...(plan.nested.length === 0 ? {} : { nested }),
    ...(plan.hierarchy === undefined ? {} : { discriminator: plan.hierarchy.discriminator, subtypes }),
  };
  built.set(obj, table);
  for (const { name, target, map } of plan.nested) {
    const names = tableOf(target, built);
    if (names !== undefined) nested[name] = { names: () => names, ...(map ? { map: true } : {}) };
  }
  for (const { value, entity } of plan.hierarchy?.subtypes ?? []) {
    const names = tableOf(entity, built);
    if (names !== undefined) subtypes[value] = names;
  }
  return table;
}

function isRenamed(obj: MetaObject, fieldsOf: FieldsOf, seen: Set<MetaObject>): boolean {
  if (seen.has(obj)) return false;
  seen.add(obj);
  const base = declaredDiscriminator(obj) === undefined ? discriminatorBaseOf(obj) : undefined;
  if (base !== undefined && isRenamed(base, fieldsOf, seen)) return true;
  if (declaredDiscriminator(obj) !== undefined && subtypesOf(obj).some(({ entity }) => isRenamed(entity, fieldsOf, seen))) return true;
  return fieldsOf(obj).some((field) => {
    if (field.jsonName !== undefined && field.jsonName !== field.name) return true;
    const target = documentTypeOf(field);
    return target !== undefined && isRenamed(target, fieldsOf, seen);
  });
}

function documentTypeOf(field: MetaField): MetaObject | undefined {
  const target = refTarget(field, FIELD_ATTR_OBJECT_REF);
  return target !== undefined && isMetaObject(target) ? target : undefined;
}

function declaredDiscriminator(obj: MetaData): string | undefined {
  // ADR-0039: own — `@discriminator` marks the level of a hierarchy that declares it.
  const field = obj.ownAttr(OBJECT_ATTR_DISCRIMINATOR);
  return typeof field === "string" && field !== "" ? field : undefined;
}

function discriminatorBaseOf(obj: MetaObject): MetaObject | undefined {
  for (let level = obj.superResolved; level !== undefined; level = level.superResolved) {
    if (declaredDiscriminator(level) !== undefined) return level as MetaObject;
  }
  return undefined;
}

function subtypesOf(base: MetaObject): { value: string; entity: MetaObject }[] {
  return base.root().children().filter(isMetaObject).flatMap((entity) => {
    // ADR-0039: own — a subtype declares its own `@discriminatorValue`.
    const value = entity.ownAttr(OBJECT_ATTR_DISCRIMINATOR_VALUE);
    return entity.isAbstract || typeof value !== "string" || value === "" || discriminatorBaseOf(entity) !== base
      ? []
      : [{ value, entity }];
  }).sort((a, b) => (a.entity.name < b.entity.name ? -1 : a.entity.name > b.entity.name ? 1 : 0));
}
