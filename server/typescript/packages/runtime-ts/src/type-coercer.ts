// Read/write value coercion at the persistence boundary.
//
//  - SQLite has no native boolean: booleans are stored as 0/1 ints, so we map
//    boolean↔int on the way in/out. MySQL's BOOLEAN is TINYINT(1) and mysql2 reads it
//    back as 0/1, so it takes the same mapping.
//  - field.decimal is the canonical decimal STRING on every dialect (ADR-0019 Amendment 1): a
//    string Postgres/MySQL hand back loses its scale (`100.5000` -> `100.5`), a number SQLite/D1
//    hand back is rendered at 15 significant digits, and a value written as a number or in
//    exponent form is bound as its exact canonical string.
//  - JSONB-backed object/map fields: the driver (node-postgres) does NOT
//    serialize a plain JS object to a jsonb column — it must arrive as a JSON
//    string, or the write fails / writes "[object Object]". A `field.object`
//    (default + `@storage: jsonb`) and any field carrying `@dbColumnType: jsonb`
//    whose value is an object are JSON.stringify'd on write. (Read-back parsing
//    is handled by node-pg's jsonb parser, which returns a parsed object.)
//
// Date/timestamp coercion (ISO string ↔ Date) is deferred: pg accepts ISO
// strings for temporal columns directly, and the temporal read parsers pin the
// wire form.

import { documentNamesOf, isMetaField, refTarget, type MetaData, type NestedJsonNames } from "@metaobjectsdev/metadata";
import { documentFromJson, documentToJson } from "@metaobjectsdev/metadata/json-names";
import {
  TYPE_FIELD,
  FIELD_SUBTYPE_BOOLEAN,
  FIELD_SUBTYPE_DECIMAL,
  FIELD_SUBTYPE_MAP,
  FIELD_SUBTYPE_ENUM,
  FIELD_SUBTYPE_OBJECT,
  FIELD_SUBTYPE_TIMESTAMP,
  FIELD_SUBTYPE_DURATION,
  FIELD_ATTR_STORAGE,
  FIELD_ATTR_OBJECT_REF,
  OBJECT_SUBTYPE_VALUE,
  FIELD_ATTR_DB_COLUMN_TYPE,
  FIELD_ATTR_INT_VALUE_MAP,
  FIELD_ATTR_PRECISION,
  FIELD_ATTR_SCALE,
  STORAGE_JSONB,
  STORAGE_FLATTENED,
  DB_COLUMN_TYPE_JSONB,
  storedEnumValue,
  stringValueMapOf,
} from "@metaobjectsdev/metadata";
import type { Dialect, Row } from "./persistence-driver.js";
import { decimalFits, decimalToWire, parseDecimalInput } from "./decimal-wire.js";
import {
  durationToStoredMicros, durationToWire, formatDuration, formatPostgresInterval, parseDurationLiteral,
} from "./duration-wire.js";

/**
 * The fields of `entity` one coercion pass acts on, kept per entity: the passes run for every row,
 * and most of them apply to no field of most entities. Only a FROZEN entity is remembered (its
 * children and attributes can no longer change), as `MetaData.cached` does.
 */
const passFields = new WeakMap<MetaData, Map<(field: MetaData) => boolean, readonly MetaData[]>>();

function fieldsFor(entity: MetaData, applies: (field: MetaData) => boolean): readonly MetaData[] {
  let byPass = passFields.get(entity);
  const known = byPass?.get(applies);
  if (known !== undefined) return known;
  // ADR-0039: resolving — a field may be inherited from a base via extends (a TPH subtype included).
  const fields = entity.children().filter((c) => c.type === TYPE_FIELD && applies(c));
  if (entity.isFrozen()) {
    if (byPass === undefined) passFields.set(entity, (byPass = new Map()));
    byPass.set(applies, fields);
  }
  return fields;
}

