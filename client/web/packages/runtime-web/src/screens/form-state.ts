// Pure state model and transitions for whole generated forms (§3 of form-state design).
//
// One record slot type (`RecordSlot`) represents both the main record and every joined
// record section, and one operation (`rebase`) handles every moment a newer copy of a
// record arrives under user edits. Zero React imports; browser-bundleable.

import {
  diffChangedFields,
  evaluateDependentFields,
  isFormValueEqual,
  stripHiddenDependentValues,
  type DependentFieldRule,
} from "./form-helpers.js";

export type RecordSlotStatus = "loading" | "ready" | "none" | "failed";

export interface SlotDraft {
  readonly id: string | undefined;
  readonly edits: Readonly<Record<string, unknown>>;
  readonly base: Readonly<Record<string, unknown>>;
  readonly overwrites: readonly string[];
}

export interface StoredDraft {
  readonly v: 1;
  readonly main?: SlotDraft | undefined;
  readonly joined?: Readonly<Record<string, SlotDraft>> | undefined;
}

export interface RecordSlot {
  readonly status: RecordSlotStatus;
  /** The record this slot is for; `undefined` on create. */
  readonly id: string | undefined;
  /** The last copy the server gave (or the opening seed). */
  readonly baseline: Readonly<Record<string, unknown>> | null;
  /** Only fields whose value differs from `baseline`. */
  readonly edits: Readonly<Record<string, unknown>>;
  /** Edited fields that someone else changed since the edit began. */
  readonly overwrites: readonly string[];
  readonly errors: Readonly<Record<string, string>>;
  readonly refusal?: string | undefined;
  readonly isConflict: boolean;
  /** A stored draft waiting for this record to load. */
  readonly pendingDraft?: SlotDraft | undefined;
  /** Raised on every read; a stale answer is dropped. */
  readonly token: number;
}

export interface FormSaveState {
  readonly phase: "idle" | "saving";
  readonly saved: readonly string[];
  readonly failedKey?: string | undefined;
  readonly message?: string | undefined;
  readonly isConflict?: boolean | undefined;
}

export interface FormState {
  readonly identity: string;
  readonly main: RecordSlot;
  readonly joined: Readonly<Record<string, RecordSlot>>;
  /** True once a stored draft put at least one edit on screen. */
  readonly draftApplied: boolean;
  readonly save: FormSaveState;
}

export interface PatchConfig {
  readonly editableFields: readonly string[];
  readonly blankFields?: readonly string[] | undefined;
  readonly dependentRules?: readonly DependentFieldRule[] | undefined;
  readonly isEdit: boolean;
}

/** Normalize blank string inputs to `null` (update) or omit them (create). */
export function normalizeFormBlanks(
  values: Readonly<Record<string, unknown>>,
  blankFields: readonly string[],
  isEdit: boolean,
): Record<string, unknown> {
  if (blankFields.length === 0) return { ...values };
  const out: Record<string, unknown> = { ...values };
  for (const key of blankFields) {
    if (!(key in out)) continue;
    const v = out[key];
    if (v !== "" && (isEdit || v !== undefined)) continue;
    if (isEdit) {
      out[key] = null;
    } else {
      delete out[key];
    }
  }
  return out;
}

/**
 * Open a slot for a record id:
 *   - `ready` with `baseline = seed` when an object seed is given,
 *   - `none` when `seed === null` or when `id` is empty and no seed is given,
 *   - `loading` when `id` is non-empty and no seed is given.
 */
export function openSlot(
  id: string | undefined,
  seed?: Readonly<Record<string, unknown>> | null | undefined,
  token = 0,
): RecordSlot {
  const normalizedId = id === "" ? undefined : id;
  if (seed === null) {
    return {
      status: "none",
      id: normalizedId,
      baseline: null,
      edits: {},
      overwrites: [],
      errors: {},
      isConflict: false,
      token,
    };
  }
  if (seed !== undefined) {
    return {
      status: "ready",
      id: normalizedId,
      baseline: { ...seed },
      edits: {},
      overwrites: [],
      errors: {},
      isConflict: false,
      token,
    };
  }
  if (normalizedId === undefined) {
    return {
      status: "none",
      id: undefined,
      baseline: null,
      edits: {},
      overwrites: [],
      errors: {},
      isConflict: false,
      token,
    };
  }
  return {
    status: "loading",
    id: normalizedId,
    baseline: null,
    edits: {},
    overwrites: [],
    errors: {},
    isConflict: false,
    token,
  };
}

