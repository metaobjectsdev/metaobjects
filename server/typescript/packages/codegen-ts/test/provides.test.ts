// ADR-0034 Amendment 12 — a generator declares what it provides in one place, and every consumer
// reads it through `providesOf`. The single-purpose markers 1.3.0 removed are not read: the runner
// refuses a generator that still sets one (runner.test.ts).
import { describe, expect, test } from "bun:test";
import { providesOf, removedGeneratorMarkers, REMOVED_GENERATOR_MARKERS, type Generator } from "../src/generator.js";
import { runEmitsHonoRoutes, runEmitsUiTier, runRoutesExpose } from "../src/ui-tier-gate.js";

const gen = (extra: Partial<Generator>): Generator => ({ name: "my-own", generate: () => [], ...extra });

describe("providesOf", () => {
  test("a generator that declares nothing provides nothing", () => {
    expect(providesOf(gen({}))).toEqual({
      entityModule: false, createBody: false, queries: false, names: false, reportExport: false, listExport: false, uiTier: false,
    });
  });

  test("reads the declaration", () => {
    const p = providesOf(gen({ provides: { queries: true, routes: { framework: "hono" }, apiDocs: { subDir: "api" } } }));
    expect(p.queries).toBe(true);
    expect(p.routes).toEqual({ framework: "hono" });
    expect(p.apiDocs).toEqual({ subDir: "api" });
  });

  test("ignores the removed markers, which removedGeneratorMarkers reports instead", () => {
    const legacy = {
      ...gen({}),
      emitsEntityModule: true, emitsQueries: true, emitsNames: true, emitsReportExport: true,
      emitsUiTier: true, emitsModelDocs: true, emitsApiDocs: { subDir: "api" },
      emitsHonoRoutes: true, mountsRoutes: { expose: ["list"] },
    } as Generator;
    expect(providesOf(legacy)).toEqual({
      entityModule: false, createBody: false, queries: false, names: false, reportExport: false, listExport: false, uiTier: false,
    });
    expect(removedGeneratorMarkers(legacy).sort()).toEqual(Object.keys(REMOVED_GENERATOR_MARKERS).sort());
    expect(removedGeneratorMarkers(gen({ provides: { queries: true } }))).toEqual([]);
  });

  test("a generator of your own, under any name, is seen by the run's consumers", () => {
    const mine = [gen({ name: "acme-ui", provides: { uiTier: true } }), gen({ name: "acme-hono", provides: { routes: { framework: "hono", expose: ["list"] } } })];
    expect(runEmitsUiTier(mine)).toBe(true);
    expect(runEmitsHonoRoutes(mine)).toBe(true);
    expect(runRoutesExpose(mine)?.restHono).toBeDefined();
    expect(runRoutesExpose(mine)?.rest).toBeUndefined();
  });
});
