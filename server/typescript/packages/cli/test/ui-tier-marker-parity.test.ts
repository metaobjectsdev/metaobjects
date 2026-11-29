// F75 — "does this run emit a client UI tier?" (and the api reference's routes, queries and
// entity modules) is answered by each generator's `provides` declaration alone: 1.3.0 removed
// the name-based fallback that kept a copy ejected before the marker existed working. A shipped
// generator without its declaration silently drops the fact for everyone who wires it, so every
// shipped one is checked here, against `SHIPPED_PROVIDES_BY_NAME` — the map the runner warns from
// when an owned copy with a shipped name declares nothing (`undeclaredProvides`).
//
// It lives in `cli` because `cli` depends on the two PUBLISHED UI codegen packages.
//
// It does NOT cover the three `angular-*` generators: `codegen-ts-angular` is source-only
// (ADR-0048), unpublished, and not a dependency of `cli`, so nothing here can import them.
// They do carry `provides: { uiTier: true }` — the gate simply cannot see them.

import { describe, test, expect } from "bun:test";
import type { Generator } from "@metaobjectsdev/codegen-ts";
import { SHIPPED_PROVIDES_BY_NAME, undeclaredProvides } from "@metaobjectsdev/codegen-ts/engine";
import {
  apiDocsFile, entityFile, namesFile, queriesFile, reportExport, routesFile, routesFileHono,
} from "@metaobjectsdev/codegen-ts/generators";
import { formFile } from "@metaobjectsdev/codegen-ts-react";
import { tanstackQuery, tanstackGrid, tanstackGridHook } from "@metaobjectsdev/codegen-ts-tanstack";

const UI: Generator[] = [formFile(), tanstackQuery(), tanstackGrid(), tanstackGridHook()];
const SHIPPED: Generator[] = [
  entityFile(), queriesFile(), namesFile(), reportExport(), routesFile(), routesFileHono(), apiDocsFile(),
  ...UI,
];
const UNIMPORTABLE = new Set(["angular-form", "angular-grid", "angular-service"]);

describe("provides declarations", () => {
  test("every shipped UI generator declares provides.uiTier", () => {
    expect(UI.map((g) => [g.name, g.provides?.uiTier])).toEqual(UI.map((g) => [g.name, true]));
  });

  test("SHIPPED_PROVIDES_BY_NAME names every shipped generator that declares provides, by its key", () => {
    const named = Object.keys(SHIPPED_PROVIDES_BY_NAME).filter((n) => !UNIMPORTABLE.has(n)).sort();
    expect(SHIPPED.map((g) => g.name).sort()).toEqual(named);
    for (const g of SHIPPED) expect([g.name, undeclaredProvides(g)]).toEqual([g.name, undefined]);
  });

  test("a copy with a shipped name and no declaration is reported", () => {
    const { provides: _dropped, ...stale } = routesFile();
    expect(undeclaredProvides(stale as Generator)).toBe("routes");
    expect(undeclaredProvides({ ...formFile(), provides: {} })).toBe("uiTier");
    expect(undeclaredProvides({ ...formFile(), name: "my-form" })).toBeUndefined();
  });
});
