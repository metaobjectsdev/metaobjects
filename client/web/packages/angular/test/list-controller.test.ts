import "./setup.js";
import { afterEach, describe, expect, test } from "bun:test";
import { Injector, runInInjectionContext } from "@angular/core";
import {
  CellRendererRegistry,
  EntityGridComponent,
  EntityListController,
  ScreensToken,
  addressState,
  createGridState,
  defineScreens,
  recordsChanged,
  type DrawRenderer,
  type EntityFetcher,
  type EntityGridColumn,
  type ListSpec,
  type ScreenDraw,
  type ScreensConfig,
} from "../src/index.js";

interface Row {
  id: number;
  name: string;
  status: string;
  cents: number;
  site: string;
}

const ROWS: Row[] = Array.from({ length: 12 }, (_, i) => ({
  id: i + 1,
  name: `Order ${i + 1}`,
  status: i % 2 === 0 ? "OPEN" : "PAID",
  cents: (i + 1) * 100,
  site: "/help/orders",
}));

const BASE_COLUMNS: EntityGridColumn[] = [
  { id: "id", accessorKey: "id", header: "Id", meta: { view: "text", sortable: true, link: { place: "Order.view", key: "id" } } },
  {
    id: "name",
    accessorKey: "name",
    header: "Name",
    meta: { view: "text", sortable: true, filter: { field: "name", kind: "text", ops: ["eq", "ne", "in", "like", "isNull"] } },
  },
  {
    id: "status",
    accessorKey: "status",
    header: "Status",
    meta: {
      view: "text",
      sortable: true,
      filter: {
        field: "status",
        kind: "choice",
        ops: ["eq", "ne", "in"],
        options: [{ value: "OPEN", label: "OPEN" }, { value: "PAID", label: "PAID" }],
      },
    },
  },
  {
    id: "cents",
    accessorKey: "cents",
    header: "Amount",
    meta: {
      view: "currency",
      currency: "USD",
      locale: "en-US",
      sortable: false,
      filter: { field: "cents", kind: "currency", currency: "USD", locale: "en-US", ops: ["eq", "gte", "lte"] },
    },
  },
  { id: "site", accessorKey: "site", header: "Site", meta: { view: "hotlink", sortable: false } },
];

const SPEC: ListSpec = {
  object: "Order",
  path: "/orders",
  keyFields: ["id"],
  pageSize: 5,
  filterable: true,
  create: { place: "Order.create", permission: "order.create" },
  view: { place: "Order.view", permission: "order.get" },
  actions: [
    {
      name: "refund",
      word: "Order.refund",
      on: "row",
      method: "POST",
      path: "/orders/:key/refund",
      permission: "order.refund",
      confirm: true,
      when: { field: "status", in: ["PAID"] },
    },
    {
      name: "recount",
      word: "Order.recount",
      on: "list",
      method: "POST",
      path: "/orders/recount",
      showResult: true,
      money: { totalCents: { currency: "USD", locale: "en-US" } },
    },
    {
      name: "archive",
      word: "Order.archive",
      on: "selection",
      method: "POST",
      path: "/orders/archive",
      keysField: "ids",
    },
  ],
};

interface Call {
  path: string;
  method: string;
  body?: unknown;
  accept?: string | undefined;
}

const activeControllers: EntityListController<any, any>[] = [];
afterEach(() => {
  while (activeControllers.length > 0) activeControllers.pop()!.destroy();
});

function setup(opts: {
  spec?: ListSpec;
  group?: string;
  columns?: readonly EntityGridColumn[];
  screens?: Record<string, unknown>;
  ctrl?: Partial<ConstructorParameters<typeof EntityListController<Row>>[0]>;
  answer?: (call: Call) => unknown;
} = {}) {
  const calls: Call[] = [];
  const opened: unknown[][] = [];
  const open = Object.assign((place: string, key?: unknown) => { opened.push(key === undefined ? [place] : [place, key]); }, {
    href: (place: string, key?: unknown) => `#/${place}${key === undefined ? "" : `/${String(key)}`}`,
  });
  const fetcher: EntityFetcher = async <T,>(rawPath: string, init?: RequestInit): Promise<T> => {
    const path = decodeURIComponent(rawPath);
    const method = init?.method ?? "GET";
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const call: Call = {
      path,
      method,
      ...(init?.body !== undefined ? { body: JSON.parse(String(init.body)) } : {}),
      ...(headers.Accept !== undefined ? { accept: headers.Accept } : {}),
    };
    calls.push(call);
    const custom = opts.answer?.(call);
    if (custom !== undefined) return custom as T;
    if (method !== "GET") return {} as T;
    const url = new URL(path, "http://local.test");
    const limit = Number(url.searchParams.get("limit") ?? 5);
    const after = url.searchParams.get("after");
    const offset = after !== null ? Number(after) : Number(url.searchParams.get("offset") ?? 0);
    const slice = ROWS.slice(offset, offset + limit);
    if (url.searchParams.get("withNext") === "1" || url.searchParams.get("withNext") === "true") {
      return { rows: slice, ...(offset + limit < ROWS.length ? { next: String(offset + limit) } : {}) } as T;
    }
    if (url.searchParams.get("withMore") === "1" || url.searchParams.get("withMore") === "true") {
      return { rows: slice, more: offset + limit < ROWS.length } as T;
    }
    return { rows: slice, total: ROWS.length } as T;
  };
  const screens = defineScreens({ fetcher, open, ...opts.screens } as never) as ScreensConfig<any>;
  const ctrl = new EntityListController<Row>({
    spec: opts.spec ?? SPEC,
    group: opts.group ?? "list",
    baseColumns: opts.columns ?? BASE_COLUMNS,
    screens,
    debounceMs: 15,
    ...opts.ctrl,
  });
  activeControllers.push(ctrl);
  return { ctrl, calls, opened, screens, last: () => calls.at(-1)?.path ?? "" };
}

