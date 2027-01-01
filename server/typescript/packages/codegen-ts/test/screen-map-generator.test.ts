// Tests for `screenMapFile()`, the docs-site Screens page (including >60-box scoping),
// `agent/screens.md`, and the invented sample apps (`examples/dynamic-grid`,
// `examples/advanced-modeling`).
import { afterEach, describe, expect, test } from "bun:test";
import { proveCase } from "@metaobjectsdev/conformance/proof";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  MetaDataLoader,
  InMemoryStringSource,
  composeRegistry,
  coreProviders,
  buildDocsView,
  screenMap,
} from "@metaobjectsdev/metadata";
import { FileSource } from "@metaobjectsdev/metadata/core";
import { runGen } from "../src/runner.js";
import { defineConfig } from "../src/metaobjects-config.js";
import { agentDocsFile, docsSiteFile, screenMapFile } from "../src/generators/index.js";
import {
  buildScreensDocData,
  filterScreenMapScope,
  renderScreenMapSvg,
  SCREEN_MAP_LARGE_THRESHOLD,
} from "../src/screens-places-walk.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";

const REPO = resolve(import.meta.dir, "../../../../..");
const dirs: string[] = [];

function scratch(prefix = "mo-screen-map-"): string {
  const d = makeScratchDir(prefix);
  dirs.push(d);
  return d;
}

afterEach(() => {
  for (const d of dirs.splice(0)) removeTree(d);
});

async function loadFiles(paths: readonly string[]) {
  const loader = new MetaDataLoader({ registry: composeRegistry(coreProviders), strict: true });
  const res = await loader.load(paths.map((p) => new FileSource(p)));
  expect(res.errors).toEqual([]);
  return res.root;
}

describe("screenMapFile() — SVG screen map generator", () => {
  test("renders one box per place, marks hand pages, nests steps inside their page, and colors free vs written arrows", async () => {
    const modelPath = join(REPO, "fixtures/screen-map-conformance/model.json");
    const root = await loadFiles([modelPath]);
    const map = screenMap(root);
    const tmp = scratch();

    const first = await runGen({
      config: defineConfig({
        outDir: join(tmp, "src"),
        extStyle: "none",
        dbImport: "../db",
        dialect: "sqlite",
        targets: { docs: { outDir: join(tmp, "docs") } },
        generators: [screenMapFile()],
      }),
      metadata: root,
      projectRoot: tmp,
    });

    const svgPath = join(tmp, "docs", "screen-map.svg");
    expect(existsSync(svgPath)).toBe(true);
    const svg = readFileSync(svgPath, "utf8");
    expect(svg).toContain("<svg ");
    expect(svg).toContain("</svg>");

    // One box per place.
    for (const p of map.places) {
      expect(svg).toContain(`data-place="${p.name}"`);
    }

    // Hand pages marked, derived places marked, steps nested inside their parent container box.
    expect(svg).toContain('class="sm-box sm-box-hand');
    expect(svg).toContain(">hand page</text>");
    expect(svg).toContain('class="sm-box sm-box-step');

    const boxRect = (name: string) => {
      const m = new RegExp(
        `data-place="${name.replace(".", "\\.")}"[^>]*><title>[^<]*</title><rect[^>]*x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"`,
      ).exec(svg);
      expect(m, `rect for ${name}`).not.toBeNull();
      return { x: Number(m![1]), y: Number(m![2]), w: Number(m![3]), h: Number(m![4]) };
    };
    const parentRect = boxRect("importOrders");
    for (const stepName of ["importUpload", "importCheck", "importDone"]) {
      const s = boxRect(stepName);
      expect(s.x).toBeGreaterThan(parentRect.x);
      expect(s.y).toBeGreaterThan(parentRect.y);
      expect(s.x + s.w).toBeLessThan(parentRect.x + parentRect.w);
      expect(s.y + s.h).toBeLessThan(parentRect.y + parentRect.h);
    }

    // Free arrows grey, written arrows colored, every arrow from screenMap(root) drawn.
    expect(svg).toContain('class="sm-arrow sm-arrow-free"');
    expect(svg).toContain('class="sm-arrow sm-arrow-written"');
    for (const a of map.arrows) {
      expect(svg).toContain(`data-from="${a.from}" data-to="${a.to}" data-kind="${a.kind}"`);
    }

    // Byte-stable: second run emits identical bytes and does not rewrite the file.
    const mtimeBefore = statSync(svgPath).mtimeMs;
    const second = await runGen({
      config: defineConfig({
        outDir: join(tmp, "src"),
        extStyle: "none",
        dbImport: "../db",
        dialect: "sqlite",
        targets: { docs: { outDir: join(tmp, "docs") } },
        generators: [screenMapFile()],
      }),
      metadata: root,
      projectRoot: tmp,
    });
    expect(readFileSync(svgPath, "utf8")).toBe(svg);
    expect(statSync(svgPath).mtimeMs).toBe(mtimeBefore);
    expect(first.files.length).toBe(1);
    expect(second.files[0]?.status).toBe("unchanged");
    proveCase("screen-map-conformance/expected");
  });

  test("emits nothing when the model has no drawn objects and no written places", async () => {
    const loader = new MetaDataLoader({ registry: composeRegistry(coreProviders), strict: true });
    const res = await loader.load([
      new InMemoryStringSource(
        JSON.stringify({
          "metadata.root": {
            package: "empty",
            children: [{ "object.value": { name: "Note", children: [{ "field.string": { name: "text" } }] } }],
          },
        }),
        { id: "empty.json", format: "json" },
      ),
    ]);
    const tmp = scratch();
    const out = await runGen({
      config: defineConfig({
        outDir: join(tmp, "src"),
        extStyle: "none",
        dbImport: "../db",
        dialect: "sqlite",
        targets: { docs: { outDir: join(tmp, "docs") } },
        generators: [screenMapFile()],
      }),
      metadata: res.root,
      projectRoot: tmp,
    });
    expect(out.files).toEqual([]);
    expect(existsSync(join(tmp, "docs", "screen-map.svg"))).toBe(false);
  });
});

