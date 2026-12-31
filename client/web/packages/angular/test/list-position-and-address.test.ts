// A cursor list's total and position, a list that follows the address, and links and buttons that
// lead only to places the application has: the same rules the React list and record keep.

import "./setup.js";
import { afterEach, describe, expect, test } from "bun:test";
import { Injector, runInInjectionContext } from "@angular/core";
import { addressState, memoryAddress, opensPlace, webOpen, type GridStateAdapter, type OpenFn } from "@metaobjectsdev/runtime-web";
import {
  EntityGridComponent,
  EntityListController,
  RecordActionsController,
  ReferenceBatchController,
  RelatedListController,
  defineScreens,
  type EntityFetcher,
  type EntityGridColumn,
  type EntityListControllerOptions,
  type ListSpec,
} from "../src/index.js";

interface Book { id: number; title: string }

const TOTAL = 65;
const ROWS: Book[] = Array.from({ length: TOTAL }, (_, i) => ({ id: i + 1, title: `Book ${i + 1}` }));

const COLUMNS: EntityGridColumn[] = [
  { id: "title", accessorKey: "title", header: "Title", meta: { view: "text", link: { place: "Book.view", key: "id" } } },
];

const SPEC: ListSpec = {
  object: "Book",
  path: "/books",
  keyFields: ["id"],
  pageSize: 50,
  filterable: true,
  create: { place: "Book.create" },
  view: { place: "Book.view" },
  actions: [{ name: "lend", word: "Book.lend", on: "row", method: "POST", path: "/books/:key/lend", place: "Loan.create" }],
  groupActions: { list: ["create", "lend"] },
};

const opened: EntityListController<any, any>[] = [];
afterEach(() => { while (opened.length > 0) opened.pop()!.destroy(); });

/** `countAlways`: the route answers the total without being asked. */
function mount(opts: Partial<EntityListControllerOptions<Book>> & { countAlways?: boolean; open?: unknown; total?: boolean } = {}) {
  const { countAlways = true, open, total, ...rest } = opts;
  const calls: string[] = [];
  const fetcher = (async (path: string) => {
    const asked = decodeURIComponent(path);
    calls.push(asked);
    const limit = Number(/limit=(\d+)/.exec(asked)?.[1] ?? 25);
    const after = Number(/after=(\d+)/.exec(asked)?.[1] ?? 0);
    const offset = Number(/offset=(\d+)/.exec(asked)?.[1] ?? after);
    return {
      rows: ROWS.slice(offset, offset + limit),
      ...(offset + limit < TOTAL ? { next: String(offset + limit) } : {}),
      ...(countAlways || asked.includes("withCount=1") ? { total: TOTAL } : {}),
    };
  }) as EntityFetcher;
  const screens = defineScreens({ fetcher, ...(open !== undefined ? { open } : {}), ...(total !== undefined ? { grid: { total } } : {}) } as never);
  const ctrl = new EntityListController<Book>({
    spec: SPEC, baseColumns: COLUMNS, screens, paging: "cursor", gridKey: "Book.list", debounceMs: 0, ...rest,
  });
  opened.push(ctrl);
  return { ctrl, calls, screens };
}
const settled = () => new Promise((r) => setTimeout(r, 5));

describe("a list that pages by cursor", () => {
  test("keeps the server's total and knows which rows it shows, with one read a page", async () => {
    const { ctrl, calls } = mount();
    await ctrl.load();
    expect(ctrl.paging()).toMatchObject({ total: 65, from: 1, to: 50, hasNext: true, hasPrevious: false });
    expect(ctrl.paging().pageCount).toBeUndefined();
    expect(ctrl.rowCount()).toBe(65);
    ctrl.paging().next();
    await settled();
    expect(ctrl.paging()).toMatchObject({ total: 65, from: 51, to: 65, hasNext: false, hasPrevious: true });
    ctrl.paging().previous();
    await settled();
    expect(ctrl.paging()).toMatchObject({ from: 1, to: 50 });
    expect(calls).toHaveLength(3);
    expect(calls.some((c) => c.includes("withCount"))).toBe(false);
  });

  test("asks for the total in the same read when told to, by the list or by the screens file", async () => {
    for (const ask of [{ withTotal: true }, { total: true }]) {
      const { ctrl, calls } = mount({ countAlways: false, ...ask });
      await ctrl.load();
      expect(ctrl.paging().total).toBe(65);
      expect(calls).toHaveLength(1);
    }
  });

  test("the grid writes the range and the total", async () => {
    const { ctrl } = mount();
    await ctrl.load();
    const grid = runInInjectionContext(Injector.create({ providers: [] }), () => new EntityGridComponent());
    grid.controls = ctrl.controls() as never;
    grid.data = ctrl.data() as never;
    expect(grid.cursorRange()).toBe("1–50 of 65");
    // Without a total the pager says what it said.
    const bare = mount({ countAlways: false });
    await bare.ctrl.load();
    grid.controls = bare.ctrl.controls() as never;
    expect(grid.cursorRange()).toBeUndefined();
  });
});

