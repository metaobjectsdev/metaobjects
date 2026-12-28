import "./setup.js";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import { Injector } from "@angular/core";
import {
  defineScreens,
  recordsChanged,
  type DrawRenderer,
  type EntityFetcher,
  type ReferenceTargetSpec,
  type ScreenDraw,
} from "@metaobjectsdev/runtime-web";
import { EntityFetcherToken } from "../src/entity-fetcher.token.js";
import {
  ScreensToken,
  provideScreens,
  resolveNestedRecordValue,
  resolvePartNotice,
  resolveRecordFieldValue,
  scopeAngularOpen,
  type RecordFieldDescriptor,
} from "../src/screens.js";
import {
  RecordController,
  ReferenceBatchController,
  RelatedListController,
} from "../src/record.controller.js";
import {
  RecordActionsController,
  type RecordActionsSpec,
} from "../src/record-actions.controller.js";
import { ReferencePickerController } from "../src/form.controller.js";

const noopFetcher: EntityFetcher = async <T,>() => ({} as T);

describe("ScreensToken & provideScreens", () => {
  test("provides ScreensToken and baseUrl-bound EntityFetcherToken, and scopes open", async () => {
    const seen: string[] = [];
    const opened: unknown[] = [];
    const fetcher: EntityFetcher = async <T,>(path: string) => { seen.push(path); return [] as unknown as T; };
    const open = Object.assign((...args: unknown[]) => { opened.push(args); }, { href: (p: string) => `/${p}` });
    const screens = defineScreens({ fetcher, baseUrl: "/api", open: open as never });

    const injector = Injector.create({ providers: [...provideScreens(screens)] });
    expect(injector.get(ScreensToken)).toBe(screens);
    await injector.get(EntityFetcherToken)("/orders");
    expect(seen).toEqual(["/api/orders"]);

    const scoped = scopeAngularOpen<"today" | "Order.list", { today: "Order.list" }, "today">(screens, "today");
    scoped("Order.list");
    expect(opened).toEqual([["Order.list"]]);

    expect(() => scopeAngularOpen(defineScreens({ fetcher: noopFetcher }), "today" as never)).toThrow(/open/);
  });
});

describe("resolveRecordFieldValue (mirrors React draw-value.test.tsx)", () => {
  test("uses draw on the record surface when supplied, else keeps built-in drawing and falls back to text", () => {
    const draw: ScreenDraw<string, DrawRenderer<any, unknown>> = {
      badge: (v) => `B:${String(v)}`,
      currency: { record: (v) => `AMT:${String(v)}` },
    };

    expect(resolveRecordFieldValue(draw, "badge", "completed", { field: "status" })).toEqual({
      kind: "custom", value: "B:completed", text: "B:completed",
    });
    expect(resolveRecordFieldValue(draw, "currency", 4900, { field: "amountCents" }, { currency: "USD", locale: "en-US" })).toEqual({
      kind: "custom", value: "AMT:4900", text: "AMT:4900",
    });

    expect(resolveRecordFieldValue(undefined, "checkbox", true, { field: "active" }).text).toBe("Yes");
    expect(resolveRecordFieldValue(undefined, "checkbox", false, { field: "active" }).text).toBe("No");
    expect(resolveRecordFieldValue(undefined, "password", "secret", { field: "pw" }).text).toBe("•••••");
    expect(resolveRecordFieldValue(undefined, "currency", 4900, { field: "amountCents" }, { currency: "USD", locale: "en-US" }).text).toBe("$49.00");
    expect(resolveRecordFieldValue(undefined, "mapPin", "42.36,-71.06", { field: "coords" }).text).toBe("42.36,-71.06");

    expect(resolveRecordFieldValue(undefined, "hotlink", "/orders/7", { field: "link" })).toEqual({
      kind: "link", text: "/orders/7", href: "/orders/7", internal: true,
    });
    expect(resolveRecordFieldValue(undefined, "hotlink", "https://example.com", { field: "url" })).toEqual({
      kind: "link", text: "https://example.com", href: "https://example.com", internal: false,
    });
  });

  test("handles arrays without calling scalar formatters, matches grid defaults, and parses date-only strings field-wise", () => {
    expect(resolveRecordFieldValue(undefined, "checkbox", [false], { field: "flags" }).text).toBe("[false]");
    expect(resolveRecordFieldValue(undefined, "checkbox", [], { field: "flags" }).text).toBe("[]");
    expect(resolveRecordFieldValue(undefined, "currency", [], { field: "amounts" }, { currency: "USD", locale: "en-US" }).text).toBe("[]");
    expect(resolveRecordFieldValue(undefined, "currency", [500], { field: "amounts" }, { currency: "USD", locale: "en-US" }).text).toBe("[500]");
    expect(resolveRecordFieldValue(undefined, "checkbox", null, { field: "active" }).text).toBe("No");
    expect(resolveRecordFieldValue(undefined, "currency", "not-a-number", { field: "amountCents" }).text).toBe("");

    // Run under a child process with TZ=America/Los_Angeles from startup: mutating process.env.TZ
    // in-process poisons JavaScriptCore's cached zero-arg Date#toLocaleDateString() formatter for
    // subsequent tests in the same bun worker.
    const screensMod = resolve(import.meta.dir, "../src/screens.ts");
    const child = spawnSync(
      process.execPath,
      [
        "-e",
        `const { resolveRecordFieldValue } = await import(${JSON.stringify(screensMod)}); ` +
          `console.log(resolveRecordFieldValue(undefined, "date", "2026-03-05", { field: "dueDate" }).text);`,
      ],
      { env: { ...process.env, TZ: "America/Los_Angeles" }, encoding: "utf8" },
    );
    expect(child.status, child.stderr).toBe(0);
    const out = child.stdout.trim();
    expect(out).toContain("5");
    expect(out).not.toMatch(/3\/4\/2026|Mar\s+4/);
  });
});

