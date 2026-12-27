import "./setup.js";
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import type { UiColumnFilterKind, UiColumnFilterSpec } from "@metaobjectsdev/runtime-web";
import { ColumnFilter } from "../src/column-filter.js";

afterEach(() => { cleanup(); });

const RANGE = ["eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"];

function setup(kind: UiColumnFilterKind, more: Partial<UiColumnFilterSpec> & { value?: unknown } = {}) {
  const { value: initial, ...spec } = more;
  const sent: unknown[] = [];
  function Host() {
    const [value, setValue] = useState<unknown>(initial);
    return (
      <ColumnFilter
        label="When"
        spec={{ field: "when", kind, ops: RANGE, ...spec }}
        value={value}
        onChange={(v) => { sent.push(v); setValue(v); }}
      />
    );
  }
  render(<Host />);
  const rule = (value: string) => fireEvent.change(screen.getByLabelText("When filter rule"), { target: { value } });
  const field = (part: "value" | "from" | "to" = "value") => screen.getByLabelText<HTMLInputElement>(`When filter ${part}`);
  const type = (value: string, part?: "value" | "from" | "to") => fireEvent.change(field(part), { target: { value } });
  /** What `rule` with `text` sends last. */
  const send = (r: string, text: string) => { rule(r); type(text); return sent.at(-1); };
  return { sent, rule, field, type, send };
}

describe("a column filter: several values", () => {
  test("numbers take commas and semicolons", () => {
    const { send } = setup("number");
    expect(send("in", "1, 2, 3")).toEqual({ in: ["1", "2", "3"] });
    expect(send("in", "4;5; -6.5")).toEqual({ in: ["4", "5", "-6.5"] });
  });

  test("localized amounts keep their commas: a semicolon stands between them", () => {
    const { send } = setup("currency", { currency: "USD", locale: "en-US" });
    expect(send("in", "1,235.00; 1,236.00")).toEqual({ in: ["123500", "123600"] });
    cleanup();
    expect(setup("currency", { currency: "EUR", locale: "de-DE" }).send("in", "1.235,50; 7")).toEqual({ in: ["123550", "700"] });
  });

  test("a text that holds a comma is sent as an alternative: the server splits an in list on commas", () => {
    const { send } = setup("text", { ops: ["eq", "in"] });
    expect(send("in", "Smith; Lee")).toEqual({ in: ["Smith", "Lee"] });
    expect(send("in", "Smith, Ann; Lee")).toEqual({ or: [{ eq: "Smith, Ann" }, { eq: "Lee" }] });
    expect(send("in", "Smith, Ann")).toEqual({ or: [{ eq: "Smith, Ann" }] });
  });

  test("alternatives that come back from the address read as they were typed", () => {
    setup("text", { ops: ["eq", "in"], value: { or: [{ eq: "Smith, Ann" }, { eq: "Lee" }] } });
    expect(screen.getByLabelText<HTMLSelectElement>("When filter rule").value).toBe("in");
    expect(screen.getByLabelText<HTMLInputElement>("When filter value").value).toBe("Smith, Ann; Lee");
  });
});

describe("a column filter: a value that cannot be read", () => {
  test("is said beside the input, and the filter in force stays", () => {
    const { sent, send, field, type } = setup("number");
    send("in", "1, 2");
    const before = sent.length;
    type("1, 2, x3");
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("“x3” is not a number");
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(field().getAttribute("aria-describedby")).toBe(alert.id);
    expect(sent.length).toBe(before);
    type("1, 2, 3");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(field().hasAttribute("aria-invalid")).toBe(false);
    expect(sent.at(-1)).toEqual({ in: ["1", "2", "3"] });
    type("");
    expect(sent.at(-1)).toBeUndefined();
  });

  test.each([
    ["number", "eq", "12a"],
    ["currency", "eq", "ten"],
    ["date", "in", "2026-02-30"],
    ["datetime", "in", "2026-01-31"],
    ["instant", "in", "2026-01-31 25:00"],
    ["time", "in", "9.30"],
  ] as const)("%s: %s %s", (kind, rule, text) => {
    const { sent, send } = setup(kind);
    send(rule, text);
    expect(screen.getByRole("alert").textContent).toContain(`“${text}” is not`);
    expect(sent.filter((v) => v !== undefined)).toEqual([]);
  });

  test("a half-typed date, which the browser hands over as empty, does not clear the filter", () => {
    const { sent, rule, field, type } = setup("date");
    rule("eq");
    type("2026-01-31");
    const input = field();
    Object.defineProperty(input, "validity", { configurable: true, value: { badInput: true } });
    type("");
    expect(sent.at(-1)).toEqual({ eq: "2026-01-31" });
    expect(screen.getByRole("alert").textContent).toContain("is not a date");
  });
});

