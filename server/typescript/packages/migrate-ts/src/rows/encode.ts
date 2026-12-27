// A value from a rows file, typed against its field. The value is refused here, at
// `meta migrate`, or it is one both engines store as the runtime would write it.

import { isIP } from "node:net";
import {
  DURATION_MICROS_MAX,
  DURATION_MICROS_MIN,
  FIELD_ATTR_LOCAL_TIME,
  FIELD_ATTR_OBJECT_REF,
  FIELD_ATTR_VALUES,
  FIELD_ATTR_VALUE_TYPE,
  FIELD_SUBTYPE_BOOLEAN,
  FIELD_SUBTYPE_CURRENCY,
  FIELD_SUBTYPE_DATE,
  FIELD_SUBTYPE_DECIMAL,
  FIELD_SUBTYPE_DOUBLE,
  FIELD_SUBTYPE_DURATION,
  FIELD_SUBTYPE_ENUM,
  FIELD_SUBTYPE_FLOAT,
  FIELD_SUBTYPE_INET,
  FIELD_SUBTYPE_INT,
  FIELD_SUBTYPE_LONG,
  FIELD_SUBTYPE_MAP,
  FIELD_SUBTYPE_OBJECT,
  FIELD_SUBTYPE_STRING,
  FIELD_SUBTYPE_TIME,
  FIELD_SUBTYPE_TIMESTAMP,
  FIELD_SUBTYPE_UUID,
  formatPostgresInterval,
  isMetaObject,
  parseDurationLiteral,
  refTarget,
  storedEnumValue,
  type MetaField,
  type MetaObject,
} from "@metaobjectsdev/metadata";
import { arrayElementSqlType, fieldSqlType, intValueMapOf } from "../expected-schema.js";
import type { SqlType } from "../sql-type.js";
import type { Dialect } from "../types.js";
import type { Literal } from "./literal.js";
import type { RecordValue } from "./types.js";

export interface Encoded {
  literal: Literal;
  /** The value as the committed record and a message show it. */
  record: RecordValue;
}

/** Why a value does not fit its field: the end of a sentence that starts with the field. */
export class ValueRefused extends Error {}

const refuse = (why: string): never => { throw new ValueRefused(why); };

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,3})?$/;
const TIMESTAMP = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2}(?:\.\d+)?)(Z|[+-]\d{2}:\d{2})?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DECIMAL = /^-?\d+(\.\d+)?$/;
/** A 64-bit float holds any decimal of this many digits exactly; a longer one may be rounded. */
const EXACT_DIGITS = 15;

/** A value as a message shows it. */
export function show(raw: unknown): string {
  if (typeof raw === "bigint") return String(raw);
  if (typeof raw === "string") return raw === "" || raw.trim() !== raw ? JSON.stringify(raw) : raw;
  if (raw !== null && typeof raw === "object") {
    return JSON.stringify(raw, (_k, v: unknown) => (typeof v === "bigint" ? Number(v) : v));
  }
  return String(raw);
}

function isDay(text: string): boolean {
  const m = DATE.exec(text);
  if (m === null) return false;
  const at = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text && m[1] !== "0000";
}

function textOf(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw !== null && typeof raw === "object") return refuse("is a text, and the file gives a list or a map");
  return refuse(`is a text; write ${show(raw)} in quotes`);
}

function integer(raw: unknown, bits: 32 | 64): bigint {
  const value = typeof raw === "bigint" ? raw : typeof raw === "number" && Number.isSafeInteger(raw) ? BigInt(raw) : undefined;
  if (value === undefined) return refuse(`is a whole number, and ${show(raw)} is not one${typeof raw === "string" ? " (leave out the quotes)" : ""}`);
  const limit = 1n << BigInt(bits - 1);
  if (value < -limit || value >= limit) return refuse(`does not hold a number as large as ${value}`);
  return value;
}

const recordInt = (v: bigint): RecordValue => {
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : String(v);
};

