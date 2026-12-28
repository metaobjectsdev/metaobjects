/**
 * Runtime screens (`<MetaList>`, `<MetaRecord>`, `<MetaForm>`, `<MetaModelProvider>`) with zero
 * generated per-entity code, tested against an in-memory HTTP handler that follows the shared REST
 * API contract (`docs/features/api-contract.md`) and serves the canonical effective `/_meta`
 * document of `fixtures/screen-map-conformance/model.json`.
 *
 * Each language port's own `meta-endpoint-screens` test checks that its server serves this exact
 * effective `/_meta` document; this test checks the browser screens against an in-memory server
 * speaking the shared contract.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { MetaDataLoader, canonicalSerializeEffective } from "@metaobjectsdev/metadata";
import {
  buildPlacesDescriptor, defineScreens, loadMetaModel, recordsChanged,
  type EntityFetcher,
} from "@metaobjectsdev/runtime-web";
import { MetaForm, MetaModelProvider, MetaRecord, ScreensProvider } from "@metaobjectsdev/react";
import { MetaList } from "@metaobjectsdev/tanstack";

afterEach(() => {
  cleanup();
});

const REPO_ROOT = resolve(import.meta.dir, "../../..");

type Row = Record<string, unknown>;

interface ContractServerHarness {
  readonly fetcher: EntityFetcher;
  readonly orders: Row[];
  readonly requests: string[];
}

/**
 * In-memory HTTP handler speaking the shared REST API contract (`docs/features/api-contract.md`)
 * and serving the canonical effective `/_meta` document.
 */
function createInMemoryContractServer(metaJson: string): ContractServerHarness {
  const customers: Row[] = [
    { id: 1, name: "Acme Corp" },
    { id: 2, name: "Beacon Labs" },
  ];
  const orders: Row[] = [
    { id: 10, customerId: 1, orderNumber: "ORD-010", email: "ops@acme.test", externalUrl: "https://acme.test/10", status: "draft" },
  ];
  let nextId = 11;
  const requests: string[] = [];

  const fetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
    const method = (init?.method ?? "GET").toUpperCase();
    requests.push(`${method} ${path}`);
    const url = new URL(path, "http://localhost");
    const pathname = url.pathname;
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Row) : undefined;

    if (method === "GET" && pathname === "/_meta") {
      return JSON.parse(metaJson) as T;
    }
    if (method === "GET" && pathname === "/customers") {
      const inParam = url.searchParams.get("filter[id][in]");
      const search = url.searchParams.get("search")?.toLowerCase();
      let matched = [...customers];
      if (inParam) {
        const wanted = new Set(inParam.split(",").map((s) => Number(s.trim())));
        matched = matched.filter((c) => wanted.has(Number(c["id"])));
      }
      if (search) {
        matched = matched.filter((c) => String(c["name"]).toLowerCase().includes(search));
      }
      return (url.searchParams.get("withCount") === "1" ? { rows: matched, total: matched.length } : matched) as T;
    }
    if (method === "GET" && pathname.startsWith("/customers/")) {
      const id = Number(pathname.slice("/customers/".length));
      const found = customers.find((c) => c["id"] === id);
      if (!found) throw Object.assign(new Error("Not found"), { status: 404, body: { error: "not_found" } });
      return found as T;
    }
    if (method === "GET" && pathname === "/orders") {
      return (url.searchParams.get("withCount") === "1" ? { rows: [...orders], total: orders.length } : [...orders]) as T;
    }
    if (method === "POST" && pathname === "/orders") {
      const created: Row = { id: nextId++, status: "draft", ...body };
      orders.push(created);
      return created as T;
    }
    const orderMatch = pathname.match(/^\/orders\/(\d+)(?:\/([a-zA-Z]+))?$/);
    if (orderMatch) {
      const id = Number(orderMatch[1]);
      const action = orderMatch[2];
      const idx = orders.findIndex((o) => o["id"] === id);
      if (idx < 0) throw Object.assign(new Error("Not found"), { status: 404, body: { error: "not_found" } });
      if (method === "GET" && action === undefined) return { ...orders[idx]! } as T;
      if (method === "PATCH" && action === undefined) {
        orders[idx] = { ...orders[idx]!, ...body };
        return { ...orders[idx]! } as T;
      }
      if (method === "POST" && action === "cancel") {
        orders[idx] = { ...orders[idx]!, status: "cancelled" };
        return { ...orders[idx]! } as T;
      }
    }
    throw new Error(`Unhandled ${method} ${path}`);
  };

  return { fetcher, orders, requests };
}

