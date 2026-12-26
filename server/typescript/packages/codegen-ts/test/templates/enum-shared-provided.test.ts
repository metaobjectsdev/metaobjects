// FR-019 — shared + externally-provided enum codegen (TS reference).
//
// Exercises the FULL runGen flow so the shared `enums.ts` module is actually
// emitted and entity files reference it. Three cases:
//   • shared materialized: a root-level abstract field.enum extended by TWO
//     entities → the type + z.enum are emitted ONCE in enums.ts; both entity
//     files reference (no inline redeclaration).
//   • @provided: nothing is emitted for the enum; entity files import it from the
//     configured providedEnumModule; a missing config is a codegen-time error.
//   • inline: a plain <Entity><Field> union is unchanged (no enums.ts, no import).

import { describe, test, expect } from "bun:test";
import { readFileSync, existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runGen, defineConfig } from "../../src/index.js";
import { barrel } from "../../src/generators/barrel.js";
import { entityFile } from "../../src/generators/entity-file.js";
import { queriesFile } from "../../src/generators/queries-file.js";
import { MetaDataLoader, InMemoryStringSource, type MetaRoot } from "@metaobjectsdev/metadata";
import { makeScratchDir, removeTree } from "../../src/scratch-dir.js";

async function loadRoot(doc: unknown): Promise<MetaRoot> {
  const result = await new MetaDataLoader().load([new InMemoryStringSource(JSON.stringify(doc))]);
  expect(result.errors).toEqual([]);
  return result.root;
}

interface RunOut {
  files: Record<string, string>;
  warnings: string[];
}

async function gen(root: MetaRoot, providedEnumModule?: string): Promise<RunOut> {
  const tmp = makeScratchDir("enum-fr019-");
  try {
    const result = await runGen({
      config: defineConfig({
        outDir: tmp,
        extStyle: "none",
        dbImport: "~/db",
        outputLayout: "flat" as const, dialect: "sqlite",
        generators: [entityFile(), queriesFile(), barrel()],
        ...(providedEnumModule !== undefined && { providedEnumModule }),
      }),
      metadata: root,
    });
    const files: Record<string, string> = {};
    for (const name of readdirSync(tmp)) {
      files[name] = readFileSync(join(tmp, name), "utf-8");
    }
    return { files, warnings: result.warnings };
  } finally {
    removeTree(tmp);
  }
}

/** A model with a root-level abstract field.enum `Status` extended by two entities. */
function sharedModel(opts: { provided?: boolean } = {}): unknown {
  const decl: Record<string, unknown> = {
    name: "Status",
    abstract: true,
    "@values": ["DRAFT", "PUBLISHED", "ARCHIVED"],
  };
  if (opts.provided) decl["@provided"] = true;
  return {
    "metadata.root": {
      package: "acme",
      children: [
        { "field.enum": decl },
        {
          "object.entity": {
            name: "Order",
            children: [
              { "field.long": { name: "id" } },
              { "field.enum": { name: "status", extends: "Status" } },
              { "source.rdb": { "@table": "orders" } },
              { "identity.primary": { "name": "id", "@fields": ["id"], "@generation": "increment" } },
            ],
          },
        },
        {
          "object.entity": {
            name: "Article",
            children: [
              { "field.long": { name: "id" } },
              { "field.enum": { name: "state", extends: "Status" } },
              { "source.rdb": { "@table": "articles" } },
              { "identity.primary": { "name": "id", "@fields": ["id"], "@generation": "increment" } },
            ],
          },
        },
      ],
    },
  };
}

describe("FR-019 enum-shared-materialized-once", () => {
  test("a root abstract enum extended by two entities is materialized ONCE; both entities reference it", async () => {
    const root = await loadRoot(sharedModel());
    const { files } = await gen(root);

    // The shared module exists and declares the type + z.enum EXACTLY once.
    expect(files["enums.ts"]).toBeDefined();
    const enums = files["enums.ts"]!;
    expect(enums.split('export type Status =').length - 1).toBe(1);
    expect(enums).toContain('export type Status = "DRAFT" | "PUBLISHED" | "ARCHIVED";');
    expect(enums.split("export const StatusEnum =").length - 1).toBe(1);
    expect(enums).toContain('export const StatusValues = ["DRAFT", "PUBLISHED", "ARCHIVED"] as const;');
    expect(enums).toContain("export const StatusEnum = /* @__PURE__ */ z.enum(StatusValues);");

    // Neither entity file redeclares the union — each references the shared type.
    for (const name of ["Order.ts", "Article.ts"]) {
      const f = files[name]!;
      expect(f).toBeDefined();
      expect(f).not.toContain("export type Status =");
      expect(f).toContain('from "./enums"');
      // The shared Zod const is referenced (not an inline z.enum) in the entity schema.
      expect(f).toContain("StatusEnum");
      expect(f).not.toContain('z.enum(["DRAFT"');
    }
  });
});

