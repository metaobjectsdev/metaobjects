// `meta gen` with one of `verify.requirements.levels`, `levelOne` or `answered` switched on
// (ADR-0057 Amendment 3): while the requirement gate reports an error, no file is written,
// deleted or touched. With none of them on, `gen` does not ask the gate at all.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/index.js";

const TIMEOUT_MS = 30_000;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const entity = (name: string, fields: string[]) => ({
  "object.entity": {
    name,
    children: [
      { "source.rdb": { name: "src", "@table": name.toLowerCase() } },
      ...fields.map((f) => ({ "field.string": { name: f } })),
      { "identity.primary": { name: "pk", "@fields": ["id"] } },
    ],
  },
});
const requirement = (level: number) => ({
  "requirement.functional": {
    name: "Shop", "@level": level, "@status": "planned",
    "@statement": "Customers buy from the shop.", "@counterexample": "A customer cannot place an order.",
  },
});

function writeModel(dir: string, level: number, extraFields: string[] = []): void {
  writeFileSync(join(dir, "metaobjects", "meta.shop.json"), JSON.stringify({
    "metadata.root": {
      package: "acme::shop",
      children: [entity("Order", ["id", ...extraFields]), entity("Customer", ["id"]), requirement(level)],
    },
  }));
}

function project(requirements: unknown, level: number): string {
  const dir = mkdtempSync(join(tmpdir(), "mo-gen-req-settings-"));
  dirs.push(dir);
  mkdirSync(join(dir, "metaobjects"));
  mkdirSync(join(dir, ".metaobjects"));
  writeFileSync(join(dir, ".metaobjects", "config.json"), JSON.stringify({
    schema_version: 1, sources: [], ...(requirements === undefined ? {} : { verify: { requirements } }),
  }));
  writeFileSync(join(dir, "metaobjects.config.ts"), `import { defineConfig } from "@metaobjectsdev/codegen-ts";
export default defineConfig({ outDir: ${JSON.stringify(join(dir, "generated"))}, dialect: "sqlite", generators: ["entity"] });
`);
  writeModel(dir, level);
  return dir;
}

/** Every file below `dir` with its content and its modification time. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!f.isFile()) continue;
    const path = join(f.parentPath, f.name);
    out[path] = `${statSync(path).mtimeMs} ${readFileSync(path, "utf8")}`;
  }
  return out;
}

async function meta(dir: string, ...args: string[]): Promise<{ exit: number; err: string }> {
  const lines: string[] = [];
  const { log, error } = console;
  console.log = () => {};
  console.error = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  try {
    return { exit: await run([...args, "--cwd", dir, "--format", "text"]), err: lines.join("\n") };
  } finally {
    console.log = log;
    console.error = error;
  }
}

describe("meta gen under the requirement settings", () => {
  test("a broken rule stops the run, and every file stays as it was", async () => {
    const dir = project({ levels: "required" }, 1);
    expect((await meta(dir, "gen")).exit).toBe(0);

    writeModel(dir, 2, ["reference"]);
    const before = snapshot(dir);
    for (const args of [["gen"], ["gen", "Customer"], ["gen", "--dry-run"]]) {
      const { exit, err } = await meta(dir, ...args);
      expect(exit).toBe(1);
      expect(err).toContain("ERR_REQUIREMENT_NO_LEVEL_ONE [Shop]: is level 2 and has no parent.");
      expect(err).toContain("requirements: 1 error(s), no file was written.");
      expect(snapshot(dir)).toEqual(before);
    }

    // Nothing is stuck: the repaired model generates, the changed entity included.
    writeModel(dir, 1, ["reference"]);
    expect((await meta(dir, "gen")).exit).toBe(0);
    expect(snapshot(dir)).not.toEqual(before);
  }, TIMEOUT_MS);

  test("a model that only broke a rule is refused too, though there is nothing to render", async () => {
    const dir = project({ levelOne: 1 }, 1);
    expect((await meta(dir, "gen")).exit).toBe(0);
    const config = join(dir, ".metaobjects", "config.json");
    writeFileSync(config, readFileSync(config, "utf8").replace('"levelOne":1', '"levelOne":0'));
    const { exit, err } = await meta(dir, "gen");
    expect(exit).toBe(1);
    expect(err).toContain("ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE");
  }, TIMEOUT_MS);

  test.each([
    ["no setting", undefined],
    ["levels: optional", { levels: "optional" }],
    ["an empty answered list", { answered: [] }],
  ])("%s: the same model generates", async (_name, requirements) => {
    const { exit, err } = await meta(project(requirements, 2), "gen");
    expect(exit).toBe(0);
    expect(err).not.toContain("ERR_REQUIREMENT");
  }, TIMEOUT_MS);

  test("a required test result does not stop gen: no test can have run yet", async () => {
    const dir = project({ levels: "required", verified: "required" }, 1);
    expect((await meta(dir, "gen")).exit).toBe(0);
  }, TIMEOUT_MS);

  test.each([
    ["levels", "yes"], ["levelOne", -1], ["answered", [""]],
  ])("a wrong %s stops both commands and names the key", async (key, value) => {
    const dir = project({ [key]: value }, 1);
    for (const command of ["gen", "verify"]) {
      const { exit, err } = await meta(dir, command);
      expect(exit).not.toBe(0);
      expect(err).toContain(`requirements.${key}`);
    }
  }, TIMEOUT_MS);
});
