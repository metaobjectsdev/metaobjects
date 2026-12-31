// A column filter in words, for the row of active filters: `City: Paris`, `Stars: at least 3`.

import { formatFieldValue } from "../format-value.js";
import type { UiColumnFilterSpec } from "../ui-catalog.js";
import { manySeparator, readDraft, type Rule } from "./column-filter-value.js";

const RULE_WORDS: Readonly<Record<Rule, (from: string, to: string) => string>> = {
  eq: (v) => v,
  in: (v) => v,
  like: (v) => `starts with ${v}`,
  ne: (v) => `not ${v}`,
  gt: (v) => `over ${v}`,
  gte: (v) => `at least ${v}`,
  lt: (v) => `under ${v}`,
  lte: (v) => `at most ${v}`,
  between: (a, b) => `${a} to ${b}`,
  empty: () => "empty",
  filled: () => "not empty",
};
/** Dates have a before and an after. */
const TIME_WORDS: Partial<Readonly<Record<Rule, (from: string) => string>>> = {
  gt: (v) => `after ${v}`,
  gte: (v) => `from ${v}`,
  lt: (v) => `before ${v}`,
  lte: (v) => `until ${v}`,
};
const TIME_KINDS: ReadonlySet<string> = new Set(["date", "datetime", "instant", "time"]);

/** What a column filter asks for, as a person reads it. */
export function filterWords(spec: UiColumnFilterSpec, value: unknown): string {
  const draft = readDraft(spec, value, "eq");
  const shown = (text: string): string => {
    const option = spec.options?.find((o) => String(o.value) === text);
    if (option !== undefined) return option.label;
    if (spec.kind === "boolean") return text === "true" ? "Yes" : text === "false" ? "No" : text;
    if (spec.kind === "datetime") return text.replace("T", " ");
    if (spec.kind === "date" && text !== "") return formatFieldValue("date", text).text;
    return text;
  };
  const from = draft.rule === "in" ? draft.many.map(shown).join(manySeparator(spec.kind)) : shown(draft.from);
  const words = (TIME_KINDS.has(spec.kind) ? TIME_WORDS[draft.rule] : undefined) ?? RULE_WORDS[draft.rule];
  return words(from, shown(draft.to));
}