describe("the shared enums module without zod", () => {
  /** A minified browser bundle of one entry that logs one export of the generated module. */
  async function bundle(exported: string): Promise<string> {
    const { files } = await gen(await loadRoot(sharedModel()));
    const tmp = makeScratchDir("enum-bundle-");
    try {
      // The scratch directory is outside the workspace, so it borrows this package's zod.
      mkdirSync(join(tmp, "node_modules"));
      symlinkSync(dirname(Bun.resolveSync("zod/package.json", import.meta.dir)), join(tmp, "node_modules", "zod"));
      writeFileSync(join(tmp, "enums.ts"), files["enums.ts"]!);
      writeFileSync(join(tmp, "entry.ts"), `import { ${exported} } from "./enums";\nconsole.log(${exported});\n`);
      const built = await Bun.build({ entrypoints: [join(tmp, "entry.ts")], target: "browser", minify: true });
      expect(built.logs).toEqual([]);
      return await built.outputs[0]!.text();
    } finally {
      removeTree(tmp);
    }
  }

  test("importing only <E>Values bundles the members and no zod", async () => {
    const out = await bundle("StatusValues");
    expect(out).toContain("PUBLISHED");
    expect(out).not.toMatch(/zod/i);
    expect(out.length).toBeLessThan(500);
    // The control: the same bundle of the validator does carry zod, so the check can fail.
    expect(await bundle("StatusEnum")).toMatch(/zod/i);
  });
});

describe("#266 shared enums across multiple entityFile() instances", () => {
  // The reported repro: splitting a model across generated areas is done by running
  // several entityFile() instances against one target with disjoint filters. Every
  // instance renders the shared enums module from the WHOLE loaded root, so each
  // emitted a byte-identical `enums.ts` and the runner failed the build on the
  // collision — making a root-level abstract field.enum unusable in any such config.
  test("two filtered entityFile() instances in one target emit the shared enums module once", async () => {
    const root = await loadRoot(sharedModel());
    const tmp = makeScratchDir("enum-266-");
    try {
      const result = await runGen({
        config: defineConfig({
          outDir: tmp,
          extStyle: "none",
          dbImport: "~/db",
          outputLayout: "flat" as const, dialect: "sqlite",
          generators: [
            entityFile({ filter: (e) => e.name === "Order" }),
            entityFile({ filter: (e) => e.name === "Article" }),
          ],
        }),
        metadata: root,
      });

      // Both areas generated, and the shared module was emitted exactly once.
      expect(existsSync(join(tmp, "Order.ts"))).toBe(true);
      expect(existsSync(join(tmp, "Article.ts"))).toBe(true);
      expect(result.files.filter((f) => f.path.endsWith("enums.ts")).length).toBe(1);

      // Its content is the full shared declaration — rendered from the whole root,
      // NOT narrowed to one instance's filtered subset.
      const enums = readFileSync(join(tmp, "enums.ts"), "utf-8");
      expect(enums).toContain('export type Status = "DRAFT" | "PUBLISHED" | "ARCHIVED";');

      // Both entity files reference the one shared module.
      for (const name of ["Order.ts", "Article.ts"]) {
        expect(readFileSync(join(tmp, name), "utf-8")).toContain('from "./enums"');
      }
    } finally {
      removeTree(tmp);
    }
  });
});

