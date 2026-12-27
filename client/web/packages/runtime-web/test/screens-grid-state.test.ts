import { describe, test, expect } from "bun:test";
import {
  GRID_STATE_VERSION,
  createGridState,
  normalizeGridState,
  gridFiltersToListFilter,
  gridStateToListQuery,
  serializeGridStateQuery,
  parseGridStateQuery,
  addressState,
  browserAddress,
  localStorageState,
  memoryAddress,
  type StorageLike,
} from "../src/index.js";

function memoryStorage(): StorageLike & { raw: Map<string, string> } {
  const raw = new Map<string, string>();
  return {
    raw,
    getItem: (k) => raw.get(k) ?? null,
    setItem: (k, v) => { raw.set(k, v); },
    removeItem: (k) => { raw.delete(k); },
  };
}

describe("GridState", () => {
  test("createGridState supplies defaults and gridStateToListQuery matches the list API contract", () => {
    const state = createGridState({
      sort: [{ field: "dueOn", order: "desc" }, { field: "title", order: "asc" }],
      filters: { status: "open", estimatedHours: { gte: 2 } },
      search: "valve",
      page: 3,
      pageSize: 25,
      hiddenColumns: ["notes"],
      columnOrder: ["title", "status", "dueOn"],
      selection: [10, { tenantId: "a", id: 20 }],
    });

    expect(state.version).toBe(GRID_STATE_VERSION);
    expect(gridStateToListQuery(state)).toEqual({
      status: "open",
      estimatedHours: { gte: 2 },
      sort: "dueOn:desc,title:asc",
      search: "valve",
      limit: 25,
      offset: 50,
    });

    const cursorState = createGridState({ cursor: "eyJpZCI6NDJ9", pageSize: 25 });
    expect(gridStateToListQuery(cursorState)).toEqual({
      limit: 25,
      after: "eyJpZCI6NDJ9",
    });
  });

  test("addressState serializes filters in list-request form and preserves unrelated params", () => {
    const address = memoryAddress("/work_orders?tab=mine");
    const adapter = addressState({ address });

    const state = createGridState({
      sort: [{ field: "dueOn", order: "desc" }, { field: "priority", order: "asc" }],
      filters: { status: "open", or: [{ priority: "urgent" }, { customerId: 3 }] },
      search: "pump",
      page: 2,
      pageSize: 50,
      hiddenColumns: ["notes", "estimatedHours"],
      columnOrder: ["title", "status", "priority", "dueOn"],
      selection: [1, 2],
    });

    adapter.write("WorkOrder.list", state);
    const current = address.current();
    expect(current.startsWith("/work_orders?")).toBe(true);
    expect(current).not.toMatch(/[[\]]/);
    expect(decodeURIComponent(current)).toContain("tab=mine");
    expect(decodeURIComponent(current)).toContain("WorkOrder.list.filter[status]=open");
    expect(decodeURIComponent(current)).toContain("WorkOrder.list.filter[or][0][priority]=urgent");
    expect(decodeURIComponent(current)).toContain("WorkOrder.list.sort=dueOn:desc,priority:asc");

    const restored = adapter.read("WorkOrder.list");
    expect(restored).toEqual(createGridState({
      sort: [{ field: "dueOn", order: "desc" }, { field: "priority", order: "asc" }],
      filters: { status: "open", or: [{ priority: "urgent" }, { customerId: "3" }] },
      search: "pump",
      page: 2,
      pageSize: 50,
      hiddenColumns: ["notes", "estimatedHours"],
      columnOrder: ["title", "status", "priority", "dueOn"],
      selection: [],
    }));

    adapter.clear?.("WorkOrder.list");
    expect(address.current()).toBe("/work_orders?tab=mine");
    expect(adapter.read("WorkOrder.list")).toBeUndefined();
  });

  test("addressState keeps two lists on one page apart, and touches nothing else", () => {
    const address = memoryAddress("/today?sort=name&q=a%2Cb&Customer.list.tab=2");
    const adapter = addressState({ address });
    const orders = createGridState({ sort: [{ field: "dueOn", order: "desc" }], filters: { status: "open" }, page: 3 });
    const customers = createGridState({ filters: { status: "vip" }, search: "R&D 50%" });
    adapter.write("WorkOrder.list", orders);
    expect(adapter.read("Customer.list")).toBeUndefined();
    adapter.write("Customer.list", customers);
    expect(adapter.read("WorkOrder.list")).toEqual(orders);
    expect(adapter.read("Customer.list")).toEqual(customers);
    adapter.clear?.("WorkOrder.list");
    expect(adapter.read("WorkOrder.list")).toBeUndefined();
    expect(adapter.read("Customer.list")).toEqual(customers);
    // The page's own parameters stay byte for byte, also one named like a list's.
    expect(address.current()).toStartWith("/today?sort=name&q=a%2Cb&Customer.list.tab=2&");
  });

  test("addressState keeps a hash screen address: list params join the query before the #, the hash stays at the end", () => {
    const address = memoryAddress("/?tab=mine#/authors");
    const adapter = addressState({ address });
    const state = createGridState({
      sort: [{ field: "dueOn", order: "desc" }],
      filters: { status: "open" },
      page: 2,
      pageSize: 25,
    });

    adapter.write("WorkOrder.list", state);
    const current = address.current();
    // The screen address stays at the very end, byte for byte.
    expect(current.endsWith("#/authors")).toBe(true);
    // The list's own parameters travel in the query, before the #, after the page's own params.
    const q = current.indexOf("?");
    const h = current.indexOf("#");
    expect(q).toBeGreaterThan(-1);
    expect(h).toBeGreaterThan(q);
    const query = current.slice(q + 1, h);
    expect(query.startsWith("tab=mine&")).toBe(true);
    const dec = decodeURIComponent(query);
    expect(dec).toContain("WorkOrder.list.sort=dueOn:desc");
    expect(dec).toContain("WorkOrder.list.filter[status]=open");
    expect(dec).toContain("WorkOrder.list.limit=25");
    expect(dec).toContain("WorkOrder.list.page=2");

    // A reload reads the same state back.
    expect(adapter.read("WorkOrder.list")).toEqual(state);

    // Clearing the list keeps the screen address too.
    adapter.clear?.("WorkOrder.list");
    expect(address.current()).toBe("/?tab=mine#/authors");
    expect(adapter.read("WorkOrder.list")).toBeUndefined();
  });

  test("addressState leaves a ? inside the hash alone", () => {
    const address = memoryAddress("/#/authors?x=1");
    const adapter = addressState({ address });
    const state = createGridState({ sort: [{ field: "dueOn", order: "desc" }] });

    adapter.write("WorkOrder.list", state);
    const current = address.current();
    // The hash is kept byte for byte, its ? and all, at the end of the address.
    expect(current.endsWith("#/authors?x=1")).toBe(true);
    // The list's parameters went into the query before the #, and the hash's ? is not a query.
    const beforeHash = current.slice(0, current.indexOf("#"));
    expect(beforeHash.startsWith("/?WorkOrder.list.")).toBe(true);
    expect(beforeHash).not.toContain("x=1");
    expect(adapter.read("WorkOrder.list")).toEqual(state);

    adapter.clear?.("WorkOrder.list");
    expect(address.current()).toBe("/#/authors?x=1");
  });

  test("browserAddress reports the hash, so a grid write keeps the screen and a reload reads it back", () => {
    // A stand-in location + history that model a browser: a URL without a "#" clears the fragment,
    // exactly as history.replaceState does.
    const location = { pathname: "/", search: "", hash: "" };
    const applyUrl = (_state: unknown, _title: string, url: string): void => {
      const h = url.indexOf("#");
      const hash = h === -1 ? "" : url.slice(h);
      const base = h === -1 ? url : url.slice(0, h);
      const q = base.indexOf("?");
      location.pathname = q === -1 ? base : base.slice(0, q);
      location.search = q === -1 ? "" : base.slice(q);
      location.hash = hash;
    };
    const previous = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      location,
      history: { pushState: applyUrl, replaceState: applyUrl },
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    try {
      applyUrl(null, "", "/?tab=mine#/authors"); // the app lands on its hash screen
      const state = createGridState({ sort: [{ field: "dueOn", order: "desc" }], filters: { status: "open" } });
      addressState().write("WorkOrder.list", state); // the default browserAddress, default mode "replace"

      expect(location.hash).toBe("#/authors");
      expect(location.pathname).toBe("/");
      expect(location.search.startsWith("?tab=mine&WorkOrder.list.")).toBe(true);
      expect(decodeURIComponent(location.search)).toContain("WorkOrder.list.filter[status]=open");

      // A reload: a fresh adapter over the same location reads the same list state.
      expect(addressState().read("WorkOrder.list")).toEqual(state);
    } finally {
      (globalThis as { window?: unknown }).window = previous;
    }
  });

  test("a column's own alternatives become alternatives over whole filters", () => {
    const outside = { or: [{ lt: "10:30:00" }, { gte: "10:31:00" }] };
    expect(gridFiltersToListFilter({ status: "open", startsAt: outside })).toEqual({
      status: "open",
      or: [{ startsAt: { lt: "10:30:00" } }, { startsAt: { gte: "10:31:00" } }],
    });
    const own = [{ status: "open" }, { customerId: 3 }];
    expect(gridFiltersToListFilter({ or: own, startsAt: outside, endsAt: outside })).toEqual({
      and: [
        { or: own },
        { or: [{ startsAt: { lt: "10:30:00" } }, { startsAt: { gte: "10:31:00" } }] },
        { or: [{ endsAt: { lt: "10:30:00" } }, { endsAt: { gte: "10:31:00" } }] },
      ],
    });
  });

  test("serializeGridStateQuery / parseGridStateQuery round-trip cursor markers and offset queries", () => {
    const qs = serializeGridStateQuery(createGridState({ cursor: "abc123", pageSize: 20 }));
    expect(qs).toContain("after=abc123");
    expect(qs).toContain("limit=20");
    expect(parseGridStateQuery(qs)).toMatchObject({ cursor: "abc123", pageSize: 20 });

    // An external link using raw `offset` + `limit` also parses cleanly into `page`.
    expect(parseGridStateQuery("limit=25&offset=50&sort=title")).toMatchObject({
      page: 3,
      pageSize: 25,
      sort: [{ field: "title", order: "asc" }],
    });
  });

  test("serializeGridStateQuery preserves declared filter fields named search, withCount, format, or after", () => {
    const query = serializeGridStateQuery(createGridState({
      filters: { search: "exact", withCount: true, format: "pdf", after: "2026-01-01" },
      search: "global-term",
    }));
    const dec = decodeURIComponent(query);
    expect(dec).toContain("search=global-term");
    expect(dec).toContain("filter[search]=exact");
    expect(dec).toContain("filter[withCount]=true");
    expect(dec).toContain("filter[format]=pdf");
    expect(dec).toContain("filter[after]=2026-01-01");
  });

  test("localStorageState persists and always reads older, partial, or future-extended states", () => {
    const store = memoryStorage();
    const adapter = localStorageState({ storage: store });

    const saved = createGridState({
      sort: [{ field: "title", order: "asc" }],
      filters: { status: "open" },
      search: "brake",
      page: 2,
      pageSize: 25,
      hiddenColumns: ["notes"],
      columnOrder: ["title", "status"],
      selection: [4, { workOrderId: 4, lineNo: 1 }],
    });
    adapter.write("WorkOrder.list", saved);
    expect(adapter.read("WorkOrder.list")).toEqual(saved);

    // 1. Older minimal snapshot with no version and missing fields.
    store.setItem("metaobjects.grid.oldMinimal", JSON.stringify({ sort: [{ field: "name", order: "desc" }] }));
    expect(adapter.read("oldMinimal")).toEqual(createGridState({
      sort: [{ field: "name", order: "desc" }],
    }));

    // 2. Legacy v0 UiGridState snapshot (`sorting`, `pagination`, `columnFilters`).
    store.setItem("metaobjects.grid.v0Legacy", JSON.stringify({
      sorting: [{ id: "dueOn", desc: true }],
      pagination: { pageIndex: 2, pageSize: 50 },
      columnFilters: [{ id: "status", value: "open" }],
    }));
    expect(adapter.read("v0Legacy")).toEqual(createGridState({
      sort: [{ field: "dueOn", order: "desc" }],
      filters: { status: "open" },
      page: 3,
      pageSize: 50,
    }));

    // 3. Future snapshot carrying optional saved-view / pinned / resized column fields.
    store.setItem("metaobjects.grid.future", JSON.stringify({
      version: 2,
      sort: [{ field: "title", order: "asc" }],
      filters: {},
      hiddenColumns: ["notes"],
      columnOrder: ["title"],
      selection: [],
      viewName: "Urgent queue",
      pinnedColumns: { left: ["title"] },
      columnWidths: { title: 280 },
    }));
    expect(adapter.read("future")).toEqual(createGridState({
      sort: [{ field: "title", order: "asc" }],
      hiddenColumns: ["notes"],
      columnOrder: ["title"],
    }));

    // 4. Corrupt JSON does not throw.
    store.setItem("metaobjects.grid.corrupt", "{not-json");
    expect(adapter.read("corrupt")).toBeUndefined();
    expect(normalizeGridState(null)).toBeUndefined();
    expect(normalizeGridState("oops")).toBeUndefined();
  });
});
