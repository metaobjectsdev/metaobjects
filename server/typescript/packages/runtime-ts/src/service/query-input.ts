// The input of a declared operation served on GET or DELETE, read from the query string (ADR-0067
// layer 5). A query string carries only text, and an operation's input schema takes typed members,
// so the generated transport names each member that is not a lone string and this reads it as its
// type before the schema checks it. Shared by the Fastify and the Hono transport, so both read the
// same query string the same way whatever their framework's own parser does with a repeated key.

import { jsonNameIn, modelNameIn, type JsonNames } from "@metaobjectsdev/metadata/json-names";
import { RESERVED_LIST_PARAMS } from "../drizzle-fastify/list-query.js";

/**
 * How one input member is read: `number` (a JSON-number literal becomes a number), `boolean`
 * (`true` / `false`), `json` (an object or a map, sent as its JSON text), or `string`; with `[]`,
 * every occurrence of the key, as an array.
 */
export type QueryMemberKind = "number" | "boolean" | "json" | "string" | "number[]" | "boolean[]" | "json[]" | "string[]";

const NUMBER_LITERAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

function readOne(kind: string, text: string): unknown {
  if (kind === "number") return NUMBER_LITERAL.test(text) ? Number(text) : text;
  if (kind === "boolean") return text === "true" ? true : text === "false" ? false : text;
  if (kind === "json") {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return text;
}

/**
 * The input `rawQuery` (the query string, without its `?`) carries, each member named in `members`
 * read as its kind. A value that does not read as its kind is kept as the text it was, so the input
 * schema refuses it with the issue it would give any wrong value. A member not named is a string;
 * a key given more than once, and not named as an array, keeps every value, which the schema
 * refuses. Every key is kept, so the schema still reports one it does not declare, except that
 * with `listInput` (the members a `@many` operation's input declares) a list-query key the input
 * does not declare is left to the list query.
 *
 * `members` and `listInput` name fields. With the input type's names table the keys of the query
 * string are JSON names, and the answer keeps them: `jsonBody` converts it like any other input.
 */
export function queryInput(
  rawQuery: string,
  members: Readonly<Record<string, QueryMemberKind>>,
  listInput?: readonly string[],
  names?: JsonNames,
): Record<string, unknown> {
  const params = new URLSearchParams(rawQuery);
  const out: Record<string, unknown> = {};
  for (const key of new Set(params.keys())) {
    const field = names === undefined ? key : (modelNameIn(names, key) ?? "");
    if (listInput !== undefined && RESERVED_LIST_PARAMS.has(key.split("[", 1)[0]!) && !listInput.includes(field)) continue;
    const values = params.getAll(key);
    const kind: string = Object.hasOwn(members, field) ? members[field]! : "string";
    if (kind.endsWith("[]")) {
      const item = kind.slice(0, -2);
      out[key] = values.map((v) => readOne(item, v));
    } else {
      out[key] = values.length === 1 ? readOne(kind, values[0]!) : values.map((v) => readOne(kind, v));
    }
  }
  return out;
}

/**
 * The reserved names added after 1.3. An operation could already declare an input member of the
 * same name, so there the name stays the input's alone.
 */
const YIELDING_LIST_PARAMS: ReadonlySet<string> = new Set(["withMore", "withNext", "after"]);

/** The list query of a `@many` operation: `query` without the members only its input reads. */
export function listQueryBeside(query: Record<string, unknown>, listInput: readonly string[], names?: JsonNames): Record<string, unknown> {
  const inputKeys = listInput.map((field) => jsonNameIn(names, field));
  const isListKey = (key: string) => RESERVED_LIST_PARAMS.has(key) && !YIELDING_LIST_PARAMS.has(key);
  return Object.fromEntries(Object.entries(query).filter(([key]) => isListKey(key) || !inputKeys.includes(key)));
}
