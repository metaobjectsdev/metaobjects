import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runGen } from "../src/runner.js";
import { defineConfig } from "../src/metaobjects-config.js";
import { perEntity, oncePerRun, type Generator } from "../src/generator.js";
import { entityModuleSpecifier } from "../src/import-path.js";
import { CodegenError } from "../src/errors.js";
import { MetaDataLoader } from "@metaobjectsdev/metadata";
import { FileSource } from "@metaobjectsdev/metadata/core";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";

const FIXTURE = resolve(import.meta.dir, "fixtures", "single-entity.json");

let tmp: string;
beforeEach(() => { tmp = makeScratchDir("codegen-runner-"); });
afterEach(() => { removeTree(tmp); });

describe("runGen — happy path", () => {
  test("runs each generator in order and writes their files", async () => {
    const loader = new MetaDataLoader();
    const { root } = await loader.load([new FileSource(FIXTURE)]);

    const log: string[] = [];
    const a: Generator = {
      name: "alpha",
      generate: perEntity((e) => { log.push(`alpha:${e.name}`); return { path: `${e.name}.alpha.ts`, content: "// alpha" }; }),
    };
    const b: Generator = {
      name: "beta",
      generate: oncePerRun((all) => { log.push("beta:once"); return { path: "beta.ts", content: `// ${all.length}` }; }),
    };

    const result = await runGen({
      config: defineConfig({
        outDir: tmp, extStyle: "none", dbImport: "../db", dialect: "sqlite",
        generators: [a, b],
      }),
      metadata: root,
    });

    expect(result.warnings).toEqual([]);
    expect(result.files.map(f => f.path).sort()).toEqual([
      join(tmp, "Post.alpha.ts"),
      join(tmp, "beta.ts"),
    ].sort());
    expect(log).toEqual(["alpha:Post", "beta:once"]);
    expect(readdirSync(tmp).sort()).toEqual(["Post.alpha.ts", "beta.ts"]);
  });

  test("entityFilter narrows the entity set passed to generators", async () => {
    const loader = new MetaDataLoader();
    const { root } = await loader.load([new FileSource(FIXTURE)]);

    const gen: Generator = {
      name: "any",
      generate: perEntity((e) => ({ path: `${e.name}.ts`, content: "" })),
    };
    const result = await runGen({
      config: defineConfig({
        outDir: tmp, extStyle: "none", dbImport: "../db", dialect: "sqlite",
        generators: [gen],
      }),
      metadata: root,
      entityFilter: ["DoesNotExist"],
    });
    expect(result.files.length).toBe(0);
    expect(result.warnings.some(w => w.toLowerCase().includes("no entities"))).toBe(true);
  });
});

