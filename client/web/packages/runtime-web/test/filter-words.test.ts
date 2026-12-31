import { expect, test } from "bun:test";
import { filterWords, type UiColumnFilterSpec } from "../src/index.js";

const spec = (kind: UiColumnFilterSpec["kind"], more: Partial<UiColumnFilterSpec> = {}): UiColumnFilterSpec =>
  ({ field: "f", kind, ops: ["eq"], ...more });

test("a filter reads as a person would say it", () => {
  const colours = spec("choice", { options: [{ value: "RED", label: "Red" }, { value: "BLUE", label: "Blue" }] });
  expect(filterWords(colours, "RED")).toBe("Red");
  expect(filterWords(colours, { in: ["RED", "BLUE"] })).toBe("Red; Blue");
  expect(filterWords(spec("boolean"), { eq: true })).toBe("Yes");
  expect(filterWords(spec("text"), { like: "50\\%%" })).toBe("starts with 50%");
  expect(filterWords(spec("number"), { gte: 3 })).toBe("at least 3");
  expect(filterWords(spec("number"), { gte: 3, lte: 5 })).toBe("3 to 5");
  expect(filterWords(spec("date"), { gte: "2026-01-02" })).toMatch(/^from .*2026/);
  expect(filterWords(spec("text"), { isNull: true })).toBe("empty");
  expect(filterWords(spec("currency", { currency: "USD" }), { gt: 1250 })).toBe("over 12.50");
});
