import "./setup.js";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  addressState,
  hashAddress,
  memoryAddress,
  type EntityFetcher,
  type GridStateAdapter,
  type ScreensConfig,
} from "@metaobjectsdev/runtime-web";
import { EntityFetcherProvider } from "../src/entity-fetcher.js";
import { GridPager } from "../src/grid-controls.js";
import { useEntityListData, type UseEntityListDataOptions } from "../src/use-entity-list.js";

afterEach(() => { cleanup(); });

const TOTAL = 65;
const ROWS = Array.from({ length: TOTAL }, (_, i) => ({ id: i + 1, title: `Book ${i + 1}` }));

/** A list route that pages by cursor. `countAlways`: it answers the total without being asked. */
function shelf(countAlways: boolean) {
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
  return { calls, fetcher };
}

function mount(opts: Partial<UseEntityListDataOptions> & { countAlways?: boolean } = {}) {
  const { countAlways = true, ...rest } = opts;
  const { calls, fetcher } = shelf(countAlways);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <EntityFetcherProvider fetcher={fetcher}>{children}</EntityFetcherProvider>
  );
  const hook = renderHook(
    () => useEntityListData<{ id: number; title: string }>({
      path: "/books", paging: "cursor", keyFields: ["id"], pageSize: 50, gridKey: "Book.list", ...rest,
    }),
    { wrapper },
  );
  const now = () => hook.result.current;
  const shows = (id: number) => waitFor(() => expect(now().data[0]?.id).toBe(id));
  return { calls, hook, now, shows };
}

describe("a list that pages by cursor", () => {
  test("keeps the server's total and knows which rows it shows, with one read a page", async () => {
    const { calls, now, shows } = mount();
    await shows(1);
    expect(now().controls.paging).toMatchObject({ total: 65, from: 1, to: 50, hasNext: true, hasPrevious: false });
    expect(now().rowCount).toBe(65);
    act(() => now().controls.paging.next());
    await shows(51);
    expect(now().controls.paging).toMatchObject({ total: 65, from: 51, to: 65, hasNext: false, hasPrevious: true });
    act(() => now().controls.paging.previous());
    await shows(1);
    expect(now().controls.paging).toMatchObject({ from: 1, to: 50 });
    expect(calls).toHaveLength(3);
    // The request is what it was: a list that does not ask for a total is not made to.
    expect(calls.some((c) => c.includes("withCount"))).toBe(false);
  });

  test("asks for the total in the same read when told to", async () => {
    const { calls, now, shows } = mount({ countAlways: false, withTotal: true });
    await shows(1);
    expect(calls).toEqual([expect.stringContaining("withCount=1")]);
    expect(now().controls.paging.total).toBe(65);
  });

  test("goes back through its trail a page at a time", async () => {
    const { calls, now, shows } = mount({ pageSize: 10 });
    await shows(1);
    for (const id of [11, 21, 31]) {
      act(() => now().controls.paging.next());
      await shows(id);
    }
    for (const id of [21, 11, 1]) {
      act(() => now().controls.paging.previous());
      await shows(id);
      expect(now().controls.paging).toMatchObject({ from: id, to: id + 9 });
    }
    expect(calls).toHaveLength(7);
  });

  test("a new order starts at the first row again", async () => {
    const { calls, now, shows } = mount({ pageSize: 10 });
    await shows(1);
    act(() => now().controls.paging.next());
    await shows(11);
    act(() => now().onSortingChange([{ id: "title", desc: true }]));
    await waitFor(() => expect(now().controls.paging).toMatchObject({ from: 1, to: 10 }));
    expect(calls).toHaveLength(3);
  });

  test("an answer without a total still says which rows, and claims no total", async () => {
    const { now, shows } = mount({ countAlways: false });
    await shows(1);
    expect(now().controls.paging.total).toBeUndefined();
    expect(now().controls.paging).toMatchObject({ from: 1, to: 50 });
  });

  test("the shipped pager writes the range and the total", async () => {
    const { now, shows } = mount();
    await shows(1);
    render(<GridPager paging={now().controls.paging} shown={50} isLoading={false} />);
    expect(screen.getByRole("status").textContent).toBe("1–50 of 65");
  });
});