describe("runGen — error paths", () => {
  test("duplicate output paths from two generators -> throws naming both", async () => {
    const loader = new MetaDataLoader();
    const { root } = await loader.load([new FileSource(FIXTURE)]);

    const a: Generator = { name: "alpha", generate: perEntity((e) => ({ path: `${e.name}.ts`, content: "// a" })) };
    const b: Generator = { name: "beta",  generate: perEntity((e) => ({ path: `${e.name}.ts`, content: "// b" })) };

    await expect(runGen({
      config: defineConfig({
        outDir: tmp, extStyle: "none", dbImport: "../db", dialect: "sqlite",
        generators: [a, b],
      }),
      metadata: root,
    })).rejects.toThrow(/Output path collision.*Post\.ts".*alpha.*beta/);
  });

  // #266 — a shared artifact rendered from the whole loaded root (the shared
  // `enums.ts`) is emitted by EVERY entityFile() instance, so a config running more
  // than one instance against one target collided an emission with a byte-identical
  // copy of itself. Identical bytes at the same path are not a conflict: whichever
  // "wins" produces the same file, so emit once instead of failing the build.
  test("byte-identical duplicate emissions collapse to one file instead of throwing", async () => {
    const loader = new MetaDataLoader();
    const { root } = await loader.load([new FileSource(FIXTURE)]);

    const shared = "// shared artifact\n";
    const a: Generator = { name: "alpha", generate: oncePerRun(() => ({ path: "enums.ts", content: shared })) };
    const b: Generator = { name: "beta",  generate: oncePerRun(() => ({ path: "enums.ts", content: shared })) };

    const result = await runGen({
      config: defineConfig({
        outDir: tmp, extStyle: "none", dbImport: "../db", dialect: "sqlite",
        generators: [a, b],
      }),
      metadata: root,
    });

    const enumFiles = result.files.filter((f) => f.path.endsWith("enums.ts"));
    expect(enumFiles.length).toBe(1);
    expect(readFileSync(join(tmp, "enums.ts"), "utf-8")).toBe(shared);
    expect(result.warnings).toEqual([]);
  });

  test("generator throws -> error prefixed with [generator.name]", async () => {
    const loader = new MetaDataLoader();
    const { root } = await loader.load([new FileSource(FIXTURE)]);

    const bad: Generator = { name: "exploder", generate: () => { throw new Error("boom"); } };
    await expect(runGen({
      config: defineConfig({
        outDir: tmp, extStyle: "none", dbImport: "../db", dialect: "sqlite",
        generators: [bad],
      }),
      metadata: root,
    })).rejects.toThrow(/^\[exploder\] boom/);
  });

  test("generator throws -> the original error is preserved as `cause`", async () => {
    // The prefixed message is for humans; `cause` is what a programmatic runGen
    // caller needs. Without it the caller sees a plain Error and cannot tell a
    // CodegenError — a metadata/config problem it should report as such — from a
    // genuine bug inside a generator, and the original stack is gone.
    const loader = new MetaDataLoader();
    const { root } = await loader.load([new FileSource(FIXTURE)]);

    const original = new CodegenError("bad view", { file: "Post.ts" });
    const bad: Generator = { name: "exploder", generate: () => { throw original; } };

    const err = await runGen({
      config: defineConfig({
        outDir: tmp, extStyle: "none", dbImport: "../db", dialect: "sqlite",
        generators: [bad],
      }),
      metadata: root,
    }).then(() => undefined, (e: unknown) => e);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).cause).toBe(original);
    expect((err as Error).cause).toBeInstanceOf(CodegenError);
    expect(((err as Error).cause as CodegenError).file).toBe("Post.ts");
  });

  test("rejects unsafe entity names (path-traversal guard preserved from legacy)", async () => {
    // End-to-end verification is impractical because Loader rejects invalid
    // metadata at parse time. Smoke-test by reading the source to confirm the
    // regex literal is present — survives renames of the identifier.
    const src = readFileSync(resolve(import.meta.dir, "..", "src", "runner.ts"), "utf-8");
    expect(src).toContain("/^[A-Za-z_][A-Za-z0-9_]*$/");
  });
});