describe("RecordController, RelatedListController, ReferenceBatchController (mirrors React record-runtime.test.tsx)", () => {
  test("RecordController transitions through reading -> ready / gone / refused / failed and resolves words notices", async () => {
    const responses: Array<() => Promise<unknown>> = [
      async () => ({ id: 1, name: "Alpha" }),
      async () => { throw Object.assign(new Error("Not found"), { status: 404 }); },
      async () => { throw Object.assign(new Error("Forbidden"), { status: 403 }); },
      async () => { throw Object.assign(new Error("Boom"), { status: 500 }); },
    ];
    let idx = 0;
    const fetcher: EntityFetcher = async <T,>() => (await responses[idx++]!()) as T;
    const ctrl = new RecordController<{ id: number; name: string }>("/orders", { fetcher });

    expect(ctrl.state().status).toBe("reading");
    expect(resolvePartNotice(ctrl.state() as never, "Order", "view", { "Order.view.loading": "Fetching…" }).message).toBe("Fetching…");

    await ctrl.load(1);
    expect(ctrl.state()).toEqual({ status: "ready", data: { id: 1, name: "Alpha" } });

    await ctrl.load(2);
    expect(ctrl.state().status).toBe("gone");
    expect(resolvePartNotice(ctrl.state() as never, "Order", "view").tone).toBe("warning");

    await ctrl.load(3);
    expect(ctrl.state().status).toBe("refused");
    expect(resolvePartNotice(ctrl.state() as never, "Order", "view").message).toContain("permission");

    await ctrl.load(4);
    expect(ctrl.state().status).toBe("failed");
    expect(resolvePartNotice(ctrl.state() as never, "Order", "view").message).toBe("Boom");
    ctrl.destroy();
  });

  test("RecordController fails with clear reason when fetcher or id is missing", async () => {
    const noFetcher = new RecordController("/orders");
    await noFetcher.load(1);
    expect(noFetcher.state().status).toBe("failed");
    expect(noFetcher.error()?.message).toContain("No fetcher");
    noFetcher.destroy();

    const noId = new RecordController("/orders", { fetcher: noopFetcher });
    await noId.load(undefined);
    expect(noId.state().status).toBe("failed");
    expect(noId.error()?.message).toContain("No record id");
    noId.destroy();
  });

  test("to-one allowMissing isolates 403 refusal and handles null fk as gone", async () => {
    const fetcher: EntityFetcher = async () => { throw Object.assign(new Error("Forbidden"), { status: 403 }); };
    const ctrl = new RecordController("/customers", { fetcher, allowMissing: true });
    await ctrl.load(null);
    expect(ctrl.state().status).toBe("gone");
    await ctrl.load(7);
    expect(ctrl.state().status).toBe("refused");
    ctrl.destroy();
  });

  test("RelatedListController applies words, empty state, See all, can() gating, and isolates 403", async () => {
    const opened: unknown[] = [];
    const seen: string[] = [];
    const open = Object.assign((...a: unknown[]) => { opened.push(a); }, { href: (p: string, _k?: unknown, v?: unknown) => `${p}:${JSON.stringify(v)}` });
    const fetcher: EntityFetcher = async <T,>(path: string) => {
      seen.push(path);
      return { rows: [], total: 0 } as T;
    };
    const screens = defineScreens({
      fetcher,
      open: open as never,
      can: (p: string) => p !== "shop.Order.create",
      words: { "Customer.orders.title": "Customer orders", "Order.list.empty": "Nothing yet." } as never,
    });
    const list = new RelatedListController(
      { kind: "oneToMany", targetPath: "/orders", fkField: "customerId", parentId: 42 },
      { parentEntity: "Customer", relationName: "orders", targetEntity: "Order", targetPkField: "id", title: "Orders", backRefField: "customerId", createEntity: "Order", createParentField: "customerId", createPermission: "shop.Order.create", screens },
    );
    await list.load();
    expect(list.title()).toBe("Customer orders");
    expect(list.emptyMessage()).toBe("Nothing yet.");
    expect(list.canSeeAll()).toBe(true);
    expect(list.canCreate()).toBe(false);
    list.seeAll();
    expect(opened).toEqual([["Order.list", undefined, { filter: { customerId: 42 } }]]);
    list.destroy();

    const denied = new RelatedListController(
      { kind: "oneToMany", targetPath: "/orders", fkField: "customerId", parentId: 42 },
      { parentEntity: "Customer", relationName: "orders", targetEntity: "Order", targetPkField: "id", title: "Orders", backRefField: "customerId", createEntity: "Order", fetcher: async () => { throw Object.assign(new Error("Forbidden"), { status: 403 }); } },
    );
    await denied.load();
    expect(denied.state().status).toBe("refused");
    expect(denied.canSeeAll()).toBe(false);
    expect(denied.canCreate()).toBe(false);
    denied.destroy();
  });

  test("many-to-many RelatedListController probes limit+1, omits See all, and shows '20+'", async () => {
    const seen: string[] = [];
    const fetcher: EntityFetcher = async <T,>(path: string) => {
      seen.push(path);
      return Array.from({ length: 21 }, (_, i) => ({ id: i + 1, name: `Tag ${i + 1}` })) as T;
    };
    const m2m = new RelatedListController(
      { kind: "manyToMany", sourcePath: "/articles", relationName: "tags", parentId: 5 },
      { parentEntity: "Article", relationName: "tags", targetEntity: "Tag", targetPkField: "id", title: "Tags", fetcher },
    );
    await m2m.load();
    expect(seen[0]).toContain("/articles/5/tags?");
    expect(seen[0]).toContain("limit=21");
    expect(m2m.rows()).toHaveLength(20);
    expect(m2m.hasMore()).toBe(true);
    expect(m2m.countLabel()).toBe("20+");
    expect(m2m.canSeeAll()).toBe(false);
    m2m.destroy();
  });

  test("ReferenceBatchController batches 115 ids into 2 chunks, falls back on 403, and retries failed lookups", async () => {
    const target: ReferenceTargetSpec = {
      entity: "Customer", path: "/customers", pkField: "id",
      choice: [{ key: "name", field: "name", view: "text" }],
    };
    const urls: string[] = [];
    let failNext = true;
    const fetcher: EntityFetcher = async <T,>(path: string) => {
      urls.push(path);
      if (failNext) throw Object.assign(new Error("Forbidden"), { status: 403 });
      const ids = decodeURIComponent(path).match(/\[in\]=([^&]+)/)?.[1]?.split(",") ?? [];
      return ids.map((id) => ({ id: Number(id), name: `Customer ${id}` })) as T;
    };
    const batch = new ReferenceBatchController({ fetcher });
    const ids = Array.from({ length: 115 }, (_, i) => i + 1);

    // First attempt fails (403) -> falls back to raw id, splits 100 + 15.
    await batch.load([{ target, ids }]);
    expect(urls).toHaveLength(2);
    expect(batch.display(7, target).text).toBe("7");

    // Failed ids are evicted from cache and retried on the next load.
    failNext = false;
    await batch.load([{ target, ids: [7, 115] }]);
    expect(urls).toHaveLength(3);
    expect(batch.display(7, target, { link: true })).toMatchObject({ text: "Customer 7", href: "/customers/7" });
    expect(batch.display(115, target).text).toBe("Customer 115");
  });
});