describe("FR-019 enum-provided", () => {
  test("@provided: true emits NO type anywhere; entities import from the configured module", async () => {
    const root = await loadRoot(sharedModel({ provided: true }));
    const { files } = await gen(root, "@acme/domain-enums");

    // No shared enums module is emitted for a provided enum.
    expect(files["enums.ts"]).toBeUndefined();

    for (const name of ["Order.ts", "Article.ts"]) {
      const f = files[name]!;
      expect(f).not.toContain("export type Status =");
      // The provided type is imported/re-exported from the configured module.
      expect(f).toContain('from "@acme/domain-enums"');
      // Validation stays metaobjects-owned: @values still drive the inline z.enum.
      expect(f).toContain('z.enum(["DRAFT", "PUBLISHED", "ARCHIVED"])');
    }
  });

  test("a @provided enum with no providedEnumModule config is a codegen-time error naming the enum + the key", async () => {
    const root = await loadRoot(sharedModel({ provided: true }));
    let err: unknown;
    try {
      await gen(root); // no providedEnumModule
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(Error);
    const msg = (err as Error).message;
    expect(msg).toContain("Status");
    expect(msg).toContain("providedEnumModule");
  });

  test("a relative providedEnumModule for a @provided enum is emitted verbatim from a nested package folder", async () => {
    const nestedModel = {
      "metadata.root": {
        package: "acme::shop",
        children: [
          { "field.enum": { name: "Status", abstract: true, "@provided": true, "@values": ["DRAFT", "PAID"] } },
          {
            "object.entity": {
              name: "Order",
              children: [
                { "field.long": { name: "id" } },
                { "field.enum": { name: "status", extends: "Status" } },
                { "source.rdb": { "@table": "orders" } },
                { "identity.primary": { "name": "id", "@fields": ["id"], "@generation": "increment" } },
              ],
            },
          },
        ],
      },
    };
    const root = await loadRoot(nestedModel);
    const configured = "../../../domain/enums";
    for (const providedEnumModule of [configured, { "acme::shop": configured }] as const) {
      const tmp = makeScratchDir("enum-provided-rel-");
      try {
        await runGen({
          config: defineConfig({
            outDir: tmp,
            extStyle: "js",
            dbImport: "~/db",
            outputLayout: "package",
            dialect: "sqlite",
            generators: [entityFile(), barrel()],
            providedEnumModule,
          }),
          metadata: root,
        });
        const orderTs = readFileSync(join(tmp, "acme", "shop", "Order.ts"), "utf-8");
        expect(orderTs).toContain(`from "${configured}"`);
        expect(orderTs).not.toContain(`from "../../../../../domain/enums`);
        expect(orderTs).not.toContain(`from "${configured}.js"`);
      } finally {
        removeTree(tmp);
      }
    }
  });
});

describe("FR-019 inline enum unchanged", () => {
  test("a plain inline field.enum still emits a <Entity><Field> union and no shared module", async () => {
    const root = await loadRoot({
      "metadata.root": {
        package: "acme",
        children: [
          {
            "object.entity": {
              name: "Ticket",
              children: [
                { "field.long": { name: "id" } },
                { "field.enum": { name: "priority", "@values": ["LOW", "HIGH"] } },
                { "source.rdb": { "@table": "tickets" } },
                { "identity.primary": { "name": "id", "@fields": ["id"], "@generation": "increment" } },
              ],
            },
          },
        ],
      },
    });
    const { files } = await gen(root);

    expect(files["enums.ts"]).toBeUndefined();
    const t = files["Ticket.ts"]!;
    expect(t).toContain('export type TicketPriority = "LOW" | "HIGH";');
    expect(t).toContain('z.enum(["LOW", "HIGH"])');
    expect(t).not.toContain('from "./enums"');
  });
});

// ── @provided is DECLARATION-LAYER, not inherited ────────────────────────────
//
// `@provided` says "THIS type is supplied by hand-written / third-party code". Like
// `abstract`, it is a fact about the declaration, not about the values it carries, so
// it must NOT flow down an extends chain. TS, C# and Python read it RESOLVING while
// Java and Kotlin read it own-only; the JVM side was right, and the divergence is
// reachable only through a CHAINED declaration — a root-level abstract enum `B extends`
// a root-level abstract `@provided A`.
//
// Under a resolving read, B is classified provided and the ports emit an import of a
// hand-written `B` THE ADOPTER NEVER DECLARED (the marker was authored on A), instead of
// materializing B from its inherited @values. This test pins the own-only read; it did
// not exist when the fix was written, so the behaviour was unguarded in three ports.

/** Root abstract `@provided Base`, root abstract `Derived extends Base`, entity uses Derived. */
function chainedProvidedModel(): unknown {
  return {
    "metadata.root": {
      package: "acme",
      children: [
        { "field.enum": { name: "Base", abstract: true, "@provided": true, "@values": ["A", "B"] } },
        { "field.enum": { name: "Derived", abstract: true, extends: "Base" } },
        {
          "object.entity": {
            name: "Order",
            children: [
              { "field.long": { name: "id" } },
              { "field.enum": { name: "kind", extends: "Derived" } },
              { "source.rdb": { "@table": "orders" } },
              { "identity.primary": { name: "id", "@fields": ["id"], "@generation": "increment" } },
            ],
          },
        },
      ],
    },
  };
}

describe("FR-019 @provided does not inherit (ADR-0039 own read)", () => {
  test("a chained declaration MATERIALIZES rather than importing a type nobody declared", async () => {
    const root = await loadRoot(chainedProvidedModel());
    const { files } = await gen(root, "~/hand-written-enums");

    // Derived is NOT provided, so it must be emitted...
    expect(files["enums.ts"]).toBeDefined();
    expect(files["enums.ts"]).toContain("Derived");
    // ...and must NOT be imported from the provided module.
    const all = Object.values(files).join("\n");
    expect(all).not.toContain('Derived } from "~/hand-written-enums"');
  });

  test("the marked declaration itself is still provided", async () => {
    const root = await loadRoot(sharedModel({ provided: true }));
    const { files } = await gen(root, "~/hand-written-enums");
    // Status carries @provided on its OWN declaration — nothing emitted for it.
    expect(files["enums.ts"]).toBeUndefined();
  });
});
