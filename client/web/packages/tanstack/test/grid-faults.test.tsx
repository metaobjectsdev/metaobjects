// The faults of the released grid, each driven the way a person would meet it.
import "./setup.js";
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ColumnDef } from "@tanstack/react-table";
import { EntityGrid, type EntityGridProps } from "../src/entity-grid.js";

afterEach(() => { cleanup(); });

type Row = { id: number; name: string; status: string; help: string };
const rows: Row[] = [{ id: 1, name: "Ann", status: "OPEN", help: "/help/1" }];
const columns: ColumnDef<Row>[] = [
  { id: "name", accessorKey: "name", header: "Name", meta: { view: "text" } },
  { id: "status", accessorKey: "status", header: "Status", meta: { view: "dropdown", renderer: "badge", sortable: false } },
  { id: "help", accessorKey: "help", header: "Help", meta: { view: "hotlink", sortable: false } },
];

function draw(props: Partial<EntityGridProps<Row>> = {}) {
  return render(
    <EntityGrid<Row>
      columns={columns}
      grid={{ name: "default", pageSize: 25, filterable: false }}
      data={rows}
      rowCount={1}
      state={{ sorting: [], pagination: { pageIndex: 0, pageSize: 25 }, columnFilters: [] }}
      onSortingChange={() => {}}
      onPaginationChange={() => {}}
      onColumnFiltersChange={() => {}}
      {...props}
    />,
  );
}

describe("the grid", () => {
  test("a failed read is said, not drawn as an empty table", () => {
    draw({ data: [], rowCount: undefined, error: new Error("HTTP 500") });
    expect(screen.getByRole("alert").textContent).not.toBe("");
  });

  test("a read in progress is told to assistive technology", () => {
    const { container } = draw({ data: [], rowCount: undefined, isLoading: true });
    expect(container.querySelector("[aria-busy=true]")).not.toBeNull();
    expect(screen.getByRole("status").textContent).toMatch(/loading/i);
  });

  test("a header sorts from the keyboard, and says its order", () => {
    let sorted = 0;
    draw({
      onSortingChange: () => { sorted++; },
      state: { sorting: [{ id: "name", desc: true }], pagination: { pageIndex: 0, pageSize: 25 }, columnFilters: [] },
    });
    // A button is what makes Enter and Space work.
    fireEvent.click(screen.getByRole("button", { name: /^Name/ }));
    expect(sorted).toBe(1);
    expect(screen.getByRole("columnheader", { name: /^Name/ }).getAttribute("aria-sort")).toBe("descending");
  });

  test("a row opens from the keyboard", () => {
    const opened: Row[] = [];
    draw({ onRowClick: (row) => { opened.push(row); } });
    const row = screen.getAllByRole("row")[1]!;
    expect(row.getAttribute("tabindex")).toBe("0");
    fireEvent.keyDown(row, { key: "Enter" });
    expect(opened).toEqual(rows);
  });

  test("a column that asks for a badge is drawn as one", () => {
    const { container } = draw();
    const cell = Array.from(container.querySelectorAll("tbody td")).find((td) => td.textContent === "OPEN")!;
    expect(cell.querySelector("span")).not.toBeNull();
  });

  test("an address inside the application is a link", () => {
    draw();
    expect(screen.getByRole("link", { name: "/help/1" }).getAttribute("href")).toBe("/help/1");
  });
});
