import { describe, test, expect } from "bun:test";
import {
  browserAddress,
  collectionSegmentFor,
  encodeRecordKey,
  decodeRecordKey,
  isCompositeKey,
  memoryAddress,
  webOpen,
  opensPlace,
  scopeOpen,
  type OpensMap,
  type ResolvedPlace,
} from "../src/index.js";

describe("record keys", () => {
  test("single primitive keys encode and decode cleanly, including reserved characters", () => {
    expect(isCompositeKey(42)).toBe(false);
    expect(isCompositeKey("abc")).toBe(false);
    expect(encodeRecordKey(42)).toBe("42");
    expect(decodeRecordKey("42")).toBe("42");

    // A single string key containing `=` or `;` must not be misread as a composite key.
    const tricky = "a=b;c/d";
    const encoded = encodeRecordKey(tricky);
    expect(encoded).not.toContain("=");
    expect(encoded).not.toContain(";");
    expect(decodeRecordKey(encoded)).toBe(tricky);
  });

  test("composite keys encode in sorted field order and round-trip with multiple fields", () => {
    const key = { userId: 7, tenantId: "acme", tag: "a=b;c" };
    expect(isCompositeKey(key)).toBe(true);
    const encoded = encodeRecordKey(key);
    expect(encoded).toBe("tag=a%3Db%3Bc;tenantId=acme;userId=7");
    expect(decodeRecordKey(encoded)).toEqual({
      tag: "a=b;c",
      tenantId: "acme",
      userId: "7",
    });
  });

  test("empty composite key is refused", () => {
    expect(() => encodeRecordKey({})).toThrow();
  });
});

describe("collectionSegmentFor", () => {
  test("matches the cross-port REST collection naming rule", () => {
    expect(collectionSegmentFor("Author")).toBe("authors");
    expect(collectionSegmentFor("WorkOrder")).toBe("work_orders");
    expect(collectionSegmentFor("PostCategory")).toBe("post_categories");
    expect(collectionSegmentFor("Address")).toBe("addresses");
    expect(collectionSegmentFor("Day")).toBe("days");
    expect(collectionSegmentFor("HTTPServer")).toBe("http_servers");
    expect(collectionSegmentFor("Stats")).toBe("stats");
    expect(collectionSegmentFor("Settings")).toBe("settings");
    expect(collectionSegmentFor("Status")).toBe("statuses");
  });
});

