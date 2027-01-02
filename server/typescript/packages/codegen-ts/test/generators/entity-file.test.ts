import { describe, test, expect } from "bun:test";
import { resolve } from "node:path";
import { entityFile } from "../../src/generators/entity-file.js";
import { GENERATED_HEADER } from "../../src/constants.js";
import { buildPkMap } from "../../src/pk-resolver.js";
import { buildRelationMap } from "../../src/relation-resolver.js";
import { makeRenderContext } from "../../src/render-context.js";
import type { GenContext } from "../../src/generator.js";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { FileSource } from "@metaobjectsdev/metadata/core";

const FIXTURE = resolve(import.meta.dir, "..", "fixtures", "single-entity.json");

describe("entityFile() factory", () => {
  test("returns a Generator named 'entity-file'", () => {
    const gen = entityFile();
    expect(gen.name).toBe("entity-file");
    expect(typeof gen.generate).toBe("function");
  });

  test("emits one <Entity>.ts per entity with @generated header and Drizzle table", async () => {
    const loader = new MetaDataLoader();
    const { root } = await loader.load([new FileSource(FIXTURE)]);
    const entities = root.objects();

    const renderContext = makeRenderContext({ outputLayout: "flat",
      dialect: "sqlite", loadedRoot: root, outDir: "/tmp",
      dbImport: "../db", extStyle: "none",
      pkMap: buildPkMap(root), relationMap: buildRelationMap(root),
    });
    const ctx: GenContext = {
      entities, loadedRoot: root,
      matches: () => true,
      config: { outputLayout: "flat", outDir: "/tmp", extStyle: "none", dbImport: "../db", dialect: "sqlite" },
      renderContext,
      warn: () => {},
    };

    const files = await entityFile().generate(ctx);
    expect(files.length).toBe(entities.length);
    const post = files.find(f => f.path === "Post.ts");
    expect(post).toBeDefined();
    expect(post!.content).toContain(GENERATED_HEADER);
    expect(post!.content).toContain("sqliteTable");
    expect(post!.content).toContain("PostInsertSchema");
  });

  test("allowlists: false produces a generated file with no runtime-ts/drizzle-fastify imports", async () => {
    // End-to-end: factory → generate → emitted file content. Verifies the
    // option threads from the user-facing factory all the way through to the
    // formatted output that gets written to disk.
    const loader = new MetaDataLoader();
    const { root } = await loader.load([new FileSource(FIXTURE)]);
    const entities = root.objects();

    const renderContext = makeRenderContext({ outputLayout: "flat",
      dialect: "sqlite", loadedRoot: root, outDir: "/tmp",
      dbImport: "../db", extStyle: "none",
      pkMap: buildPkMap(root), relationMap: buildRelationMap(root),
    });
    const ctx: GenContext = {
      entities, loadedRoot: root,
      matches: () => true,
      config: { outputLayout: "flat", outDir: "/tmp", extStyle: "none", dbImport: "../db", dialect: "sqlite" },
      renderContext,
      warn: () => {},
    };

    const files = await entityFile({ allowlists: false }).generate(ctx);
    const post = files.find(f => f.path === "Post.ts");
    expect(post).toBeDefined();
    expect(post!.content).not.toContain("FilterAllowlist");
    expect(post!.content).not.toContain("SortAllowlist");
    expect(post!.content).not.toContain("@metaobjectsdev/runtime-ts/drizzle-fastify");
    // Sanity: the rest of the entity file still emits.
    expect(post!.content).toContain(GENERATED_HEADER);
    expect(post!.content).toContain("sqliteTable");
    expect(post!.content).toContain("PostInsertSchema");
  });

  test("filter option narrows generated entities", async () => {
    const loader = new MetaDataLoader();
    const { root } = await loader.load([new FileSource(FIXTURE)]);
    const entities = root.objects();

    const renderContext = makeRenderContext({ outputLayout: "flat",
      dialect: "sqlite", loadedRoot: root, outDir: "/tmp",
      dbImport: "../db", extStyle: "none",
      pkMap: buildPkMap(root), relationMap: buildRelationMap(root),
    });
    const filter = (e: { name: string }) => e.name === "DoesNotExist";
    const gen = entityFile({ filter });
    const ctx: GenContext = {
      entities, loadedRoot: root,
      matches: (e) => gen.filter?.(e) ?? true,
      config: { outputLayout: "flat", outDir: "/tmp", extStyle: "none", dbImport: "../db", dialect: "sqlite" },
      renderContext,
      warn: () => {},
    };
    const files = await gen.generate(ctx);
    expect(files).toEqual([]);
  });
});