/** Derived values currently shown on screen for one slot: `{ ...baseline, ...edits }`. */
export function slotValues(slot: RecordSlot): Record<string, unknown> {
  return { ...(slot.baseline ?? {}), ...slot.edits };
}

/**
 * Record user-typed values against `slot.baseline`.
 * Keeps only fields that differ from `baseline` and drops any field from `overwrites`
 * whose edit is gone (typed back to baseline).
 */
export function edit(
  slot: RecordSlot,
  values: Readonly<Record<string, unknown>>,
  editable: readonly string[],
): RecordSlot {
  const prevValues = slotValues(slot);
  const nextEdits = diffChangedFields(values, slot.baseline ?? undefined, editable);
  const nextOverwrites = slot.overwrites.filter((f) => Object.prototype.hasOwnProperty.call(nextEdits, f));

  let nextErrors = slot.errors;
  if (Object.keys(slot.errors).length > 0) {
    const filtered: Record<string, string> = {};
    let changed = false;
    for (const [k, msg] of Object.entries(slot.errors)) {
      if (k in values && !isFormValueEqual(values[k], prevValues[k])) {
        changed = true;
      } else {
        filtered[k] = msg;
      }
    }
    if (changed) nextErrors = filtered;
  }

  return {
    ...slot,
    edits: nextEdits,
    overwrites: nextOverwrites,
    errors: nextErrors,
  };
}

/**
 * Apply a newer copy of the record from the server under existing edits:
 *   - for each edited field `f`: if `edits[f]` equals `fresh[f]`, drop the edit;
 *     else keep it, and if old `baseline[f]` differs from `fresh[f]`, add `f` to `overwrites`.
 *   - replaces `baseline` with `fresh`, sets `status` to `ready`, and clears errors/refusal/conflict.
 */
export function rebase(
  slot: RecordSlot,
  fresh: Readonly<Record<string, unknown>>,
): RecordSlot {
  const nextOverwrites = new Set<string>(slot.overwrites);
  const nextEdits: Record<string, unknown> = {};

  for (const [field, editedVal] of Object.entries(slot.edits)) {
    if (isFormValueEqual(editedVal, fresh[field])) {
      nextOverwrites.delete(field);
      continue;
    }
    nextEdits[field] = editedVal;
    if (slot.baseline !== null && !isFormValueEqual(slot.baseline[field], fresh[field])) {
      nextOverwrites.add(field);
    }
  }

  for (const field of [...nextOverwrites]) {
    if (!Object.prototype.hasOwnProperty.call(nextEdits, field)) {
      nextOverwrites.delete(field);
    }
  }

  const rebased: RecordSlot = {
    ...slot,
    status: "ready",
    baseline: { ...fresh },
    edits: nextEdits,
    overwrites: [...nextOverwrites],
    errors: {},
    refusal: undefined,
    isConflict: false,
    pendingDraft: undefined,
  };
  return slot.pendingDraft !== undefined ? applyDraft(rebased, slot.pendingDraft) : rebased;
}

/**
 * Apply a stored `SlotDraft` to `slot`:
 *   - only when `draft.id === slot.id`; otherwise the draft entry is dropped.
 *   - when the slot is still `loading`, holds the draft as `pendingDraft` until the read answers.
 *   - when `ready`, overlays `draft.edits` over the current baseline, drops edits already equal
 *     to the baseline, and computes `overwrites` against `draft.base` (keeping `draft.overwrites`).
 *   - on create (`id === undefined`), no overwrite is ever computed.
 */