const isStringMappedEnum = (f: MetaData): boolean => f.subType === FIELD_SUBTYPE_ENUM && stringValueMapOf(f) !== undefined;
const isIntBackedEnum = (f: MetaData): boolean => intValueMapOf(f) !== undefined;
const isJsonbWritten = (f: MetaData): boolean => isJsonbObjectField(f) || isJsonbColumnTypeField(f);
const isRenamedDocument = (f: MetaData): boolean => documentNames(f) !== undefined;
const isBoolean = (f: MetaData): boolean => f.subType === FIELD_SUBTYPE_BOOLEAN;
const isTimestamp = (f: MetaData): boolean => f.subType === FIELD_SUBTYPE_TIMESTAMP;
// ADR-0039: resolving — an array field may be inherited via extends.
const isScalarArray = (f: MetaData): boolean => f.subType !== FIELD_SUBTYPE_OBJECT && f.resolvedIsArray();
const carriesDecimal = (f: MetaData): boolean => carries(f, FIELD_SUBTYPE_DECIMAL);
const carriesDuration = (f: MetaData): boolean => carries(f, FIELD_SUBTYPE_DURATION);

/**
 * True when `field` is of `subType`, or reaches a field that is through its value object. A value
 * object that can still change counts as reaching one, so a remembered answer never goes stale.
 */
function carries(field: MetaData, subType: string, seen: Set<MetaData> = new Set()): boolean {
  if (field.subType === subType) return true;
  const vo = valueObjectOf(field);
  if (vo === undefined || seen.has(vo)) return false;
  if (!vo.isFrozen()) return true;
  seen.add(vo);
  return vo.children().some((c) => c.type === TYPE_FIELD && carries(c, subType, seen));
}

export function coerceRowOnRead(entity: MetaData, row: Row, dialect: Dialect): Row {
  const hydrated = parseJsonTextArrays(entity, documentsFromJson(entity, deserializeJsonbObjectFields(entity, row)));
  const decoded = canonicalizeDurations(entity, canonicalizeDecimals(entity, decodeStoredStringEnums(entity, decodeIntBackedEnums(entity, hydrated))));
  if (dialect !== "sqlite" && dialect !== "mysql") return decoded;
  return mapBooleansFromInt(entity, decoded);
}

/**
 * The effective `@intValueMap` (member symbol → integer) for an int-backed
 * `field.enum`, or undefined when the enum is string-backed. Its PRESENCE is the
 * whole trigger for integer persistence (design D5) — there is no separate flag.
 *
 * ADR-0039: RESOLVING (`attr`, not `ownAttr`), and load-bearing rather than
 * incidental. Post-#246 an own `@intValueMap` against a shared (root-level
 * abstract) enum is `ERR_ENUM_EXTENDS_VALUES_CONFLICT`, so the map lives on the
 * SHARED DECLARATION and every consuming field INHERITS it — an own-only read
 * would see undefined on exactly the shape adopters are steered toward and bind
 * the symbol straight into an integer column.
 *
 * Mirrors `codegen-ts`'s `intValueMapOf`; duplicated rather than shared because
 * `runtime-ts` must not depend on a codegen package (the two are disjoint trees,
 * and only one of them ships to a server at runtime).
 */
export function intValueMapOf(field: MetaData): Record<string, number> | undefined {
  if (field.subType !== FIELD_SUBTYPE_ENUM) return undefined;
  const raw = field.attr(FIELD_ATTR_INT_VALUE_MAP);
  if (raw === undefined || raw === null || typeof raw !== "object") return undefined;
  return raw as Record<string, number>;
}

/**
 * Encode a member SYMBOL to its declared integer for an int-backed `field.enum`.
 *
 * An UNMAPPED symbol is passed through untouched rather than rejected here: the
 * column's `CHECK` is what enforces membership, and inventing a value would hide
 * the drift. Matching Python's write codec exactly — every port leaves the write
 * side to the database.
 */
