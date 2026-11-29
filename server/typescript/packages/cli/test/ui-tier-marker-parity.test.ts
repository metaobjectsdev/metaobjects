// F75 — "does this run emit a client UI tier?" is answered by each generator's
// `provides.uiTier` declaration alone (1.3.0 removed the name-based fallback that kept a
// copy ejected before the marker existed working). A shipped UI generator without the
// declaration silently stops `agent/ui.md` emitting for everyone who wires it, so every
// shipped one is checked here.
//
// It lives in `cli` because `cli` depends on the two PUBLISHED UI codegen packages.
//
// It does NOT cover the three `angular-*` generators: `codegen-ts-angular` is source-only
// (ADR-0048), unpublished, and not a dependency of `cli`, so nothing here can import them.
// They do carry `provides: { uiTier: true }` — the gate simply cannot see them.

import { describe, test, expect } from "bun:test";
import type { Generator } from "@metaobjectsdev/codegen-ts";
import { formFile } from "@metaobjectsdev/codegen-ts-react";
import { tanstackQuery, tanstackGrid, tanstackGridHook } from "@metaobjectsdev/codegen-ts-tanstack";

const SHIPPED: Generator[] = [formFile(), tanstackQuery(), tanstackGrid(), tanstackGridHook()];

describe("UI-tier marker", () => {
  test("every shipped UI generator declares provides.uiTier", () => {
    expect(SHIPPED.map((g) => [g.name, g.provides?.uiTier])).toEqual(
      SHIPPED.map((g) => [g.name, true]),
    );
  });
});