describe("entityFile() — emitAbstractShapes knob", () => {
  // Abstract base (sourceless → shape is a value-object interface) + concrete subclass.
  const MODEL = JSON.stringify({
    "metadata.root": {
      package: "acme",
      children: [
        {
          "object.entity": {
            name: "Base",
            abstract: true,
            children: [
              { "field.int": { name: "id" } },
              { "field.string": { name: "name" } },
              { "identity.primary": { "name": "id", "@fields": "id" } },
            ],
          },
        },
        {
          "object.entity": {
            name: "Widget",
            extends: "Base",
            children: [
              { "source.rdb": { "@table": "widgets" } },
              { "field.string": { name: "sku" } },
            ],
          },
        },
      ],
    },
  });

  async function runWith(emitAbstractShapes: boolean, model: string = MODEL) {
    const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(model)]);
    if (errors.length > 0) throw new Error(errors.map((e: { message: string }) => e.message).join("\n"));
    const entities = root.objects();
    const renderContext = makeRenderContext({ outputLayout: "flat",
      dialect: "sqlite", loadedRoot: root, outDir: "/tmp",
      dbImport: "../db", extStyle: "none", emitAbstractShapes,
      pkMap: buildPkMap(root), relationMap: buildRelationMap(root),
    });
    const ctx: GenContext = {
      entities, loadedRoot: root,
      matches: () => true,
      config: { outputLayout: "flat", outDir: "/tmp", extStyle: "none", dbImport: "../db", dialect: "sqlite" },
      renderContext,
      warn: () => {},
    };
    return entityFile().generate(ctx);
  }

  test("default (on): abstract entity emits its shape file", async () => {
    const paths = (await runWith(true)).map((f) => f.path);
    expect(paths).toContain("Base.ts");
    expect(paths).toContain("Widget.ts");
  });

  // Generated-output contract: the field-rules constant belongs to `object.value` only. An
  // abstract object's shape file goes through the same composer and must not carry one.
  test("abstract entity's shape file carries no value-object field-rules constant", async () => {
    const base = (await runWith(true)).find((f) => f.path === "Base.ts");
    expect(base).toBeDefined();
    expect(base!.content).toContain("export interface Base");
    expect(base!.content).not.toContain("export const Base =");
    expect(base!.content).not.toContain("$entity:");
  });

  // Generated-output contract, as the CHANGELOG states it: an ABSTRACT `object.value` is a
  // shape to extend, never a value a caller holds, so its module exports no field-rules
  // constant. The concrete value object that extends it exports one, and that constant lists
  // the inherited fields with their limits, because those are the limits of the concrete type.
  test("abstract value object exports no field-rules constant; its concrete subtype lists the inherited fields", async () => {
    const model = JSON.stringify({
      "metadata.root": {
        package: "acme",
        children: [
          {
            "object.value": {
              name: "BaseAddress",
              abstract: true,
              children: [{ "field.string": { name: "line1", "@maxLength": 80 } }],
            },
          },
          {
            "object.value": {
              name: "ShippingAddress",
              extends: "BaseAddress",
              children: [{ "field.string": { name: "zip", "@maxLength": 10 } }],
            },
          },
        ],
      },
    });
    const files = await runWith(true, model);
    const base = files.find((f) => f.path === "BaseAddress.ts");
    expect(base).toBeDefined();
    expect(base!.content).toContain("export interface BaseAddress");
    expect(base!.content).not.toContain("export const BaseAddress =");
    expect(base!.content).not.toContain("$entity:");

    const concrete = files.find((f) => f.path === "ShippingAddress.ts");
    expect(concrete).toBeDefined();
    const constant = concrete!.content.slice(concrete!.content.indexOf("export const ShippingAddress = {"));
    expect(constant.startsWith("export const ShippingAddress = {")).toBe(true);
    expect(constant).toMatch(/line1: \{[^}]*rules: \{[^}]*maxLength: \{ value: 80,/s);
    expect(constant).toMatch(/zip: \{[^}]*rules: \{[^}]*maxLength: \{ value: 10,/s);
  });

  test("off: abstract entity emits no file; concrete still emits", async () => {
    const paths = (await runWith(false)).map((f) => f.path);
    expect(paths).not.toContain("Base.ts");
    expect(paths).toContain("Widget.ts");
  });

  // Cross-port invariant: an abstract entity must never produce a DB table /
  // migration footprint, even when it carries a source.rdb child (matches
  // C#/Java/Kotlin/Python, which suppress CREATE TABLE for abstract).
  test("source-bearing abstract emits shape only — no Drizzle table", async () => {
    const MODEL = JSON.stringify({
      "metadata.root": { package: "acme", children: [
        { "object.entity": { name: "AbstractRecord", abstract: true, children: [
          { "field.long": { name: "id" } },
          { "field.string": { name: "code" } },
          { "source.rdb": { "@table": "abstract_records" } },
          { "identity.primary": { "name": "id", "@fields": "id" } },
        ] } },
        { "object.entity": { name: "Concrete", children: [
          { "field.long": { name: "id" } },
          { "source.rdb": { "@table": "concretes" } },
          { "identity.primary": { "name": "id", "@fields": "id" } },
        ] } },
      ] },
    });
    const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(MODEL)]);
    expect(errors).toEqual([]);
    const entities = root.objects();
    const renderContext = makeRenderContext({ outputLayout: "flat",
      dialect: "sqlite", loadedRoot: root, outDir: "/tmp", dbImport: "../db", extStyle: "none",
      pkMap: buildPkMap(root), relationMap: buildRelationMap(root),
    });
    const ctx: GenContext = {
      entities, loadedRoot: root, matches: () => true,
      config: { outputLayout: "flat", outDir: "/tmp", extStyle: "none", dbImport: "../db", dialect: "sqlite" },
      renderContext, warn: () => {},
    };
    const files = await entityFile().generate(ctx);
    const abstractFile = files.find((f) => f.path === "AbstractRecord.ts");
    const concreteFile = files.find((f) => f.path === "Concrete.ts");
    // Abstract: shape emitted, but no table / migration footprint.
    expect(abstractFile).toBeDefined();
    expect(abstractFile!.content).not.toContain("sqliteTable");
    // Concrete: full table as usual (proves we only suppressed the abstract).
    expect(concreteFile!.content).toContain("sqliteTable");
  });
});

