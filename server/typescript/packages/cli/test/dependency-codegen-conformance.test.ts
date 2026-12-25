// The CODEGEN arm of fixtures/dependency-conformance (FR-023): a dependency's value object
// that an application's own generated entity reaches is generated with the application's own
// code (along with any transitive value objects and shared enums it uses), and nothing else
// of the dependency is generated. When `scope.exclude` rules out a reached value object,
// generation stops before writing anything and names the field, the value object and the
// setting. Every generated tree is compiled with the TypeScript compiler.

import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import { DEFAULT_METAOBJECTS_DIR, LOCK_FILE, loadMemory, resolveCollection } from "@metaobjectsdev/sdk";
import { defineConfig, runGen } from "@metaobjectsdev/codegen-ts";
import { barrel, entityFile, namesFile } from "@metaobjectsdev/codegen-ts/generators";

interface Case {
  readonly name: string;
  readonly tree: Record<string, string>;
  readonly treeFiles?: Record<string, string>;
  readonly config: unknown | null;
  readonly lock?: unknown;
  readonly expectGenerated?: readonly string[];
  readonly expectNotGenerated?: readonly string[];
  readonly expectGenerateError?: Readonly<Record<string, string>>;
}

const CORPUS_DIR = resolve(import.meta.dir, "../../../../../fixtures/dependency-conformance");

const TSC_OPTIONS: ts.CompilerOptions = {
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  target: ts.ScriptTarget.ESNext,
  types: [],
  noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true,
  strict: true,
  verbatimModuleSyntax: true,
  isolatedModules: true,
  noUncheckedSideEffectImports: true,
  moduleDetection: ts.ModuleDetectionKind.Force,
  skipLibCheck: true,
  noEmit: true,
};

async function materialize(c: Case): Promise<string> {
  // Created under import.meta.dir so TypeScript's module resolution finds workspace `zod` and `drizzle-orm`.
  const root = await mkdtemp(join(import.meta.dir, "tmp-dep-codegen-"));
  for (const [rel, content] of Object.entries(c.tree)) {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await writeFile(join(root, rel), content);
  }
  for (const [rel, corpusRel] of Object.entries(c.treeFiles ?? {})) {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await copyFile(join(CORPUS_DIR, corpusRel), join(root, rel));
  }
  const dir = join(root, DEFAULT_METAOBJECTS_DIR);
  await mkdir(dir, { recursive: true });
  if (c.config !== null) await writeFile(join(dir, "config.json"), JSON.stringify(c.config, null, 2));
  if (c.lock !== undefined) await writeFile(join(dir, LOCK_FILE), JSON.stringify(c.lock, null, 2));
  return root;
}

function shortName(fqn: string): string {
  const i = fqn.lastIndexOf("::");
  return i === -1 ? fqn : fqn.slice(i + 2);
}

function collectTsFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const entry of readdirSync(d)) {
      if (entry === ".metaobjects") continue;
      const full = join(d, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (entry.endsWith(".ts")) out.push(full);
    }
  };
  walk(dir);
  return out.sort();
}

const allCases: Case[] = JSON.parse(await readFile(join(CORPUS_DIR, "cases.json"), "utf8")).cases as Case[];
const generatedCases = allCases.filter((c) => c.expectGenerated !== undefined);
const errorCases = allCases.filter((c) => c.expectGenerateError !== undefined);

