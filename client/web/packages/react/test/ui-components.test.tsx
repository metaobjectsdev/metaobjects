import "./setup.js";
import { describe, test, expect, afterEach } from "bun:test";
import { render, cleanup, fireEvent } from "@testing-library/react";
import React from "react";
import { z } from "zod";
import { useEntityForm } from "../src/use-entity-form.js";
import { defaultComponents as ui } from "../src/ui-components.js";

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
