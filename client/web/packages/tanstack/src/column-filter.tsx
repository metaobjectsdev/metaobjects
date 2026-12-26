// One column's filter: a rule (the operators the server takes for the field) and its value.

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  currencyDecimalSeparator,
  minorUnitsFor,
  parseCurrency,
  type UiColumnFilterKind,
  type UiColumnFilterSpec,
} from "@metaobjectsdev/runtime-web";

type Rule = "eq" | "ne" | "like" | "gt" | "gte" | "lt" | "lte" | "between" | "in" | "empty" | "filled";

const RULE_WORDS: Readonly<Record<Rule, string>> = {
  like: "starts with",
  eq: "is",
  ne: "is not",
  gte: "at least",
  lte: "at most",
  gt: "more than",
  lt: "less than",
  between: "between",
  in: "is any of",
  empty: "is empty",
  filled: "is not empty",
};

const RULE_ORDER = Object.keys(RULE_WORDS) as readonly Rule[];
const DAY_WORDS: Partial<Record<Rule, string>> = { gte: "from", lte: "until", gt: "after", lt: "before" };
const DAY_KINDS: ReadonlySet<UiColumnFilterKind> = new Set(["date", "datetime", "instant", "time"]);
/** Between the values of "is any of": a comma is part of a localized amount or date. */
const MANY_SEPARATOR = ";";

function rulesFor(spec: UiColumnFilterSpec): Rule[] {
  const has = (op: string): boolean => spec.ops.includes(op);
  return RULE_ORDER.filter((rule) => {
    if (rule === "between") return has("gte") && has("lte");
    if (rule === "empty" || rule === "filled") return has("isNull");
    // A closed list of values has no beginning to match on.
    if (rule === "like" && spec.kind === "choice") return false;
    return has(rule);
  });
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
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
    if (Number.isNaN(d.getTime())) return "";
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  return text;
}

/** What an input holds as the wire value, or `undefined` while it is not one. */
function toWire(spec: UiColumnFilterSpec, text: string): string | undefined {
  const t = text.trim();
  if (t === "") return undefined;
  switch (spec.kind) {
    case "currency": {
      const minor = parseCurrency(t, spec.currency, spec.locale);
      return minor === null ? undefined : String(minor);
    }
    case "number":
      return Number.isFinite(Number(t)) ? t : undefined;
    case "instant": {
      const d = new Date(t);
      return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
    }
    case "datetime":
      return /T\d\d:\d\d$/.test(t) ? `${t}:00` : t;
    case "time":
      return /^\d\d:\d\d$/.test(t) ? `${t}:00` : t;
    default:
      return t;
  }
}

interface Draft {
  readonly rule: Rule;
  readonly from: string;
  readonly to: string;
  readonly many: readonly string[];
}

function readDraft(spec: UiColumnFilterSpec, value: unknown, fallback: Rule): Draft {
  const none: Draft = { rule: fallback, from: "", to: "", many: [] };
  if (value === undefined || value === null) return none;
  if (typeof value !== "object") return { ...none, rule: "eq", from: toInput(spec, value) };
  const rec = value as Record<string, unknown>;
  if (rec.isNull !== undefined) return { ...none, rule: String(rec.isNull) === "false" ? "filled" : "empty" };
  if (rec.in !== undefined) {
    const many = Array.isArray(rec.in) ? rec.in.map((v) => toInput(spec, v)) : [toInput(spec, rec.in)];
    return { ...none, rule: "in", many, from: many.join(`${MANY_SEPARATOR} `) };
  }
  if (rec.gte !== undefined && rec.lte !== undefined) {
    return { ...none, rule: "between", from: toInput(spec, rec.gte), to: toInput(spec, rec.lte) };
  }
  for (const rule of ["like", "eq", "ne", "gte", "lte", "gt", "lt"] as const) {
    if (rec[rule] === undefined) continue;
    const text = toInput(spec, rec[rule]);
    return { ...none, rule, from: rule === "like" ? text.replace(/%$/, "") : text };
  }
  return none;
}

function draftToFilter(spec: UiColumnFilterSpec, draft: Draft): unknown {
  switch (draft.rule) {
    case "empty":
      return { isNull: "true" };
    case "filled":
      return { isNull: "false" };
    case "in": {
      const texts = spec.kind === "choice" ? draft.many : draft.from.split(MANY_SEPARATOR);
      const values = texts.map((t) => toWire(spec, t)).filter((v): v is string => v !== undefined);
      return values.length > 0 ? { in: values } : undefined;
    }
    case "between": {
      const gte = toWire(spec, draft.from);
      const lte = toWire(spec, draft.to);
      if (gte === undefined && lte === undefined) return undefined;
      return { ...(gte !== undefined ? { gte } : {}), ...(lte !== undefined ? { lte } : {}) };
    }
    default: {
      const v = toWire(spec, draft.from);
      return v === undefined ? undefined : { [draft.rule]: draft.rule === "like" ? `${v}%` : v };
    }
  }
}