export function applyDraft(
  slot: RecordSlot,
  draft: SlotDraft | undefined,
): RecordSlot {
  if (draft === undefined || draft.id !== slot.id) {
    return slot.pendingDraft === undefined ? slot : { ...slot, pendingDraft: undefined };
  }
  if (slot.status === "loading") {
    return { ...slot, pendingDraft: draft };
  }
  if (slot.status !== "ready" || slot.baseline === null) {
    return slot.pendingDraft === undefined ? slot : { ...slot, pendingDraft: undefined };
  }

  const fresh = slot.baseline;
  const isCreate = slot.id === undefined;
  const nextOverwrites = new Set<string>(isCreate ? [] : draft.overwrites);
  const nextEdits: Record<string, unknown> = {};

  for (const [field, editedVal] of Object.entries(draft.edits)) {
    if (isFormValueEqual(editedVal, fresh[field])) {
      nextOverwrites.delete(field);
      continue;
    }
    nextEdits[field] = editedVal;
    if (!isCreate && !isFormValueEqual(draft.base[field], fresh[field])) {
      nextOverwrites.add(field);
    }
  }

  for (const field of [...nextOverwrites]) {
    if (!Object.prototype.hasOwnProperty.call(nextEdits, field)) {
      nextOverwrites.delete(field);
    }
  }

  return {
    ...slot,
    edits: nextEdits,
    overwrites: [...nextOverwrites],
    pendingDraft: undefined,
  };
}

/**
 * Mark a slot saved: the new baseline is `{ ...baseline, ...patch }` with `answer` applied
 * when `answer` is a plain object. When `replaces` is true (a built-in fetcher answer carrying
 * the full record), omitted members (`wire.nullMembers: omit`) become `null` (restricted to
 * `fields` when supplied, so extra non-field keys on `defaultValues` keep their values). Clears
 * `overwrites` and errors, and drops the edits that were saved. When `typed` is supplied, edits
 * made after Save was pressed — including typing a field back to its old baseline — are preserved
 * unless they match `typed` or the new baseline.
 */
export function saved(
  slot: RecordSlot,
  answer: unknown,
  patch: Readonly<Record<string, unknown>> = {},
  typed?: Readonly<Record<string, unknown>>,
  replaces = false,
  fields?: readonly string[],
): RecordSlot {
  const isRecord = typeof answer === "object" && answer !== null && !Array.isArray(answer);
  const merged: Record<string, unknown> = { ...(slot.baseline ?? {}), ...patch };
  const nextBaseline: Record<string, unknown> = merged;
  if (isRecord) {
    // A whole record replaces the old copy: an entity field it leaves out is null (`wire.nullMembers: omit`).
    if (replaces) {
      const fieldSet = fields !== undefined ? new Set(fields) : undefined;
      for (const field of Object.keys(merged)) {
        if (fieldSet === undefined || fieldSet.has(field)) merged[field] = null;
      }
    }
    Object.assign(merged, answer);
  }
  const nextEdits: Record<string, unknown> = {};
  if (typed !== undefined) {
    const current = slotValues(slot);
    for (const field of new Set([...Object.keys(slot.edits), ...Object.keys(typed)])) {
      const value = current[field];
      if (Object.prototype.hasOwnProperty.call(typed, field) && isFormValueEqual(value, typed[field])) continue;
      if (isFormValueEqual(value, nextBaseline[field])) continue;
      nextEdits[field] = value ?? null;
    }
  }
  return {
    ...slot,
    status: "ready",
    baseline: nextBaseline,
    edits: nextEdits,
    overwrites: [],
    errors: {},
    refusal: undefined,
    isConflict: false,
    pendingDraft: undefined,
  };
}

function slotToDraft(slot: RecordSlot): SlotDraft | undefined {
  if (slot.status !== "ready") {
    return slot.pendingDraft;
  }
  const keys = Object.keys(slot.edits);
  if (keys.length === 0) return undefined;
  const base: Record<string, unknown> = {};
  if (slot.baseline !== null) {
    for (const k of keys) {
      if (Object.prototype.hasOwnProperty.call(slot.baseline, k)) {
        base[k] = slot.baseline[k];
      }
    }
  }
  return {
    id: slot.id,
    edits: { ...slot.edits },
    base,
    overwrites: [...slot.overwrites],
  };
}

