// A single-package project that compiles with `rootDir: "src"` and ejects its generators: the
// adapter copy lands in codegen/runtime/, outside `src`, and the generated code imports it, so the
// project's own `tsc` refuses the import (TS6059) while `meta gen` and `meta verify` pass. Both
// `meta eject` and `meta gen` say so, naming the tsconfig and the option that solves it.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { run } from "../../src/index.js";

const CLI_ROOT = resolve(import.meta.dirname, "..", "..");
const TSC = join(CLI_ROOT, "node_modules", "typescript", "bin", "tsc");
const OPTION = `runtimeImport: "@metaobjectsdev/runtime-ts"`;
const CAUSE = "is not under 'rootDir'";

const META = JSON.stringify({
  "metadata.root": {
    package: "acme::shop",
    children: [{
      "object.entity": {
        name: "Product",
        children: [
          { "source.rdb": { "@table": "products" } },
          { "field.long": { name: "id" } },
          { "field.string": { name: "name", "@required": true, "@filterable": true } },
          { "identity.primary": { "@fields": "id", "@generation": "increment" } },
        ],
      },
    }],
  },
});

const config = (option: string): string => `import { defineConfig } from "@metaobjectsdev/codegen-ts";
import { entityFile } from "./codegen/generators/entity.js";
import { queriesFile } from "./codegen/generators/queries.js";
import { routesFile } from "./codegen/generators/routes.js";

export default defineConfig({
  outDir: "src/gen",
  outputLayout: "flat",
  dialect: "sqlite",
  dbImport: "../db",
  extStyle: "js",
  generators: [entityFile(${option}), queriesFile(), routesFile(${option})],
});
`;

/** A tsconfig with a comment, so a plain JSON.parse of it would fail. */
const tsconfig = (rootDir: string | undefined, rest = ""): string => `{
  // the project's own settings
  "compilerOptions": {
    "target": "ES2022", "module": "NodeNext", "moduleResolution": "NodeNext", "strict": true,
    "skipLibCheck": true, "types": []${rootDir === undefined ? "" : `, "rootDir": "${rootDir}"`}
  },
  "include": ["src"]${rest}
}
`;

const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

function project(files: Record<string, string>, option = ""): string {
  const root = mkdtempSync(join(tmpdir(), "mo-root-dir-"));
  roots.push(root);
  const all: Record<string, string> = {
    "package.json": JSON.stringify({ name: "root-dir-app", type: "module" }),
    "metaobjects/meta.shop.json": META,
    "metaobjects.config.ts": config(option),
    "src/db.ts": "export const db: any = undefined;\n",
    ...files,
  };
  for (const [rel, content] of Object.entries(all)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  for (const name of ["typescript", "@metaobjectsdev/codegen-ts", "@metaobjectsdev/metadata", "drizzle-orm", "fastify", "zod"]) {
    const link = join(root, "node_modules", name);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(join(CLI_ROOT, "node_modules", name), link, "dir");
  }
  return root;
}

async function captured(argv: string[]): Promise<{ exit: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const { log, error } = console;
  console.log = (...a: unknown[]) => { out.push(a.join(" ")); };
  console.error = (...a: unknown[]) => { err.push(a.join(" ")); };
  try {
    return { exit: await run(argv), out: out.join("\n"), err: err.join("\n") };
  } finally {
    console.log = log;
    console.error = error;
  }
}

const boundaryWarnings = (err: string): string[] => err.split("\n").filter((l) => l.includes("owned HTTP adapter"));

/** Eject, then generate, and return what each said about the adapter copy. */
async function ejectAndGen(root: string): Promise<{ eject: string[]; ejectOut: string; gen: string[] }> {
  const eject = await captured(["eject", "entity", "queries", "routes", "--cwd", root, "--format", "text"]);
  expect(eject.exit).toBe(0);
  const gen = await captured(["gen", "--cwd", root]);
  expect(gen.err + gen.out).not.toContain("gen failed");
  expect(gen.exit).toBe(0);
  return { eject: boundaryWarnings(eject.err), ejectOut: eject.out, gen: boundaryWarnings(gen.err) };
}

describe("a tsconfig whose rootDir leaves out codegen/runtime/", () => {
  test("eject and gen each warn once, naming the tsconfig, its rootDir and the way out; tsc agrees", async () => {
    const root = project({ "tsconfig.json": tsconfig("src") });
    const said = await ejectAndGen(root);
    for (const lines of [said.eject, said.gen]) {
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("tsconfig.json leaves out: its `rootDir` is src/");
      expect(lines[0]).toContain(OPTION);
      expect(lines[0]).toContain("npm i -D @types/qs");
      expect(lines[0]).toContain("entity/routes generators");
    }
    // Said as a warning, so not again as the closing remark.
    expect(said.ejectOut).not.toContain("To import the package instead");
    const tsc = spawnSync(process.execPath, [TSC, "-p", ".", "--noEmit"], { cwd: root, encoding: "utf8" });
    expect(tsc.stdout).toContain("TS6059");
    expect(tsc.stdout).toContain(CAUSE);
  }, 60_000);

  test("a rootDir inherited through extends counts", async () => {
    const root = project({
      "config/base.json": `{ /* shared */ "compilerOptions": { "rootDir": "../src" } }`,
      "tsconfig.json": `{ "extends": "./config/base.json", "include": ["src"] }`,
    });
    const said = await ejectAndGen(root);
    expect(said.eject).toHaveLength(1);
    expect(said.gen).toHaveLength(1);
    expect(said.gen[0]).toContain("tsconfig.json leaves out: its `rootDir` is src/");
  }, 60_000);

  test("a solution tsconfig is followed to the project that compiles the code", async () => {
    const root = project({
      "tsconfig.json": `{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }`,
      "tsconfig.app.json": tsconfig("src"),
    });
    const said = await ejectAndGen(root);
    expect(said.eject).toHaveLength(1);
    expect(said.gen).toHaveLength(1);
    expect(said.gen[0]).toContain("tsconfig.app.json leaves out");
  }, 60_000);

  test("the structured eject document carries the warning", async () => {
    const root = project({ "tsconfig.json": tsconfig("src") });
    const { exit, out } = await captured(["eject", "routes", "--cwd", root, "--format", "json"]);
    expect(exit).toBe(0);
    const { warnings } = JSON.parse(out) as { warnings: string[] };
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("the ejected routes generator,");
  });
});

describe("a project whose build is fine is told nothing", () => {
  test("the option is already set", async () => {
    const root = project({ "tsconfig.json": tsconfig("src") }, `{ ${OPTION} }`);
    const said = await ejectAndGen(root);
    expect(said.eject).toEqual([]);
    expect(said.gen).toEqual([]);
    expect(readFileSync(join(root, "src/gen/Product.routes.ts"), "utf8")).toContain("@metaobjectsdev/runtime-ts/");
  }, 60_000);

  for (const [name, rootDir] of [["the rootDir covers codegen/runtime/", "."], ["no rootDir is set", undefined]] as const) {
    test(name, async () => {
      const said = await ejectAndGen(project({ "tsconfig.json": tsconfig(rootDir) }));
      expect(said.eject).toEqual([]);
      expect(said.gen).toEqual([]);
      expect(said.ejectOut).toContain("To import the package instead");
    }, 60_000);
  }
});