describe("EntityListController — L2 finding rows & L3 sorting", () => {
  test("typing in search sends one debounced request and resets to page 1", async () => {
    const { ctrl, calls, last } = setup();
    await ctrl.load();
    ctrl.paging().next();
    await new Promise((r) => setTimeout(r, 10));
    expect(last()).toContain("offset=5");

    for (const q of ["p", "pr", "pri", "prin", "print"]) ctrl.setSearch(q);
    await new Promise((r) => setTimeout(r, 40));
    const searchCalls = calls.filter((c) => c.path.includes("search="));
    expect(searchCalls).toHaveLength(1);
    expect(searchCalls[0]!.path).toContain("search=print");
    expect(searchCalls[0]!.path).toContain("offset=0");
    expect(ctrl.page()).toBe(1);
  });

  test("column filter resets to page 1, escapes LIKE wildcards % and _, and never replaces caller filter on same field", async () => {
    const { ctrl, last } = setup({ ctrl: { filter: { status: "OPEN" } } });
    await ctrl.load();
    ctrl.paging().next();
    await new Promise((r) => setTimeout(r, 10));

    // Escaped LIKE wildcards via shared draftToFilter
    const nameSpec = BASE_COLUMNS[1]!.meta!.filter!;
    const res1 = ctrl.applyFilterDraft(nameSpec, { rule: "like", from: "%off", to: "", many: [] });
    expect("filter" in res1).toBe(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(last()).toContain("filter[name][like]=\\%off%");
    expect(last()).toContain("offset=0");

    ctrl.applyFilterDraft(nameSpec, { rule: "like", from: "A_1", to: "", many: [] });
    await new Promise((r) => setTimeout(r, 10));
    expect(last()).toContain("filter[name][like]=A\\_1%");

    // Same field clash with caller filter composes with `and`
    ctrl.setColumnFilter("status", "PAID");
    await new Promise((r) => setTimeout(r, 10));
    expect(last()).toMatch(/status\]=OPEN/);
    expect(last()).toMatch(/status\]=PAID/);
  });

  test("multi-column sort up to 3 keys, ignores non-sortable, dedupes entry fields, and appends textSort only on listed text fields", async () => {
    const { ctrl, last } = setup({
      spec: {
        ...SPEC,
        defaultSort: { field: "name", order: "desc" },
        textSort: { case: "insensitive", fields: ["name", "status"] },
      },
    });
    await ctrl.load();
    expect(last()).toMatch(/sort=name:desc:insensitive(&|$)/);

    // Non-sortable column (cents) is ignored.
    ctrl.toggleSort("cents");
    await new Promise((r) => setTimeout(r, 10));
    expect(last()).toMatch(/sort=name:desc:insensitive(&|$)/);

    // Single sort on numeric `id` carries no textSort case; Shift+add `status` carries `:insensitive`.
    ctrl.toggleSort("id");
    await new Promise((r) => setTimeout(r, 10));
    expect(last()).toMatch(/sort=id:asc(&|$)/);

    ctrl.toggleSort("status", true);
    await new Promise((r) => setTimeout(r, 10));
    expect(last()).toMatch(/sort=id:asc,status:asc:insensitive(&|$)/);

    // Dedupes same field drawn twice (`id` and `id.link`) and caps at 3 keys.
    ctrl.setSort([
      { field: "id", order: "desc" },
      { field: "id.link", order: "asc" },
      { field: "name", order: "asc" },
      { field: "status", order: "desc" },
      { field: "extra", order: "asc" },
    ]);
    await new Promise((r) => setTimeout(r, 10));
    expect(last()).toMatch(/sort=id:desc,name:asc:insensitive,status:desc:insensitive(&|$)/);
  });
});

