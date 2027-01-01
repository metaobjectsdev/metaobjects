// Cross-port conformance for the template.output render-helper generator.
//
// Loads the SHARED corpus at fixtures/template-output-render-conformance/ (the
// same meta.json + templates/ the Java port loads, and the oracle the phase-2
// ports — C#/Python/Kotlin — must match) and proves, end-to-end:
//   • document (WelcomePage) → renderWelcomePage({name:"Ada"}, provider) === "Hello Ada"
//   • email    (WelcomeEmail) → { subject:"Welcome Ada", htmlBody:"<p>Hi Ada</p>", textBody:"Hi Ada" }
//   • the drift/ case → codegen THROWS ERR_VAR_NOT_ON_PAYLOAD naming the field/ref/template.
//
// The expected outputs are pinned in the corpus README — this test is the TS
// half of the cross-port oracle (GeneratedRenderHelperConformanceTest is the
// Java half; both assert IDENTICAL strings).

import { describe, test, expect, afterAll } from "bun:test";
import { proveCase, proveTogether } from "@metaobjectsdev/conformance/proof";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { type EmailDocument } from "@metaobjectsdev/render";
import { FileSystemProvider } from "../src/render-engine/framework-provider.js";
import { renderRenderHelper } from "../src/templates/render-helper.js";
import { promptRender } from "../src/generators/prompt-render-file.js";
import { entityFile } from "../src/generators/entity-file.js";
import { makeRenderContext } from "../src/render-context.js";
import { buildPkMap } from "../src/pk-resolver.js";
import { buildRelationMap } from "../src/relation-resolver.js";
import type { GenContext } from "../src/generator.js";
import { removeTree } from "../src/scratch-dir.js";

// test → codegen-ts → packages → typescript → server → repo-root/fixtures
const CORPUS = resolve(import.meta.dir, "../../../../../fixtures/template-output-render-conformance");

const TEMP_DIRS: string[] = [];
afterAll(() => {
  for (const d of TEMP_DIRS) removeTree(d);
});

async function loadRootFromFile(metaJsonPath: string) {
  const json = readFileSync(metaJsonPath, "utf-8");
  const res = await new MetaDataLoader().load([new InMemoryStringSource(json)]);
  expect(res.errors).toEqual([]);
  return res.root;
}

// Multi-file (multi-package) load — one InMemoryStringSource per file, merged into
// a single root (mirrors fixtures/conformance/loader-same-name-distinct-packages).
async function loadRootFromFiles(...metaJsonPaths: string[]) {
  const sources = metaJsonPaths.map((p) => new InMemoryStringSource(readFileSync(p, "utf-8")));
  const res = await new MetaDataLoader().load(sources);
  expect(res.errors).toEqual([]);
  return res.root;
}

/** The generator context a real run hands entityFile(), in the package output layout: two value
 *  objects named Note are two modules, one per package directory(nothing is
 *  renamed; under the flat layout the claim registry refuses them). */
function genContext(root: Awaited<ReturnType<typeof loadRootFromFiles>>): GenContext {
  return {
    entities: root.objects(),
    loadedRoot: root,
    matches: () => true,
    projectRoot: "/tmp",
    config: { outDir: "/tmp", extStyle: "js", dbImport: "~/db", dialect: "sqlite", outputLayout: "package" } as never,
    renderContext: makeRenderContext({
      dialect: "sqlite",
      loadedRoot: root,
      outDir: "/tmp",
      dbImport: "~/db",
      outputLayout: "package",
      pkMap: buildPkMap(root),
      relationMap: buildRelationMap(root),
    }),
    warn: () => {},
  };
}

