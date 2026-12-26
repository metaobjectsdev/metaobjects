import "./setup.js";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { defineScreens, type EntityFetcher, type GridConfig } from "@metaobjectsdev/runtime-web";
import { EntityGrid } from "../src/entity-grid.js";
import { useEntityListData, type UseEntityListDataOptions } from "../src/use-entity-list.js";

afterEach(() => { cleanup(); });

type Row = { id: number; customerId: number };

const customer = {
  entity: "Customer",
  path: "/customers",
  pkField: "id",
  choice: [{ key: "name", field: "name", view: "text" }],
};
const columns: ColumnDef<Row>[] = [
  { id: "customerId", accessorKey: "customerId", header: "Customer", meta: { view: "hotlink", reference: customer } },
];
const grid: GridConfig = { name: "default", pageSize: 25, filterable: false };
const controlled = {
  columns,
  grid,
  state: { sorting: [], pagination: { pageIndex: 0, pageSize: 25 }, columnFilters: [] },
  onSortingChange: () => {},
  onPaginationChange: () => {},
  onColumnFiltersChange: () => {},
};

const rowsFor = (path: string) =>
  [7, 8].filter((id) => decodeURIComponent(path).includes(String(id))).map((id) => ({ id, name: `Customer ${id}` }));
const answering: EntityFetcher = async <T,>(path: string): Promise<T> => rowsFor(path) as T;

const gridWith = (screens: ReturnType<typeof defineScreens>, ids: number[]) => (
  <EntityGrid
    {...controlled}
    data={ids.map((id, i) => ({ id: i + 1, customerId: id }))}
    rowCount={ids.length}
    screens={screens}
  />
);

describe("<EntityGrid> reference columns", () => {
  test("reads the fetcher from the screens it is given", async () => {
    const view = render(gridWith(defineScreens({ fetcher: answering }), [7]));
    await waitFor(() => expect(view.container.textContent).toContain("Customer 7"));
  });

  test("shows the name although the effect was cleaned up and run again", async () => {
    const view = render(<StrictMode>{gridWith(defineScreens({ fetcher: answering }), [7])}</StrictMode>);
    await waitFor(() => expect(view.container.textContent).toContain("Customer 7"));
  });

  test("asks again for ids whose lookup failed", async () => {
    let calls = 0;
    const screens = defineScreens({
      fetcher: (async <T,>(path: string): Promise<T> => {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error("Boom"), { status: 500 });
        return rowsFor(path) as T;
      }) as EntityFetcher,
    });
    const view = render(gridWith(screens, [7]));
    await waitFor(() => expect(calls).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    view.rerender(gridWith(screens, [7, 8]));
    await waitFor(() => expect(view.container.textContent).toContain("Customer 7"));
  });

  test("a modified click on a reference link does not also click the row", async () => {
    let rowClicks = 0;
    const open = Object.assign(() => {}, { href: () => "#/customer" });
    const view = render(
      <EntityGrid
        {...controlled}
        data={[{ id: 1, customerId: 7 }]}
        rowCount={1}
        screens={defineScreens({ fetcher: answering, open: open as never })}
        onRowClick={() => { rowClicks += 1; }}
      />,
    );
    await waitFor(() => expect(view.container.querySelector("tbody a")).not.toBeNull());
    fireEvent.click(view.container.querySelector("tbody a")!, { ctrlKey: true });
    expect(rowClicks).toBe(0);
  });
});

describe("useEntityListData", () => {
  function mount(opts: Partial<UseEntityListDataOptions>) {
    const paths: string[] = [];
    const screens = defineScreens({
      fetcher: (async <T,>(path: string): Promise<T> => {
        paths.push(decodeURIComponent(path));
        return { rows: [], total: 100 } as T;
      }) as EntityFetcher,
    });
    let api!: ReturnType<typeof useEntityListData>;
    function Probe() {
      api = useEntityListData({ path: "/orders", screens, ...opts });
      return null;
    }
    render(<Probe />);
    return { paths, api: () => api };
  }

  test("a new search or column filter goes back to the first page", async () => {
    const { paths, api } = mount({});
    await act(async () => { api().onPaginationChange({ pageIndex: 2, pageSize: 25 }); });
    expect(paths.at(-1)).toContain("offset=50");
    await act(async () => { api().onSearchChange("acme"); });
    await waitFor(() => expect(paths.at(-1)).toContain("offset=0"));
    expect(api().state.pagination.pageIndex).toBe(0);

    await act(async () => { api().onPaginationChange({ pageIndex: 2, pageSize: 25 }); });
    await act(async () => { api().onColumnFiltersChange([{ id: "status", value: "open" }]); });
    await waitFor(() => expect(paths.at(-1)).toContain("offset=0"));
    expect(api().state.pagination.pageIndex).toBe(0);
  });

  test("a column filter never replaces the caller's filter on the same field", async () => {
    const { paths, api } = mount({ filter: { customerId: 7 } });
    await act(async () => { api().onColumnFiltersChange([{ id: "customerId", value: 9 }]); });
    await waitFor(() => expect(paths.at(-1)).toContain("=9"));
    expect(paths.at(-1)).toMatch(/customerId\](\[eq\])?=7/);
  });
});
