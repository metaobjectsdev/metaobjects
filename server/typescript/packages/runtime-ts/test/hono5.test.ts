// `hono` is a peer with two supported majors. The suites here run on 4 by default; this runs
// every one that builds a Hono app again on 5. Types are covered by `tsconfig.hono5.json`,
// which the `typecheck` script compiles. The time limit is the one scripts/ci-local.sh gives this
// package: a child run does not inherit it.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const PACKAGE_DIR = join(import.meta.dir, "..");

test("every Hono suite passes on Hono 5", () => {
  const suites = [...new Bun.Glob("test/**/*.test.ts").scanSync(PACKAGE_DIR)]
    // An import line, so this file, which only names the pattern, is not one of its own suites.
    .filter((f) => /^import .* from "hono";$/m.test(readFileSync(join(PACKAGE_DIR, f), "utf8")));
  expect(suites.length).toBeGreaterThan(20);
  const run = Bun.spawnSync(
    [process.execPath, "test", "--timeout", "30000", "--preload", "./test/hono5-preload.ts", ...suites.map((f) => `./${f}`)],
    { cwd: PACKAGE_DIR, stdout: "pipe", stderr: "pipe" },
  );
  expect(run.exitCode, run.stderr.toString().slice(-4000)).toBe(0);
}, 120_000);
