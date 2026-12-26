// Pure save runner and stored-draft reconciliation for whole generated forms.
//
// A save is planned whole when Save is pressed and belongs to the form as it stood then.
// `runSave` holds no reference to React state, props, draft, or callbacks: every outcome
// leaves exclusively through `settle`. When an answer arrives after the form has moved on
// or unmounted, `forgetSaved` removes only what that request saved from the stored draft
// (and only if the stored entry still matches that record id).

import type { FormDraftAdapter } from "./define-screens.js";
import { isFormValueEqual } from "./form-helpers.js";
import { parseStoredDraft, type SlotDraft, type StoredDraft } from "./form-state.js";

/** One planned write inside a form save run, captured when Save is pressed. */
export interface SaveRequest {
  /** `"main"` for the form's own record, or the joined section's key (e.g. `"customer.contact"`). */
  readonly slot: string;
  /** The record id this request targets (`undefined` for a create request). */
  readonly id: string | undefined;
  /** The slot's edits at the moment Save was pressed. */
  readonly typed: Readonly<Record<string, unknown>>;
  /** True when the built-in fetcher sends it: its answer is the whole record. False for an app `onSubmit`. */
  readonly replaces: boolean;
  /** The wire payload sent by this request. */
  readonly patch: Readonly<Record<string, unknown>>;
  /** The slot's values at Save time, used for `words` refusal interpolation. */
  readonly record: Readonly<Record<string, unknown>>;
  /** Section heading for a joined record, used in partial-save summaries. */
  readonly heading?: string | undefined;
  /** Target entity name for a joined record, used in `words` refusal lookup. */
  readonly targetEntity?: string | undefined;
  /** Executes this request with the fetcher or `onSubmit` and lock captured at Save time. */
  readonly send: () => Promise<unknown>;
}

/** A whole save plan: draft target plus ordered requests (main first, then joined sections). */
export interface SaveRun {
  readonly draft: FormDraftAdapter | undefined;
  readonly draftKey: string;
  readonly requests: readonly SaveRequest[];
}

/** Each outcome reported by {@link runSave} back to the form's single `settle` callback. */
export type SaveStep =
  | { readonly type: "saved"; readonly request: SaveRequest; readonly answer: unknown }
  | { readonly type: "failed"; readonly request: SaveRequest; readonly error: unknown }
  | { readonly type: "done"; readonly mainAnswer: unknown };

/**
 * Execute every planned request in `run` sequentially, stopping at the first failure.
 * Holds no reference to React state, props, draft, or callbacks: every outcome leaves
 * exclusively through `settle`.
 */
export async function runSave(run: SaveRun, settle: (step: SaveStep) => void): Promise<void> {
  let mainAnswer: unknown;
  for (const request of run.requests) {
    let answer: unknown;
    try {
      answer = await request.send();
    } catch (error) {
      settle({ type: "failed", request, error });
      return;
    }
    if (request.slot === "main") mainAnswer = answer;
    settle({ type: "saved", request, answer });
  }
  settle({ type: "done", mainAnswer });
}

/**
 * Pure helper: remove the edits saved by `request` from `stored`, only when the matching
 * slot entry is for the same record id. Returns `undefined` when nothing remains, or the
 * unchanged `stored` object when the entry does not match.
 */
export function pruneSavedDraft(
  stored: StoredDraft,
  request: Pick<SaveRequest, "slot" | "id" | "typed">,
): StoredDraft | undefined {
  const entry = request.slot === "main" ? stored.main : stored.joined?.[request.slot];
  if (entry === undefined || entry.id !== request.id) return stored;

  const nextEdits: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(entry.edits)) {
    if (Object.prototype.hasOwnProperty.call(request.typed, field) && isFormValueEqual(value, request.typed[field])) {
      continue;
    }
    nextEdits[field] = value;
  }

  let keptEntry: SlotDraft | undefined;
  if (Object.keys(nextEdits).length > 0) {
    const nextBase: Record<string, unknown> = {};
    for (const field of Object.keys(nextEdits)) {
      if (Object.prototype.hasOwnProperty.call(entry.base, field)) {
        nextBase[field] = entry.base[field];
      }
    }
    const nextOverwrites = entry.overwrites.filter((field) =>
      Object.prototype.hasOwnProperty.call(nextEdits, field),
    );
    keptEntry = {
      id: entry.id,
      edits: nextEdits,
      base: nextBase,
      overwrites: nextOverwrites,
    };
  }

  const nextMain = request.slot === "main" ? keptEntry : stored.main;
  const nextJoined: Record<string, SlotDraft> = { ...(stored.joined ?? {}) };
  if (request.slot !== "main") {
    if (keptEntry === undefined) delete nextJoined[request.slot];
    else nextJoined[request.slot] = keptEntry;
  }
  const hasJoined = Object.keys(nextJoined).length > 0;
  if (nextMain === undefined && !hasJoined) return undefined;
  return {
    v: 1,
    ...(nextMain !== undefined ? { main: nextMain } : {}),
    ...(hasJoined ? { joined: nextJoined } : {}),
  };
}

/**
 * Stored-draft reconciliation for a save answer that arrives after its form left:
 * removes only the edits this request saved (and only when the stored entry matches
 * the saved record id), clearing the key once nothing remains.
 */
export function forgetSaved(
  run: Pick<SaveRun, "draft" | "draftKey">,
  request: Pick<SaveRequest, "slot" | "id" | "typed">,
): void {
  if (!run.draft) return;
  const stored = parseStoredDraft(run.draft.load(run.draftKey));
  if (stored === undefined) return;
  const next = pruneSavedDraft(stored, request);
  if (next === stored) return;
  if (next === undefined) {
    run.draft.clear(run.draftKey);
    return;
  }
  run.draft.save(run.draftKey, next as unknown as Record<string, unknown>);
}