describe("RecordActionsController (mirrors all 7 tests of React record-actions.test.tsx)", () => {
  const SPEC: RecordActionsSpec = {
    object: "Order",
    keyFields: ["id"],
    actions: [
      { name: "update", word: "Order.update", title: "Edit", on: "row", place: "Order.update", permission: "shop.Order.update" },
      { name: "ship", word: "Order.ship", on: "row", method: "POST", path: "/orders/:key/ship", when: { field: "status", in: ["open"] } },
      { name: "cancel", word: "Order.cancel", title: "Cancel it", on: "row", method: "POST", path: "/orders/:key/cancel", keyField: "orderId", form: true, showResult: true, money: { refundedCents: { currency: "USD", locale: "en-US" } }, permission: "shop.cancel" },
      { name: "delete", word: "Order.delete", on: "row", method: "DELETE", path: "/orders/:key", confirm: true, danger: true, opens: { place: "Order.list", replace: true } },
    ],
  };

  async function mount(opts: { can?: (p: string) => boolean; refuse?: string; guarded?: boolean; movedTo?: string } = {}) {
    const sent: string[] = [];
    const opened: unknown[] = [];
    const done: string[] = [];
    let status = "open";
    const fetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
      if (init?.method === undefined) { sent.push(`GET ${path}`); return { id: 1, status } as T; }
      if (opts.movedTo !== undefined) status = opts.movedTo;
      if (opts.refuse !== undefined) throw Object.assign(new Error("HTTP 409"), { status: 409, body: { error: opts.refuse } });
      sent.push(`${init.method} ${path} ${String(init.body ?? "")}`.trim());
      if (path.endsWith("/ship")) status = "shipped";
      return (path.endsWith("/cancel") ? { refundCode: "R-1", refundedCents: 2500 } : undefined) as T;
    };
    const open = Object.assign((...a: unknown[]) => { opened.push(a); }, { href: () => "#" });
    const screens = defineScreens({
      fetcher, open: open as never, ...(opts.can ? { can: opts.can } : {}),
      words: { "Order.cancel.too_late": "It has already left." } as never,
    });
    const rec = new RecordController<{ id: number; status: string }>("/orders", { screens });
    const actions = new RecordActionsController({ ...SPEC, guarded: opts.guarded }, { screens, onDone: (name) => done.push(name) });
    const sync = () => { actions.setRecord(rec.record()); };
    await rec.load(1);
    sync();
    // Re-sync actions when recordsChanged re-fetches the record.
    const origLoad = rec.load.bind(rec);
    rec.load = async (id) => { await origLoad(id); sync(); };
    return { rec, actions, sent, opened, done, names: () => actions.offered().map((a) => actions.labelOf(a)) };
  }

  test("1. state change runs, is reported, and the record reads again and stops offering it", async () => {
    const { rec, actions, sent, done, names } = await mount();
    await actions.trigger("ship");
    await Promise.resolve();
    expect(rec.record()?.status).toBe("shipped");
    expect(sent).toEqual(["GET /orders/1", "POST /orders/1/ship", "GET /orders/1"]);
    expect(names()).not.toContain("Ship");
    expect(done).toEqual(["ship"]);
    expect(actions.doneMessage()).toBe("Ship: done.");
    rec.destroy();
  });

  test("2. what was said quotes the record, and follows a change of language", async () => {
    const { rec, actions } = await mount();
    actions.setWords({ "Order.ship.done": (o: { id: number }) => `Order ${o.id} was sent.` } as never);
    await actions.trigger("ship");
    expect(actions.doneMessage()).toBe("Order 1 was sent.");
    actions.setWords({ "Order.ship.done": (o: { id: number }) => `La commande ${o.id} est partie.` } as never);
    expect(actions.doneMessage()).toBe("La commande 1 est partie.");
    rec.destroy();
  });

  test("3. action with a form knows the record already, and its answer (including money) is shown", async () => {
    const { rec, actions, sent } = await mount();
    await actions.trigger("cancel");
    expect(actions.asking()?.name).toBe("cancel");
    expect(actions.givenFor(actions.asking()!)).toEqual({ orderId: 1 });
    await actions.submitForm({ ...actions.givenFor(actions.asking()!), reason: "late" });
    expect(sent).toContain('POST /orders/1/cancel {"reason":"late"}');
    expect(actions.asking()).toBeUndefined();
    expect(actions.resultLines()).toEqual([["Refund Code", "R-1"], ["Refunded Cents", "$25.00"]]);
    rec.destroy();
  });

  test("4. refused form stays open and says the app's sentence", async () => {
    const { rec, actions, done } = await mount({ refuse: "too_late" });
    await actions.trigger("cancel");
    await expect(actions.submitForm({ reason: "late" })).rejects.toThrow("It has already left.");
    expect(actions.asking()?.name).toBe("cancel");
    expect(done).toEqual([]);
    rec.destroy();
  });

  test("5. after a 409 the record reads again, and the refusal stays though its button is gone", async () => {
    const { rec, actions, sent, names } = await mount({ refuse: "invalid_transition", movedTo: "shipped" });
    await actions.trigger("ship");
    await Promise.resolve();
    expect(rec.record()?.status).toBe("shipped");
    expect(sent).toEqual(["GET /orders/1", "GET /orders/1"]);
    expect(names()).not.toContain("Ship");
    expect(actions.refusedButGone()).toContain("no longer possible");
    rec.destroy();
  });

  test("6. delete asks first, and then leaves for the list", async () => {
    const { rec, actions, sent, opened } = await mount();
    await actions.trigger("delete");
    expect(actions.confirming()?.name).toBe("delete");
    expect(sent).toEqual(["GET /orders/1"]);
    await actions.confirmRun();
    expect(opened).toEqual([["Order.list", undefined, undefined, { replace: true }]]);
    expect(sent).toContain("DELETE /orders/1");
    rec.destroy();
  });

  test("7. what a person may not do is not offered", async () => {
    const some = await mount({ can: (p) => p !== "shop.cancel" });
    expect(some.names()).toEqual(["Edit", "Ship", "Delete"]);
    some.rec.destroy();

    const guarded = await mount({ guarded: true });
    expect(guarded.names()).toEqual(["Ship", "Delete"]);
    guarded.rec.destroy();
  });
});

