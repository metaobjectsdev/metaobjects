// list-marker.ts — the marker a list answers as `next` and takes back as `after`. It carries the
// sort it was cut under and the sort-key and identity values of the last row of a page, so the next
// page starts behind that row whatever was inserted or deleted meanwhile. Clients treat it as
// opaque. It is not signed: every value is checked against its column's type here, so a marker
// somebody edited is a 400 or another page of the same list, never a database error. Free of
// drizzle-orm, like `list-params.ts`.

import { FIELD_SUBTYPE_UUID } from "@metaobjectsdev/metadata";
import { matchesFormat } from "./filter-value-format.js";
import { brokenMarkerError, type ListSort } from "./list-query.js";

/** One value of a marker: exact text, a number the engine stores as one, or null. */
export type MarkerValue = string | number | null;

/** What a column's text must look like for the engine to read it back. */
export type MarkerKind =
  | "smallint" | "integer" | "bigint" | "decimal" | "float" | "boolean" | "uuid" | "date" | "time" | "timestamp" | "interval" | "text";

/** Whether `kind` is an integer column (needs exact integer cast on SQLite / MySQL). */
export function isIntegerMarkerKind(kind: MarkerKind): boolean {
  return kind === "smallint" || kind === "integer" || kind === "bigint";
}

/** Whether a marker value for `kind` is read and carried as text on `dialect` (else as a JS number). */
export function readMarkerAsText(kind: MarkerKind, dialect: "postgres" | "sqlite" | "mysql" | "memory"): boolean {
  if (dialect === "postgres") return true;
  if (dialect === "sqlite") return isIntegerMarkerKind(kind);
  if (dialect === "memory") return kind !== "smallint" && kind !== "integer" && kind !== "float";
  return kind !== "text" && kind !== "float";
}

/** Convert a raw exact-selected value from a driver into a {@link MarkerValue}. */
export const toMarkerValue = (v: unknown): MarkerValue =>
  v === null || v === undefined ? null : typeof v === "number" ? v : String(v);

/** Whether `value` is valid in a marker for a column of `kind` / `nullable` on `dialect`. */
export function acceptsMarkerValue(
  kind: MarkerKind,
  nullable: boolean,
  value: MarkerValue,
  dialect: "postgres" | "sqlite" | "mysql" | "memory",
): boolean {
  if (value === null) return nullable;
  if (typeof value === "number") return !readMarkerAsText(kind, dialect) && Number.isFinite(value);
  if (dialect === "sqlite" && !isIntegerMarkerKind(kind)) return true;
  return isMarkerText(kind, value);
}

/** Bumped when the layout changes, so a marker of an older deploy is refused, not misread. */
const MARKER_VERSION = 1;

/** The kind of a column from its SQL type name, on every dialect; anything unrecognised is text. */
export function markerKindOf(sqlType: string | undefined): MarkerKind {
  const t = (sqlType ?? "").toLowerCase();
  if (/^(smallint|smallserial|tinyint)\b/.test(t)) return "smallint";
  if (/^(int|integer|mediumint|serial)\b/.test(t)) return "integer";
  if (/^(bigint|bigserial)\b/.test(t)) return "bigint";
  if (/^(numeric|decimal)\b/.test(t)) return "decimal";
  if (/^(real|float|double)\b/.test(t)) return "float";
  if (/^bool/.test(t)) return "boolean";
  if (/^uuid\b/.test(t)) return "uuid";
  if (/^date\b/.test(t)) return "date";
  if (/^time\b/.test(t)) return "time";
  if (/^(timestamp|datetime)/.test(t)) return "timestamp";
  if (/^interval\b/.test(t)) return "interval";
  return "text";
}

const INTEGER_MAX: Readonly<Record<string, bigint>> = { smallint: 32767n, integer: 2147483647n, bigint: 9223372036854775807n };
const DECIMAL = /^(?:-?\d{1,1000}(?:\.\d{1,1000})?|NaN)$/;
const FLOAT = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d{1,3})?|NaN|-?Infinity)$/;
const DAY = String.raw`(\d{4,6})-(\d\d)-(\d\d)`;
const CLOCK = String.raw`(\d\d):(\d\d):(\d\d)(?:\.\d{1,9})?`;
const ZONE = String.raw`(?:Z|[+-]\d\d(?::\d\d){0,2})?`;
const DATE_TEXT = new RegExp(`^${DAY}(?: BC)?$`);
const TIME_TEXT = new RegExp(`^${CLOCK}${ZONE}$`);
const TIMESTAMP_TEXT = new RegExp(`^${DAY}[ T]${CLOCK}${ZONE}(?: BC)?$`);
const INTERVAL_TEXT = /^(?=.)(?:-?\d+ (?:years?|mons?|days?)(?: |$))*(?:[+-]?\d+:\d\d:\d\d(?:\.\d+)?)?$/;

function isDay(y: string | undefined, m: string | undefined, d: string | undefined): boolean {
  const month = Number(m);
  // Day 0 of the next month is this month's last day.
  return month >= 1 && month <= 12 && Number(d) >= 1 && Number(d) <= new Date(Date.UTC(2000 + (Number(y) % 400), month, 0)).getUTCDate();
}
const isClock = (h: string | undefined, m: string | undefined, s: string | undefined): boolean =>
  Number(h) <= 23 && Number(m) <= 59 && Number(s) <= 59;