describe("a list whose state is in the address", () => {
  const start = (address: string, over: Partial<UseEntityListDataOptions> = {}) => {
    const inner = memoryAddress(address);
    const place = hashAddress({ address: inner });
    const gridState = addressState({ address: place, mode: "push", names: { search: "find", sort: "sort", after: "from", position: "at", filters: { status: "status" } } });
    return { inner, place, ...mount({ gridState, pageSize: 10, defaultSort: { field: "title", order: "asc" }, ...over }) };
  };

  test("opens at the rows the address names, with their position", async () => {
    const { calls, now, shows } = start("/app#/books?from=20&at=20");
    await shows(21);
    expect(now().controls.paging).toMatchObject({ from: 21, to: 30, hasPrevious: true });
    expect(calls).toHaveLength(1);
  });

  test("Back and Forward move the list, one read each, and keep its trail", async () => {
    const { calls, inner, now, shows } = start("/app#/books");
    await shows(1);
    act(() => now().controls.paging.next());
    await shows(11);
    act(() => now().controls.paging.next());
    await shows(21);
    expect(inner.current()).toBe("/app#/books?from=20&at=20");
    act(() => inner.back());
    await shows(11);
    act(() => inner.forward());
    await shows(21);
    act(() => now().controls.paging.previous());
    await shows(11);
    // Six pages were shown, each read once.
    expect(calls).toHaveLength(6);
  });

  test("Back takes a filter and its page away at once, without a second read", async () => {
    const { calls, inner, now, shows } = start("/app#/books?from=10&at=10");
    await shows(11);
    act(() => now().controls.setFilter("status", { eq: "OPEN" }));
    await waitFor(() => expect(inner.current()).toBe("/app#/books?status=OPEN"));
    await shows(1);
    const before = calls.length;
    act(() => inner.back());
    await shows(11);
    expect(now().controls.filters).toEqual({});
    expect(calls).toHaveLength(before + 1);
    expect(calls.at(-1)).toContain("after=10");
  });

  test("another place taking the address does not reset a list that is still drawn", async () => {
    const { calls, place, now, shows } = start("/app#/books?find=blue");
    await shows(1);
    act(() => place.push("/books/7"));
    expect(now().search).toBe("blue");
    expect(calls).toHaveLength(1);
  });

  test("another part's parameter changes nothing here, not even half-typed text", async () => {
    const { calls, place, now, shows } = start("/app#/books");
    await shows(1);
    act(() => now().onSearchChange("gre"));
    act(() => place.replace("/books?open=7"));
    expect(now().search).toBe("gre");
    await waitFor(() => expect(place.current()).toBe("/books?open=7&find=gre"));
    expect(calls).toHaveLength(2);
  });

  test("a store of the application's own needs no subscribe", async () => {
    let kept: unknown;
    const gridState: GridStateAdapter = { read: () => undefined, write: (_key, state) => { kept = state; } };
    const { now, shows } = mount({ gridState, pageSize: 10 });
    await shows(1);
    act(() => now().controls.paging.next());
    await shows(11);
    expect(kept).toMatchObject({ cursor: "10", position: 10 });
  });
});

test("the screens file can ask every cursor list for its total", async () => {
  const { calls, fetcher } = shelf(false);
  const screens: ScreensConfig<any> = { fetcher, grid: { paging: "cursor", total: true } };
  const { result } = renderHook(() => useEntityListData({ path: "/books", keyFields: ["id"], screens }));
  await waitFor(() => expect(result.current.controls.paging.total).toBe(65));
  expect(calls).toHaveLength(1);
});
