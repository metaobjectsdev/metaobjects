// The names table of a loaded object (ADR-0079): which JSON name each field has, which fields hold a
// document of another type, and the subtypes of a discriminator base. `jsonNamesOf` builds the table a
// metadata-driven caller converts with; the TypeScript code generator writes the same description as
// source text. Nothing else reads `@jsonName` to convert a value.

import type { MetaData } from "../../shared/meta-data.js";
import { isMetaObject } from "../../shared/node-guards.js";
import { refTarget } from "../../naming-refs.js";
import type { JsonNames, NestedJsonNames } from "../../json-names.js";
import { jsonNamesPlan, jsonNamesTable, type JsonNamesPlan, type JsonNamesReader } from "../../json-names-table.js";
import type { MetaField } from "../field/meta-field.js";
import { FIELD_ATTR_OBJECT_REF, FIELD_SUBTYPE_MAP } from "../field/field-constants.js";
import type { MetaObject } from "./meta-object.js";
import { OBJECT_ATTR_DISCRIMINATOR, OBJECT_ATTR_DISCRIMINATOR_VALUE } from "./object-constants.js";

/** The fields an object has on the caller's surface; a code generator that flattens a value object
 *  into its members passes its own. */
export type FieldsOf = (obj: MetaObject) => readonly MetaField[];

function readerFor(fieldsOf: FieldsOf): JsonNamesReader<MetaObject> {
  return {
    fieldsOf: (obj) => fieldsOf(obj).map((field) => ({
      name: field.name,
      jsonName: field.effectiveJsonName,
      target: documentTypeOf(field),
      map: field.subType === FIELD_SUBTYPE_MAP,
    })),
    hierarchyOf: (obj) => {
      const discriminator = declaredDiscriminator(obj);
      return discriminator === undefined ? undefined : { discriminator, subtypes: subtypesOf(obj) };
    },
    baseOf: discriminatorBaseOf,
  };
}

const loaded = readerFor((obj) => obj.fields());

/** How `obj`'s fields are named in JSON, or undefined when it needs no table. */
export function jsonNamesPlanOf(obj: MetaObject, fieldsOf?: FieldsOf): JsonNamesPlan<MetaObject> | undefined {
  return jsonNamesPlan(fieldsOf === undefined ? loaded : readerFor(fieldsOf), obj);
}

/** The names table of a loaded object, or undefined when every name is the model's. */
export function jsonNamesOf(obj: MetaObject): JsonNames | undefined {
  return jsonNamesTable(loaded, obj);
}

/** The names of the document `field` holds, or undefined when it holds none or their names are the model's. */
export function documentNamesOf(field: MetaField): NestedJsonNames | undefined {
  const target = documentTypeOf(field);
  const names = target === undefined ? undefined : jsonNamesOf(target);
  return names === undefined ? undefined : { names: () => names, ...(field.subType === FIELD_SUBTYPE_MAP ? { map: true } : {}) };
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
