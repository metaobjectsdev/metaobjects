// Plain messages for a form's problems, made from what the model says: which rule failed, its
// limit, and what is in the box now. Every message can be replaced in `defineScreens({ words })`.
//
// Lookup order for one problem of one field:
//   1. `<Object>.<field>.problem.<slot>`   one field (`Order.lines.qty.problem.tooSmall` for a nested one)
//   2. `<Object>.<mode>.problem.<slot>`    one form (`Order.create.problem.required`)
//   3. `form.problem.<slot>`               every form
//   4. the plain default below
//
// Reads zod 3 issues, zod 4 issues and the issues of the model-driven `<MetaForm>`.

import { formatCurrency } from "../currency.js";
import type { AnyWordsTable } from "./form-helpers.js";
import { humanizeWord } from "./words.js";

/** What can be wrong with one field. */
export const FORM_PROBLEM_SLOTS = [
  "required", "tooShort", "tooLong", "tooSmall", "tooBig", "tooFew", "tooMany",
  "notAChoice", "notANumber", "notAWholeNumber", "wrongFormat", "notValid",
] as const;
export type FormProblemSlot = (typeof FORM_PROBLEM_SLOTS)[number];

/** The other sentences of a form. Each is `form.<slot>`, or `<Object>.<mode>.<slot>` for one form. */
export const FORM_SENTENCE_SLOTS = ["problems", "unchanged", "cancel", "optional"] as const;
export type FormSentenceSlot = (typeof FORM_SENTENCE_SLOTS)[number];

/** What a `words` function for a form problem or sentence is given. */
export interface FormMessageFacts {
  /** The field's label, as drawn on the form. Empty for a sentence about the whole form. */
  readonly label: string;
  /** The field's path (`email`, `address.city`). Empty for a sentence about the whole form. */
  readonly name: string;
  readonly value?: unknown;
  /** The model's limit: characters, items or the number itself (minor units for money). */
  readonly limit?: number | undefined;
  /** `limit` as shown to a person: `$5.00` for money. */
  readonly limitText?: string | undefined;
  /** `false` when the limit itself is not allowed ("more than 0"). */
  readonly inclusive?: boolean | undefined;
  /** The number of characters or items there are now. */
  readonly length?: number | undefined;
  /** The allowed members, for `notAChoice`. */
  readonly options?: readonly string[] | undefined;
  /** The number of fields that need a fix, for `problems`. */
  readonly count?: number | undefined;
}

/** The `words` entries of a form, for a typed table. */
export type FormWords = {
  readonly [K in `form.${FormSentenceSlot}` | `form.problem.${FormProblemSlot}`]?:
    string | ((facts: FormMessageFacts) => string) | undefined;
} & {
  readonly [key: `${string}.problem.${FormProblemSlot}`]:
    string | ((facts: FormMessageFacts) => string) | undefined;
};

/** Type a `words` function that reads a form's facts, in a table whose records are not typed. */
export function formWord(write: (facts: FormMessageFacts) => string): (facts: unknown) => string {
  return write as (facts: unknown) => string;
}

/** One problem a schema reported: zod 3, zod 4, or a check with `params: { rule, limit, options }`. */
export interface FormIssueLike {
  readonly code?: unknown;
  readonly message?: unknown;
  readonly params?: unknown;
  readonly minimum?: unknown;
  readonly maximum?: unknown;
  readonly inclusive?: unknown;
  /** zod 3 names the kind of value `type`, zod 4 `origin`. */
  readonly type?: unknown;
  readonly origin?: unknown;
  readonly expected?: unknown;
  /** zod 3 names an enum's members `options`, zod 4 `values`. */
  readonly options?: unknown;
  readonly values?: unknown;
}

/** How a money field's limits are written. */
export interface FormMoneyFormat {
  readonly currency: string;
  readonly locale?: string | undefined;
}

export interface FormProblemContext {
  readonly entity: string;
  readonly mode: "create" | "update";
  readonly name: string;
  readonly label: string;
  readonly value: unknown;
  readonly money?: FormMoneyFormat | undefined;
  readonly words?: AnyWordsTable | undefined;
}

