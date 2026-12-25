import { describe, expect, test } from "bun:test";
import { resolveDraw, type DrawRenderer, type ScreenDraw } from "../src/index.js";

describe("resolveDraw", () => {
  const fn: DrawRenderer<unknown, string> = (v) => `[${String(v)}]`;
  const cellFn: DrawRenderer<unknown, string> = (v) => `cell:${String(v)}`;
  const gridFn: DrawRenderer<unknown, string> = (v) => `grid:${String(v)}`;
  const formFn: DrawRenderer<unknown, string> = (v) => `form:${String(v)}`;
  const recordFn: DrawRenderer<unknown, string> = (v) => `record:${String(v)}`;

  test("a single function binding applies to every surface", () => {
    const draw: ScreenDraw<string, DrawRenderer<unknown, string>> = { badge: fn };
    expect(resolveDraw(draw, "badge", "grid")).toBe(fn);
    expect(resolveDraw(draw, "badge", "cell")).toBe(fn);
    expect(resolveDraw(draw, "badge", "form")).toBe(fn);
    expect(resolveDraw(draw, "badge", "record")).toBe(fn);
  });

  test("per-surface bindings match their own surface and bridge cell/grid", () => {
    const cellOnly: ScreenDraw<string, DrawRenderer<unknown, string>> = { badge: { cell: cellFn } };
    expect(resolveDraw(cellOnly, "badge", "grid")).toBe(cellFn);
    expect(resolveDraw(cellOnly, "badge", "cell")).toBe(cellFn);
    expect(resolveDraw(cellOnly, "badge", "form")).toBeUndefined();
    expect(resolveDraw(cellOnly, "badge", "record")).toBeUndefined();

    const both: ScreenDraw<string, DrawRenderer<unknown, string>> = {
      badge: { cell: cellFn, grid: gridFn, form: formFn, record: recordFn },
    };
    expect(resolveDraw(both, "badge", "grid")).toBe(gridFn);
    expect(resolveDraw(both, "badge", "cell")).toBe(cellFn);
    expect(resolveDraw(both, "badge", "form")).toBe(formFn);
    expect(resolveDraw(both, "badge", "record")).toBe(recordFn);
  });

  test("returns undefined when draw, key, or surface binding is absent", () => {
    expect(resolveDraw(undefined, "badge", "grid")).toBeUndefined();
    expect(resolveDraw({ badge: fn }, undefined, "grid")).toBeUndefined();
    expect(resolveDraw({ badge: fn }, "", "grid")).toBeUndefined();
    expect(resolveDraw({ badge: fn }, "other", "grid")).toBeUndefined();
  });
});
