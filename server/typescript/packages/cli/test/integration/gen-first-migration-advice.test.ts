/**
 * `meta gen` before the first migration, in an app whose database already has four tables and
 * whose model has one of them. The command the hint names for that case is run as printed.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createClient } from "@libsql/client";
import { run } from "../../src/index.js";

const WORKSPACE_TMP = resolve(import.meta.dirname, "../fixtures/__tmp__");
const MODEL = JSON.stringify({
  "metadata.root": {
    package: "depot",
    children: [{
      "object.entity": {
        name: "Pet",
        children: [
          { "source.rdb": { "@table": "pets" } },
          { "field.long": { name: "id" } },
          { "field.string": { name: "name" } },
          { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        ],
      },
    }],
  },
});

const quiet = { log: console.log, error: console.error };
let printed = "";
let root = "";
beforeEach(() => {
  printed = "";
  console.log = console.error = (...line: unknown[]) => { printed += `${line.join(" ")}\n`; };
  mkdirSync(WORKSPACE_TMP, { recursive: true });
  root = mkdtempSync(join(WORKSPACE_TMP, "first-migration-"));
});
afterEach(() => {
  Object.assign(console, quiet);
  rmSync(root, { recursive: true, force: true });
});

test("four tables, one of them in the model: the hinted command shows the plan and changes nothing", async () => {
  mkdirSync(join(root, "metaobjects"));
  writeFileSync(join(root, "metaobjects", "meta.pets.json"), MODEL);
  writeFileSync(join(root, "metaobjects.config.ts"), `import { defineConfig } from "@metaobjectsdev/codegen-ts";
export default defineConfig({ outDir: "src/generated", dialect: "sqlite", dbImport: "../db", extStyle: "none", generators: ["entity"] });
`);
  const url = `file:${join(root, "app.sqlite")}`;
  const db = createClient({ url });
  await db.execute(`CREATE TABLE "pets" ("id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, "name" TEXT)`);
  for (const t of ["owners", "visits", "invoices"]) await db.execute(`CREATE TABLE "${t}" ("id" INTEGER PRIMARY KEY, "note" TEXT)`);
  const schema = async () => (await db.execute("SELECT name, sql FROM sqlite_master ORDER BY name")).rows.map((r) => [r.name, r.sql]);
  const before = await schema();

  expect(await run(["gen", "--cwd", root, "--format", "json"])).toBe(0);
  const hinted = /already has tables: run `meta (migrate [^`]*--dry-run)` first/.exec(printed)?.[1];
  expect(hinted, printed).toBeDefined();

  printed = "";
  await run([...hinted!.replace("<url>", url).split(" "), "--cwd", root, "--format", "text"]);
  expect(printed).toContain("3 drop-table");
  for (const t of ["owners", "visits", "invoices"]) expect(printed).toMatch(new RegExp(`drop-table\\s+${t}`));
  expect(await schema()).toEqual(before);
  expect(existsSync(join(root, ".metaobjects", "migrations"))).toBe(false);
  db.close();
});
