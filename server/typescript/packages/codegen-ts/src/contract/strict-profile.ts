// FR-022 — the strict profile: one schema every structured-output host accepts. It is the
// intersection of what they take, not a variant per host: the root is an object, every property is
// required and optional ones are `["T", "null"]`, every object closes with
// `additionalProperties: false`, and there is no `$ref`, no recursion and no constraint keyword.
// What a keyword said moves into `description`, where a model still reads it. The one bound the
// subset can state is a small `field.int` range: it is written as the closed set of its values.
//
// The shape is the one a model would fill in: the object's create shape where it has one, else its
// read shape. A strict document has no `$schema` or `$id`, because it is pasted into a request.

import type { MetaObject, MetaRoot } from "@metaobjectsdev/metadata";
import { FIELD_SUBTYPE_INT } from "@metaobjectsdev/metadata/constants";
import { type ContractShape, type JsonSchema, scalarSchema, withNull } from "./field-schema.js";
import { ContractEmitError, ERR_CONTRACT_STRICT_UNREPRESENTABLE } from "./contract-errors.js";
import { objectSchema, shapesOf } from "./object-schema.js";
import { tphPlan } from "../templates/tph-discriminator.js";

/** What each dropped keyword becomes in `description`. */
const KEYWORD_PROSE: readonly (readonly [string, string])[] = [
  ["format", "Format"],
  ["pattern", "Pattern"],
  ["minLength", "Minimum length"],
  ["maxLength", "Maximum length"],
  ["minimum", "Minimum"],
  ["maximum", "Maximum"],
  ["minItems", "Minimum items"],
  ["maxItems", "Maximum items"],
];

/** The largest `field.int` range written as an `enum`, unless the project sets another. */
export const DEFAULT_MAX_INTEGER_ENUM_VALUES = 16;

export interface StrictSchemaOptions {
  /** A `field.int` whose declared range holds at most this many values is written as an `enum` of
   *  them; a wider one keeps its bounds as prose. `0` writes no such enum. Default: 16. */
  readonly maxIntegerEnumValues?: number;
}

/** Pointers handed out while building, back to the object and shape each one names. */
type Pointers = Map<string, { target: MetaObject; shape: ContractShape }>;

interface Walk {
  readonly root: MetaRoot;
  readonly owner: MetaObject;
  readonly pointers: Pointers;
  readonly maxIntegerEnumValues: number;
  /** The objects being inlined, outermost first: meeting one again is a cycle. */
  readonly stack: readonly MetaObject[];
  /** The property path from the owner, for the refusal to name. */
  readonly at: readonly string[];
}

function unrepresentable(walk: Walk, why: string): ContractEmitError {
  const at = walk.at.length === 0 ? "" : ` (at '${walk.at.join(".")}')`;
  return new ContractEmitError(
    ERR_CONTRACT_STRICT_UNREPRESENTABLE,
    `'${walk.owner.resolutionKey()}' has no strict schema: ${why}${at}. Leave it out with the generator's filter option.`,
  );
}

/** `description`, with what the dropped keywords said appended to it. */
function proseOf(schema: JsonSchema, extra: readonly string[] = []): JsonSchema {
  const parts = typeof schema.description === "string" ? [schema.description] : [];
  for (const [keyword, label] of KEYWORD_PROSE) {
    // `int64` and its kin size a number for a code generator. They say nothing to a model.
    if (keyword === "format" && soleType(schema) !== "string") continue;
    if (schema[keyword] !== undefined) parts.push(`${label}: ${String(schema[keyword])}.`);
  }
  parts.push(...extra);
  return parts.length === 0 ? {} : { description: parts.join(" ") };
}

/** The first type that is not null: a strict scalar has one type, plus null when optional. */
function soleType(schema: JsonSchema): unknown {
  return Array.isArray(schema.type) ? schema.type.find((t) => t !== "null") : schema.type;
}

function isNullable(schema: JsonSchema): boolean {
  return Array.isArray(schema.type) && schema.type.includes("null");
}

