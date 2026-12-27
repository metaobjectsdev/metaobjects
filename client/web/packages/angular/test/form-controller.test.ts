import "./setup.js";
import { describe, expect, test } from "bun:test";
import {
  defineScreens,
  onRecordsChanged,
  sessionDraft,
  type EntityFetcher,
  type StorageLike,
} from "@metaobjectsdev/runtime-web";
import {
  WholeFormController,
  type WholeFormDescriptor,
} from "../src/form.controller.js";

function memoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
}

const ORDER_DESC: WholeFormDescriptor = {
  entityName: "Order",
  entityPath: "/orders",
  pkField: "id",
  lockField: "updatedAt",
  editable: true,
  modelDefaults: { status: "draft", priority: 1 },
  dependentRules: [
    { kind: "presentIff", field: "trackingCode", when: "status", equals: "shipped" },
    { kind: "requiredWhen", field: "reason", when: "priority", equals: 5, numeric: true },
  ],
  createEditableFields: ["orderNumber", "customerId", "status", "priority", "trackingCode", "reason", "notes"],
  updateEditableFields: ["orderNumber", "customerId", "status", "priority", "trackingCode", "reason", "notes"],
  createBlankFields: ["notes"],
  updateBlankFields: ["notes"],
  createChecks: [
    { kind: "required", fieldName: "orderNumber", nonEmptyString: true, message: "Order number is required" },
    { kind: "regex", fieldName: "orderNumber", pattern: "^ORD-\\d+$", message: "Invalid format" },
  ],
  updateChecks: [
    { kind: "regex", fieldName: "orderNumber", pattern: "^ORD-\\d+$", message: "Invalid format" },
  ],
  joinedSections: [
    {
      key: "customer.contact",
      relationship: "customer",
      fkField: "customerId",
      targetEntity: "Customer",
      targetPath: "/customers",
      targetPkField: "id",
      targetChoiceFields: ["name"],
      targetLockField: "updatedAt",
      targetUpdatePermission: "shop.Customer.update",
      title: "Contact",
      editableFields: ["email", "phone"],
      blankFields: ["phone"],
      checks: [{ kind: "regex", fieldName: "email", pattern: "^[^@ ]+@[^@ ]+$", message: "Invalid format" }],
    },
  ],
};

