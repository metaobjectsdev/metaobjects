// The client `<Entity>Filter` on a contract-only target (`runtime: false`).
//
// The oracle is the entity-file composer's own documentation (entity-file.ts): the
// client-side `<Entity>Filter` type is ALWAYS emitted — consumers still want it for
// typed client calls regardless of how the server is wired. A table-backed entity
// rendered to a contract-only target routes through the value-object composer, which
// wrote the filter only for TPH subtypes and sourceless entities — so an ordinary
// entity with a table exported no `<Entity>Filter` there, while `tanstackGridHook()`
// imports that name unconditionally (TS2305 in the generated hook).
//
// Stated per test:
//   - a table-backed entity on a contract-only target exports `<Entity>Filter`, and
//     the type is byte-identical to the one the runtime target writes (same arguments
//     to the same emitter — the two targets may not drift apart);
//   - the contract-only file imports no server package (no `drizzle-orm`, no
//     `@metaobjectsdev/runtime-ts`): the filter is a pure type;
//   - abstract objects, plain value objects and TPH subtypes are UNCHANGED: the first
//     two never reach the table module and stay filter-free, a subtype keeps exactly
//     the one filter its own branch already wrote (never twice), and a discriminator
//     base — concrete, table-backed, not a subtype — gains the same single filter.

import { describe, test, expect } from "bun:test";
import { MetaDataLoader, InMemoryStringSource, type MetaRoot } from "@metaobjectsdev/metadata";
import { renderEntityFile } from "../src/templates/entity-file.js";
import { makeRenderContext } from "../src/render-context.js";
import { buildPkMap } from "../src/pk-resolver.js";
import { buildRelationMap } from "../src/relation-resolver.js";
import type { ResolvedTarget } from "../src/index.js";

const META = JSON.stringify({
  "metadata.root": {
    package: "acme",
    children: [
      // The subject: an ordinary entity with a table.
      { "object.entity": { name: "Customer", children: [
        { "source.rdb": { "@table": "customers" } },
        { "field.long": { name: "id" } },
        { "field.string": { name: "name", "@filterable": true } },
        { "field.string": { name: "email", "@filterable": true } },
        { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
      ] } },
      // Abstract WITH a writable source: shape via inheritance only, never a filter.
      { "object.entity": { name: "BaseThing", abstract: true, children: [
        { "source.rdb": { "@table": "base_things" } },
        { "field.long": { name: "id" } },
        { "field.string": { name: "name", "@filterable": true } },
        { "identity.primary": { name: "pk", "@fields": "id" } },
      ] } },
      // A plain value object: no identity, no source, never a filter.
      { "object.value": { name: "Money", children: [
        { "field.long": { name: "cents" } },
      ] } },
      // TPH: the base is concrete + table-backed; a subtype shares the base's table.
      { "object.entity": { name: "Animal", "@discriminator": "kind", children: [
        { "source.rdb": { "@table": "animals" } },
        { "field.enum": { name: "kind", "@values": ["Dog", "Cat"] } },
        { "field.long": { name: "id" } },
        { "field.string": { name: "species", "@filterable": true } },
        { "identity.primary": { name: "pk", "@fields": "id" } },
      ] } },
      { "object.entity": { name: "Dog", extends: "acme::Animal", "@discriminatorValue": "Dog", children: [
        { "field.string": { name: "breed", "@filterable": true } },
      ] } },
    ],
  },
});

async function load(): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(META)]);
  expect(errors.map((e) => e.message)).toEqual([]);
  return root;
}

const SERVER: ResolvedTarget = {
  name: "server", outDir: "/x", importBase: "@acme/server/generated",
  outputLayout: "package", dbImport: "~/db", runtime: true,
};
const CONTRACTS: ResolvedTarget = {
  name: "contracts", outDir: "/x", importBase: "@acme/contracts/generated",
  outputLayout: "package", dbImport: "~/db", runtime: false,
};

function ctxFor(root: MetaRoot, target: ResolvedTarget) {
  return makeRenderContext({
    dialect: "postgres",
    loadedRoot: root,
    outDir: "/x",
    dbImport: "~/db",
    pkMap: buildPkMap(root),
    relationMap: buildRelationMap(root),
    selfTarget: target,
  });
}

/** The `export type <Name>Filter = { ... };` block, or undefined when absent. */
function filterBlock(text: string, name: string): string | undefined {
  const start = text.indexOf(`export type ${name}Filter = {`);
  if (start === -1) return undefined;
  const end = text.indexOf("\n};", start);
  expect(end, `${name}Filter block is unterminated`).not.toBe(-1);
  return text.slice(start, end + "\n};".length);
}

function countOf(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

describe("the client <Entity>Filter on a contract-only target", () => {
  test("a table-backed entity exports it, byte-identical to the runtime target's", async () => {
    const root = await load();
    const entity = root.findObject("Customer")!;
    const contract = renderEntityFile(entity, ctxFor(root, CONTRACTS));
    const runtime = renderEntityFile(entity, ctxFor(root, SERVER));
    const block = filterBlock(contract, "Customer");
    expect(block, "the contract-only file must export CustomerFilter").toBeDefined();
    expect(block).toBe(filterBlock(runtime, "Customer"));
    // The runtime file carries exactly one as well — the composer never writes it twice.
    expect(countOf(runtime, "export type CustomerFilter =")).toBe(1);
  });

  test("the contract-only file imports no server package", async () => {
    const root = await load();
    const entity = root.findObject("Customer")!;
    const contract = renderEntityFile(entity, ctxFor(root, CONTRACTS));
    // The filter is a pure type: no Drizzle table, no runtime-ts allowlist type.
    expect(contract).not.toContain("drizzle-orm");
    expect(contract).not.toContain("@metaobjectsdev/runtime-ts");
    expect(contract).not.toContain("FilterAllowlist");
  });

  test("an abstract object with a writable source stays filter-free", async () => {
    const root = await load();
    const entity = root.findObject("BaseThing")!;
    const contract = renderEntityFile(entity, ctxFor(root, CONTRACTS));
    expect(filterBlock(contract, "BaseThing")).toBeUndefined();
    expect(contract).not.toContain("export type BaseThingFilter");
  });

  test("a plain value object stays filter-free", async () => {
    const root = await load();
    const entity = root.findObject("Money")!;
    const contract = renderEntityFile(entity, ctxFor(root, CONTRACTS));
    expect(filterBlock(contract, "Money")).toBeUndefined();
    expect(contract).not.toContain("export type MoneyFilter");
  });

  test("a TPH subtype keeps exactly its one filter, as before", async () => {
    const root = await load();
    const entity = root.findObject("Dog")!;
    const contract = renderEntityFile(entity, ctxFor(root, CONTRACTS));
    expect(countOf(contract, "export type DogFilter =")).toBe(1);
    // The subtype's own branch already wrote it on both targets: unchanged, and equal.
    expect(filterBlock(contract, "Dog")).toBe(filterBlock(renderEntityFile(entity, ctxFor(root, SERVER)), "Dog"));
  });

  test("a discriminator base gains the same single filter the runtime target writes", async () => {
    const root = await load();
    const entity = root.findObject("Animal")!;
    const contract = renderEntityFile(entity, ctxFor(root, CONTRACTS));
    const runtime = renderEntityFile(entity, ctxFor(root, SERVER));
    expect(countOf(contract, "export type AnimalFilter =")).toBe(1);
    expect(filterBlock(contract, "Animal")).toBe(filterBlock(runtime, "Animal"));
  });
});