function decimal(raw: unknown, type: SqlType): string {
  let text: string;
  if (typeof raw === "bigint") text = String(raw);
  else if (typeof raw === "number" && Number.isFinite(raw)) {
    text = String(raw);
    if (!DECIMAL.test(text) || text.replace(/\D/g, "").length > EXACT_DIGITS) {
      return refuse(`is an exact decimal; write ${text} in quotes, with every digit, so none is lost`);
    }
  } else if (typeof raw === "string" && DECIMAL.test(raw)) text = raw;
  else return refuse(`is a decimal number, and ${show(raw)} is not one`);
  const [whole, fraction = ""] = text.replace("-", "").split(".") as [string, string?];
  if (type.kind === "numeric" && type.precision !== undefined) {
    const scale = type.scale ?? 0;
    if (fraction.replace(/0+$/, "").length > scale) {
      return refuse(`holds ${scale} digits after the point, and ${text} has more`);
    }
    if (whole.replace(/^0+/, "").length > type.precision - scale) {
      return refuse(`holds ${type.precision - scale} digits before the point, and ${text} has more`);
    }
  }
  return text;
}

function timestamp(raw: unknown, local: boolean): string {
  const text = textOf(raw);
  const m = TIMESTAMP.exec(text);
  if (m === null || !isDay(m[1]!)) return refuse(`is a date and time (2027-01-31T09:00:00${local ? "" : "Z"}), and ${show(text)} is not one`);
  if (local && m[3] !== undefined) return refuse(`is a local time, so ${text} must not end in ${m[3]}`);
  if (!local && m[3] === undefined) return refuse(`is a moment in time; end ${text} in Z or an offset such as +02:00`);
  if (/\.\d{4,}/.test(m[2]!)) return refuse(`keeps milliseconds, and ${text} has more digits`);
  const at = new Date(`${m[1]}T${m[2]}${m[3] ?? "Z"}`);
  if (Number.isNaN(at.getTime())) return refuse(`is a date and time, and ${text} is not one`);
  const iso = at.toISOString();
  if (!local) return iso;
  return iso.endsWith(".000Z") ? iso.slice(0, 19) : iso.slice(0, 23);
}

function enumMember(field: MetaField, raw: unknown): string {
  // ADR-0039: resolving, @values may be inherited.
  const values = (field.attr(FIELD_ATTR_VALUES) as unknown[] | undefined) ?? [];
  if (typeof raw !== "string" || !values.includes(raw)) {
    return refuse(`is one of ${values.join(", ")}, and ${show(raw)} is not in that list`);
  }
  return raw;
}

function inet(raw: unknown): string {
  const text = textOf(raw);
  const [host, prefix, extra] = text.split("/");
  const version = isIP(host ?? "");
  const bits = prefix === undefined ? 0 : /^\d{1,3}$/.test(prefix) ? Number(prefix) : Infinity;
  if (version === 0 || extra !== undefined || bits > (version === 4 ? 32 : 128)) {
    return refuse(`is an IP address, and ${show(text)} is not one`);
  }
  return text;
}

const isPlainMap = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** Any JSON value, with whole numbers as numbers. */
function anyJson(raw: unknown): RecordValue {
  if (typeof raw === "bigint") {
    const n = Number(raw);
    return Number.isSafeInteger(n) ? n : refuse(`holds JSON, where ${raw} is too large to keep every digit`);
  }
  if (typeof raw === "number" && !Number.isFinite(raw)) return refuse(`holds JSON, which has no ${raw}`);
  if (Array.isArray(raw)) return raw.map(anyJson);
  if (isPlainMap(raw)) return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, anyJson(v)]));
  return raw as RecordValue;
}

/** A field's value inside a JSON column: the wire form. */
function jsonOf(field: MetaField, raw: unknown, path: string, dialect: Dialect): RecordValue {
  if (field.resolvedIsArray()) {
    if (!Array.isArray(raw)) return refuse(`${path} is a list, and the file gives ${show(raw)}`.trim());
    return raw.map((item, i) => jsonItem(field, item, `${path}[${i}]`, dialect));
  }
  return jsonItem(field, raw, path, dialect);
}

/** Runs `read`; a refused value is told under its path inside the column. */
function within<T>(path: string, read: () => T): T {
  try {
    return read();
  } catch (e) {
    if (e instanceof ValueRefused) throw new ValueRefused(`${path} ${e.message}`.trim());
    throw e;
  }
}

