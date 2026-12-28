import "./setup.js";
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { defineScreens, loadMetaModel, type EntityFetcher } from "@metaobjectsdev/runtime-web";
import { EntityFetcherProvider } from "../src/entity-fetcher.js";
import type { ListActionFormProps } from "../src/list-view.js";
import { MetaList, MetaModelProvider, columnsFromDescriptor } from "../src/meta-list.js";

afterEach(() => { cleanup(); });

// Effective `/_meta` document as served by the backend (no server loader needed in the browser).
const SHOP_EFFECTIVE_META = {
  "metadata.root": {
    package: "shop",
    children: [
      {
        "object.entity": {
          name: "Customer",
          children: [
            { "source.rdb": { "@table": "customers" } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "name", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Order",
          children: [
            { "source.rdb": { "@table": "orders" } },
            { "field.long": { name: "id", "@sortable": true, children: [{ "view.hotlink": { name: "link", "@opens": "view" } }] } },
            { "field.long": { name: "customerId", "@filterable": true } },
            { "field.string": { name: "code", "@filterable": true, "@sortable": true } },
            {
              "field.enum": {
                name: "status",
                "@values": ["OPEN", "SHIPPED"],
                "@default": "OPEN",
                "@filterable": true,
                children: [{ "transition.action": { name: "ship", "@from": ["OPEN"], "@to": "SHIPPED" } }],
              },
            },
            { "field.currency": { name: "total", "@currency": "USD" } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
            { "identity.reference": { name: "fkCustomer", "@fields": ["customerId"], "@references": "Customer" } },
            { "layout.dataGrid": { name: "list", "@pageSize": 10, "@filterable": true } },
            { "group.views": { name: "list", "@views": ["id.link", "customerId", "code", "status", "total", "ship", "noteOrder"] } },
            { "group.views": { name: "brief", "@views": ["code", "status"] } },
          ],
        },
      },
      {
        "object.value": {
          name: "NoteInput",
          children: [
            { "field.long": { name: "id", extends: "shop::Order.id" } },
            { "field.string": { name: "note", "@required": true } },
          ],
        },
      },
      {
        "api.operational": {
          name: "ShopApi",
          children: [{ "operation.command": { name: "noteOrder", "@inputRef": "NoteInput" } }],
        },
      },
    ],
  },
};

function NoteForm({ onSubmit }: ListActionFormProps) {
  return (
    <button type="button" onClick={() => void onSubmit({ note: "urgent" })}>
      Submit Note
    </button>
  );
}

describe("<MetaList> + <MetaModelProvider>", () => {
  test("renders rows, resolves batched references, switches groups, runs transitions and command forms from /_meta", async () => {
    const model = loadMetaModel(SHOP_EFFECTIVE_META);
    const calls: Array<{ path: string; method: string; body?: unknown }> = [];
    const opened: unknown[][] = [];

    const fetcher = (async (path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const decoded = decodeURIComponent(path);
      calls.push({ path: decoded, method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (method === "POST" && decoded === "/orders/1/ship") {
        return { id: 1, customerId: 10, code: "ORD-1", status: "SHIPPED", total: 1250 };
      }
      if (method === "POST" && decoded === "/orders/1/noteOrder") {
        return { id: 1, customerId: 10, code: "ORD-1", status: "OPEN", total: 1250 };
      }
      if (decoded.startsWith("/customers")) {
        return { rows: [{ id: 10, name: "Acme Corp" }], total: 1 };
      }
      return {
        rows: [
          { id: 1, customerId: 10, code: "ORD-1", status: "OPEN", total: 1250 },
          { id: 2, customerId: 10, code: "ORD-2", status: "SHIPPED", total: 499 },
        ],
        total: 2,
      };
    }) as EntityFetcher;

    const open = Object.assign((...args: unknown[]) => { opened.push(args); }, {
      href: (place: string, key?: unknown) => `#/${place}/${String(key ?? "")}`,
    });
    const screens = defineScreens({
      fetcher,
      open: open as never,
    } as never);

    const { rerender } = render(
      <EntityFetcherProvider fetcher={fetcher}>
        <MetaModelProvider model={model}>
          <MetaList
            entity="Order"
            screens={screens}
            actionForm={(inputObject) => (inputObject === "NoteInput" ? NoteForm : undefined)}
          />
        </MetaModelProvider>
      </EntityFetcherProvider>,
    );

    // Rows load, currency formats, and customerId resolves via batched /customers lookup.
    await waitFor(() => {
      expect(screen.getByText("ORD-1")).toBeTruthy();
      expect(screen.getByText("$12.50")).toBeTruthy();
      expect(screen.getAllByText("Acme Corp")).toHaveLength(2);
    });

    // Clicking the id.link hotlink opens Order.view with key 1.
    fireEvent.click(screen.getByRole("link", { name: "1" }));
    expect(opened[0]).toEqual(["Order.view", 1]);

    // Row transition action `ship` is offered on OPEN row 1 and fires POST /orders/1/ship.
    fireEvent.click(screen.getByRole("button", { name: "Ship" }));
    await waitFor(() => {
      expect(calls.some((c) => c.method === "POST" && c.path === "/orders/1/ship")).toBe(true);
    });

    // Command with inputObject opens its resolved actionForm and submits POST /orders/1/noteOrder.
    fireEvent.click(screen.getAllByRole("button", { name: "Note Order" })[0]!);
    fireEvent.click(await screen.findByRole("button", { name: "Submit Note" }));
    await waitFor(() => {
      expect(calls.some((c) => c.method === "POST" && c.path === "/orders/1/noteOrder")).toBe(true);
    });

    // Switching to the `brief` group shows only Code and Status columns.
    rerender(
      <EntityFetcherProvider fetcher={fetcher}>
        <MetaModelProvider model={model}>
          <MetaList entity="Order" group="brief" screens={screens} />
        </MetaModelProvider>
      </EntityFetcherProvider>,
    );
    await waitFor(() => {
      expect(screen.queryByText("$12.50")).toBeNull();
      expect(screen.getByText("ORD-1")).toBeTruthy();
    });
  });

  test("columnsFromDescriptor maps column metadata cleanly and throws without model", () => {
    const cols = columnsFromDescriptor([
      { id: "code", accessorKey: "code", header: "Code", view: "text", sortable: true },
    ]);
    expect(cols).toEqual([
      { id: "code", accessorKey: "code", header: "Code", meta: { view: "text", sortable: true } },
    ]);
    expect(() => render(<MetaList entity="Order" />)).toThrow("<MetaList> requires a `model` prop");
  });
});