// 1.3.0 removed the single-purpose markers (`emitsQueries` and the rest). An owned copy from
// 1.2 that still sets one would lose that fact silently, so the runner refuses it by name.
describe("runGen — removed generator markers", () => {
  test("a generator carrying emitsQueries is refused, naming it, the marker and its replacement", async () => {
    const { root } = await new MetaDataLoader().load([new FileSource(FIXTURE)]);
    const owned = { name: "house-queries", emitsQueries: true, generate: () => [] } as unknown as Generator;
    let message = "";
    try {
      await runGen({
        config: defineConfig({ outDir: tmp, extStyle: "none", dbImport: "../db", dialect: "sqlite", generators: [owned] }),
        metadata: root,
      });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('Generator "house-queries"');
    expect(message).toContain("`emitsQueries`");
    expect(message).toContain("provides: { queries: true }");
    expect(message).toContain("meta eject <generator> --force");
    expect(readdirSync(tmp)).toEqual([]);
  });

  test("every generator carrying a removed marker is named in the one refusal", async () => {
    const { root } = await new MetaDataLoader().load([new FileSource(FIXTURE)]);
    const a = { name: "entity-file", emitsEntityModule: true, generate: () => [] } as unknown as Generator;
    const b = { name: "form-file", emitsUiTier: true, generate: () => [] } as unknown as Generator;
    let message = "";
    try {
      await runGen({
        config: defineConfig({ outDir: tmp, extStyle: "none", dbImport: "../db", dialect: "sqlite", generators: [a, b] }),
        metadata: root,
      });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('Generator "entity-file"');
    expect(message).toContain("provides: { entityModule: true }");
    expect(message).toContain('Generator "form-file"');
    expect(message).toContain("provides: { uiTier: true }");
  });

  test("warns about a copy with a shipped generator's name and no provides declaration", async () => {
    const loader = new MetaDataLoader();
    const { root } = await loader.load([new FileSource(FIXTURE)]);
    const stale: Generator = {
      name: "queries-file",
      generate: perEntity((e) => ({ path: `${e.name}.queries.ts`, content: "// queries" })),
    };
    const result = await runGen({
      config: defineConfig({ outDir: tmp, extStyle: "none", dbImport: "../index", dialect: "sqlite", generators: [stale] }),
      metadata: root,
    });
    const line = result.warnings.find((w) => w.includes('Generator "queries-file"'));
    expect(line).toContain("`provides.queries`");
    expect(line).toContain("meta eject queries-file --force");
  });
});

describe("runGen — multi-target", () => {
  test("routes each generator's files to its target outDir; collision scoped per full path", async () => {
    const loader = new MetaDataLoader();
    const { root } = await loader.load([new FileSource(FIXTURE)]);
    const apiDir = join(tmp, "api");

    const entity: Generator = {
      name: "entity-file", provides: { entityModule: true },
      generate: perEntity((e) => ({ path: `${e.name}.ts`, content: "// entity" })),
    };
    const routes: Generator = {
      // Not "routes-file": a copy with a shipped name and no `provides` is warned about.
      name: "api-files", target: "api",
      generate: perEntity((e) => ({ path: `${e.name}.ts`, content: "// routes" })),
    };

    const result = await runGen({
      config: defineConfig({
        outDir: tmp, extStyle: "none", dbImport: "../index", dialect: "sqlite",
        importBase: "@acme/db/generated",
        targets: { api: { outDir: apiDir } },
        generators: [entity, routes],
      }),
      metadata: root,
    });

    // same relative path "Post.ts" in two targets is NOT a collision
    expect(result.warnings).toEqual([]);
    expect(result.files.map((f) => f.path).sort()).toEqual([
      join(apiDir, "Post.ts"), join(tmp, "Post.ts"),
    ].sort());
    expect(readFileSync(join(tmp, "Post.ts"), "utf-8")).toContain("// entity");
    expect(readFileSync(join(apiDir, "Post.ts"), "utf-8")).toContain("// routes");
  });

  test("unknown target name → throws listing valid targets", async () => {
    const loader = new MetaDataLoader();
    const { root } = await loader.load([new FileSource(FIXTURE)]);
    const g: Generator = { name: "x", target: "nope", generate: perEntity((e) => ({ path: `${e.name}.ts`, content: "" })) };
    await expect(runGen({
      config: defineConfig({ outDir: tmp, extStyle: "none", dbImport: "../index", dialect: "sqlite", generators: [g] }),
      metadata: root,
    })).rejects.toThrow(/unknown target "nope".*default/);
  });

  test("a generator that ACTUALLY resolves a cross-target import without importBase → throws", async () => {
    const loader = new MetaDataLoader();
    const { root } = await loader.load([new FileSource(FIXTURE)]);
    const entity: Generator = { name: "entity-file", provides: { entityModule: true }, generate: perEntity((e) => ({ path: `${e.name}.ts`, content: "" })) };
    // De-blinding: this generator RESOLVES the specifier, which is the only thing
    // importBase is for. The previous version of this test emitted `content: ""`
    // — it imported nothing, so it could not tell "importBase is genuinely
    // needed" from "a second target exists", and it passed against a check that
    // only ever asked the latter.
    const routes: Generator = {
      name: "routes-file",
      target: "api",
      generate: perEntity((e, ctx) => ({
        path: `${e.name}.routes.ts`,
        content: `import { x } from "${entityModuleSpecifier(
          ctx.renderContext!.selfTarget,
          ctx.renderContext!.entityModuleTarget,
          e.package,
          e.name,
          "none",
        )}";\n`,
      })),
    };
    await expect(runGen({
      config: defineConfig({
        outDir: tmp, extStyle: "none", dbImport: "../index", dialect: "sqlite",
        targets: { api: { outDir: join(tmp, "api") } }, // no importBase anywhere
        generators: [entity, routes],
      }),
      metadata: root,
    })).rejects.toThrow(/importBase/);
  });

  test("a second target whose generator imports NOTHING does not need importBase", async () => {
    // The false positive an adopter hit: a requirement-test target imports no
    // entity modules, yet the run failed demanding a value that is provably inert.
    // importBase is required when something resolves a cross-target import — not
    // because a second target exists.
    const loader = new MetaDataLoader();
    const { root } = await loader.load([new FileSource(FIXTURE)]);
    const entity: Generator = { name: "entity-file", provides: { entityModule: true }, generate: perEntity((e) => ({ path: `${e.name}.ts`, content: "" })) };
    const standalone: Generator = {
      name: "standalone",
      target: "extra",
      generate: () => [{ path: "note.txt", content: "no imports here\n" }],
    };
    const result = await runGen({
      config: defineConfig({
        outDir: tmp, extStyle: "none", dbImport: "../index", dialect: "sqlite",
        targets: { extra: { outDir: join(tmp, "extra") } }, // no importBase anywhere
        generators: [entity, standalone],
      }),
      metadata: root,
    });
    expect(result.files.some((f) => f.path.endsWith("note.txt"))).toBe(true);
  });
});
