// `<Entity>InsertSchema` is what a project builds on; `<Entity>InsertWithNullsSchema` is what the
// generated create parses with, and the only one of the two that takes an explicit null.
//
// Oracle: `.unwrap()` on an optional field yields the field's own rule, which refuses both a
// missing value and a null. With the null wrapper inside the exported schema, it yielded an
// optional field instead, and a create body missing it was accepted.

import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import type { Generator } from "../src/generator.js";
import { apiDocsFile } from "../src/generators/api-docs-file.js";
import { entityFile } from "../src/generators/entity-file.js";
import { queriesFile } from "../src/generators/queries-file.js";
import { routesFile } from "../src/generators/routes-file.js";
import { routesFileHono } from "../src/generators/routes-file-hono.js";
import { runGen } from "../src/runner.js";
import { removeTree } from "../src/scratch-dir.js";
import { EntityFileWriter } from "../src/templates/entity-file.js";
import { renderZodValidators } from "../src/templates/zod-validators.js";
import { COMPILE_TEST_TIMEOUT_MS } from "./compile-timeout.js";

setDefaultTimeout(COMPILE_TEST_TIMEOUT_MS);

const id = { "field.long": { name: "id" } };
const pk = { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } };
const MODEL = {
  "metadata.root": { package: "acme::desk", children: [
    { "object.entity": { name: "Ticket", children: [
      { "source.rdb": { "@table": "tickets" } }, id, pk,
      { "field.string": { name: "title", "@required": true } },
      { "field.string": { name: "note", "@maxLength": 5 } },
      { "field.enum": { name: "priority", "@values": ["LOW", "HIGH"], "@default": "LOW" } },
      { "field.timestamp": { name: "createdAt", "@autoSet": "onCreate" } },
    ] } },
    { "object.entity": { name: "Claim", children: [
      { "source.rdb": { "@table": "claims" } }, id, pk,
      { "field.string": { name: "kind", "@required": true } },
      { "field.string": { name: "note" } },
      { "field.timestamp": { name: "createdAt", "@autoSet": "onCreate" } },
      { "validator.requiredWhen": { name: "lossNeedsNote", "@field": "note", "@when": "kind", "@equals": "LOSS" } },
    ] } },
    { "object.entity": { name: "Tag", children: [
      { "source.rdb": { "@table": "tags" } }, id, pk,
      { "field.string": { name: "label", "@required": true } },
    ] } },
    { "object.entity": { name: "Event", "@discriminator": "type", children: [
      { "source.rdb": { "@table": "events" } }, id, pk,
      { "field.enum": { name: "type", "@values": ["Birth", "Death"], "@required": true } },
      { "field.string": { name: "kind" } },
    ] } },
    { "object.entity": { name: "BirthEvent", extends: "Event", "@discriminatorValue": "Birth", children: [
      { "field.string": { name: "note" } },
    ] } },
    { "object.entity": { name: "DeathEvent", extends: "Event", "@discriminatorValue": "Death", children: [
      { "field.string": { name: "cause" } },
      { "validator.requiredWhen": { name: "warNeedsCause", "@field": "cause", "@when": "kind", "@equals": "WAR" } },
    ] } },
  ] },
};

const dirs: string[] = [];
afterEach(() => { while (dirs.length > 0) removeTree(dirs.pop()!); });
function tmpDir(): string {
  const dir = mkdtempSync(join(import.meta.dir, "tmp-create-body-"));
  dirs.push(dir);
  return dir;
}

async function load(): Promise<MetaRoot> {
  const result = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify(MODEL), { id: "create-body.json" }),
  ]);
  expect(result.errors.map((e) => e.message)).toEqual([]);
  return result.root;
}

// biome-ignore lint/suspicious/noExplicitAny: dynamically imported generated module — no static shape
async function schemas(name: string): Promise<Record<string, any>> {
  const obj = (await load()).objects().find((o) => o.name === name)!;
  const file = join(tmpDir(), "schema.ts");
  writeFileSync(file, renderZodValidators(obj).toString());
  return import(pathToFileURL(file).href);
}