describe("sample apps — screenMapFile(), docsSiteFile() Screens page, and agent/screens.md", () => {
  test("examples/dynamic-grid (Workshop) produces SVG, Screens HTML page with component & path overrides, and agent/screens.md", async () => {
    const exampleDir = join(REPO, "examples/dynamic-grid");
    const root = await loadFiles([join(exampleDir, "metaobjects/meta.workshop.yaml")]);
    const tmp = scratch("mo-workshop-");

    await runGen({
      config: defineConfig({
        outDir: join(tmp, "src"),
        extStyle: "none",
        dbImport: "../db",
        dialect: "sqlite",
        targets: { docs: { outDir: join(tmp, "docs") } },
        generators: [screenMapFile({ title: "Workshop" }), agentDocsFile(), docsSiteFile({ output: "static", title: "Workshop" })],
      }),
      metadata: root,
      projectRoot: tmp,
      inputRoot: exampleDir,
      sourceRoots: [join(exampleDir, "metaobjects")],
    });

    const svg = readFileSync(join(tmp, "docs", "screen-map.svg"), "utf8");
    expect(svg).toContain('data-place="workshop"');
    expect(svg).toContain('data-frame="true"');
    expect(svg).toContain('data-place="today"');
    expect(svg).toContain('data-place="WorkOrder.list"');

    const screensHtml = readFileSync(join(tmp, "docs", "site", "screens.html"), "utf8");
    expect(screensHtml).toContain("<h1>Screens");
    expect(screensHtml).toContain("TodayPage");
    expect(screensHtml).toContain("/clients");
    expect(screensHtml).toContain("/today");
    expect(screensHtml).toContain("demo::workshop.WorkOrder.list");
    expect(screensHtml).toContain('id="screenScope"');

    const agentScreens = readFileSync(join(tmp, "docs", "agent", "screens.md"), "utf8");
    expect(agentScreens).toContain("# Screens");
    expect(agentScreens).toContain("| Place | Label | Kind | Address | Who may open | Component | Arrows in | Arrows out |");
    expect(agentScreens).toContain("`today`");
    expect(agentScreens).toContain("`TodayPage`");
    expect(agentScreens).toContain("`/clients`");
    expect(agentScreens).toContain("`WorkOrder.list`");
  });

  test("large app (>60 boxes) opens scoped to one frame or object by default", async () => {
    const entities = Array.from({ length: 16 }, (_, idx) => {
      const name = `Item${String(idx + 1).padStart(2, "0")}`;
      return {
        "object.entity": {
          name,
          children: [
            { "source.rdb": { "@table": `item_${idx + 1}` } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "title", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
          ],
        },
      };
    });
    const model = {
      "metadata.root": {
        package: "big::app",
        children: [
          ...entities,
          {
            "system.software": {
              name: "BigApp",
              children: [
                { "app.client": { name: "front", "@shell": "frontDesk" } },
                { "app.client": { name: "back", "@shell": "backOffice" } },
              ],
            },
          },
          { "place.page": { name: "frontDesk", "@title": "Front Desk", "@opens": ["Item01.list", "Item02.list"] } },
          {
            "place.page": {
              name: "backOffice",
              "@title": "Back Office",
              "@opens": ["Item03.list", "Item04.list", "Item05.list"],
            },
          },
        ],
      },
    };
    const loader = new MetaDataLoader({ registry: composeRegistry(coreProviders), strict: true });
    const res = await loader.load([new InMemoryStringSource(JSON.stringify(model), { id: "big.json", format: "json" })]);
    expect(res.errors).toEqual([]);

    const data = buildScreensDocData(res.root);
    expect(data.places.length).toBeGreaterThan(SCREEN_MAP_LARGE_THRESHOLD);

    const tmp = scratch("mo-large-screens-");
    mkdirSync(join(tmp, "metaobjects"), { recursive: true });
    writeFileSync(join(tmp, "metaobjects", "big.json"), JSON.stringify(model), "utf8");
    await runGen({
      config: defineConfig({
        outDir: join(tmp, "src"),
        extStyle: "none",
        dbImport: "../db",
        dialect: "sqlite",
        targets: { docs: { outDir: join(tmp, "docs") } },
        generators: [docsSiteFile({ output: "static", title: "BigApp" })],
      }),
      metadata: res.root,
      projectRoot: tmp,
      sourceRoots: [join(tmp, "metaobjects")],
    });

    const html = readFileSync(join(tmp, "docs", "site", "screens.html"), "utf8");
    // Opens on the first frame rather than all 66 boxes at once.
    expect(html).toContain(`more than ${SCREEN_MAP_LARGE_THRESHOLD}`);
    expect(html).toContain('<option value="frame:frontDesk" selected>');
    // The initial SVG only renders the scoped frame's places, not every entity.
    const svgMatch = /<div id="screenMapSvg" class="sm-wrap">([\s\S]*?)<\/div>/.exec(html);
    expect(svgMatch).not.toBeNull();
    const initialSvg = svgMatch![1]!;
    expect(initialSvg).toContain('data-place="Item01.list"');
    expect(initialSvg).not.toContain('data-place="Item16.list"');
    // And out-of-scope table rows start hidden by default.
    expect(html).toContain('<tr data-place="Item16.list" hidden>');
    // Scoped SVGs for every frame and object are shipped in explorer-data.js.
    const jsData = readFileSync(join(tmp, "docs", "site", "assets", "explorer-data.js"), "utf8");
    expect(jsData).toContain('"frame:frontDesk"');
    expect(jsData).toContain('"frame:backOffice"');
    expect(jsData).toContain('"object:Item16"');
  });

  test("draws steps nested inside other steps inside their top-level page box, preserves their arrows, scopes, and model-page links", async () => {
    const model = {
      "metadata.root": {
        package: "nest::app",
        children: [
          {
            "object.entity": {
              name: "Order",
              children: [
                { "source.rdb": { "@table": "orders" } },
                { "field.long": { name: "id" } },
                { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
              ],
            },
          },
          {
            "place.page": {
              name: "wizard",
              "@title": "Order Wizard",
              children: [
                {
                  "place.page": {
                    name: "stepA",
                    "@title": "Step A",
                    children: [
                      {
                        "place.page": {
                          name: "subStepB",
                          "@title": "Sub Step B",
                          "@opens": ["Order.list"],
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    };
    const loader = new MetaDataLoader({ registry: composeRegistry(coreProviders), strict: true });
    const res = await loader.load([new InMemoryStringSource(JSON.stringify(model), { id: "nest.json", format: "json" })]);
    expect(res.errors).toEqual([]);

    const view = buildDocsView({ root: res.root });
    const data = buildScreensDocData(res.root, { view });
    const wizardPlace = data.places.find((p) => p.name === "wizard");
    const stepAPlace = data.places.find((p) => p.name === "stepA");
    const subStepBPlace = data.places.find((p) => p.name === "subStepB");
    expect(wizardPlace?.nodeId).not.toBeNull();
    expect(stepAPlace?.nodeId).toBe(wizardPlace?.nodeId);
    expect(subStepBPlace?.nodeId).toBe(wizardPlace?.nodeId);

    const svg = renderScreenMapSvg(data.places, data.arrows);
    const boxRect = (name: string) => {
      const m = new RegExp(
        `data-place="${name.replace(".", "\\.")}"[^>]*><title>[^<]*</title><rect[^>]*x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"`,
      ).exec(svg);
      expect(m, `rect for ${name}`).not.toBeNull();
      return { x: Number(m![1]), y: Number(m![2]), w: Number(m![3]), h: Number(m![4]) };
    };
    const wizardRect = boxRect("wizard");
    const stepARect = boxRect("stepA");
    const subStepBRect = boxRect("subStepB");
    for (const s of [stepARect, subStepBRect]) {
      expect(s.x).toBeGreaterThan(wizardRect.x);
      expect(s.y).toBeGreaterThan(wizardRect.y);
      expect(s.x + s.w).toBeLessThan(wizardRect.x + wizardRect.w);
      expect(s.y + s.h).toBeLessThan(wizardRect.y + wizardRect.h);
    }
    expect(svg).toContain('data-from="wizard" data-to="stepA" data-kind="free"');
    expect(svg).toContain('data-from="stepA" data-to="subStepB" data-kind="free"');
    expect(svg).toContain('data-from="subStepB" data-to="Order.list" data-kind="written"');

    // Object scope for Order includes subStepB (1-hop neighbor) AND its ancestor chain (stepA, wizard).
    const scoped = filterScreenMapScope(data, "object:Order");
    const scopedNames = new Set(scoped.places.map((p) => p.name));
    expect(scopedNames.has("subStepB")).toBe(true);
    expect(scopedNames.has("stepA")).toBe(true);
    expect(scopedNames.has("wizard")).toBe(true);
    const scopedSvg = renderScreenMapSvg(scoped.places, scoped.arrows);
    expect(scopedSvg).toContain('data-place="subStepB"');
    expect(scopedSvg).toContain('data-from="subStepB" data-to="Order.list" data-kind="written"');
  });

  test("disambiguates object scope labels when two drawn objects share a short name across packages", async () => {
    const loader = new MetaDataLoader({ registry: composeRegistry(coreProviders), strict: true });
    const res = await loader.load([
      new InMemoryStringSource(
        JSON.stringify({
          "metadata.root": {
            package: "sales",
            children: [
              {
                "object.entity": {
                  name: "Order",
                  children: [
                    { "source.rdb": { "@table": "sales_orders" } },
                    { "field.long": { name: "id" } },
                    { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                  ],
                },
              },
            ],
          },
        }),
        { id: "sales.json", format: "json" },
      ),
      new InMemoryStringSource(
        JSON.stringify({
          "metadata.root": {
            package: "support",
            children: [
              {
                "object.entity": {
                  name: "Order",
                  children: [
                    { "source.rdb": { "@table": "support_orders" } },
                    { "field.long": { name: "id" } },
                    { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
                  ],
                },
              },
            ],
          },
        }),
        { id: "support.json", format: "json" },
      ),
    ]);
    expect(res.errors).toEqual([]);

    const data = buildScreensDocData(res.root);
    expect(data.objects.map((o) => o.label)).toEqual(["sales::Order", "support::Order"]);
  });
});
