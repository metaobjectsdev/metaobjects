// The model explorer site (`generateExplorerSite`) over the public fixtures: the docs view
// corpus's shop fixture (requirements, a prompt, an unclaimed entity) and crm fixture
// (application-owned vocabulary), and the persistence-conformance fitness model (projections,
// reports, no requirements). Every view is built from a loaded model, as `meta gen` builds it.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { MetaDataLoader, buildDocsView, type DocsView } from "@metaobjectsdev/metadata";
import { FileSource } from "@metaobjectsdev/metadata/core";
import { EXPLORER_ASSET_NAMES, generateExplorerSite, readPromptTexts } from "../src/index.js";
import { corpusView, inlineView } from "./fixture/views.js";

const REPO = resolve(import.meta.dir, "../../../../..");
const SHOP = join(REPO, "fixtures/explorer-conformance/shop");
const FITNESS = join(REPO, "fixtures/persistence-conformance/canonical");

const dirs: string[] = [];
const scratch = (): string => {
  const d = mkdtempSync(join(tmpdir(), "explorer-site-"));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => relative(dir, join(f.parentPath, f.name)).split("\\").join("/"))
    .sort();
}

const shopView = await corpusView("shop");

function buildShop(view: DocsView = shopView): { out: string; pages: string[]; files: string[]; page: (p: string) => string } {
  const out = scratch();
  const r = generateExplorerSite({
    output: "static",
    view,
    outDir: out,
    title: "Shop",
    texts: readPromptTexts(view, [join(SHOP, "project/prompts"), join(SHOP, "project")]),
  });
  return { out, pages: r.pages, files: r.files, page: (p) => readFileSync(join(out, p), "utf8") };
}

async function buildFitness(): Promise<{ page: (p: string) => string; files: string[] }> {
  const root = (await new MetaDataLoader().load([new FileSource(join(FITNESS, "meta.fitness.json"))])).root;
  const view = buildDocsView({ root });
  const out = scratch();
  const r = generateExplorerSite({ output: "static", view, outDir: out, title: "Fitness", texts: readPromptTexts(view, [join(FITNESS, "prompts"), FITNESS]) });
  return { files: r.files, page: (p) => readFileSync(join(out, p), "utf8") };
}

