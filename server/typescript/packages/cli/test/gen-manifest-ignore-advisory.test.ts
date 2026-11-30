// The first `meta gen` over a 1.2-shaped tree migrates the hash manifest and, in the same run, rewrites
// `.metaobjects/.gitignore` to un-ignore `.gen-state/.hashes/`. The advisory "the manifest is git-ignored"
// used to be asked BEFORE that rewrite, so the run reported a rule it had just removed and the next run
// was silent. It is now asked after the run's own writes. Real git repositories, because the verdict
// is git's, not ours.
import { describe, test, expect, beforeEach, afterEach, spyOn } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { run } from "../src/index.js";
import { log } from "../src/lib/log.js";

let root: string;
let warned: string[];
let origLog: typeof console.log;
let origErr: typeof console.error;
const spies: Array<{ mockRestore(): void }> = [];

beforeEach(() => {
  warned = [];
  origLog = console.log;
  origErr = console.error;
  console.log = () => {};
  console.error = () => {};
  spies.push(spyOn(log, "warn").mockImplementation((m: string) => { warned.push(m); }));
  root = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "gen-ignore-advisory-"));
});
afterEach(() => {
  console.log = origLog;
  console.error = origErr;
  for (const s of spies.splice(0)) s.mockRestore();
  rmSync(root, { recursive: true, force: true });
});

/** A 1.2-shaped project: legacy `.hashes.json`, plus a leftover `.hashes/` (which the old rule ignores). */
function setup(ignoreFile: { rel: string; body: string }): void {
  spawnSync("git", ["-C", root, "init", "-q"], { encoding: "utf-8" });
  mkdirSync(join(root, "metaobjects"), { recursive: true });
  writeFileSync(join(root, "metaobjects", "meta.app.json"), JSON.stringify({
    "metadata.root": { package: "app", children: [
      { "object.entity": { name: "Note", children: [
        { "source.rdb": { "@table": "notes" } }, { "field.long": { name: "id" } },
        { "identity.primary": { "@fields": "id" } } ] } },
    ] },
  }), "utf8");
  mkdirSync(join(root, ".metaobjects", ".gen-state", ".hashes"), { recursive: true });
  writeFileSync(join(root, ".metaobjects", "config.json"), JSON.stringify({ schema_version: 1, sources: [] }), "utf8");
  writeFileSync(join(root, ".metaobjects", ".gen-state", ".hashes.json"), "{}\n");
  writeFileSync(join(root, ".metaobjects", ".gen-state", ".hashes", ".root.json"), "{}\n");
  writeFileSync(join(root, ignoreFile.rel), ignoreFile.body);
  writeFileSync(join(root, "metaobjects.config.ts"), `
import { defineConfig } from "@metaobjectsdev/codegen-ts";
export default defineConfig({
  outDir: ${JSON.stringify(join(root, "generated"))},
  dialect: "postgres",
  extStyle: "none",
  generators: [{ name: "one", generate: () => [{ path: "Note.ts", content: "export const N = 1;\\n" }] }],
});
`);
}

const manifestWarnings = (): string[] => warned.filter((w) => w.includes("is git-ignored"));

describe("meta gen: the manifest-ignored advisory reflects the state after the run's own rewrite", () => {
  test("a 1.2 .metaobjects/.gitignore is fixed by the run, and the run does not warn about it", async () => {
    setup({ rel: ".metaobjects/.gitignore", body: ".gen-state/*\n!.gen-state/.hashes.json\n" });
    await run(["gen", "--cwd", root]);
    expect(readFileSync(join(root, ".metaobjects", ".gitignore"), "utf8")).toContain("!.gen-state/.hashes/");
    expect(existsSync(join(root, ".metaobjects", ".gen-state", ".hashes.json"))).toBe(false);
    expect(manifestWarnings()).toEqual([]);
  });

  test("a rule the run does not rewrite (root .gitignore) still warns", async () => {
    setup({ rel: ".gitignore", body: ".metaobjects/.gen-state/\n" });
    await run(["gen", "--cwd", root]);
    expect(manifestWarnings()).toHaveLength(1);
    expect(manifestWarnings()[0]).toContain(".gitignore:1");
  });
});

