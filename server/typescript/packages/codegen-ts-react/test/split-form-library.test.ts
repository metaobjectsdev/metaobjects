// The form library stays out of a page that only shows a record. Two halves: the light entry of
// `@metaobjectsdev/react`, and the `splitFormLibrary` setting that points generated files at it.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { defineConfig, runGen } from "@metaobjectsdev/codegen-ts";
import { REACT_FORM_ENTRY_NAMES, withLightReactImports } from "@metaobjectsdev/codegen-ts/engine";
import { formFile, recordFile, screensModelFile } from "../src/index.js";
import { formCompilerOptions } from "./form-compiler-options.js";

const REACT_SRC = join(import.meta.dir, "../../../../../client/web/packages/react/src");
/** Every name, type or value, that the compiler says each entry exports. */
function entryExports(...files: string[]): string[][] {
  const program = ts.createProgram(files.map((file) => join(REACT_SRC, file)), formCompilerOptions());
  const checker = program.getTypeChecker();
  return files.map((file) => checker
    .getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(join(REACT_SRC, file))!)!)
    .map((symbol) => symbol.name)
    .sort());
}

const scratch: string[] = [];
afterAll(() => { for (const dir of scratch) rmSync(dir, { recursive: true, force: true }); });

const MODEL = JSON.stringify({ "metadata.root": { package: "shop", children: [{ "object.entity": { name: "Order", children: [
  { "source.rdb": { "@table": "orders" } },
  { "field.long": { name: "id" } },
  { "field.string": { name: "code", "@required": true } },
  { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
  { "group.views": { name: "view", "@views": ["code"] } },
] } }] } });

async function generate(settings: { splitFormLibrary?: boolean }): Promise<(name: string) => string> {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([new InMemoryStringSource(MODEL)]);
  expect(errors).toEqual([]);
  const outDir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "split-form-library-"));
  scratch.push(outDir);
  const config = defineConfig({
    outDir, extStyle: "none", dbImport: "../db", dialect: "postgres", outputLayout: "flat",
    generators: [formFile(), recordFile(), screensModelFile()], ...settings,
  });
  await runGen({ config, metadata: root });
  return (name) => readFileSync(join(outDir, name), "utf8");
}

describe("splitFormLibrary", () => {
  test("a file that needs no form imports the light entry; a form keeps the main one", async () => {
    const [plain, split] = await Promise.all([generate({}), generate({ splitFormLibrary: true })]);
    const record = split("Order.record.tsx");
    expect(record).toContain('from "@metaobjectsdev/react/record";');
    expect(record).not.toContain('from "@metaobjectsdev/react";');
    expect(record.replace("@metaobjectsdev/react/record", "@metaobjectsdev/react")).toBe(plain("Order.record.tsx"));
    expect(split("Order.form.tsx")).toBe(plain("Order.form.tsx"));
  });

  test("an import with one name that needs a form is left alone", () => {
    const mixed = 'import { MetaRecord, type UiComponentMap } from "@metaobjectsdev/react";\n';
    expect(withLightReactImports(mixed)).toBe(mixed);
    expect(withLightReactImports('import type { UiComponentMap as Map } from "@metaobjectsdev/react";\n'))
      .toBe('import type { UiComponentMap as Map } from "@metaobjectsdev/react/record";\n');
  });

  test("the entries and the list of names agree: a new export goes in record.ts, or in form.ts and the list", () => {
    const [main, light, form] = entryExports("index.ts", "record.ts", "form.ts") as [string[], string[], string[]];
    expect(light.filter((n) => !main.includes(n))).toEqual([]);
    expect(main.filter((n) => !light.includes(n))).toEqual([...REACT_FORM_ENTRY_NAMES].sort());
    expect(form).toEqual([...REACT_FORM_ENTRY_NAMES].filter((n) => !n.startsWith("MetaRecord")).sort());
  }, 60_000);
});
