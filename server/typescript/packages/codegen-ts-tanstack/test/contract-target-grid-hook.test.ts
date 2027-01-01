// The grid hook against a CONTRACT-ONLY target (`runtime: false`).
//
// `tanstackGridHook()` imports `<Entity>Filter` from the entity module
// unconditionally — every grid hook does, filter preset or not — while an
// ordinary entity with a table rendered to a contract-only target went through
// the value-object composer, which wrote no `<Entity>Filter` there. The
// generated hook then could not resolve the name: TS2305.
//
// The oracle is the co-emitted-output gate's: every name a generated file
// imports from a sibling module must actually be exported by it. This states
// it for the pair the bug broke — `<Entity>.grid.ts` and the contract-only
// `<Entity>.ts` — over one runGen, with the real emitters and the real target
// resolution. The reconciliation reads the modules against each other with the
// TypeScript PARSER (as the co-emitted gate does): no third-party typings are
// involved, so it cannot rot into stub noise, and it fails on exactly the
// missing export.

import { describe, test, expect, afterAll } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { runGen, defineConfig } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "@metaobjectsdev/codegen-ts/generators";
import { tanstackGridHook } from "../src/index.js";

// The consumer-owned database module a run's routes import. Never emitted by
// codegen; the reconciliation below skips it deliberately.
const DB_IMPORT = "./db";

const META = JSON.stringify({
  "metadata.root": {
    package: "acme",
    children: [
      { "object.entity": { name: "Customer", children: [
        { "source.rdb": { "@table": "customers" } },
        { "field.long": { name: "id" } },
        { "field.string": { name: "name", "@filterable": true } },
        { "field.string": { name: "email", "@filterable": true } },
        { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
        // A grid with NO @filter preset: the hook imports no columns module, so
        // the only generated siblings in play are the entity module and the
        // <Entity>.meta descriptor this generator emits beside the hook.
        { "layout.dataGrid": { name: "default", "@columns": ["id", "name"] } },
      ] } },
    ],
  },
});

const scratch: string[] = [];
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true });
});

/** One runGen over a contract-only target: the entity file AND the grid hook. */
async function generate(): Promise<string> {
  const dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "mo-141-contract-grid-"));
  scratch.push(dir);
  const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(META)]);
  expect(errors.map((e) => e.message)).toEqual([]);
  await runGen({
    config: defineConfig({
      outDir: dir, extStyle: "none", dbImport: DB_IMPORT, outputLayout: "flat" as const, dialect: "postgres",
      targets: { web: { outDir: dir, outputLayout: "flat" as const, runtime: false } },
      generators: [entityFile({ target: "web" }), tanstackGridHook({ target: "web" })],
    }),
    metadata: root,
  });
  return dir;
}

/** Exported names of an emitted module — type and value exports alike — read with the parser. */
function exportedNames(text: string): Set<string> {
  const sf = ts.createSourceFile("m.ts", text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const names = new Set<string>();
  for (const st of sf.statements) {
    if (!ts.canHaveModifiers(st) || !ts.getModifiers(st)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    if ((ts.isTypeAliasDeclaration(st) || ts.isInterfaceDeclaration(st)) && ts.isIdentifier(st.name)) names.add(st.name.text);
    else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name)) names.add(d.name.text);
    } else if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st) || ts.isEnumDeclaration(st)) && st.name) {
      names.add(st.name.text);
    }
  }
  return names;
}

describe("the grid hook and the contract-only entity file agree", () => {
  test("every name the hook imports from the entity module is exported there", async () => {
    const dir = await generate();
    const files = new Map(
      readdirSync(dir).filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"))
        .map((f) => [f, readFileSync(join(dir, f), "utf8")] as const),
    );
    expect(files.has("Customer.grid.ts")).toBe(true);
    expect(files.has("Customer.ts")).toBe(true);

    const hookText = files.get("Customer.grid.ts")!;
    const exportsByFile = new Map<string, Set<string>>([...files].map(([f, t]) => [f, exportedNames(t)]));
    const hook = ts.createSourceFile("Customer.grid.ts", hookText, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);

    // Every import of the hook that resolves to a GENERATED sibling: the name
    // must exist there. This is the TS2305 the bug produced, read off the files.
    const problems: string[] = [];
    const fromEntityModule: string[] = [];
    for (const st of hook.statements) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
      const spec = st.moduleSpecifier.text;
      if (!spec.startsWith("./") && !spec.startsWith("../")) continue; // third-party: not this gate's subject
      if (spec === DB_IMPORT) continue; // consumer-owned, never emitted
      const base = spec.replace(/^\.\//, "").replace(/\.tsx?$/, "");
      const target = [`${base}.ts`, `${base}.tsx`].find((c) => files.has(c));
      if (target === undefined) { problems.push(`Customer.grid.ts imports "${spec}" — no such emitted module`); continue; }
      if (!st.importClause?.namedBindings || !ts.isNamedImports(st.importClause.namedBindings)) continue;
      for (const el of st.importClause.namedBindings.elements) {
        const name = (el.propertyName ?? el.name).text;
        if (target === "Customer.ts") fromEntityModule.push(name);
        if (!exportsByFile.get(target)?.has(name)) {
          problems.push(`Customer.grid.ts imports { ${name} } from "${spec}" — ${target} does not export it`);
        }
      }
    }
    expect(problems).toEqual([]);
    // The hook really does import the filter type from the entity module — the
    // name the bug left unexported. Without this the reconciliation above could
    // pass vacuously if the hook ever stopped importing it.
    expect(fromEntityModule).toContain("CustomerFilter");
  });
});
