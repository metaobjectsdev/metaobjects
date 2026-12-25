// schemaModuleFile(): the generated module creates every table and view in a real in-memory
// `node:sqlite` database, and its options and refusals. That SCHEMA_SQL equals what
// `meta schema --dialect sqlite` prints is held by the CLI's schema-out.test.ts.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { schemaModuleFile, type SchemaModuleFileOptions } from "../src/generators/schema-module-file.js";
import { defineConfig, type Dialect } from "../src/metaobjects-config.js";
import { runGen, type RunGenOpts } from "../src/runner.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";

const id = { "field.long": { name: "id" } };
const key = { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } };
const inPackage = (pkg: string, children: unknown[]): string => JSON.stringify({ "metadata.root": { package: pkg, children } });

const SHOP = inPackage("acme::shop", [
  { "object.entity": { name: "Item", children: [
    { "source.rdb": { "@table": "items" } },
    id, key,
    // Everything a template literal must escape reaches the SQL through these values.
    { "field.enum": { name: "mark", "@values": ["plain", "tick"], "@default": "plain" } },
    { "field.string": { name: "note", "@default": "a`b\\\\c${d}$" } },
  ] } },
  { "object.projection": { name: "ItemCard", children: [
    { "source.rdb": { "@kind": "view", "@view": "v_items" } },
    { "field.long": { name: "id", extends: "Item.id" } },
    { "identity.primary": { name: "pk", extends: "Item.pk" } },
  ] } },
]);
const AUDIT = inPackage("acme::shopping", [
  { "object.entity": { name: "Entry", children: [{ "source.rdb": { "@table": "entries" } }, id, key] } },
]);

interface SchemaModule { readonly [name: string]: string | readonly string[] }

const dirs: string[] = [];
afterAll(() => dirs.forEach(removeTree));

async function load(...models: string[]): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load(models.map((m, i) => new InMemoryStringSource(m, { id: `${i}.json` })));
  expect(errors).toEqual([]);
  return root;
}

async function generate(opts: SchemaModuleFileOptions = {}, run: Partial<RunGenOpts> = {}, dialect: Dialect = "sqlite"): Promise<string> {
  const dir = makeScratchDir("schema-module-");
  dirs.push(dir);
  await runGen({
    config: defineConfig({ outDir: dir, dialect, extStyle: "none", generators: [schemaModuleFile(opts)] }),
    metadata: await load(SHOP, AUDIT),
    projectRoot: dir,
    ...run,
  });
  return join(dir, opts.file ?? "schema-module.ts");
}

const read = async (file: string): Promise<SchemaModule> => (await import(file)) as SchemaModule;

/** Run the SQL as a shipped package would, and read back what the database holds. */
function create(sql: string): { tables: string[]; views: string[]; note: string } {
  const script = `
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(":memory:");
    db.exec(require("node:fs").readFileSync(0, "utf8"));
    const names = (type) => db.prepare("SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%'").all(type).map((r) => r.name);
    db.exec("INSERT INTO items DEFAULT VALUES");
    const { note } = db.prepare("SELECT note FROM items").get();
    console.log(JSON.stringify({ tables: names("table"), views: names("view"), note }));`;
  const run = spawnSync("node", ["-e", script], { input: sql, encoding: "utf8" });
  expect(run.status, run.stderr).toBe(0);
  return JSON.parse(run.stdout) as ReturnType<typeof create>;
}

describe("schemaModuleFile()", () => {
  test("the module imports nothing, and its SQL creates every table and view it names", async () => {
    const file = await generate();
    expect(readFileSync(file, "utf8")).not.toContain("import ");
    const module = await read(file);
    const made = create(module.SCHEMA_SQL as string);
    expect(made.tables.sort()).toEqual([...(module.SCHEMA_TABLES as string[])].sort());
    expect(made.tables).toEqual(["entries", "items"]);
    expect(made.views).toEqual([...(module.SCHEMA_VIEWS as string[])]);
    expect(made.note).toBe("a`b\\\\c${d}$");
  });

  test("package, file and prefix: one package's schema, not one whose name merely starts the same", async () => {
    const shop = await read(await generate({ package: "acme::shop", file: "shop-schema.ts", prefix: "SHOP_" }));
    expect(Object.keys(shop).sort()).toEqual(["SHOP_SCHEMA_SQL", "SHOP_SCHEMA_TABLES", "SHOP_SCHEMA_VIEWS"]);
    expect(shop.SHOP_SCHEMA_TABLES).toEqual(["items"]);
    const audit = await read(await generate({ package: "acme::shopping" }));
    expect(Object.keys(audit).sort()).toEqual(["SCHEMA_SQL", "SCHEMA_TABLES"]);
    expect((await read(await generate({ package: "acme" }))).SCHEMA_TABLES).toHaveLength(2);
  });

  test("an object outside the run's scope is left out, and a run that covers nothing writes nothing", async () => {
    const scoped = await read(await generate({}, { scope: (fqn) => fqn.startsWith("acme::shop::") }));
    expect(scoped.SCHEMA_TABLES).toEqual(["items"]);
    expect(existsSync(await generate({ package: "acme::other" }))).toBe(false);
  });

  test("a narrowed run writes the whole schema", async () => {
    expect((await read(await generate({}, { entityFilter: ["Item"] }))).SCHEMA_TABLES).toHaveLength(2);
  });

  test("another dialect and a prefix that starts no name are refused", async () => {
    await expect(generate({}, {}, "postgres")).rejects.toThrow('Set dialect: "sqlite"');
    await expect(generate({ prefix: "my-" })).rejects.toThrow("does not start a TypeScript name");
  });
});
