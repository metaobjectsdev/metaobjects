// What a screen's action is, and everything about running one that draws nothing: whether a
// record offers it, the request it sends, the sentence of its refusal, where it goes afterwards,
// and telling the other lists and records on the page to read again.
//
// The generated list, the generated record and the generated functions for hand pages all use this.

import { toJson, type JsonNames } from "@metaobjectsdev/metadata/json-names";
import type { EntityFetcher } from "../fetcher.js";
import { formatFieldValue, type FormatFieldValueOptions } from "../format-value.js";
import { jsonFetcher } from "../json-fetcher.js";
import { opensPlace, type OpenFn, type KeyPrimitive, type RecordKey } from "./place.js";
import { lookupWordOverride, type AnyWordsTable } from "./form-helpers.js";
import { partStateFromError } from "./part-state.js";
import { humanizeWord } from "./words.js";

/** Where an action goes once it succeeded. A place that takes no key names no fields. */
export interface ActionOpensSpec {
  readonly place: string;
  readonly from?: "result" | "row" | undefined;
  readonly key?: readonly string[] | undefined;
  /** Going back must not lead to the record the action took away. */
  readonly replace?: boolean | undefined;
}

/** One operation a screen offers. `Form` is what draws the form of its input. */
export interface ScreenActionSpec<Form = unknown> {
  readonly name: string;
  /** What `words` files it under: `"Purchase.refund"`. */
  readonly word: string;
  /** The model's title, used as the label when `words` has none. */
  readonly title?: string | undefined;
  /** On one record, on the list as a whole, or on the selected rows. */
  readonly on: "row" | "list" | "selection";
  /** Absent, with `path`, when `place` runs it. */
  readonly method?: string | undefined;
  /** The route, with `:key` where a record's key goes. */
  readonly path?: string | undefined;
  /** The input's field that names the record; the path carries it, so the body does not. */
  readonly keyField?: string | undefined;
  /** The input's field that carries the selected rows' keys. */
  readonly keysField?: string | undefined;
  readonly permission?: string | undefined;
  /** Ask before running it. */
  readonly confirm?: boolean | undefined;
  readonly danger?: boolean | undefined;
  /** Offered only while the record's `field` holds one of these states. */
  readonly when?: { readonly field: string; readonly in: readonly string[] } | undefined;
  /** The form for what the action asks the person. */
  readonly form?: Form | undefined;
  /** A place opened instead of running anything here: an edit form, or a page a group names. */
  readonly place?: string | undefined;
  /** The place to go to once it succeeded, and which fields of the answer or the record are its key. */
  readonly opens?: ActionOpensSpec | undefined;
  /** Its answer is something of its own (a code, a count) and is shown until dismissed. */
  readonly showResult?: boolean | undefined;
  /** How the money in the answer is written, by the answer's field. */
  readonly money?: Readonly<Record<string, FormatFieldValueOptions>> | undefined;
  /** The names tables of its input and its answer, where a field has a JSON name of its own. */
  readonly jsonNames?: { readonly input?: JsonNames | undefined; readonly result?: JsonNames | undefined } | undefined;
}

/** What one run of an action sends. */
export interface ActionInput {
  readonly recordKey?: RecordKey | undefined;
  /** What the person entered. */
  readonly values?: object | undefined;
  readonly selection?: readonly RecordKey[] | undefined;
}

/** A record's key: the value of a single key field, an object of a key over several fields. */
export function recordKeyOf(row: object, keyFields: readonly string[] | undefined): RecordKey | undefined {
  if (keyFields === undefined || keyFields.length === 0) return undefined;
  const rec = row as Record<string, unknown>;
  const parts: Record<string, KeyPrimitive> = {};
  for (const field of keyFields) {
    const v = rec[field];
    if (typeof v !== "string" && typeof v !== "number") return undefined;
    parts[field] = v;
  }
  return keyFields.length === 1 ? parts[keyFields[0]!] : parts;
}

/** Whether `record` is in a state the action may start from. */
export function isActionOffered(when: ScreenActionSpec["when"], record: object): boolean {
  if (when === undefined) return true;
  const state = (record as Record<string, unknown>)[when.field];
  return typeof state === "string" && when.in.includes(state);
}

function pathKey(key: RecordKey): string {
  return (typeof key === "object" ? Object.values(key) : [key]).map((k) => encodeURIComponent(String(k))).join("/");
}