function encodeIntBackedEnum(intMap: Record<string, number>, value: unknown): unknown {
  if (typeof value !== "string") return value;
  const stored = intMap[value];
  return typeof stored === "number" ? stored : value;
}

/**
 * Decode the stored integer back to its member symbol, so the runtime's return
 * value is the symbol in both backing modes — int-backing is a persistence-layer
 * concern and must be invisible above this codec (ADR-0019).
 *
 * An int with no member THROWS. The row holds data the model says is impossible
 * (a hand-written INSERT, or a member removed without a migration); surfacing the
 * raw integer would hand the caller a "member" that is not one, and returning
 * null would hide the corruption behind a nullable column. Every port throws
 * here — the generated Drizzle `customType`'s `fromDriver` included.
 */
/**
 * rc.21 — a string-stored enum with `@stringValueMap` holds each member's stored string; the row
 * read back carries the MEMBER. A stored string with no member throws, for the reason an unmapped
 * integer does (the database holds a value the model does not describe). Scalar only: the loader
 * refuses the attribute on an array enum.
 */
function decodeStoredStringEnums(entity: MetaData, row: Row): Row {
  let out: Row | null = null;
  // ADR-0039: resolving — the enum may be inherited from a base via extends.
  for (const child of fieldsFor(entity, isStringMappedEnum)) {
    const map = stringValueMapOf(child);
    if (map === undefined || !(child.name in row)) continue;
    const raw = row[child.name];
    if (typeof raw !== "string") continue;
    const member = Object.keys(map).find((k) => map[k] === raw);
    if (member === undefined) {
      throw new Error(
        `field.enum '${child.name}' read stored value '${raw}' with no member in ` +
          `@stringValueMap (declared: ${JSON.stringify(map)}) — the database holds a value the model does not describe.`,
      );
    }
    out ??= { ...row };
    out[child.name] = member;
  }
  return out ?? row;
}

/** rc.21 — the write side of {@link decodeStoredStringEnums}: member → stored string. */
function encodeStoredStringEnums(entity: MetaData, row: Row): Row {
  let out: Row | null = null;
  for (const child of fieldsFor(entity, isStringMappedEnum)) {
    const map = stringValueMapOf(child);
    if (map === undefined || !(child.name in row)) continue;
    const raw = row[child.name];
    if (typeof raw !== "string") continue;
    // An unmapped member THROWS (rc.21 ruling, every port): no CHECK need stand behind it
    // (@dbCheck: false), and writing the symbol would store a spelling the column does not hold.
    if (typeof map[raw] !== "string") {
      throw new Error(
        `field.enum '${child.name}' cannot write '${raw}': it has no stored string in ` +
          `@stringValueMap (declared: ${JSON.stringify(map)}) — the value is not one of the members the model declares.`,
      );
    }
    out ??= { ...row };
    out[child.name] = storedEnumValue(child, raw);
  }
  return out ?? row;
}

function decodeIntBackedEnums(entity: MetaData, row: Row): Row {
  let out: Row | null = null;
  // ADR-0039: resolving — an int-backed enum may be inherited from a base via extends.
  for (const child of fieldsFor(entity, isIntBackedEnum)) {
    const intMap = intValueMapOf(child);
    if (intMap === undefined) continue;
    if (!(child.name in row)) continue;
    const raw = row[child.name];
    if (raw === null || raw === undefined) continue;
    // ADR-0039: resolving — array-ness may be inherited via extends.
    if (child.resolvedIsArray()) {
      if (!Array.isArray(raw)) continue;
      out ??= { ...row };
      out[child.name] = raw.map((el) => (el === null ? null : decodeArrayElement(child.name, intMap, el)));
      continue;
    }
    // A driver may hand back a BIGINT-ish string; Number() covers both shapes.
    const stored = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isInteger(stored)) continue;
    out ??= { ...row };
    out[child.name] = memberOf(child.name, intMap, stored);
  }
  return out ?? row;
}