/**
 * Serialize all edited or pending-draft slots into a versioned `StoredDraft`.
 * A non-ready slot carrying `pendingDraft` contributes it unchanged so slow/failed reads
 * never lose stored edits. Returns `undefined` when nothing is left.
 */
export function toStoredDraft(state: FormState): StoredDraft | undefined {
  const mainDraft = slotToDraft(state.main);
  const joinedDrafts: Record<string, SlotDraft> = {};
  for (const [key, slot] of Object.entries(state.joined)) {
    const jd = slotToDraft(slot);
    if (jd !== undefined) joinedDrafts[key] = jd;
  }
  const hasJoined = Object.keys(joinedDrafts).length > 0;
  if (mainDraft === undefined && !hasJoined) return undefined;
  return {
    v: 1,
    ...(mainDraft !== undefined ? { main: mainDraft } : {}),
    ...(hasJoined ? { joined: joinedDrafts } : {}),
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSlotDraft(raw: unknown): SlotDraft | undefined {
  if (!isPlainRecord(raw)) return undefined;
  if (raw.id !== undefined && typeof raw.id !== "string") return undefined;
  if (!isPlainRecord(raw.edits)) return undefined;
  const base = isPlainRecord(raw.base) ? raw.base : {};
  const overwrites = Array.isArray(raw.overwrites)
    ? raw.overwrites.filter((item): item is string => typeof item === "string")
    : [];
  return {
    id: raw.id,
    edits: { ...raw.edits },
    base: { ...base },
    overwrites,
  };
}

/**
 * Parse a value read from `FormDraftAdapter.load`.
 * Only `{ v: 1, ... }` with at least one valid slot entry is accepted; everything else
 * returns `undefined` so the caller ignores and clears it.
 */
export function parseStoredDraft(raw: unknown): StoredDraft | undefined {
  if (!isPlainRecord(raw) || raw.v !== 1) return undefined;
  const main = raw.main !== undefined ? parseSlotDraft(raw.main) : undefined;
  let joined: Record<string, SlotDraft> | undefined;
  if (isPlainRecord(raw.joined)) {
    for (const [key, value] of Object.entries(raw.joined)) {
      const parsed = parseSlotDraft(value);
      if (parsed !== undefined) {
        joined ??= {};
        joined[key] = parsed;
      }
    }
  }
  if (main === undefined && joined === undefined) return undefined;
  return {
    v: 1,
    ...(main !== undefined ? { main } : {}),
    ...(joined !== undefined ? { joined } : {}),
  };
}

/**
 * Build the request body for one slot from validated values:
 * strips hidden dependent values, normalizes blanks, and diffs against `slot.baseline`
 * on update (preserving defaults and caller-provided fields on create).
 */
export function patchOf(
  slot: RecordSlot,
  validated: Readonly<Record<string, unknown>>,
  cfg: PatchConfig,
): Record<string, unknown> {
  const baseline = slot.baseline ?? undefined;
  const mergedForDeps = { ...baseline, ...validated };
  const { hidden } = evaluateDependentFields(cfg.dependentRules ?? [], mergedForDeps);
  const withoutHidden = stripHiddenDependentValues(validated, hidden, cfg.isEdit, baseline);
  const normalized = normalizeFormBlanks(withoutHidden, cfg.blankFields ?? [], cfg.isEdit);
  if (!cfg.isEdit) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(normalized)) {
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  return diffChangedFields(normalized, baseline, cfg.editableFields);
}

/** Whether one slot currently holds edits or a pending stored draft. */
export function isSlotDirty(slot: RecordSlot): boolean {
  return Object.keys(slot.edits).length > 0 || slot.pendingDraft !== undefined;
}

/** Derived `isDirty`: true when any slot has edits or a pending draft. */
export function isFormDirty(state: FormState): boolean {
  if (isSlotDirty(state.main)) return true;
  for (const slot of Object.values(state.joined)) {
    if (isSlotDirty(slot)) return true;
  }
  return false;
}

/** Derived `hasDraft`: true while a stored draft put edits on screen and the form is still dirty. */
export function hasFormDraft(state: FormState): boolean {
  return state.draftApplied && isFormDirty(state);
}