describe("webOpen — places, addresses, filters, and presentation", () => {
  type AppPlace =
    | "today"
    | "importOrders"
    | "customerByEmail"
    | "WorkOrder.list"
    | "WorkOrder.view"
    | "WorkOrder.create"
    | "WorkOrder.update"
    | "WorkOrder.brief"
    | "WorkOrderLine.view"
    | "Member.list"
    | "HTTPServer.list"
    | "Stats.list";

  test("every place has an address and every address gives its place back", () => {
    const address = memoryAddress("/");
    const open = webOpen<AppPlace>({
      record: "page",
      create: "panel",
      address,
      places: [
        "today",
        "importOrders",
        "customerByEmail",
        "WorkOrder.list",
        "WorkOrder.view",
        "WorkOrder.create",
        "WorkOrder.update",
        "WorkOrder.brief",
        "WorkOrderLine.view",
        "Member.list",
        "HTTPServer.list",
        "Stats.list",
      ],
      paths: {
        today: "/",
        "Member.list": "/admin/people",
      },
    });

    expect(open.href("today")).toBe("/");
    expect(open.parse("/")).toMatchObject({ place: "today", kind: "page", presentation: "page" });

    expect(open.href("importOrders")).toBe("/p/importOrders");
    expect(open.parse("/p/importOrders")).toMatchObject({ place: "importOrders", kind: "page" });

    expect(open.href("customerByEmail", "ada@example.com")).toBe("/p/customerByEmail/ada%40example.com");
    expect(open.parse("/p/customerByEmail/ada%40example.com")).toMatchObject({
      place: "customerByEmail",
      kind: "page",
      key: "ada@example.com",
    });

    expect(open.href("WorkOrder.list")).toBe("/work_orders");
    expect(open.parse("/work_orders")).toMatchObject({ place: "WorkOrder.list", kind: "list" });

    expect(open.href("WorkOrder.create")).toBe("/work_orders/new");
    expect(open.parse("/work_orders/new")).toMatchObject({
      place: "WorkOrder.create",
      kind: "create",
      presentation: "panel",
    });

    expect(open.href("WorkOrder.view", 17)).toBe("/work_orders/17");
    expect(open.parse("/work_orders/17")).toMatchObject({
      place: "WorkOrder.view",
      kind: "record",
      presentation: "page",
      key: "17",
    });

    expect(open.href("WorkOrder.update", 17)).toBe("/work_orders/17/edit");
    expect(open.parse("/work_orders/17/edit")).toMatchObject({
      place: "WorkOrder.update",
      kind: "update",
      key: "17",
    });

    // Multi-field composite key round-trip through an address.
    const composite = { workOrderId: 17, lineNo: 3 };
    const lineHref = open.href("WorkOrderLine.view", composite);
    expect(lineHref).toBe("/work_order_lines/lineNo=3;workOrderId=17");
    expect(open.parse(lineHref)).toMatchObject({
      place: "WorkOrderLine.view",
      kind: "record",
      key: { lineNo: "3", workOrderId: "17" },
    });

    // Extra screen group on an object does not collide with record keys.
    expect(open.href("WorkOrder.brief")).toBe("/work_orders/~brief");
    expect(open.parse("/work_orders/~brief")).toMatchObject({ place: "WorkOrder.brief", kind: "list" });

    // Custom path override for a derived list.
    expect(open.href("Member.list")).toBe("/admin/people");
    expect(open.parse("/admin/people")).toMatchObject({ place: "Member.list", kind: "list" });

    // Irregular object names round-trip accurately via `places`.
    expect(open.href("HTTPServer.list")).toBe("/http_servers");
    expect(open.parse("/http_servers")).toMatchObject({ place: "HTTPServer.list", kind: "list" });
    expect(open.href("Stats.list")).toBe("/stats");
    expect(open.parse("/stats")).toMatchObject({ place: "Stats.list", kind: "list" });
  });

  test("path overrides give back the place that built the address", () => {
    type Overridden =
      | "Member.list"
      | "Member.view"
      | "Member.create"
      | "WorkOrder.list"
      | "WorkOrder.view"
      | "WorkOrder.create"
      | "WorkOrder.update"
      | "customerByEmail";
    const open = webOpen<Overridden>({
      address: memoryAddress("/"),
      paths: {
        "Member.list": "/admin/people",
        "Member.view": "/admin/people/:id",
        "Member.create": "/admin/people/add",
        "WorkOrder.list": "/work_orders",
        "WorkOrder.update": "/orders/:key/edit",
        customerByEmail: "/lookup",
      },
    });
    const roundTrips: ReadonlyArray<readonly [Overridden, number | string | undefined]> = [
      ["Member.list", undefined],
      ["Member.view", 42],
      ["Member.create", undefined],
      ["WorkOrder.list", undefined],
      ["WorkOrder.view", 42],
      ["WorkOrder.create", undefined],
      ["WorkOrder.update", 42],
      ["customerByEmail", "ada@example.com"],
    ];
    for (const [place, key] of roundTrips) {
      const parsed = open.parse(open.href(place, key));
      expect(parsed?.place).toBe(place);
      expect(parsed?.key).toBe(key === undefined ? undefined : String(key));
    }
    expect(open.href("WorkOrder.update", 42)).toBe("/orders/42/edit");

    const sameAsDerived = webOpen<Overridden>({
      address: memoryAddress("/"),
      paths: { "Member.view": "/members/:id" },
    });
    expect(sameAsDerived.parse(sameAsDerived.href("Member.create"))?.place).toBe("Member.create");
    expect(sameAsDerived.parse(sameAsDerived.href("Member.view", 7))?.place).toBe("Member.view");
  });

  test("browser address subscribers hear push, replace and Back/Forward", () => {
    const location = { pathname: "/", search: "", hash: "" };
    const popstate = new Set<() => void>();
    const go = (_state: unknown, _title: string, url: string): void => {
      const h = url.indexOf("#");
      const hash = h === -1 ? "" : url.slice(h);
      const base = h === -1 ? url : url.slice(0, h);
      const [pathname, query] = base.split("?");
      location.pathname = pathname!;
      location.search = query ? `?${query}` : "";
      location.hash = hash;
    };
    const previous = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      location,
      history: { pushState: go, replaceState: go },
      addEventListener: (_type: string, fn: () => void) => popstate.add(fn),
      removeEventListener: (_type: string, fn: () => void) => popstate.delete(fn),
    };
    try {
      const seen: string[] = [];
      const unsubscribe = browserAddress().subscribe!((a) => seen.push(a));
      const other = browserAddress();
      other.push("/a");
      other.replace("/b?x=1");
      for (const fn of popstate) fn();
      unsubscribe();
      other.push("/c");
      expect(seen).toEqual(["/a", "/b?x=1", "/b?x=1"]);
      expect(popstate.size).toBe(0);
    } finally {
      (globalThis as { window?: unknown }).window = previous;
    }
  });

  test("list filters travel in the address in the list request's own bracketed form", () => {
    const open = webOpen<AppPlace>({ address: memoryAddress("/") });
    const url = open.href("WorkOrder.list", undefined, {
      filter: {
        status: "open",
        estimatedHours: { gte: 2 },
        sort: "dueOn:desc",
        search: "pump",
      },
    });
    expect(url).not.toMatch(/[[\]]/); // RFC 3986 encoded brackets
    expect(decodeURIComponent(url)).toContain("filter[status]=open");
    expect(decodeURIComponent(url)).toContain("filter[estimatedHours][gte]=2");
    expect(decodeURIComponent(url)).toContain("sort=dueOn:desc");
    expect(decodeURIComponent(url)).toContain("search=pump");

    const parsed = open.parse(url);
    expect(parsed).toMatchObject({
      place: "WorkOrder.list",
      kind: "list",
      filter: {
        status: "open",
        estimatedHours: { gte: "2" },
        sort: "dueOn:desc",
        search: "pump",
      },
    });
  });

  test("open.current reads the same place, key and filter with a hash after the path", () => {
    const hashed = webOpen<AppPlace>({ address: memoryAddress("/work_orders/42#top") });
    const plain = webOpen<AppPlace>({ address: memoryAddress("/work_orders/42") });
    expect(hashed.current()).toEqual(plain.current());
    expect(hashed.current()).toMatchObject({ place: "WorkOrder.view", kind: "record", key: "42" });
  });

  test("open.current reads the same place, key and filter with a hash after the query", () => {
    const hashed = webOpen<AppPlace>({ address: memoryAddress("/work_orders/42?filter[status]=open#top") });
    const plain = webOpen<AppPlace>({ address: memoryAddress("/work_orders/42?filter[status]=open") });
    expect(hashed.current()).toEqual(plain.current());
    expect(hashed.current()).toMatchObject({
      place: "WorkOrder.view",
      kind: "record",
      key: "42",
      filter: { status: "open" },
    });
  });

  test("webOpen preserves declared filter fields that share a list-option name", () => {
    const open = webOpen<AppPlace>({
      address: memoryAddress("/"),
      filterFields: { WorkOrder: ["search", "withCount", "format"] },
    });
    const url = open.href("WorkOrder.list", undefined, {
      filter: { search: "exact", withCount: true, format: "pdf" },
    });
    const dec = decodeURIComponent(url);
    expect(dec).toContain("filter[search]=exact");
    expect(dec).toContain("filter[withCount]=true");
    expect(dec).toContain("filter[format]=pdf");
  });

  test("open pushes or replaces history and notifies onPanel when presentation is panel", () => {
    const address = memoryAddress("/");
    const panels: ResolvedPlace<AppPlace>[] = [];
    const open = webOpen<AppPlace>({
      record: "panel",
      create: "panel",
      address,
      onPanel: (target) => panels.push(target),
    });

    open("WorkOrder.list");
    expect(address.current()).toBe("/work_orders");
    expect(address.history).toEqual(["/", "/work_orders"]);
    expect(panels).toHaveLength(0);

    open("WorkOrder.create", undefined, { customerId: 5 });
    expect(address.current()).toBe("/work_orders/new?customerId=5");
    expect(panels).toHaveLength(1);
    expect(panels[0]).toMatchObject({
      place: "WorkOrder.create",
      presentation: "panel",
      values: { customerId: 5 },
    });

    // Replace history entry (after a successful action).
    open("WorkOrder.view", 99, { replace: true });
    expect(address.history).toEqual(["/", "/work_orders", "/work_orders/99"]);
    expect(open.current()).toMatchObject({ place: "WorkOrder.view", key: "99", presentation: "panel" });
  });

  test("scopeOpen returns the underlying open function narrowed to declared targets", () => {
    type AppOpens = { today: "WorkOrder.list" | "importOrders" } & OpensMap<AppPlace>;
    const address = memoryAddress("/");
    const open = webOpen<AppPlace>({ address });
    const scoped = scopeOpen<AppPlace, AppOpens, "today">(open, "today");
    scoped("WorkOrder.list");
    expect(address.current()).toBe("/work_orders");
    expect(scoped.href("importOrders")).toBe("/p/importOrders");
  });
});

describe("the places an application has", () => {
  test("every place is taken to exist until the application says it named them all", () => {
    const places = ["Course.list", "Course.view"];
    expect(opensPlace(undefined, "Course.list")).toBe(false);
    expect(opensPlace(webOpen({ address: memoryAddress(), places }), "Course.create")).toBe(true);
    const open = webOpen<string>({ address: memoryAddress(), places, paths: { today: "/" }, onlyPlaces: true });
    expect(["Course.list", "today", "Course.create"].map((p) => opensPlace(open, p))).toEqual([true, true, false]);
  });
});
