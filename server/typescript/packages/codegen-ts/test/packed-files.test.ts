import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const packagesDir = join(import.meta.dir, "..", "..");

// The real packer, over the package's `files` list and a stand-in tree, so no build is needed.
function packedFiles(pkg: string, tree: string[]): string[] {
  const { name, version, files } = JSON.parse(readFileSync(join(packagesDir, pkg, "package.json"), "utf8")) as Record<string, unknown>;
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

describe.each(["codegen-ts", "codegen-ts-react", "codegen-ts-tanstack", "cli", "metadata", "runtime-ts", "sdk"])("the published %s package", (pkg) => {
  test("leaves out JavaScript source maps, stale ones from an earlier build included", () => {
    const kept = ["dist/index.js", "dist/index.d.ts", "dist/index.d.ts.map", "dist/generators/index.js", "src/index.ts"];
    const maps = ["dist/index.js.map", "dist/generators/index.js.map"];
    expect(packedFiles(pkg, [...kept, ...maps])).toEqual([...kept, "package.json"].sort());
  });
});

test("the published metadata package leaves out the vocabulary coverage report, which only this repository's tests read", () => {
  const report = ["src/registry-coverage.ts", "dist/registry-coverage.js", "dist/registry-coverage.d.ts", "dist/registry-coverage.d.ts.map"];
  expect(packedFiles("metadata", ["src/index.ts", ...report])).toEqual(["package.json", "src/index.ts"]);
});
