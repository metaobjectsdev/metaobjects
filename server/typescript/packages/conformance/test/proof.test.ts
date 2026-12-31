import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROOF_DIR_VARIABLE, proveCase, proveFile, proveTogether } from "../src/proof.js";

const before = process.env[PROOF_DIR_VARIABLE];
afterEach(() => {
  if (before === undefined) delete process.env[PROOF_DIR_VARIABLE];
  else process.env[PROOF_DIR_VARIABLE] = before;
});

test("a passed case leaves one line, and nothing is written when no folder is set", () => {
  const dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "proof-"));
  try {
    process.env[PROOF_DIR_VARIABLE] = join(dir, "made");
    proveCase("render-conformance/loop");
    delete process.env[PROOF_DIR_VARIABLE];
    proveCase("render-conformance/never");
    expect(readFileSync(join(dir, "made", "typescript.tsv"), "utf8")).toBe("typescript\trender-conformance/loop\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a file on disk names its case, and tests that share a case leave one line when all have passed", () => {
  const dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "proof-"));
  try {
    process.env[PROOF_DIR_VARIABLE] = dir;
    proveFile("/repo/fixtures/persistence-conformance/queries/list.yaml");
    const passed = proveTogether("object-model-conformance/meta", 2);
    passed();
    expect(readFileSync(join(dir, "typescript.tsv"), "utf8")).toBe("typescript\tpersistence-conformance/queries/list\n");
    passed();
    expect(readFileSync(join(dir, "typescript.tsv"), "utf8")).toEndWith("typescript\tobject-model-conformance/meta\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
