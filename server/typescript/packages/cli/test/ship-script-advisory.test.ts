/** `package.json` scripts that ship without `meta verify`, or regenerate before it. */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { verifyCommand } from "../src/commands/verify.js";
import { scanShipScripts } from "../src/lib/ship-script-advisory.js";

const SCRATCH = process.env.DEV_SCRATCH ?? tmpdir();
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function project(scripts: Record<string, string>, files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(SCRATCH, "ship-script-"));
  dirs.push(root);
  const all = { "package.json": JSON.stringify({ name: "app", scripts }, null, 2), ...files };
  for (const [rel, body] of Object.entries(all)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body, "utf8");
  }
  return root;
}
const found = (scripts: Record<string, string>, files?: Record<string, string>): string[] =>
  scanShipScripts(project(scripts, files)).map((r) => `${r.rule}:${r.construct}`);

describe("ship-without-verify", () => {
  test("a deploy, release or publish script with no verify in its chain", () => {
    expect(found({ deploy: "vite build && wrangler deploy" })).toEqual(["ship-without-verify:deploy"]);
    expect(found({ "deploy:prod": "wrangler deploy", release: "npm publish" }))
      .toEqual(["ship-without-verify:deploy:prod", "ship-without-verify:release"]);
    expect(found({ build: "vite build", deploy: "npm run build && wrangler deploy" })).toEqual(["ship-without-verify:deploy"]);
    expect(found({ deploy: "bash scripts/deploy.sh" }, { "scripts/deploy.sh": "# run meta verify first\nwrangler deploy\n" }))
      .toEqual(["ship-without-verify:deploy"]);
  });

  test("the finding names the line of the script", () => {
    const [row] = scanShipScripts(project({ build: "vite build", deploy: "wrangler deploy" }));
    expect(row).toMatchObject({ file: "package.json", line: 5, construct: "deploy" });
    expect(row!.message).toStartWith(`package.json:5 — script "deploy" ships without running \`meta verify\``);
  });

  test("silent when the chain runs verify, directly or not", () => {
    expect(found({ deploy: "meta verify && wrangler deploy" })).toEqual([]);
    expect(found({ deploy: "npx meta verify --codegen --templates && wrangler deploy" })).toEqual([]);
    expect(found({ deploy: "bunx --bun meta --cwd . verify && wrangler deploy" })).toEqual([]);
    expect(found({ predeploy: "meta verify", deploy: "wrangler deploy" })).toEqual([]);
    expect(found({ check: "meta verify && tsc", deploy: "pnpm check && wrangler deploy" })).toEqual([]);
    expect(found({ "check:meta": "meta verify", check: "run-s check:meta lint", deploy: "yarn run check && x" })).toEqual([]);
    expect(found({ deploy: "bash scripts/deploy.sh" }, { "scripts/deploy.sh": "set -e\nnpx meta verify\nwrangler deploy\n" })).toEqual([]);
    expect(found({ deploy: "dotnet meta verify && ./ship" })).toEqual([]);
  });

  test("package-manager flags do not hide the script a command runs", () => {
    for (const call of [
      "npm run --silent check", "npm -s run check", "npm run --if-present check",
      "npm run --loglevel=silent check", "pnpm --silent check", "bun --bun run check",
    ]) {
      expect(found({ check: "meta verify", deploy: `${call} && wrangler deploy` })).toEqual([]);
    }
    expect(found({ gen: "meta gen", check: "npm run --silent gen && meta verify" })).toEqual(["gen-before-verify:check"]);
  });

  test("silent on what it cannot follow, and on scripts that ship nothing", () => {
    expect(found({ deploy: "turbo run deploy" })).toEqual([]);
    expect(found({ deploy: "pnpm --filter web deploy" })).toEqual([]);
    expect(found({ deploy: "bash scripts/missing.sh" })).toEqual([]);
    expect(found({ "release:notes": "changelog", "publish:check": "x", "docs:deploy": "x", undeploy: "x" })).toEqual([]);
    expect(found({ build: "vite build" })).toEqual([]);
  });

  test("a script that runs itself, or two that run each other, end the walk", () => {
    expect(found({ deploy: "npm run a", a: "npm run b", b: "npm run a && npm run deploy" })).toEqual(["ship-without-verify:deploy"]);
  });

  test("no package.json, or one that does not parse, is silent", () => {
    expect(scanShipScripts(join(SCRATCH, "no-such-directory"))).toEqual([]);
    expect(scanShipScripts(project({}, { "package.json": "{" }))).toEqual([]);
  });
});

describe("gen-before-verify", () => {
  test("a chain that regenerates first, reported where the order is written", () => {
    expect(found({ check: "meta gen && meta verify --codegen" })).toEqual(["gen-before-verify:check"]);
    expect(found({ check: "meta gen && meta verify" })).toEqual(["gen-before-verify:check"]);
    expect(found({ gen: "meta gen", check: "npm run gen && meta verify", ci: "npm run check && tsc" }))
      .toEqual(["gen-before-verify:check"]);
    expect(found({ pretest: "meta gen", test: "meta verify --codegen && bun test" })).toEqual(["gen-before-verify:test"]);
  });

  test("silent when verify judges the committed code, or judges something else", () => {
    expect(found({ check: "meta verify --codegen && meta gen" })).toEqual([]);
    expect(found({ check: "meta verify && meta gen && meta verify" })).toEqual([]);
    expect(found({ check: "meta gen --dry-run && meta verify" })).toEqual([]);
    expect(found({ check: "meta gen && meta verify --db $DATABASE_URL" })).toEqual([]);
    expect(found({ gen: "meta gen", verify: "meta verify" })).toEqual([]);
  });
});

test("meta verify reports both and still exits 0; a decline with a reason removes one", async () => {
  const model = JSON.stringify({ "metadata.root": { package: "acme", children: [
    { "object.value": { name: "Note", children: [{ "field.string": { name: "text" } }] } },
  ] } });
  const config = (ignore: string): string => `import { defineConfig } from "@metaobjectsdev/codegen-ts";
export default defineConfig({ outDir: "gen", dialect: "sqlite", generators: [], verify: { antiPatternIgnore: [${ignore}] } });
`;
  const run = async (ignore: string): Promise<{ code: number; out: string }> => {
    const root = project(
      { check: "meta gen && meta verify", deploy: "wrangler deploy" },
      { "metaobjects/meta.acme.json": model, "metaobjects.config.ts": config(ignore) },
    );
    const lines: string[] = [];
    const [log, err] = [console.log, console.error];
    console.log = console.error = (...a: unknown[]): void => { lines.push(a.map(String).join(" ")); };
    try {
      return { code: await verifyCommand(["--templates"], root), out: lines.join("\n") };
    } finally {
      [console.log, console.error] = [log, err];
    }
  };
  const both = await run("");
  expect(both.code).toBe(0);
  expect(both.out).toContain(`script "deploy" ships without running`);
  expect(both.out).toContain(`script "check" runs \`meta gen\` before`);
  const declined = await run(`{ rule: "ship-without-verify", reason: "CI blocks the deploy job" }`);
  expect(declined.code).toBe(0);
  expect(declined.out).not.toContain(`script "deploy" ships`);
  expect(declined.out).toContain(`script "check" runs`);
});
