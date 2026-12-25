// ADR-0072 shared defaults in the generated query functions: a built-in row (no owner) is
// readable by every tenant and writable by none, so every update of it answers null, an empty
// patch included. Generated code executed.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { entityFile, queriesFile } from "../src/generators/index.js";
import { defineConfig, runGen } from "../src/index.js";
import { removeTree } from "../src/scratch-dir.js";

const pk = { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } };
const owner = [
  { "field.long": { name: "orgId" } },
  { "identity.reference": { name: "fkOrg", "@fields": "orgId", "@references": "Org" } },
];

const MODEL = {
  "metadata.root": { package: "acme", children: [
    { "object.entity": { name: "Org", children: [
      { "source.rdb": { "@table": "orgs" } },
      { "field.long": { name: "id" } },
      { "field.string": { name: "name", "@required": true, "@maxLength": 80 } },
      pk,
    ] } },
    { "object.entity": { name: "Role", children: [
      { "source.rdb": { "@table": "roles" } },
      { "field.long": { name: "id" } },
      { "field.string": { name: "title", "@required": true, "@maxLength": 80 } },
      ...owner,
      pk,
    ] } },
    { "object.entity": { name: "Label", children: [
      { "source.rdb": { "@role": "primary", "@table": "labels" } },
      { "source.rdb": { "@role": "replica", "@kind": "view", "@table": "v_labels" } },
      { "field.long": { name: "id" } },
      { "field.string": { name: "title", "@required": true, "@maxLength": 80 } },
      { "field.string": { name: "orgName", children: [{ "origin.passthrough": { "@from": "Org.name", "@via": "Label.org" } }] } },
      { "relationship.association": { name: "org", "@objectRef": "Org", "@cardinality": "one" } },
      ...owner,
      pk,
    ] } },
  ] },
};

type Update = (db: unknown, tenantId: number, id: number, patch: object) => Promise<{ id: number; title: string } | null>;

const dir = mkdtempSync(join(import.meta.dir, "tmp-tenant-builtins-"));
afterAll(() => removeTree(dir));

const updates: Record<string, Update> = {};
let db: unknown;

beforeAll(async () => {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([new InMemoryStringSource(JSON.stringify(MODEL))]);
  expect(errors.map((e) => e.message)).toEqual([]);
  root.tenancy = { tenant: "acme::Org", shared: [], ownedBy: {}, sharedDefaults: ["acme::Role", "acme::Label"] };
  await runGen({
    config: defineConfig({ outDir: "gen", extStyle: "none", dialect: "sqlite", generators: [entityFile(), queriesFile()] }),
    metadata: root,
    projectRoot: dir,
  });
  for (const name of ["Role", "Label"]) {
    const path = [...new Bun.Glob(`**/${name}.queries.ts`).scanSync({ cwd: dir, absolute: true })][0]!;
    updates[name] = ((await import(pathToFileURL(path).href)) as Record<string, Update>)[`update${name}`]!;
  }

  const sqlite = new Database(":memory:");
  sqlite.run("CREATE TABLE orgs (id INTEGER PRIMARY KEY, name TEXT NOT NULL)");
  sqlite.run("INSERT INTO orgs VALUES (1, 'one')");
  for (const table of ["roles", "labels"]) {
    sqlite.run(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY, title TEXT NOT NULL, org_id INTEGER)`);
    sqlite.run(`INSERT INTO ${table} VALUES (1, 'built-in', NULL), (2, 'own', 1)`);
  }
  sqlite.run("CREATE VIEW v_labels AS SELECT l.id, l.title, o.name AS org_name, l.org_id FROM labels l LEFT JOIN orgs o ON o.id = l.org_id");
  db = drizzle(sqlite);
});

describe("update of a shared-defaults row", () => {
  for (const name of ["Role", "Label"]) {
    test(`update${name} answers null for a built-in row, with or without a change`, async () => {
      expect(await updates[name]!(db, 1, 1, {})).toBeNull();
      expect(await updates[name]!(db, 1, 1, { title: "taken" })).toBeNull();
    });

    test(`update${name} answers the tenant's own row, with or without a change`, async () => {
      expect(await updates[name]!(db, 1, 2, {})).toMatchObject({ id: 2, title: "own" });
      expect(await updates[name]!(db, 1, 2, { title: "renamed" })).toMatchObject({ id: 2, title: "renamed" });
    });
  }
});
