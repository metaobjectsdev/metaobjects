import { test, expect, describe } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";

const pkgDir = join(import.meta.dir, "../..");
const bundled = join(pkgDir, "agent-context");
// test/agent-context → sdk → packages → typescript → server → repo root
const source = join(pkgDir, "../../../..", "agent-context");
// What an install never reads: the skill eval harness, and the three inputs of the repo-only
// shared-content build. Written out here, apart from the script, so a wrong edit to the script's
// list fails this test instead of being accepted by it.
const EXPECTED_EXCLUDED = ["evals", "shared/capabilities.yaml", "shared/claim-allowlist.yaml", "shared/guidance-allowlist.yaml", "shared/generated/port-answers.json"];
// What an install does read (`meta init` and the assembler), so the bundle must ship it.
const INSTALL_READS = [
  "shared/generated/capabilities.json",
  "shared/requirements-rules.md",
  "skills/metaobjects-authoring/SKILL.md",
];
const { BUNDLE_EXCLUDED } = (await import(pathToFileURL(join(pkgDir, "scripts", "bundle-agent-context.mjs")).href)) as {
  BUNDLE_EXCLUDED: string[];
};

function filesUnder(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(relative(root, full));
    }
  };
  walk(root);
  return out.sort();
}

// The real packer, over this package's `files` list and a stand-in tree, so no build is needed.
function packedFiles(tree: string[]): string[] {
  const { name, version, files } = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as Record<string, unknown>;
  const dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "mo-pack-"));
  try {
    for (const file of tree) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), file);
    }
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version, files }));
    const out = execFileSync(process.execPath, ["pm", "pack", "--dry-run"], { cwd: dir, encoding: "utf8" });
    return [...out.matchAll(/^packed \S+ (.+)$/gm)].map((m) => m[1]!).sort();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("bundled agent-context content", () => {
  test("the bundle script copies the content into the package", () => {
    expect(existsSync(join(bundled, "skills", "metaobjects-authoring", "SKILL.md"))).toBe(true);
  });

  // The bundle is gitignored, and `resolveAgentContextRoot()` finds it BEFORE the monorepo
  // source. So a bundle left over from an earlier build is what `meta init`, the shipped-tree
  // build and the conformance regen all read, with no signal that it is stale: an edited
  // skill would regenerate fixtures from the old text. Existence is not enough.
  // The bundle is what the npm package ships, so it leaves out what an install never reads:
  // BUNDLE_EXCLUDED, in the bundle script, names each path and why.
  test("the bundle is byte-identical to the monorepo agent-context/, without the excluded paths", () => {
    const hint = "stale bundle: run `bun run --filter '@metaobjectsdev/sdk' bundle-agent-context`";
    const excluded = (rel: string): boolean => {
      const posix = rel.split(sep).join("/");
      return EXPECTED_EXCLUDED.some((p) => posix === p || posix.startsWith(`${p}/`));
    };
    expect(BUNDLE_EXCLUDED).toEqual(EXPECTED_EXCLUDED);
    for (const p of EXPECTED_EXCLUDED) expect(existsSync(join(source, p)), `${p} no longer exists`).toBe(true);
    const want = filesUnder(source).filter((rel) => !excluded(rel));
    expect(want.length).toBeLessThan(filesUnder(source).length);
    expect(filesUnder(bundled), hint).toEqual(want);
    for (const p of INSTALL_READS) expect(existsSync(join(bundled, p)), `${p} missing from the bundle`).toBe(true);
    const differing = want.filter(
      (rel) => !readFileSync(join(source, rel)).equals(readFileSync(join(bundled, rel))),
    );
    expect(differing, hint).toEqual([]);
  });

  test("the package leaves out the repo-only agent-context modules", () => {
    const built = (mod: string): string[] => [
      `src/agent-context/${mod}.ts`,
      ...["js", "js.map", "d.ts", "d.ts.map"].map((ext) => `dist/agent-context/${mod}.${ext}`),
    ];
    const kept = built("joined-capabilities");
    const repoOnly = ["claim-lint", "capabilities", "ledger-link", "guidance-integrity"].flatMap(built);
    expect(packedFiles([...kept, ...repoOnly])).toEqual(
      [...kept.filter((f) => !f.endsWith(".js.map")), "package.json"].sort(),
    );
  });
});