/** Whether `text` is a value the engine reads as `kind`, so binding it cannot fail. */
export function isMarkerText(kind: MarkerKind, text: string): boolean {
  switch (kind) {
    case "smallint":
    case "integer":
    case "bigint": {
      if (!/^-?\d{1,19}$/.test(text)) return false;
      const n = BigInt(text);
      const max = INTEGER_MAX[kind] as bigint;
      return n <= max && n >= -max - 1n;
    }
    case "decimal": return DECIMAL.test(text);
    case "float": return FLOAT.test(text) && (Number.isFinite(Number(text)) || /[Ny]/.test(text));
    case "boolean": return /^(?:true|false|0|1)$/.test(text);
    case "uuid": return matchesFormat(FIELD_SUBTYPE_UUID, text);
    case "date": {
      const m = DATE_TEXT.exec(text);
      return text === "infinity" || text === "-infinity" || (m !== null && isDay(m[1], m[2], m[3]));
    }
    case "time": {
      const m = TIME_TEXT.exec(text);
      return text === "24:00:00" || (m !== null && isClock(m[1], m[2], m[3]));
    }
    case "timestamp": {
      const m = TIMESTAMP_TEXT.exec(text);
      return text === "infinity" || text === "-infinity" || (m !== null && isDay(m[1], m[2], m[3]) && isClock(m[4], m[5], m[6]));
    }
    case "interval": return INTERVAL_TEXT.test(text);
    // Postgres refuses a NUL in text.
    case "text": return !text.includes("\u0000");
  }
}

/** The sort a marker belongs to: `priority:desc,id:desc` (or `name:asc:insensitive,id:asc`). */
const signature = (keys: readonly ListSort[]): string =>
  keys.map((k) => (k.textCase !== undefined ? `${k.field}:${k.order}:${k.textCase}` : `${k.field}:${k.order}`)).join(",");

/** The marker of the row whose key values are `values`, in the order of `keys`. */
export function encodeMarker(keys: readonly ListSort[], values: readonly MarkerValue[]): string {
  const bytes = new TextEncoder().encode(JSON.stringify([MARKER_VERSION, signature(keys), values]));
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * The key values `marker` carries, one per key. Throws the contract's refusal when it is no marker,
 * was cut under another sort, carries null for a non-nullable key, or carries a value `accepts`
 * refuses for its key.
 */
export function decodeMarker(
  marker: string,
  keys: readonly ListSort[],
  accepts: (index: number, value: MarkerValue) => boolean,
): MarkerValue[] {
  let parsed: unknown;
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(marker)) throw brokenMarkerError(marker);
    const bytes = Uint8Array.from(atob(marker.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw brokenMarkerError(marker);
  }
  const [version, sort, values] = Array.isArray(parsed) ? (parsed as unknown[]) : [];
  const sound = version === MARKER_VERSION && sort === signature(keys) && Array.isArray(values) && values.length === keys.length
    && values.every((v, i) => (v === null || typeof v === "string" || typeof v === "number") && accepts(i, v));
  if (!sound) throw brokenMarkerError(marker);
  return values as MarkerValue[];
}

/** One key's direction and nullability for {@link keysetCondition}. */
export interface MarkerKeySpec {
  readonly order: ListSort["order"];
  readonly nullable: boolean;
}

/** Expression constructors fed to {@link keysetCondition} by a Drizzle or ObjectManager caller. */
export interface KeysetOps<E> {
  compare(index: number, op: "gt" | "gte" | "lt" | "lte" | "eq", value: string | number): E;
  isNull(index: number, not: boolean): E;
  and(parts: readonly E[]): E;
  or(parts: readonly E[]): E;
  never(): E;
}

/**
 * The rows that come after the row `values` names: past it on the first key, or level with it there
 * and past it on the next, and so on. Null counts as larger than any value, as the order has it. A
 * leading bound on the first key repeats what the alternatives imply, because an engine can start
 * an index scan at a bound but not at an OR.
 */
export function keysetCondition<E>(
  keys: readonly MarkerKeySpec[],
  values: readonly MarkerValue[],
  ops: KeysetOps<E>,
): E {
  let after: E | undefined;
  for (let i = keys.length - 1; i >= 0; i--) {
    const key = keys[i] as MarkerKeySpec;
    const value = values[i] ?? null;
    const past: E | undefined = value === null
      ? (key.order === "desc" ? ops.isNull(i, true) : undefined)
      : key.order === "desc"
        ? ops.compare(i, "lt", value)
        : key.nullable
          ? ops.or([ops.compare(i, "gt", value), ops.isNull(i, false)])
          : ops.compare(i, "gt", value);
    const level: E = value === null ? ops.isNull(i, false) : ops.compare(i, "eq", value);
    const deeper: E | undefined = after === undefined ? undefined : ops.and([level, after]);
    after = past !== undefined && deeper !== undefined ? ops.or([past, deeper]) : (past ?? deeper);
  }
  const first = keys[0] as MarkerKeySpec;
  const value = values[0] ?? null;
  const from: E | undefined = value === null
    ? (first.order === "asc" ? ops.isNull(0, false) : undefined)
    : first.order === "desc"
      ? ops.compare(0, "lte", value)
      : first.nullable ? undefined : ops.compare(0, "gte", value);
  const body = after ?? ops.never();
  return from === undefined ? body : ops.and([from, body]);
}

/**
 * The full order of a list: the keys the request named, then every identity field not among them,
 * so no two rows tie and a page never overlaps the next. The identity runs ascending whatever
 * the direction of the named keys.
 */
export function withIdentity(sort: readonly ListSort[], identity: readonly string[]): ListSort[] {
  return [...sort, ...identity.filter((f) => !sort.some((k) => k.field === f)).map((field): ListSort => ({ field, order: "asc" }))];
}
