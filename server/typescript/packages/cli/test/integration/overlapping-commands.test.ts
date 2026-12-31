/**
 * `meta gen` and `meta verify` at the same time in one project. Each writes a temporary copy of
 * the config beside it and loads that; a command that starts must not delete another's copy.
 *
 * The moment between the write and the load is short, so each command here is held in it until
 * a later command has started and swept (`support/hold-config-temp.mjs`). No load, no luck.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ensureFreshDist, META_BIN } from "./support/built-cli.js";

const WORKSPACE_TMP = resolve(import.meta.dirname, "../fixtures/__tmp__");
const HOLD = resolve(import.meta.dirname, "support/hold-config-temp.mjs");
const COMMANDS = [["gen"], ["verify", "--codegen"], ["gen"], ["verify", "--codegen"]];

let root = "";
beforeAll(() => {
  ensureFreshDist();
  mkdirSync(WORKSPACE_TMP, { recursive: true });
  root = mkdtempSync(join(WORKSPACE_TMP, "overlap-"));
}, 180_000);
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

async function meta(args: string[], env: Record<string, string> = {}): Promise<{ exit: number; output: string }> {
  const p = Bun.spawn(["node", "--import", HOLD, META_BIN, ...args], {
    cwd: root, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe",
  });
  const [out, err, exit] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { exit, output: `${out}\n${err}` };
}

test("overlapping gen and verify runs all pass", async () => {
  mkdirSync(join(root, "metaobjects"));
  writeFileSync(join(root, "metaobjects", "meta.tags.json"), JSON.stringify({
    "metadata.root": { package: "depot", children: [{
      "object.value": { name: "Tag", children: [{ "field.string": { name: "label" } }] },
    }] },
  }));
  writeFileSync(join(root, "metaobjects.config.ts"), `import { defineConfig } from "@metaobjectsdev/codegen-ts";
export default defineConfig({ outDir: "src/generated", extStyle: "none", generators: ["entity"] });
`);
  const first = await meta(["gen"]);
  expect(first.exit, first.output).toBe(0);

  const gate = join(root, "gate");
  mkdirSync(gate);
  const runs = await Promise.all(COMMANDS.map((args) =>
    meta(args, { HOLD_DIR: gate, HOLD_COUNT: String(COMMANDS.length) })));
  for (const [i, r] of runs.entries()) expect(r.exit, `${COMMANDS[i]!.join(" ")}\n${r.output}`).toBe(0);
  expect(readdirSync(root).filter((f) => f.includes("config-proc"))).toEqual([]);
}, 120_000);