describe("explorer site over explorer-conformance/shop", () => {
  const shop = buildShop();

  test("every page has the Menu button beside the rail it opens", () => {
    for (const p of shop.pages) {
      expect(shop.page(p)).toContain('<button id="menu" type="button" aria-controls="rail" aria-expanded="false">');
      expect(shop.page(p)).toContain('<header class="top" id="rail">');
    }
  });

  test("light is the default whatever the device says; dark comes from the toggle and is remembered", () => {
    const headScript = /<script>([\s\S]*?)<\/script>/.exec(shop.page("index.html"))![1]!;
    const saved = new Map<string, string>();
    const load = () => {
      const attrs = new Map<string, string>();
      const button: { onclick?: () => void } = {};
      const ctx: Record<string, unknown> = {
        document: {
          documentElement: {
            getAttribute: (n: string) => attrs.get(n) ?? null,
            setAttribute: (n: string, v: string) => attrs.set(n, v),
            classList: { toggle: () => false, contains: () => false },
          },
          body: { getAttribute: () => "" },
          querySelector: (s: string) => (s === "#theme" ? button : null),
          querySelectorAll: () => [],
        },
        localStorage: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) },
        getComputedStyle: () => ({ getPropertyValue: () => "" }),
        matchMedia: () => ({ matches: true }),
      };
      ctx.window = ctx;
      runInNewContext(headScript, ctx);
      runInNewContext(shop.page("assets/explorer.js"), ctx);
      return { theme: () => attrs.get("data-theme"), toggle: () => button.onclick!() };
    };
    const first = load();
    expect(first.theme()).not.toBe("dark");
    first.toggle();
    expect(first.theme()).toBe("dark");
    expect(saved.get("mo-theme")).toBe("dark");
    expect(load().theme()).toBe("dark");
  });

  test("the theme's typefaces are inside the stylesheet, with their licence", () => {
    const css = shop.page("assets/explorer.css");
    expect(css.match(/@font-face/g)).toHaveLength(3);
    for (const url of css.match(/url\([^)]{0,40}/g) ?? []) expect(url).toStartWith("url(data:font/woff2;base64,");
    expect(css).toContain("SIL OPEN FONT LICENSE Version 1.1");
    for (const name of ["Bricolage Grotesque", "Hanken Grotesk", "Fira Code"]) expect(css).toMatch(new RegExp(`${name}: Copyright \\d{4}`));
  });

  test("writes every screen, one page per object, prompt and requirement, and passes its own link check", () => {
    for (const p of [
      "index.html", "map.html", "matrix.html", "trace.html", "prompts.html", "api.html", "gaps.html",
      "requirements/features.html", "requirements/qualities.html", "model/index.html",
      "model/acme/shop/Order.html", "model/acme/shop/AuditEntry.html", "model/acme/shop/OrderNotePrompt.html",
      "requirements/acme/shop/Shop.html", "requirements/acme/shop/Shop.Checkout.Orders.Recorded.Quotable.html",
      "requirements/acme/shop/Addressable.html",
    ]) expect(shop.pages).toContain(p);
    // generateExplorerSite throws on a dangling link, so reaching here is the link check passing.
    for (const a of EXPLORER_ASSET_NAMES) expect(shop.files).toContain(`assets/${a}`);
    expect(shop.files).toContain("assets/explorer-data.js");
    expect(shop.files).toContain("explorer.json");
    expect(filesUnder(shop.out)).toEqual([...shop.files].sort());
  });

  test("is deterministic: a second build writes the same bytes", () => {
    const again = buildShop();
    for (const f of shop.files) expect(again.page(f)).toBe(shop.page(f));
  });

  test("the explorer.json it ships is the docs view it read, byte for byte", () => {
    expect(shop.page("explorer.json")).toBe(readFileSync(join(SHOP, "expected.json"), "utf8"));
  });

  test("S1, the main page: what the software does, from the counts and the requirement tree", () => {
    const index = shop.page("index.html");
    expect(index).toContain("<h1>What Shop does</h1>");
    expect(index.match(/class="card tile"/g)?.length).toBe(6);
    expect(index).toContain('<div class="n">2/3</div>');
    expect(index).toContain("requirements: 8 features, 1 quality");
    // A feature card: level badge, declared status, the roll-up bar, the level below.
    expect(index).toContain('<span class="lvl" title="Level 1">L1</span>');
    expect(index).toContain('href="requirements/acme/shop/Shop.html"');
    expect(index).toContain('<div class="bar" role="img"');
    // The summary slot stays folded and empty: this build makes no LLM call.
    expect(index).toContain('<details class="summary">');
    expect(index).toContain("No summary is generated in this build.");
  });

  test("a declared status is a filled chip with its glyph; a gate verdict is an outline", () => {
    const refunded = shop.page("requirements/acme/shop/Shop.Checkout.Orders.Refunded.html");
    expect(refunded).toContain('class="chip s-planned"');
    expect(refunded).toContain("○ planned");
    const shipping = shop.page("requirements/acme/shop/Shop.Checkout.Shipping.html");
    expect(shipping).toContain('class="chip s-live"');
    expect(shipping).toContain('class="chip v-warn"');
    // A verdict outline never also carries a declared-status fill.
    for (const p of shop.pages) {
      for (const m of shop.page(p).matchAll(/class="([^"]*)"/g)) {
        const classes = (m[1] ?? "").split(" ");
        if (classes.some((c) => c.startsWith("v-"))) expect(classes.filter((c) => c.startsWith("s-"))).toEqual([]);
      }
    }
    // Nothing on any page claims a test result.
    for (const p of shop.pages) expect(shop.page(p)).not.toMatch(/class="[^"]*\b(test-pass|test-fail|passed|failed)\b/);
  });

  test("an entity no requirement claims carries the gate's unclaimed outline and its warning", () => {
    const audit = shop.page("model/acme/shop/AuditEntry.html");
    expect(audit).toContain("chip v-unclaimed");
    expect(audit).toContain("WARN_REQUIREMENT_OBJECT_UNCLAIMED");
  });

  test("the unclaimed outline follows the finding's node field, not its message", async () => {
    const reworded = (node: string, message: string): Promise<DocsView> =>
      corpusView("shop", (input) => {
        const verify = input.verify as { requirements: { rows: Record<string, unknown>[] } };
        verify.requirements.rows = verify.requirements.rows.map((r) => (r["code"] === "WARN_REQUIREMENT_OBJECT_UNCLAIMED" ? { ...r, node, message } : r));
      });
    const auditPage = (view: DocsView): string => {
      const out = scratch();
      generateExplorerSite({ output: "static", view, outDir: out, title: "Shop" });
      return readFileSync(join(out, "model/acme/shop/AuditEntry.html"), "utf8");
    };
    expect(auditPage(await reworded("acme::shop::AuditEntry", "an entity is unclaimed"))).toContain("chip v-unclaimed");
    expect(auditPage(await reworded("", "no requirement claims 'acme::shop::AuditEntry'."))).not.toContain("chip v-unclaimed");
  });

  test("a field and a key that share a name get distinct anchors", () => {
    // AuditEntry names its field and its primary identity both `id` (fixtures/explorer-conformance/README.md).
    const audit = shop.page("model/acme/shop/AuditEntry.html");
    expect(audit.match(/id="m-id"/g)?.length).toBe(1);
    expect(audit.match(/id="m-identity-id"/g)?.length).toBe(1);
  });

  test("an object page says why it exists, holds its fields and lists what was generated from it", () => {
    const order = shop.page("model/acme/shop/Order.html");
    expect(order).toContain("Why it exists");
    expect(order).toContain('href="../../../requirements/acme/shop/Shop.Checkout.Orders.Recorded.html"');
    expect(order).toContain('id="m-reference"');
    expect(order).toContain("src/generated/acme/shop/Order.queries.ts");
    expect(order).toContain("/api/orders/{id}");
    // A member with no row (the source) still has an anchor, so the view's link to it lands.
    expect(order).toContain('<span id="m-source-db"></span>');
    expect(order).toContain('<div id="cymini" class="graph" data-node="acme::shop::Order"');
  });

  test("a prompt page shows its payload, reply and text, and which payload fields the text uses", () => {
    const prompt = shop.page("model/acme/shop/OrderNotePrompt.html");
    expect(prompt).toContain("OrderNoteRequest");
    expect(prompt).toContain('<b class="var">{{reference}}</b>');
  });

  test("a requirement page links its slice and its trace by query string", () => {
    const orders = shop.page("requirements/acme/shop/Shop.Checkout.Orders.html");
    expect(orders).toContain(`../../../map.html?slice=${encodeURIComponent("requirement:acme::shop::Shop.Checkout.Orders")}`);
    expect(orders).toContain("What the build proves about this entry");
  });

  test("every page is searchable by Pagefind and phone-ready", () => {
    for (const p of shop.pages) {
      const html = shop.page(p);
      expect(html).toContain("<main data-pagefind-body>");
      expect(html).toContain('name="viewport"');
    }
  });

  test("the graph library loads only on the pages that draw a graph, from the copy the site ships", () => {
    expect(shop.page("map.html")).toContain('<script src="assets/cytoscape.min.js"></script>');
    expect(shop.page("model/acme/shop/Order.html")).toContain('<script src="../../../assets/cytoscape.min.js"></script>');
    expect(shop.files).toContain("assets/cytoscape.min.js");
    expect(shop.page("gaps.html")).not.toContain("cytoscape");
  });

  test("an assetBase loads the graph library from that mirror and ships no copy", () => {
    const out = scratch();
    const r = generateExplorerSite({ output: "static", view: shopView, outDir: out, title: "Shop", assetBase: "https://mirror.example/npm/" });
    expect(readFileSync(join(out, "map.html"), "utf8")).toContain('<script src="https://mirror.example/npm/cytoscape@3.30.2/dist/cytoscape.min.js"></script>');
    expect(r.files).not.toContain("assets/cytoscape.min.js");
    expect(readFileSync(join(out, "map.html"), "utf8")).toContain('data-src="https://mirror.example/npm/3d-force-graph@1.77.0/dist/3d-force-graph.min.js"');
    expect(r.files).not.toContain("assets/3d-force-graph.min.js");
  });

  test("the map has a 3D mode, whose library ships with the site and loads only when chosen", () => {
    const map = shop.page("map.html");
    expect(map).toContain('<select id="dim"><option value="2d">2D</option><option value="3d">3D</option></select>');
    expect(map).toContain('<div id="g3d" class="graph" role="img" aria-label="Model map in 3D" data-src="assets/3d-force-graph.min.js" hidden></div>');
    // Loaded on demand by the theme script, never by a script tag.
    expect(map).not.toContain('<script src="assets/3d-force-graph.min.js">');
    expect(shop.files).toContain("assets/3d-force-graph.min.js");
    expect(shop.page("gaps.html")).not.toContain("3d-force-graph");
    // The vendored copy carries its MIT notice and those of what it bundles.
    const lib = readFileSync(join(shop.out, "assets/3d-force-graph.min.js"), "utf8");
    expect(lib.startsWith("/*!\n * 3d-force-graph 1.77.0")).toBe(true);
    expect(lib).toContain("---- three (MIT) ----");
  });
});

