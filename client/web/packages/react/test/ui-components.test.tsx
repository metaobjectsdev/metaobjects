import "./setup.js";
import { describe, test, expect, afterEach } from "bun:test";
import { render, cleanup, fireEvent } from "@testing-library/react";
import React from "react";
import { z } from "zod";
import { useEntityForm } from "../src/use-entity-form.js";
import { defaultComponents as ui } from "../src/ui-components.js";
import { ScreensProvider, createUseOpen } from "../src/screens-context.js";
import { defineScreens, memoryAddress, webOpen, type EntityFetcher, type OpensMap } from "@metaobjectsdev/runtime-web";

afterEach(() => { cleanup(); });

// react-hook-form reads registered elements through `instanceof HTMLElement`; the shared
// setup exposes only `document` and `window`, so expose the element classes it needs.
const g = globalThis as Record<string, unknown>;
for (const name of ["HTMLElement", "Element", "Node", "FileList", "File", "Blob"]) {
  if (g[name] === undefined) g[name] = (window as unknown as Record<string, unknown>)[name];
}

const Item = {
  $entity: "Item",
  $table: "items",
  $path: "/items",
  name: { name: "name", label: "Name", view: "text", htmlType: "text" },
  kind: { name: "kind", label: "Kind", view: "dropdown", htmlType: "text" },
  notes: { name: "notes", label: "Notes", view: "textarea", htmlType: "text" },
  done: { name: "done", label: "Done", view: "checkbox", htmlType: "checkbox" },
} as const;

const OPTIONS = [{ value: "a", label: "A" }, { value: "b", label: "B" }];

interface Values { name: string; kind: string; notes: string; done: boolean }

function Form(props: { onValues: (v: unknown) => void; defaults: Partial<Values> }) {
  const form = useEntityForm<typeof Item, Values>(
    Item,
    z.object({ name: z.string(), kind: z.string(), notes: z.string(), done: z.boolean() }),
    { defaultValues: props.defaults },
  );
  return (
    <ui.Form entity="Item" onSubmit={form.handleSubmit((v) => props.onValues(v))}>
      <ui.Field name="name" label="Name" htmlFor="name">
        <ui.TextInput {...form.input.name} />
      </ui.Field>
      <ui.Field name="kind" label="Kind" error="">
        <ui.Select {...form.register("kind")} aria-label="Kind" options={OPTIONS} placeholder="Select…" />
      </ui.Field>
      <ui.Field name="notes" label="Notes">
        <ui.TextArea {...form.register("notes")} aria-label="Notes" rows={3} />
      </ui.Field>
      <ui.Field name="done" label="Done">
        <ui.Checkbox {...form.register("done")} aria-label="Done" />
      </ui.Field>
      <ui.FormActions>
        <ui.Button type="submit" variant="primary">Save</ui.Button>
      </ui.FormActions>
    </ui.Form>
  );
}

describe("defaultComponents — bound controls", () => {
  // The defaults must attach the form library's ref: without it react-hook-form never sees
  // the native element, so default values are not shown and edits are not read back.
  test("default values reach the native elements and edits come back on submit", async () => {
    let submitted: unknown;
    const { container, getByLabelText } = render(
      <Form onValues={(v) => { submitted = v; }} defaults={{ name: "x", kind: "b", notes: "n", done: true }} />,
    );
    expect((getByLabelText("Kind") as HTMLSelectElement).value).toBe("b");
    expect((getByLabelText("Notes") as HTMLTextAreaElement).value).toBe("n");
    expect((getByLabelText("Done") as HTMLInputElement).checked).toBe(true);
    const name = container.querySelector('input[name="name"]') as HTMLInputElement;
    expect(name.value).toBe("x");
    fireEvent.change(name, { target: { value: "y" } });
    fireEvent.submit(container.querySelector("form")!);
    await new Promise((r) => setTimeout(r, 20));
    expect(submitted).toEqual({ name: "y", kind: "b", notes: "n", done: true });
  });

  test("the default markup keeps the metaobjects classes and an empty error still renders", () => {
    const { container } = render(<Form onValues={() => {}} defaults={{}} />);
    expect(container.querySelector("form.metaobjects-form")?.getAttribute("data-entity")).toBe("Item");
    expect(container.querySelectorAll(".metaobjects-field").length).toBe(4);
    expect(container.querySelectorAll(".metaobjects-field-error").length).toBe(1);
    expect(container.querySelector("button.metaobjects-form-submit")).not.toBeNull();
    expect(container.querySelector('option[value=""]')?.textContent).toBe("Select…");
  });
});

