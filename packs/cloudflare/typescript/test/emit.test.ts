// The golden trees: this pack's own small estates (packs/cloudflare/fixtures/quizbowl/ and waypost/).
// UPDATE_GOLDEN=1 bun test rewrites them; review the diff. Every script is checked by bash and, where
// installed, shellcheck; every wrangler.jsonc by the schema of the wrangler version the scripts pin.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { parseGeneratedJsonc } from "../src/index.js";
import { ESTATES, load, settingsOf, yamlOf } from "./estates.js";
import { GOLDEN, walk } from "./golden.js";
import { render } from "./render.js";
import { wranglerSchemaErrors } from "./wrangler-schema.js";

const HAS_SHELLCHECK = spawnSync("shellcheck", ["--version"]).status === 0;

describe.each(ESTATES)("%s", (estate) => {
  test("the generator writes the golden tree, and only it", async () => {
    const files = await render(await load(estate), settingsOf(estate));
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

  test("every script parses, and passes shellcheck where it is installed", () => {
    const tree = join(GOLDEN, estate);
    const scratch = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-cloudflare-sh-"));
    try {
      for (const file of walk(tree).filter((p) => p.endsWith(".sh"))) {
        const path = relative(tree, file);
        const parse = spawnSync("bash", ["-n", file], { encoding: "utf8" });
        expect({ path, stderr: parse.stderr }).toEqual({ path, stderr: "" });
        if (HAS_SHELLCHECK) {
          const check = spawnSync("shellcheck", ["-s", "bash", file], { encoding: "utf8" });
          expect({ path, findings: check.stdout }).toEqual({ path, findings: "" });
        }
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  test("every wrangler.jsonc is valid against wrangler's own schema", () => {
    const tree = join(GOLDEN, estate);
    for (const file of walk(tree).filter((p) => p.endsWith("wrangler.jsonc"))) {
      expect({ path: relative(tree, file), errors: wranglerSchemaErrors(parseGeneratedJsonc(readFileSync(file, "utf8"))) }).toEqual({ path: relative(tree, file), errors: [] });
    }
  });

  test("a project with no settings file, or no Cloudflare target, gets no tree", async () => {
    const root = await load(estate, yamlOf(estate));
    expect((await render(root, undefined)).size).toBe(0);
    expect((await render(root, settingsOf(estate).replace('"wrangler"', '"compose"'))).size).toBe(0);
  });
});

test("`dir` moves the deploy tree and every path the files name, and leaves the skill where agents look", async () => {
  const files = await render(await load("quizbowl"), settingsOf("quizbowl"), { dir: "ops/" });
  expect([...files.keys()].filter((p) => !p.startsWith("ops/deploy/cloudflare/"))).toEqual([".claude/skills/cloudflare-quiz-site/SKILL.md", "ops/deploy/stamp.model", "ops/deploy/stamp.sh"]);
  expect(files.get(".claude/skills/cloudflare-quiz-site/SKILL.md")).toContain("bash ops/deploy/cloudflare/quiz-site/deploy.sh");
  const config = files.get("ops/deploy/cloudflare/quiz-site/wrangler.jsonc")!;
  expect(config).toContain('"main": "../../../../src/index.ts"');
  expect(config).toContain('"$schema": "../../../../node_modules/wrangler/config-schema.json"');
});

test("`target` writes the same tree under that output target", async () => {
  expect(await render(await load("quizbowl"), settingsOf("quizbowl"), { target: "root" })).toEqual(await render(await load("quizbowl"), settingsOf("quizbowl")));
});