describe("explorer site over the fitness model", async () => {
  const fitness = await buildFitness();

  test("a projection page shows the read model: its base and each field's origin", () => {
    const stat = fitness.page("model/fitness/ProgramStat.html");
    expect(stat).toContain("Read model");
    expect(stat).toContain("origin.aggregate");
    expect(stat).toContain("view v_program_stat");
  });

  test("a report page shows where its rows come from, its dimensions and its measures", () => {
    const report = fitness.page("model/fitness/ProgramMinutes.html");
    expect(report).toContain("Dimensions");
    expect(report).toContain("Measures");
    expect(report).toContain(`href="../../model/fitness/Week.html#m-measure-totalMinutes"`);
    expect(report).toContain(`<tr><th>From</th><td><a class="k-entity" href="../../model/fitness/Week.html">Week</a>`);
  });

  test("with no requirements the main page says so, and no page claims an L5 column", () => {
    expect(fitness.page("index.html")).toContain("This model declares no requirements yet");
    expect(fitness.page("model/fitness/Program.html")).not.toContain("Claimed at L5");
  });
});

describe("explorer site over application-owned vocabulary (explorer-conformance/crm)", async () => {
  const view = await corpusView("crm");
  const build = (): { pages: string[]; page: (p: string) => string } => {
    const out = scratch();
    const r = generateExplorerSite({ output: "static", view, outDir: out, title: "Acme" });
    return { pages: r.pages, page: (p) => readFileSync(join(out, p), "utf8") };
  };

  test("every top-level node gets a page, and the site passes its own link check", () => {
    const { pages } = build();
    expect(pages).toContain("model/acme/crm/Lead.html");
    expect(pages).toContain("model/acme/crm/Lead.page-list.html");
    expect(pages).toContain("model/acme/tax/tax.html");
  });

  test("a custom type's generic page shows its kind, attributes, members and the requirement claiming it", () => {
    const { page } = build();
    const tax = page("model/acme/tax/tax.html");
    expect(tax).toContain("capability.module");
    expect(tax).toContain("Sales tax.");
    expect(tax).toContain("Each lead is stored with its email and account.");
    const list = page("model/acme/crm/Lead.page-list.html");
    expect(list).toContain("page.list");
    expect(list).toContain(`id="m-block-leads"`);
    // An attribute the loader resolves as a reference links to its node's page; one it does
    // not resolve stays text, whatever it happens to spell.
    expect(list).toContain(`href="../../../model/acme/crm/Lead.html"`);
    expect(list).toContain(`href="../../../model/acme/crm/Account.html"`);
    expect(list).toContain("<code>[&quot;email&quot;,&quot;accountId&quot;]</code>");
  });

  test("the map draws only edges whose two ends it draws", () => {
    const out = scratch();
    generateExplorerSite({ output: "static", view, outDir: out, title: "Acme" });
    const js = readFileSync(join(out, "assets/explorer-data.js"), "utf8");
    const data = JSON.parse(js.slice(js.indexOf("=") + 1).trim().replace(/;$/, "")) as { nodes: { id: string }[]; edges: { s: string; t: string; k: string; v?: string }[] };
    const drawn = new Set(data.nodes.map((n) => n.id));
    // The page.list references Lead and Account, but the map does not draw the page.
    expect(drawn.has("acme::crm::Lead[page.list]")).toBe(false);
    expect(data.edges.filter((e) => !drawn.has(e.s) || !drawn.has(e.t))).toEqual([]);
    expect(data.edges).toContainEqual({ s: "acme::crm::Lead", t: "acme::crm::Account", k: "references", v: "accountRef" });
  });

  test("an entity's page lists the custom node referencing it", () => {
    const { page } = build();
    expect(page("model/acme/crm/Account.html")).toContain(`href="../../../model/acme/crm/Lead.page-list.html"`);
  });

  test("the package page lists the custom nodes beside the objects", () => {
    const { page } = build();
    const crm = page("model/acme/crm/index.html");
    expect(crm).toContain(`href="../../../model/acme/crm/Lead.html"`);
    expect(crm).toContain(`href="../../../model/acme/crm/Lead.page-list.html"`);
  });
});