function memberOf(fieldName: string, intMap: Record<string, number>, stored: number): string {
  const member = Object.keys(intMap).find((k) => intMap[k] === stored);
  if (member === undefined) {
    throw new Error(
      `field.enum '${fieldName}' read stored value ${stored} with no member in ` +
        `@intValueMap (declared: ${JSON.stringify(intMap)}) — the database holds a ` +
        `value the model does not describe.`,
    );
  }
  return member;
}

/**
 * One element of an int-backed enum ARRAY. Stricter than the scalar read, which
 * leaves a non-integer alone: an integer column cannot hold one, but a JSON-text
 * array (SQLite/MySQL) can, and a symbol there is exactly the corruption a
 * scalar-only codec used to write. Anything but a mapped integer throws.
 */
function decodeArrayElement(fieldName: string, intMap: Record<string, number>, el: unknown): string {
  const stored = typeof el === "number" ? el : typeof el === "string" && /^-?\d+$/.test(el) ? Number(el) : NaN;
  if (!Number.isInteger(stored)) {
    throw new Error(
      `field.enum '${fieldName}' read stored value ${JSON.stringify(el)} with no member in ` +
        `@intValueMap (declared: ${JSON.stringify(intMap)}) — an int-backed enum array holds ` +
        `integers, and this element is not one.`,
    );
  }
  return memberOf(fieldName, intMap, stored);
}

function encodeIntBackedEnums(entity: MetaData, row: Row): Row {
  let out: Row | null = null;
  for (const child of fieldsFor(entity, isIntBackedEnum)) {
    const intMap = intValueMapOf(child);
    if (intMap === undefined) continue;
    if (!(child.name in row)) continue;
    const raw = row[child.name];
    if (raw === null || raw === undefined) continue;
    // ADR-0039: resolving — array-ness may be inherited via extends.
    if (child.resolvedIsArray() && Array.isArray(raw)) {
      out ??= { ...row };
      out[child.name] = raw.map((el) => encodeArrayElement(child.name, intMap, el));
      continue;
    }
    const encoded = encodeIntBackedEnum(intMap, raw);
    if (encoded === raw) continue;
    out ??= { ...row };
    out[child.name] = encoded;
  }
  return out ?? row;
}

/**
 * One element of an int-backed enum ARRAY, member → int. A null element passes
 * through, as in a string-backed enum array. An unmapped member THROWS where the
 * scalar passes it on: the scalar's integer column and CHECK reject it, but an
 * array column carries no CHECK and a JSON-text array (SQLite/MySQL) would store
 * the symbol without complaint.
 */
function encodeArrayElement(fieldName: string, intMap: Record<string, number>, el: unknown): unknown {
  if (el === null || el === undefined) return el;
  if (typeof el === "number" && Number.isInteger(el) && Object.values(intMap).includes(el)) return el;
  const stored = typeof el === "string" ? intMap[el] : undefined;
  if (typeof stored !== "number") {
    throw new Error(
      `field.enum '${fieldName}' cannot write element ${typeof el === "string" ? `'${el}'` : JSON.stringify(el)}: ` +
        `it has no entry in @intValueMap (declared: ${JSON.stringify(intMap)}).`,
    );
  }
  return stored;
}

export function coerceRowOnWrite(entity: MetaData, row: Row, dialect: Dialect): Row {
  const jsonbColumned = serializeJsonbColumns(entity, documentsToJson(entity, bindDurations(entity, bindDecimals(entity, row), dialect)));
  // Dialect-independent: an int-backed enum's column is INTEGER on every dialect
  // (SQLite has one integer storage class), so the symbol→int encode is not gated
  // on the dialect the way the boolean mapping below is.
  const encoded = encodeStoredStringEnums(entity, encodeIntBackedEnums(entity, jsonbColumned));
  if (dialect === "mysql") return mapBooleansToInt(entity, isoTimestampsToDates(entity, encoded));
  if (dialect !== "sqlite") return encoded;
  return mapBooleansToInt(entity, encoded);
}

