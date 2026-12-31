// Pure browser-safe form helpers for whole generated forms (build 12):
//   - word overrides (`words` table lookup with explicit-presence distinction)
//   - `choice` formatting for related record pickers and joined section headings
//   - server error / validation issue extraction + `words` refusal sentences + 409 conflict
//   - `If-Match` lock headers and changed-field diffing (unchanged records send nothing)
//   - dependent-field (`presentIff` / `requiredWhen`) evaluation & hidden-value stripping
//   - defaults cascade (`@default` -> parent key -> `initialValues` -> `draft`)
//
// Zero React imports; browser-bundleable.

import { partStateFromError, type PartErrorState } from "./part-state.js";
import type { WordValue } from "./words.js";
import type { UiChoiceOption } from "../ui-catalog.js";

/** One dependent-field rule derived from `validator.presentIff` or `validator.requiredWhen`. */
export interface DependentFieldRule {
  readonly kind: "presentIff" | "requiredWhen";
  readonly field: string;
  readonly when: string;
  readonly equals: string | number | boolean;
  readonly numeric?: boolean | undefined;
}

/** Evaluated visibility and required flags for every dependent field in a form. */
export interface DependentFieldEvaluation {
  readonly hidden: ReadonlySet<string>;
  readonly required: ReadonlySet<string>;
}

/** Any words override table (typed or untyped). */
export type AnyWordsTable = Readonly<Record<string, WordValue<never> | undefined>>;

/** Look up an explicitly configured word override in `words` (returns `undefined` when absent). */
export function lookupWordOverride(
  words: AnyWordsTable | undefined,
  key: string,
  record?: unknown,
): string | undefined {
  if (!words) return undefined;
  const entry = words[key];
  if (entry === undefined) return undefined;
  if (typeof entry === "function") {
    return record === undefined ? undefined : (entry as (rec: unknown) => string)(record);
  }
  return entry;
}

/** Format one related record row using its `choice` group fields into a picker option. */
export function formatChoiceOption(
  row: Readonly<Record<string, unknown>>,
  pkField: string,
  choiceFields: readonly string[],
): UiChoiceOption {
  const rawId = row[pkField];
  const value = rawId == null ? "" : String(rawId);
  const parts: string[] = [];
  for (const field of choiceFields) {
    const v = row[field];
    if (v != null && String(v).trim() !== "") {
      parts.push(String(v));
    }
  }
  const label = parts[0] ?? value;
  const detail = parts.length > 1 ? parts.slice(1).join(" · ") : undefined;
  return detail !== undefined ? { value, label, detail } : { value, label };
}

/** Format one related record's `choice` text for a joined-record section heading. */
export function formatChoiceLabel(
  row: Readonly<Record<string, unknown>> | null | undefined,
  pkField: string,
  choiceFields: readonly string[],
): string {
  if (!row) return "";
  const opt = formatChoiceOption(row, pkField, choiceFields);
  return opt.detail !== undefined ? `${opt.label} (${opt.detail})` : opt.label;
}

/** Normalize a list route response (raw array, `{ rows }`, or `{ data }`) into row records. */
export function extractListRows(response: unknown): ReadonlyArray<Readonly<Record<string, unknown>>> {
  if (Array.isArray(response)) {
    return response.filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null);
  }
  if (typeof response === "object" && response !== null) {
    const rec = response as Record<string, unknown>;
    const list = Array.isArray(rec.rows) ? rec.rows : Array.isArray(rec.data) ? rec.data : undefined;
    if (list) {
      return list.filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null);
    }
  }
  return [];
}

/** Build JSON + optional `If-Match` headers for a record update request. */
export function buildIfMatchHeaders(
  lockValue: unknown,
  extra?: HeadersInit | undefined,
): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (extra) {
    if (typeof Headers !== "undefined" && extra instanceof Headers) {
      extra.forEach((v, k) => {
        headers[k] = v;
      });
    } else if (Array.isArray(extra)) {
      for (const [k, v] of extra) headers[k] = v;
    } else {
      Object.assign(headers, extra);
    }
  }
  if (lockValue != null && String(lockValue) !== "") {
    headers["If-Match"] = String(lockValue);
  }
  return headers;
}

/** Structural value equality suitable for form scalar / object / array diffing. */
export function isFormValueEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (typeof a !== typeof b) return false;
  if (typeof a !== "object") return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/**
 * Compute only the editable fields whose values changed from `baseline`.
 * Returns an empty object when nothing changed, so unchanged records send no request.
 */
