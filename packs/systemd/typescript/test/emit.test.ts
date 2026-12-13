// The golden tree: the generator's output for this pack's own small estate (packs/systemd/
// fixtures/lighthouse/). UPDATE_GOLDEN=1 bun test rewrites it; review the diff.
import { expect, test } from "bun:test";
import { provisioningSql } from "@metaobjectsdev/pack-delivery";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { GOLDEN, walk } from "./golden.js";
import { SETTINGS, lighthouse } from "./lighthouse.js";
import { render } from "./render.js";

test("the generator writes the golden tree, and only it", async () => {
  const files = await render(await lighthouse(), SETTINGS);
  if (process.env["UPDATE_GOLDEN"] === "1") {
    rmSync(GOLDEN, { recursive: true, force: true });
    for (const [path, content] of files) {
      mkdirSync(dirname(join(GOLDEN, path)), { recursive: true });
      writeFileSync(join(GOLDEN, path), content);
    }
  }
  const expected = new Map(walk(GOLDEN).map((p) => [relative(GOLDEN, p), readFileSync(p, "utf8")]));
  expect([...files.keys()].sort()).toEqual([...expected.keys()].sort());
  for (const [path, content] of files) expect(content).toBe(expected.get(path)!);
});

// This pack writes no database, so the live test's is provisioned by the delivery pack's script, kept here.
test("beacon_db.sql is what the delivery pack writes for the estate's database", async () => {
  const scripts = provisioningSql(await lighthouse());
  expect(scripts.map((s) => s.database)).toEqual(["beacon_db"]);
  const file = join(import.meta.dir, "beacon_db.sql");
  if (process.env["UPDATE_GOLDEN"] === "1") writeFileSync(file, scripts[0]!.sql);
  expect(readFileSync(file, "utf8")).toBe(scripts[0]!.sql);
});

test("a project with no settings file gets no tree", async () => {
  expect((await render(await lighthouse(), undefined)).size).toBe(0);
});
