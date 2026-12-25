// The golden trees: Wayfinder in Quillhaven's setup B, and this pack's own small estates
// (packs/railway/fixtures/switchyard/ and tollbridge/). UPDATE_GOLDEN=1 bun test rewrites them; review the diff.
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { ESTATE_CORPUS } from "../../../delivery/typescript/test/estate.js";
import { quillhaven } from "../../../compose/typescript/test/quillhaven.js";
import { GOLDEN, walk } from "./golden.js";
import { render } from "./render.js";
import { SETTINGS, switchyard, tollbridge, tollbridgeSettings } from "./switchyard.js";

const ESTATES: Readonly<Record<string, () => Promise<Map<string, string>>>> = {
  "quillhaven-b": async () => render(await quillhaven(), readFileSync(join(ESTATE_CORPUS, "setups/b/settings.json"), "utf8")),
  switchyard: async () => render(await switchyard(), SETTINGS),
  tollbridge: async () => render(await tollbridge(), tollbridgeSettings()),
};

describe.each(Object.keys(ESTATES))("%s", (estate) => {
  test("the generator writes the golden tree, and only it", async () => {
    const files = await ESTATES[estate]!();
    const dir = join(GOLDEN, estate);
    if (process.env["UPDATE_GOLDEN"] === "1") {
      rmSync(dir, { recursive: true, force: true });
      for (const [path, content] of files) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), content);
      }
    }
    const expected = new Map(walk(dir).map((p) => [relative(dir, p), readFileSync(p, "utf8")]));
    expect([...files.keys()].sort()).toEqual([...expected.keys()].sort());
    for (const [path, content] of files) expect(content).toBe(expected.get(path)!);
  });
});

test("a project with no settings file, or no Railway target, gets no tree", async () => {
  expect((await render(await switchyard(), undefined)).size).toBe(0);
  expect((await render(await switchyard(), SETTINGS.replace("railway-ts", "compose"))).size).toBe(0);
});

test("`dir` moves the deploy tree and every path the files name, and leaves the skill where agents look", async () => {
  const files = await render(await switchyard(), SETTINGS, { dir: "ops/" });
  expect([...files.keys()].filter((p) => !p.startsWith("ops/deploy/railway/"))).toEqual([".claude/skills/railway-signals/SKILL.md", "ops/deploy/stamp.model", "ops/deploy/stamp.sh"]);
  expect(files.get(".claude/skills/railway-signals/SKILL.md")).toContain("bash ops/deploy/railway/signals/deploy.sh");
  expect(files.get("ops/deploy/railway/signals/deploy.sh")).toContain("bash ops/deploy/railway/signals/deploy.sh <environment>");
});

test("`target` writes the same tree under that output target", async () => {
  expect(await render(await switchyard(), SETTINGS, { target: "root" })).toEqual(await render(await switchyard(), SETTINGS));
});