describe("<Entity>InsertSchema, the schema a project builds on", () => {
  test("a field made required with .unwrap() refuses a missing value and a null", async () => {
    const { TicketInsertSchema: insert } = await schemas("Ticket");
    for (const [field, good] of [["priority", "HIGH"], ["note", "hi"]] as const) {
      const required = insert.shape[field].unwrap();
      expect([field, required.safeParse(undefined).success]).toEqual([field, false]);
      expect([field, required.safeParse(null).success]).toEqual([field, false]);
      expect([field, required.safeParse(good).success]).toEqual([field, true]);
      const own = insert.extend({ [field]: required });
      expect([field, own.safeParse({ title: "t" }).success]).toEqual([field, false]);
    }
  });

  test("takes no null, refined or not", async () => {
    const { TicketInsertSchema } = await schemas("Ticket");
    expect(TicketInsertSchema.safeParse({ title: "t", note: null }).success).toBe(false);
    expect(TicketInsertSchema.safeParse({ title: "t", createdAt: null }).success).toBe(false);
    const { ClaimInsertSchema, ClaimInsertPreservingSchema } = await schemas("Claim");
    expect(ClaimInsertSchema.safeParse({ kind: "GAIN", note: null }).success).toBe(false);
    expect(ClaimInsertPreservingSchema.safeParse({ kind: "GAIN", createdAt: null }).success).toBe(false);
  });
});

describe("<Entity>InsertWithNullsSchema, what a generated create parses with", () => {
  test("takes null for a field that may hold none, and keeps every other rule", async () => {
    const { TicketInsertWithNullsSchema: body, TicketInsertPreservingWithNullsSchema: preserving } = await schemas("Ticket");
    const parsed = body.parse({ title: "t", note: null, priority: null, createdAt: null });
    expect(parsed).toMatchObject({ title: "t", note: null, priority: null });
    expect(typeof parsed.createdAt).toBe("string");
    expect("priority" in body.parse({ title: "t" })).toBe(false);
    expect(body.safeParse({ title: null }).success).toBe(false);
    expect(body.safeParse({ title: "t", note: "too long" }).success).toBe(false);
    expect(preserving.parse({ title: "t", note: null, createdAt: null })).toMatchObject({ note: null, createdAt: undefined });
  });

  test("keeps the cross-field rules", async () => {
    const mod = await schemas("Claim");
    for (const schema of [mod.ClaimInsertWithNullsSchema, mod.ClaimInsertPreservingWithNullsSchema]) {
      expect(schema.safeParse({ kind: "GAIN", note: null }).success).toBe(true);
      expect(schema.safeParse({ kind: "LOSS", note: null }).success).toBe(false);
      expect(schema.safeParse({ kind: "LOSS", note: "n" }).success).toBe(true);
    }
  });

  test("a subtype's leaves its discriminator out, and its base keeps it", async () => {
    const birth = await schemas("BirthEvent");
    expect(birth.BirthEventInsertWithNullsSchema.parse({ note: null })).toEqual({ note: null });
    expect(birth.BirthEventInsertWithNullsBaseSchema.safeParse({ type: "Death", note: null }).success).toBe(false);
    expect(birth.BirthEventInsertSchema.safeParse({ type: "Birth", note: null }).success).toBe(false);
    expect("BirthEventInsertBodySchema" in birth).toBe(false);
    const death = await schemas("DeathEvent");
    expect(death.DeathEventInsertWithNullsSchema.safeParse({ kind: null, cause: null }).success).toBe(true);
    expect(death.DeathEventInsertWithNullsSchema.safeParse({ kind: "WAR", cause: null }).success).toBe(false);
  });

  test("leaves the body schema a refined subtype already had as it was: no null", async () => {
    const { DeathEventInsertBodySchema: body } = await schemas("DeathEvent");
    expect(body.safeParse({ cause: "c" }).success).toBe(true);
    expect(body.safeParse({ kind: "WAR" }).success).toBe(false);
    expect(body.safeParse({ cause: null }).success).toBe(false);
  });

  test("is not written for an entity with no such field", async () => {
    expect(Object.keys(await schemas("Tag")).filter((k) => k.includes("WithNulls"))).toEqual([]);
  });
});