describe("EntityListController — L4 paging", () => {
  test("count mode: first, last, jump (goTo), pageSize, and auto-clamp beyond end", async () => {
    const { ctrl, last } = setup();
    await ctrl.load();
    expect(ctrl.paging().pageCount).toBe(3);
    ctrl.paging().last?.();
    await new Promise((r) => setTimeout(r, 10));
    expect(last()).toContain("offset=10");
    expect(ctrl.paging().hasNext).toBe(false);

    ctrl.paging().goTo?.(2);
    await new Promise((r) => setTimeout(r, 10));
    expect(last()).toContain("offset=5");

    ctrl.paging().first();
    await new Promise((r) => setTimeout(r, 10));
    expect(last()).toContain("offset=0");

    ctrl.paging().setPageSize(10);
    await new Promise((r) => setTimeout(r, 10));
    expect(last()).toContain("limit=10");

    // Auto-clamp when stored/requested page exceeds server total.
    const clamped = setup({
      ctrl: { gridState: { read: () => createGridState({ page: 9, pageSize: 5 }), write: () => {} } },
    });
    await clamped.ctrl.load();
    expect(clamped.ctrl.page()).toBe(3);
    expect(clamped.last()).toContain("offset=10");
  });

  test("maxLimit caps requested/stored pageSize and pageSizes choices", async () => {
    const { ctrl, last } = setup({
      spec: { ...SPEC, maxLimit: 8 },
      screens: { grid: { pageSizes: [5, 8, 50] } },
      ctrl: { gridState: { read: () => createGridState({ pageSize: 50 }), write: () => {} } },
    });
    await ctrl.load();
    expect(last()).toContain("limit=8");
    expect(ctrl.paging().pageSizes).toEqual([5, 8]);
  });

  test("more mode: withMore=1, no last/goTo", async () => {
    const { ctrl, last } = setup({ screens: { grid: { paging: "more" } } });
    await ctrl.load();
    expect(last()).toContain("withMore=1");
    expect(last()).not.toContain("withCount");
    expect(ctrl.paging().last).toBeUndefined();
    expect(ctrl.paging().goTo).toBeUndefined();
    expect(ctrl.paging().hasNext).toBe(true);
    ctrl.paging().next();
    await new Promise((r) => setTimeout(r, 10));
    expect(last()).toContain("offset=5");
  });

  test("cursor mode overrides screens default, tracks previous trail, and falls back to more without keyFields", async () => {
    const { ctrl, last } = setup({ screens: { grid: { paging: "more" } }, ctrl: { paging: "cursor" } });
    await ctrl.load();
    expect(last()).toContain("withNext=1");
    expect(last()).not.toContain("offset");
    ctrl.paging().next();
    await new Promise((r) => setTimeout(r, 10));
    expect(last()).toContain("after=5");
    expect(ctrl.data()[0]?.name).toBe("Order 6");
    ctrl.paging().previous();
    await new Promise((r) => setTimeout(r, 10));
    expect(last()).not.toContain("after=");

    // Without keyFields, cursor falls back to more.
    const noKey = setup({ spec: { ...SPEC, keyFields: undefined }, ctrl: { paging: "cursor" } });
    await noKey.ctrl.load();
    expect(noKey.ctrl.paging().mode).toBe("more");
    expect(noKey.last()).toContain("withMore=1");
  });
});