function jsonObject(target: MetaObject, raw: unknown, path: string, dialect: Dialect): RecordValue {
  if (!isPlainMap(raw)) return refuse(`${path} is an object, and the file gives ${show(raw)}`.trim());
  const members = new Map(target.fields().map((f) => [f.name, f]));
  const out: Record<string, RecordValue> = {};
  for (const [name, value] of Object.entries(raw)) {
    const member = members.get(name);
    const inner = path === "" ? name : `${path}.${name}`;
    if (member === undefined) return refuse(`${inner} is not a field of ${target.name}`);
    if (value === null) {
      if (member.isRequired) return refuse(`${inner} is required, and the file empties it`);
      out[name] = null;
    } else out[name] = jsonOf(member, value, inner, dialect);
  }
  for (const member of members.values()) {
    if (member.isRequired && !(member.name in raw)) {
      return refuse(`${path === "" ? member.name : `${path}.${member.name}`} is required, and the file does not give it`);
    }
  }
  return out;
}

function jsonItem(field: MetaField, raw: unknown, path: string, dialect: Dialect): RecordValue {
  if (field.subType === FIELD_SUBTYPE_OBJECT) {
    const target = refTarget(field, FIELD_ATTR_OBJECT_REF);
    if (target !== undefined && isMetaObject(target)) return jsonObject(target, raw, path, dialect);
    if (!isPlainMap(raw)) return refuse(`${path} is an object, and the file gives ${show(raw)}`.trim());
    return anyJson(raw);
  }
  if (field.subType === FIELD_SUBTYPE_MAP) {
    if (!isPlainMap(raw)) return refuse(`${path} is a map, and the file gives ${show(raw)}`.trim());
    const target = refTarget(field, FIELD_ATTR_OBJECT_REF);
    const valueType = field.attr(FIELD_ATTR_VALUE_TYPE) as string | undefined;
    return Object.fromEntries(Object.entries(raw).map(([k, v]) => {
      const inner = path === "" ? k : `${path}.${k}`;
      if (target !== undefined && isMetaObject(target)) return [k, jsonObject(target, v, inner, dialect)];
      if (valueType === undefined) return [k, anyJson(v)];
      return [k, within(inner, () => jsonScalar(field, { kind: "text" }, v, dialect, valueType))];
    }));
  }
  if (field.subType === FIELD_SUBTYPE_ENUM) return within(path, () => enumMember(field, raw));
  const type = field.resolvedIsArray() ? arrayElementSqlType(field) ?? { kind: "text" as const } : fieldSqlType(field);
  return within(path, () => jsonScalar(field, type, raw, dialect));
}

/** A single value inside a JSON column. A decimal is written as the author wrote it. */
function jsonScalar(field: MetaField, type: SqlType, raw: unknown, dialect: Dialect, subType?: string): RecordValue {
  const { literal, record } = encodeScalar(field, type, raw, dialect, subType);
  // The record keeps a whole number past 2^53 as text, and JSON would then hold a text.
  return literal.kind === "number" && typeof raw === "bigint" && typeof record === "string" ? anyJson(raw) : record;
}