describe("ReferencePickerController (mirrors React reference-picker.test.tsx)", () => {
  test("queries search=<typed>&limit=20 capped by maxLimit, never flashes previous label, reports error when unreadable", async () => {
    const seen: string[] = [];
    let resolveSecond!: (v: unknown) => void;
    const fetcher: EntityFetcher = async <T,>(path: string) => {
      seen.push(path);
      if (path.includes("search=")) return { rows: [{ id: 1, name: "Acme" }] } as T;
      if (path.endsWith("/99")) return await new Promise<T>((r) => { resolveSecond = r as never; });
      if (path.endsWith("/403")) throw Object.assign(new Error("No access"), { status: 403 });
      return { id: 1, name: "Acme" } as T;
    };
    const picker = new ReferencePickerController({
      targetPath: "/customers", pkField: "id", choiceFields: ["name"], numericKey: true, maxLimit: 15, isEdit: true, fetcher,
    });
    await picker.setSearch("Ac");
    expect(seen[0]).toBe("/customers?search=Ac&limit=15");
    expect(picker.options()).toEqual([{ value: "1", label: "Acme" }]);

    await picker.setValue(1);
    expect(picker.selectedLabel()).toBe("Acme");

    // Switching to an unloaded value clears the previous label immediately (never flashes "Acme").
    const pending = picker.setValue(99);
    expect(picker.selectedLabel()).toBeUndefined();
    resolveSecond({ id: 99, name: "Globex" });
    await pending;
    expect(picker.selectedLabel()).toBe("Globex");

    // Unreadable value surfaces labelError.
    await picker.setValue(403);
    expect(picker.labelError()).toBe("No access");

    expect(picker.parseSelection("42")).toBe(42);
    expect(picker.parseSelection("")).toBeNull();
  });
});