describe("runtime screens against an in-memory server following the API contract", () => {
  test("list, create validation + save, edit save, and record transition work from served /_meta", async () => {
    const raw = readFileSync(resolve(REPO_ROOT, "fixtures/screen-map-conformance/model.json"), "utf8");
    const loaded = await MetaDataLoader.fromString(raw, "json", { strict: true });
    expect(loaded.errors).toEqual([]);
    const canonicalMetaJson = canonicalSerializeEffective(loaded.root);

    const server = createInMemoryContractServer(canonicalMetaJson);
    const servedDoc = await server.fetcher<unknown>("/_meta");
    const model = loadMetaModel(servedDoc);

    // Served model holds groups, views, and places.
    const places = buildPlacesDescriptor(model);
    expect(places.places.map((p) => p.name)).toEqual(
      expect.arrayContaining(["Order.list", "Order.brief", "Order.view", "Order.create", "Order.update", "today", "importOrders"]),
    );

    const screens = defineScreens({ fetcher: server.fetcher });

    // 1. <MetaList> renders seeded orders and resolves Customer reference via filter[id][in].
    const listView = render(
      <ScreensProvider screens={screens}>
        <MetaModelProvider model={model}>
          <MetaList entity="Order" />
        </MetaModelProvider>
      </ScreensProvider>,
    );
    await waitFor(() => {
      expect(listView.container.textContent).toContain("ORD-010");
      expect(listView.container.textContent).toContain("Acme Corp");
    });
    expect(server.requests.some((r) => r.includes("/customers?") && r.includes("filter%5Bid%5D%5Bin%5D=1"))).toBe(true);
    cleanup();

    // 2. <MetaForm> create: browser validation stops empty required orderNumber, then POSTs a new row.
    const createdRows: Row[] = [];
    const createView = render(
      <ScreensProvider screens={screens}>
        <MetaModelProvider model={model}>
          <MetaForm entity="Order" mode="create" initialValues={{ customerId: 2 }} onDone={(row) => { recordsChanged(); createdRows.push(row); }} />
        </MetaModelProvider>
      </ScreensProvider>,
    );
    fireEvent.click(createView.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(createView.container.textContent).toContain("Order Number is required"));
    expect(server.requests.filter((r) => r.startsWith("POST /orders"))).toEqual([]);

    fireEvent.change(createView.getByLabelText("Order Number"), { target: { value: "ORD-NEW" } });
    fireEvent.click(createView.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(createdRows).toHaveLength(1));
    const createdId = Number(createdRows[0]!["id"]);
    expect(server.orders.find((o) => o["id"] === createdId)?.["orderNumber"]).toBe("ORD-NEW");
    cleanup();

    // 3. <MetaForm> update: loads created row via GET and PATCHes edited orderNumber.
    let updated = false;
    const editView = render(
      <ScreensProvider screens={screens}>
        <MetaModelProvider model={model}>
          <MetaForm entity="Order" mode="update" id={createdId} onDone={() => { updated = true; }} />
        </MetaModelProvider>
      </ScreensProvider>,
    );
    await waitFor(() => expect((editView.getByLabelText("Order Number") as HTMLInputElement).value).toBe("ORD-NEW"));
    fireEvent.change(editView.getByLabelText("Order Number"), { target: { value: "ORD-UPDATED" } });
    fireEvent.click(editView.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(updated).toBe(true));
    expect(server.orders.find((o) => o["id"] === createdId)?.["orderNumber"]).toBe("ORD-UPDATED");
    cleanup();

    // 4. <MetaRecord> renders the updated record, batched Customer reference, and runs the `cancel` transition.
    const recView = render(
      <ScreensProvider screens={screens}>
        <MetaModelProvider model={model}>
          <MetaRecord entity="Order" id={createdId} />
        </MetaModelProvider>
      </ScreensProvider>,
    );
    await waitFor(() => {
      expect(recView.container.textContent).toContain("ORD-UPDATED");
      expect(recView.container.textContent).toContain("Beacon Labs");
    });
    fireEvent.click(recView.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(server.orders.find((o) => o["id"] === createdId)?.["status"]).toBe("cancelled"));
  });
});
