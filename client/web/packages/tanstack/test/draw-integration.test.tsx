import "./setup.js";
import { describe, test, expect, afterEach } from "bun:test";
import { render, cleanup } from "@testing-library/react";
import type { ColumnDef } from "@tanstack/react-table";
import {
  defineScreens,
  sharedScreensContext,
  type DrawRenderer,
  type EntityFetcher,
  type GridConfig,
  type ScreenDraw,
  type ScreensConfig,
} from "@metaobjectsdev/runtime-web";
import { createContext, type ReactNode } from "react";
import { EntityGrid } from "../src/entity-grid.js";

afterEach(() => { cleanup(); });

const ScreensContext = sharedScreensContext(() => createContext<ScreensConfig<any> | null>(null));

type Row = { id: number; status: string; active: boolean };
const columns: ColumnDef<Row>[] = [
  { id: "status", accessorKey: "status", header: "Status", meta: { view: "badge" } },
  { id: "active", accessorKey: "active", header: "Active", meta: { view: "checkbox" } },
];
const grid: GridConfig = { name: "default", pageSize: 25, filterable: false };
const state = { sorting: [], pagination: { pageIndex: 0, pageSize: 25 }, columnFilters: [] };
const noop = () => {};
const fetcher: EntityFetcher = async <T,>() => ({} as T);

describe("EntityGrid reads defineScreens({ draw })", () => {
  test("without a shared file, built-in views keep today's drawing and app-owned views fall back to text", () => {
    const { container } = render(
      <EntityGrid
        columns={columns}
        grid={grid}
        data={[{ id: 1, status: "completed", active: true }]}
        rowCount={1}
        state={state}
        onSortingChange={noop}
        onPaginationChange={noop}
        onColumnFiltersChange={noop}
      />,
    );
    const cells = Array.from(container.querySelectorAll("tbody td")).map((td) => td.textContent);
    expect(cells).toEqual(["completed", "Yes"]);
  });

  test("reads draw from the shared ScreensContext and updates when the drawing changes", () => {
    const screensV1 = defineScreens<{ draw: "badge" | "checkbox"; render: DrawRenderer<any, ReactNode> }>({
      fetcher,
      draw: {
        badge: (v) => <span data-v="1">V1:{String(v)}</span>,
      },
    });
    const screensV2 = defineScreens<{ draw: "badge" | "checkbox"; render: DrawRenderer<any, ReactNode> }>({
      fetcher,
      draw: {
        badge: { cell: (v) => <strong data-v="2">V2:{String(v)}</strong> },
      },
    });

    const { container, rerender } = render(
      <ScreensContext.Provider value={screensV1}>
        <EntityGrid
          columns={columns}
          grid={grid}
          data={[{ id: 1, status: "completed", active: true }]}
          rowCount={1}
          state={state}
          onSortingChange={noop}
          onPaginationChange={noop}
          onColumnFiltersChange={noop}
        />
      </ScreensContext.Provider>,
    );
    expect(container.querySelector('[data-v="1"]')?.textContent).toBe("V1:completed");
    // Unoverridden built-in view keeps today's drawing.
    expect(container.querySelectorAll("tbody td")[1]?.textContent).toBe("Yes");

    rerender(
      <ScreensContext.Provider value={screensV2}>
        <EntityGrid
          columns={columns}
          grid={grid}
          data={[{ id: 1, status: "completed", active: true }]}
          rowCount={1}
          state={state}
          onSortingChange={noop}
          onPaginationChange={noop}
          onColumnFiltersChange={noop}
        />
      </ScreensContext.Provider>,
    );
    expect(container.querySelector('[data-v="2"]')?.textContent).toBe("V2:completed");
  });

  test("a draw entry covering only form/record leaves the grid falling back to text", () => {
    const draw: ScreenDraw<string, DrawRenderer<any, ReactNode>> = {
      badge: { form: (v) => <span data-form="1">{String(v)}</span> },
    };
    const { container } = render(
      <EntityGrid
        columns={columns}
        grid={grid}
        data={[{ id: 1, status: "pending", active: false }]}
        rowCount={1}
        state={state}
        onSortingChange={noop}
        onPaginationChange={noop}
        onColumnFiltersChange={noop}
        draw={draw}
      />,
    );
    expect(container.querySelector('[data-form="1"]')).toBeNull();
    expect(container.querySelectorAll("tbody td")[0]?.textContent).toBe("pending");
  });

  test("draw can override a built-in view on the grid surface", () => {
    const draw: ScreenDraw<string, DrawRenderer<any, ReactNode>> = {
      checkbox: (v) => <span data-chk="custom">{v ? "ON" : "OFF"}</span>,
    };
    const { container } = render(
      <EntityGrid
        columns={columns}
        grid={grid}
        data={[{ id: 1, status: "pending", active: true }]}
        rowCount={1}
        state={state}
        onSortingChange={noop}
        onPaginationChange={noop}
        onColumnFiltersChange={noop}
        draw={draw}
      />,
    );
    expect(container.querySelector('[data-chk="custom"]')?.textContent).toBe("ON");
  });
});