test("recordsChanged notifies subscribed RecordController", async () => {
  let calls = 0;
  const ctrl = new RecordController("/items", { fetcher: async <T,>() => ({ id: 1, n: ++calls }) as T });
  await ctrl.load(1);
  expect(ctrl.record()).toEqual({ id: 1, n: 1 });
  recordsChanged();
  await Promise.resolve();
  expect(ctrl.record()).toEqual({ id: 1, n: 2 });
  ctrl.destroy();
});

describe("R8: nested and repeated value objects on Angular record", () => {
  const shippingDesc: RecordFieldDescriptor = {
    key: "shipping",
    field: "shipping",
    label: "Shipping",
    view: "addressCard",
    nested: [
      { key: "city", field: "city", label: "City", view: "text" },
      {
        key: "geo",
        field: "geo",
        label: "Geo",
        view: "object",
        nested: [
          { key: "lat", field: "lat", label: "Lat", view: "text" },
          { key: "lng", field: "lng", label: "Lng", view: "text" },
        ],
      },
    ],
  };

  const linesDesc: RecordFieldDescriptor = {
    key: "lines",
    field: "lines",
    label: "Lines",
    view: "object",
    isArray: true,
    nested: [
      { key: "sku", field: "sku", label: "Sku", view: "text" },
      { key: "amountCents", field: "amountCents", label: "Amount", view: "currency", currency: { currency: "USD", locale: "en-US" } },
    ],
  };

  test("single nested VO recursively expands members (incl. nested VO inside VO) when no draw claims it, and defers to draw when supplied", () => {
    const record = { id: 1, shipping: { city: "Boston", geo: { lat: 42.36, lng: -71.06 } } };

    // Without draw.addressCard: recursively expands members.
    const nested = resolveNestedRecordValue(undefined, shippingDesc, record.shipping, "shipping", record);
    expect(nested.kind).toBe("nested");
    if (nested.kind === "nested") {
      expect(nested.fields.map((f) => f.label)).toEqual(["City", "Geo"]);
      expect(nested.fields[0]!.value).toEqual({ kind: "text", text: "Boston" });
      expect(nested.fields[1]!.value.kind).toBe("nested");
      expect(nested.fields[1]!.value.text).toBe("Lat: 42.36, Lng: -71.06");
    }

    // With draw.addressCard on record surface: draw wins over nested expansion.
    const draw: ScreenDraw<string, DrawRenderer<any, unknown>> = {
      addressCard: { record: (v: { city: string }, ctx) => `${ctx?.field ?? ""}:${v.city}` },
    };
    const drawn = resolveNestedRecordValue(draw, shippingDesc, record.shipping, "shipping", record);
    expect(drawn).toEqual({ kind: "custom", value: "shipping:Boston", text: "shipping:Boston" });

    // Null/missing single VO produces empty text without throwing.
    expect(resolveNestedRecordValue(undefined, shippingDesc, null, "shipping", record)).toEqual({ kind: "text", text: "" });
  });

  test("repeated VO array expands each element with formatted members (currency, nested paths) and honors draw override", () => {
    const record = {
      id: 1,
      lines: [
        { sku: "A-1", amountCents: 1500 },
        { sku: "B-2", amountCents: 250 },
      ],
    };
    const paths: string[] = [];
    const memberDraw: ScreenDraw<string, DrawRenderer<any, unknown>> = {
      text: (v, ctx) => { paths.push(ctx?.field ?? ""); return String(v); },
    };
    const expanded = resolveNestedRecordValue(memberDraw, linesDesc, record.lines, "lines", record);
    expect(expanded.kind).toBe("nestedList");
    if (expanded.kind === "nestedList") {
      expect(expanded.items).toHaveLength(2);
      expect(expanded.items[0]![0]!.value.text).toBe("A-1");
      expect(expanded.items[0]![1]!.value.text).toBe("$15.00");
      expect(expanded.items[1]![1]!.value.text).toBe("$2.50");
      expect(paths).toEqual(["lines.0.sku", "lines.1.sku"]);
    }

    // Whole-array draw override on the field view wins over element expansion.
    const listDraw: ScreenDraw<string, DrawRenderer<any, unknown>> = {
      object: (arr: unknown[]) => `${arr.length} lines`,
    };
    expect(resolveNestedRecordValue(listDraw, linesDesc, record.lines, "lines", record)).toEqual({
      kind: "custom",
      value: "2 lines",
      text: "2 lines",
    });
  });
});
