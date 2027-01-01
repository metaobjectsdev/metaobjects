// The one place where a field's model name meets its JSON name (ADR-0079).
//
// Inside the code every name is the model's; in JSON every name is the field's JSON name
// (`@jsonName`, else the field name). A value crosses at a door (a request body, a reply, a query
// word, an error path, a file or a text) and is converted there, by the functions below, from the
// names table of its type. No other TypeScript module chooses between the two names.
//
// Generated code reads its tables from here at run time, in the browser as well as on a server, so
// this module imports nothing but the table rules beside it.

export * from "./json-names-table.js";

/** The document a field holds: the names of its type, and whether the field is a map of them. */
export interface NestedJsonNames {
  /** A function, because a type may contain itself. */
  readonly names: () => JsonNames;
  /** True for a map: its keys are data, and each value is a document of the type. */
  readonly map?: true;
}

/**
 * The names table of one type: every field, the renamed ones and the others. A discriminator base
 * also carries one table per concrete subtype, each with all of that subtype's fields. Two subtypes
 * may give one JSON name to different fields, so a subtype's names are only read from its own table.
 */
export interface JsonNames {
  /** Model name to JSON name. */
  readonly fields: Readonly<Record<string, string>>;
  /** The fields (by model name) whose value is a document of a type that has a table. */
  readonly nested?: Readonly<Record<string, NestedJsonNames>>;
  /** The model name of the discriminator field, on a discriminator base. */
  readonly discriminator?: string;
  /** The table of each concrete subtype, by discriminator value. */
  readonly subtypes?: Readonly<Record<string, JsonNames>>;
}

declare const wire: unique symbol;

/** A value in JSON names. Only {@link toJson} and the wire step that calls it make one, so a reply
 *  function that takes it cannot be handed a value in model names. */
export type WireBody = { readonly [wire]: true };

type Row = Readonly<Record<string, unknown>>;

const modelNames = new WeakMap<JsonNames, ReadonlyMap<string, string>>();

function byJsonName(names: JsonNames): ReadonlyMap<string, string> {
  let map = modelNames.get(names);
  if (map === undefined) {
    map = new Map(Object.entries(names.fields).map(([model, json]) => [json, model]));
    modelNames.set(names, map);
  }
  return map;
}

function own<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
}

function isRow(value: unknown): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The JSON name of the field `model`; the name itself for a word that is no field of the type. */
export function jsonNameIn(names: JsonNames | undefined, model: string): string {
  return own(names?.fields, model) ?? model;
}

/** The field a JSON name stands for, or undefined when it is no field's JSON name. */
export function modelNameIn(names: JsonNames, json: string): string | undefined {
  return byJsonName(names).get(json);
}

/** True when `json` is the JSON name of a field of the type or of any of its subtypes: any field, or
 *  one `counts` accepts by its model name. */
export function isJsonNameOf(names: JsonNames, json: string, counts: (model: string) => boolean = () => true): boolean {
  const model = modelNameIn(names, json);
  return (model !== undefined && counts(model)) || Object.values(names.subtypes ?? {}).some((sub) => isJsonNameOf(sub, json, counts));
}

/** The table of the subtype whose discriminator value is `value`; the type's own when there is none. */
export function subtypeNames(names: JsonNames, value: unknown): JsonNames {
  return own(names.subtypes, String(value)) ?? names;
}

/**
 * A value read from JSON, in model names: the way in. A key that is no field's JSON name is left
 * out, at every level. A value that is no object is returned as it is, for the schema to refuse.
 */
export function fromJson(names: JsonNames, value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => fromJson(names, item));
  if (!isRow(value)) return value;
  const table = names.discriminator === undefined
    ? names
    : subtypeNames(names, value[jsonNameIn(names, names.discriminator)]);
  const fields = byJsonName(table);
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const model = fields.get(key);
    if (model === undefined) continue;
    const nested = own(table.nested, model);
    out[model] = nested === undefined ? item : documentFromJson(nested, item);
  }
  return out;
}

/** A value in model names, in JSON names: the way out. A row of a hierarchy is named by the table of
 *  its own subtype, and a column only a sibling subtype declares is left out. A type with no table
 *  has the same names in both. */
export function toJson(names: JsonNames | undefined, value: unknown): WireBody {
  return (names === undefined ? value : namedForJson(names, value)) as WireBody;
}

function namedForJson(names: JsonNames, value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => namedForJson(names, item));
  if (!isRow(value)) return value;
  const table = names.discriminator === undefined ? names : subtypeNames(names, value[names.discriminator]);
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const json = own(table.fields, key);
    if (json === undefined) {
      if (!isFieldOfSubtype(names, key) && !byJsonName(table).has(key)) out[key] = item;
      continue;
    }
    const nested = own(table.nested, key);
    out[json] = nested === undefined ? item : documentToJson(nested, item);
  }
  return out;
}

function isFieldOfSubtype(names: JsonNames, model: string): boolean {
  return Object.values(names.subtypes ?? {}).some((sub) => Object.hasOwn(sub.fields, model));
}

/** The document of one field, read from JSON: a request body's member, or a stored JSON column. */
export function documentFromJson(nested: NestedJsonNames, value: unknown): unknown {
  return eachDocument(nested, value, (names, item) => fromJson(names, item));
}

/** The document of one field, named for JSON. */
export function documentToJson(nested: NestedJsonNames, value: unknown): unknown {
  return eachDocument(nested, value, namedForJson);
}

function eachDocument(nested: NestedJsonNames, value: unknown, convert: (names: JsonNames, item: unknown) => unknown): unknown {
  if (nested.map !== true || !isRow(value)) return convert(nested.names(), value);
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, convert(nested.names(), item)]));
}

/** A path into a value in model names (a validation issue's), as the caller of the API knows it. */
export function pathToJson(names: JsonNames, path: readonly PropertyKey[]): PropertyKey[] {
  return convertPath(names, path, (table, name) => ({ name: jsonNameIn(table, name), model: name }));
}

/** A path into a JSON value, in model names. A segment that names no field is kept. */
export function pathFromJson(names: JsonNames, path: readonly PropertyKey[]): PropertyKey[] {
  return convertPath(names, path, (table, name) => {
    const model = modelNameIn(table, name) ?? name;
    return { name: model, model };
  });
}

function convertPath(
  names: JsonNames,
  path: readonly PropertyKey[],
  convert: (table: JsonNames, segment: string) => { readonly name: string; readonly model: string },
): PropertyKey[] {
  let table: JsonNames | undefined = names;
  let mapKey = false;
  return path.map((segment) => {
    // An array index names a place in the same type; a map's key is data, and its value the type.
    if (mapKey) {
      mapKey = false;
      return segment;
    }
    if (table === undefined || typeof segment !== "string") return segment;
    const { name, model } = convert(table, segment);
    const nested: NestedJsonNames | undefined = own(table.nested, model);
    table = nested?.names();
    mapKey = nested?.map === true;
    return name;
  });
}

/** The issues of a refused body, each path in JSON names. */
export function issuesToJson<T extends { readonly path?: unknown }>(names: JsonNames | undefined, issues: readonly T[]): T[] {
  return issues.map((issue) =>
    names === undefined || !Array.isArray(issue.path) ? issue : { ...issue, path: pathToJson(names, issue.path as PropertyKey[]) },
  );
}
