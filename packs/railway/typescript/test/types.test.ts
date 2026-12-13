// Every golden railway.ts compiled against the types of the SDK that reads it.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import ts from "typescript";
import { GOLDEN, walk } from "./golden.js";

const files = walk(GOLDEN).filter((f) => f.endsWith("railway.ts"));

/** What the compiler says of `file` against the SDK's types as railway-iac.d.ts writes them out. */
function compile(file: string, text?: string): string[] {
  const options: ts.CompilerOptions = { strict: true, noEmit: true, types: [], target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
  const host = ts.createCompilerHost(options);
  const read = host.readFile.bind(host);
  host.readFile = (f) => (f === file && text !== undefined ? text : read(f));
  const getSource = host.getSourceFile.bind(host);
  host.getSourceFile = (f, v) => (f === file && text !== undefined ? ts.createSourceFile(f, text, v) : getSource(f, v));
  const program = ts.createProgram([file, join(import.meta.dir, "railway-iac.d.ts")], options, host);
  return ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
}

describe("railway.ts compiles against the railway/iac types", () => {
  test.each(files.map((f) => [f.slice(GOLDEN.length + 1), f]))("%s", (_name, file) => {
    expect(compile(file)).toEqual([]);
  });

  test("and the check refuses what the SDK's types refuse", () => {
    const file = files.find((f) => f.includes("/switchyard/"))!;
    expect(compile(file, ts.sys.readFile(file)!.replace('"ON_FAILURE"', '"SOMETIMES"')).length).toBeGreaterThan(0);
    expect(compile(file, ts.sys.readFile(file)!.replace("cronSchedule", "schedule")).length).toBeGreaterThan(0);
  });
});
