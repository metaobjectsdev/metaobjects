// How a names table is made from a model (ADR-0079), whichever form the model has: the loader's
// objects on a server, or the model a browser read from `GET /_meta`. A reader says what an object
// declares; the rules for when a table is needed and what it holds are here, once.

import type { JsonNames, NestedJsonNames } from "./json-names.js";

/** One field as a names table sees it. */
export interface JsonNamedField<O> {
  readonly name: string;
  readonly jsonName: string;
  /** The type of the document the field holds. */
  readonly target?: O | undefined;
  /** True when the field is a map of them. */
  readonly map: boolean;
}

/** The discriminator field of a base, and its concrete subtypes. */
export interface JsonNamesHierarchy<O> {
  readonly discriminator: string;
  readonly subtypes: readonly { readonly value: string; readonly entity: O }[];
}

/** What the table rules ask of a model. */
export interface JsonNamesReader<O> {
  fieldsOf(obj: O): readonly JsonNamedField<O>[];
  /** Set on an object that declares a discriminator. */
  hierarchyOf(obj: O): JsonNamesHierarchy<O> | undefined;
  /** The discriminator base an object extends. */
  baseOf(obj: O): O | undefined;
}

/** How one object's fields are named in JSON. */
export interface JsonNamesPlan<O> {
  /** Every field, in the order the object lists them. */
  readonly fields: readonly { readonly name: string; readonly jsonName: string }[];
  /** The fields holding a document of a type with renamed fields. */
  readonly nested: readonly { readonly name: string; readonly target: O; readonly map: boolean }[];
  /** Set on a discriminator base with concrete subtypes. */
  readonly hierarchy?: JsonNamesHierarchy<O>;
}

/** The plan of an object, or undefined when no name in it, in its hierarchy or in a document it holds
 *  is changed: such an object needs no table, and its generated code has none. */
export function jsonNamesPlan<O extends object>(reader: JsonNamesReader<O>, obj: O): JsonNamesPlan<O> | undefined {
  if (!isRenamed(reader, obj, new Set())) return undefined;
  const fields = reader.fieldsOf(obj);
  const hierarchy = reader.hierarchyOf(obj);
  return {
    fields: fields.map(({ name, jsonName }) => ({ name, jsonName })),
    nested: fields.flatMap(({ name, target, map }) =>
      target === undefined || !isRenamed(reader, target, new Set()) ? [] : [{ name, target, map }]),
    ...(hierarchy === undefined || hierarchy.subtypes.length === 0 ? {} : { hierarchy }),
  };
}

/** The names table of an object, or undefined when every name is the model's. */
export function jsonNamesTable<O extends object>(reader: JsonNamesReader<O>, obj: O): JsonNames | undefined {
  const built = new Map<O, JsonNames>();
  const tableOf = (type: O): JsonNames | undefined => {
    const known = built.get(type);
    if (known !== undefined) return known;
    const plan = jsonNamesPlan(reader, type);
    if (plan === undefined) return undefined;
    const nested: Record<string, NestedJsonNames> = {};
    const subtypes: Record<string, JsonNames> = {};
    const table: JsonNames = {
      fields: Object.fromEntries(plan.fields.map((field) => [field.name, field.jsonName])),
      ...(plan.nested.length === 0 ? {} : { nested }),
      ...(plan.hierarchy === undefined ? {} : { discriminator: plan.hierarchy.discriminator, subtypes }),
    };
    built.set(type, table);
    for (const { name, target, map } of plan.nested) {
      const names = tableOf(target);
      if (names !== undefined) nested[name] = { names: () => names, ...(map ? { map: true } : {}) };
    }
    for (const { value, entity } of plan.hierarchy?.subtypes ?? []) {
      const names = tableOf(entity);
      if (names !== undefined) subtypes[value] = names;
    }
    return table;
  };
  return tableOf(obj);
}

// A hierarchy is renamed as a whole: its base and every subtype have a table, or none has.
function isRenamed<O extends object>(reader: JsonNamesReader<O>, obj: O, seen: Set<O>): boolean {
  if (seen.has(obj)) return false;
  seen.add(obj);
  const hierarchy = reader.hierarchyOf(obj);
  const base = hierarchy === undefined ? reader.baseOf(obj) : undefined;
  if (base !== undefined && isRenamed(reader, base, seen)) return true;
  if (hierarchy?.subtypes.some(({ entity }) => isRenamed(reader, entity, seen)) === true) return true;
  return reader.fieldsOf(obj).some(({ name, jsonName, target }) =>
    jsonName !== name || (target !== undefined && isRenamed(reader, target, seen)));
}