/**
 * A `field.object` lands in a single JSONB column unless its `@storage` is
 * `flattened` (then it expands to prefixed columns and has no column of its own).
 * Default (no `@storage`) and `@storage: jsonb` both store one jsonb column.
 */
function isJsonbObjectField(child: MetaData): boolean {
  if (child.subType !== FIELD_SUBTYPE_OBJECT) return false;
  // ADR-0039: resolving — @storage may be inherited via extends.
  return child.attr(FIELD_ATTR_STORAGE) !== STORAGE_FLATTENED;
}

/** A field explicitly pinned to a JSONB physical column via `@dbColumnType`.
 *  ADR-0039: @dbColumnType is the ONE deliberately own-only attr (physical
 *  column-type override is never inherited). Keep ownAttr. */
function isJsonbColumnTypeField(child: MetaData): boolean {
  return child.ownAttr(FIELD_ATTR_DB_COLUMN_TYPE) === DB_COLUMN_TYPE_JSONB;
}

const documentTables = new WeakMap<MetaData, NestedJsonNames | null>();

/** The names of the document a field stores, or undefined when they are the model's. */
function documentNames(field: MetaData): NestedJsonNames | undefined {
  const known = documentTables.get(field);
  if (known !== undefined) return known ?? undefined;
  const names = isMetaField(field) ? documentNamesOf(field) : undefined;
  if (field.isFrozen()) documentTables.set(field, names ?? null);
  return names;
}

/** A stored document has JSON names (ADR-0079); the row has the model's. */
function documentsToJson(entity: MetaData, row: Row): Row {
  return mapDocuments(entity, row, documentToJson);
}

function documentsFromJson(entity: MetaData, row: Row): Row {
  return mapDocuments(entity, row, documentFromJson);
}

function mapDocuments(entity: MetaData, row: Row, convert: (names: NestedJsonNames, value: unknown) => unknown): Row {
  let out: Row | null = null;
  // ADR-0039: resolving — a document field may be inherited from a base via extends.
  for (const child of fieldsFor(entity, isRenamedDocument)) {
    const v = row[child.name];
    if (v === null || typeof v !== "object") continue;
    out ??= { ...row };
    out[child.name] = convert(documentNames(child)!, v);
  }
  return out ?? row;
}

function serializeJsonbColumns(entity: MetaData, row: Row): Row {
  let out: Row | null = null;
  // ADR-0039: resolving — a jsonb field may be inherited from a base via extends.
  for (const child of fieldsFor(entity, isJsonbWritten)) {
    if (!(child.name in row)) continue;
    const v = row[child.name];
    // Only objects/arrays need stringifying; an already-serialized string passes
    // through unchanged (the existing Asset.payload contract), as does null.
    if (v === null || v === undefined || typeof v !== "object") continue;
    out ??= { ...row };
    out[child.name] = JSON.stringify(v);
  }
  return out ?? row;
}

/**
 * Read-side complement of `serializeJsonbColumns`: a `field.object` jsonb column
 * is the structured-VO storage and must round-trip as a native object (ADR-0019),
 * not the serialized string. node-pg's jsonb parser already returns a parsed
 * object for the postgres driver, so this only acts on a still-stringified value
 * (the in-memory test driver, or any driver that does not parse jsonb) — an
 * already-parsed object/array passes through untouched. Only `field.object`
 * columns are hydrated; a `field.string @dbColumnType: jsonb` stays the raw
 * string it is declared to be. A non-JSON string is left as-is.
 */
function deserializeJsonbObjectFields(entity: MetaData, row: Row): Row {
  let out: Row | null = null;
  // ADR-0039: resolving — a jsonb field may be inherited from a base via extends.
  for (const child of fieldsFor(entity, isJsonbObjectField)) {
    if (!(child.name in row)) continue;
    const v = row[child.name];
    if (typeof v !== "string") continue;
    try {
      const parsed = JSON.parse(v);
      out ??= { ...row };
      out[child.name] = parsed;
    } catch {
      // Not JSON — leave the raw string in place.
    }
  }
  return out ?? row;
}

