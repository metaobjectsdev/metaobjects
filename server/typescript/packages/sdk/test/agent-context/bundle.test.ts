import { test, expect, describe } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";

const pkgDir = join(import.meta.dir, "../..");
const bundled = join(pkgDir, "agent-context");
// test/agent-context → sdk → packages → typescript → server → repo root
const source = join(pkgDir, "../../../..", "agent-context");
// What an install never reads: the skill eval harness, and the two inputs of the repo-only
// shared-content build. Written out here, apart from the script, so a wrong edit to the script's
// list fails this test instead of being accepted by it.
const EXPECTED_EXCLUDED = ["evals", "shared/capabilities.yaml", "shared/claim-allowlist.yaml"];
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

  test("package.json files excludes repo-only agent-context build and lint modules", () => {
    const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as { files?: string[] };
    const files = new Set(pkg.files ?? []);
    for (const mod of ["claim-lint", "capabilities", "ledger-link"]) {
      expect(files.has(`!src/agent-context/${mod}.ts`), `missing !src/agent-context/${mod}.ts`).toBe(true);
      expect(files.has(`!dist/agent-context/${mod}.*`), `missing !dist/agent-context/${mod}.*`).toBe(true);
    }
  });
});
