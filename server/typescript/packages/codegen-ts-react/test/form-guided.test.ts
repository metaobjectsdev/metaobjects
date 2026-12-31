// The parts a guided form writes, used as a person uses them: cancel, the list of problems with a
// way to each field, plain messages, the answer when nothing changed, an edit that sends only what
// changed, test ids and the optional mark. Each runs in plain markup and with an app's own parts.

import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync } from "node:fs";
import { fromReact, generateForms, react, type Json } from "./generated-forms.js";

setDefaultTimeout(60_000);

const { document } = globalThis as any;
const React = fromReact("react");
const { act, cleanup, fireEvent, render, waitFor } = fromReact("@testing-library/react");

const MODEL: Json[] = [
  {
    "object.value": {
      name: "Address",
      children: [
        { "field.string": { name: "street", "@required": true } },
        { "field.string": { name: "city", "@maxLength": 5 } },
      ],
    },
  },
  { "object.value": { name: "Stop", children: [{ "field.string": { name: "street", "@required": true } }] } },
  {
    "object.entity": {
      name: "Route",
      children: [
        { "source.rdb": { "@table": "routes" } },
        { "field.long": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        {
          "field.object": {
            name: "stops", "@objectRef": "Stop", "@storage": "jsonb", isArray: true,
            children: [{ "validator.array": { name: "some", "@min": 2 } }],
          },
        },
        { "field.string": { name: "photo", "@required": true, children: [{ "view.image": { name: "form" } }] } },
        { "group.views": { name: "create", "@views": ["stops", "photo"] } },
      ],
    },
  },
  {
    "object.entity": {
      name: "Customer",
      children: [
        { "source.rdb": { "@table": "customers" } },
        { "field.long": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        { "field.string": { name: "name", "@required": true, "@maxLength": 10 } },
        { "field.enum": { name: "tier", "@values": ["gold", "basic"], children: [{ "view.dropdown": { name: "form" } }] } },
        { "field.boolean": { name: "vip" } },
        { "field.timestamp": { name: "updatedAt", "@autoSet": "onUpdate" } },
        { "group.views": { name: "choice", "@views": ["name"] } },
        { "group.views": { name: "contact", "@title": "Contact", "@views": ["name", "tier", "vip"] } },
      ],
    },
  },
  {
    "object.entity": {
      name: "Order",
      children: [
        { "source.rdb": { "@table": "orders" } },
        { "field.long": { name: "id" } },
        { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        {
          "field.string": {
            name: "code", "@required": true, "@maxLength": 8,
            children: [{ "view.text": { name: "form", children: [{ "validator.length": { name: "short", "@min": 3 } }] } }],
          },
        },
        { "field.enum": { name: "size", "@values": ["small", "large"], "@required": true, children: [{ "view.dropdown": { name: "form" } }] } },
        { "field.boolean": { name: "gift" } },
        { "field.string": { name: "note" } },
        {
          "field.currency": {
            name: "total", "@currency": "USD",
            children: [{ "view.currency": { name: "form", children: [{ "validator.numeric": { name: "least", "@min": 500 } }] } }],
          },
        },
        { "field.object": { name: "shipTo", "@objectRef": "Address", "@storage": "jsonb", "@required": true } },
        { "field.long": { name: "customerId" } },
        { "field.timestamp": { name: "updatedAt", "@autoSet": "onUpdate" } },
        { "identity.reference": { name: "fkCustomer", "@fields": ["customerId"], "@references": "Customer" } },
        { "relationship.association": { name: "customer", "@objectRef": "Customer", "@cardinality": "one" } },
        { "group.views": { name: "create", "@views": ["code", "size", "gift", "note", "total", "shipTo"] } },
        { "group.views": { name: "update", "@views": ["code", "size", "gift", "note", "total", "shipTo", "customer.contact"] } },
      ],
    },
  },
];

/** An app that draws a choice as buttons, a yes/no as a switch, and says "needed" its own way. */
const APP_PARTS = `import { defaultComponents } from "@metaobjectsdev/react";
import type { UiBooleanProps, UiFieldProps, UiSelectProps } from "@metaobjectsdev/runtime-web";
import type { UiControlRef } from "@metaobjectsdev/react";
import type { ReactNode, SyntheticEvent } from "react";
function Field(props: UiFieldProps<ReactNode>) {
  return (
    <div data-app-field={props.name}>
      <label htmlFor={props.htmlFor}>{props.label}{props.required ? " (needed)" : ""}{props.optional ? " [" + props.optional + "]" : ""}</label>
      {props.children}
      {props.error !== undefined && <p id={props.errorId}>{props.error}</p>}
    </div>
  );
}
function Select({ options, placeholder: _none, id, "data-testid": testId, ref, ...rest }: UiSelectProps<SyntheticEvent, UiControlRef>) {
  return (
    <span role="radiogroup" id={id} data-testid={testId}>
      {options.map((o) => <label key={o.value}><input type="radio" value={o.value} ref={ref} {...rest} aria-label={o.label} />{o.label}</label>)}
    </span>
  );
}
function Checkbox(props: UiBooleanProps<SyntheticEvent, UiControlRef>) {
  return <input type="checkbox" role="switch" {...props} />;
}
export const components = { ...defaultComponents, Field, Select, Checkbox };
`;

const ROW = {
  id: 7, code: "ORD-7", size: "small", gift: true, note: "Ring", total: 900, customerId: 4,
  shipTo: { street: "Main 1", city: "Bonn" }, updatedAt: "v1",
};
const CUSTOMER = { id: 4, name: "Acme", tier: "gold", vip: true, updatedAt: "c1" };

const dirs: string[] = [];
const forms: Record<string, (name: string) => Json> = {};
beforeAll(async () => {
  const [plain, own] = await Promise.all([
    generateForms(MODEL, { guided: true }),
    generateForms(MODEL, { componentMap: "./ui" }, { "ui.tsx": APP_PARTS }),
  ]);
  dirs.push(plain.dir, own.dir);
  forms["plain markup"] = plain.load;
  forms["the app's own parts"] = own.load;
});
afterEach(cleanup);
afterAll(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

for (const look of ["plain markup", "the app's own parts"]) {
  const own = look !== "plain markup";
  const show = (props: Json) => {
    const Form = forms[look]!("Order.form")["OrderForm"];
    return render(React.createElement(Form, { testId: "order", ...props }));
  };
  const edit = (props: Json = {}) =>
    show({ mode: "update", defaultValues: ROW, joinedValues: { "customer.contact": CUSTOMER }, ...props });
  const save = async (view: ReturnType<typeof show>) => {
    await act(async () => { fireEvent.click(view.getByTestId("order.save")); });
  };
  const choose = (view: ReturnType<typeof show>, id: string, value: string) => {
    const control = view.getByTestId(id);
    if (own) fireEvent.click(control.querySelector(`input[value="${value}"]`));
    else fireEvent.change(control, { target: { value } });
  };

  describe(`a guided form in ${look}`, () => {
    test("cancel calls the page and sends nothing; without onCancel there is no button", async () => {
      const calls: string[] = [];
      const view = show({ onCancel: () => calls.push("cancel"), onSubmit: () => calls.push("submit") });
      fireEvent.change(view.getByTestId("order.field.code"), { target: { value: "ORD-9" } });
      const cancel = view.getByTestId("order.cancel");
      expect(cancel.textContent).toBe("Cancel");
      expect(cancel.getAttribute("type")).toBe("button");
      await act(async () => { fireEvent.click(cancel); });
      expect(calls).toEqual(["cancel"]);
      cleanup();
      expect(show({}).queryAllByTestId("order.cancel").length).toBe(0);
    });

    test("a refused save counts the fields, says each problem plainly and leads to each field", async () => {
      const sent: unknown[] = [];
      const view = show({ onSubmit: (v: unknown) => { sent.push(v); } });
      fireEvent.change(view.getByTestId("order.field.code"), { target: { value: "ORDER-12345" } });
      fireEvent.change(view.getByTestId("order.field.shipTo.city"), { target: { value: "Hamburg" } });
      await save(view);
      const summary = await waitFor(() => view.getByTestId("order.summary"));
      expect(sent).toEqual([]);
      expect(summary.getAttribute("role")).toBe("alert");
      expect(summary.textContent).toContain(`Not saved: ${own ? 4 : 3} fields need a fix.`);
      const line = (name: string) => view.getByTestId(`order.summary.${name}`);
      expect(line("code").textContent).toBe("Code: At most 8 characters (11 now).");
      // A dropdown starts on its first choice; the app's buttons start on none.
      if (own) expect(line("size").textContent).toBe("Size is needed.");
      expect(line("shipTo.street").textContent).toBe("Street is needed.");
      expect(line("shipTo.city").textContent).toBe("City: At most 5 characters (7 now).");
      for (const name of ["code", ...(own ? ["size"] : []), "shipTo.street", "shipTo.city"]) {
        fireEvent.click(line(name));
        const control = view.getByTestId(`order.field.${name}`);
        expect(control === document.activeElement || control.contains(document.activeElement), name).toBe(true);
      }
      // The message is tied to its control, for a screen reader.
      const code = view.getByTestId("order.field.code");
      expect(code.getAttribute("aria-invalid")).toBe("true");
      expect(document.getElementById(code.getAttribute("aria-describedby")!)!.textContent).toBe("At most 8 characters (11 now).");
      expect(view.getByTestId("order").noValidate).toBe(true);
    });

    test("a list and an image that need a fix each have a way to them, rows and list alike", async () => {
      const Form = forms[look]!("Route.form")["RouteForm"];
      const view = render(React.createElement(react.ImageUploadAdapterProvider, { value: {} },
        React.createElement(Form, { testId: "order", onSubmit: () => {} })));
      const leadsTo = async (name: string) => {
        (document.activeElement as { blur(): void } | null)?.blur();
        fireEvent.click(await waitFor(() => view.getByTestId(`order.summary.${name}`)));
        const control = view.getByTestId(`order.field.${name}`);
        expect(control === document.activeElement || control.contains(document.activeElement), name).toBe(true);
      };
      await save(view);
      await leadsTo("stops");
      await leadsTo("photo");
      await act(async () => { fireEvent.click(view.getByText("Add Stop")); });
      await save(view);
      await leadsTo("stops.0.street");
      await leadsTo("stops");
      const stops = view.getByTestId("order.field.stops");
      expect(document.getElementById(stops.getAttribute("aria-describedby")!)!.textContent).toBe("At least 2 items (1 now).");
    });

    test("a view's own limits are said the same way, money as money", async () => {
      const view = show({ onSubmit: () => {} });
      fireEvent.change(view.getByTestId("order.field.code"), { target: { value: "AB" } });
      const total = view.getByTestId("order.field.total");
      fireEvent.focus(total);
      fireEvent.change(total, { target: { value: "3.00" } });
      fireEvent.blur(total);
      await save(view);
      expect((await waitFor(() => view.getByTestId("order.summary.code"))).textContent).toBe("Code: At least 3 characters (2 now).");
      expect(view.getByTestId("order.summary.total").textContent).toBe("Total: At least $5.00.");
    });

    test("every sentence can be the app's own", async () => {
      const view = show({
        onSubmit: () => {}, onCancel: () => {},
        words: {
          "form.cancel": "Back",
          "form.problems": (f: { count?: number }) => `${f.count} to fix`,
          "form.problem.required": (f: { label: string }) => `Fill in ${f.label}`,
          "Order.size.problem.required": "Pick a size",
          "Order.code.label": "Order code",
        },
      });
      await save(view);
      const summary = await waitFor(() => view.getByTestId("order.summary"));
      expect(summary.textContent).toContain(`${own ? 3 : 2} to fix`);
      expect(view.getByTestId("order.summary.code").textContent).toBe("Order code: Fill in Order code");
      if (own) expect(view.getByTestId("order.summary.size").textContent).toBe("Size: Pick a size");
      expect(view.getByTestId("order.cancel").textContent).toBe("Back");
    });

    test("saving an unchanged edit says so and sends nothing; the answer goes on the next edit", async () => {
      const sent: unknown[] = [];
      const view = edit({ onSubmit: (v: unknown) => { sent.push(v); }, fetcher: async (url: string) => { sent.push(url); return {}; } });
      await save(view);
      const summary = await waitFor(() => view.getByTestId("order.summary"));
      expect(summary.textContent).toBe("Not saved: nothing has changed yet.");
      expect(sent).toEqual([]);
      fireEvent.change(view.getByTestId("order.field.note"), { target: { value: "Knock" } });
      await waitFor(() => expect(view.queryAllByTestId("order.summary").length).toBe(0));
    });

    test("an edit sends only what changed, to the page or to the server, with the record's lock", async () => {
      const toPage: unknown[] = [];
      const first = edit({ onSubmit: (v: unknown) => { toPage.push(v); } });
      choose(first, "order.field.size", "large");
      await save(first);
      await waitFor(() => expect(toPage).toEqual([{ size: "large" }]));
      cleanup();
      const calls: { url: string; init: { method: string; headers: Json; body: string } }[] = [];
      const second = edit({
        id: 7,
        fetcher: async (url: string, init: never) => { calls.push({ url, init }); return { ...ROW, note: "Knock" }; },
      });
      fireEvent.change(second.getByTestId("order.field.note"), { target: { value: "Knock" } });
      await save(second);
      await waitFor(() => expect(calls.length).toBe(1));
      expect(calls[0]!.url).toBe("/orders/7");
      expect(calls[0]!.init.method).toBe("PATCH");
      expect(calls[0]!.init.headers["If-Match"]).toBe("v1");
      expect(JSON.parse(calls[0]!.init.body)).toEqual({ note: "Knock" });
    });

    test("the related record's fields have ids, messages and links of their own, and send only what changed", async () => {
      const calls: { url: string; body: unknown }[] = [];
      const view = edit({
        fetcher: async (url: string, init: { body: string }) => { calls.push({ url, body: JSON.parse(init.body) }); return CUSTOMER; },
      });
      const name = view.getByTestId("order.field.customer.contact.name");
      expect(name.value).toBe("Acme");
      const vip = view.getByTestId("order.field.customer.contact.vip");
      expect(vip.checked).toBe(true);
      const tier = view.getByTestId("order.field.customer.contact.tier");
      expect(own ? tier.querySelector("input:checked").value : tier.value).toBe("gold");
      fireEvent.change(name, { target: { value: "Acme Holdings" } });
      await save(view);
      const link = await waitFor(() => view.getByTestId("order.summary.customer.contact.name"));
      expect(link.textContent).toBe("Name: At most 10 characters (13 now).");
      fireEvent.click(link);
      expect(document.activeElement === name).toBe(true);
      expect(calls).toEqual([]);
      fireEvent.change(name, { target: { value: "Acme" } });
      choose(view, "order.field.customer.contact.tier", "basic");
      fireEvent.click(vip);
      await save(view);
      await waitFor(() => expect(calls).toEqual([{ url: "/customers/4", body: { tier: "basic", vip: false } }]));
    });

    test("ids follow any scheme the app writes, and are left out where it answers nothing", async () => {
      const view = show({
        onCancel: () => {},
        testId: (p: { entity: string; mode: string; part: string; name?: string }) =>
          p.part === "form" ? `shop.${p.mode}${p.entity}` : p.part === "field" ? `shop.input.${p.name}` : p.part === "save" ? "shop.go" : undefined,
      });
      expect(view.getByTestId("shop.createOrder").tagName).toBe("FORM");
      expect(view.getByTestId("shop.input.code").tagName).toBe("INPUT");
      expect(view.getByTestId("shop.go").textContent).toBe("Submit");
      expect(view.getByText("Cancel").hasAttribute("data-testid")).toBe(false);
    });

    test("the optional mark is off until asked for, and never on a yes/no", () => {
      const labels = (view: ReturnType<typeof show>) =>
        [...view.container.querySelectorAll("label[for]")].map((l: any) => l.textContent.trim());
      expect(labels(show({})).filter((t) => t.includes("optional"))).toEqual([]);
      cleanup();
      const mark = own ? " [optional]" : " optional";
      const needed = own ? " (needed)" : " *";
      const marked = labels(show({ optionalMark: true }));
      expect(marked).toContain(`Note${mark}`);
      expect(marked).toContain(`City${mark}`);
      expect(marked).toContain(`Code${needed}`);
      expect(marked).toContain(`Street${needed}`);
      expect(marked).toContain("Gift");
      cleanup();
      expect(labels(show({ optionalMark: true, words: { "form.optional": "if you like" } })))
        .toContain(own ? "Note [if you like]" : "Note if you like");
    });

    test("every label belongs to a control", () => {
      const view = edit();
      for (const label of view.container.querySelectorAll("label[for]")) {
        expect(document.getElementById(label.getAttribute("for")) !== null, label.textContent).toBe(true);
      }
    });

    test("a page can turn the guide off", async () => {
      const sent: unknown[] = [];
      const view = edit({ guided: false, testId: undefined, onSubmit: (v: unknown) => { sent.push(v); }, joinedValues: { "customer.contact": null } });
      expect(view.container.querySelector("form").noValidate).toBe(false);
      fireEvent.change(view.container.querySelector('[name="code"]'), { target: { value: "" } });
      await act(async () => { fireEvent.click(view.container.querySelector('button[type="submit"]')); });
      expect(sent).toEqual([]);
      expect(view.container.querySelectorAll(".metaobjects-form-problems").length).toBe(0);
    });
  });
}

describe("the input of an operation that belongs to no entity", () => {
  const INPUT = (name: string): Json => ({
    "object.value": {
      name,
      children: [
        { "field.string": { name: "sourceName", "@required": true, "@maxLength": 10 } },
        { "field.enum": { name: "mode", "@values": ["add", "replace"], "@required": true, children: [{ "view.dropdown": { name: "form" } }] } },
        { "field.string": { name: "batch" } },
      ],
    },
  });
  const OPS: Json[] = [
    INPUT("ImportRatesInput"),
    // Named by an operation of the app's own vocabulary, which the generator cannot read.
    INPUT("CloseMonthInput"),
    INPUT("NobodysInput"),
    { "api.operational": { name: "RatesApi", children: [{ "operation.command": { name: "importRates", "@inputRef": "ImportRatesInput" } }] } },
  ];

  test("gets a made form with the app's parts that gives the typed values to the page", async () => {
    const { dir, load } = await generateForms(
      OPS,
      { componentMap: "./ui", inputs: (o) => o.name === "CloseMonthInput" },
      { "ui.tsx": APP_PARTS },
    );
    dirs.push(dir);
    expect(() => load("NobodysInput.form")).toThrow("no module");
    for (const name of ["ImportRatesInput", "CloseMonthInput"]) {
      const sent: unknown[] = [];
      let cancelled = 0;
      const view = render(React.createElement(load(`${name}.form`)[`${name}Form`], {
        testId: "op", given: { batch: "b-1" }, onSubmit: (v: unknown) => { sent.push(v); }, onCancel: () => { cancelled += 1; },
      }));
      const save = () => act(async () => { fireEvent.click(view.getByTestId("op.save")); });
      await save();
      await waitFor(() => expect(view.getByTestId("op.summary").textContent).toContain("2 fields need a fix"));
      expect(sent).toEqual([]);
      expect(view.queryAllByTestId("op.field.batch").length).toBe(0);
      fireEvent.change(view.getByTestId("op.field.sourceName"), { target: { value: "bank" } });
      fireEvent.click(view.getByTestId("op.field.mode").querySelector('input[value="replace"]'));
      await save();
      await waitFor(() => expect(sent).toEqual([{ sourceName: "bank", mode: "replace", batch: "b-1" }]));
      fireEvent.click(view.getByTestId("op.cancel"));
      expect(cancelled).toBe(1);
      cleanup();
    }
  });
});