function mapBooleansFromInt(entity: MetaData, row: Row): Row {
  const out: Row = { ...row };
  // Effective children so a TPH subtype coerces inherited boolean fields too.
  for (const child of fieldsFor(entity, isBoolean)) {
    const v = out[child.name];
    // A report's boolean measure (`@agg: any` / `all`) under a condition is a MySQL BIGINT, which
    // the pool's `bigNumberStrings` hands back as text; a plain TINYINT(1) arrives as a number.
    if (v === 0 || v === "0") out[child.name] = false;
    else if (v === 1 || v === "1") out[child.name] = true;
  }
  return out;
}

function mapBooleansToInt(entity: MetaData, row: Row): Row {
  const out: Row = { ...row };
  // Effective children so a TPH subtype coerces inherited boolean fields too.
  for (const child of fieldsFor(entity, isBoolean)) {
    const v = out[child.name];
    if (v === true) out[child.name] = 1;
    else if (v === false) out[child.name] = 0;
  }
  return out;
}

/**
 * MySQL: a `DATETIME` rejects the ISO wire form (`…T…Z` is ERROR 1292), so a
 * `field.timestamp` string is handed to the driver as a `Date`. mysql2 writes it in the
 * pool's `timezone` and reads it back the same way, so the instant round-trips; create the
 * pool with `timezone: "Z"` to store the UTC wall clock, as the generated Drizzle tier and
 * the Java port do.
 */
function isoTimestampsToDates(entity: MetaData, row: Row): Row {
  let out: Row | null = null;
  // ADR-0039: resolving — a timestamp may be inherited from a base via extends.
  for (const child of fieldsFor(entity, isTimestamp)) {
    if (!(child.name in row)) continue;
    const v = row[child.name];
    if (typeof v !== "string") continue;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) continue;
    out ??= { ...row };
    out[child.name] = d;
  }
  return out ?? row;
}

/**
 * A scalar array (`field.string isArray`, …) read back as JSON TEXT — SQLite's JSON-in-TEXT
 * column through a driver that does not parse it (Kysely) — becomes the array again. A
 * value that is already an array (Postgres native arrays, mysql2's parsed JSON, Drizzle's
 * JSON column modes) passes through.
 */
function parseJsonTextArrays(entity: MetaData, row: Row): Row {
  let out: Row | null = null;
  // ADR-0039: resolving — an array field may be inherited via extends.
  for (const child of fieldsFor(entity, isScalarArray)) {
    const v = row[child.name];
    if (typeof v !== "string" || !v.startsWith("[")) continue;
    try {
      const parsed: unknown = JSON.parse(v);
      if (!Array.isArray(parsed)) continue;
      out ??= { ...row };
      out[child.name] = parsed;
    } catch {
      // Not JSON: leave the stored text as it is.
    }
  }
  return out ?? row;
}

/** The `object.value` a jsonb `field.object` references, or undefined (not a value object, or unresolved). */
function valueObjectOf(field: MetaData): MetaData | undefined {
  // A field.map of value objects binds @objectRef the same way (its values are the value objects).
  if (field.type !== TYPE_FIELD || (field.subType !== FIELD_SUBTYPE_OBJECT && field.subType !== FIELD_SUBTYPE_MAP)) return undefined;
  // ADR-0059 R7: the object the loader bound @objectRef to.
  const target = refTarget(field, FIELD_ATTR_OBJECT_REF);
  return target?.subType === OBJECT_SUBTYPE_VALUE ? target : undefined;
}

/**
 * Apply `convert` to every `field.decimal` of `owner` present in `row`, and recurse into a
 * `field.object` whose value object declares decimals (captain ruling C1: a decimal inside a
 * jsonb value object follows the top-level rule). `convert` answers the new value; a row, an
 * object or an array is copied only when something changed.
 */