export function diffChangedFields(
  current: Readonly<Record<string, unknown>>,
  baseline: Readonly<Record<string, unknown>> | undefined,
  editableFields: readonly string[],
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const field of editableFields) {
    if (!(field in current)) continue;
    const nextVal = current[field];
    const prevVal = baseline?.[field];
    if (!isFormValueEqual(nextVal, prevVal)) {
      patch[field] = nextVal;
    }
  }
  return patch;
}

/** Evaluate whether a dependent-field gate matches the current form values. */
export function matchesDependentGate(
  rule: DependentFieldRule,
  values: Readonly<Record<string, unknown>>,
): boolean {
  const gateVal = values[rule.when];
  if (gateVal == null || gateVal === "") return false;
  if (rule.numeric) {
    const n = Number(gateVal);
    return !Number.isNaN(n) && n === Number(rule.equals);
  }
  if (typeof rule.equals === "boolean") {
    if (typeof gateVal === "boolean") return gateVal === rule.equals;
    if (typeof gateVal === "string") return (gateVal === "true") === rule.equals;
    return false;
  }
  return String(gateVal) === String(rule.equals);
}

/** Compute which fields are hidden (`presentIff` false) or required (`presentIff`/`requiredWhen` true). */
export function evaluateDependentFields(
  rules: readonly DependentFieldRule[],
  values: Readonly<Record<string, unknown>>,
): DependentFieldEvaluation {
  const hidden = new Set<string>();
  const required = new Set<string>();
  for (const rule of rules) {
    const open = matchesDependentGate(rule, values);
    if (rule.kind === "presentIff") {
      if (open) {
        required.add(rule.field);
      } else {
        hidden.add(rule.field);
      }
    } else if (rule.kind === "requiredWhen") {
      if (open) {
        required.add(rule.field);
      }
    }
  }
  for (const h of hidden) required.delete(h);
  return { hidden, required };
}

/**
 * Strip values of hidden dependent fields before validation or submission so a hidden
 * field's old or previously typed value is never sent.
 *
 * - On create: deletes the key completely.
 * - On edit: when the loaded record (`baseline`) had a non-null value for that field,
 *   sends `null` so the server clears the column and satisfies the DB `presentIff` CHECK;
 *   when `baseline` was already absent/null, deletes the key.
 */
export function stripHiddenDependentValues(
  values: Readonly<Record<string, unknown>>,
  hidden: ReadonlySet<string>,
  isEdit: boolean,
  baseline?: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  if (hidden.size === 0) return { ...values };
  const out: Record<string, unknown> = { ...values };
  for (const field of hidden) {
    if (isEdit && baseline !== undefined && baseline[field] != null) {
      out[field] = null;
    } else {
      delete out[field];
    }
  }
  return out;
}

/**
 * Merge form starting values in design order (§7.4):
 *   1. model `@default` values
 *   2. parent key values (when opened from a related list)
 *   3. `initialValues` (or `defaultValues` on edit)
 *   4. restored `form.draft` values (highest precedence so unsaved edits survive reload)
 */
export function mergeFormDefaults(
  modelDefaults?: Readonly<Record<string, unknown>> | undefined,
  parentDefaults?: Readonly<Record<string, unknown>> | undefined,
  initialValues?: Readonly<Record<string, unknown>> | undefined,
  draftValues?: Readonly<Record<string, unknown>> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const layer of [modelDefaults, parentDefaults, initialValues, draftValues]) {
    if (!layer) continue;
    for (const [k, v] of Object.entries(layer)) {
      if (v !== undefined) out[k] = v;
    }
  }
  return out;
}

/** One field-targeted validation error returned by the API. */
export interface ServerFieldIssue {
  readonly field: string;
  readonly message: string;
  readonly code?: string | undefined;
}

/** Parsed server failure for a form submission, with `words`-resolved refusal text. */
export interface ServerFormError {
  readonly state: PartErrorState;
  readonly code?: string | undefined;
  readonly message: string;
  readonly isConflict: boolean;
  readonly fieldIssues: readonly ServerFieldIssue[];
}

export interface ExtractServerFormErrorOptions {
  readonly entity: string;
  readonly action: "create" | "update" | string;
  readonly words?: AnyWordsTable | undefined;
  /** JSON name -> field name, where they differ: the server names a field by its JSON name. */
  readonly wordNames?: Readonly<Record<string, string>> | undefined;
  readonly record?: unknown;
}

const DEFAULT_CONFLICT_MESSAGE =
  "Someone else changed this record since you opened it. Your edits have been kept — re-read the latest version before saving again.";

