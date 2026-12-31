import { describe, expect, test } from "bun:test";
import {
  applyDraft,
  buildIfMatchHeaders,
  diffChangedFields,
  edit,
  evaluateDependentFields,
  extractListRows,
  extractServerFormError,
  forgetSaved,
  formatChoiceLabel,
  formatChoiceOption,
  hasFormDraft,
  isFormDirty,
  isSlotDirty,
  lookupWordOverride,
  mergeFormDefaults,
  openSlot,
  parseStoredDraft,
  patchOf,
  pruneSavedDraft,
  rebase,
  runSave,
  saved,
  slotValues,
  stripHiddenDependentValues,
  toStoredDraft,
  type DependentFieldRule,
  type FormDraftAdapter,
  type FormState,
  type SaveRequest,
  type SaveStep,
  type SlotDraft,
} from "../src/index.js";

describe("screens form helpers (runtime-web)", () => {
  test("lookupWordOverride resolves static strings and record functions, returning undefined when absent", () => {
    const words = {
      "Order.update.stale_write": "Record changed elsewhere.",
      "Order.delete.confirm": (r: Record<string, unknown>) => `Delete ${String(r.orderNumber)}?`,
    };
    expect(lookupWordOverride(words, "Order.update.stale_write")).toBe("Record changed elsewhere.");
    expect(lookupWordOverride(words, "Order.delete.confirm", { orderNumber: "ORD-7" })).toBe("Delete ORD-7?");
    expect(lookupWordOverride(words, "Order.update.unknown")).toBeUndefined();
    expect(lookupWordOverride(undefined, "Order.update.stale_write")).toBeUndefined();
  });

  test("formatChoiceOption and formatChoiceLabel build picker rows and headings from choice fields", () => {
    expect(formatChoiceOption({ id: 3, name: "Acme Corp", email: "hi@acme.test" }, "id", ["name"])).toEqual({
      value: "3",
      label: "Acme Corp",
    });
    expect(formatChoiceOption({ id: 3, name: "Acme Corp", email: "hi@acme.test" }, "id", ["name", "email"])).toEqual({
      value: "3",
      label: "Acme Corp",
      detail: "hi@acme.test",
    });
    expect(formatChoiceLabel({ id: 3, name: "Acme Corp", email: "hi@acme.test" }, "id", ["name", "email"])).toBe(
      "Acme Corp (hi@acme.test)",
    );
    expect(formatChoiceLabel(null, "id", ["name"])).toBe("");
  });

  test("extractListRows normalizes bare arrays, { rows }, and { data }", () => {
    expect(extractListRows([{ id: 1 }])).toEqual([{ id: 1 }]);
    expect(extractListRows({ rows: [{ id: 2 }] })).toEqual([{ id: 2 }]);
    expect(extractListRows({ data: [{ id: 3 }] })).toEqual([{ id: 3 }]);
    expect(extractListRows(null)).toEqual([]);
  });

  test("buildIfMatchHeaders includes If-Match only when lockValue is non-empty", () => {
    expect(buildIfMatchHeaders("2026-12-25T00:00:00Z")).toEqual({
      "Content-Type": "application/json",
      "If-Match": "2026-12-25T00:00:00Z",
    });
    expect(buildIfMatchHeaders(undefined)).toEqual({ "Content-Type": "application/json" });
    expect(buildIfMatchHeaders("")).toEqual({ "Content-Type": "application/json" });
  });

  test("diffChangedFields returns only changed editable fields and {} when unchanged", () => {
    const baseline = { id: 1, name: "Acme", email: "a@b.test", notes: null };
    expect(diffChangedFields({ id: 1, name: "Acme", email: "a@b.test" }, baseline, ["name", "email"])).toEqual({});
    expect(diffChangedFields({ id: 1, name: "Acme 2", email: "a@b.test" }, baseline, ["name", "email"])).toEqual({
      name: "Acme 2",
    });
  });

  test("evaluateDependentFields and stripHiddenDependentValues handle presentIff and requiredWhen", () => {
    const rules: DependentFieldRule[] = [
      { kind: "presentIff", field: "refundReason", when: "status", equals: "refunded" },
      { kind: "requiredWhen", field: "promoNote", when: "status", equals: "pending" },
    ];

    const pending = evaluateDependentFields(rules, { status: "pending" });
    expect([...pending.hidden]).toEqual(["refundReason"]);
    expect([...pending.required]).toEqual(["promoNote"]);

    const refunded = evaluateDependentFields(rules, { status: "refunded" });
    expect([...refunded.hidden]).toEqual([]);
    expect([...refunded.required]).toEqual(["refundReason"]);

    // On create: hidden field's previously typed value is deleted completely.
    expect(
      stripHiddenDependentValues({ status: "pending", refundReason: "old typed value" }, pending.hidden, false),
    ).toEqual({ status: "pending" });

    // On edit: if baseline had a value, hidden field is cleared to null; if baseline was already null, omitted.
    expect(
      stripHiddenDependentValues(
        { status: "pending", refundReason: "old value" },
        pending.hidden,
        true,
        { status: "refunded", refundReason: "old value" },
      ),
    ).toEqual({ status: "pending", refundReason: null });
    expect(
      stripHiddenDependentValues(
        { status: "pending", refundReason: "briefly typed" },
        pending.hidden,
        true,
        { status: "pending", refundReason: null },
      ),
    ).toEqual({ status: "pending" });
  });

  test("mergeFormDefaults applies @default < parent < initialValues < draft precedence", () => {
    expect(
      mergeFormDefaults(
        { status: "pending", programId: "default-prog", note: "from-default" },
        { programId: "parent-prog", authorId: "parent-author" },
        { authorId: "init-author", title: "From init" },
        { title: "From draft" },
      ),
    ).toEqual({
      status: "pending",
      programId: "parent-prog",
      note: "from-default",
      authorId: "init-author",
      title: "From draft",
    });
  });

  test("extractServerFormError maps API issues to fields, resolves refusal from words, and flags 409 conflicts", () => {
    const words = {
      "Order.update.stale_write": "Another person updated this order first.",
      "Order.create.email_taken": "That email is already registered.",
    };

    const validation = extractServerFormError(
      {
        status: 400,
        body: {
          error: "validation",
          issues: [
            { path: ["email"], message: "Invalid email address" },
            { path: ["amountCents"], message: "Must be positive" },
          ],
        },
      },
      { entity: "Order", action: "create", words },
    );
    expect(validation.isConflict).toBe(false);
    expect(validation.fieldIssues).toEqual([
      { field: "email", message: "Invalid email address" },
      { field: "amountCents", message: "Must be positive" },
    ]);

    const conflict = extractServerFormError(
      { status: 409, body: { error: "stale_write" } },
      { entity: "Order", action: "update", words },
    );
    expect(conflict.isConflict).toBe(true);
    expect(conflict.message).toBe("Another person updated this order first.");

    const customRefusal = extractServerFormError(
      { status: 409, body: { error: "email_taken", field: "email" } },
      { entity: "Order", action: "create", words },
    );
    expect(customRefusal.isConflict).toBe(false);
    expect(customRefusal.message).toBe("That email is already registered.");
    expect(customRefusal.fieldIssues).toEqual([
      { field: "email", message: "That email is already registered.", code: "email_taken" },
    ]);
  });

  test("extractServerFormError lets words override the refused-save validation sentence", () => {
    const err = {
      status: 400,
      body: { issues: [{ path: ["email"], message: "Invalid email address" }] },
    };
    expect(extractServerFormError(err, { entity: "Order", action: "update" }).message).toBe(
      "Please fix the highlighted fields.",
    );
    expect(
      extractServerFormError(err, {
        entity: "Order",
        action: "update",
        words: { "form.validation": "Review the marked fields before saving." },
      }).message,
    ).toBe("Review the marked fields before saving.");
    expect(
      extractServerFormError(err, {
        entity: "Order",
        action: "update",
        words: {
          "form.validation": "Review the marked fields before saving.",
          "Order.update.validation": "Fix this order before saving.",
        },
      }).message,
    ).toBe("Fix this order before saving.");
  });
});