function mapDecimals(
  owner: MetaData,
  row: Row,
  convert: (field: MetaData, value: unknown) => unknown,
): Row {
  let out: Row | null = null;
  // Effective children (ADR-0039): a decimal may be inherited via extends, and a report's
  // derived ratio / average / sum is a decimal field of the report itself.
  for (const child of fieldsFor(owner, carriesDecimal)) {
    if (!(child.name in row)) continue;
    const v = row[child.name];
    if (v === null || v === undefined) continue;
    let next: unknown = v;
    if (child.subType === FIELD_SUBTYPE_DECIMAL) {
      next = convert(child, v);
    } else {
      const vo = valueObjectOf(child);
      if (vo === undefined) continue;
      const one = (el: unknown): unknown =>
        el !== null && typeof el === "object" && !Array.isArray(el) ? mapDecimals(vo, el as Row, convert) : el;
      if (child.subType === FIELD_SUBTYPE_MAP) {
        // The rule applies to EACH map value; keys are arbitrary text, never compared with the
        // value object's member names (a key named `amount` is just a key).
        if (typeof v === "object" && !Array.isArray(v)) {
          let mapped: Row | null = null;
          for (const [key, el] of Object.entries(v as Row)) {
            const m = one(el);
            if (m !== el) (mapped ??= { ...(v as Row) })[key] = m;
          }
          if (mapped !== null) next = mapped;
        }
      } else if (Array.isArray(v)) {
        const mapped = v.map(one);
        if (mapped.some((el, i) => el !== v[i])) next = mapped;
      } else {
        next = one(v);
      }
    }
    if (next === v) continue;
    out ??= { ...row };
    out[child.name] = next;
  }
  return out ?? row;
}

/** Read side: every `field.decimal` the row carries becomes its canonical string. */
function canonicalizeDecimals(entity: MetaData, row: Row): Row {
  return mapDecimals(entity, row, (_field, v) => decimalToWire(v));
}

/**
 * Write side: a `field.decimal` value is bound as its exact canonical string, and a decimal
 * declared `isArray` as an array of them. A string in the JSON-number grammar or a number a double
 * holds exactly is accepted; anything else, or a value the declared `@precision` / `@scale` cannot
 * hold (W3), is refused here rather than reaching a column that would round it, reject it with a
 * driver error, or store garbage. A decimal inside a jsonb value object is bound the same way.
 */
function bindDecimals(entity: MetaData, row: Row): Row {
  return mapDecimals(entity, row, (child, v) => {
    // ADR-0039: resolving — a decimal, its isArray and its @precision / @scale may be inherited.
    const precision = child.attr(FIELD_ATTR_PRECISION);
    const scale = child.attr(FIELD_ATTR_SCALE);
    const bind = (value: unknown): string => {
      const canonical = parseDecimalInput(value);
      if (canonical === undefined) {
        throw new Error(`field.decimal '${child.name}' cannot be written: ${JSON.stringify(value)} is not a decimal number (a string in the JSON-number grammar, or a number a double holds exactly: send a string for more than 15 significant digits)`);
      }
      if (!decimalFits(canonical, typeof precision === "number" ? precision : undefined, typeof scale === "number" ? scale : undefined)) {
        throw new Error(`field.decimal '${child.name}' cannot be written: ${canonical} does not fit @precision ${String(precision)} / @scale ${String(scale ?? 0)}`);
      }
      return canonical;
    };
    if (child.resolvedIsArray()) {
      if (!Array.isArray(v)) {
        throw new Error(`field.decimal '${child.name}' cannot be written: ${JSON.stringify(v)} is not an array of decimal numbers`);
      }
      return v.map((element) => (element === null ? null : bind(element)));
    }
    return bind(v);
  });
}

