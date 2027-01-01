// The proof line a shared test case leaves when it passed (ADR-0078). scripts/port-answers.mjs
// reads the lines: a language's answer for a feature comes from its own test run, never from a
// person. Call this AFTER the case's last assertion, and never for a case that was skipped or is
// on a list of known failures.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

/** The folder the lines go to. Unset, as in a hand-run test, nothing is written. */
export const PROOF_DIR_VARIABLE = "MO_CI_PROOF_DIR";
const LANGUAGE = "typescript";

/** @param sharedCase its path under `fixtures/` without the extension, such as `render-conformance/loop` */
export function proveCase(sharedCase: string): void {
  const dir = process.env[PROOF_DIR_VARIABLE];
  if (dir === undefined || dir === "") return;
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, `${LANGUAGE}.tsv`), `${LANGUAGE}\t${sharedCase}\n`);
}

const FIXTURES = "/fixtures/";

/** The same for a case known by its file or folder on disk, such as a loaded scenario. */
export function proveFile(file: string): void {
  const path = file.split("\\").join("/");
  proveCase(path.slice(path.lastIndexOf(FIXTURES) + FIXTURES.length).replace(/\.(json|ya?ml)$/, ""));
}

/**
 * For one case that several tests assert together: each calls the returned function last, and the
 * line is written once all of them have.
 */
export function proveTogether(sharedCase: string, tests: number): () => void {
  let passed = 0;
  return () => {
    passed += 1;
    if (passed === tests) proveCase(sharedCase);
  };
}
