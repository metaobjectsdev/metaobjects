// The golden trees: the generator's output for Quillhaven's setups B and C (packs/delivery/
// fixtures/quillhaven/) and for this pack's own two small estates (packs/compose/fixtures/harbour/ and pilot/).
// UPDATE_GOLDEN=1 bun test rewrites them; review the diff.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { provisioningSql } from "@metaobjectsdev/pack-delivery";
import { quillhaven } from "./quillhaven.js";
import { render } from "./render.js";
import { GOLDEN, walk } from "./golden.js";
import { SCENARIOS, settingsOf } from "./scenarios.js";
import { stackModels } from "./stack-model.js";

const UPDATE = process.env["UPDATE_GOLDEN"] === "1";

describe.each(Object.keys(SCENARIOS))("%s", (scenario) => {
  test("the generator writes the golden tree, and only it", async () => {
    const s = SCENARIOS[scenario]!;
    const files = await render(await s.model(), s.settings());
    const golden = join(GOLDEN, scenario);
    if (UPDATE) {
      rmSync(golden, { recursive: true, force: true });
      for (const [path, content] of files) {
        mkdirSync(dirname(join(golden, path)), { recursive: true });
        writeFileSync(join(golden, path), content);
      }
    }
    expect(existsSync(golden)).toBe(true);
    const expected = new Map(walk(golden).map((p) => [relative(golden, p), readFileSync(p, "utf8")]));
    expect([...files.keys()].sort()).toEqual([...expected.keys()].sort());
    for (const [path, content] of files) expect(content).toBe(expected.get(path)!);
  });

  test("each provisioning script is the delivery pack's, byte for byte", async () => {
    const root = await SCENARIOS[scenario]!.model();
    const byDatabase = new Map(provisioningSql(root).map((p) => [p.database, p.sql]));
    const sql = walk(join(GOLDEN, scenario)).filter((p) => p.endsWith(".sql"));
    expect(sql.length > 0).toBe(byDatabase.size > 0);
    for (const p of sql) expect(readFileSync(p, "utf8")).toBe(byDatabase.get(basename(p, ".sql"))!);
  });
});

// After the trees, which say which test stacks there are.
test("stack-model.json is what the model declares about each test stack, so the live test tries all of it", async () => {
  const file = join(import.meta.dir, "stack-model.json");
  const derived = `${JSON.stringify(await stackModels(), null, 2)}\n`;
  if (UPDATE) writeFileSync(file, derived);
  expect(readFileSync(file, "utf8")).toBe(derived);
});

test("setup A runs nothing on Compose, so the generator writes nothing", async () => {
  expect((await render(await quillhaven(), settingsOf("a"))).size).toBe(0);
});

test("a project with no settings file gets no Compose tree", async () => {
  expect((await render(await quillhaven(), undefined)).size).toBe(0);
});