/** Run an action: its method on its path, with its input where the route reads it. */
export async function sendAction<Result = unknown>(
  fetcher: EntityFetcher,
  action: Pick<ScreenActionSpec, "method" | "path" | "keyField" | "keysField" | "jsonNames">,
  { recordKey, values, selection }: ActionInput = {},
): Promise<Result> {
  if (action.path === undefined) throw new Error("This action has no route.");
  let path = recordKey === undefined ? action.path : action.path.replace(":key", pathKey(recordKey));
  const body: Record<string, unknown> = {
    ...values,
    ...(action.keysField !== undefined && selection !== undefined ? { [action.keysField]: selection } : {}),
  };
  if (action.keyField !== undefined) delete body[action.keyField];
  const method = action.method ?? "POST";
  // A DELETE carries no body: its input travels in the address, as in the generated client.
  const inQuery = method === "DELETE";
  if (inQuery) {
    const qs = new URLSearchParams();
    for (const [name, value] of Object.entries(toJson(action.jsonNames?.input, body))) {
      for (const v of Array.isArray(value) ? value : [value]) {
        if (v !== undefined && v !== null) qs.append(name, typeof v === "object" ? JSON.stringify(v) : String(v));
      }
    }
    if (qs.toString() !== "") path += `?${qs}`;
  }
  const hasBody = !inQuery && (values !== undefined || action.keysField !== undefined);
  return jsonFetcher(fetcher, action.jsonNames?.result, action.jsonNames?.input)<Result>(path, {
    method,
    ...(hasBody ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
}

/** What the action's button says: the app's own word, the model's title, or its name. */
export function actionLabel(
  action: Pick<ScreenActionSpec, "word" | "title">,
  words: AnyWordsTable | undefined,
  t: (key: string, record?: unknown) => string,
  record?: unknown,
): string {
  const word = `${action.word}.label`;
  return lookupWordOverride(words, word, record) ?? action.title ?? t(word, record);
}

/** What is said once it succeeded: the app's own sentence, or the button's own word. */
export function actionDone(
  action: Pick<ScreenActionSpec, "word" | "title">,
  words: AnyWordsTable | undefined,
  t: (key: string, record?: unknown) => string,
  record?: unknown,
): string {
  return lookupWordOverride(words, `${action.word}.done`, record) ?? `${actionLabel(action, words, t, record)}: done.`;
}

/** The two refusals every state change can meet, said for a person. */
const STATE_REFUSALS: Readonly<Record<string, string>> = {
  invalid_transition: "This is no longer possible. The record has changed in the meantime.",
  transition_condition_failed: "This is not possible yet.",
};

/** The sentence for a refused or failed action: the app's own, then the server's, then a default. */
export function actionRefusal(
  raw: unknown,
  word: string,
  words: AnyWordsTable | undefined,
  t: (key: string, record?: unknown) => string,
  record: unknown,
): string {
  const state = partStateFromError(raw);
  const own = state.code !== undefined ? lookupWordOverride(words, `${word}.${state.code}`, record) : undefined;
  if (own !== undefined) return own;
  if (state.status === "refused" && state.reason === "unauthenticated") return "Sign in to do this.";
  if (state.status === "refused" && state.reason === "forbidden") return "You are not allowed to do this.";
  // A sentence the server wrote says more than its code; a client's "HTTP 409" says less.
  const body = (raw as { body?: { message?: unknown } | null } | null)?.body;
  if (typeof body?.message === "string" && body.message !== "") return body.message;
  if (state.code !== undefined) return STATE_REFUSALS[state.code] ?? t(`${word}.${state.code}`, record);
  return state.message || "This could not be done.";
}

/** The refusal as the action's form reads it: the sentence, and the issues that name its fields. */
export function actionFormError(raw: unknown, sentence: string): Error {
  const state = partStateFromError(raw);
  const issues = state.status === "refused" ? state.issues : undefined;
  return Object.assign(new Error(sentence), {
    ...("httpStatus" in state ? { status: state.httpStatus } : {}),
    ...(state.code !== undefined ? { code: state.code } : {}),
    ...(issues !== undefined ? { issues } : {}),
  });
}

/** An action's answer as lines to read: each member's name and its value. */
export function actionResultLines(
  result: object,
  money: ScreenActionSpec["money"] = {},
): readonly (readonly [name: string, value: string])[] {
  return Object.entries(result).map(([name, v]) => [
    humanizeWord(name),
    v === null || v === undefined
      ? "—"
      : money[name] !== undefined
        ? formatFieldValue("currency", v, money[name]).text
        : typeof v === "object" ? JSON.stringify(v) : String(v),
  ]);
}

/** Go where the model says an action goes; false when it names no place or nothing can open one. */
export function openAfterAction(
  opens: ActionOpensSpec | undefined,
  open: OpenFn<any, any> | undefined,
  result: unknown,
  record: unknown,
): boolean {
  if (opens === undefined || open === undefined || !opensPlace(open, opens.place)) return false;
  const source = opens.from === "result" ? result : record;
  open(
    opens.place,
    opens.from !== undefined && typeof source === "object" && source !== null ? recordKeyOf(source, opens.key) : undefined,
    undefined,
    opens.replace === true ? { replace: true } : undefined,
  );
  return true;
}

// Two copies of this package may be in one page (a list from one, a record from the other).
const LISTENERS = Symbol.for("@metaobjectsdev/runtime-web/records-changed");

function listeners(): Set<() => void> {
  const holder = globalThis as { [LISTENERS]?: Set<() => void> };
  return (holder[LISTENERS] ??= new Set());
}

/** Be told when an action changed something on the server; returns how to stop. */
export function onRecordsChanged(listener: () => void): () => void {
  const all = listeners();
  all.add(listener);
  return () => { all.delete(listener); };
}

/**
 * Tell every list and record on the page to read again. An action may change more than the record
 * it ran on, and only the server knows what, so nothing here guesses which ones are related.
 */
export function recordsChanged(): void {
  for (const listener of [...listeners()]) listener();
}

/**
 * After a 409 the page shows something that is no longer so: tell it to read again. Answers
 * whether `raw` was one.
 */
export function readAgainOnConflict(raw: unknown): boolean {
  const state = partStateFromError(raw);
  if (state.status !== "refused" || state.reason !== "conflict") return false;
  recordsChanged();
  return true;
}
