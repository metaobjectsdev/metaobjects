// The OUTPUT form of a generated REST surface: the `wire` project setting (ADR-0019 Amendment 2).
// A generated route passes the options below to a mount helper; the helper rewrites each row it
// sends. Input rules do not follow the setting (decimal bodies are parsed by the generated write
// schemas, filter operands by the filter parser).
//
//   decimals    `native` (default): the string the TS type holds, not canonicalized
//               (`decimalToNative`); `string`: the canonical W1 string (`decimalToWire`).
//   nullMembers a value object's members. `native` (default): as stored. `omit`: a null member
//               is dropped. `emit`: every DECLARED member is present, `null` when unset.
//
// Which columns are decimals and which hold value objects comes from the model, never from the
// shape of a value, so the generated route carries both as static data.

import { fromJson, isJsonNameOf, type JsonNames } from "@metaobjectsdev/metadata/json-names";
import { withDecimals, type DecimalWireMode } from "./decimal-wire.js";

/** `wire.nullMembers`. */
export type NullMembersMode = "native" | "emit" | "omit";

/**
 * The declared shape of a value object held by a jsonb column: its member names, and the shape
 * of any member that is itself a value object. `map` marks a `field.map` of value objects (the
 * column's value is an object keyed by arbitrary text, each value a value object). An array
 * (`isArray`) needs no flag: the walk reads the value's own shape.
 */
export interface ValueObjectShape {
  readonly members: readonly string[];
  readonly map?: boolean;
  readonly nested?: Readonly<Record<string, ValueObjectShape>>;
}

/** The names tables a mount converts with (ADR-0079). Absent, a field has one name everywhere. */
export interface JsonNameOptions {
  /**
   * The names table of the entity: the mount reads query words and bodies in JSON names, answers
   * rows and error paths in them, and hands model names to everything in between. Every other
   * option (an allowlist, `hiddenColumns`, `knownFields`) names fields by their model name.
   */
  readonly jsonNames?: JsonNames | undefined;
  /**
   * On a subtype's own routes, the table of the whole hierarchy: a body key that is a sibling
   * subtype's JSON name is dropped, like any field the subtype cannot set, and not refused.
   */
  readonly hierarchyJsonNames?: JsonNames | undefined;
}

/** The wire options every read-side mount takes beside its other options. */
export interface WireOptions extends JsonNameOptions {
  /**
   * The names of the entity's `field.decimal` fields. Each row sent is rewritten under these
   * keys: `native` (default) leaves the string a driver returned and renders a SQLite number at
   * 15 significant digits; `decimalWire: "string"` sends the canonical string (ADR-0019
   * Amendment 1). The generated route passes them; absent, rows are sent as read.
   */
  readonly decimalColumns?: readonly string[];
  /** `wire.decimals`. Default `native`. */
  readonly decimalWire?: DecimalWireMode;
  /** `wire.nullMembers` for the members of the value objects under `valueObjects`. Default `native`. */
  readonly nullMembers?: NullMembersMode;
  /** The jsonb columns that hold a value object (or an array / map of them), by column name. */
  readonly valueObjects?: Readonly<Record<string, ValueObjectShape>>;
  /**
   * Credential fields (a `view.password` field): removed from every row sent, on list, get,
   * the echo of a create or update, and an M:N traversal. The generated route passes them;
   * absent, rows are sent as read.
   */
  readonly hiddenColumns?: readonly string[];
}

/** Remove `hidden` keys from a row. `undefined` when there is nothing to hide. */
export function hiddenColumnsWire(hidden: readonly string[] | undefined): ((row: unknown) => unknown) | undefined {
  if (hidden === undefined || hidden.length === 0) return undefined;
  return (row) => omitCredentials(row, hidden);
}

/** `row` without its credential fields: what a declared operation's route sends of an entity its body returned. */
export function omitCredentials(row: unknown, hidden: readonly string[]): unknown {
  return isPlainObject(row) ? omitKeys(row, hidden) : row;
}

/**
 * Remove `denied` keys from a request body, before it is validated. The route's schema is the
 * entity's shared `Insert`/`Update` schema, which app code writes through too, so the API
 * boundary strips here and the schema stays whole. A key stripped is IGNORED, never rejected
 * (the uniform rule for every key outside the settable set, `@mutability: writeOnce` on PATCH
 * among them): a generated edit form submits every field it was given.
 */
export function stripDeniedColumns(body: unknown, denied: readonly string[] | undefined): unknown {
  if (denied === undefined || denied.length === 0 || !isPlainObject(body)) return body;
  return omitKeys(body, denied);
}

/** The `error` of the 400 a write answers when its body carries a key the entity does not declare. */
export const ERROR_CODE_UNKNOWN_FIELDS = "unknown_fields";

/**
 * The keys of a request body that are not in `known`, sorted by code point, or none when
 * `known` is not given (the route drops undeclared keys instead: `api.unknownFields: drop`).
 * Only the top level is checked; a body that is not a JSON object is left to validation.
 */
export function unknownBodyKeys(body: unknown, known: readonly string[] | undefined): string[] {
  if (known === undefined || !isPlainObject(body)) return [];
  const declared = new Set(known);
  return Object.keys(body).filter((k) => !declared.has(k)).sort(compareCodePoints);
}

