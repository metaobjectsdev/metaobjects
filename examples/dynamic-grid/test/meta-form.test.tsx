/**
 * One form component for every entity: `<MetaForm entity="..." />` from `@metaobjectsdev/react`,
 * backed by `buildFormDescriptor` + `buildFormSchema` + `useWholeEntityForm`.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, waitFor, type RenderResult } from "@testing-library/react";
import { buildFormDescriptor } from "@metaobjectsdev/runtime-web";
import { MetaForm, type MetaFormProps } from "@metaobjectsdev/react";
import { MetaList } from "@metaobjectsdev/tanstack";
import type { Row } from "../src/client/api";
import { clientModel, inProcess, mount, type Transport } from "./client-helpers";
import { copyProject, openDemo, type Demo } from "./helpers";

let demo: Demo;
let transport: Transport;
beforeEach(async () => {
  demo = await openDemo();
  transport = inProcess(demo.app);
});
afterEach(async () => {
  cleanup();
  await demo.close();
});

async function form(props: MetaFormProps, on: Transport = transport): Promise<RenderResult> {
  const view = await mount(on, <MetaForm {...props} />);
  await waitFor(() => expect(view.container.querySelector("form")).not.toBeNull());
  return view;
}

const type = (view: RenderResult, label: string, value: string): void => {
  fireEvent.change(view.getByLabelText(label), { target: { value } });
};
const writes = (on: Transport = transport) => on.calls.filter((call) => call.method !== "GET");

describe("controls and schema come from each field's metadata", () => {
  test("generated key, credentials, and @formExclude fields have no form control", async () => {
    const project = copyProject();
    project.editModel(
      "- field.date: { name: hiredOn, filterable: true }",
      [
        "- field.date: { name: hiredOn, filterable: true }",
        "          - field.string:",
        "              name: portalSecret",
        "              filterable: true",
        "              children:",
        "                - view.password: { name: masked }",
        "          - field.string: { name: payrollCode, maxLength: 20, formExclude: true }",
      ].join("\n"),
    );
    const other = await openDemo({ projectDir: project.dir });
    try {
      const on = inProcess(other.app);
      const served = await clientModel(on);
      const desc = buildFormDescriptor(served.model, "Technician");
      expect(desc.config.createEditableFields).toEqual(["name", "level", "hourlyRate", "hiredOn"]);
      const view = await form({ entity: "Technician" }, on);
      expect(view.queryByLabelText("Id")).toBeNull();
      expect(view.queryByLabelText("Portal Secret")).toBeNull();
      expect(view.queryByLabelText("Payroll Code")).toBeNull();
    } finally {
      cleanup();
      await other.close();
      project.remove();
    }
  });

  test("an enum offers its members, starting on the model's @default", async () => {
    const view = await form({ entity: "WorkOrder" });
    const status = view.getByLabelText("Status") as HTMLSelectElement;
    expect([...status.querySelectorAll("option")].map((o) => o.value)).toEqual(["", "open", "in_progress", "blocked", "done"]);
    expect(status.value).toBe("open");
    expect((view.getByLabelText("Priority") as HTMLSelectElement).value).toBe("normal");
  });

  test("an array field stays read-only on the form and renders its members in the grid", async () => {
    const project = copyProject();
    project.editModel(
      "- field.date: { name: hiredOn, filterable: true }",
      ["- field.date: { name: hiredOn, filterable: true }", "          - field.string: { name: certifications, isArray: true }"].join("\n"),
    );
    project.editModel("columns: [name, level, hourlyRate, hiredOn]", "columns: [name, level, hourlyRate, hiredOn, certifications]");
    const other = await openDemo({ projectDir: project.dir });
    try {
      const row = await other.runtime.current().om.create("Technician", {
        name: "Gus Ferro", level: "master", hourlyRate: "88.00", certifications: ["hydraulics", "welding"],
      });
      const on = inProcess(other.app);
      const view = await form({ entity: "Technician", mode: "update", id: String(row["id"]) }, on);
      await waitFor(() => expect(view.container.textContent).toContain("hydraulics, welding"));
      type(view, "Name", "Gus Ferro Sr");
      fireEvent.click(view.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(writes(on)).toHaveLength(1));
      expect(writes(on)[0]?.body).toEqual({ name: "Gus Ferro Sr" });
      cleanup();
      const grid = await mount(on, <MetaList entity="Technician" />);
      await waitFor(() => {
        expect(grid.container.textContent).toContain("hydraulics");
        expect(grid.container.textContent).toContain("welding");
      });
      const stored = await other.runtime.current().om.findById("Technician", row["id"]);
      expect(stored).toMatchObject({ certifications: ["hydraulics", "welding"] });
    } finally {
      cleanup();
      await other.close();
      project.remove();
    }
  });
});

describe("creating", () => {
  test("a customer with an address sends the nested value object and model defaults", async () => {
    const saved: Row[] = [];
    const view = await form({ entity: "Customer", onDone: (row) => saved.push(row) });
    type(view, "Name", "Quarry Stoneworks");
    type(view, "Email", "desk@quarry.example");
    type(view, "Tier", "gold");
    type(view, "Street", "1 Pit Road");
    type(view, "City", "Granton");
    fireEvent.click(view.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(saved).toHaveLength(1));

    expect(writes()).toEqual([
      {
        method: "POST",
        path: "/api/customers",
        body: { name: "Quarry Stoneworks", email: "desk@quarry.example", tier: "gold", active: true, billingAddress: { street: "1 Pit Road", city: "Granton" } },
      },
    ]);
    const stored = (await demo.get(`/api/customers/${String(saved[0]?.["id"])}`)).body;
    expect(stored).toMatchObject({ name: "Quarry Stoneworks", tier: "gold", billingAddress: { street: "1 Pit Road", city: "Granton" } });
  });

  test("an address left wholly empty is omitted", async () => {
    const view = await form({ entity: "Customer" });
    type(view, "Name", "No Fixed Abode Ltd");
    fireEvent.click(view.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toEqual({ name: "No Fixed Abode Ltd", tier: "standard", active: true });
  });

  test("a decimal is sent as text, never through a float", async () => {
    const view = await form({ entity: "Technician" });
    type(view, "Name", "Dee Marsh");
    type(view, "Level", "journeyman");
    type(view, "Hourly Rate", "71.10");
    type(view, "Hired On", "2026-02-02");
    fireEvent.click(view.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toEqual({ name: "Dee Marsh", level: "journeyman", hourlyRate: "71.10", hiredOn: "2026-02-02" });
  });

  test("money is held in minor units via CurrencyInput", async () => {
    const view = await form({ entity: "Part" });
    type(view, "Sku", "SEAL-22");
    type(view, "Name", "Shaft seal, 22 mm");
    const price = view.container.querySelector<HTMLInputElement>('input[name="unitPriceCents"]')!;
    fireEvent.focus(price);
    fireEvent.change(price, { target: { value: "12.34" } });
    fireEvent.blur(price);
    type(view, "Stock Qty", "15");
    fireEvent.click(view.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toEqual({ sku: "SEAL-22", name: "Shaft seal, 22 mm", unitPriceCents: 1234, stockQty: 15, discontinued: false });
  });
});

describe("client-side and server-side validation", () => {
  test("empty required fields and regex validators stop the write in the browser before any request", async () => {
    const view = await form({ entity: "Customer" });
    type(view, "Email", "not an address");
    fireEvent.click(view.getByRole("button", { name: "Create" }));
    await waitFor(() => {
      expect(view.container.textContent).toContain("Name is required");
      expect(view.container.textContent).toContain("Invalid format");
    });
    expect(writes()).toEqual([]);
  });

  test("a value-object member's validation error lands beside that member before any request", async () => {
    const view = await form({ entity: "Customer" });
    type(view, "Name", "Quarry Stoneworks");
    type(view, "City", "Granton");
    fireEvent.click(view.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(view.container.textContent).toContain("Street is required"));
    expect(writes()).toEqual([]);
  });

  test("a hand-written server business rule is shown beside its field", async () => {
    const view = await form({ entity: "WorkOrder", mode: "update", id: 2 });
    await waitFor(() => expect((view.getByLabelText("Status") as HTMLSelectElement).value).toBe("open"));
    type(view, "Status", "done");
    fireEvent.click(view.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(view.container.textContent).toContain("Assign a technician before marking the work order done."));
    expect((await demo.get("/api/work_orders/2")).body).toMatchObject({ status: "open" });
  });
});

describe("editing", () => {
  test("the form opens on the stored row and PATCHes only changed fields", async () => {
    const view = await form({ entity: "WorkOrder", mode: "update", id: 1 });
    await waitFor(() => expect((view.getByLabelText("Priority") as HTMLSelectElement).value).toBe("urgent"));
    type(view, "Priority", "low");
    fireEvent.click(view.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({ method: "PATCH", path: "/api/work_orders/1", body: { priority: "low" } });
  });

  test("an emptied optional field is sent as null", async () => {
    const view = await form({ entity: "WorkOrder", mode: "update", id: 4 });
    await waitFor(() => expect((view.getByLabelText("Notes") as HTMLTextAreaElement).value).not.toBe(""));
    type(view, "Notes", "");
    fireEvent.click(view.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toEqual({ notes: null });
    expect((await demo.get("/api/work_orders/4")).body).toMatchObject({ notes: null });
  });

  test("a row that is not there shows a notice", async () => {
    const view = await mount(transport, <MetaForm entity="Customer" mode="update" id={999} />);
    await waitFor(() => expect(view.container.textContent).toContain("Not found."));
  });
});