describe("render-helper conformance — shared cross-port corpus", () => {
  const provedMeta = proveTogether("template-output-render-conformance/meta", 3);
  test("document WelcomePage renders \"Hello Ada\"", async () => {
    const root = await loadRootFromFile(join(CORPUS, "meta.json"));
    const provider = new FileSystemProvider(join(CORPUS, "templates"));
    const src = renderRenderHelper(root, "WelcomePage", provider);

    const dir = mkdtempSync(join(import.meta.dir, "rh-conf-doc-"));
    TEMP_DIRS.push(dir);
    writeFileSync(join(dir, "payloads.ts"), "export interface Welcome { name: string; }\n");
    writeFileSync(join(dir, "WelcomePage.render.ts"), src);

    const mod = await import(join(dir, "WelcomePage.render.ts"));
    const out: string = mod.renderWelcomePage({ name: "Ada" }, provider);
    expect(out).toBe("Hello Ada");
    provedMeta();
  });

  test("email WelcomeEmail renders the pinned EmailDocument parts", async () => {
    const root = await loadRootFromFile(join(CORPUS, "meta.json"));
    const provider = new FileSystemProvider(join(CORPUS, "templates"));
    const src = renderRenderHelper(root, "WelcomeEmail", provider);

    const dir = mkdtempSync(join(import.meta.dir, "rh-conf-email-"));
    TEMP_DIRS.push(dir);
    writeFileSync(join(dir, "payloads.ts"), "export interface Welcome { name: string; }\n");
    writeFileSync(join(dir, "WelcomeEmail.render.ts"), src);

    const mod = await import(join(dir, "WelcomeEmail.render.ts"));
    const email: EmailDocument = mod.renderWelcomeEmail({ name: "Ada" }, provider);
    expect(email.subject).toBe("Welcome Ada");
    expect(email.htmlBody).toBe("<p>Hi Ada</p>");
    expect(email.textBody).toBe("Hi Ada");
    provedMeta();
  });

  // Gap 1 — email html SAFETY: the @format=html part escapes markup/XSS, while
  // the @format=text parts (subject, textBody) stay raw. Renders the EXISTING
  // WelcomeEmail with a special-char name; no fixture change. Expected strings
  // are derived from the actual engine output (xml escaper: < > & " ') and pinned.
  test("email WelcomeEmail escapes the html part but leaves text parts raw (XSS safety)", async () => {
    const root = await loadRootFromFile(join(CORPUS, "meta.json"));
    const provider = new FileSystemProvider(join(CORPUS, "templates"));
    const src = renderRenderHelper(root, "WelcomeEmail", provider);

    const dir = mkdtempSync(join(import.meta.dir, "rh-conf-email-xss-"));
    TEMP_DIRS.push(dir);
    writeFileSync(join(dir, "payloads.ts"), "export interface Welcome { name: string; }\n");
    writeFileSync(join(dir, "WelcomeEmail.render.ts"), src);

    const mod = await import(join(dir, "WelcomeEmail.render.ts"));
    const email: EmailDocument = mod.renderWelcomeEmail({ name: "<b>A & Co</b>" }, provider);

    // html part: < > & are entity-escaped → no raw <b> tag can reach a mail client.
    expect(email.htmlBody).toBe("<p>Hi &lt;b&gt;A &amp; Co&lt;/b&gt;</p>");
    expect(email.htmlBody).not.toContain("<b>A");
    // text parts (@format=text): raw, NOT escaped.
    expect(email.subject).toBe("Welcome <b>A & Co</b>");
    expect(email.textBody).toBe("Hi <b>A & Co</b>");
    provedMeta();
  });

  // Gaps 2 + 3 — nested customer + array-of-items with a {{#items}} section loop,
  // and a {{> shared/footer}} partial in the html body. Proves the field-tree
  // builder + build-time drift gate handle the nested/array shape (clean → no
  // throw) and that section loops + partials render for email.
  test("email OrderEmail renders nested customer + array items loop + partial footer", async () => {
    // The nested/array VOs live in nested/meta.json (a NO-PACKAGE sub-corpus) so a
    // BARE @objectRef resolves by short name identically across ports — isolating the
    // nested/array/partial shape from package resolution. (The fully-qualified @objectRef
    // case is gated separately by xpkg-collision/ below, per ADR-0041.) Both share templates/.
    const root = await loadRootFromFile(join(CORPUS, "nested", "meta.json"));
    const provider = new FileSystemProvider(join(CORPUS, "templates"));
    // The clean nested template must pass the build-time drift gate (no throw).
    const src = renderRenderHelper(root, "OrderEmail", provider);

    const dir = mkdtempSync(join(import.meta.dir, "rh-conf-order-"));
    TEMP_DIRS.push(dir);
    writeFileSync(
      join(dir, "payloads.ts"),
      "export interface Customer { name: string; }\n" +
        "export interface Item { sku: string; qty: number; }\n" +
        "export interface Order { customer: Customer; items: Item[]; }\n",
    );
    writeFileSync(join(dir, "OrderEmail.render.ts"), src);

    const mod = await import(join(dir, "OrderEmail.render.ts"));
    const email: EmailDocument = mod.renderOrderEmail(
      { customer: { name: "Ada" }, items: [{ sku: "A1", qty: 2 }, { sku: "B2", qty: 1 }] },
      provider,
    );

    expect(email.subject).toBe("Order for Ada");
    expect(email.htmlBody).toBe(
      "<h1>Ada</h1><ul><li>A1 x2</li><li>B2 x1</li></ul><hr/>Sent by Acme",
    );
    expect(email.textBody).toBe("Order for Ada: A1 x2; B2 x1;");
    // Gap 3 — the partial resolved into the html body.
    expect(email.htmlBody).toContain("<hr/>Sent by Acme");
    proveCase("template-output-render-conformance/nested");
  });

  // Cross-package short-name collision (ADR-0041 resolver + ADR-0044 naming):
  // xpkg-collision/ declares an object.value `Note` in BOTH acme::alpha (field
  // alphaText) and acme::beta (field betaText), and a payload `Digest` whose two
  // field.object children reference them by FULLY-QUALIFIED @objectRef
  // (acme::alpha::Note / acme::beta::Note). A bare-tail resolver strips both refs
  // to `Note` and binds BOTH to whichever package's Note loads first, so exactly
  // one of {{fromAlpha.alphaText}}/{{fromBeta.betaText}} lands on the wrong element
  // type and the build-time drift gate throws ERR_VAR_NOT_ON_PAYLOAD. FQN-exact
  // resolution binds each ref to its own package, so the clean template passes
  // and renders both fields. Render-tier analogue of loader-same-name-distinct-packages.
  //
  // The payload type for this fixture must be GENERATOR-emitted
  // (fixtures/template-output-render-conformance/README.md, xpkg-collision section) — never
  // hand-authored by the port runner. ADR-0056: it is the value objects' OWN interfaces, which
  // entityFile() emits. each keeps its name `Note`, in its own package's module; the
  // Digest module that meets both binds them under package-qualified local aliases.
  test("document DigestDoc resolves FQN nested @objectRef across a cross-package short-name collision", async () => {
    const dirRoot = join(CORPUS, "xpkg-collision");
    const root = await loadRootFromFiles(
      join(dirRoot, "meta.alpha.json"),
      join(dirRoot, "meta.beta.json"),
      join(dirRoot, "meta.app.json"),
    );
    const provider = new FileSystemProvider(join(CORPUS, "templates"));
    const ctx = genContext(root);
    // Must NOT throw: the FQN refs resolve to their own package's Note.
    const src = renderRenderHelper(root, "DigestDoc", provider, "js", ctx.renderContext, "acme/app/DigestDoc.render.ts");

    // GENERATOR-emitted value-object modules (not hand-authored) — the corpus contract.
    const files = await entityFile().generate(ctx);
    const byPath = new Map(files.map((f) => [f.path, f.content]));
    // Two DISTINCT types, each named Note, each carrying only its OWN value object's field.
    expect(byPath.get("acme/alpha/Note.ts")).toContain("export interface Note {");
    expect(byPath.get("acme/alpha/Note.ts")).toContain("alphaText: string;");
    expect(byPath.get("acme/beta/Note.ts")).toContain("export interface Note {");
    expect(byPath.get("acme/beta/Note.ts")).toContain("betaText: string;");
    // Nothing is renamed: no qualified type is declared anywhere.
    for (const content of byPath.values()) expect(content).not.toMatch(/interface Acme(Alpha|Beta)Note\b/);
    // Digest's fields point at the two Notes through local aliases; the helper imports Digest.
    const digest = byPath.get("acme/app/Digest.ts")!;
    expect(digest).toMatch(/type Note as AcmeAlphaNote,[\s\S]*?\} from "\.\.\/alpha\/Note\.js";/);
    expect(digest).toMatch(/type Note as AcmeBetaNote,[\s\S]*?\} from "\.\.\/beta\/Note\.js";/);
    expect(digest).toContain("fromAlpha?: AcmeAlphaNote | undefined;");
    expect(digest).toContain("fromBeta?: AcmeBetaNote | undefined;");
    expect(src).toContain(`import type { Digest } from "./Digest.js";`);

    const dir = mkdtempSync(join(import.meta.dir, "rh-conf-xpkg-"));
    TEMP_DIRS.push(dir);
    for (const f of files) {
      mkdirSync(dirname(join(dir, f.path)), { recursive: true });
      writeFileSync(join(dir, f.path), f.content);
    }
    writeFileSync(join(dir, "acme/app/DigestDoc.render.ts"), src);

    const mod = await import(join(dir, "acme/app/DigestDoc.render.ts"));
    const out: string = mod.renderDigestDoc(
      { fromAlpha: { alphaText: "AA" }, fromBeta: { betaText: "BB" } },
      provider,
    );
    expect(out).toBe("Alpha=AA Beta=BB");
    proveCase("template-output-render-conformance/xpkg-collision");
  });

  test("prompt ScorePrompt renders a field.float of 0.7 with its own digits", async () => {
    const root = await loadRootFromFile(join(CORPUS, "float-digits", "meta.json"));
    const provider = new FileSystemProvider(join(CORPUS, "templates"));
    const ctx = genContext(root);
    const entities = await entityFile().generate(ctx);
    const prompts = await promptRender().generate(ctx);
    expect(prompts).toHaveLength(1);

    const dir = mkdtempSync(join(import.meta.dir, "rh-conf-float-"));
    TEMP_DIRS.push(dir);
    for (const f of [...entities, ...prompts]) {
      mkdirSync(dirname(join(dir, f.path)), { recursive: true });
      writeFileSync(join(dir, f.path), f.content);
    }

    const mod = await import(join(dir, prompts[0]!.path));
    const out: string = mod.renderScorePrompt({ value: 0.7 }, provider);
    expect(out).toBe("score=0.7");
    proveCase("template-output-render-conformance/float-digits");
  });

  test("drift case THROWS ERR_VAR_NOT_ON_PAYLOAD (fails codegen)", async () => {
    const root = await loadRootFromFile(join(CORPUS, "drift", "meta.json"));
    const provider = new FileSystemProvider(join(CORPUS, "drift", "templates"));
    expect(() => renderRenderHelper(root, "WelcomePage", provider)).toThrow(
      /render-helper drift.*WelcomePage.*pages\/bad.*ERR_VAR_NOT_ON_PAYLOAD.*missing/,
    );
    proveCase("template-output-render-conformance/drift");
  });
});
