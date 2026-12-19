// The golden tree: the generator's output for this pack's own small estate (packs/systemd/
// fixtures/lighthouse/). UPDATE_GOLDEN=1 bun test rewrites it; review the diff.
import { expect, test } from "bun:test";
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

test("a project with no settings file gets no tree", async () => {
  expect((await render(await lighthouse(), undefined)).size).toBe(0);
});
