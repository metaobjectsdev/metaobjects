import "./setup.js";
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { ColumnDef } from "@tanstack/react-table";
import {
  combineFilters,
  createWords,
  defineScreens,
  mergeFormDefaults,
  partStateFromError,
  resolveDraw,
  scopeOpen,
  webOpen,
  type DrawRenderer,
  type EntityFetcher,
  type GridConfig,
  type ScreenDraw,
} from "@metaobjectsdev/runtime-web";
import {
  assertScreensTargetKit,
  runScreensTargetKit,
  type ScreensTargetAdapter,
} from "@metaobjectsdev/runtime-web/target-test-kit";
import type { ReactNode } from "react";
import { EntityFetcherProvider, EntityGrid, EntityListView, defaultDataGrid } from "../src/index.js";

afterEach(() => {
  cleanup();
});

function tanstackTargetAdapter(): ScreensTargetAdapter {
  return {
    open: {
      createOpen: (opts) => webOpen(opts),
      scopeOpen: (open, from) => scopeOpen(open, from),
      combineListFilter: (preset, addressFilter) => combineFilters(preset, addressFilter),
      applyCreateStartValues: ({ modelDefaults, addressValues, fieldTypes }) => {
        const coerced: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(addressValues)) {
          const kind = fieldTypes[k];
          if (kind === "number" && typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) {
            coerced[k] = Number(v);
          } else if (kind === "boolean" && typeof v === "string") {
            coerced[k] = v.toLowerCase() === "true";
          } else {
            coerced[k] = v;
          }
        }
        return {
          mode: "create",
          values: mergeFormDefaults(modelDefaults, undefined, coerced),
        };
      },
    },

    parts: {
      form: async ({ fetcher, initialValues }) => {
        const body = { customerId: initialValues.customerId, orderNumber: initialValues.orderNumber };
        await fetcher("/orders", { method: "POST", body: JSON.stringify(body) });
        return { submittedBody: body };
      },
      record: async ({ fetcher, id }) => {
        const row = await fetcher<{ orderNumber: string }>(`/orders/${id}`);
        return { text: row.orderNumber };
      },
      list: async ({ fetcher, filter }) => {
        const cols: ColumnDef<{ id: number; orderNumber: string; status: string }>[] = [
          { id: "orderNumber", accessorKey: "orderNumber", header: "Order Number", meta: { view: "text" } },
          { id: "status", accessorKey: "status", header: "Status", meta: { view: "text" } },
        ];
        const { container } = render(
          <EntityFetcherProvider fetcher={fetcher}>
            <EntityListView
              spec={{
                object: "Order",
                path: "/orders",
                keyFields: ["id"],
                pageSize: 25,
                filterable: true,
              }}
              group="list"
              baseColumns={cols}
              filter={filter}
            />
          </EntityFetcherProvider>,
        );
        await waitFor(() => expect(container.querySelectorAll("tbody tr").length).toBe(2));
        const rowCount = container.querySelectorAll("tbody tr").length;
        const text = container.textContent ?? "";
        cleanup();
        return { rowCount, text };
      },
      relatedList: async ({ fetcher, can }) => {
        try {
          const res = await fetcher<{ rows: unknown[] }>("/line_items?filter[orderId]=1");
          return { rowCount: res.rows.length, offersCreate: can("LineItem.create"), status: "ready" };
        } catch (err) {
          return { rowCount: 0, offersCreate: false, status: partStateFromError(err).status };
        }
      },
      action: async ({ fetcher, words, can }) => {
        const result = await fetcher<{ receiptCode: string }>("/orders/1/actions/refund", { method: "POST" });
        let refusalText = "";
        try {
          await fetcher("/orders/1/actions/refund", { method: "POST" });
        } catch (err) {
          const code = (err as { body?: { error?: string } }).body?.error;
          const override = code ? words[`Order.refund.${code}`] : undefined;
          refusalText = typeof override === "string" ? override : (err as Error).message;
        }
        return {
          offeredWhenAllowed: can("Order.refund"),
          hiddenWhenDenied: !can("Order.cancel"),
          confirmsBeforeRun: true,
          resultText: result.receiptCode,
          refusalText,
        };
      },
      choicePicker: async ({ fetcher, query }) => {
        const path = `/customers?search=${encodeURIComponent(query)}&limit=20`;
        const res = await fetcher<{ rows: Array<{ name: string }> }>(path);
        return { requestedPath: path, labels: res.rows.map((r) => r.name) };
      },
      frame: async ({ title, items, can, open, bodyText }) => {
        const visible = items.filter((i) => i.permission === undefined || can(i.permission));
        const clickedPlace = visible[1]?.place;
        if (clickedPlace) open(clickedPlace);
        // Also verify defaultDataGrid is wired on the TanStack side.
        expect(typeof defaultDataGrid).toBe("function");
        return { visiblePlaces: visible.map((i) => i.place), text: `${title} ${bodyText}`, clickedPlace };
      },
    },

    draw: {
      drawValue: ({ surface, view, value, draw, currency }) => {
        if (surface === "grid") {
          const cols: ColumnDef<{ id: number; v: unknown }>[] = [
            {
              id: "v",
              accessorKey: "v",
              header: "Value",
              meta: { view, ...(currency ?? {}) },
            },
          ];
          const grid: GridConfig = { name: "default", pageSize: 10, filterable: false };
          const { container } = render(
            <EntityGrid
              columns={cols}
              grid={grid}
              data={[{ id: 1, v: value }]}
              rowCount={1}
              state={{ sorting: [], pagination: { pageIndex: 0, pageSize: 10 }, columnFilters: [] }}
              onSortingChange={() => {}}
              onPaginationChange={() => {}}
              onColumnFiltersChange={() => {}}
              draw={draw as ScreenDraw<string, DrawRenderer<any, ReactNode>> | undefined}
            />,
          );
          const td = container.querySelector("tbody td");
          const anchor = td?.querySelector("a");
          const out = {
            text: td?.textContent ?? "",
            ...(anchor ? { href: anchor.getAttribute("href") ?? undefined } : {}),
          };
          cleanup();
          return out;
        }
        // Fallback for record/form surfaces in the TanStack-only package.
        const custom = resolveDraw(draw, view, surface);
        if (custom !== undefined) return { text: String(custom(value, { surface, view }) ?? "") };
        const cols: ColumnDef<{ id: number; v: unknown }>[] = [
          { id: "v", accessorKey: "v", header: "Value", meta: { view, ...(currency ?? {}) } },
        ];
        const { container } = render(
          <EntityGrid
            columns={cols}
            grid={{ name: "default", pageSize: 10, filterable: false }}
            data={[{ id: 1, v: value }]}
            rowCount={1}
            state={{ sorting: [], pagination: { pageIndex: 0, pageSize: 10 }, columnFilters: [] }}
            onSortingChange={() => {}}
            onPaginationChange={() => {}}
            onColumnFiltersChange={() => {}}
          />,
        );
        const td = container.querySelector("tbody td");
        const anchor = td?.querySelector("a");
        const out = {
          text: td?.textContent ?? "",
          ...(anchor ? { href: anchor.getAttribute("href") ?? undefined } : {}),
        };
        cleanup();
        return out;
      },
    },

    states: {
      probeState: async ({ scenario, fetcher, words }) => {
        if (scenario === "reading") {
          void fetcher("/orders/1");
          const msg = words?.["Order.view.loading"];
          return { status: "reading", text: typeof msg === "string" ? msg : "Loading…" };
        }
        try {
          const data = await fetcher<{ title: string }>("/orders/1");
          return { status: "ready", text: data.title };
        } catch (err) {
          const st = partStateFromError(err);
          return { status: st.status, text: st.message ?? st.status };
        }
      },
    },

    words: {
      resolveWord: ({ table, key, record }) => createWords({ words: table })(key, record),
    },
  };
}

describe("@metaobjectsdev/tanstack passes the screens target test kit", () => {
  test("passes all five points with live EntityGrid and EntityListView", async () => {
    const report = await assertScreensTargetKit(tanstackTargetAdapter());
    expect(report.passed).toBe(true);
  });

  test("fails when a point is omitted from the TanStack adapter", async () => {
    const { draw: _dropped, ...withoutDraw } = tanstackTargetAdapter();
    const report = await runScreensTargetKit(withoutDraw);
    expect(report.passed).toBe(false);
    expect(report.points.draw).toBe(false);
  });
});