const NAMES = { after: "from", position: "at" } as const;

describe("a list whose state is in the address", () => {
  test("opens at the rows the address names, and back from there is the first page", async () => {
    const address = memoryAddress("/books?from=50&at=50");
    const { ctrl } = mount({ gridState: addressState({ address, names: NAMES }) });
    await ctrl.load();
    expect(ctrl.paging()).toMatchObject({ from: 51, to: 65, hasPrevious: true });
    ctrl.paging().previous();
    await settled();
    expect(ctrl.data()[0]?.id).toBe(1);
  });

  test("Back and Forward move the list, one read each; its own writes are no news", async () => {
    const address = memoryAddress("/books");
    const { ctrl, calls } = mount({ gridState: addressState({ address, mode: "push", names: NAMES }) });
    await ctrl.load();
    ctrl.paging().next();
    await settled();
    expect(calls).toHaveLength(2);
    address.back();
    await settled();
    expect(ctrl.paging()).toMatchObject({ from: 1, to: 50 });
    expect(calls).toHaveLength(3);
    address.forward();
    await settled();
    expect(ctrl.paging()).toMatchObject({ from: 51, to: 65 });
    expect(calls).toHaveLength(4);
  });

  test("a store of the application's own needs no subscribe, and a destroyed list hears nothing", async () => {
    const own: GridStateAdapter = { read: () => undefined, write: () => {} };
    const plain = mount({ gridState: own });
    await plain.ctrl.load();
    expect(plain.ctrl.paging().total).toBe(65);

    const address = memoryAddress("/books");
    const { ctrl, calls } = mount({ gridState: addressState({ address, mode: "push", names: NAMES }) });
    await ctrl.load();
    ctrl.paging().next();
    await settled();
    ctrl.destroy();
    address.back();
    await settled();
    expect(calls).toHaveLength(2);
  });
});

describe("only places the application has", () => {
  // The application lists loans and shows a book; it has no page that adds or lends one.
  const open = webOpen<string>({ places: ["Book.view", "Loan.list"], onlyPlaces: true }) as OpenFn<any, any>;
  const none = webOpen<string>({ places: [], onlyPlaces: true }) as OpenFn<any, any>;

  test("a list offers no New, no action and no link to a place that is missing", () => {
    expect(opensPlace(open, "Book.view")).toBe(true);
    const some = mount({ open }).ctrl;
    expect(some.offersNew()).toBe(false);
    expect(some.offeredActions()).toEqual([]);
    expect(some.cellValue(COLUMNS[0]!, ROWS[0]!).place).toBe("Book.view");
    const nowhere = mount({ open: none }).ctrl;
    expect(nowhere.cellValue(COLUMNS[0]!, ROWS[0]!)).toMatchObject({ text: "Book 1" });
    expect(nowhere.cellValue(COLUMNS[0]!, ROWS[0]!).href).toBeUndefined();
    // An `open` that does not say which places it has offers them all, as before.
    const any = Object.assign(() => {}, { href: () => "#" });
    expect(mount({ open: any }).ctrl.offersNew()).toBe(true);
    expect(mount({ open: any }).ctrl.offeredActions()).toHaveLength(1);
  });

  test("a related list, a reference and a record action keep to them too", async () => {
    const fetcher = (async () => ({ rows: [{ id: 1 }], total: 1 })) as EntityFetcher;
    const related = (at: OpenFn<any, any>) => new RelatedListController(
      { kind: "oneToMany", targetPath: "/loans", fkField: "bookId", parentId: 7 },
      { parentEntity: "Book", relationName: "loans", targetEntity: "Loan", targetPkField: "id", title: "Loans", backRefField: "bookId", createEntity: "Loan", createParentField: "bookId", screens: defineScreens({ fetcher, open: at } as never) },
    );
    const some = related(open), nowhere = related(none);
    await Promise.all([some.load(), nowhere.load()]);
    expect([some.canSeeAll(), some.canCreate()]).toEqual([true, false]);
    expect([nowhere.canSeeAll(), nowhere.canCreate()]).toEqual([false, false]);
    some.destroy(); nowhere.destroy();

    const target = { entity: "Book", path: "/books", pkField: "id", choice: [] } as never;
    const refs = new ReferenceBatchController({ fetcher });
    expect(refs.display(7, target, { open, link: true }).href).toBeDefined();
    expect(refs.display(7, target, { open: none, link: true })).toEqual({ text: "7" });

    const actions = (at: unknown) => {
      const ctrl = new RecordActionsController({ object: "Book", keyFields: ["id"], actions: SPEC.actions as never }, { screens: defineScreens({ fetcher, open: at } as never) });
      ctrl.setRecord({ id: 7 });
      return ctrl.offered().length;
    };
    expect(actions(open)).toBe(0);
    expect(actions(Object.assign(() => {}, { href: () => "#" }))).toBe(1);
  });
});
