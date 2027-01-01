// A request in JSON names, on its way to a service (ADR-0079).
//
// A service reads and answers model names, so a job calls it as it calls any function. Its HTTP
// transport is the door: it converts a body here and hands the words of a list query over with the
// names table they are written in. Both carry that table along under a symbol, which no field can
// be called and which a copy (`{ ...input }`) keeps, so a refusal can name the field the caller sent.

import { fromJson, isJsonNameOf, jsonNameIn, type JsonNames } from "@metaobjectsdev/metadata/json-names";

// `Symbol.for`: a transport and a service may each load their own copy of this package.
const REQUEST: unique symbol = Symbol.for("@metaobjectsdev/runtime-ts:json-request") as never;

/** What a converted request says about the one that was sent. */
export interface JsonRequest {
  readonly names: JsonNames;
  /** The top-level keys of a body, as sent, that are no field's JSON name. */
  readonly unknown: readonly string[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * A request body in model names. A key that is no field's JSON name is left out and remembered:
 * `validateBody` refuses it where the model says so. `hierarchy` is the table of the whole
 * hierarchy, for a subtype's body: a sibling's field is left out without being unknown.
 */
export function jsonBody(names: JsonNames, sent: unknown, hierarchy?: JsonNames): unknown {
  const body = fromJson(names, sent);
  if (!isObject(sent) || !isObject(body)) return body;
  const unknown = Object.keys(sent).filter((key) => !isJsonNameOf(names, key) && !(hierarchy !== undefined && isJsonNameOf(hierarchy, key)));
  return { ...body, [REQUEST]: { names, unknown } satisfies JsonRequest };
}

/** A list query whose words are JSON names: `listRows` and `readOnlyList` read them with `names`. */
export function jsonQuery(names: JsonNames, query: Record<string, unknown>): Record<string, unknown> {
  return { ...query, [REQUEST]: { names, unknown: [] } satisfies JsonRequest };
}

/** What was sent, of a value `jsonBody` or `jsonQuery` made or a copy of one; undefined for a value
 *  a caller in the same process wrote. */
export function jsonRequestOf(value: unknown): JsonRequest | undefined {
  return isObject(value) ? (value as { readonly [REQUEST]?: JsonRequest })[REQUEST] : undefined;
}

/** A field's name in the JSON of the request that sent it. */
export function sentName(request: JsonRequest | undefined, field: string): string {
  return jsonNameIn(request?.names, field);
}
