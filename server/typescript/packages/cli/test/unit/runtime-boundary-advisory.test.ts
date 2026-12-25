// An ejected entity/routes generator imports the owned adapter copy in codegen/runtime/
// by a relative path. In a monorepo whose output sits in a workspace package that path
// leaves the package and the package's build rejects it (found upgrading a pnpm monorepo:
// `TS6059 … is not under 'rootDir'`). meta gen warns, naming the package.
import { describe, test, expect, afterEach } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  ejectedRuntimeBoundary, findRuntimeBoundaryCrossings, runtimeBoundaryWarnings,
} from "../../src/lib/runtime-boundary-advisory.js";

const TYPESCRIPT = resolve(import.meta.dirname, "../../node_modules/typescript");
const CROSSING = `import { mountCrudRoutes } from "../../codegen/runtime/drizzle-fastify/index";\n`;

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function project(): string {
  const d = mkdtempSync(join(tmpdir(), "mo-rt-boundary-"));
  dirs.push(d);
  writeFileSync(join(d, "package.json"), "{}");
  mkdirSync(join(d, "codegen/runtime/drizzle-fastify"), { recursive: true });
  writeFileSync(join(d, "codegen/runtime/drizzle-fastify/index.ts"), "export {};\n");
  return d;
}

function gen(root: string, rel: string, content: string): string {
  const abs = join(root, rel);
  mkdirSync(join(abs, ".."), { recursive: true });
  writeFileSync(abs, content);
  return abs;
}

describe("runtime boundary advisory", () => {
  test("a file in a workspace package importing ../codegen/runtime is named", () => {
    const root = project();
    mkdirSync(join(root, "apps/api"), { recursive: true });
    writeFileSync(join(root, "apps/api/package.json"), "{}");
    const f = gen(root, "apps/api/src/generated/User.routes.ts",
      `import { mountCrudRoutes } from "../../../../codegen/runtime/drizzle-fastify/index";\n`);
    const found = findRuntimeBoundaryCrossings(root, [f]);
    expect(found).toEqual([{ packageDir: "apps/api", example: "apps/api/src/generated/User.routes.ts" }]);
    const [w] = runtimeBoundaryWarnings(found);
    expect(w).toContain(`runtimeImport: "@metaobjectsdev/runtime-ts"`);
    expect(w).toContain("apps/api/");
  });

  test("a single-package project is not flagged", () => {
    const root = project();
    const f = gen(root, "src/generated/User.routes.ts",
      `import { mountCrudRoutes } from "../../codegen/runtime/drizzle-fastify/index";\n`);
    expect(findRuntimeBoundaryCrossings(root, [f])).toEqual([]);
  });

  test("output that imports the published package is not flagged", () => {
    const root = project();
    mkdirSync(join(root, "apps/api"), { recursive: true });
    writeFileSync(join(root, "apps/api/package.json"), "{}");
    const f = gen(root, "apps/api/src/generated/User.routes.ts",
      `import { mountCrudRoutes } from "@metaobjectsdev/runtime-ts/drizzle-fastify";\n`);
    expect(findRuntimeBoundaryCrossings(root, [f])).toEqual([]);
  });

  test("a runtime copy moved inside the package is not flagged", () => {
    const root = project();
    mkdirSync(join(root, "apps/api/codegen/runtime/drizzle-fastify"), { recursive: true });
    writeFileSync(join(root, "apps/api/package.json"), "{}");
    const f = gen(root, "apps/api/src/generated/User.routes.ts",
      `import { mountCrudRoutes } from "../../codegen/runtime/drizzle-fastify/index";\n`);
    expect(findRuntimeBoundaryCrossings(root, [f])).toEqual([]);
  });
});

