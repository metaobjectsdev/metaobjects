// `<MetaForm>` draws a form from the model at run time, with the same guide a made form has.
import "./setup.js";
import { afterEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { defineScreens, loadMetaModel, type EntityFetcher } from "@metaobjectsdev/runtime-web";
import { MetaForm, ScreensProvider, createMetaActionForm, type MetaFormProps } from "../src/index.js";

afterEach(cleanup);

const model = loadMetaModel({ "metadata.root": { package: "shop", children: [
  { "object.value": { name: "Delivery", children: [
    { "field.currency": { name: "fee", "@currency": "USD", children: [{ "validator.numeric": { name: "least", "@min": 500 } }] } },
  ] } },
  { "object.entity": { name: "Order", children: [
    { "source.rdb": { "@table": "orders" } },
    { "field.long": { name: "id" } },
    { "field.string": { name: "code", "@required": true, "@maxLength": 8 } },
    { "field.string": { name: "note" } },
    { "field.currency": { name: "total", "@currency": "USD", children: [
      { "view.currency": { name: "form", children: [{ "validator.numeric": { name: "least", "@min": 500 } }] } },
    ] } },
    { "field.double": { name: "weight" } },
    { "field.object": { name: "shipTo", "@objectRef": "Delivery", "@storage": "jsonb" } },
    { "field.timestamp": { name: "updatedAt", "@autoSet": "onUpdate" } },
    { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
    { "group.views": { name: "create", "@views": ["code", "note", "total", "weight", "shipTo"] } },
    { "group.views": { name: "update", "@views": ["code", "note"] } },
  ] } },
  { "object.value": { name: "CancelInput", children: [{ "field.string": { name: "reason", "@required": true } }] } },
] } });

const ROW = { id: 7, code: "ORD-7", note: "Ring", updatedAt: "v1" };

function show(props: Partial<MetaFormProps>, form: Record<string, unknown> = { guided: true, testId: "order" }) {
  const sent: { path: string; method: string | undefined; body: unknown }[] = [];
  const fetcher: EntityFetcher = async <T,>(path: string, init?: RequestInit): Promise<T> => {
    if (init?.method === undefined || init.method === "GET") return ROW as T;
    const body: unknown = JSON.parse(String(init.body));
    sent.push({ path, method: init.method, body });
    return { ...ROW, ...(body as object) } as T;
  };
  const screens = defineScreens({ fetcher, baseUrl: "/api", form });
  const ui = render(<ScreensProvider screens={screens}><MetaForm entity="Order" model={model} {...props} /></ScreensProvider>);
  return { ui, sent };
}
const press = (el: HTMLElement) => act(async () => { fireEvent.click(el); });

describe("a guided <MetaForm>", () => {
  test("lists what needs a fix, with a way to each field, and sends nothing", async () => {
    const { ui, sent } = show({});
    expect(ui.getByTestId("order").hasAttribute("novalidate")).toBe(true);
    await press(ui.getByTestId("order.save"));
    await waitFor(() => ui.getByTestId("order.summary"));
    const field = ui.getByTestId("order.field.code");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(field.getAttribute("aria-describedby")!)).not.toBeNull();
    (document.activeElement as HTMLElement | null)?.blur();
    await press(ui.getByTestId("order.summary").querySelector("button")!);
    expect(document.activeElement).toBe(field);
    expect(sent).toEqual([]);
  });

  test("an unchanged edit says so and sends nothing; an edit sends only what changed", async () => {
    const { ui, sent } = show({ mode: "update", id: 7 });
    await waitFor(() => expect((ui.getByTestId("order.field.code") as HTMLInputElement).value).toBe("ORD-7"));
    await press(ui.getByTestId("order.save"));
    await waitFor(() => ui.getByTestId("order.summary"));
    expect(sent).toEqual([]);
    fireEvent.change(ui.getByTestId("order.field.note"), { target: { value: "Knock" } });
    await press(ui.getByTestId("order.save"));
    await waitFor(() => expect(sent.map((s) => [s.method, s.body])).toEqual([["PATCH", { note: "Knock" }]]));
  });

  test("money limits are said as money, in a value object too", async () => {
    const { ui } = show({});
    for (const name of ["total", "shipTo.fee"]) {
      const box = ui.getByTestId(`order.field.${name}`);
      fireEvent.focus(box);
      fireEvent.change(box, { target: { value: "3.00" } });
      fireEvent.blur(box);
    }
    await press(ui.getByTestId("order.save"));
    await waitFor(() => ui.getByTestId("order.summary"));
    expect(ui.getByTestId("order.summary.total").textContent).toBe("Total: At least $5.00.");
    expect(ui.getByTestId("order.summary.shipTo.fee").textContent).toBe("Fee: At least $5.00.");
  });

  test("a decimal stays as typed while it is being typed", async () => {
    const { ui, sent } = show({});
    fireEvent.change(ui.getByTestId("order.field.code"), { target: { value: "ORD-8" } });
    const weight = ui.getByTestId("order.field.weight") as HTMLInputElement;
    fireEvent.change(weight, { target: { value: "1.0" } });
    expect(weight.value).toBe("1.0");
    fireEvent.change(weight, { target: { value: "1.05" } });
    await press(ui.getByTestId("order.save"));
    await waitFor(() => expect(sent.map((s) => (s.body as { weight?: number }).weight)).toEqual([1.05]));
  });

  test("cancel calls the page; there is no button without it", async () => {
    let cancelled = 0;
    const { ui } = show({ onCancel: () => { cancelled += 1; } });
    await press(ui.getByTestId("order.cancel"));
    expect(cancelled).toBe(1);
    cleanup();
    expect(show({}).ui.queryByTestId("order.cancel")).toBeNull();
  });

  test("the optional mark is off until asked for", () => {
    expect(show({}).ui.container.textContent).not.toContain("optional");
    cleanup();
    expect(show({ optionalMark: true }).ui.container.textContent).toContain("optional");
  });

  test("a form with no such setting has no guide, ids or marks", async () => {
    const { ui } = show({ onCancel: undefined }, {});
    expect(ui.container.querySelector("[data-testid], form[novalidate]")).toBeNull();
  });

  test("the form of an action takes the app's settings", async () => {
    const given: unknown[] = [];
    const Form = createMetaActionForm(model, "CancelInput", {
      screens: defineScreens({ fetcher: async () => ({}) as never, form: { guided: true, testId: "stop" } }),
    });
    const ui = render(<Form onSubmit={(v) => { given.push(v); }} submitLabel="Stop it" />);
    await press(ui.getByTestId("stop.save"));
    await waitFor(() => ui.getByTestId("stop.summary"));
    fireEvent.change(ui.getByTestId("stop.field.reason"), { target: { value: "late" } });
    await press(ui.getByTestId("stop.save"));
    await waitFor(() => expect(given).toEqual([{ reason: "late" }]));
  });
});
