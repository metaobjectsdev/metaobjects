// What the edit form of an operation input object lets through: an emptied optional field goes out
// as null, also when the object has a cross-field rule, and an emptied required field does not.

import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync } from "node:fs";
import { fromReact, generateForms, type Json } from "./generated-forms.js";

setDefaultTimeout(60_000);

const React = fromReact("react");
const { act, cleanup, fireEvent, render, waitFor } = fromReact("@testing-library/react");

const input = (name: string): Json => ({
  "object.value": {
    name,
    children: [
      { "field.string": { name: "code", children: [{ "validator.required": { name: "codeSet" } }] } },
      { "field.int": { name: "low" } },
      { "field.int": { name: "high" } },
      { "validator.comparison": { name: "order", "@left": "low", "@op": "lte", "@right": "high" } },
    ],
  },
});

const MODEL: Json[] = [
  input("CommandRangeInput"),
  input("AppRangeInput"),
  { "api.operational": { name: "RangeApi", children: [{ "operation.command": { name: "setRange", "@inputRef": "CommandRangeInput" } }] } },
];

describe("the edit form of an operation input object with a cross-field rule", () => {
  let dir: string;
  let load: (name: string) => Json;

  beforeAll(async () => {
    ({ dir, load } = await generateForms(MODEL, { guided: true, inputs: (o) => o.name === "AppRangeInput" }));
  });
  afterAll(() => { if (dir !== undefined) rmSync(dir, { recursive: true, force: true }); });
  afterEach(() => cleanup());

  for (const name of ["CommandRangeInput", "AppRangeInput"]) {
    test(`${name}: keeps the rule and the required field, and sends null for an emptied optional one`, async () => {
      const sent: unknown[] = [];
      const view = render(React.createElement(load(`${name}.form`)[`${name}Form`] as never, {
        testId: "op", defaultValues: { code: "a", low: 1, high: 5 }, onSubmit: (v: unknown) => { sent.push(v); },
      }));
      const set = (field: string, value: string) =>
        fireEvent.change(view.getByTestId(`op.field.${field}`), { target: { value } });
      const save = () => act(async () => { fireEvent.click(view.getByTestId("op.save")); });

      set("low", "9");
      await save();
      await waitFor(() => expect(view.queryByTestId("op.summary")).not.toBeNull());
      expect(sent).toEqual([]);

      set("low", "1");
      set("code", "");
      await save();
      await waitFor(() => expect(view.getByTestId("op.summary").textContent).toContain("Code"));
      expect(sent).toEqual([]);

      set("code", "a");
      set("low", "");
      await save();
      await waitFor(() => expect(sent).toEqual([{ code: "a", low: null, high: 5 }]));
    });
  }
});
