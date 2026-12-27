// #356 — `viewForContext`, the selector every emitter now reads a field's view through.
//
// The back-compat guarantee is the load-bearing half and is asserted first: a field
// declaring ONE view keeps its exact pre-#356 behaviour whatever that view is named.
// View names are already an `extends` ADDRESS (ADR-0029 `Customer.priceCents.display`),
// so re-reading a single view's name as a surface name would break addressing — the one
// way this fix could have broken every existing model.

import { describe, test, expect } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MetaField } from "@metaobjectsdev/metadata";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import {
  viewForContext,
  VIEW_CONTEXT_FORM,
  VIEW_CONTEXT_GRID,
  VIEW_CONTEXT_RECORD,
  isAppOwnedView,
  inspectScreensDrawCoverage,
  warnMissingAppOwnedViewDrawings,
} from "../src/view-context.js";

async function fieldWithViews(views: unknown[], extraChildren: unknown[] = []): Promise<MetaField> {
  const json = JSON.stringify({
    "metadata.root": {
      package: "acme",
      children: [
        { "object.entity": { name: "AuditEntry", children: [
          { "field.enum": { name: "outcome", "@values": ["PASS", "FAIL"], children: views } },
          ...extraChildren,
        ]}},
      ],
    },
  });
  const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(json)]);
  if (errors.length > 0) throw new Error(errors.map((e) => e.message).join("\n"));
  return root.objects()[0]!.ownFields()[0]!;
}

describe("viewForContext — one view or none is unambiguous", () => {
  test("no views → undefined (the caller's inferred-default path)", async () => {
    expect(viewForContext(await fieldWithViews([]), VIEW_CONTEXT_FORM)).toBeUndefined();
  });

  test("a single UNNAMED view applies to every surface", async () => {
    const f = await fieldWithViews([{ "view.dropdown": {} }]);
    expect(viewForContext(f, VIEW_CONTEXT_FORM)?.subType).toBe("dropdown");
    expect(viewForContext(f, VIEW_CONTEXT_GRID)?.subType).toBe("dropdown");
  });

  test("a single view named for something else STILL applies to every surface", async () => {
    // "display" is the name real models use, as an `extends` address. Scoping a lone
    // view by its name would silently drop it from every surface.
    const f = await fieldWithViews([{ "view.dropdown": { name: "display" } }]);
    expect(viewForContext(f, VIEW_CONTEXT_FORM)?.subType).toBe("dropdown");
    expect(viewForContext(f, VIEW_CONTEXT_GRID)?.subType).toBe("dropdown");
  });
});