const INPUT_TYPES: Partial<Record<UiColumnFilterKind, string>> = {
  number: "number",
  date: "date",
  datetime: "datetime-local",
  instant: "datetime-local",
  time: "time",
};

export interface ColumnFilterProps {
  readonly label: string;
  readonly spec: UiColumnFilterSpec;
  readonly value: unknown;
  onChange(value: unknown): void;
}

/** The rule and value controls of one column, each named after it. */
export function ColumnFilter({ label, spec, value, onChange }: ColumnFilterProps): ReactNode {
  const rules = rulesFor(spec);
  const fallback = rules[0] ?? "eq";
  const [draft, setDraft] = useState<Draft>(() => readDraft(spec, value, fallback));
  // The text being typed is the person's; it is replaced only when the filter changed elsewhere.
  const sent = useRef(JSON.stringify(value));
  const outside = JSON.stringify(value);
  useEffect(() => {
    if (sent.current === outside) return;
    sent.current = outside;
    setDraft((prev) => readDraft(spec, value, prev.rule));
  }, [outside]);

  const change = (next: Partial<Draft>): void => {
    const merged = { ...draft, ...next };
    setDraft(merged);
    const filter = draftToFilter(spec, merged);
    const key = JSON.stringify(filter);
    if (key === sent.current) return;
    sent.current = key;
    onChange(filter);
  };

  if (rules.length === 0) return null;
  const words = (rule: Rule): string => (DAY_KINDS.has(spec.kind) ? DAY_WORDS[rule] : undefined) ?? RULE_WORDS[rule];

  if (spec.kind === "boolean") {
    const current = draft.rule === "empty" ? "empty" : draft.from;
    return (
      <select
        className="metaobjects-grid-filter-value"
        aria-label={`${label} filter`}
        value={current}
        onChange={(e) =>
          e.target.value === "empty" ? change({ rule: "empty" }) : change({ rule: "eq", from: e.target.value })
        }
      >
        <option value="">Any</option>
        <option value="true">Yes</option>
        <option value="false">No</option>
        {rules.includes("empty") && <option value="empty">Empty</option>}
      </select>
    );
  }

  const valueless = draft.rule === "empty" || draft.rule === "filled";
  const input = (part: "from" | "to", name: string): ReactNode => (
    <input
      className="metaobjects-grid-filter-value"
      // A list of numbers is not a number.
      type={(draft.rule === "in" ? undefined : INPUT_TYPES[spec.kind]) ?? "text"}
      {...(spec.kind === "number" && draft.rule !== "in" ? { step: "any" } : {})}
      {...(spec.kind === "currency" ? { inputMode: "decimal" as const } : {})}
      {...(draft.rule === "in" ? { placeholder: ["a", "b", "c"].join(`${MANY_SEPARATOR} `) } : {})}
      aria-label={name}
      value={draft[part]}
      onChange={(e) => change({ [part]: e.target.value })}
    />
  );
  return (
    <div className="metaobjects-grid-filter" style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
      <select
        className="metaobjects-grid-filter-rule"
        aria-label={`${label} filter rule`}
        value={draft.rule}
        onChange={(e) => change({ rule: e.target.value as Rule })}
      >
        {rules.map((rule) => (
          <option key={rule} value={rule}>
            {words(rule)}
          </option>
        ))}
      </select>
      {!valueless && spec.kind === "choice" && draft.rule === "in" && (
        <select
          className="metaobjects-grid-filter-value"
          multiple
          size={Math.min(4, Math.max(2, spec.options?.length ?? 2))}
          aria-label={`${label} filter values`}
          value={[...draft.many]}
          onChange={(e) => change({ many: Array.from(e.target.selectedOptions, (o) => o.value) })}
        >
          {(spec.options ?? []).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
      {!valueless && spec.kind === "choice" && draft.rule !== "in" && (
        <select
          className="metaobjects-grid-filter-value"
          aria-label={`${label} filter value`}
          value={draft.from}
          onChange={(e) => change({ from: e.target.value })}
        >
          <option value="">Any</option>
          {(spec.options ?? []).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
      {!valueless && spec.kind !== "choice" && (
        <>
          {input("from", draft.rule === "between" ? `${label} filter from` : `${label} filter value`)}
          {draft.rule === "between" && input("to", `${label} filter to`)}
        </>
      )}
    </div>
  );
}