function parseExtraFieldIssues(raw: unknown): ServerFieldIssue[] {
  if (typeof raw !== "object" || raw === null) return [];
  const rec = raw as Record<string, unknown>;
  const body = (typeof rec.body === "object" && rec.body !== null ? rec.body : rec.data) as Record<string, unknown> | undefined;
  const list = Array.isArray(rec.issues)
    ? rec.issues
    : Array.isArray(body?.issues)
      ? body.issues
      : undefined;
  if (!list) return [];
  const out: ServerFieldIssue[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const it = item as Record<string, unknown>;
    const msg = typeof it.message === "string" ? it.message : undefined;
    if (!msg) continue;
    let field: string | undefined;
    if (Array.isArray(it.path) && it.path.length > 0) {
      field = it.path.filter((p): p is string | number => typeof p === "string" || typeof p === "number").join(".");
    } else if (typeof it.field === "string" && it.field.length > 0) {
      field = it.field;
    }
    if (!field) continue;
    const code = typeof it.code === "string" ? it.code : undefined;
    out.push(code !== undefined ? { field, message: msg, code } : { field, message: msg });
  }
  return out;
}

/**
 * Parse a thrown API error into a {@link ServerFormError}:
 *   - maps every API `issues` entry to its field path (translating known codes via `words`),
 *   - resolves the refusal sentence from `words` (`<Entity>.<action>.<code>`),
 *   - flags 409 / `stale_write` conflicts so the form keeps typed edits and offers reload.
 */
export function extractServerFormError(
  raw: unknown,
  opts: ExtractServerFormErrorOptions,
): ServerFormError {
  const state = partStateFromError(raw);
  const code = state.code;
  const isConflict =
    state.status === "refused" &&
    (code === "stale_write" ||
      (opts.action === "update" &&
        (state.httpStatus === 409 || state.reason === "conflict") &&
        code === undefined));

  const rawIssues = parseExtraFieldIssues(raw);
  const fieldIssues: ServerFieldIssue[] = rawIssues.map((issue) => {
    const wordMsg =
      (issue.code !== undefined
        ? lookupWordOverride(opts.words, `${opts.entity}.${opts.wordNames?.[issue.field] ?? issue.field}.${issue.code}`, opts.record) ??
          lookupWordOverride(opts.words, `${opts.entity}.${opts.action}.${issue.code}`, opts.record)
        : undefined);
    return {
      field: issue.field,
      message: wordMsg ?? issue.message,
      ...(issue.code !== undefined ? { code: issue.code } : {}),
    };
  });

  // Also capture single-field constraint errors when the server names `field` on the body.
  if (fieldIssues.length === 0 && typeof raw === "object" && raw !== null) {
    const rec = raw as Record<string, unknown>;
    const body = (typeof rec.body === "object" && rec.body !== null ? rec.body : rec.data) as Record<string, unknown> | undefined;
    const bodyField = typeof body?.field === "string" ? body.field : typeof rec.field === "string" ? rec.field : undefined;
    if (bodyField) {
      const msg =
        (code !== undefined
          ? lookupWordOverride(opts.words, `${opts.entity}.${opts.wordNames?.[bodyField] ?? bodyField}.${code}`, opts.record) ??
            lookupWordOverride(opts.words, `${opts.entity}.${opts.action}.${code}`, opts.record)
          : undefined) ??
        state.message ??
        "Invalid value";
      fieldIssues.push({ field: bodyField, message: msg, ...(code !== undefined ? { code } : {}) });
    }
  }

  const isValidationRefusal = state.status === "refused" && state.reason === "validation" && fieldIssues.length > 0;
  const wordSentence =
    (code !== undefined
      ? lookupWordOverride(opts.words, `${opts.entity}.${opts.action}.${code}`, opts.record)
      : undefined) ??
    (isConflict
      ? lookupWordOverride(opts.words, `${opts.entity}.${opts.action}.stale_write`, opts.record)
      : undefined) ??
    (isValidationRefusal
      ? lookupWordOverride(opts.words, `${opts.entity}.${opts.action}.validation`, opts.record) ??
        lookupWordOverride(opts.words, "form.validation", opts.record)
      : undefined);

  let message: string;
  if (wordSentence !== undefined) {
    message = wordSentence;
  } else if (isConflict && (code === "stale_write" || code === undefined)) {
    message = DEFAULT_CONFLICT_MESSAGE;
  } else if (state.status === "refused" && state.reason === "forbidden") {
    message = state.message && state.message !== "Forbidden" ? state.message : "You are not allowed to save this record.";
  } else if (isValidationRefusal) {
    message = "Please fix the highlighted fields.";
  } else {
    message = state.message ?? "Could not save changes.";
  }

  return {
    state,
    ...(code !== undefined ? { code } : {}),
    message,
    isConflict,
    fieldIssues,
  };
}
