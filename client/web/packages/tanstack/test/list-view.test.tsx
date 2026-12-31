import "./setup.js";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ColumnDef } from "@tanstack/react-table";
import {
  addressState,
  createGridState,
  defineScreens,
  memoryAddress,
  type EntityFetcher,
  type ScreensConfig,
} from "@metaobjectsdev/runtime-web";
import { EntityListView, type EntityListViewProps, type ListActionFormProps, type ListSpec } from "../src/list-view.js";

afterEach(() => { cleanup(); });

type Row = { id: number; name: string; status: string; cents: number; site: string };
const ROWS: Row[] = Array.from({ length: 12 }, (_, i) => ({
  id: i + 1,
  name: `Order ${i + 1}`,
  status: i % 2 === 0 ? "OPEN" : "PAID",
  cents: (i + 1) * 100,
  site: "/help/orders",
}));

const columns: ColumnDef<Row>[] = [
  { id: "id.link", accessorKey: "id", header: "Id", meta: { view: "hotlink", link: { place: "Order.view", key: "id" }, sortable: true } },
  { id: "name", accessorKey: "name", header: "Name", meta: { view: "text", sortable: true, filter: { field: "name", kind: "text", ops: ["eq", "ne", "in", "like", "isNull"] } } },
  { id: "status", accessorKey: "status", header: "Status", meta: { view: "text", renderer: "badge", sortable: true, filter: { field: "status", kind: "choice", ops: ["eq", "ne", "in", "isNull"], options: [{ value: "OPEN", label: "Open" }, { value: "PAID", label: "Paid" }] } } },
  { id: "site", accessorKey: "site", header: "Site", meta: { view: "hotlink", sortable: false } },
];

const spec: ListSpec = {
  object: "Order",
  path: "/orders",
  keyFields: ["id"],
  pageSize: 5,
  filterable: true,
  create: { place: "Order.create", permission: "order.create" },
  view: { place: "Order.view", permission: "order.view" },
  actions: [
    { name: "refund", word: "Order.refund", on: "row", method: "POST", path: "/orders/:key/refund", confirm: true, permission: "order.refund", when: { field: "status", in: ["PAID"] } },
    { name: "recount", word: "Order.recount", on: "list", method: "POST", path: "/orders/recount", showResult: true },
    { name: "archive", word: "Order.archive", on: "selection", method: "POST", path: "/orders/archive", keysField: "ids" },
  ],
};

interface Call { path: string; method: string; accept?: string; body?: unknown }

/** What the page handed to the browser to save. */
let saved: { name: string; text: Promise<string> }[] = [];
const urls = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
beforeEach(() => {
  saved = [];
  let blob: Blob | undefined;
  URL.createObjectURL = (b) => { blob = b as Blob; return "blob:saved"; };
  URL.revokeObjectURL = () => {};
  document.onclick = (e) => {
    const link = e.target as HTMLAnchorElement;
    if (link.tagName !== "A" || !link.href.startsWith("blob:")) return;
    e.preventDefault();
    saved.push({ name: link.download, text: blob!.text() });
  };
});
afterEach(() => {
  URL.createObjectURL = urls.create;
  URL.revokeObjectURL = urls.revoke;
  document.onclick = null;
});