interface Classified {
  readonly slot: FormProblemSlot;
  readonly limit?: number | undefined;
  readonly inclusive?: boolean | undefined;
  readonly options?: readonly string[] | undefined;
}

const isSlot = (value: unknown): value is FormProblemSlot =>
  typeof value === "string" && (FORM_PROBLEM_SLOTS as readonly string[]).includes(value);

function limitOf(value: unknown): number | undefined {
  if (typeof value === "number") return value;
  return typeof value === "bigint" ? Number(value) : undefined;
}

function optionsOf(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) ? value.map(String) : undefined;
}

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || value === "" || (typeof value === "number" && Number.isNaN(value));
}

const TEXT_KINDS = new Set(["string"]);
const LIST_KINDS = new Set(["array", "set"]);

function boundSlot(issue: FormIssueLike, low: boolean): FormProblemSlot {
  const kind = String(issue.origin ?? issue.type ?? "");
  if (TEXT_KINDS.has(kind)) return low ? "tooShort" : "tooLong";
  if (LIST_KINDS.has(kind)) return low ? "tooFew" : "tooMany";
  return low ? "tooSmall" : "tooBig";
}

/** Which plain message an issue is, or `undefined` for a check with a message of its own. */
function classify(issue: FormIssueLike, value: unknown): Classified | undefined {
  const params = typeof issue.params === "object" && issue.params !== null
    ? (issue.params as Readonly<Record<string, unknown>>)
    : undefined;
  if (isSlot(params?.["rule"])) {
    return isBlank(value)
      ? { slot: "required" }
      : { slot: params["rule"], limit: limitOf(params["limit"]), inclusive: true, options: optionsOf(params["options"]) };
  }
  if (issue.code === undefined || issue.code === "custom") return undefined;
  if (isBlank(value)) return { slot: "required" };
  switch (issue.code) {
    case "too_small":
      return { slot: boundSlot(issue, true), limit: limitOf(issue.minimum), inclusive: issue.inclusive !== false };
    case "too_big":
      return { slot: boundSlot(issue, false), limit: limitOf(issue.maximum), inclusive: issue.inclusive !== false };
    case "invalid_enum_value":
    case "invalid_value":
      return { slot: "notAChoice", options: optionsOf(issue.options ?? issue.values) };
    case "invalid_string":
    case "invalid_format":
      return { slot: "wrongFormat" };
    case "invalid_type":
      if (issue.expected === "integer" || issue.expected === "int") return { slot: "notAWholeNumber" };
      if (issue.expected === "number" || issue.expected === "bigint") return { slot: "notANumber" };
      return { slot: "notValid" };
    default:
      return { slot: "notValid" };
  }
}

const counted = (n: number | undefined, one: string, many: string): string => `${n ?? 0} ${n === 1 ? one : many}`;
const now = (facts: FormMessageFacts): string => (facts.length === undefined ? "" : ` (${facts.length} now)`);

const DEFAULT_PROBLEMS: Readonly<Record<FormProblemSlot, (facts: FormMessageFacts) => string>> = {
  required: (f) => `${f.label} is needed.`,
  tooShort: (f) => `At least ${counted(f.limit, "character", "characters")}${now(f)}.`,
  tooLong: (f) => `At most ${counted(f.limit, "character", "characters")}${now(f)}.`,
  tooSmall: (f) => `${f.inclusive === false ? "More than" : "At least"} ${f.limitText ?? ""}.`,
  tooBig: (f) => `${f.inclusive === false ? "Less than" : "At most"} ${f.limitText ?? ""}.`,
  tooFew: (f) => `At least ${counted(f.limit, "item", "items")}${now(f)}.`,
  tooMany: (f) => `At most ${counted(f.limit, "item", "items")}${now(f)}.`,
  notAChoice: () => "Pick one of the choices.",
  notANumber: () => "Type a number.",
  notAWholeNumber: () => "Type a whole number.",
  wrongFormat: (f) => `${f.label} is not in the right format.`,
  notValid: (f) => `${f.label} is not valid.`,
};