describe("EntityListController — L5 actions & moving on", () => {
  test("rowActions mode ('declared' vs 'all'), groupActions narrowing, and can() permission gating", async () => {
    const declared = setup();
    await declared.ctrl.load();
    expect(declared.ctrl.rowActionsFor(ROWS[1]!)).toEqual([]);

    const all = setup({ screens: { grid: { rowActions: "all" } } });
    await all.ctrl.load();
    expect(all.ctrl.rowActionsFor(ROWS[0]!)).toEqual([]); // OPEN
    expect(all.ctrl.rowActionsFor(ROWS[1]!).map((a) => a.name)).toEqual(["refund"]); // PAID

    const denied = setup({ screens: { grid: { rowActions: "all" }, can: (p: string) => p !== "order.refund" } });
    await denied.ctrl.load();
    expect(denied.ctrl.rowActionsFor(ROWS[1]!)).toEqual([]);

    const guardedWithoutCan = setup({ spec: { ...SPEC, guarded: true }, screens: { grid: { rowActions: "all" } } });
    await guardedWithoutCan.ctrl.load();
    expect(guardedWithoutCan.ctrl.rowActionsFor(ROWS[1]!)).toEqual([]);
    expect(guardedWithoutCan.ctrl.offersNew()).toBe(false);

    const narrowed = setup({ spec: { ...SPEC, groupActions: { list: ["refund"] } } });
    await narrowed.ctrl.load();
    expect(narrowed.ctrl.rowActionsFor(ROWS[1]!).map((a) => a.name)).toEqual(["refund"]);
    expect(narrowed.ctrl.offersNew()).toBe(false);
    expect(narrowed.ctrl.listActions()).toEqual([]);
  });

  test("row action asks confirm, runs on row key, sets done notice, re-reads list, and calls onDone", async () => {
    const done: unknown[] = [];
    const { ctrl, calls, opened } = setup({
      screens: { grid: { rowActions: "all" }, words: { "Order.refund.confirm": (r: Row) => `Refund ${r.name}?` } },
      ctrl: { onDone: (name, result) => done.push([name, result]) },
      answer: (c) => (c.method === "POST" ? { id: 2 } : undefined),
    });
    await ctrl.load();
    const refund = ctrl.rowActionsFor(ROWS[1]!)[0]!;
    await ctrl.triggerAction(refund, ROWS[1]!);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
    expect(ctrl.pendingConfirm()?.message).toBe("Refund Order 2?");

    await ctrl.confirmPending();
    await new Promise((r) => setTimeout(r, 15));
    expect(done).toEqual([["refund", { id: 2 }]]);
    const postIdx = calls.findIndex((c) => c.method === "POST");
    expect(calls[postIdx]!.path).toBe("/orders/2/refund");
    expect(calls.length).toBeGreaterThan(postIdx + 1);
    expect(ctrl.doneNotice()?.message).toBe("Refund: done.");
    expect(opened).toEqual([]);
  });

  test("409 refusal stays pinned to its record key (surviving button removal) and does not follow row position across pages", async () => {
    let refunded = false;
    const { ctrl } = setup({
      screens: { grid: { rowActions: "all" }, words: { "Order.refund.too_late": "It is too late to refund." } },
      answer: (c) => {
        if (c.method !== "POST") {
          const url = new URL(c.path, "http://local.test");
          const offset = Number(url.searchParams.get("offset") ?? 0);
          const rows = ROWS.slice(offset, offset + 5).map((r) =>
            r.id === 2 && refunded ? { ...r, status: "OPEN" } : r,
          );
          return { rows, total: ROWS.length };
        }
        refunded = true;
        throw Object.assign(new Error("HTTP 409"), { status: 409, body: { error: "too_late" } });
      },
    });
    await ctrl.load();
    const refund = ctrl.rowActionsFor(ctrl.data()[1]!)[0]!;
    await ctrl.triggerAction(refund, ctrl.data()[1]!);
    await ctrl.confirmPending();
    await new Promise((r) => setTimeout(r, 15));

    // Button is gone after reload (status changed to OPEN), but refusal stays on Order 2!
    const row2 = ctrl.data()[1]!;
    expect(ctrl.rowActionsFor(row2)).toEqual([]);
    expect(ctrl.rowRefusalFor(row2)?.message).toBe("It is too late to refund.");

    // Paging forward: row index 1 on page 2 (Order 7) has NO refusal!
    ctrl.paging().next();
    await new Promise((r) => setTimeout(r, 15));
    expect(ctrl.rowRefusalFor(ctrl.data()[1]!)).toBeUndefined();

    ctrl.dismissRowRefusal();
    expect(ctrl.rowRefusal()).toBeUndefined();
  });

  test("list action displays formatted result lines (with currency) until dismissed", async () => {
    const { ctrl } = setup({
      answer: (c) => (c.method === "POST" ? { recountedRows: 12, totalCents: 4500 } : undefined),
    });
    await ctrl.load();
    await ctrl.triggerAction(ctrl.listActions()[0]!);
    expect(ctrl.doneNotice()?.resultLines).toEqual([
      ["Recounted Rows", "12"],
      ["Total Cents", "$45.00"],
    ]);
    ctrl.dismissDone();
    expect(ctrl.doneNotice()).toBeNull();
  });

  test("action with form passes given, keeps form open with typed actionFormError on refusal, and closes on success", async () => {
    let refuse = true;
    const { ctrl, calls } = setup({
      spec: {
        ...SPEC,
        actions: [{ ...SPEC.actions![0]!, confirm: false, form: class FakeForm {}, keyField: "orderId" }],
      },
      screens: { grid: { rowActions: "all" } },
      answer: (c) => {
        if (c.method === "GET") return undefined;
        if (refuse) throw Object.assign(new Error("HTTP 409"), { status: 409, body: { error: "already_refunded" } });
        return {};
      },
    });
    await ctrl.load();
    await ctrl.triggerAction(ctrl.rowActionsFor(ROWS[1]!)[0]!, ROWS[1]!);
    expect(ctrl.pendingForm()?.given).toEqual({ orderId: 2 });

    await expect(ctrl.submitForm({ orderId: 2, reason: "late" })).rejects.toThrow("Already refunded");
    expect(ctrl.pendingForm()).toBeDefined();

    refuse = false;
    await ctrl.submitForm({ orderId: 2, reason: "late" });
    expect(ctrl.pendingForm()).toBeUndefined();
    expect(calls.filter((c) => c.method === "POST").at(-1)).toEqual({
      path: "/orders/2/refund",
      method: "POST",
      body: { reason: "late" },
    });
  });

  test("selection across two pages sends all keys to bulk action, deselects removed row on row action, and sends DELETE keys in query", async () => {
    const { ctrl, calls } = setup();
    await ctrl.load();
    ctrl.selectAllOnPage(true);
    ctrl.paging().next();
    await new Promise((r) => setTimeout(r, 10));
    ctrl.setSelected([ctrl.data()[0]!], true);
    expect(ctrl.selection()).toEqual([1, 2, 3, 4, 5, 6]);

    await ctrl.triggerAction(ctrl.bulkActions()[0]!);
    expect(calls.find((c) => c.method === "POST")).toEqual({
      path: "/orders/archive",
      method: "POST",
      body: { ids: [1, 2, 3, 4, 5, 6] },
    });
    expect(ctrl.selection()).toEqual([]);

    // Row action deselects the acted row while keeping other selected rows.
    const delCase = setup({
      spec: {
        ...SPEC,
        actions: [
          { name: "delete", word: "Order.delete", on: "row", method: "DELETE", path: "/orders/:key" },
          { name: "purge", word: "Order.purge", on: "selection", method: "DELETE", path: "/orders", keysField: "ids" },
        ],
        groupActions: { list: ["delete", "purge"] },
      },
    });
    await delCase.ctrl.load();
    delCase.ctrl.setSelected([ROWS[0]!, ROWS[1]!], true);
    await delCase.ctrl.triggerAction(delCase.ctrl.rowActionsFor(ROWS[0]!)[0]!, ROWS[0]!);
    expect(delCase.ctrl.selection()).toEqual([2]);

    // DELETE bulk action sends selected keys in URL query with no body.
    await delCase.ctrl.triggerAction(delCase.ctrl.bulkActions()[0]!);
    expect(delCase.calls.filter((c) => c.method === "DELETE").at(-1)).toEqual({
      path: "/orders?ids=2",
      method: "DELETE",
    });
  });

  test("opens after action (from result, from row, or no key), page button scoped to group, and New/row/link navigation gated by can()", async () => {
    const withOpens: ListSpec = {
      ...SPEC,
      actions: [
        { name: "copy", word: "Order.copy", on: "row", path: "/orders/:key/copy", opens: { place: "Order.view", from: "result", key: ["id"] } },
        { name: "bill", word: "Order.bill", on: "row", path: "/orders/:key/bill", opens: { place: "Bill.view", from: "row", key: ["cents"] } },
        { name: "park", word: "Order.park", on: "row", path: "/orders/:key/park", opens: { place: "Order.list" } },
        { name: "importOrders", word: "importOrders", title: "Import orders", on: "list", place: "importOrders" },
      ],
      groupActions: { desk: ["importOrders"] },
    };
    const { ctrl, opened } = setup({
      spec: withOpens,
      screens: { grid: { rowActions: "all" } },
      answer: (c) => (c.path.endsWith("/copy") ? { id: 77 } : undefined),
    });
    await ctrl.load();
    expect(ctrl.listActions().map((a) => a.name)).not.toContain("importOrders");

    for (const action of ctrl.rowActionsFor(ROWS[1]!)) await ctrl.triggerAction(action, ROWS[1]!);
    expect(opened).toEqual([["Order.view", 77], ["Bill.view", 200], ["Order.list"]]);

    ctrl.setGroup("desk");
    expect(ctrl.listActions().map((a) => a.name)).toEqual(["importOrders"]);
    await ctrl.triggerAction(ctrl.listActions()[0]!);
    expect(opened.at(-1)).toEqual(["importOrders"]);

    // New, row, and link cell go through open; can() => false blocks New and row open.
    const nav = setup();
    await nav.ctrl.load();
    nav.ctrl.openCreate();
    nav.ctrl.openRow(ROWS[2]!);
    const idCell = nav.ctrl.cellValue(BASE_COLUMNS[0]!, ROWS[1]!);
    expect(idCell.href).toBe("#/Order.view/2");
    nav.ctrl.openCellLink(idCell, false);
    nav.ctrl.openCellLink(idCell, true); // modified click does NOT call open
    expect(nav.opened).toEqual([["Order.create"], ["Order.view", 3], ["Order.view", 2]]);
    // Internal hotlink `/help/orders` is resolved as an internal link.
    const siteCell = nav.ctrl.cellValue(BASE_COLUMNS[4]!, ROWS[0]!);
    expect(siteCell.href).toBe("/help/orders");
    expect(siteCell.internal).toBe(true);

    const blocked = setup({ screens: { can: () => false } });
    await blocked.ctrl.load();
    expect(blocked.ctrl.offersNew()).toBe(false);
    blocked.ctrl.openRow(ROWS[2]!);
    expect(blocked.opened).toEqual([]);
  });
});