// The rootDir cause, end to end, is integration/runtime-root-dir-warning.test.ts.
describe("runtime boundary advisory: rootDir", () => {
  function withTypeScript(files: Record<string, string>): string {
    const root = project();
    mkdirSync(join(root, "node_modules"));
    symlinkSync(TYPESCRIPT, join(root, "node_modules/typescript"), "dir");
    for (const [rel, content] of Object.entries(files)) gen(root, rel, content);
    return root;
  }
  const SRC = `{ "compilerOptions": { "rootDir": "src" }, "include": ["src"] }`;

  test("one finding per tsconfig, not one per file", () => {
    const root = withTypeScript({ "tsconfig.json": SRC });
    const files = ["A", "B"].map((n) => gen(root, `src/generated/${n}.routes.ts`, CROSSING));
    expect(findRuntimeBoundaryCrossings(root, files)).toEqual([
      { tsconfig: "tsconfig.json", rootDir: "src", example: "src/generated/A.routes.ts" },
    ]);
  });

  test("a crossing out of a workspace package is not reported again for that package's rootDir", () => {
    const root = withTypeScript({ "apps/api/package.json": "{}", "apps/api/tsconfig.json": SRC });
    const files = ["A", "B"].map((n) => gen(root, `apps/api/src/generated/${n}.routes.ts`,
      CROSSING.replace("../../", "../../../../")));
    expect(findRuntimeBoundaryCrossings(root, files)).toEqual([
      { packageDir: "apps/api", example: "apps/api/src/generated/A.routes.ts" },
    ]);
  });

  test("a copy that a referenced project compiles is not flagged", () => {
    const root = withTypeScript({
      "tsconfig.json": `{ "compilerOptions": { "rootDir": "src" }, "include": ["src"], "references": [{ "path": "./codegen/runtime" }] }`,
      "codegen/runtime/tsconfig.json": `{ "compilerOptions": { "composite": true } }`,
    });
    const f = gen(root, "src/generated/A.routes.ts", CROSSING);
    expect(findRuntimeBoundaryCrossings(root, [f])).toEqual([]);
    expect(ejectedRuntimeBoundary(root, "routesFile")).toEqual([]);
  });

  test("a tsconfig that does not compile the generated file is not blamed", () => {
    const root = withTypeScript({
      "tsconfig.json": `{ "compilerOptions": { "rootDir": "scripts" }, "include": ["scripts"] }`,
      "scripts/a.ts": "export {};\n",
    });
    const f = gen(root, "src/generated/A.routes.ts", CROSSING);
    expect(findRuntimeBoundaryCrossings(root, [f])).toEqual([]);
  });

  test("silent when the settings cannot be read, or the project has no TypeScript", () => {
    const broken = withTypeScript({ "tsconfig.json": "{ nope" });
    expect(findRuntimeBoundaryCrossings(broken, [gen(broken, "src/generated/A.routes.ts", CROSSING)])).toEqual([]);
    expect(ejectedRuntimeBoundary(broken, "routesFile")).toEqual([]);
    const without = project();
    gen(without, "tsconfig.json", SRC);
    expect(findRuntimeBoundaryCrossings(without, [gen(without, "src/generated/A.routes.ts", CROSSING)])).toEqual([]);
    expect(ejectedRuntimeBoundary(without, "routesFile")).toEqual([]);
  });

  test("eject reads the option from the config's calls, not from its text", () => {
    const set = `runtimeImport: "@metaobjectsdev/runtime-ts"`;
    const warns = (config: string): boolean => {
      const root = withTypeScript({ "tsconfig.json": SRC, "metaobjects.config.ts": config });
      return ejectedRuntimeBoundary(root, "routesFile").length > 0;
    };
    expect(warns(`export default { generators: [routesFile({ ${set} })] };`)).toBe(false);
    expect(warns(`const o = { ${set} };\nexport default { generators: [routesFile(o)] };`)).toBe(false);
    expect(warns(`const o = { ${set} };\nexport default { generators: [routesFile({ ...o })] };`)).toBe(false);
    expect(warns(`export default { generators: [entityFile({ ${set} }), routesFile()] };`)).toBe(true);
    expect(warns(`// ${set}\nexport default { generators: [routesFile()] };`)).toBe(true);
    expect(warns(`export default { generators: [] };`)).toBe(true);
  });
});