describe("form state module (runtime-web)", () => {
  test("openSlot produces ready with seed, loading with id and no seed, and none when id is empty or seed is null", () => {
    const createSlot = openSlot(undefined, { status: "pending" });
    expect(createSlot.status).toBe("ready");
    expect(createSlot.id).toBeUndefined();
    expect(createSlot.baseline).toEqual({ status: "pending" });
    expect(createSlot.edits).toEqual({});

    const loadingSlot = openSlot("42");
    expect(loadingSlot.status).toBe("loading");
    expect(loadingSlot.id).toBe("42");
    expect(loadingSlot.baseline).toBeNull();

    const emptySlot = openSlot(undefined);
    expect(emptySlot.status).toBe("none");
    expect(emptySlot.baseline).toBeNull();

    const blankIdSlot = openSlot("");
    expect(blankIdSlot.status).toBe("none");
    expect(blankIdSlot.id).toBeUndefined();

    const missingJoinedSlot = openSlot("7", null);
    expect(missingJoinedSlot.status).toBe("none");
    expect(missingJoinedSlot.id).toBe("7");
    expect(missingJoinedSlot.baseline).toBeNull();
  });

  test("edit keeps only changed editable fields and drops a field typed back to baseline (and its overwrite)", () => {
    let slot = openSlot("42", { orderNumber: "ORD-1", notes: "v1", updatedAt: "v1" });
    slot = edit(slot, { orderNumber: "ORD-1", notes: "typed", updatedAt: "tampered" }, ["orderNumber", "notes"]);
    expect(slot.edits).toEqual({ notes: "typed" });
    expect(slotValues(slot)).toEqual({ orderNumber: "ORD-1", notes: "typed", updatedAt: "v1" });

    // Simulate an overwrite on notes, then type notes back to baseline -> drops edit and overwrite.
    slot = rebase(slot, { orderNumber: "ORD-1", notes: "colleague", updatedAt: "v2" });
    expect(slot.overwrites).toEqual(["notes"]);

    slot = edit(slot, { orderNumber: "ORD-1", notes: "colleague" }, ["orderNumber", "notes"]);
    expect(slot.edits).toEqual({});
    expect(slot.overwrites).toEqual([]);
  });

  test("rebase keeps an edit, drops an edit equal to the fresh value, lists a both-changed field in overwrites, and updates baseline", () => {
    const base = { orderNumber: "ORD-1", notes: "v1", status: "pending", updatedAt: "u1" };
    let slot = openSlot("42", base);
    slot = edit(
      slot,
      { orderNumber: "ORD-MINE", notes: "my note", status: "shipped" },
      ["orderNumber", "notes", "status"],
    );
    // Mark conflict / refusal / field errors to verify rebase clears them.
    slot = { ...slot, errors: { notes: "err" }, refusal: "stale", isConflict: true };

    const fresh = {
      orderNumber: "ORD-1",        // untouched by server -> keep edit, no overwrite
      notes: "colleague note",     // changed by server to different value -> keep edit, add to overwrites
      status: "shipped",           // changed by server to same value as edit -> drop edit, no overwrite
      updatedAt: "u2",             // newer lock
    };
    const rebased = rebase(slot, fresh);
    expect(rebased.status).toBe("ready");
    expect(rebased.baseline).toEqual(fresh);
    expect(rebased.edits).toEqual({ orderNumber: "ORD-MINE", notes: "my note" });
    expect(rebased.overwrites).toEqual(["notes"]);
    expect(rebased.errors).toEqual({});
    expect(rebased.refusal).toBeUndefined();
    expect(rebased.isConflict).toBe(false);
    expect(slotValues(rebased)).toEqual({
      orderNumber: "ORD-MINE",
      notes: "my note",
      status: "shipped",
      updatedAt: "u2",
    });
  });

  test("applyDraft refuses another id, computes overwrites from base, keeps draft.overwrites, and computes none on create", () => {
    const draftFor42: SlotDraft = {
      id: "42",
      edits: { notes: "my note", orderNumber: "ORD-MINE", status: "shipped" },
      base: { notes: "v1", orderNumber: "ORD-1", status: "pending" },
      overwrites: ["orderNumber"],
    };

    // Wrong id -> dropped completely.
    const slot99 = openSlot("99", { notes: "v1", orderNumber: "ORD-99", status: "pending" });
    const ignored = applyDraft(slot99, draftFor42);
    expect(ignored.edits).toEqual({});
    expect(ignored.overwrites).toEqual([]);

    // Matching id -> computes overwrites against current baseline and keeps prior overwrites while edit remains.
    const slot42 = openSlot("42", { notes: "colleague", orderNumber: "ORD-1", status: "shipped" });
    const applied = applyDraft(slot42, draftFor42);
    expect(applied.edits).toEqual({ notes: "my note", orderNumber: "ORD-MINE" });
    expect(new Set(applied.overwrites)).toEqual(new Set(["orderNumber", "notes"]));

    // Create mode (id undefined) -> no overwrite is ever computed.
    const createSlot = openSlot(undefined, { notes: "default-note", status: "pending" });
    const createDraft: SlotDraft = {
      id: undefined,
      edits: { notes: "draft-note" },
      base: { notes: "older-default" },
      overwrites: ["notes"],
    };
    const appliedCreate = applyDraft(createSlot, createDraft);
    expect(appliedCreate.edits).toEqual({ notes: "draft-note" });
    expect(appliedCreate.overwrites).toEqual([]);
  });

  test("saved updates baseline from answer (or patch fallback) and empties edits, overwrites, and errors", () => {
    let slot = openSlot("42", { orderNumber: "ORD-1", notes: "v1", updatedAt: "u1" });
    slot = edit(slot, { orderNumber: "ORD-1", notes: "edited" }, ["orderNumber", "notes"]);
    slot = { ...slot, overwrites: ["notes"], errors: { notes: "bad" }, refusal: "fail", isConflict: true };

    const fromAnswer = saved(slot, { orderNumber: "ORD-1", notes: "edited", updatedAt: "u2" }, { notes: "edited" });
    expect(fromAnswer.baseline).toEqual({ orderNumber: "ORD-1", notes: "edited", updatedAt: "u2" });
    expect(fromAnswer.edits).toEqual({});
    expect(fromAnswer.overwrites).toEqual([]);
    expect(fromAnswer.errors).toEqual({});
    expect(fromAnswer.refusal).toBeUndefined();
    expect(fromAnswer.isConflict).toBe(false);

    // Non-object answer falls back to merging patch onto baseline.
    const fromPatch = saved(slot, undefined, { notes: "edited" });
    expect(fromPatch.baseline).toEqual({ orderNumber: "ORD-1", notes: "edited", updatedAt: "u1" });
    expect(fromPatch.edits).toEqual({});
  });

  test("toStoredDraft carries pendingDraft of a non-ready slot and returns undefined when nothing is edited", () => {
    const pendingJoined: SlotDraft = {
      id: "7",
      edits: { email: "typed@acme.test" },
      base: { email: "old@acme.test" },
      overwrites: [],
    };
    const cleanMain = openSlot("42", { notes: "v1", orderNumber: "ORD-1" });
    const cleanState: FormState = {
      identity: "Order:update:42",
      main: cleanMain,
      joined: {},
      draftApplied: false,
      save: { phase: "idle", saved: [] },
    };
    expect(toStoredDraft(cleanState)).toBeUndefined();
    expect(isFormDirty(cleanState)).toBe(false);
    expect(hasFormDraft(cleanState)).toBe(false);

    // Joined slot is still loading (or failed) with pendingDraft -> carried unchanged even when main has no edits.
    const loadingJoined = { ...openSlot("7"), pendingDraft: pendingJoined };
    const stateWithPending: FormState = {
      identity: "Order:update:42",
      main: edit(cleanMain, { notes: "main edit", orderNumber: "ORD-1" }, ["notes", "orderNumber"]),
      joined: { "customer.contact": loadingJoined },
      draftApplied: true,
      save: { phase: "idle", saved: [] },
    };
    expect(isFormDirty(stateWithPending)).toBe(true);
    expect(hasFormDraft(stateWithPending)).toBe(true);
    expect(toStoredDraft(stateWithPending)).toEqual({
      v: 1,
      main: {
        id: "42",
        edits: { notes: "main edit" },
        base: { notes: "v1" },
        overwrites: [],
      },
      joined: {
        "customer.contact": pendingJoined,
      },
    });

    // Even when main edit is typed back, pending joined draft still survives.
    const revertedMain: FormState = {
      ...stateWithPending,
      main: cleanMain,
      joined: { "customer.contact": { ...loadingJoined, status: "failed", refusal: "network error" } },
    };
    expect(toStoredDraft(revertedMain)).toEqual({
      v: 1,
      joined: {
        "customer.contact": pendingJoined,
      },
    });
  });

  test("parseStoredDraft rejects any stored object without v: 1", () => {
    expect(parseStoredDraft(undefined)).toBeUndefined();
    expect(parseStoredDraft(null)).toBeUndefined();
    expect(parseStoredDraft({ notes: "legacy draft" })).toBeUndefined();
    expect(parseStoredDraft({ v: 2, main: { id: "42", edits: { notes: "x" }, base: {}, overwrites: [] } })).toBeUndefined();
    expect(parseStoredDraft({ v: 1 })).toBeUndefined();

    const valid = {
      v: 1 as const,
      main: { id: "42", edits: { notes: "x" }, base: { notes: "v1" }, overwrites: ["notes"] },
    };
    expect(parseStoredDraft(valid)).toEqual(valid);
  });

  test("patchOf strips hidden dependent values, normalizes blanks, and diffs against baseline on edit", () => {
    const rules: DependentFieldRule[] = [
      { kind: "presentIff", field: "refundReason", when: "status", equals: "refunded" },
    ];
    const editSlot = openSlot("42", { status: "refunded", refundReason: "damaged", notes: "v1" });
    const editPatch = patchOf(
      editSlot,
      { status: "shipped", refundReason: "stale", notes: "" },
      { editableFields: ["status", "refundReason", "notes"], blankFields: ["notes"], dependentRules: rules, isEdit: true },
    );
    expect(editPatch).toEqual({ status: "shipped", refundReason: null, notes: null });

    // Create mode omits hidden and blank fields while preserving defaults.
    const createSlot = openSlot(undefined, { status: "pending" });
    const createPatch = patchOf(
      createSlot,
      { status: "pending", refundReason: "leftover", notes: "" },
      { editableFields: ["status", "refundReason", "notes"], blankFields: ["notes"], dependentRules: rules, isEdit: false },
    );
    expect(createPatch).toEqual({ status: "pending" });
  });

  test("rebase on a slot with a pendingDraft applies it, clears pendingDraft, and leaves isSlotDirty false when no edits apply", () => {
    const failedWithDraft = {
      ...openSlot("42"),
      status: "failed" as const,
      refusal: "500",
      pendingDraft: {
        id: "42",
        edits: { notes: "my typed note" },
        base: { notes: "v1" },
        overwrites: [],
      },
    };
    const recovered = rebase(failedWithDraft, { orderNumber: "ORD-1", notes: "colleague", updatedAt: "u2" });
    expect(recovered.status).toBe("ready");
    expect(recovered.pendingDraft).toBeUndefined();
    expect(recovered.edits).toEqual({ notes: "my typed note" });
    expect(recovered.overwrites).toEqual(["notes"]);
    expect(isSlotDirty(recovered)).toBe(true);

    // When the held draft has no differing edits (already equal to fresh), pendingDraft is cleared and isSlotDirty is false.
    const failedMatchingFresh = {
      ...openSlot("42"),
      status: "failed" as const,
      pendingDraft: {
        id: "42",
        edits: { notes: "same" },
        base: { notes: "v1" },
        overwrites: [],
      },
    };
    const cleanRecovered = rebase(failedMatchingFresh, { orderNumber: "ORD-1", notes: "same", updatedAt: "u2" });
    expect(cleanRecovered.pendingDraft).toBeUndefined();
    expect(cleanRecovered.edits).toEqual({});
    expect(isSlotDirty(cleanRecovered)).toBe(false);
  });

  test("saved with typed keeps edits made after Save was pressed and drops saved or matching edits", () => {
    let slot = openSlot("42", { orderNumber: "ORD-1", notes: "v1", updatedAt: "u1" });
    slot = edit(slot, { orderNumber: "ORD-LATER", notes: "typed-at-save" }, ["orderNumber", "notes"]);

    const after = saved(
      slot,
      { orderNumber: "ORD-1", notes: "typed-at-save", updatedAt: "u2" },
      { notes: "typed-at-save" },
      { notes: "typed-at-save" },
    );
    expect(after.baseline).toEqual({ orderNumber: "ORD-1", notes: "typed-at-save", updatedAt: "u2" });
    expect(after.edits).toEqual({ orderNumber: "ORD-LATER" });
    expect(isSlotDirty(after)).toBe(true);
  });

  test("saved with typed keeps a field cleared during the save when the loaded record lacked it, through a stored draft", () => {
    const slot = openSlot("42", { orderNumber: "ORD-1" });
    const after = saved(slot, { orderNumber: "ORD-1", note: "x" }, { note: "x" }, { note: "x" });
    expect(JSON.parse(JSON.stringify(after.edits))).toEqual({ note: null });
  });

  test("saved() with replaces=true on a 204 (undefined) answer keeps baseline plus patch, and preserves non-entity keys when fields is given", () => {
    const slot = openSlot("42", { id: 42, orderNumber: "ORD-1", promoNote: "old-promo", extraClientKey: "keep-me" });
    const after204 = saved(slot, undefined, { orderNumber: "ORD-2" }, { orderNumber: "ORD-2" }, true, ["id", "orderNumber", "promoNote"]);
    expect(after204.baseline).toEqual({ id: 42, orderNumber: "ORD-2", promoNote: "old-promo", extraClientKey: "keep-me" });

    const afterOmit = saved(
      slot,
      { id: 42, orderNumber: "ORD-2" },
      { orderNumber: "ORD-2" },
      { orderNumber: "ORD-2" },
      true,
      ["id", "orderNumber", "promoNote"],
    );
    expect(afterOmit.baseline).toEqual({ id: 42, orderNumber: "ORD-2", promoNote: null, extraClientKey: "keep-me" });
  });

  test("runSave executes planned requests in order, reports saved/done, and stops on first failure", async () => {
    const events: string[] = [];
    const req1: SaveRequest = {
      slot: "main",
      replaces: true,
      id: "42",
      typed: { notes: "a" },
      patch: { notes: "a" },
      record: { notes: "a" },
      send: async () => ({ id: 42, notes: "a", updatedAt: "u2" }),
    };
    const req2: SaveRequest = {
      slot: "customer.contact",
      replaces: true,
      id: "7",
      typed: { email: "new@acme.test" },
      patch: { email: "new@acme.test" },
      record: { email: "new@acme.test" },
      send: async () => ({ id: 7, email: "new@acme.test", updatedAt: "c2" }),
    };
    const steps: SaveStep[] = [];
    await runSave({ draft: undefined, draftKey: "k", requests: [req1, req2] }, (step) => {
      steps.push(step);
      events.push(step.type === "done" ? "done" : `${step.type}:${step.request.slot}`);
    });
    expect(events).toEqual(["saved:main", "saved:customer.contact", "done"]);
    expect(steps[2]).toEqual({ type: "done", mainAnswer: { id: 42, notes: "a", updatedAt: "u2" } });

    const failEvents: string[] = [];
    let secondCalled = false;
    const failingReq: SaveRequest = {
      ...req1,
      send: async () => { throw new Error("boom"); },
    };
    const neverReq: SaveRequest = {
      ...req2,
      send: async () => { secondCalled = true; return {}; },
    };
    await runSave({ draft: undefined, draftKey: "k", requests: [failingReq, neverReq] }, (step) => {
      failEvents.push(step.type === "done" ? "done" : `${step.type}:${step.request.slot}`);
    });
    expect(failEvents).toEqual(["failed:main"]);
    expect(secondCalled).toBe(false);
  });

  test("pruneSavedDraft and forgetSaved remove only matching saved edits for the same record id", () => {
    const store = new Map<string, Record<string, unknown>>();
    const draft: FormDraftAdapter = {
      load: (k) => store.get(k),
      save: (k, v) => { store.set(k, v); },
      clear: (k) => { store.delete(k); },
    };

    // Seed draft containing both main (2 fields) and joined (1 field).
    store.set("Order:update:42", {
      v: 1,
      main: { id: "42", edits: { notes: "saved-note", orderNumber: "later-edit" }, base: { notes: "v1", orderNumber: "ORD-1" }, overwrites: ["notes", "orderNumber"] },
      joined: { "customer.contact": { id: "7", edits: { email: "new@acme.test" }, base: { email: "old@acme.test" }, overwrites: [] } },
    });

    // Wrong record id leaves draft completely untouched.
    forgetSaved({ draft, draftKey: "Order:update:42" }, { slot: "main", id: "99", typed: { notes: "saved-note" } });
    expect((store.get("Order:update:42") as { main: SlotDraft }).main.edits).toEqual({ notes: "saved-note", orderNumber: "later-edit" });

    // Matching main id removes only saved-note, preserving later-edit and joined entry.
    forgetSaved({ draft, draftKey: "Order:update:42" }, { slot: "main", id: "42", typed: { notes: "saved-note" } });
    const afterMain = parseStoredDraft(store.get("Order:update:42"))!;
    expect(afterMain.main?.edits).toEqual({ orderNumber: "later-edit" });
    expect(afterMain.main?.base).toEqual({ orderNumber: "ORD-1" });
    expect(afterMain.main?.overwrites).toEqual(["orderNumber"]);
    expect(afterMain.joined?.["customer.contact"]?.edits).toEqual({ email: "new@acme.test" });

    // Removing the remaining joined and main edits clears the draft key.
    forgetSaved({ draft, draftKey: "Order:update:42" }, { slot: "customer.contact", id: "7", typed: { email: "new@acme.test" } });
    expect(parseStoredDraft(store.get("Order:update:42"))?.joined).toBeUndefined();
    forgetSaved({ draft, draftKey: "Order:update:42" }, { slot: "main", id: "42", typed: { orderNumber: "later-edit" } });
    expect(store.has("Order:update:42")).toBe(false);

    // Pure pruneSavedDraft returns undefined when last entry empties.
    expect(
      pruneSavedDraft(
        { v: 1, main: { id: undefined, edits: { orderNumber: "ORD-NEW" }, base: {}, overwrites: [] } },
        { slot: "main", id: undefined, typed: { orderNumber: "ORD-NEW" } },
      ),
    ).toBeUndefined();
  });
});