describe("which schema the generated create uses", () => {
  const FILES = ["Ticket", "Claim", "BirthEvent", "DeathEvent", "Event", "Tag"];
  async function consumers(entity: Generator, routes: Generator): Promise<string> {
    const dir = tmpDir();
    const result = await runGen({
      metadata: await load(),
      config: { outDir: dir, extStyle: "none", dbImport: "./db", dialect: "postgres", generators: [entity, queriesFile(), routes] },
      projectRoot: dir,
    } as never);
    expect(result.conflicts ?? []).toEqual([]);
    return FILES.flatMap((n) => [`${n}.queries.ts`, `${n}.routes.ts`, `${n}.routes.hono.ts`]).map((f) => {
      try { return readFileSync(join(dir, f), "utf8"); } catch { return ""; }
    }).join("\n");
  }

  for (const [name, routes] of [["Fastify", routesFile], ["Hono", routesFileHono]] as const) {
    test(`the schema with nulls, in the queries and the ${name} routes`, async () => {
      const out = await consumers(entityFile({ allowlists: true }), routes());
      expect(out).toContain("insertSchema: TicketInsertWithNullsSchema");
      expect(out).toContain("TicketInsertWithNullsSchema.parse(data)");
      expect(out).toContain("TicketInsertPreservingWithNullsSchema.parse(data)");
      expect(out).not.toMatch(/\bTicketInsertSchema\b/);
      expect(out).toMatch(/\bTagInsertSchema\b/);
    });
  }

  // An owned entity generator from an earlier release writes no such schema and declares none;
  // importing one from its module would not compile.
  const older = (): Generator => {
    const { provides: _, ...rest } = entityFile({ allowlists: true });
    return { ...rest, provides: { entityModule: true } } as Generator;
  };
  class OwnValidators extends EntityFileWriter {
    protected override writeValidators(): void { super.writeValidators(); }
  }
  // These write a module without the packaged validators section, with an insert schema of
  // their own: the only one a 1.3.5 consumer imported.
  class OwnTableModule extends EntityFileWriter {
    protected override writeTableModule(): void {
      this.writeFileHeader();
      this.line(`export const ${this.entity.name}InsertSchema = {};`);
    }
  }
  class OwnCompose extends EntityFileWriter {
    override compose(): this {
      this.line(`export const ${this.entity.name}InsertSchema = {};`);
      return this;
    }
  }
  class OwnShape extends EntityFileWriter {
    protected override writeShape(): void {
      this.line(`export const ${this.entity.name}InsertSchema = {};`);
    }
  }
  async function apiPages(entity: Generator): Promise<string> {
    const dir = tmpDir();
    await runGen({
      metadata: await load(),
      config: {
        outDir: dir, extStyle: "none", dbImport: "./db", dialect: "postgres",
        targets: { docs: { outDir: join(dir, "docs") } },
        generators: [entity, queriesFile(), routesFile(), apiDocsFile()],
      },
      projectRoot: dir,
    } as never);
    return (readdirSync(dir, { recursive: true }) as string[])
      .filter((f) => f.endsWith(".md")).map((f) => readFileSync(join(dir, f), "utf8")).join("\n");
  }

  test("the API reference names the schema the run's entity modules export", async () => {
    expect(await apiPages(entityFile({ allowlists: true }))).toContain("TicketInsertWithNullsSchema");
    const pages = await apiPages(older());
    expect(pages).toContain("TicketInsertSchema");
    expect(pages).not.toContain("WithNulls");
  });

  for (const [name, make] of [
    ["an owned copy that declares no schema with nulls", older],
    ["a writer with its own validators section", () => entityFile({ allowlists: true, writer: OwnValidators })],
    ["a writer with its own table module", () => entityFile({ allowlists: true, writer: OwnTableModule })],
    ["a writer that composes the module itself", () => entityFile({ allowlists: true, writer: OwnCompose })],
    ["a writer with its own shape module", () => entityFile({ allowlists: true, writer: OwnShape })],
  ] as const) {
    test(`the insert schema, with ${name}`, async () => {
      const out = await consumers(make(), routesFile());
      expect(out).toContain("insertSchema: TicketInsertSchema");
      expect(out).toContain("TicketInsertSchema.parse(data)");
      expect(out).not.toContain("WithNulls");
    });
  }
});
