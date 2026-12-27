// What a column filter's controls hold, and the filter they stand for.
//
// A person types a date and time to the minute, and the stored value has seconds. So a rule on
// such a column is about the whole minute: "is 10:30" is every value from 10:30:00 up to 10:31:00.

import { currencyDecimalSeparator, minorUnitsFor, parseCurrency } from "../currency.js";
import type { UiColumnFilterKind, UiColumnFilterSpec } from "../ui-catalog.js";

export type Rule = "eq" | "ne" | "like" | "gt" | "gte" | "lt" | "lte" | "between" | "in" | "empty" | "filled";

export interface Draft {
  readonly rule: Rule;
  readonly from: string;
  readonly to: string;
  readonly many: readonly string[];
  /** The browser holds text here that it does not hand over: a half-typed date. */
  readonly badFrom?: boolean | undefined;
  readonly badTo?: boolean | undefined;
}

/** The filter a draft stands for (`undefined`: none), or why it stands for none yet. */
export type DraftFilter = { readonly filter: unknown } | { readonly error: string };

/** One typed value: the first moment it covers and the first one after it. */
interface Span {
  readonly start: string;
  /** Absent for the last minute of a day. */
  readonly end?: string | undefined;
}

const RULE_ORDER: readonly Rule[] = ["like", "eq", "ne", "gte", "lte", "gt", "lt", "between", "in", "empty", "filled"];

/** The rules a column's controls offer, from the operators the server takes for the field. */
export function rulesFor(spec: UiColumnFilterSpec): Rule[] {
  const has = (op: string): boolean => spec.ops.includes(op);
  return RULE_ORDER.filter((rule) => {
    if (rule === "between") return has("gte") && has("lte");
    if (rule === "empty" || rule === "filled") return has("isNull");
    // A closed list of values has no beginning to match on.
    if (rule === "like" && spec.kind === "choice") return false;
    return has(rule);
  });
}

const SPAN_KINDS: ReadonlySet<UiColumnFilterKind> = new Set(["datetime", "instant", "time"]);
/** An amount is written with commas in it, and a name may hold one. */
const COMMA_KINDS: ReadonlySet<UiColumnFilterKind> = new Set(["number", "date", "datetime", "instant", "time"]);

/** What stands between the values of "is any of", as the input shows it. */
export function manySeparator(kind: UiColumnFilterKind): string {
  return COMMA_KINDS.has(kind) ? ", " : "; ";
}

/** Escape SQL LIKE wildcards (`%`, `_`) and the escape character (`\`) so typed text matches literally. */
export function escapeLikeLiteral(text: string): string {
  return text.replace(/[\\%_]/g, "\\$&");
}

/** Inverse of `${escapeLikeLiteral(text)}%`: drop an unescaped trailing `%` and unescape `\%`, `\_`, `\\`. */
function readLikePrefix(pattern: string): string {
  const parts: { readonly ch: string; readonly escaped: boolean }[] = [];
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    const next = pattern[i + 1];
    if (ch === "\\" && (next === "%" || next === "_" || next === "\\")) {
      parts.push({ ch: next, escaped: true });
      i += 1;
    } else {
      parts.push({ ch, escaped: false });
    }
  }
  const last = parts.at(-1);
  if (last !== undefined && !last.escaped && last.ch === "%") parts.pop();
  return parts.map((p) => p.ch).join("");
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** Local date and time, to the minute, or to the second when it has one. */
function localText(d: Date): string {
  const seconds = d.getSeconds() === 0 ? "" : `:${pad(d.getSeconds())}`;
  return `${String(d.getFullYear()).padStart(4, "0")}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}${seconds}`;
}

/** One value as its input shows it. */
function toInput(spec: UiColumnFilterSpec, value: unknown): string {
  if (value === undefined || value === null) return "";
  const text = String(value);
  if (spec.kind === "currency") {
    const minor = Number(text);
    if (text === "" || !Number.isFinite(minor)) return "";
    const digits = minorUnitsFor(spec.currency ?? "USD", spec.locale);
    return (minor / 10 ** digits)
      .toFixed(digits)
      .replace(".", currencyDecimalSeparator(spec.currency, spec.locale));
  }
  if (spec.kind === "instant") {
    const d = new Date(text);
    return Number.isNaN(d.getTime()) ? "" : localText(d);
  }
  if (spec.kind === "datetime" || spec.kind === "time") return text.replace(/(\d\d:\d\d):00(\.0+)?$/, "$1");
  return text;
}

