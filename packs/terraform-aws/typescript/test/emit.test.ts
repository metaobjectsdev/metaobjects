// The golden trees of the two example estates. UPDATE_GOLDEN=1 bun test rewrites them; review the
// diff, and run scripts/terraform-check.sh, which hands them to Terraform.
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { FERRYPOINT_SETTINGS, QUILLHAVEN_SETTINGS, ferrypoint, quillhaven } from "./estates.js";
import { GOLDEN, walk } from "./golden.js";
import { render } from "./render.js";

const ESTATES: Readonly<Record<string, () => Promise<Map<string, string>>>> = {
  ferrypoint: async () => render(await ferrypoint(), FERRYPOINT_SETTINGS),
  quillhaven: async () => render(await quillhaven(), QUILLHAVEN_SETTINGS),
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

test("a project with no settings file, or no Terraform target, gets no tree", async () => {
  expect((await render(await ferrypoint(), undefined)).size).toBe(0);
  expect((await render(await ferrypoint(), FERRYPOINT_SETTINGS, {}, { platforms: { aws: { emitter: "compose" } } })).size).toBe(0);
});

test("`dir` moves the deploy tree, and changes nothing in it", async () => {
  const plain = await render(await ferrypoint(), FERRYPOINT_SETTINGS);
  const moved = await render(await ferrypoint(), FERRYPOINT_SETTINGS, { dir: "ops/" });
  expect(new Map([...moved].map(([path, content]) => [path.replace(/^ops\//, ""), content]))).toEqual(plain);
  expect([...moved.keys()].every((p) => p.startsWith("ops/deploy/aws/"))).toBe(true);
});

test("`target` writes the same tree under that output target", async () => {
  expect(await render(await ferrypoint(), FERRYPOINT_SETTINGS, { target: "root" })).toEqual(await render(await ferrypoint(), FERRYPOINT_SETTINGS));
});

// What Terraform prints when a lookup finds nothing: a postcondition's message, or the block's first line.
test("every lookup in both trees names its setting, or waits for one that does", () => {
  const SETTING = /(targets|environments|resources|resourceDefaults)\.[\w-]+/;
  let lookups = 0;
  for (const file of walk(GOLDEN).filter((p) => p.endsWith(".tf"))) {
    for (const [data] of readFileSync(file, "utf8").matchAll(/^data ".*?^\}/gms)) {
      lookups++;
      const waits = /depends_on += \[data\./.test(data);
      const named = SETTING.test(data.split("\n")[0]!) || [...data.matchAll(/error_message = "(.*)"/g)].some((m) => m[1]!.search(SETTING) === 0);
      expect({ data, named: named || waits }).toEqual({ data, named: true });
    }
  }
  expect(lookups).toBeGreaterThan(100);
});
