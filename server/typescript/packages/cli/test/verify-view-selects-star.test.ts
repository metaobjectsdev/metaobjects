/**
 * `meta verify` — a hand-written `@sql` view that selects `*`.
 *
 * Postgres expands `*` when the view is created, so a column added to a table later makes the
 * live view drift. Advisory: named in the anti-pattern tier, never an exit code, and accepted
 * once through the committed advisory baseline like its siblings.
 */
import { describe, test, expect, afterAll } from "bun:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyCommand } from "../src/commands/verify.js";

const dirs: string[] = [];
afterAll(async () => { for (const d of dirs) await rm(d, { recursive: true, force: true }); });

const STAR = "view-selects-star";

/** One projection per `[name, @sql]`, each over its own view `v_<name>`. */
async function project(views: Record<string, string>, config?: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "verify-view-star-"));
  dirs.push(root);
  await mkdir(join(root, "metaobjects"), { recursive: true });
  const model = {
    "metadata.root": {
      package: "shop",
      children: [
        { "object.entity": { name: "Item", children: [
          { "source.rdb": { "@table": "items" } },
          { "field.long": { name: "id" } },
          { "field.int": { name: "qty" } },
          { "identity.primary": { name: "pk", "@fields": ["id"], "@generation": "increment" } },
        ] } },
        ...Object.entries(views).map(([name, sql]) => ({ "object.projection": { name, children: [
          { "source.rdb": { "@kind": "view", "@view": `v_${name.toLowerCase()}`, "@sql": sql } },
          { "field.long": { name: "id", extends: "Item.id" } },
          { "identity.primary": { name: "pk", extends: "Item.pk" } },
        ] } })),
      ],
    },
  };
  await writeFile(join(root, "metaobjects", "meta.shop.json"), JSON.stringify(model), "utf8");
  if (config !== undefined) {
    await mkdir(join(root, ".metaobjects"), { recursive: true });
    await writeFile(join(root, ".metaobjects", "config.json"), JSON.stringify(config), "utf8");
  }
  return root;
}

interface Row { rule: string; construct: string; message: string }

async function verify(root: string, args: string[] = []): Promise<{ code: number; rows: Row[] }> {
  const lines: string[] = [];
  const log = console.log;
  const err = console.error;
  console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  console.error = () => {};
  try {
    const code = await verifyCommand(args, root, undefined, "json");
    const payload = JSON.parse(lines.join("\n")) as { antiPatterns: { rows: Row[] } };
    return { code, rows: payload.antiPatterns.rows.filter((r) => r.rule === STAR) };
  } finally {
    console.log = log;
    console.error = err;
  }
}

describe("a hand-written view that selects * (advisory)", () => {
  test("names each view and the fix, for `*` and `alias.*`, and does not fail the build", async () => {
    const { code, rows } = await verify(await project({
      Bare: "SELECT * FROM items",
      Aliased: "SELECT i.*, 1 AS one FROM items i",
    }));
    expect(code).toBe(0);
    expect(rows.map((r) => r.construct).sort()).toEqual(["shop::Aliased.v_aliased", "shop::Bare.v_bare"]);
    for (const r of rows) {
      expect(r.message).toContain(`view "${r.construct.split(".")[1]}"`);
      expect(r.message).toContain("List the columns");
    }
  });

  test("a listed column, count(*) and a multiplication are not a star", async () => {
    const { rows } = await verify(await project({
      Listed: "SELECT id FROM items",
      Counted: "SELECT id, count(*) AS n FROM items GROUP BY id",
      Product: "SELECT id, id * qty AS total FROM items",
    }));
    expect(rows).toEqual([]);
  });

  test("a SQLite project is not told: SQLite expands `*` when the view is read", async () => {
    const { rows } = await verify(await project({ Bare: "SELECT * FROM items" }, { schema_version: 1, migrate: { dialect: "sqlite" } }));
    expect(rows).toEqual([]);
  });

  test("the committed baseline accepts it once", async () => {
    const root = await project({ Bare: "SELECT * FROM items" });
    await verify(root, ["--write-advisory-baseline"]);
    expect((await verify(root, ["--new-only"])).rows).toEqual([]);
    expect((await verify(root)).rows).toHaveLength(1);
  });
});
