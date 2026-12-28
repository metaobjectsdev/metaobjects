/**
 * The whole page: model-driven menu, routes, permissions (`canOpen`), typed `useOpen` hand
 * page (`TodayPage`), and free arrows — plus live metadata reload and replacing the model
 * with unrelated entities.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor, within, type RenderResult } from "@testing-library/react";
import { memoryAddress, type MemoryAddressAdapter } from "@metaobjectsdev/runtime-web";
import { App } from "../src/client/app";
import type { DemoRole } from "../src/client/screens";
import { API_PREFIX, buildApp } from "../src/server/app";
import { openRuntime } from "../src/server/runtime";
import { headers, inProcess, tableRows, type Transport } from "./client-helpers";
import { copyProject, openDemo, type Demo, type ProjectCopy } from "./helpers";

let project: ProjectCopy;
let demo: Demo;
let transport: Transport;
beforeEach(async () => {
  project = copyProject();
  demo = await openDemo({ projectDir: project.dir });
  transport = inProcess(demo.app);
});
afterEach(async () => {
  cleanup();
  await demo.close();
  project.remove();
});

async function openApp(opts: { url?: string; role?: DemoRole; pollMs?: number } = {}): Promise<{ view: RenderResult; addr: MemoryAddressAdapter }> {
  const addr = memoryAddress(opts.url ?? "/");
  const view = render(
    <App
      fetcher={transport.fetcher}
      baseUrl={API_PREFIX}
      pollMs={opts.pollMs ?? 20}
      role={opts.role ?? "manager"}
      address={addr}
    />,
  );
  await waitFor(() => expect(view.queryByText("Loading the model…")).toBeNull());
  return { view, addr };
}

const navLinks = (view: RenderResult): string[] =>
  [...view.getByRole("navigation", { name: "Navigation" }).querySelectorAll("a")].map((a) => a.textContent ?? "");
const main = (view: RenderResult): HTMLElement => view.getByRole("main");
const settled = (view: RenderResult): Promise<void> =>
  waitFor(() => expect(main(view).querySelector("tbody tr")).not.toBeNull());

describe("model-driven menu, routes, and free arrows", () => {
  test("the menu comes from the workshop frame in order, with Catalog as a section and real links", async () => {
    const { view, addr } = await openApp();
    // Landing page is Today (first allowed entry in the workshop frame).
    await waitFor(() => expect(addr.current()).toBe("/today"));
    expect(navLinks(view)).toEqual(["Today", "Work Orders", "Customers", "Parts", "Technicians", "Work Order Lines"]);
    const nav = view.getByRole("navigation", { name: "Navigation" });
    expect(within(nav).getByText("Catalog")).toBeDefined();
    // Custom path override in screens.tsx (`Customer.list: { path: "/clients" }`).
    expect(within(nav).getByText("Customers").getAttribute("href")).toBe("/clients");

    // Clicking Parts navigates to `/parts` and renders the Part grid.
    fireEvent.click(within(nav).getByText("Parts"));
    await waitFor(() => expect(addr.current()).toBe("/parts"));
    await waitFor(() => expect(headers(main(view))).toEqual(["Sku", "Name", "Unit Price Cents", "Stock Qty", "Discontinued"]));
    await settled(view);
    expect(tableRows(main(view))).toHaveLength(6);
  });

  test("row -> record -> edit -> save -> record, and related lists work through routes", async () => {
    const { view, addr } = await openApp({ url: "/work_orders" });
    await waitFor(() => expect(within(main(view)).getByText("Replace oven conveyor bearing")).toBeDefined());

    // Free arrow: row click -> record (`/work_orders/<id>`).
    fireEvent.click(within(main(view)).getByText("Replace oven conveyor bearing"));
    await waitFor(() => expect(addr.current()).toMatch(/^\/work_orders\/\d+$/));
    const recordUrl = addr.current();
    await waitFor(() => expect(within(main(view)).getByRole("button", { name: /edit/i })).toBeDefined());

    // Related list (`lines`) on the record page shows the 2 lines of this work order.
    const lines = within(main(view)).getByLabelText("Work Order Line list");
    await waitFor(() => expect(tableRows(lines).map((row) => row[1])).toEqual(["BRG-6204", "BLT-M8-40"]));

    // Free arrow: record -> edit (`/work_orders/<id>/edit`).
    fireEvent.click(within(main(view)).getByRole("button", { name: /edit/i }));
    await waitFor(() => expect(addr.current()).toBe(`${recordUrl}/edit`));
    await waitFor(() =>
      expect((within(main(view)).getByLabelText("Title") as HTMLInputElement).value).toBe("Replace oven conveyor bearing"),
    );

    // Free arrow: saved -> back to record.
    fireEvent.change(within(main(view)).getByLabelText("Title"), { target: { value: "Replace conveyor bearing (checked)" } });
    fireEvent.click(within(main(view)).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(addr.current()).toBe(recordUrl));
    await waitFor(() => expect(within(main(view)).getByText("Replace conveyor bearing (checked)")).toBeDefined());
  });

  test("list -> create -> saved -> record, and outside deep link reaches a record", async () => {
    const { view, addr } = await openApp({ url: "/clients" });
    await waitFor(() => expect(headers(main(view))).toEqual(["Name", "Email", "Tier", "Active"]));

    // Free arrow: list -> create (`/customers/new`).
    fireEvent.click(within(main(view)).getAllByText("New Customer")[0]!);
    await waitFor(() => expect(addr.current()).toBe("/customers/new"));
    fireEvent.change(within(main(view)).getByLabelText("Name"), { target: { value: "Aardvark Tooling" } });
    fireEvent.click(within(main(view)).getByRole("button", { name: "Create" }));

    // Free arrow: saved -> record (`/customers/<newId>`).
    await waitFor(() => expect(addr.current()).toMatch(/^\/customers\/\d+$/));
    const createdUrl = addr.current();
    await waitFor(() => expect(within(main(view)).getByText("Aardvark Tooling")).toBeDefined());

    cleanup();

    // Outside deep link directly to the created record reaches it.
    const deep = await openApp({ url: createdUrl });
    await waitFor(() => expect(within(main(deep.view)).getByText("Aardvark Tooling")).toBeDefined());
  });

  test("restricted role hides disallowed entries, lands on first allowed place, and refuses denied addresses", async () => {
    const { view, addr } = await openApp({ url: "/", role: "parts" });
    // First allowed entry for `parts` clerk is Parts (`/parts`).
    await waitFor(() => expect(addr.current()).toBe("/parts"));
    expect(navLinks(view)).toEqual(["Parts", "Technicians"]);
    const nav = view.getByRole("navigation", { name: "Navigation" });
    expect(within(nav).queryByText("Today")).toBeNull();
    expect(within(nav).queryByText("Work Orders")).toBeNull();
    expect(within(nav).queryByText("Customers")).toBeNull();
    expect(within(nav).queryByText("Work Order Lines")).toBeNull();

    // No "New Part" button for a read-only parts clerk.
    await settled(view);
    expect(within(main(view)).queryByText("New Part")).toBeNull();

    // Visiting a disallowed URL directly answers as "Not allowed".
    act(() => {
      addr.push("/clients");
    });
    await waitFor(() => expect(within(main(view)).getByText("Not allowed")).toBeDefined());
  });
});

describe("the metadata changes while the page is open", () => {
  test("a new field, column and entity appear, with nothing regenerated", async () => {
    const { view } = await openApp({ url: "/parts" });
    await waitFor(() => expect(headers(main(view))).toContain("Stock Qty"));

    project.editModel(
      "- field.boolean: { name: discontinued, required: true, default: false, filterable: true }",
      "- field.boolean: { name: discontinued, required: true, default: false, filterable: true }\n          - field.int: { name: warrantyMonths, filterable: true, sortable: true }",
    );
    project.editModel("columns: [sku, name, unitPriceCents, stockQty, discontinued]", "columns: [sku, name, warrantyMonths]");
    project.appendModel(`
    - object.entity:
        name: Supplier
        children:
          - source.rdb: { table: suppliers }
          - field.long: { name: id }
          - field.string: { name: name, required: true, maxLength: 120, filterable: true }
          - field.enum: { name: rating, values: [preferred, approved, probation], filterable: true }
          - identity.primary: { name: pk, fields: id, generation: increment }
          - layout.dataGrid: { name: default, columns: [name, rating], defaultSortField: name, filterable: true }
`);
    await demo.runtime.reload();

    // The open page notices the new revision and updates columns + appends the runtime entity.
    await waitFor(() => expect(headers(main(view))).toEqual(["Sku", "Name", "Warranty Months"]));
    expect(navLinks(view)).toContain("Supplier");
  });

  test("a model that does not load is refused, and the page keeps the one it has", async () => {
    const { view } = await openApp({ url: "/clients" });
    await waitFor(() => expect(headers(main(view))).toEqual(["Name", "Email", "Tier", "Active"]));
    project.editModel("values: [standard, gold, platinum]", "values: [standard, gold, platinum\n  nonsense: [");
    await expect(demo.runtime.reload()).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(headers(main(view))).toEqual(["Name", "Email", "Tier", "Active"]);
  });
});

describe("no entity is named in the client", () => {
  test("a model whose every name is new is served by the same grid, form and routes", async () => {
    const fresh = copyProject();
    fresh.replaceModel(`metadata:
  package: demo::observatory
  children:
    - object.entity:
        name: Telescope
        children:
          - source.rdb: { table: telescopes }
          - field.long: { name: id }
          - field.string: { name: callsign, required: true, maxLength: 40, filterable: true }
          - field.int: { name: apertureMm, filterable: true, sortable: true }
          - field.enum: { name: mount, values: [dobsonian, equatorial, altazimuth], filterable: true }
          - identity.primary: { name: pk, fields: id, generation: increment }
          - layout.dataGrid: { name: default, columns: [callsign, apertureMm, mount], defaultSortField: callsign, filterable: true }
`);
    const runtime = await openRuntime({ projectDir: fresh.dir });
    const app = buildApp({ runtime, rules: [] });
    const other = inProcess(app);
    try {
      const view = render(<App fetcher={other.fetcher} baseUrl={API_PREFIX} pollMs={20} address={memoryAddress("/")} />);
      await waitFor(() => expect(view.container.querySelector("main table")).not.toBeNull());
      expect([...view.getByRole("navigation", { name: "Entities" }).querySelectorAll("button")].map((b) => b.textContent ?? "")).toEqual(["Telescope"]);
      expect(headers(main(view))).toEqual(["Callsign", "Aperture Mm", "Mount"]);

      fireEvent.click(view.getByText("New Telescope"));
      const side = await waitFor(() => view.getByRole("complementary"));
      fireEvent.change(within(side).getByLabelText("Callsign"), { target: { value: "Vega-1" } });
      fireEvent.change(within(side).getByLabelText("Aperture Mm"), { target: { value: "300" } });
      fireEvent.change(within(side).getByLabelText("Mount"), { target: { value: "dobsonian" } });
      fireEvent.click(within(side).getByRole("button", { name: "Create" }));
      await waitFor(() => expect(tableRows(main(view))).toEqual([["Vega-1", "300", "dobsonian"]]));

      const listed = await app.inject({ method: "GET", url: `${API_PREFIX}/telescopes` });
      expect(listed.statusCode).toBe(200);
      const body = JSON.parse(listed.body) as { rows?: unknown[] } | unknown[];
      const rows = Array.isArray(body) ? body : body.rows;
      expect(rows).toEqual([expect.objectContaining({ callsign: "Vega-1", apertureMm: 300, mount: "dobsonian" })]);
    } finally {
      cleanup();
      await app.close();
      await runtime.close();
      fresh.remove();
    }
  });
});