describe("EntityListController — L6/L7 columns, state, export, five states, words, W3 draw & references", () => {
  test("hide (preserving last visible), reorder, reset columns, and addressState round-trip for two lists on one page", async () => {
    let url = "/orders?tab=mine";
    const address = { current: () => url, push: (a: string) => { url = a; }, replace: (a: string) => { url = a; } };
    const state = addressState({ address });

    const mine = setup({ screens: { grid: { state } }, ctrl: { gridKey: "mine" } });
    await mine.ctrl.load();
    mine.ctrl.toggleColumnVisibility("site");
    expect(mine.ctrl.visibleColumns().map((c) => c.id)).not.toContain("site");
    mine.ctrl.moveColumn("status", -1);
    const ids = mine.ctrl.visibleColumns().map((c) => c.id);
    expect(ids.indexOf("status")).toBeLessThan(ids.indexOf("name"));
    mine.ctrl.toggleSort("status");
    await new Promise((r) => setTimeout(r, 10));
    expect(url).toContain("mine.sort=status%3Aasc");

    const team = setup({ screens: { grid: { state } }, ctrl: { gridKey: "team" } });
    await team.ctrl.load();
    expect(team.last()).not.toContain("sort=");
    team.ctrl.paging().next();
    await new Promise((r) => setTimeout(r, 10));
    expect(url).toContain("team.page=2");

    // Re-open `mine`: restores its own sort & columns while preserving unrelated `tab=mine`.
    const again = setup({ screens: { grid: { state } }, ctrl: { gridKey: "mine" } });
    await again.ctrl.load();
    expect(again.last()).toContain("sort=status:asc");
    expect(url).toContain("tab=mine");
  });

  test("CSV export uses app fetcher with baseUrl, filters, sort (incl. textSort), no paging, and reports errors cleanly", async () => {
    const saved: { name: string; text: Promise<string> }[] = [];
    const origCreateObjectURL = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const origDoc = (globalThis as any).document;
    const blobs = new Map<string, Blob>();
    URL.createObjectURL = ((b: Blob) => { const u = `blob:${blobs.size}`; blobs.set(u, b); return u; }) as any;
    URL.revokeObjectURL = () => {};
    (globalThis as any).document = {
      createElement: () => ({
        href: "",
        download: "",
        click() { saved.push({ name: this.download, text: blobs.get(this.href)!.text() }); },
        remove() {},
      }),
      body: { append() {} },
    };
    try {
      let csvAnswer: () => unknown = () => "id,name\r\n2,Order 2\r\n";
      const { ctrl, calls } = setup({
        spec: { ...SPEC, textSort: { case: "insensitive", fields: ["name"] } },
        screens: { baseUrl: "/api" },
        ctrl: { filter: { status: "PAID" }, exports: ["csv"] },
        answer: (c) => (c.path.includes("format=csv") ? csvAnswer() : undefined),
      });
      await ctrl.load();
      expect(ctrl.offersExport("csv")).toBe(true);
      ctrl.toggleSort("name");
      await new Promise((r) => setTimeout(r, 10));

      await ctrl.download("csv");
      expect(saved).toHaveLength(1);
      expect(saved[0]!.name).toBe("orders.csv");
      expect(await saved[0]!.text).toBe("id,name\r\n2,Order 2\r\n");
      const csvCall = calls.find((c) => c.path.includes("format=csv"))!;
      expect(csvCall.accept).toBe("text/csv");
      expect(csvCall.path.startsWith("/api/orders?")).toBe(true);
      expect(csvCall.path).toContain("filter[status]=PAID");
      expect(csvCall.path).toContain("sort=name:asc:insensitive");
      expect(csvCall.path).not.toMatch(/limit|offset|withCount/);

      // Non-file JSON, SyntaxError, and 403 produce clear exportError and save nothing.
      csvAnswer = () => [{ id: 1 }];
      await ctrl.download("csv");
      expect(ctrl.exportError()).toContain("The list route must serve format=csv");
      csvAnswer = () => { throw new SyntaxError("Unexpected token"); };
      await ctrl.download("csv");
      expect(ctrl.exportError()).toContain("must return the text");
      csvAnswer = () => { throw Object.assign(new Error("Forbidden"), { status: 403 }); };
      await ctrl.download("csv");
      expect(ctrl.exportError()).toContain("You are not allowed to do this.");
      expect(saved).toHaveLength(1);
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevoke;
      (globalThis as any).document = origDoc;
    }
  });

  test("five states (reading/empty, failed with retry, refused blocking notice, refresh & recordsChanged) and live second-language words switching", async () => {
    const empty = setup({
      answer: () => ({ rows: [], total: 0 }),
      screens: { words: { "Order.list.empty": "Nothing to pay." } },
    });
    expect(empty.ctrl.isLoading()).toBe(true);
    await empty.ctrl.load();
    expect(empty.ctrl.emptyMessage()).toBe("Nothing to pay.");

    let fail = true;
    const flaky = setup({
      answer: () => { if (fail) throw Object.assign(new Error("Server is down"), { status: 500 }); return undefined; },
    });
    await flaky.ctrl.load();
    expect(flaky.ctrl.notice()).toMatchObject({ blocking: false, canRetry: true, message: "Server is down" });
    fail = false;
    await flaky.ctrl.load();
    expect(flaky.ctrl.notice()).toBeNull();
    expect(flaky.ctrl.data().length).toBe(5);

    const refused = setup({ answer: () => { throw Object.assign(new Error("HTTP 403"), { status: 403 }); } });
    await refused.ctrl.load();
    expect(refused.ctrl.notice()).toMatchObject({
      blocking: true,
      canRetry: false,
      message: "You do not have permission to see this list.",
    });

    // refresh prop and recordsChanged trigger reload.
    const ref = setup({ ctrl: { refresh: 1 } });
    await ref.ctrl.load();
    const before = ref.calls.length;
    ref.ctrl.setRefresh(2);
    await new Promise((r) => setTimeout(r, 10));
    expect(ref.calls.length).toBe(before + 1);
    recordsChanged();
    await new Promise((r) => setTimeout(r, 10));
    expect(ref.calls.length).toBe(before + 2);

    // Live words switching updates column headers, enum filter options, open done notice, and next confirm.
    const en = {
      "Order.name.label": "Order Name",
      "Order.status.PAID": "Paid",
      "Order.refund.confirm": (r: Row) => `Refund ${r.name} (${r.status})?`,
      "Order.refund.done": (r: Row) => `${r.name} was refunded.`,
    };
    const fr = {
      "Order.name.label": "Nom de commande",
      "Order.status.PAID": "Payée",
      "Order.refund.confirm": (r: Row) => `Rembourser ${r.name} (${r.status}) ?`,
      "Order.refund.done": (r: Row) => `${r.name} a été remboursée.`,
    };
    const i18n = setup({
      screens: { grid: { rowActions: "all" }, words: en },
      answer: (c) => (c.method === "POST" ? { id: 2 } : undefined),
    });
    await i18n.ctrl.load();
    expect(i18n.ctrl.titledColumns()[1]!.header).toBe("Order Name");
    expect(i18n.ctrl.titledColumns()[2]!.meta!.filter!.options![1]!.label).toBe("Paid");
    await i18n.ctrl.triggerAction(i18n.ctrl.rowActionsFor(ROWS[1]!)[0]!, ROWS[1]!);
    expect(i18n.ctrl.pendingConfirm()?.message).toBe("Refund Order 2 (PAID)?");
    await i18n.ctrl.confirmPending();
    expect(i18n.ctrl.doneNotice()?.message).toBe("Order 2 was refunded.");

    i18n.ctrl.setScreens(defineScreens({ fetcher: i18n.screens.fetcher, grid: { rowActions: "all" }, words: fr } as never) as ScreensConfig<any>);
    expect(i18n.ctrl.titledColumns()[1]!.header).toBe("Nom de commande");
    expect(i18n.ctrl.titledColumns()[2]!.meta!.filter!.options![1]!.label).toBe("Payée");
    expect(i18n.ctrl.doneNotice()?.message).toBe("Order 2 a été remboursée.");
    await i18n.ctrl.triggerAction(i18n.ctrl.rowActionsFor(ROWS[1]!)[0]!, ROWS[1]!);
    expect(i18n.ctrl.pendingConfirm()?.message).toBe("Rembourser Order 2 (PAID) ?");
  });

  test("W3 draw on grid/cell surface: built-in views, draw override, form-only draw fallback, VO JSON fallback vs draw, and reference batching + retry", async () => {
    const injector = Injector.create({
      providers: [{ provide: CellRendererRegistry, useValue: new CellRendererRegistry() }],
    });
    const grid = runInInjectionContext(injector, () => new EntityGridComponent());
    const cols: EntityGridColumn[] = [
      { id: "status", accessorKey: "status", header: "Status", meta: { view: "badge", renderer: "badge" } },
      { id: "active", accessorKey: "active", header: "Active", meta: { view: "checkbox" } },
      { id: "location", accessorKey: "location", header: "Location", meta: { view: "mapPin" } },
    ];
    const row = { id: 1, status: "completed", active: true, location: { lat: 42.36, lng: -71.06 } };

    // Without draw: built-in checkbox -> "Yes", badge -> badge kind, VO -> JSON text.
    expect(grid.resolveCell(cols[0]!, row)).toMatchObject({ badge: true, text: "completed" });
    expect(grid.renderCell(cols[1]!, row)).toBe("Yes");
    expect(grid.renderCell(cols[2]!, row)).toBe('{"lat":42.36,"lng":-71.06}');

    // Draw covering only form surface leaves grid falling back to text.
    grid.draw = { badge: { form: () => "FORM_ONLY" } } as ScreenDraw<string, DrawRenderer<any, unknown>>;
    expect(grid.renderCell(cols[0]!, row)).toBe("completed");

    // Draw on grid / cell overrides built-in checkbox and formats VO.
    grid.draw = {
      badge: { cell: (v) => `V2:${String(v)}` },
      checkbox: (v) => (v ? "ON" : "OFF"),
      mapPin: (v: { lat: number; lng: number }) => `${v.lat},${v.lng}`,
    };
    expect(grid.renderCell(cols[0]!, row)).toBe("V2:completed");
    expect(grid.renderCell(cols[1]!, row)).toBe("ON");
    expect(grid.renderCell(cols[2]!, row)).toBe("42.36,-71.06");

    // Keyboard row activation (Enter) + aria-sort + modified link click does not trigger open or rowClick.
    const clicked: unknown[] = [];
    grid.rowClick.subscribe((r) => clicked.push(r));
    grid.onRowKeyDown({ key: "Enter" }, row);
    expect(clicked).toEqual([row]);
    grid.sorting = [{ field: "status", order: "desc" }];
    expect(grid.ariaSortFor(cols[0]!)).toBe("descending");

    // Reference column batching + retry after failure + modified click guard via ScreensToken.
    let refCalls = 0;
    const refOpened: unknown[] = [];
    const refOpen = Object.assign((place: string, key?: unknown) => refOpened.push([place, key]), {
      href: (place: string, key?: unknown) => `#/${place}/${String(key)}`,
    });
    const refScreens = defineScreens({
      fetcher: (async <T,>(path: string): Promise<T> => {
        refCalls += 1;
        if (refCalls === 1) throw Object.assign(new Error("Boom"), { status: 500 });
        return [7, 8]
          .filter((id) => decodeURIComponent(path).includes(String(id)))
          .map((id) => ({ id, name: `Customer ${id}` })) as T;
      }) as EntityFetcher,
      open: refOpen as never,
    });
    const refInjector = Injector.create({
      providers: [
        { provide: CellRendererRegistry, useValue: new CellRendererRegistry() },
        { provide: ScreensToken, useValue: refScreens },
      ],
    });
    const refGrid = runInInjectionContext(refInjector, () => new EntityGridComponent());
    const refCol: EntityGridColumn = {
      id: "customerId",
      accessorKey: "customerId",
      header: "Customer",
      meta: {
        view: "hotlink",
        reference: { entity: "Customer", path: "/customers", pkField: "id", choice: [{ key: "name", field: "name", view: "text" }] },
      },
    };
    refGrid.columns = [refCol];
    refGrid.data = [{ id: 1, customerId: 7 }];
    await refGrid.syncReferences();
    expect(refCalls).toBe(1);
    expect(refGrid.renderCell(refCol, refGrid.data[0]!)).toBe("7"); // failed lookup fell back to raw id

    // Retry on next load succeeds and resolves name + link href; Ctrl+click does not call open.
    refGrid.data = [{ id: 1, customerId: 7 }, { id: 2, customerId: 8 }];
    await refGrid.syncReferences();
    const cell7 = refGrid.resolveCell(refCol, refGrid.data[0]!);
    expect(cell7.text).toBe("Customer 7");
    expect(cell7.href).toBe("#/Customer.view/7");
    refGrid.onLinkClick({ ctrlKey: true }, cell7);
    expect(refOpened).toEqual([]);
    refGrid.onLinkClick({ button: 0 }, cell7);
    expect(refOpened).toEqual([["Customer.view", 7]]);
  });
});
