// The generated Hono app on Hono 5. The suites below generate it, start it and send it requests
// on version 4; this runs them again on 5 (see runtime-ts/test/hono5-preload.ts). The time limit
// is the one scripts/ci-local.sh gives this package: a child run does not inherit it.
import { expect, test } from "bun:test";
import { join } from "node:path";

const PACKAGE_DIR = join(import.meta.dir, "..");
const SUITES = ["wire-format-e2e", "flattened-storage-e2e", "request-key-filters-e2e"];

test("generated Hono routes answer the same on Hono 5", () => {
  const run = Bun.spawnSync(
    [process.execPath, "test", "--timeout", "30000", "--preload", "../runtime-ts/test/hono5-preload.ts", ...SUITES.map((s) => `./test/${s}.test.ts`)],
    { cwd: PACKAGE_DIR, stdout: "pipe", stderr: "pipe" },
  );
  expect(run.exitCode, run.stderr.toString().slice(-4000)).toBe(0);
}, 120_000);