describe("a column filter: a date and time covers the whole minute", () => {
  const M = "2026-01-31T10:30";
  const START = `${M}:00`;
  const NEXT = "2026-01-31T10:31:00";

  test.each([
    ["eq", { gte: START, lt: NEXT }],
    ["ne", { or: [{ lt: START }, { gte: NEXT }] }],
    ["gt", { gte: NEXT }],
    ["gte", { gte: START }],
    ["lt", { lt: START }],
    ["lte", { lt: NEXT }],
  ] as const)("%s", (rule, filter) => {
    expect(setup("datetime").send(rule, M)).toEqual(filter);
  });

  test("between, and any of", () => {
    const { rule, type, sent, send } = setup("datetime");
    rule("between");
    type("2026-01-31T09:00", "from");
    type(M, "to");
    expect(sent.at(-1)).toEqual({ gte: "2026-01-31T09:00:00", lt: NEXT });
    expect(send("in", "2026-01-31 09:00, 2026-01-31 10:30")).toEqual({
      or: [{ gte: "2026-01-31T09:00:00", lt: "2026-01-31T09:01:00" }, { gte: START, lt: NEXT }],
    });
  });

  test("an instant is the minute in the person's own time zone", () => {
    const at = (text: string) => new Date(text).toISOString();
    expect(setup("instant").send("eq", M)).toEqual({ gte: at(START), lt: at(NEXT) });
  });

  test("the last minute of the day has none after it", () => {
    const { send } = setup("time");
    expect(send("eq", "10:30")).toEqual({ gte: "10:30:00", lt: "10:31:00" });
    expect(send("eq", "23:59")).toEqual({ gte: "23:59:00" });
    expect(send("lte", "23:59")).toEqual({ gte: "00:00:00" });
  });

  test("a second that is typed is that second", () => {
    expect(setup("time").send("eq", "10:30:15")).toEqual({ gte: "10:30:15", lt: "10:30:16" });
  });

  test("a filter that comes back from the address reads as it was typed", () => {
    const shown = (value: unknown) => {
      cleanup();
      setup("datetime", { value });
      const inputs = screen.getAllByLabelText<HTMLInputElement>(/^When filter (value|from|to)$/);
      return [screen.getByLabelText<HTMLSelectElement>("When filter rule").value, ...inputs.map((i) => i.value)];
    };
    expect(shown({ gte: START, lt: NEXT })).toEqual(["eq", M]);
    expect(shown({ or: [{ lt: START }, { gte: NEXT }] })).toEqual(["ne", M]);
    expect(shown({ gte: "2026-01-31T09:00:00", lt: NEXT })).toEqual(["between", "2026-01-31T09:00", M]);
    expect(shown({ or: [{ gte: START, lt: NEXT }, { gte: NEXT, lt: "2026-01-31T10:32:00" }] })).toEqual(["in", `${M}, 2026-01-31T10:31`]);
  });
});

describe("a column filter: starts with escapes LIKE wildcards", () => {
  const TEXT_OPS = ["eq", "ne", "in", "like", "isNull"];

  test.each([
    ["Pump", "Pump%"],
    ["A_1", "A\\_1%"],
    ["100%", "100\\%%"],
    ["%off", "\\%off%"],
    ["a\\b", "a\\\\b%"],
    ["end\\", "end\\\\%"],
    ["%_\\", "\\%\\_\\\\%"],
  ] as const)("typing %s sends { like: %s } and reads back as typed", (typed, wire) => {
    const { send } = setup("text", { ops: TEXT_OPS });
    expect(send("like", typed)).toEqual({ like: wire });
    cleanup();
    setup("text", { ops: TEXT_OPS, value: { like: wire } });
    expect(screen.getByLabelText<HTMLSelectElement>("When filter rule").value).toBe("like");
    expect(screen.getByLabelText<HTMLInputElement>("When filter value").value).toBe(typed);
  });

  test("an existing hand-written like value with plain backslash or no trailing wildcard reads cleanly", () => {
    setup("text", { ops: TEXT_OPS, value: { like: "100\\%" } });
    expect(screen.getByLabelText<HTMLInputElement>("When filter value").value).toBe("100%");
    cleanup();
    setup("text", { ops: TEXT_OPS, value: { like: "a\\x%" } });
    expect(screen.getByLabelText<HTMLInputElement>("When filter value").value).toBe("a\\x");
  });
});