describe("explorer site page paths", () => {
  const model = (pkg: string | undefined, children: unknown[]): unknown => ({
    "metadata.root": { ...(pkg !== undefined ? { package: pkg } : {}), children },
  });
  const entity = (name: string): unknown => ({ "object.entity": { name, children: [{ "field.string": { name: "title" } }] } });

  test("an object named index does not take its package's index page", async () => {
    const out = scratch();
    const r = generateExplorerSite({ output: "static", view: await inlineView(model("acme", [entity("index"), entity("Order")])), outDir: out, title: "T" });
    expect(r.pages).toContain("model/acme/index.html");
    expect(r.pages).toContain("model/acme/index.node.html");
    expect(readFileSync(join(out, "model/acme/index.html"), "utf8")).toContain("Order");
  });

  test("a model with no package gets pages under a directory no package name can take", async () => {
    const out = scratch();
    const r = generateExplorerSite({ output: "static", view: await inlineView(model(undefined, [entity("Order")])), outDir: out, title: "T" });
    expect(r.pages).toContain("model/-root/Order.html");
  });

  test("a prompt's @textRef is read only below the directories it is given", async () => {
    const base = scratch();
    const prompts = join(base, "prompts");
    mkdirSync(prompts);
    writeFileSync(join(prompts, "ok.mustache"), "Hello {{name}}");
    writeFileSync(join(base, "secret.mustache"), "outside");
    const prompt = (name: string, ref: string): unknown => ({ "template.prompt": { name, "@textRef": ref, "@payloadRef": "Req" } });
    const req = { "object.value": { name: "Req", children: [{ "field.string": { name: "name" } }] } };
    const view = await inlineView(model("acme", [req, prompt("Ok", "ok"), prompt("Up", "../secret"), prompt("Abs", join(base, "secret"))]));
    const texts = readPromptTexts(view, [prompts]);
    expect(texts.get("acme::Ok")).toBe("Hello {{name}}");
    expect(texts.has("acme::Up")).toBe(false);
    expect(texts.has("acme::Abs")).toBe(false);
    expect(existsSync(join(base, "secret.mustache"))).toBe(true);
  });
});