describe("dependency conformance: the codegen arm", () => {
  test("corpus has codegen cases (a silent zero-case run is a failed gate)", () => {
    expect(generatedCases.length).toBeGreaterThan(0);
    expect(errorCases.length).toBeGreaterThan(0);
  });

  for (const layout of ["flat", "package"] as const) {
    for (const c of generatedCases) {
      test(`${c.name} (${layout})`, async () => {
        const root = await materialize(c);
        try {
          const collection = await resolveCollection(root, { explicitDir: root });
          const metadata = await loadMemory(root, {
            files: collection.files,
            fileIds: collection.fileIds,
            importedPackages: collection.importedPackages,
            importedNodes: collection.importedNodes,
          });
          const outDir = join(root, "generated");
          await runGen({
            config: defineConfig({
              outDir,
              extStyle: "js",
              dialect: "postgres",
              outputLayout: layout,
              generators: [entityFile({ allowlists: false }), namesFile(), barrel()],
            }),
            metadata,
            projectRoot: root,
            scope: collection.inScope,
            imported: collection.imported,
            ...(collection.excludedByScope !== undefined && { excludedByScope: collection.excludedByScope }),
          });

          const files = collectTsFiles(outDir);
          expect(files.length).toBeGreaterThan(0);
          const allText = files
            .map((f) => `${f.slice(outDir.length + 1)}\n${readFileSync(f, "utf8")}`)
            .join("\n");

          for (const want of c.expectGenerated ?? []) {
            const name = shortName(want);
            expect(new RegExp(`export (?:type|interface|const) ${name}\\b`).test(allText)).toBe(true);
          }
          for (const absent of c.expectNotGenerated ?? []) {
            expect(allText).not.toContain(shortName(absent));
          }

          writeFileSync(join(outDir, "package.json"), JSON.stringify({ type: "module" }));
          const program = ts.createProgram(files, TSC_OPTIONS);
          const diagnostics = ts.getPreEmitDiagnostics(program).map((d) => {
            const where =
              d.file && d.start !== undefined
                ? `${d.file.fileName.slice(outDir.length + 1)}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1} `
                : "";
            return `${where}${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`;
          });
          expect(diagnostics).toEqual([]);
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      });
    }
  }

  for (const c of errorCases) {
    test(c.name, async () => {
      const root = await materialize(c);
      try {
        const collection = await resolveCollection(root, { explicitDir: root });
        const metadata = await loadMemory(root, {
          files: collection.files,
          fileIds: collection.fileIds,
          importedPackages: collection.importedPackages,
          importedNodes: collection.importedNodes,
        });
        const outDir = join(root, "generated");
        let caught: unknown;
        try {
          await runGen({
            config: defineConfig({
              outDir,
              extStyle: "js",
              dialect: "postgres",
              outputLayout: "flat",
              generators: [entityFile({ allowlists: false }), namesFile(), barrel()],
            }),
            metadata,
            projectRoot: root,
            scope: collection.inScope,
            imported: collection.imported,
            ...(collection.excludedByScope !== undefined && { excludedByScope: collection.excludedByScope }),
          });
        } catch (err) {
          caught = err;
        }
        expect(caught).toBeDefined();
        const message = caught instanceof Error ? caught.message : String(caught);
        for (const part of Object.values(c.expectGenerateError ?? {})) {
          expect(message).toContain(part);
        }
        expect(collectTsFiles(outDir)).toEqual([]);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  }

  test("scope.exclude on the project's own value object does not refuse the run", async () => {
    const base = allCases.find((c) => c.name === "a-dependency-adds-its-artifact-to-the-resolved-set")!;
    const root = await materialize({
      ...base,
      config: { ...(base.config as object), scope: { exclude: ["app::Note"] } },
      tree: {
        ...base.tree,
        "metaobjects/meta.extra.json": JSON.stringify({
          "metadata.root": {
            package: "app",
            children: [
              { "object.value": { name: "Note", children: [{ "field.string": { name: "text" } }] } },
              {
                "object.value": {
                  name: "Memo",
                  children: [{ "field.object": { name: "note", "@objectRef": "app::Note" } }],
                },
              },
            ],
          },
        }),
      },
    });
    try {
      const collection = await resolveCollection(root, { explicitDir: root });
      const metadata = await loadMemory(root, {
        files: collection.files,
        fileIds: collection.fileIds,
        importedPackages: collection.importedPackages,
        importedNodes: collection.importedNodes,
      });
      const outDir = join(root, "generated");
      await runGen({
        config: defineConfig({ outDir, extStyle: "js", dialect: "postgres", generators: [entityFile({ allowlists: false })] }),
        metadata,
        projectRoot: root,
        scope: collection.inScope,
        imported: collection.imported,
        ...(collection.excludedByScope !== undefined && { excludedByScope: collection.excludedByScope }),
      });
      expect(collectTsFiles(outDir).length).toBeGreaterThan(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