function setup(opts: {
  screens?: Partial<ScreensConfig<any>>;
  props?: Partial<EntityListViewProps<Row>>;
  answer?: (call: Call) => unknown;
} = {}) {
  const calls: Call[] = [];
  const opened: unknown[][] = [];
  const fetcher = (async (path: string, init?: RequestInit) => {
    const call = {
      path: decodeURIComponent(path),
      method: init?.method ?? "GET",
      ...(new Headers(init?.headers).has("accept") ? { accept: new Headers(init?.headers).get("accept")! } : {}),
      ...(init?.body !== undefined ? { body: JSON.parse(String(init.body)) } : {}),
    };
    calls.push(call);
    const own = opts.answer?.(call);
    if (own !== undefined) return own;
    if (call.method !== "GET") return {};
    const limit = Number(/limit=(\d+)/.exec(call.path)?.[1] ?? 25);
    if (call.path.includes("withNext")) {
      const after = Number(/after=(\d+)/.exec(call.path)?.[1] ?? 0);
      const rows = ROWS.slice(after, after + limit);
      return { rows, ...(after + limit < ROWS.length ? { next: String(after + limit) } : {}) };
    }
    const offset = Number(/offset=(\d+)/.exec(call.path)?.[1] ?? 0);
    const rows = ROWS.slice(offset, offset + limit);
    return call.path.includes("withMore") ? { rows, more: offset + limit < ROWS.length } : { rows, total: ROWS.length };
  }) as EntityFetcher;
  const open = Object.assign((...args: unknown[]) => { opened.push(args); }, {
    href: (place: string, key?: unknown) => `#/${place}/${String(key ?? "")}`,
  });
  const screens = defineScreens({ fetcher, open: open as never, ...opts.screens } as never) as ScreensConfig<any>;
  const element = (props: Partial<EntityListViewProps<Row>> = {}) => (
    <EntityListView<Row> spec={spec} group="list" baseColumns={columns} screens={screens} {...opts.props} {...props} />
  );
  const view = render(element());
  const last = () => calls.filter((c) => c.method === "GET").at(-1)!.path;
  return { calls, opened, view, last, element };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const ready = () => screen.findByText("Order 1");

describe("a whole list: finding rows", () => {
  test("a column filter is sent with the operator of its type, back on page one", async () => {
    const { last } = setup();
    await ready();
    fireEvent.click(button("Next"));
    await waitFor(() => expect(last()).toContain("offset=5"));
    fireEvent.click(button("Filters"));
    fireEvent.change(screen.getByLabelText("Status filter rule"), { target: { value: "eq" } });
    fireEvent.change(screen.getByLabelText("Status filter value"), { target: { value: "PAID" } });
    await waitFor(() => expect(last()).toContain("filter[status][eq]=PAID"));
    expect(last()).toContain("offset=0");
    fireEvent.click(button("Clear filters"));
    await waitFor(() => expect(last()).not.toContain("filter["));
  });

  test("a column filter is added to the list's own filter, not put in its place", async () => {
    const { last } = setup({ props: { filter: { status: "OPEN" } } });
    await ready();
    fireEvent.click(button("Filters"));
    fireEvent.change(screen.getByLabelText("Status filter value"), { target: { value: "PAID" } });
    await waitFor(() => expect(last()).toContain("PAID"));
    expect(last()).toContain("OPEN");
  });

  test("search is sent once, after a pause", async () => {
    const { calls, last } = setup();
    await ready();
    const before = calls.length;
    const box = screen.getByRole("searchbox");
    for (const value of ["o", "or", "ord"]) fireEvent.change(box, { target: { value } });
    await waitFor(() => expect(last()).toContain("search=ord"));
    expect(calls.length).toBe(before + 1);
  });

  test("several columns sort, up to three, in the order chosen", async () => {
    const { last } = setup();
    await ready();
    fireEvent.click(button(/^Status/));
    await waitFor(() => expect(last()).toContain("sort=status:asc"));
    fireEvent.click(button(/^Name/), { shiftKey: true });
    await waitFor(() => expect(last()).toContain("sort=status:asc,name:asc"));
    expect(screen.getByRole("columnheader", { name: /Status/ }).getAttribute("aria-sort")).toBe("ascending");
  });

  test("the declared text sort case goes with each text key and no other, in the CSV file too", async () => {
    const { last } = setup({
      props: {
        spec: {
          ...spec,
          defaultSort: { field: "name", order: "desc" },
          textSort: { case: "insensitive", fields: ["name", "status"] },
        },
        exports: ["csv"],
      },
      answer: (call) => (call.path.includes("format=csv") ? "id\r\n" : undefined),
    });
    await ready();
    expect(last()).toMatch(/sort=name:desc:insensitive(&|$)/);
    fireEvent.click(button(/^Id/));
    await waitFor(() => expect(last()).toMatch(/sort=id:desc(&|$)/));
    fireEvent.click(button(/^Status/), { shiftKey: true });
    await waitFor(() => expect(last()).toMatch(/sort=id:desc,status:asc:insensitive(&|$)/));
    fireEvent.click(button("Download CSV"));
    await waitFor(() => expect(last()).toContain("format=csv"));
    expect(last()).toContain("sort=id:desc,status:asc:insensitive");
  });
});

describe("a whole list: paging", () => {
  test("with a count: first, last, jump and page size", async () => {
    const { last } = setup();
    await ready();
    fireEvent.click(button("Last"));
    await waitFor(() => expect(last()).toContain("offset=10"));
    await waitFor(() => expect(button("Next").getAttribute("aria-disabled")).toBe("true"));
    const jump = screen.getByLabelText("Go to page");
    fireEvent.change(jump, { target: { value: "2" } });
    fireEvent.keyDown(jump, { key: "Enter" });
    fireEvent.blur(jump);
    await waitFor(() => expect(last()).toContain("offset=5"));
    fireEvent.click(button("First"));
    await waitFor(() => expect(last()).toContain("offset=0"));
    fireEvent.change(screen.getByLabelText("Rows per page"), { target: { value: "10" } });
    await waitFor(() => expect(last()).toContain("limit=10"));
  });

  test("no page is larger than the server's row cap, whatever was chosen or kept", async () => {
    const { last } = setup({
      props: {
        spec: { ...spec, maxLimit: 8 },
        gridState: { read: () => createGridState({ pageSize: 50 }), write: () => {} },
      },
      screens: { grid: { pageSizes: [5, 8, 50] } },
    });
    await ready();
    expect(last()).toContain("limit=8");
    const sizes = within(screen.getByLabelText("Rows per page")).getAllByRole("option");
    expect(sizes.map((o) => o.textContent)).toEqual(["5", "8"]);
  });

  test("without a count: no last page and no jump", async () => {
    const { last } = setup({ screens: { grid: { paging: "more" } } });
    await ready();
    expect(last()).toContain("withMore=1");
    expect(last()).not.toContain("withCount");
    expect(screen.queryByRole("button", { name: "Last" })).toBeNull();
    expect(screen.queryByLabelText("Go to page")).toBeNull();
    fireEvent.click(button("Next"));
    await waitFor(() => expect(last()).toContain("offset=5"));
  });

  test("by cursor, over the screens file's way for one list", async () => {
    const { last } = setup({ screens: { grid: { paging: "more" } }, props: { paging: "cursor" } });
    await ready();
    expect(last()).toContain("withNext=1");
    expect(last()).not.toContain("offset");
    fireEvent.click(button("Next"));
    await waitFor(() => expect(last()).toContain("after=5"));
    await screen.findByText("Order 6");
    fireEvent.click(button("Prev"));
    await waitFor(() => expect(last()).not.toContain("after="));
  });
});

describe("a whole list: actions", () => {
  test("only actions that a group names stand on a row; 'all' puts every allowed one there", async () => {
    setup();
    await ready();
    expect(screen.queryByRole("button", { name: "Refund" })).toBeNull();
    cleanup();
    setup({ screens: { grid: { rowActions: "all" } } });
    await ready();
    // Rows 2 and 4 of the first page are PAID.
    expect(screen.getAllByRole("button", { name: "Refund" })).toHaveLength(2);
    cleanup();
    setup({ screens: { grid: { rowActions: "all" }, can: (p: string) => p !== "order.refund" } });
    await ready();
    expect(screen.queryByRole("button", { name: "Refund" })).toBeNull();
  });

  test("a group that names an action offers exactly those", async () => {
    setup({ props: { spec: { ...spec, groupActions: { list: ["refund"] } } } });
    await ready();
    expect(screen.getAllByRole("button", { name: "Refund" })).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "New" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Recount" })).toBeNull();
  });

  test("a row action asks, runs on the row's key, says so and reads the list again", async () => {
    const done: unknown[] = [];
    const { calls, opened } = setup({
      screens: { grid: { rowActions: "all" }, words: { "Order.refund.confirm": (r: Row) => `Refund ${r.name}?` } as never },
      props: { onDone: (name, result) => { done.push([name, result]); } },
      answer: (c) => (c.method === "POST" ? { id: 2 } : undefined),
    });
    await ready();
    fireEvent.click(screen.getAllByRole("button", { name: "Refund" })[0]!);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Refund Order 2?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Refund" }));
    await waitFor(() => expect(done).toEqual([["refund", { id: 2 }]]));
    const post = calls.findIndex((c) => c.method === "POST");
    expect(calls[post]!.path).toBe("/orders/2/refund");
    await waitFor(() => expect(calls.length).toBeGreaterThan(post + 1));
    expect(screen.getByText("Refund: done.")).toBeDefined();
    expect(opened).toEqual([]);
  });

  test("the focus stays on a row's button through a redraw, its form and a refusal", async () => {
    const Form = () => <input aria-label="Reason" />;
    setup({
      screens: { grid: { rowActions: "all" } },
      props: {
        spec: { ...spec, actions: [...spec.actions!, { name: "explain", word: "Order.explain", on: "row", method: "POST", path: "/orders/:key/explain", keyField: "id", form: Form }] },
      },
      answer: (c) => {
        if (c.method === "POST") throw Object.assign(new Error("HTTP 409"), { status: 409, body: { error: "too_late" } });
        return undefined;
      },
    });
    await ready();
    const explain = screen.getAllByRole("button", { name: "Explain" })[0]!;
    explain.focus();
    fireEvent.click(explain);
    const reason = await screen.findByLabelText("Reason");
    expect(document.activeElement).toBe(reason);
    fireEvent.keyDown(reason, { key: "Escape" });
    await waitFor(() => expect(screen.queryByLabelText("Reason")).toBeNull());
    expect(document.activeElement).toBe(explain);

    const refund = screen.getAllByRole("button", { name: "Refund" })[0]!;
    refund.focus();
    fireEvent.click(refund);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Refund" }));
    await screen.findByRole("alert");
    expect(document.activeElement).toBe(refund);
  });

  test("a refusal belongs to its record, not to the place of the row", async () => {
    setup({
      screens: { grid: { rowActions: "all" } },
      answer: (c) => {
        if (c.method === "POST") throw Object.assign(new Error("HTTP 409"), { status: 409, body: { error: "too_late" } });
        return undefined;
      },
    });
    await ready();
    // Orders 4 and 8 stand in different rows; page two's order 7 row offers nothing, so compare by text.
    fireEvent.click(screen.getAllByRole("button", { name: "Refund" })[1]!);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Refund" }));
    await screen.findByRole("alert");
    // A 409 makes the list read again; it pages once that is done.
    await waitFor(() => expect(screen.getByRole("region").getAttribute("data-state")).toBe("ready"));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Order 9");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Order 12");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("after a 409 the list reads again, and the refusal stays in its row though the button is gone", async () => {
    let refunded = false;
    const rows = (): object[] => [1, 2].map((id) => ({ id, name: `Order ${id}`, status: id === 2 && !refunded ? "PAID" : "OPEN" }));
    setup({
      screens: { grid: { rowActions: "all" } },
      answer: (c) => {
        if (c.method !== "POST") return { rows: rows(), total: 2 };
        refunded = true;
        throw Object.assign(new Error("HTTP 409"), { status: 409, body: { error: "too_late" } });
      },
    });
    await screen.findByText("Order 2");
    fireEvent.click(screen.getByRole("button", { name: "Refund" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Refund" }));
    await waitFor(() => expect(button("Dismiss")).toBeDefined());
    expect(screen.queryByRole("button", { name: "Refund" })).toBeNull();
    expect(screen.getByRole("alert").closest("tr")?.textContent).toContain("Order 2");
    fireEvent.click(button("Dismiss"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("when an action takes its own button away, the focus goes to the list", async () => {
    setup();
    await ready();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select 1" }));
    const archive = screen.getByRole("button", { name: "Archive" });
    archive.focus();
    fireEvent.click(archive);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Archive" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("region")));
  });

  test("a refusal is said in the application's words, beside its button", async () => {
    setup({
      screens: { grid: { rowActions: "all" }, words: { "Order.refund.too_late": "It is too late to refund." } as never },
      answer: (c) => {
        if (c.method === "POST") throw Object.assign(new Error("HTTP 409"), { status: 409, body: { error: "too_late" } });
        return undefined;
      },
    });
    await ready();
    fireEvent.click(screen.getAllByRole("button", { name: "Refund" })[0]!);
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Refund" }));
    expect((await screen.findByRole("alert")).textContent).toContain("It is too late to refund.");
  });

  test("an action of the list shows its own answer until dismissed", async () => {
    setup({ answer: (c) => (c.method === "POST" ? { recountedRows: 12 } : undefined) });
    await ready();
    fireEvent.click(button("Recount"));
    expect(await screen.findByText("Recounted Rows")).toBeDefined();
    fireEvent.click(button("Dismiss"));
    expect(screen.queryByText("Recounted Rows")).toBeNull();
  });

  test("an action with a form sends what the person entered and keeps the form on a refusal", async () => {
    let refuse = true;
    const Form = ({ onSubmit, submitLabel, given }: ListActionFormProps) => (
      <button type="button" onClick={() => { (onSubmit({ ...given, reason: "late" }) as Promise<void>).catch((e: Error) => { document.title = e.message; }); }}>
        Send {submitLabel}
      </button>
    );
    const { calls } = setup({
      props: { spec: { ...spec, actions: [{ ...spec.actions![0]!, confirm: false, form: Form, keyField: "orderId" }] } },
      screens: { grid: { rowActions: "all" } },
      answer: (c) => {
        if (c.method === "GET") return undefined;
        if (refuse) throw Object.assign(new Error("HTTP 409"), { status: 409, body: { error: "already_refunded" } });
        return {};
      },
    });
    await ready();
    fireEvent.click(screen.getAllByRole("button", { name: "Refund" })[0]!);
    fireEvent.click(button("Send Refund"));
    await waitFor(() => expect(document.title).toBe("Already refunded"));
    refuse = false;
    fireEvent.click(button("Send Refund"));
    // Counted: a failed comparison of an element prints the whole page, longer than the wait lasts.
    await waitFor(() => expect(screen.queryAllByRole("button", { name: "Send Refund" }).length).toBe(0));
    expect(calls.filter((c) => c.method === "POST").at(-1)).toEqual({
      path: "/orders/2/refund", method: "POST", body: { reason: "late" },
    });
  });

  test("selected rows, over two pages, go to the bulk action as keys", async () => {
    const { calls } = setup();
    await ready();
    fireEvent.click(screen.getByLabelText("Select all rows on this page"));
    fireEvent.click(button("Next"));
    await screen.findByText("Order 6");
    fireEvent.click(screen.getAllByRole("checkbox", { name: /^Select (?!all)/ })[0]!);
    expect(screen.getByText("6 selected")).toBeDefined();
    fireEvent.click(button("Archive"));
    await waitFor(() => expect(calls.find((c) => c.method === "POST")).toEqual({
      path: "/orders/archive", method: "POST", body: { ids: [1, 2, 3, 4, 5, 6] },
    }));
    await waitFor(() => expect(screen.queryByText("6 selected")).toBeNull());
  });

  test("a row that an action took away is not selected any more", async () => {
    const { calls } = setup({
      props: {
        spec: {
          ...spec,
          actions: [
            { name: "delete", word: "Order.delete", on: "row", method: "DELETE", path: "/orders/:key" },
            { name: "archive", word: "Order.archive", on: "selection", method: "POST", path: "/orders/archive", keysField: "ids" },
          ],
          groupActions: { list: ["delete", "archive"] },
        },
      },
    });
    await ready();
    const boxes = screen.getAllByRole("checkbox", { name: /^Select (?!all)/ });
    fireEvent.click(boxes[0]!);
    fireEvent.click(boxes[1]!);
    expect(screen.getByText("2 selected")).toBeDefined();
    fireEvent.click(screen.getAllByRole("button", { name: "Delete" })[0]!);
    await screen.findByText("1 selected");
    fireEvent.click(button("Archive"));
    await waitFor(() => expect(calls.find((c) => c.path === "/orders/archive")?.body).toEqual({ ids: [2] }));
  });
});

describe("a whole list: moving on", () => {
  test("New, the row, and the key's link go through open", async () => {
    const { opened } = setup();
    await ready();
    fireEvent.click(button("New"));
    fireEvent.click(screen.getByText("Order 3"));
    fireEvent.keyDown(screen.getByText("Order 4").closest("tr")!, { key: "Enter" });
    fireEvent.click(screen.getByRole("link", { name: "2" }));
    expect(opened).toEqual([["Order.create"], ["Order.view", 3], ["Order.view", 4], ["Order.view", 2]]);
    expect(screen.getByRole("link", { name: "2" }).getAttribute("href")).toBe("#/Order.view/2");
  });

  test("New starts its form with the values it is given, and the list says how many rows there are", async () => {
    const totals: unknown[] = [];
    const { opened } = setup({ props: { createValues: { customerId: 7 }, onTotal: (n) => { totals.push(n); } } });
    await ready();
    fireEvent.click(button("New"));
    expect(opened).toEqual([["Order.create", undefined, { customerId: 7 }]]);
    await waitFor(() => expect(totals).toEqual([ROWS.length]));
  });

  test("a parameter of the page's own in the address reads nothing again", async () => {
    const address = memoryAddress("/orders");
    const { calls } = setup({ screens: { grid: { state: addressState({ address }) } } });
    await ready();
    act(() => address.push("/orders?open=2"));
    act(() => address.back());
    await new Promise((done) => setTimeout(done, 30));
    expect(calls).toHaveLength(1);
  });

  test("neither New nor a row opens what the person may not", async () => {
    const { opened } = setup({ screens: { can: () => false } });
    await ready();
    expect(screen.queryByRole("button", { name: "New" })).toBeNull();
    fireEvent.click(screen.getByText("Order 3"));
    expect(opened).toEqual([]);
  });

  test("a guarded list without `can` offers only what needs no permission", async () => {
    const { opened } = setup({ props: { spec: { ...spec, guarded: true } }, screens: { grid: { rowActions: "all" } } });
    await ready();
    expect(screen.queryByRole("button", { name: "New" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Refund" })).toBeNull();
    expect(screen.getByRole("button", { name: "Recount" })).toBeDefined();
    fireEvent.click(screen.getByText("Order 3"));
    expect(opened).toEqual([]);
  });

  test("a row opens its record when the list itself stands in a dialog", async () => {
    const { opened, element } = setup();
    cleanup();
    render(<div role="dialog" aria-label="Pick an order">{element()}</div>);
    fireEvent.click(await ready());
    expect(opened).toEqual([["Order.view", 1]]);
  });

  test("an address inside the application is a link", async () => {
    setup();
    await ready();
    expect(screen.getAllByRole("link", { name: "/help/orders" })[0]!.getAttribute("href")).toBe("/help/orders");
  });
});

describe("a whole list: columns, state, export and slots", () => {
  test("a column can be hidden and moved", async () => {
    setup();
    await ready();
    fireEvent.click(button("Columns"));
    fireEvent.click(screen.getByLabelText("Site"));
    expect(screen.queryByRole("columnheader", { name: /Site/ })).toBeNull();
    fireEvent.click(button("Move Status earlier"));
    const heads = screen.getAllByRole("columnheader").map((h) => h.textContent ?? "");
    expect(heads.findIndex((h) => h.includes("Status"))).toBeLessThan(heads.findIndex((h) => h.includes("Name")));
  });

  test("the state goes to the address and comes back from it", async () => {
    let search = "/orders";
    const address = { current: () => search, push: (a: string) => { search = a; }, replace: (a: string) => { search = a; } };
    const make = () => addressState({ address });
    const first = setup({ screens: { grid: { state: make() } } });
    await ready();
    fireEvent.click(button(/^Status/));
    await waitFor(() => expect(first.last()).toContain("sort=status:asc"));
    await waitFor(() => expect(screen.getByRole("table").getAttribute("aria-busy")).toBe("false"));
    fireEvent.click(button("Next"));
    await waitFor(() => expect(first.last()).toContain("offset=5"));
    await waitFor(() => expect(search).toContain("page=2"));
    cleanup();
    const again = setup({ screens: { grid: { state: make() } } });
    await waitFor(() => expect(again.calls.length).toBeGreaterThan(0));
    expect(again.calls[0]!.path).toContain("sort=status:asc");
    expect(again.calls[0]!.path).toContain("offset=5");
  });

  test("the CSV comes through the application's fetcher, with the filters and order and no page", async () => {
    const { calls, last } = setup({
      screens: { baseUrl: "/api" },
      props: { filter: { status: "PAID" }, exports: ["csv"] },
      answer: (call) => (call.path.includes("format=csv") ? "id,name\r\n2,Order 2\r\n" : undefined),
    });
    await ready();
    fireEvent.click(button(/^Name/));
    await waitFor(() => expect(last()).toContain("sort=name:asc"));
    fireEvent.click(button("Download CSV"));
    await waitFor(() => expect(saved.length).toBe(1));
    expect(saved[0]!.name).toBe("orders.csv");
    expect(await saved[0]!.text).toBe("id,name\r\n2,Order 2\r\n");
    const call = calls.find((c) => c.path.includes("format=csv"))!;
    expect(call.accept).toBe("text/csv");
    expect(call.path).toStartWith("/api/orders?");
    expect(call.path).toContain("filter[status]=PAID");
    expect(call.path).toContain("sort=name:asc");
    expect(call.path).not.toMatch(/limit|offset|withCount/);
  });

  test("only the list that asks for it offers the CSV", async () => {
    const { element } = setup({ props: { exports: ["csv"] } });
    render(element({ exports: undefined, gridKey: "Order.other" }));
    await waitFor(() => expect(screen.getAllByText("Order 1").length).toBe(2));
    expect(screen.getAllByRole("button", { name: "Download CSV" }).length).toBe(1);
  });

  test("a download that fails or is no file is said beside its button, and nothing is saved", async () => {
    let answer: () => unknown = () => [{ id: 1 }];
    setup({ props: { exports: ["csv"] }, answer: (call) => (call.path.includes("format=csv") ? answer() : undefined) });
    await ready();
    fireEvent.click(button("Download CSV"));
    expect((await screen.findByRole("alert")).textContent).toContain("The list route must serve format=csv");
    answer = () => { throw new SyntaxError("Unexpected token 'i'"); };
    fireEvent.click(button("Download CSV"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("must return the text"));
    answer = () => { throw Object.assign(new Error("Forbidden"), { status: 403 }); };
    fireEvent.click(button("Download CSV"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("You are not allowed to do this."));
    expect(saved).toEqual([]);
  });

  test("two lists on one page keep their own order, filters and page in the address", async () => {
    let search = "/orders?tab=mine";
    const address = { current: () => search, push: (a: string) => { search = a; }, replace: (a: string) => { search = a; } };
    const screens = { grid: { state: addressState({ address }) } };
    const mine = setup({ screens, props: { gridKey: "mine" } });
    await ready();
    fireEvent.click(button(/^Status/));
    await waitFor(() => expect(search).toContain("mine.sort=status%3Aasc"));
    cleanup();

    const team = setup({ screens, props: { gridKey: "team" } });
    await ready();
    expect(team.last()).not.toContain("sort=");
    fireEvent.click(button("Next"));
    await waitFor(() => expect(search).toContain("team.page=2"));
    cleanup();

    const again = setup({ screens, props: { gridKey: "mine" } });
    await ready();
    expect(again.last()).toContain("sort=status:asc");
    expect(again.last()).toContain("offset=0");
    expect(search).toContain("tab=mine");
    expect(mine.calls.length).toBeGreaterThan(0);
  });

  test("the hooks get what the model declares, and a way to read again", async () => {
    const { calls } = setup({
      props: {
        rowActions: (row, { key }) => <span>own {row.name} {String(key)}</span>,
        toolbar: ({ defaults, refresh }) => <>{defaults}<button type="button" onClick={refresh}>Again</button></>,
        footer: <p>Total 78.00</p>,
      },
    });
    await ready();
    expect(screen.getByText("own Order 1 1")).toBeDefined();
    expect(button("New")).toBeDefined();
    expect(screen.getByText("Total 78.00")).toBeDefined();
    const before = calls.length;
    fireEvent.click(button("Again"));
    await waitFor(() => expect(calls.length).toBe(before + 1));
  });

  test("after an action the place it opens gets the key of its answer, or of the row", async () => {
    const withOpens: ListSpec = {
      ...spec,
      actions: [
        { name: "copy", word: "Order.copy", on: "row", path: "/orders/:key/copy", opens: { place: "Order.view", from: "result", key: ["id"] } },
        { name: "bill", word: "Order.bill", on: "row", path: "/orders/:key/bill", opens: { place: "Bill.view", from: "row", key: ["cents"] } },
        { name: "park", word: "Order.park", on: "row", path: "/orders/:key/park", opens: { place: "Order.list" } },
      ],
    };
    const { opened } = setup({
      props: { spec: withOpens },
      screens: { grid: { rowActions: "all" } },
      answer: (c) => (c.path.endsWith("/copy") ? { id: 77 } : undefined),
    });
    await ready();
    for (const name of ["Copy", "Bill", "Park"]) {
      const before = opened.length;
      fireEvent.click(screen.getAllByRole("button", { name })[1]!);
      await waitFor(() => expect(opened.length).toBe(before + 1));
    }
    expect(opened.map(([place, key]) => [place, key])).toEqual([
      ["Order.view", 77], ["Bill.view", 200], ["Order.list", undefined],
    ]);
  });

  test("a DELETE sends the selected keys in the address, with no body", async () => {
    const { calls } = setup({
      props: { spec: { ...spec, actions: [{ name: "purge", word: "Order.purge", on: "selection", method: "DELETE", path: "/orders", keysField: "ids" }] } },
    });
    await ready();
    for (const box of screen.getAllByRole("checkbox").slice(-2)) fireEvent.click(box);
    fireEvent.click(button("Purge"));
    await waitFor(() => expect(calls.find((c) => c.method === "DELETE")).toEqual({ path: "/orders?ids=4&ids=5", method: "DELETE" }));
  });

  test("a page stands on the list as a button only where a group names it", async () => {
    const pages: ListSpec = {
      ...spec,
      actions: [{ name: "importOrders", word: "importOrders", title: "Import orders", on: "list", place: "importOrders" }],
      groupActions: { desk: ["importOrders"] },
    };
    const { opened, view, element } = setup({ props: { spec: pages } });
    await ready();
    expect(screen.queryByRole("button", { name: "Import orders" })).toBeNull();
    view.rerender(element({ group: "desk" }));
    fireEvent.click(await screen.findByRole("button", { name: "Import orders" }));
    expect(opened.at(-1)![0]).toBe("importOrders");
  });

  test("a changed refresh value reads again", async () => {
    const { calls, view, element } = setup({ props: { refresh: 1 } });
    await ready();
    const before = calls.length;
    view.rerender(element({ refresh: 2 }));
    await waitFor(() => expect(calls.length).toBe(before + 1));
  });

  test("typing % or _ in the starts-with column filter sends it escaped and shows returned rows", async () => {
    const specialRows: Row[] = [
      { id: 101, name: "%off deal", status: "OPEN", cents: 500, site: "/help/orders" },
      { id: 102, name: "A_10 kit", status: "OPEN", cents: 600, site: "/help/orders" },
    ];
    const { calls } = setup({
      answer: (call) => {
        if (call.path.includes("filter[name][like]=\\%off%")) {
          return { rows: [specialRows[0]], total: 1 };
        }
        if (call.path.includes("filter[name][like]=A\\_1%")) {
          return { rows: [specialRows[1]], total: 1 };
        }
        return undefined;
      },
    });
    await ready();
    fireEvent.click(button("Filters"));
    const input = screen.getByLabelText<HTMLInputElement>("Name filter value");
    fireEvent.change(input, { target: { value: "%off" } });
    await waitFor(() => expect(calls.some((c) => c.path.includes("filter[name][like]=\\%off%"))).toBe(true));
    expect(await screen.findByText("%off deal")).toBeDefined();
    fireEvent.change(input, { target: { value: "A_1" } });
    await waitFor(() => expect(calls.some((c) => c.path.includes("filter[name][like]=A\\_1%"))).toBe(true));
    expect(await screen.findByText("A_10 kit")).toBeDefined();
  });
});

describe("a whole list: the five states", () => {
  test("reading, then empty, in the application's words", async () => {
    setup({ answer: () => ({ rows: [], total: 0 }), screens: { words: { "Order.list.empty": "Nothing to pay." } as never } });
    expect(screen.getAllByRole("status").some((s) => s.textContent?.includes("Loading"))).toBe(true);
    expect(await screen.findByText("Nothing to pay.")).toBeDefined();
  });

  test("failed offers to try again and keeps the grid", async () => {
    let fail = true;
    setup({ answer: () => { if (fail) throw Object.assign(new Error("Server is down"), { status: 500 }); return undefined; } });
    expect((await screen.findByRole("alert")).textContent).toContain("Server is down");
    fail = false;
    fireEvent.click(button("Try again"));
    await ready();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("failed uses the page's own tryAgain label when configured", async () => {
    let fail = true;
    setup({
      screens: { page: { labels: { tryAgain: "Reload orders" } } },
      answer: () => { if (fail) throw Object.assign(new Error("Server is down"), { status: 500 }); return undefined; },
    });
    expect((await screen.findByRole("alert")).textContent).toContain("Server is down");
    fail = false;
    fireEvent.click(button("Reload orders"));
    await ready();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("refused draws the notice alone", async () => {
    setup({ answer: () => { throw Object.assign(new Error("HTTP 403"), { status: 403 }); } });
    expect(await screen.findByText("You do not have permission to see this list.")).toBeDefined();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button", { name: "New" })).toBeNull();
  });

  test("row texts with record values, column headings, and done notice switch cleanly with a second words table", async () => {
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
    const { view, element } = setup({
      screens: { grid: { rowActions: "all" }, words: en as never },
      answer: (c) => (c.method === "POST" ? { id: 2 } : undefined),
    });
    await ready();
    expect(screen.getByRole("columnheader", { name: /Order Name/ })).toBeDefined();
    fireEvent.click(screen.getAllByRole("button", { name: "Refund" })[0]!);
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Refund Order 2 (PAID)?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Refund" }));
    expect(await screen.findByText("Order 2 was refunded.")).toBeDefined();

    // Switch to the second language words table: column header, open done notice, and next dialog all switch.
    const frScreens = defineScreens({
      fetcher: (async () => ({ rows: ROWS.slice(0, 5), total: ROWS.length })) as EntityFetcher,
      grid: { rowActions: "all" },
      words: fr as never,
    } as never) as ScreensConfig<any>;
    view.rerender(element({ screens: frScreens }));
    expect(screen.getByRole("columnheader", { name: /Nom de commande/ })).toBeDefined();
    expect(screen.getByText("Order 2 a été remboursée.")).toBeDefined();
    fireEvent.click(screen.getAllByRole("button", { name: "Refund" })[0]!);
    expect(screen.getByRole("dialog").textContent).toContain("Rembourser Order 2 (PAID) ?");
  });
});

test("a list offers no way to a place the application does not have", async () => {
  const open = Object.assign(() => {}, { href: () => "#", has: () => false });
  setup({ screens: { open } });
  await ready();
  expect(screen.queryByRole("button", { name: "New" })).toBeNull();
  expect(screen.queryAllByRole("link").map((l) => l.getAttribute("href")).filter((href) => href === "#")).toEqual([]);
});

test("a list offers New and its links when it is not told which places there are", async () => {
  setup();
  await ready();
  expect(screen.queryAllByRole("button", { name: "New" })).toHaveLength(1);
  expect(screen.queryAllByRole("link").length).toBeGreaterThan(0);
});

test("the conditions of a link are sent, and a chip takes each off", async () => {
  const removed: (string | undefined)[] = [];
  const { last } = setup({
    props: { filter: { region: "EU" }, table: {}, linkFilter: { values: { status: "PAID", region: "US", shopId: 4 }, onRemove: (field) => { removed.push(field); } } },
  });
  await ready();
  expect(last()).toContain("PAID");
  expect(last()).toContain("EU");
  expect(last()).not.toContain("US");
  const chips = within(screen.getByRole("list", { name: "Filters" })).getAllByRole("listitem").map((c) => c.firstElementChild!.textContent);
  expect(chips).toEqual(["Status: Paid", "Shop Id: 4", "Clear the filters"]);
  fireEvent.click(screen.getByRole("button", { name: "Remove Status: Paid" }));
  expect(removed).toEqual(["status"]);
});
