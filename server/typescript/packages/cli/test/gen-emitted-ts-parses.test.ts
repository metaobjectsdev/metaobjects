// `meta gen` and `meta verify --codegen` refuse emitted TypeScript that does not parse.
//
// The reported case: an owned 1.2 entity composer joined the engine's fragments (which since
// 1.3.0 are writer `Frag`s, not ts-poet `Code`) with `joinCode`, which prints each fragment's
// imports again, so every entity file declared `import { z } from "zod"` twice. Gen, the
// zero-write regen and `verify --codegen` all passed, because none of them reads the output
// as code; the adopter's build was the first thing to object.
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { run } from "../src/index.js";
import { emittedTypeScriptProblems } from "../src/lib/emitted-ts-parse-check.js";

const WORKSPACE_TMP = resolve(import.meta.dirname, "fixtures", "__tmp__");
const DUP = 'import { z } from "zod";\nimport { z } from "zod";\nexport const S = z.string();\n';
const GOOD = 'import { z } from "zod";\nexport const S = z.string();\n';

function setupRepo(content: string): string {
  mkdirSync(WORKSPACE_TMP, { recursive: true });
  const root = mkdtempSync(join(WORKSPACE_TMP, "gen-ts-parses-"));
  mkdirSync(join(root, "metaobjects"), { recursive: true });
  writeFileSync(join(root, "metaobjects", "meta.app.json"), JSON.stringify({
    "metadata.root": { package: "app", children: [
      { "object.entity": { name: "Note", children: [
        { "source.rdb": { "@table": "notes" } }, { "field.long": { name: "id" } },
        { "identity.primary": { "@fields": "id" } } ] } },
    ] },
  }), "utf8");
  mkdirSync(join(root, ".metaobjects"), { recursive: true });
  writeFileSync(join(root, ".metaobjects", "config.json"), JSON.stringify({ schema_version: 1, sources: [] }), "utf8");
  writeConfig(root, content);
  return root;
}

function writeConfig(root: string, content: string): void {
  writeFileSync(join(root, "metaobjects.config.ts"), `
import { defineConfig } from "@metaobjectsdev/codegen-ts";
export default defineConfig({
  outDir: ${JSON.stringify(join(root, "generated"))},
  dialect: "postgres",
  extStyle: "none",
  generators: [{ name: "owned-composer", generate: () => [{ path: "Note.ts", content: ${JSON.stringify(content)} }] }],
});
`);
}

let err: string[];
let origLog: typeof console.log;
let origErr: typeof console.error;
beforeEach(() => {
  err = [];
  origLog = console.log;
  origErr = console.error;
  console.log = () => {};
  console.error = (...a: unknown[]) => { err.push(a.map(String).join(" ")); };
});
afterEach(() => {
  console.log = origLog;
  console.error = origErr;
});

describe("emitted TypeScript must parse", () => {
  test("the check names the file, the generator and the duplicate binding, and passes good output", () => {
    const files = [
      { fullPath: "/p/gen/Note.ts", content: DUP, generatedBy: "owned-composer" },
      { fullPath: "/p/gen/Ok.ts", content: GOOD, generatedBy: "entity-file" },
      { fullPath: "/p/gen/View.tsx", content: "export const V = () => <div>{1}</div>;\n", generatedBy: "form-file" },
      { fullPath: "/p/gen/notes.md", content: "import { z } from 'a';\nimport { z } from 'a';\n", generatedBy: "docs" },
    ];
    const problems = emittedTypeScriptProblems(files, "/p");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^gen\/Note\.ts \(generator "owned-composer"\) line 2:\d+: Identifier 'z' has already been declared/);
  });

  test("valid TypeScript passes: declaration files and an accessor class field", () => {
    const files = [
      { fullPath: "/p/gen/types.d.ts", content: "export const a: number;\nexport declare function f(x: string): void;\n", generatedBy: "types" },
      { fullPath: "/p/gen/types.d.mts", content: "export const b: string;\n", generatedBy: "types" },
      { fullPath: "/p/gen/types.d.cts", content: "export const c: boolean;\n", generatedBy: "types" },
      { fullPath: "/p/gen/Store.ts", content: "export class Store {\n  accessor count: number = 0;\n}\n", generatedBy: "store" },
    ];
    expect(emittedTypeScriptProblems(files, "/p")).toEqual([]);
  });

  // Valid TypeScript (tsc accepts it); Babel's transform, not its parser, cannot emit it.
  test("a namespace exporting a mutable binding passes", () => {
    const files = [
      { fullPath: "/p/gen/Let.ts", content: "namespace N { export let x }\n", generatedBy: "g" },
      { fullPath: "/p/gen/Var.ts", content: "namespace N { export var x = 1 }\n", generatedBy: "g" },
    ];
    expect(emittedTypeScriptProblems(files, "/p")).toEqual([]);
  });

  test("a file with an accessor field is still checked past it", () => {
    const content = "export class Store {\n  accessor count = 0;\n}\n" + DUP;
    const problems = emittedTypeScriptProblems([{ fullPath: "/p/gen/Store.ts", content, generatedBy: "store" }], "/p");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("Identifier 'z' has already been declared");
  });

  test.each([
    ["an unclosed brace", "export const a = {\n", "Unexpected token"],
    ["a missing expression", "export const a = ;\n", "Unexpected token"],
    ["an unterminated string", 'export const a = "x;\n', "Unterminated string constant"],
    ["a class declared twice", "class A {}\nclass A {}\n", "Identifier 'A' has already been declared"],
    ["an import redeclared", 'import { z } from "zod";\nconst z = 1;\n', 'Duplicate declaration "z"'],
    ["an unknown export", "export { nope };\n", "Export 'nope' is not defined"],
    ["return outside a function", "return 1;\n", "'return' outside of function"],
  ])("refuses %s, with its message", (_what, content, message) => {
    const problems = emittedTypeScriptProblems([{ fullPath: "/p/gen/Bad.ts", content, generatedBy: "g" }], "/p");
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(message);
  });

  test("meta gen writes output that parses byte for byte", async () => {
    // Nothing here is laid out as the parser would print it.
    const content = '// héllo\nimport  {z}  from "zod";\r\n\n\nexport const   S = z . string( ) ;;\n\tenum E { A=1 }\n';
    const root = setupRepo(content);
    try {
      expect(await run(["gen", "--cwd", root, "--format", "text"])).toBe(0);
      expect(readFileSync(join(root, "generated", "Note.ts"), "utf8")).toBe(content);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("meta gen refuses and writes nothing", async () => {
    const root = setupRepo(DUP);
    try {
      expect(await run(["gen", "--cwd", root, "--format", "text"])).toBe(1);
      const text = err.join("\n");
      expect(text).toContain("generated code does not parse");
      expect(text).toContain("owned-composer");
      expect(text).toContain("Identifier 'z' has already been declared");
      expect(existsSync(join(root, "generated", "Note.ts"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("meta verify --codegen fails on a render that does not parse", async () => {
    const root = setupRepo(GOOD);
    try {
      expect(await run(["gen", "--cwd", root, "--format", "text"])).toBe(0);
      writeConfig(root, DUP);
      err = [];
      expect(await run(["verify", "--codegen", "--cwd", root, "--format", "text"])).not.toBe(0);
      expect(err.join("\n")).toContain("generated code does not parse");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