function strictOfObject(schema: JsonSchema, walk: Walk): JsonSchema {
  if (schema.additionalProperties !== undefined) throw unrepresentable(walk, "a map has keys no schema can list");
  if (schema.properties === undefined) throw unrepresentable(walk, "an open object has properties no schema can list");
  const declared = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
  const properties: Record<string, JsonSchema> = {};
  for (const [name, value] of Object.entries(schema.properties as Record<string, JsonSchema>)) {
    const strict = strictOf(value, { ...walk, at: [...walk.at, name] });
    properties[name] = declared.has(name) ? strict : withNull(strict);
  }
  return {
    ...(schema.title !== undefined && { title: schema.title }),
    ...proseOf(schema),
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

/** Every value a `field.int` with a declared minimum and maximum can hold, or undefined when there
 *  are more than `limit` of them. A long and a currency are `int64`, and keep their prose. */
function smallIntegerRange(schema: JsonSchema, limit: number): number[] | undefined {
  const { format, minimum, maximum } = schema;
  if (format !== scalarSchema(FIELD_SUBTYPE_INT).format) return undefined;
  if (typeof minimum !== "number" || typeof maximum !== "number") return undefined;
  const first = Math.ceil(minimum);
  const count = Math.floor(maximum) - first + 1;
  if (count < 1 || count > limit) return undefined;
  return Array.from({ length: count }, (_, i) => first + i);
}

function strictOfScalar(schema: JsonSchema, walk: Walk): JsonSchema {
  const nullable = isNullable(schema);
  const type = soleType(schema);
  // `inet`'s anyOf is two formats on one string.
  const formats = Array.isArray(schema.anyOf) ? schema.anyOf.map((f) => (f as JsonSchema).format) : [];
  const range = smallIntegerRange(schema, walk.maxIntegerEnumValues);
  // The enum says what the bounds said, so they are not repeated as prose.
  const { minimum: _min, maximum: _max, ...unbounded } = schema;
  const prose = proseOf(range === undefined ? schema : unbounded, formats.length > 0 ? [`Format: ${formats.join(" or ")}.`] : []);
  const values = range === undefined ? schema.enum : nullable ? [...range, null] : range;
  return {
    ...prose,
    type: nullable ? [type, "null"] : type,
    ...(values !== undefined && { enum: values }),
  };
}

function inlineRef(ref: string, walk: Walk): JsonSchema {
  const pointer = walk.pointers.get(ref);
  if (pointer === undefined) throw new Error(`strict profile: no object behind '${ref}'.`);
  const { target, shape } = pointer;
  if (walk.stack.includes(target)) {
    const cycle = [...walk.stack, target].map((o) => o.name).join(" -> ");
    throw unrepresentable(walk, `its shape is recursive (${cycle})`);
  }
  return strictOf(buildRaw(target, shape, walk.root, walk.pointers), { ...walk, stack: [...walk.stack, target] });
}

/** One schema, as the strict subset states it. */
function strictOf(schema: JsonSchema, walk: Walk): JsonSchema {
  if (typeof schema.$ref === "string") return inlineRef(schema.$ref, walk);
  if (Array.isArray(schema.oneOf)) throw unrepresentable(walk, "a polymorphic object has no single shape");
  // `withNull` over a `$ref`: the target, nullable.
  const anyOf = schema.anyOf as JsonSchema[] | undefined;
  if (anyOf !== undefined && typeof anyOf[0]?.$ref === "string") {
    const inlined = withNull(inlineRef(anyOf[0].$ref, walk));
    return schema.description === undefined ? inlined : { ...inlined, description: schema.description };
  }
  const type = soleType(schema);
  if (type === "object") {
    const strict = strictOfObject(schema, walk);
    return isNullable(schema) ? withNull(strict) : strict;
  }
  if (type === "array") {
    return {
      ...proseOf(schema),
      type: isNullable(schema) ? ["array", "null"] : "array",
      items: strictOf(schema.items as JsonSchema, walk),
    };
  }
  if (type === undefined) throw unrepresentable(walk, "an open value has no type to state");
  return strictOfScalar(schema, walk);
}

function buildRaw(obj: MetaObject, shape: ContractShape, root: MetaRoot, pointers: Pointers): JsonSchema {
  return objectSchema(obj, shape, {
    root,
    refFor: (target, targetShape) => {
      const pointer = `strict:${target.resolutionKey()}#${targetShape}`;
      pointers.set(pointer, { target, shape: targetShape });
      return pointer;
    },
  });
}

/** Whether the object has a strict schema: a TPH base is a union, and each subtype has its own. */
export function hasStrictSchema(obj: MetaObject, root: MetaRoot): boolean {
  return tphPlan(obj, root) === null;
}

/** The object's strict schema. Throws when the strict subset cannot state it. */
export function strictSchema(obj: MetaObject, root: MetaRoot, options: StrictSchemaOptions = {}): JsonSchema {
  const shape: ContractShape = shapesOf(obj, root).includes("create") ? "create" : "read";
  const pointers: Pointers = new Map();
  const raw = buildRaw(obj, shape, root, pointers);
  return strictOf({ title: obj.name, ...raw }, {
    root,
    owner: obj,
    pointers,
    maxIntegerEnumValues: options.maxIntegerEnumValues ?? DEFAULT_MAX_INTEGER_ENUM_VALUES,
    stack: [obj],
    at: [],
  });
}