describe("viewForContext — several views select by name", () => {
  const two = [
    { "view.dropdown": { name: "form" } },
    { "view.text": { name: "grid" } },
  ];

  test("each surface gets the view named for it", async () => {
    const f = await fieldWithViews(two);
    expect(viewForContext(f, VIEW_CONTEXT_FORM)?.subType).toBe("dropdown");
    expect(viewForContext(f, VIEW_CONTEXT_GRID)?.subType).toBe("text");
  });

  test("declaration order is not read", async () => {
    const f = await fieldWithViews([...two].reverse());
    expect(viewForContext(f, VIEW_CONTEXT_FORM)?.subType).toBe("dropdown");
    expect(viewForContext(f, VIEW_CONTEXT_GRID)?.subType).toBe("text");
  });

  test("an owned generator may ask for its own surface name", async () => {
    const f = await fieldWithViews([
      { "view.dropdown": { name: "form" } },
      { "view.hidden": { name: "export" } },
    ]);
    expect(viewForContext(f, "export")?.subType).toBe("hidden");
  });

  test("two UNNAMED views are the ambiguous case and throw", async () => {
    // Both load, both carry name "" — exactly the shape `views()[0]` resolved by position.
    const f = await fieldWithViews([{ "view.dropdown": {} }, { "view.text": {} }]);
    expect(() => viewForContext(f, VIEW_CONTEXT_FORM)).toThrow(/none is named "form"/);
  });

  test("the error names the field, every declared view, and the remedy", async () => {
    const f = await fieldWithViews([
      { "view.text": { name: "compact" } },
      { "view.textarea": {} },
    ]);
    let message = "";
    try { viewForContext(f, VIEW_CONTEXT_GRID); } catch (e) { message = (e as Error).message; }
    expect(message).toContain('AuditEntry.outcome');
    expect(message).toContain('view.text name="compact"');
    expect(message).toContain("view.textarea (no name)");
    expect(message).toContain('Name one of them "grid"');
  });

  test("several explicitly named non-surface views throw without groups, and select the first declared view on an object with view groups", async () => {
    const noGroup = await fieldWithViews([
      { "view.text": { name: "plain" } },
      { "view.hotlink": { name: "link" } },
    ]);
    expect(() => viewForContext(noGroup, VIEW_CONTEXT_GRID)).toThrow(/none is named "grid"/);

    const withGroup = await fieldWithViews(
      [
        { "view.text": { name: "plain" } },
        { "view.hotlink": { name: "link" } },
      ],
      [{ "group.views": { name: "list", "@views": ["outcome", "outcome.link"] } }],
    );
    expect(viewForContext(withGroup, VIEW_CONTEXT_FORM)?.subType).toBe("text");
    expect(viewForContext(withGroup, VIEW_CONTEXT_GRID)?.subType).toBe("text");
    expect(viewForContext(withGroup, VIEW_CONTEXT_RECORD)?.subType).toBe("text");
  });
});