function isDay(text: string): boolean {
  const d = new Date(`${text}T00:00:00Z`);
  return /^\d{4}-\d\d-\d\d$/.test(text) && !Number.isNaN(d.getTime()) && d.toISOString().startsWith(text);
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

/** The moment `text` names, as milliseconds of its own kind's clock, and how long it lasts. */
function toMoment(kind: UiColumnFilterKind, text: string): { at: number; lasts: number } | undefined {
  const [day, clock, rest] = kind === "time" ? ["1970-01-01", text] : text.split(/[T ]+/);
  if (day === undefined || clock === undefined || rest !== undefined || !isDay(day) || !CLOCK.test(clock)) return undefined;
  // Only an instant is read in the person's own time zone.
  const at = new Date(`${day}T${clock}${kind === "instant" ? "" : "Z"}`).getTime();
  return Number.isNaN(at) ? undefined : { at, lasts: at % 60_000 === 0 ? 60_000 : 1_000 };
}

function momentWire(kind: UiColumnFilterKind, at: number): string {
  const iso = new Date(at).toISOString();
  if (kind === "instant") return iso;
  return kind === "time" ? iso.slice(11, 19) : iso.slice(0, 19);
}

/** What one text means on the wire, or `undefined` when it is not a value of this kind. */
function toSpan(spec: UiColumnFilterSpec, text: string): Span | undefined {
  switch (spec.kind) {
    case "currency": {
      const minor = parseCurrency(text, spec.currency, spec.locale);
      return minor === null ? undefined : { start: String(minor) };
    }
    case "number":
      // "12." is a number on its way.
      return /^-?(\d+\.?\d*|\.\d+)$/.test(text) ? { start: text.replace(/\.$/, "") } : undefined;
    case "date":
      return isDay(text) ? { start: text } : undefined;
    case "datetime":
    case "instant":
    case "time": {
      const moment = toMoment(spec.kind, text);
      if (moment === undefined) return undefined;
      const after = moment.at + moment.lasts;
      const start = momentWire(spec.kind, moment.at);
      return spec.kind === "time" && after >= 86_400_000 ? { start } : { start, end: momentWire(spec.kind, after) };
    }
    default:
      return { start: text };
  }
}

/** Whether rules cover the whole typed minute; a server that takes no range gets the plain value. */
function coversSpan(spec: UiColumnFilterSpec): boolean {
  return SPAN_KINDS.has(spec.kind) && spec.ops.includes("gte") && spec.ops.includes("lt");
}

const inside = ({ start, end }: Span) => ({ gte: start, ...(end !== undefined ? { lt: end } : {}) });
const upTo = ({ end }: Span) => (end !== undefined ? { lt: end } : { gte: "00:00:00" });

function spanFilter(rule: Rule, spans: readonly Span[]): unknown {
  const span = spans[0]!;
  switch (rule) {
    case "eq":
      return inside(span);
    case "ne":
      return span.end === undefined ? { lt: span.start } : { or: [{ lt: span.start }, { gte: span.end }] };
    case "gt":
      return span.end === undefined ? { gt: "23:59:59" } : { gte: span.end };
    case "lte":
      return upTo(span);
    case "in":
      return spans.length === 1 ? inside(span) : { or: spans.map(inside) };
    default:
      return { [rule]: span.start };
  }
}

const EXAMPLES: Partial<Record<UiColumnFilterKind, readonly [what: string, example: string]>> = {
  number: ["a number", "12.5"],
  date: ["a date", "2026-01-31"],
  datetime: ["a date and time", "2026-01-31 14:30"],
  instant: ["a date and time", "2026-01-31 14:30"],
  time: ["a time", "14:30"],
};

function notAValue(spec: UiColumnFilterSpec, text: string): { error: string } {
  const [what, example] = EXAMPLES[spec.kind] ?? ["an amount", toInput(spec, 12 * 10 ** minorUnitsFor(spec.currency ?? "USD", spec.locale))];
  return { error: `${text === "" ? "This" : `“${text}”`} is not ${what}. Write it like ${example}.` };
}

export function draftToFilter(spec: UiColumnFilterSpec, draft: Draft): DraftFilter {
  const { rule } = draft;
  if (rule === "empty" || rule === "filled") return { filter: { isNull: String(rule === "empty") } };
  if (rule === "in" && spec.kind === "choice") {
    return { filter: draft.many.length > 0 ? { in: [...draft.many] } : undefined };
  }
  if (draft.badFrom === true || (rule === "between" && draft.badTo === true)) return notAValue(spec, "");

  const texts = rule === "in"
    ? draft.from.split(COMMA_KINDS.has(spec.kind) ? /[;,]/ : ";").map((t) => t.trim()).filter((t) => t !== "")
    : [draft.from.trim(), ...(rule === "between" ? [draft.to.trim()] : [])];
  const spans: (Span | undefined)[] = [];
  for (const text of texts) {
    const span = text === "" ? undefined : toSpan(spec, text);
    if (span === undefined && text !== "") return notAValue(spec, text);
    spans.push(span);
  }
  const given = spans.filter((s): s is Span => s !== undefined);
  if (given.length === 0) return { filter: undefined };

  if (rule === "between") {
    const [from, to] = spans;
    return {
      filter: {
        ...(to === undefined ? {} : coversSpan(spec) ? upTo(to) : { lte: to.start }),
        ...(from === undefined ? {} : { gte: from.start }),
      },
    };
  }
  if (coversSpan(spec)) return { filter: spanFilter(rule, given) };
  if (rule === "in") {
    const values = given.map((s) => s.start);
    return { filter: values.some((v) => v.includes(",")) ? { or: values.map((eq) => ({ eq })) } : { in: values } };
  }
  return { filter: { [rule]: rule === "like" ? `${escapeLikeLiteral(given[0]!.start)}%` : given[0]!.start } };
}

/** The values `{gte, lt}` covers: one typed value, or the first and the last. */
function readRange(spec: UiColumnFilterSpec, gte: unknown, lt: unknown): Pick<Draft, "rule" | "from" | "to"> | undefined {
  const from = toInput(spec, gte);
  const first = toMoment(spec.kind, from);
  const end = toMoment(spec.kind, toInput(spec, lt));
  if (first === undefined || end === undefined) return undefined;
  if (first.at + first.lasts === end.at) return { rule: "eq", from, to: "" };
  return { rule: "between", from, to: toInput(spec, momentWire(spec.kind, end.at - end.lasts)) };
}

/** A filter as its controls show it: the inverse of {@link draftToFilter}. */
export function readDraft(spec: UiColumnFilterSpec, value: unknown, fallback: Rule): Draft {
  const none: Draft = { rule: fallback, from: "", to: "", many: [] };
  if (value === undefined || value === null) return none;
  if (typeof value !== "object") return { ...none, rule: "eq", from: toInput(spec, value) };
  const rec = value as Record<string, unknown>;
  if (rec.isNull !== undefined) return { ...none, rule: String(rec.isNull) === "false" ? "filled" : "empty" };
  const listed = (texts: string[]): Draft => ({ ...none, rule: "in", many: texts, from: texts.join(manySeparator(spec.kind)) });
  if (rec.in !== undefined) return listed((Array.isArray(rec.in) ? rec.in : [rec.in]).map((v) => toInput(spec, v)));
  if (Array.isArray(rec.or)) {
    const parts = rec.or as Record<string, unknown>[];
    if (parts[0]?.eq !== undefined) return listed(parts.map((p) => toInput(spec, p.eq)));
    if (parts[0]?.gte === undefined) return { ...none, rule: "ne", from: toInput(spec, parts[0]?.lt) };
    return listed(parts.map((p) => toInput(spec, p.gte)));
  }
  if (SPAN_KINDS.has(spec.kind)) {
    const range = readRange(spec, rec.gte, rec.lt);
    if (range !== undefined) return { ...none, ...range };
  }
  if (rec.gte !== undefined && rec.lte !== undefined) {
    return { ...none, rule: "between", from: toInput(spec, rec.gte), to: toInput(spec, rec.lte) };
  }
  for (const rule of ["like", "eq", "ne", "gte", "lte", "gt", "lt"] as const) {
    if (rec[rule] === undefined) continue;
    const text = toInput(spec, rec[rule]);
    return { ...none, rule, from: rule === "like" ? readLikePrefix(text) : text };
  }
  return none;
}