function encodeScalar(field: MetaField, type: SqlType, raw: unknown, dialect: Dialect, subType: string = field.subType): Encoded {
  const text = (value: string): Encoded => ({ literal: { kind: "text", text: value }, record: value });
  if (type.kind === "uuid" || subType === FIELD_SUBTYPE_UUID) {
    const value = textOf(raw);
    return UUID.test(value) ? text(value.toLowerCase()) : refuse(`is a UUID, and ${show(value)} is not one`);
  }
  switch (subType) {
    case FIELD_SUBTYPE_INT:
    case FIELD_SUBTYPE_LONG:
    case FIELD_SUBTYPE_CURRENCY: {
      const value = integer(raw, subType === FIELD_SUBTYPE_INT ? 32 : 64);
      return { literal: { kind: "number", text: String(value) }, record: recordInt(value) };
    }
    case FIELD_SUBTYPE_DOUBLE:
    case FIELD_SUBTYPE_FLOAT: {
      const value = typeof raw === "bigint" ? Number(raw) : raw;
      if (typeof value !== "number" || !Number.isFinite(value)) return refuse(`is a number, and ${show(raw)} is not one`);
      return { literal: { kind: "number", text: String(value) }, record: value };
    }
    case FIELD_SUBTYPE_DECIMAL: {
      const value = decimal(raw, type);
      return { literal: { kind: "decimal", text: value }, record: value };
    }
    case FIELD_SUBTYPE_BOOLEAN:
      if (typeof raw !== "boolean") return refuse(`is true or false, and the file gives ${show(raw)}`);
      return { literal: { kind: "boolean", value: raw }, record: raw };
    case FIELD_SUBTYPE_DATE: {
      const value = textOf(raw);
      return isDay(value) ? text(value) : refuse(`is a date (2027-01-31), and ${show(value)} is not one`);
    }
    case FIELD_SUBTYPE_TIME: {
      const value = textOf(raw);
      return TIME.test(value) ? text(value) : refuse(`is a time (09:30:00), and ${show(value)} is not one`);
    }
    case FIELD_SUBTYPE_TIMESTAMP: return text(timestamp(raw, field.attr(FIELD_ATTR_LOCAL_TIME) === true));
    case FIELD_SUBTYPE_DURATION: {
      const written = textOf(raw);
      const micros = parseDurationLiteral(written);
      if (micros === undefined || micros < DURATION_MICROS_MIN || micros > DURATION_MICROS_MAX) {
        return refuse(`is a duration (PT1H30M), and ${show(written)} is not one`);
      }
      return {
        literal: dialect === "postgres"
          ? { kind: "text", text: formatPostgresInterval(micros) }
          : { kind: "number", text: String(micros) },
        record: written,
      };
    }
    case FIELD_SUBTYPE_INET: return text(type.kind === "inet" ? inet(raw) : textOf(raw));
    case FIELD_SUBTYPE_ENUM: {
      const member = enumMember(field, raw);
      const stored = intValueMapOf(field)?.[member];
      return {
        literal: stored !== undefined
          ? { kind: "number", text: String(stored) }
          : { kind: "text", text: storedEnumValue(field, member) },
        record: member,
      };
    }
    default: {
      const value = textOf(raw);
      if (type.kind === "text" && type.maxLength !== undefined && [...value].length > type.maxLength) {
        return refuse(`holds ${type.maxLength} characters, and ${show(value)} has ${[...value].length}`);
      }
      return text(value);
    }
  }
}

/** The value of one column. `null` empties it; throws {@link ValueRefused} when it does not fit. */
export function encodeValue(field: MetaField, type: SqlType, raw: unknown, dialect: Dialect): Encoded {
  if (raw === null || raw === undefined) return { literal: { kind: "null" }, record: null };
  const holdsNul = (v: unknown): boolean =>
    typeof v === "string" ? v.includes("\0") : v !== null && typeof v === "object" && Object.entries(v).some(([k, x]) => holdsNul(k) || holdsNul(x));
  if (holdsNul(raw)) return refuse("cannot hold the character U+0000");
  if (field.subType === FIELD_SUBTYPE_OBJECT || field.subType === FIELD_SUBTYPE_MAP) {
    const record = jsonOf(field, raw, "", dialect);
    return { literal: { kind: "json", text: JSON.stringify(record) }, record };
  }
  if (field.resolvedIsArray()) {
    if (!Array.isArray(raw)) return refuse(`is a list, and the file gives ${show(raw)}`);
    const element = arrayElementSqlType(field) ?? { kind: "text" as const };
    const items = raw.map((item) => (item === null ? refuse("is a list, and one of its values is empty") : encodeScalar(field, element, item, dialect)));
    const stored = items.map(({ literal }) =>
      literal.kind === "boolean" ? String(literal.value) : "text" in literal ? literal.text : null);
    // SQLite keeps the list as JSON, where a duration stands as its text (as the runtime writes it).
    const json = `[${items.map(({ literal, record }) =>
      literal.kind === "number" && field.subType !== FIELD_SUBTYPE_DURATION ? literal.text : JSON.stringify(
        literal.kind === "boolean" ? literal.value : field.subType === FIELD_SUBTYPE_DURATION ? record
        : "text" in literal ? literal.text : null)).join(",")}]`;
    return { literal: { kind: "array", elements: stored, json }, record: items.map((i) => i.record) };
  }
  if (type.kind === "json") {
    const record = anyJson(raw);
    return { literal: { kind: "json", text: JSON.stringify(record) }, record };
  }
  return encodeScalar(field, type, raw, dialect);
}