describe("WholeFormController (mirrors React form-whole.test.ts and save-race.test.ts)", () => {
  test("defaults precedence (@default < parent < initialValues < draft), v1 draft restore/discard, and invalid draft cleared", () => {
    const store = memoryStorage();
    const draft = sessionDraft({ storage: store });

    // Non-v1 legacy draft is ignored and cleared on open.
    store.setItem("metaobjects.draft.Order:create", JSON.stringify({ orderNumber: "OLD" }));
    const c1 = new WholeFormController<Record<string, unknown>>(ORDER_DESC, {
      mode: "create",
      parent: { customerId: 9, priority: 2 },
      initialValues: { priority: 3, notes: "hi" },
      draft,
      warnUnsaved: true,
    });
    expect(c1.warnUnsaved).toBe(true);
    expect(c1.values()).toMatchObject({ status: "draft", customerId: 9, priority: 3, notes: "hi" });
    expect(c1.hasDraft()).toBe(false);

    // Edit persists v:1 draft, second instance restores it over initialValues, discard restores baseline.
    c1.setValue("orderNumber", "ORD-99");
    expect(c1.isDirty()).toBe(true);
    const c2 = new WholeFormController<Record<string, unknown>>(ORDER_DESC, {
      mode: "create",
      parent: { customerId: 9 },
      initialValues: { orderNumber: "ORD-1" },
      draft,
    });
    expect(c2.values().orderNumber).toBe("ORD-99");
    expect(c2.hasDraft()).toBe(true);
    c2.discardDraft();
    expect(c2.hasDraft()).toBe(false);
    expect(c2.isDirty()).toBe(false);
    expect(store.getItem("metaobjects.draft.Order:create")).toBeNull();
  });

  test("dependent fields (presentIff and requiredWhen) hide/require dynamically and strip hidden old values", async () => {
    const sent: unknown[] = [];
    const ctrl = new WholeFormController(ORDER_DESC, {
      mode: "update",
      defaultValues: { id: 1, orderNumber: "ORD-1", status: "shipped", trackingCode: "TRK-1", priority: 1, updatedAt: "v1" },
      onSubmit: (patch) => { sent.push(patch); return { updatedAt: "v2" }; },
    });
    expect(ctrl.isVisible("trackingCode")).toBe(true);
    expect(ctrl.isRequired("reason")).toBe(false);

    // Hiding trackingCode on edit sends null to clear baseline value; setting priority=5 requires reason.
    ctrl.setValue("status", "draft");
    ctrl.setValue("priority", 5);
    expect(ctrl.isVisible("trackingCode")).toBe(false);
    expect(ctrl.isRequired("reason")).toBe(true);
    expect(await ctrl.submit()).toBe(false);
    expect(ctrl.errors().reason).toBeDefined();

    ctrl.setValue("reason", "urgent");
    expect(await ctrl.submit()).toBe(true);
    expect(sent).toEqual([{ status: "draft", priority: 5, reason: "urgent", trackingCode: null }]);
  });

  test("view-level regex validator blocks invalid submit and clears error when fixed", async () => {
    const sent: unknown[] = [];
    const ctrl = new WholeFormController(ORDER_DESC, { mode: "create", onSubmit: (p) => { sent.push(p); } });
    ctrl.setValue("orderNumber", "bad");
    expect(await ctrl.submit()).toBe(false);
    expect(ctrl.errors().orderNumber).toBe("Invalid format");
    expect(sent).toEqual([]);

    ctrl.setValue("orderNumber", "ORD-123");
    expect(await ctrl.submit()).toBe(true);
    expect(sent[0]).toMatchObject({ orderNumber: "ORD-123" });
  });

  test("If-Match lock conflict (409 stale_write) keeps edits, shows words refusal, reloads with overwrites, and maps server field issues", async () => {
    const headersSeen: Record<string, string>[] = [];
    let attempt = 0;
    const fetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
      if (!init?.method) return { id: 1, orderNumber: "ORD-SERVER", notes: "server note", updatedAt: "v2" } as T;
      headersSeen.push(init.headers as Record<string, string>);
      attempt += 1;
      if (attempt === 1) throw Object.assign(new Error("Conflict"), { status: 409, body: { error: "stale_write" } });
      if (attempt === 2) throw Object.assign(new Error("Validation"), { status: 400, body: { error: "validation", issues: [{ path: ["orderNumber"], message: "Duplicate", code: "unique" }] } });
      return { id: 1, orderNumber: "ORD-3", notes: "mine", updatedAt: "v3" } as T;
    };
    const screens = defineScreens({
      fetcher,
      words: {
        "Order.update.stale_write": "Record changed elsewhere.",
        "Order.orderNumber.unique": "Already taken.",
        "Order.update.done": (o: { orderNumber: string }) => `Saved ${o.orderNumber}`,
      } as never,
    });
    const ctrl = new WholeFormController(ORDER_DESC, {
      mode: "update",
      defaultValues: { id: 1, orderNumber: "ORD-1", notes: "old", updatedAt: "v1" },
      screens,
    });

    ctrl.setValue("orderNumber", "ORD-2");
    ctrl.setValue("notes", "mine");
    expect(await ctrl.submit()).toBe(false);
    expect(headersSeen[0]?.["If-Match"]).toBe("v1");
    expect(ctrl.conflict()?.message).toBe("Record changed elsewhere.");
    expect(ctrl.values().notes).toBe("mine");

    // Reload rebases keeping user edits and reporting overwrites where server also changed the field.
    await ctrl.reload();
    expect(ctrl.conflict()).toBeUndefined();
    expect([...ctrl.overwrites()].sort()).toEqual(["notes", "orderNumber"]);
    expect(ctrl.values().notes).toBe("mine");
    expect(ctrl.record()?.updatedAt).toBe("v2");

    // Server field issue maps onto errors with words override.
    expect(await ctrl.submit()).toBe(false);
    expect(headersSeen[1]?.["If-Match"]).toBe("v2");
    expect(ctrl.errors().orderNumber).toBe("Already taken.");

    // Fix & save -> done notice quotes saved record and switches cleanly with new words table.
    ctrl.setValue("orderNumber", "ORD-3");
    let notified = 0;
    const unsub = onRecordsChanged(() => { notified += 1; });
    expect(await ctrl.submit()).toBe(true);
    unsub();
    expect(notified).toBe(1);
    expect(ctrl.savedNotice()).toBe("Saved ORD-3");
    ctrl.setWords({ "Order.update.done": (o: { orderNumber: string }) => `Enregistré ${o.orderNumber}` } as never);
    expect(ctrl.savedNotice()).toBe("Enregistré ORD-3");
  });

  test("joined record section (§5.6 B): separate PATCH with own If-Match, unchanged sends nothing, read-only, missing none, partial save prunes draft", async () => {
    const store = memoryStorage();
    const draft = sessionDraft({ storage: store });
    const calls: Array<{ method: string; path: string; lock?: string | undefined; body?: unknown }> = [];
    let failJoined = true;
    const fetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ method: init?.method ?? "GET", path, lock: headers["If-Match"], body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (path === "/customers/3" && init?.method === "PATCH") {
        if (failJoined) throw Object.assign(new Error("Bad"), { status: 400, body: { error: "validation", issues: [{ path: ["email"], message: "Bad email" }] } });
        return { id: 3, name: "Acme", email: "new@acme.test", updatedAt: "cv2" } as T;
      }
      return { id: 11, orderNumber: "ORD-11", customerId: 3, updatedAt: "ov2" } as T;
    };
    const ctrl = new WholeFormController(ORDER_DESC, {
      mode: "update",
      defaultValues: { id: 11, orderNumber: "ORD-10", customerId: 3, updatedAt: "ov1" },
      joinedValues: { "customer.contact": { id: 3, name: "Acme", email: "old@acme.test", updatedAt: "cv1" } },
      draft,
      fetcher,
    });
    expect(ctrl.joinedHeading("customer.contact")).toBe("Acme");

    // Unchanged form sends nothing.
    expect(await ctrl.submit()).toBe(true);
    expect(calls).toEqual([]);

    // Change both main + joined -> main saves, joined fails -> partialSave reports & prunes main from draft.
    ctrl.setValue("orderNumber", "ORD-11");
    ctrl.setJoinedValue("customer.contact", "email", "new@acme.test");
    expect(await ctrl.submit()).toBe(false);
    expect(calls).toEqual([
      { method: "PATCH", path: "/orders/11", lock: "ov1", body: { orderNumber: "ORD-11" } },
      { method: "PATCH", path: "/customers/3", lock: "cv1", body: { email: "new@acme.test" } },
    ]);
    expect(ctrl.partialSave()).toMatchObject({ saved: ["Order"], failedKey: "customer.contact", failedLabel: "Acme" });
    expect(ctrl.state().joined["customer.contact"]?.errors.email).toBe("Bad email");
    const savedDraft = JSON.parse(store.getItem("metaobjects.draft.Order:update:11")!);
    expect(savedDraft.main).toBeUndefined();
    expect(savedDraft.joined["customer.contact"].edits).toEqual({ email: "new@acme.test" });

    // Retry sends ONLY joined (never re-sends Order).
    failJoined = false;
    calls.length = 0;
    expect(await ctrl.submit()).toBe(true);
    expect(calls).toEqual([{ method: "PATCH", path: "/customers/3", lock: "cv1", body: { email: "new@acme.test" } }]);
    expect(store.getItem("metaobjects.draft.Order:update:11")).toBeNull();

    // Missing joined row -> status "none"; read-only permission blocks edits.
    const ro = new WholeFormController(ORDER_DESC, {
      mode: "update",
      defaultValues: { id: 12, orderNumber: "ORD-12", customerId: 3, updatedAt: "ov1" },
      joinedValues: { "customer.contact": null },
      canUpdateJoined: { "customer.contact": false },
    });
    expect(ro.state().joined["customer.contact"]?.status).toBe("none");
    expect(ro.canEditJoined("customer.contact")).toBe(false);
  });

  test("mode='update' with id alone handles 404 (gone -> none, no PATCH) and failed first read preserving pending draft", async () => {
    const store = memoryStorage();
    const draft = sessionDraft({ storage: store });
    store.setItem("metaobjects.draft.Order:update:5", JSON.stringify({ v: 1, main: { id: "5", edits: { notes: "kept" }, base: { notes: "old" }, overwrites: [] } }));
    let fail = true;
    const fetcher: EntityFetcher = async <T,>() => {
      if (fail) throw Object.assign(new Error("Offline"), { status: 503 });
      return { id: 5, orderNumber: "ORD-5", notes: "old", updatedAt: "v1" } as T;
    };
    const ctrl = new WholeFormController(ORDER_DESC, { mode: "update", id: 5, draft, fetcher });
    await Promise.resolve();
    expect(ctrl.status()).toBe("failed");
    expect(store.getItem("metaobjects.draft.Order:update:5")).not.toBeNull();

    fail = false;
    await ctrl.reload();
    expect(ctrl.status()).toBe("ready");
    expect(ctrl.values().notes).toBe("kept");
    expect(ctrl.hasDraft()).toBe(true);

    // 404 -> status "none", submit sends nothing.
    const gone = new WholeFormController(ORDER_DESC, {
      mode: "update", id: 404,
      fetcher: async () => { throw Object.assign(new Error("Missing"), { status: 404 }); },
    });
    await Promise.resolve();
    expect(gone.status()).toBe("none");
    expect(await gone.submit()).toBe(false);
  });

  test("save concurrency: double-submit blocked, record switch during save isolates new record and reconciles draft, built-in answer clears omitted null members", async () => {
    const store = memoryStorage();
    const draft = sessionDraft({ storage: store });
    let resolveSave!: (v: unknown) => void;
    let calls = 0;
    const done: unknown[] = [];
    const fetcher: EntityFetcher = async <T,>() => {
      calls += 1;
      return await new Promise<T>((r) => { resolveSave = r as never; });
    };
    const ctrl = new WholeFormController(ORDER_DESC, {
      mode: "update",
      defaultValues: { id: 1, orderNumber: "ORD-1", notes: "old", updatedAt: "v1" },
      draft,
      fetcher,
      onDone: (r) => done.push(r),
    });
    ctrl.setValue("notes", "edited-1");
    const first = ctrl.submit();
    // Second submit while saving is a no-op; reload/discardDraft are ignored.
    expect(await ctrl.submit()).toBe(false);
    expect(calls).toBe(1);
    await ctrl.reload();
    ctrl.discardDraft();

    // Switch to record 2 while record 1's save is in flight.
    ctrl.open({
      mode: "update",
      defaultValues: { id: 2, orderNumber: "ORD-2", notes: "two", updatedAt: "v9" },
      draft,
      fetcher,
      onDone: (r) => done.push(r),
    });
    resolveSave({ id: 1, orderNumber: "ORD-1", updatedAt: "v2" });
    await first;
    // Record 2 was untouched, no onDone fired, record 1's draft was cleared.
    expect(ctrl.values().notes).toBe("two");
    expect(done).toEqual([]);
    expect(store.getItem("metaobjects.draft.Order:update:1")).toBeNull();

    // Built-in fetcher answer omitting null entity member (`notes`) clears it to null while keeping non-entity keys.
    const c3 = new WholeFormController(ORDER_DESC, {
      mode: "update",
      defaultValues: { id: 3, orderNumber: "ORD-3", notes: "had", extra: "keep", updatedAt: "v1" } as Record<string, unknown>,
      fetcher: async <T,>() => ({ id: 3, orderNumber: "ORD-30", updatedAt: "v2" }) as T,
    });
    c3.setValue("orderNumber", "ORD-30");
    expect(await c3.submit()).toBe(true);
    expect(c3.record()?.notes).toBeNull();
    expect(c3.record()?.extra).toBe("keep");
  });

  test("open() switching from create to update makes mode and isEdit follow", () => {
    const ctrl = new WholeFormController(ORDER_DESC, { mode: "create" });
    expect(ctrl.isEdit()).toBe(false);
    ctrl.open({ mode: "update", defaultValues: { id: 4, orderNumber: "ORD-4" } });
    expect(ctrl.mode()).toBe("update");
    expect(ctrl.isEdit()).toBe(true);
  });

  test("a stored joined draft survives opening by id alone and applies once the foreign key arrives", async () => {
    const draft = sessionDraft({ storage: memoryStorage() });
    draft.save("Order:update:11", { v: 1, joined: { "customer.contact": { id: "3", edits: { email: "mine@acme.test" }, base: { email: "old@acme.test" }, overwrites: [] } } });
    const fetcher: EntityFetcher = async <T,>(path: string) => (path === "/orders/11"
      ? { id: 11, customerId: 3, updatedAt: "ov1" }
      : { id: 3, email: "old@acme.test", updatedAt: "cv1" }) as T;
    const ctrl = new WholeFormController(ORDER_DESC, { mode: "update", id: 11, draft, fetcher });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(ctrl.state().joined["customer.contact"]?.edits).toEqual({ email: "mine@acme.test" });
    expect(ctrl.hasDraft()).toBe(true);
  });
});