/**
 * Apply `convert` to every `field.duration` value of `owner` present in `row`, an `isArray` one
 * element by element, and recurse into a `field.object` / `field.map` whose value object declares
 * durations (as `mapDecimals` does). `top` says whether `owner` is the stored row itself: a
 * duration inside a jsonb value object is JSON, so it is always the canonical ISO string, while a
 * top-level duration column takes the dialect's spelling. A row is copied only when something
 * changed.
 */
function mapDurations(
  owner: MetaData, row: Row, convert: (field: MetaData, value: unknown, top: boolean) => unknown, top = true,
): Row {
  let out: Row | null = null;
  // ADR-0039: resolving — a duration may be inherited via extends.
  for (const child of fieldsFor(owner, carriesDuration)) {
    if (!(child.name in row)) continue;
    const v = row[child.name];
    if (v === null || v === undefined) continue;
    let next: unknown = v;
    if (child.subType === FIELD_SUBTYPE_DURATION) {
      next = Array.isArray(v)
        ? v.map((el) => (el === null || el === undefined ? el : convert(child, el, top)))
        : convert(child, v, top);
    } else {
      const vo = valueObjectOf(child);
      if (vo === undefined) continue;
      const one = (el: unknown): unknown =>
        el !== null && typeof el === "object" && !Array.isArray(el) ? mapDurations(vo, el as Row, convert, false) : el;
      if (child.subType === FIELD_SUBTYPE_MAP) {
        if (typeof v === "object" && !Array.isArray(v)) {
          let mapped: Row | null = null;
          for (const [key, el] of Object.entries(v as Row)) {
            const m = one(el);
            if (m !== el) (mapped ??= { ...(v as Row) })[key] = m;
          }
          if (mapped !== null) next = mapped;
        }
      } else if (Array.isArray(v)) {
        const mapped = v.map(one);
        if (mapped.some((el, i) => el !== v[i])) next = mapped;
      } else {
        next = one(v);
      }
    }
    if (next === v) continue;
    out ??= { ...row };
    out[child.name] = next;
  }
  return out ?? row;
}

/** Read side: a duration column's driver value (an interval's text or object, or the stored ISO
 *  string), and a duration inside a jsonb value object, become the canonical wire string. An
 *  interval with a year or month part throws. */
function canonicalizeDurations(entity: MetaData, row: Row): Row {
  return mapDurations(entity, row, (_field, v) => durationToWire(v));
}

/** Write side: a duration column is bound as the 64-bit microsecond integer SQLite, D1 and MySQL
 *  store it as, in the Postgres interval spelling on Postgres, which refuses a signed ISO-8601
 *  duration, and as a bigint microsecond count in the in-memory driver. A duration inside a jsonb value object,
 *  or an element of an `isArray` duration on SQLite / D1 / MySQL (a JSON array column), is JSON, so it is the
 *  canonical ISO string. A value that is not a duration is refused here, not by the database. */
function bindDurations(entity: MetaData, row: Row, dialect: Dialect): Row {
  return mapDurations(entity, row, (child, v, top) => {
    const micros = typeof v === "string" ? parseDurationLiteral(v) : undefined;
    if (micros === undefined) {
      throw new Error(`field.duration '${child.name}' cannot be written: ${JSON.stringify(v)} is not an ISO-8601 duration (such as PT1H30M; no years or months)`);
    }
    if (!top) return formatDuration(micros);
    if (dialect === "postgres") return formatPostgresInterval(micros);
    // ADR-0039: resolving. An array has no 64-bit column on SQLite or MySQL: it is a JSON array
    // in one text/json column, holding the canonical ISO strings, as the generated schema writes it.
    if ((dialect === "sqlite" || dialect === "mysql") && child.resolvedIsArray()) return formatDuration(micros);
    if (dialect === "sqlite" || dialect === "mysql") return durationToStoredMicros(micros);
    // The in-memory driver holds the exact microsecond count, so it compares and sorts as the
    // span does; it has no column, so no 64-bit limit.
    return micros;
  });
}