describe("app-owned view classification and draw coverage warnings", () => {
  test("isAppOwnedView distinguishes core view subtypes from app-owned view names", () => {
    expect(isAppOwnedView("text")).toBe(false);
    expect(isAppOwnedView("hotlink")).toBe(false);
    expect(isAppOwnedView("image")).toBe(false);
    expect(isAppOwnedView("badge")).toBe(true);
    expect(isAppOwnedView("mapPin")).toBe(true);
  });

  test("inspectScreensDrawCoverage detects single-function and per-surface draw entries", () => {
    const cov = inspectScreensDrawCoverage(`
      export const screens = defineScreens<ScreensModel>({
        fetcher,
        draw: {
          badge: (v) => <span>{v}</span>,
          mapPin: { cell: PinCell, record: PinRecord, form: undefined },
          unset: undefined,
        },
      });
    `);
    expect(cov.kind).toBe("literal");
    if (cov.kind === "literal") {
      expect([...(cov.surfacesByKey.get("badge") ?? [])].sort()).toEqual(["form", "grid", "record"]);
      expect([...(cov.surfacesByKey.get("mapPin") ?? [])].sort()).toEqual(["grid", "record"]);
      expect(cov.surfacesByKey.has("unset")).toBe(false);
    }
  });

  test("inspectScreensDrawCoverage reads arrow types in type arguments and apostrophes in JSX text", () => {
    const cov = inspectScreensDrawCoverage(`
      export const screens = defineScreens<Model<{ load: () => Promise<void> }>>({
        draw: {
          badge: (v) => <span>It's {v}</span>,
          mapPin: PinDrawing,
        },
      });
    `);
    expect(cov.kind).toBe("literal");
    if (cov.kind === "literal") {
      expect([...cov.surfacesByKey.keys()].sort()).toEqual(["badge", "mapPin"]);
    }
  });

  test("inspectScreensDrawCoverage reports dynamic when a spread, computed key or method may add a drawing", () => {
    for (const config of [
      "{ ...shared }",
      "{ draw: { ...baseDraw, badge: Badge } }",
      "{ draw: { [PIN]: PinDrawing } }",
      "{ draw: { badge(v) { return v; } } }",
    ]) {
      expect(inspectScreensDrawCoverage(`defineScreens(${config});`).kind).toBe("dynamic");
    }
    const cov = inspectScreensDrawCoverage("defineScreens({ draw: { badge: { ...all } } });");
    expect(cov.kind === "literal" && cov.surfacesByKey.get("badge")?.size).toBe(3);
  });

  test("inspectScreensDrawCoverage returns dynamic when an apostrophe pairs with a later quote on the same line", () => {
    const cov = inspectScreensDrawCoverage(`
      export const screens = defineScreens({
        draw: {
          badge: (v) => <span>It's {v === 'x' ? 1 : 2}</span>,
          mapPin: PinDrawing,
        },
      });
    `);
    expect(cov.kind).toBe("dynamic");
  });

  test("warnMissingAppOwnedViewDrawings resolves directory index, NodeNext .js specifiers, and treats unreadable aliases or screens:true as dynamic", () => {
    const dir = mkdtempSync(join(tmpdir(), "view-ctx-screens-"));
    try {
      const genDir = join(dir, "generated");
      mkdirSync(genDir, { recursive: true });
      mkdirSync(join(dir, "screens"), { recursive: true });
      writeFileSync(
        join(dir, "screens", "index.tsx"),
        `export const screens = defineScreens({ draw: { badge: Badge } });\n`,
      );
      writeFileSync(
        join(dir, "alt-screens.tsx"),
        `export const screens = defineScreens({ draw: { badge: Badge } });\n`,
      );

      // Directory `../screens` backed by `screens/index.tsx` — must not throw EISDIR and must read `badge`.
      const wDir: string[] = [];
      warnMissingAppOwnedViewDrawings(
        { warn: (m) => wDir.push(m), config: { outDir: "generated" } as never, projectRoot: dir },
        ["badge", "mapPin"],
        VIEW_CONTEXT_FORM,
        "../screens",
      );
      expect(wDir.length).toBe(1);
      expect(wDir[0]).toContain("view.mapPin");

      // NodeNext `../alt-screens.js` backed by `alt-screens.tsx` — finds source file and silences covered `badge`.
      const wNodeNext: string[] = [];
      warnMissingAppOwnedViewDrawings(
        { warn: (m) => wNodeNext.push(m), config: { outDir: "generated" } as never, projectRoot: dir },
        ["badge", "mapPin"],
        VIEW_CONTEXT_FORM,
        "../alt-screens.js",
      );
      expect(wNodeNext.length).toBe(1);
      expect(wNodeNext[0]).toContain("view.mapPin");

      // Path alias `@/screens` and `screens: true` — unreadable on disk, treated as dynamic (no false warnings).
      const wAlias: string[] = [];
      warnMissingAppOwnedViewDrawings(
        { warn: (m) => wAlias.push(m), config: { outDir: "generated" } as never, projectRoot: dir },
        ["badge"],
        VIEW_CONTEXT_FORM,
        "@/screens",
      );
      expect(wAlias).toEqual([]);

      const wBoolTrue: string[] = [];
      warnMissingAppOwnedViewDrawings(
        { warn: (m) => wBoolTrue.push(m), config: { outDir: "generated" } as never, projectRoot: dir },
        ["badge"],
        VIEW_CONTEXT_FORM,
        true,
      );
      expect(wBoolTrue).toEqual([]);

      // `screens: false` — still warns once per app-owned view.
      const wBoolFalse: string[] = [];
      warnMissingAppOwnedViewDrawings(
        { warn: (m) => wBoolFalse.push(m), config: { outDir: "generated" } as never, projectRoot: dir },
        ["badge"],
        VIEW_CONTEXT_FORM,
        false,
      );
      expect(wBoolFalse.length).toBe(1);
      expect(wBoolFalse[0]).toContain("view.badge");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("warnMissingAppOwnedViewDrawings warns once per app-owned view name", () => {
    const warnings: string[] = [];
    warnMissingAppOwnedViewDrawings(
      { warn: (m) => warnings.push(m), config: { outDir: "/tmp" } as never },
      ["badge", "badge", "text", "mapPin"],
      VIEW_CONTEXT_FORM,
      undefined,
    );
    expect(warnings.length).toBe(2);
    expect(warnings[0]).toContain("view.badge");
    expect(warnings[1]).toContain("view.mapPin");
  });
});
