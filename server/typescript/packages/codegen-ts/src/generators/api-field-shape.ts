// api-field-shape.ts — the field SHAPES (name + TS type + optionality) the
// api-docs renderers attach to a unit's model / create-payload / update-payload /
// extractor-payload symbols. ACCURATE BY CONSTRUCTION: every shape REUSES the
// real generators' own field walks so the documented fields can never drift from
// the emitted code (the api-docs accuracy gate enforces the field-set match):
//
//   • model fields      → entity-file's inferred type. The TS type comes from
//     `fieldTsTypeString` (the SINGLE source of truth the value-object interface
//     emitter uses) and the optional/nullable rule from `isFieldRequired` (the
//     SAME rule the docs Storage/Constraints nullable column uses).
//   • create-payload     → `insertSchemaFields` (the EXACT field set + optionality
//     the zod InsertSchema emitter walks: auto-gen PK omitted, @mutability:"readOnly" omitted,
//     TPH discriminator pinned, @autoSet optional, else `fieldWillBeOptional`).
//   • update-payload     → `updateSchemaFields` (the UpdateSchema walk: TPH
//     discriminator + @autoSet-onCreate omitted, everything else optional).
//   • extractor-payload  → the referenced @payloadRef value-object's field
//     interface — the type `extract<Name>` returns — via the SAME
//     `fieldTsTypeString` mapping the VO interface emitter uses.

import {
  type MetaData,
  type MetaObject,
  type MetaField,
  FIELD_ATTR_REQUIRED,
  VALIDATOR_SUBTYPE_REQUIRED,
  isMetaObject,
  refTarget,
} from "@metaobjectsdev/metadata";
import { flatSurfaceFields } from "../flattened.js";
import { fieldTsTypeString } from "../templates/inferred-types.js";
import {
  insertSchemaFields,
  updateSchemaFields,
  type SchemaFieldShape,
} from "../templates/zod-validators.js";
import { key } from "../writer/ts-writer.js";
import { isApiWriteDenied, isCredentialField } from "../api-surface.js";

/** Whether a field is required: `@required` true or a `validator.required` child. The one
 *  rule for the documented model-field optionality. */
export function isFieldRequired(field: MetaField): boolean {
  if (field.attr(FIELD_ATTR_REQUIRED) === true) return true;
  return field.validators().some((v) => v.subType === VALIDATOR_SUBTYPE_REQUIRED);
}

/** One documented field in a model / payload shape. Structured so BOTH renderers
 *  (the human field table + the agent inline shape) format it without re-deriving. */
export interface FieldShape {
  /** The field name (the property key). */
  name: string;
  /** The field's name in a request and a response, when that is another one (`@jsonName`). */
  jsonName?: string;
  /** The TS type expression, e.g. `string`, `number`, `"active" | "archived"`,
   *  `Address[]`. Enum unions are inlined (self-contained for an agent). */
  type: string;
  /** Whether the property is optional in this shape (`name?: T`). */
  optional: boolean;
  /** A short note, e.g. `pinned "Bridge"` (TPH discriminator) or `server-set`
   *  (@autoSet). Undefined when there is nothing extra to say. */
  note?: string;
}

/**
 * The entity MODEL field shape — every field, with the value-object interface's
 * TS type and the docs nullable rule (optional iff not required and not the PK).
 * Mirrors `InferSelectModel` field-presence; the PK is reported required.
 */
export function modelFieldShapes(obj: MetaObject): FieldShape[] {
  // A credential is not on the wire, so it is not in the documented model either.
  return fieldShapesOf(obj, flatSurfaceFields(obj).filter((f) => !isCredentialField(f)));
}

function jsonNameOf(field: MetaField | undefined): Pick<FieldShape, "jsonName"> {
  return field === undefined || field.effectiveJsonName === field.name ? {} : { jsonName: field.effectiveJsonName };
}

function fieldShapesOf(obj: MetaObject, fields: readonly MetaField[]): FieldShape[] {
  const pkNames = new Set<string>(obj.primaryIdentity()?.fields ?? []);
  return fields.map((field: MetaField): FieldShape => {
    const isPk = pkNames.has(field.name);
    const required = isPk || isFieldRequired(field);
    return {
      name: field.name,
      ...jsonNameOf(field),
      type: fieldTsTypeString(obj.name, field),
      optional: !required,
    };
  });
}

/** Resolve a schema-field walk (insert/update) into a documented shape by
 *  pairing each schema field with its TS type (same `fieldTsTypeString` map). A
 *  TPH-pinned discriminator field documents the literal as its type. */
function shapesFromSchemaFields(obj: MetaObject, walk: SchemaFieldShape[]): FieldShape[] {
  const fieldByName = new Map<string, MetaField>(flatSurfaceFields(obj).map((f) => [f.name, f]));
  // The generated routes strip a write-denied field from the body, so it is not accepted.
  const accepted = walk.filter((sf) => {
    const f = fieldByName.get(sf.name);
    return f === undefined || !isApiWriteDenied(f);
  });
  return accepted.map((sf): FieldShape => {
    const field = fieldByName.get(sf.name);
    let type = field !== undefined ? fieldTsTypeString(obj.name, field) : "unknown";
    let note: string | undefined;
    if (sf.pinnedLiteral !== undefined) {
      type = JSON.stringify(sf.pinnedLiteral);
      note = `pinned ${type}`;
    } else if (sf.autoSet === true) {
      note = "server-set";
    }
    const shape: FieldShape = { name: sf.name, ...jsonNameOf(field), type, optional: sf.optional };
    if (note !== undefined) shape.note = note;
    return shape;
  });
}

/** The create-payload (InsertSchema) field shape — what `create<Name>` / POST
 *  accepts. */
export function createFieldShapes(obj: MetaObject): FieldShape[] {
  return shapesFromSchemaFields(obj, insertSchemaFields(obj));
}

/** The update-payload (UpdateSchema) field shape — what `update<Name>` / PATCH
 *  accepts (typically all-optional partial). */
export function updateFieldShapes(obj: MetaObject): FieldShape[] {
  return shapesFromSchemaFields(obj, updateSchemaFields(obj));
}

/**
 * The field shape of the value object a template reference attribute names
 * (`@payloadRef` / `@responseRef`), read as the loader bound it (ADR-0059 R7). Same
 * `fieldTsTypeString` mapping + `isFieldRequired` optionality the VO interface emitter
 * uses, so it matches the emitted type. Returns undefined when the ref does not resolve
 * to a loaded object.
 */
export function payloadFieldShapes(tmpl: MetaData, attrName: string): FieldShape[] | undefined {
  const vo = refTarget(tmpl, attrName);
  if (vo === undefined || !isMetaObject(vo)) return undefined;
  return fieldShapesOf(vo, vo.fields());
}

/** Format a list of field shapes as a compact inline TS object type, e.g.
 *  `{ name: string; status?: "active" | "archived" }`. Empty list → `{}`. */
export function inlineShape(fields: FieldShape[]): string {
  if (fields.length === 0) return "{}";
  const parts = fields.map((f) => `${f.name}${f.optional ? "?" : ""}: ${f.type}`);
  return `{ ${parts.join("; ")} }`;
}

/** {@link inlineShape} of a request or response body, whose keys are the JSON names. */
export function inlineJsonShape(fields: FieldShape[]): string {
  return inlineShape(fields.map((f) => (f.jsonName === undefined ? f : { ...f, name: key(f.jsonName) })));
}