/** A request body as a mount reads it: the keys to refuse, else the body in model names. */
export interface BodyIn {
  /** The keys, as the caller sent them, that a write refuses with `unknown_fields`. */
  readonly unknown: readonly string[];
  readonly body: unknown;
}

/**
 * Read a write body: refuse the keys no field has (`knownFields` given), convert the names, then
 * drop the fields no write takes. Everything after this sees model names only.
 */
export function readWriteBody(
  sent: unknown,
  opts: JsonNameOptions & { readonly knownFields?: readonly string[] | undefined; readonly writeDeniedColumns?: readonly string[] | undefined },
): BodyIn {
  const names = opts.jsonNames;
  if (names === undefined) {
    return { unknown: unknownBodyKeys(sent, opts.knownFields), body: stripDeniedColumns(sent, opts.writeDeniedColumns) };
  }
  return { unknown: unknownJsonKeys(sent, opts), body: stripDeniedColumns(fromJson(names, sent), opts.writeDeniedColumns) };
}

/** The keys of a body in JSON names that are no known field's JSON name, in code-point order. */
function unknownJsonKeys(sent: unknown, opts: JsonNameOptions & { readonly knownFields?: readonly string[] | undefined }): string[] {
  const { knownFields: known, jsonNames, hierarchyJsonNames } = opts;
  if (known === undefined || !isPlainObject(sent)) return [];
  const isKnown = (model: string): boolean => known.includes(model);
  const tables = [jsonNames, hierarchyJsonNames].filter((table) => table !== undefined);
  return unknownBodyKeys(sent, Object.keys(sent).filter((key) => tables.some((table) => isJsonNameOf(table, key, isKnown))));
}

/**
 * Code-point order, the order every port lists `fields` in. The default `sort()` compares
 * UTF-16 code units, which puts a key outside the Basic Multilingual Plane (an emoji) before
 * U+E000..U+FFFF; Java, Kotlin, Python and C# answer in code-point order.
 */
export function compareCodePoints(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const ca = a.codePointAt(i)!;
    const cb = b.codePointAt(j)!;
    if (ca !== cb) return ca - cb;
    i += ca > 0xffff ? 2 : 1;
    j += cb > 0xffff ? 2 : 1;
  }
  return (a.length - i) - (b.length - j);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** A shallow copy of `obj` without the named keys. */
function omitKeys(obj: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out = { ...obj };
  for (const key of keys) delete out[key];
  return out;
}

function shapeMember(value: Record<string, unknown>, shape: ValueObjectShape, mode: NullMembersMode): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (mode === "emit") {
    // Every declared member, in declaration order, null when unset.
    for (const m of shape.members) out[m] = m in value && value[m] !== undefined ? value[m] : null;
    for (const [k, v] of Object.entries(value)) if (!(k in out) && v !== undefined) out[k] = v;
  } else {
    for (const [k, v] of Object.entries(value)) if (v !== null && v !== undefined) out[k] = v;
  }
  for (const [name, inner] of Object.entries(shape.nested ?? {})) {
    if (name in out && out[name] !== null) out[name] = shapeValue(out[name], inner, mode);
  }
  return out;
}

/** Apply `mode` to a stored value object, an array of them, or (for `shape.map`) a map of them. */
function shapeValue(value: unknown, shape: ValueObjectShape, mode: NullMembersMode): unknown {
  if (Array.isArray(value)) return value.map((el) => shapeValue(el, shape, mode));
  if (!isPlainObject(value)) return value;
  if (shape.map === true) {
    // Keys are arbitrary text, never compared with the value object's member names.
    const out: Record<string, unknown> = {};
    for (const [k, el] of Object.entries(value)) out[k] = isPlainObject(el) ? shapeMember(el, shape, mode) : el;
    return out;
  }
  return shapeMember(value, shape, mode);
}

/** Rewrite the value-object columns of a row per `mode`. `undefined` when there is nothing to do. */
export function nullMembersWire(
  shapes: Readonly<Record<string, ValueObjectShape>> | undefined,
  mode: NullMembersMode | undefined,
): ((row: unknown) => unknown) | undefined {
  if (shapes === undefined || mode === undefined || mode === "native") return undefined;
  const entries = Object.entries(shapes);
  if (entries.length === 0) return undefined;
  return (row) => {
    if (!isPlainObject(row)) return row;
    const out = { ...row };
    for (const [column, shape] of entries) {
      if (column in out && out[column] !== null && out[column] !== undefined) out[column] = shapeValue(out[column], shape, mode);
    }
    return out;
  };
}

/**
 * A wire mapper: `base` (timestamps), then the decimal rewrite, the null-member rewrite, then the
 * credential strip. The row it answers still has model names, which is what a CSV or XML writer
 * takes; a JSON reply is that row through `toJson` with the type's names table.
 */
export function withWire(base: (row: unknown) => unknown, opts: WireOptions): (row: unknown) => unknown {
  const decimals = withDecimals(base, opts.decimalColumns, opts.decimalWire);
  const members = nullMembersWire(opts.valueObjects, opts.nullMembers);
  const hidden = hiddenColumnsWire(opts.hiddenColumns);
  const shaped = members === undefined ? decimals : (row: unknown) => members(decimals(row));
  return hidden === undefined ? shaped : (row) => hidden(shaped(row));
}