describe("entityFile({ allowlists: false }) — runtime target with TPH subtypes and sourceless entity", () => {
  const MODEL = JSON.stringify({
    "metadata.root": {
      package: "acme::shelter",
      children: [
        {
          "object.entity": {
            name: "Animal",
            "@discriminator": "kind",
            children: [
              { "source.rdb": { "@table": "animals" } },
              { "field.long": { name: "id" } },
              { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
              { "field.enum": { name: "kind", "@values": ["Dog", "Cat"], "@filterable": true } },
              { "field.string": { name: "species", "@filterable": true, "@sortable": true } },
            ],
          },
        },
        {
          "object.entity": {
            name: "Dog",
            extends: "Animal",
            "@discriminatorValue": "Dog",
            children: [
              { "field.string": { name: "breed", "@filterable": true, "@sortable": true } },
              { "field.boolean": { name: "goodBoy" } },
            ],
          },
        },
        {
          "object.entity": {
            name: "Cat",
            extends: "Animal",
            "@discriminatorValue": "Cat",
            children: [
              { "field.int": { name: "livesLeft", "@filterable": true, "@sortable": true } },
            ],
          },
        },
        {
          "object.entity": {
            name: "AuditNote",
            children: [
              { "field.long": { name: "id" } },
              { "identity.primary": { name: "pk", "@fields": ["id"] } },
              { "field.string": { name: "body", "@filterable": true, "@sortable": true } },
            ],
          },
        },
      ],
    },
  });

  async function runModel(opts?: { allowlists?: boolean }) {
    const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(MODEL, { id: "meta.shelter.json" })]);
    expect(errors.map((e) => e.message)).toEqual([]);
    const entities = root.objects();
    const renderContext = makeRenderContext({
      outputLayout: "flat",
      dialect: "postgres",
      loadedRoot: root,
      outDir: "/tmp",
      dbImport: "~/db",
      extStyle: "js",
      pkMap: buildPkMap(root),
      relationMap: buildRelationMap(root),
    });
    expect(renderContext.selfTarget.runtime).toBe(true);
    const ctx: GenContext = {
      entities,
      loadedRoot: root,
      matches: () => true,
      config: { outputLayout: "flat", outDir: "/tmp", extStyle: "js", dbImport: "~/db", dialect: "postgres" },
      renderContext,
      warn: () => {},
    };
    const files = await entityFile(opts).generate(ctx);
    return new Map(files.map((f) => [f.path, f.content]));
  }

  test("omits allowlists and @metaobjectsdev/runtime-ts from base, both subtypes, and sourceless entity while keeping client Filter types", async () => {
    const files = await runModel({ allowlists: false });
    for (const name of ["Animal", "Dog", "Cat", "AuditNote"]) {
      const text = files.get(`${name}.ts`);
      expect(text).toBeDefined();
      expect(text).not.toContain("FilterAllowlist");
      expect(text).not.toContain("SortAllowlist");
      expect(text).not.toContain("@metaobjectsdev/runtime-ts");
      expect(text).toContain(`export type ${name}Filter =`);
    }
    for (const sub of ["Dog", "Cat"]) {
      const text = files.get(`${sub}.ts`)!;
      expect(text).toContain(`export interface ${sub}`);
      expect(text).toContain(`export const ${sub}Schema`);
      expect(text).toContain(`export const ${sub}InsertSchema`);
      expect(text).toContain(`export const ${sub}UpdateSchema`);
      expect(text).toContain(`export const ${sub} =`);
    }
    const note = files.get("AuditNote.ts")!;
    expect(note).toContain("export interface AuditNote");
    expect(note).toContain("export const AuditNoteInsertSchema");
    expect(note).toContain("export const AuditNoteUpdateSchema");
  });

  test("default (without allowlists: false) still emits allowlists and runtime-ts imports for base, subtypes, and sourceless entity", async () => {
    const files = await runModel();
    for (const name of ["Animal", "Dog", "Cat", "AuditNote"]) {
      const text = files.get(`${name}.ts`);
      expect(text).toBeDefined();
      expect(text).toContain(`export const ${name}FilterAllowlist`);
      expect(text).toContain(`export const ${name}SortAllowlist`);
      expect(text).toContain("@metaobjectsdev/runtime-ts/drizzle-fastify");
      expect(text).toContain(`export type ${name}Filter =`);
    }
  });
});
