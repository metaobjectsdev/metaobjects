// One column's filter: a rule (the operators the server takes for the field) and its value.

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { UiColumnFilterKind, UiColumnFilterSpec } from "@metaobjectsdev/runtime-web";
import { draftToFilter, manySeparator, readDraft, type Draft, type Rule } from "./column-filter-value.js";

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

// A browser's number input hands over nothing for text that is not a number, so a number is typed
// as text and this filter says what is wrong with it.
const INPUT_TYPES: Partial<Record<UiColumnFilterKind, string>> = {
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

  const now = draftToFilter(spec, draft);
  const error = "error" in now ? now.error : undefined;
  const errorId = useId();

  const change = (next: Partial<Draft>): void => {
    const merged = { ...draft, ...next };
    setDraft(merged);
    const made = draftToFilter(spec, merged);
    // What cannot be read is said, and the filter in force stays: it is never dropped unseen.
    if ("error" in made) return;
    const key = JSON.stringify(made.filter);
    if (key === sent.current) return;
    sent.current = key;
    onChange(made.filter);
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
  const input = (part: "from" | "to", name: string): ReactNode => {
    const bad = part === "from" ? "badFrom" : "badTo";
    const read = (el: HTMLInputElement): Partial<Draft> => ({ [part]: el.value, [bad]: el.validity?.badInput === true });
    return (
      <input
        className="metaobjects-grid-filter-value"
        // A list of dates is not a date.
        type={(draft.rule === "in" ? undefined : INPUT_TYPES[spec.kind]) ?? "text"}
        {...(spec.kind === "currency" || spec.kind === "number" ? { inputMode: "decimal" as const } : {})}
        {...(draft.rule === "in" ? { placeholder: ["a", "b", "c"].join(manySeparator(spec.kind)) } : {})}
        aria-label={name}
        {...(error !== undefined ? { "aria-invalid": true, "aria-describedby": errorId } : {})}
        value={draft[part]}
        onChange={(e) => change(read(e.target))}
        // A half-typed date is an empty value to the browser, which says so only when asked.
        onBlur={(e) => { if ((e.target.validity?.badInput === true) !== (draft[bad] === true)) change(read(e.target)); }}
      />
    );
  };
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
      {error !== undefined && (
        <span id={errorId} role="alert" className="metaobjects-grid-filter-error" style={{ flexBasis: "100%" }}>
          {error}
        </span>
      )}
    </div>
  );
}