const DEFAULT_SENTENCES: Readonly<Record<FormSentenceSlot, (facts: FormMessageFacts) => string>> = {
  problems: (f) => (f.count === 1 ? "Not saved: one field needs a fix." : `Not saved: ${f.count ?? 0} fields need a fix.`),
  unchanged: () => "Not saved: nothing has changed yet.",
  cancel: () => "Cancel",
  optional: () => "optional",
};

function fromWords(words: AnyWordsTable | undefined, keys: readonly string[], facts: FormMessageFacts): string | undefined {
  if (words === undefined) return undefined;
  for (const key of keys) {
    const entry = words[key];
    if (typeof entry === "string") return entry;
    if (typeof entry === "function") return (entry as (facts: FormMessageFacts) => string)(facts);
  }
  return undefined;
}

/** The sentence for one problem of one field. */
export function formProblemMessage(slot: FormProblemSlot, context: FormProblemContext, found: Omit<Classified, "slot"> = {}): string {
  const { entity, mode, name, label, value, money, words } = context;
  const { limit, inclusive, options } = found;
  const length = typeof value === "string" || Array.isArray(value) ? value.length : undefined;
  const facts: FormMessageFacts = {
    label, name, value, length, inclusive, options, limit,
    limitText: limit === undefined
      ? undefined
      : money !== undefined ? formatCurrency(limit, money.currency, money.locale) : String(limit),
  };
  const path = formFieldPath(name);
  return fromWords(words, [
    `${entity}.${path}.problem.${slot}`, `${entity}.${mode}.problem.${slot}`, `form.problem.${slot}`,
  ], facts) ?? DEFAULT_PROBLEMS[slot](facts);
}

/** The sentence for an issue a schema reported. A check with a message of its own keeps it. */
export function formIssueMessage(issue: FormIssueLike, context: FormProblemContext): string {
  const found = classify(issue, context.value);
  if (found !== undefined) return formProblemMessage(found.slot, context, found);
  return typeof issue.message === "string" && issue.message !== ""
    ? issue.message
    : formProblemMessage("notValid", context);
}

/** One of the sentences about the whole form. */
export function formSentence(
  slot: FormSentenceSlot,
  context: { readonly entity: string; readonly mode: "create" | "update"; readonly words?: AnyWordsTable | undefined },
  count?: number,
): string {
  const facts: FormMessageFacts = { label: "", name: "", count };
  return fromWords(context.words, [`${context.entity}.${context.mode}.${slot}`, `form.${slot}`], facts)
    ?? DEFAULT_SENTENCES[slot](facts);
}

/** A field's path without list positions: `lines.0.qty` is `lines.qty`. */
export function formFieldPath(name: string): string {
  return name.split(".").filter((part) => !/^\d+$/.test(part)).join(".");
}

/** The label of a field by its path: the form's own label, else its last name in words. */
export function formFieldLabel(labels: Readonly<Record<string, string>> | undefined, name: string): string {
  const path = formFieldPath(name);
  return labels?.[path] ?? humanizeWord(path.slice(path.lastIndexOf(".") + 1));
}

/** One place in a form that a test can find. */
export interface FormTestIdPart {
  readonly entity: string;
  readonly mode: "create" | "update";
  readonly part: "form" | "field" | "save" | "cancel" | "summary" | "summaryLink";
  /** The field's path, for `field` and `summaryLink`. */
  readonly name?: string | undefined;
}

/**
 * How a form names its parts for tests. A text is a prefix: `order` gives `order` (the form),
 * `order.field.<name>`, `order.save`, `order.cancel`, `order.summary` and `order.summary.<name>`.
 * A function can use any scheme; `undefined` leaves that part without an id.
 */
export type FormTestId = string | ((part: FormTestIdPart) => string | undefined);

export function formTestId(testId: FormTestId | undefined, part: FormTestIdPart): string | undefined {
  if (testId === undefined) return undefined;
  if (typeof testId === "function") return testId(part);
  switch (part.part) {
    case "form": return testId;
    case "field": return `${testId}.field.${part.name ?? ""}`;
    case "summaryLink": return `${testId}.summary.${part.name ?? ""}`;
    default: return `${testId}.${part.part}`;
  }
}