describe("defaultComponents — screen chrome", () => {
  test("Page renders title and actions; Panel closes and shows its error", () => {
    let closed = false;
    const { getByRole, getByText } = render(
      <ui.Page title="Items" actions={<ui.Button onClick={() => {}}>New</ui.Button>}>
        <ui.Panel title="Edit item" onClose={() => { closed = true; }} error="refused">body</ui.Panel>
      </ui.Page>,
    );
    expect(getByRole("heading", { level: 1 }).textContent).toBe("Items");
    expect(getByText("New").className).toBe("metaobjects-button metaobjects-button-secondary");
    expect(getByRole("alert").textContent).toBe("refused");
    fireEvent.click(getByRole("button", { name: "Close" }));
    expect(closed).toBe(true);
  });
});

describe("defaultComponents — catalog v1 screen parts", () => {
  test("Frame renders typed menu sections, active state, breadcrumbs, and navigates", () => {
    const navigated: string[] = [];
    let backed = false;
    const { getByRole, getByText } = render(
      <ui.Frame
        title="Workshop"
        currentPlace="WorkOrder.list"
        onNavigate={(p) => navigated.push(p)}
        onBack={() => { backed = true; }}
        breadcrumbs={[
          { place: "today", label: "Today", href: "/" },
          { place: "WorkOrder.list", label: "Work Orders" },
        ]}
        menu={[
          { place: "today", label: "Today", href: "/" },
          {
            place: "shop",
            label: "Shop",
            children: [
              { place: "WorkOrder.list", label: "Work Orders", href: "/work_orders" },
              { place: "Customer.list", label: "Customers", href: "/customers" },
            ],
          },
        ]}
        notices={<ui.Notice tone="info" message="Synced" />}
      >
        <p>Main body</p>
      </ui.Frame>,
    );

    expect(getByRole("navigation", { name: "Navigation" })).toBeDefined();
    expect(getByRole("navigation", { name: "Breadcrumb" })).toBeDefined();
    const activeLink = getByRole("link", { name: "Work Orders" });
    expect(activeLink.getAttribute("aria-current")).toBe("page");

    fireEvent.click(getByText("Customers"));
    expect(navigated).toEqual(["Customer.list"]);
    fireEvent.click(getByRole("button", { name: "Back" }));
    expect(backed).toBe(true);
  });

  test("Record renders fields, titled sections, and actions; RelatedList handles See all, New, and emptyState", () => {
    let sawAll = false;
    let created = false;
    const { container, getByText } = render(
      <ui.Record
        entity="WorkOrder"
        title="Brake job"
        actions={<ui.Button>Edit</ui.Button>}
        fields={[{ key: "status", label: "Status", value: "Open" }]}
        sections={[
          {
            key: "billing",
            title: "Billing",
            fields: [{ key: "estimatedHours", label: "Estimated Hours", value: "2.5" }],
          },
        ]}
      >
        <ui.RelatedList
          title="Lines"
          count={0}
          seeAllHref="/work_order_lines"
          onSeeAll={() => { sawAll = true; }}
          onCreate={() => { created = true; }}
          isEmpty={true}
          emptyState={<p>No lines yet</p>}
        >
          <p>Rows</p>
        </ui.RelatedList>
      </ui.Record>,
    );

    expect(container.querySelector("article.metaobjects-record")?.getAttribute("data-entity")).toBe("WorkOrder");
    expect(getByText("Brake job")).toBeDefined();
    expect(getByText("Status")).toBeDefined();
    expect(getByText("Estimated Hours")).toBeDefined();
    expect(getByText("No lines yet")).toBeDefined();

    fireEvent.click(getByText("See all"));
    fireEvent.click(getByText("New"));
    expect(sawAll).toBe(true);
    expect(created).toBe(true);
  });

  test("Action supports confirm dialog, refusal, and dismissible result", () => {
    let runs = 0;
    let dismissed = false;
    const { getByRole, getByText, queryByRole } = render(
      <ui.Action
        name="delete"
        label="Delete"
        variant="danger"
        confirm="Delete this work order?"
        confirmLabel="Yes, delete"
        onRun={() => { runs += 1; }}
        refusal="Has open lines"
        result={<span>Archived 1 record</span>}
        onDismissResult={() => { dismissed = true; }}
      />,
    );

    expect(queryByRole("dialog")).toBeNull();
    fireEvent.click(getByRole("button", { name: "Delete" }));
    expect(getByRole("dialog")).toBeDefined();
    expect(getByText("Delete this work order?")).toBeDefined();
    fireEvent.click(getByRole("button", { name: "Yes, delete" }));
    expect(runs).toBe(1);
    expect(getByRole("alert").textContent).toBe("Has open lines");
    fireEvent.click(getByRole("button", { name: "Dismiss" }));
    expect(dismissed).toBe(true);
  });

  test("Action takes the keyboard into its question and back, and Escape answers no", () => {
    let runs = 0;
    const { getByRole, queryByRole } = render(
      <ui.Action name="delete" label="Delete" confirm="Sure?" confirmLabel="Yes" onRun={() => { runs += 1; }} />,
    );
    const trigger = getByRole("button", { name: "Delete" });
    fireEvent.click(trigger);
    const dialog = getByRole("dialog");
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(runs).toBe(0);
  });

  test("ChoicePicker searches and selects related options; Notice dismisses", () => {
    const queries: string[] = [];
    const picked: Array<string | undefined> = [];
    let dismissed = false;
    const { getByLabelText, getByRole } = render(
      <div>
        <ui.ChoicePicker
          name="customerId"
          aria-label="Customer"
          placeholder="Pick customer"
          search=""
          onSearchChange={(q) => queries.push(q)}
          options={[
            { value: "1", label: "Acme Corp", detail: "gold" },
            { value: "2", label: "Initech" },
          ]}
          onSelect={(v) => picked.push(v)}
        />
        <ui.Notice tone="error" title="Refused" message="Forbidden" onDismiss={() => { dismissed = true; }} />
      </div>,
    );

    fireEvent.change(getByLabelText("Customer search"), { target: { value: "acm" } });
    fireEvent.change(getByLabelText("Customer"), { target: { value: "2" } });
    fireEvent.change(getByLabelText("Customer"), { target: { value: "" } });
    expect(queries).toEqual(["acm"]);
    expect(picked).toEqual(["2", undefined]);

    expect(getByRole("alert").textContent).toContain("Forbidden");
    fireEvent.click(getByRole("button", { name: "Dismiss" }));
    expect(dismissed).toBe(true);
  });

  test("ScreensProvider and createUseOpen navigate through the shared open function", () => {
    type P = "today" | "WorkOrder.list";
    type Opens = { today: "WorkOrder.list" } & OpensMap<P>;
    const address = memoryAddress("/");
    const open = webOpen<P>({ address });
    const fetcher: EntityFetcher = async <T,>() => ({} as T);
    const screens = defineScreens<{ places: P }>({ fetcher, open });
    const useOpen = createUseOpen<P, Opens>();

    function Today() {
      const go = useOpen("today");
      return <button type="button" onClick={() => go("WorkOrder.list")}>Go</button>;
    }

    const { getByRole } = render(
      <ScreensProvider screens={screens}>
        <Today />
      </ScreensProvider>,
    );
    fireEvent.click(getByRole("button", { name: "Go" }));
    expect(address.current()).toBe("/work_orders");
  });
});
