import "./setup.js";
import { describe, test, expect, afterEach } from "bun:test";
import { render, fireEvent, screen, cleanup } from "@testing-library/react";
import type { ColumnDef } from "@tanstack/react-table";
import type { GridConfig } from "@metaobjectsdev/runtime-web";
import { defaultDataGrid as DataGrid } from "../src/ui-data-grid.js";

afterEach(() => { cleanup(); });

type Row = { id: number; name: string };
const columns: ColumnDef<Row>[] = [{ id: "name", accessorKey: "name", header: "Name", meta: { view: "text" } }];
const grid: GridConfig = { name: "default", pageSize: 25, filterable: false };

// The catalog's DataGrid is exactly the generated grid hook's result plus columns + grid,
// so a screen can spread the hook into it; the default renders it through <EntityGrid>.
describe("defaultDataGrid — the catalog DataGrid", () => {
  test("renders the rows and reports a row click with the row", () => {
    let clicked: unknown;
    render(
      <DataGrid
        columns={columns}
        grid={grid}
        data={[{ id: 3, name: "dana" }]}
        rowCount={1}
        state={{ sorting: [], pagination: { pageIndex: 0, pageSize: 25 }, columnFilters: [] }}
        onSortingChange={() => {}}
        onPaginationChange={() => {}}
        onColumnFiltersChange={() => {}}
        search={undefined}
        isLoading={false}
        error={null}
        onRowClick={(row) => { clicked = row; }}
      />,
    );
    expect(screen.getByText("Name")).toBeDefined();
    fireEvent.click(screen.getByText("dana").closest("tr")!);
    expect(clicked).toEqual({ id: 3, name: "dana" });
  });

  test("forwards per-row actions and emptyState from UiDataGridProps", () => {
    const edited: unknown[] = [];
    const { rerender } = render(
      <DataGrid
        columns={columns}
        grid={grid}
        data={[{ id: 3, name: "dana" }]}
        rowCount={1}
        state={{ sorting: [], pagination: { pageIndex: 0, pageSize: 25 }, columnFilters: [] }}
        onSortingChange={() => {}}
        onPaginationChange={() => {}}
        onColumnFiltersChange={() => {}}
        actions={(row) => (
          <button type="button" onClick={() => edited.push(row)}>Edit row</button>
        )}
        emptyState={<p>Nothing here</p>}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit row" }));
    expect(edited).toEqual([{ id: 3, name: "dana" }]);

    rerender(
      <DataGrid
        columns={columns}
        grid={grid}
        data={[]}
        rowCount={0}
        state={{ sorting: [], pagination: { pageIndex: 0, pageSize: 25 }, columnFilters: [] }}
        onSortingChange={() => {}}
        onPaginationChange={() => {}}
        onColumnFiltersChange={() => {}}
        isLoading={false}
        emptyState={<p>Nothing here</p>}
      />,
    );
    expect(screen.getByText("Nothing here")).toBeDefined();
  });
});
