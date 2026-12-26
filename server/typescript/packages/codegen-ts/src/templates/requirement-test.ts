// FR-038 §4 — the DEFAULT requirement-test renderer.
//
// "Default" is the operative word: an application owns its testing style, so this
// is what it gets when it registers no renderer of its own. The library supplies
// DATA (statement, counterexample, status, claimed refs); a renderer supplies SYNTAX.
// That separation is what keeps bun / vitest / jest / pytest / JUnit / xUnit from
// each being an upstream change to this package.
//
// The load-bearing rule: an empty generated stub must NOT pass. A `live` entry
// claims the capability works, so an empty green test asserts the opposite of the
// claim — the original defect recreated in a new place.

import {
  REQUIREMENT_STATUSES,
  REQUIREMENT_STATUSES_REQUIRING_LIVE_NODES,
  REQUIREMENT_STATUS_RETIRED,
} from "@metaobjectsdev/metadata";
import { GENERATED_HEADER } from "../constants.js";
import type { RequirementTestArgs, RequirementTestFramework, ResolvedClaim } from "../requirement-walk.js";
import { TsWriter } from "../writer/ts-writer.js";

// Declared with the walk: it is the contract between the walk and ANY renderer, so an
// owned generator reads it from there and not from this module.
export type { RequirementTestArgs };

/**
 * Statuses whose stub is SKIPPED rather than failing.
 *
 * The rule is "does this entry claim the capability works right now?" — only `live`
 * and `partial` do. `planned` is intended-not-built; `retired` is built-then-
 * deliberately-removed. Emitting a failing stub for either reddens an application's
 * suite forever for something nobody intends to build, which is the noise an app
 * silences wholesale — taking the `live` stubs with it.
 *
 * This set is derived from the LOADER's enum, not restated from it. It used to be a
 * literal naming `abandoned` and `superseded`, and when 0.24.0 retired both and
 * 0.24.2 put `retired` in their place, the set was left behind: it skipped two
 * statuses the loader had begun REFUSING and failed on the one that replaced them,
 * so every retired entry emitted a permanently red stub — the exact noise this set
 * exists to prevent. Deriving it means the next status move cannot leave it behind:
 * a status that is neither live nor partial is skipped by construction.
 */
const SKIPPED_STATUSES: ReadonlySet<string> = new Set(
  REQUIREMENT_STATUSES.filter((s) => !REQUIREMENT_STATUSES_REQUIRING_LIVE_NODES.includes(s)),
);

/**
 * Escape an author-supplied value for a double-quoted TS string literal.
 *
 * Unescaped, a quote closes the literal and a newline breaks it — emitting a stub that
 * does not parse, which `meta gen` still reports as written because nothing here
 * compiles it.
 *
 * Applied to EVERY value that reaches a literal, not only the two obviously-prose ones.
 * `@statement` and `@counterexample` are the fields that look dangerous, but the requirement
 * path and the concern land in the same two literals, and escaping only what looks like
 * prose leaves the identical hole open one line down.
 */
function forStringLiteral(s: string): string {
  return s
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, "\\n")
    .replace(/\r/g, "\\r");
}

/**
 * Write an author-supplied value inside a JSDoc block, preserving what was written: one ` * `
 * line per line of the value.
 *
 * A comment-terminator would close the block early and spill the remainder into code. It is
 * separated by a space rather than deleted, so the sentence still reads — and deliberately NOT
 * by a zero-width space, which would keep the text pixel-identical at the cost of putting an
 * invisible character into generated source that nobody can see when debugging it.
 *
 * Every value written into the block goes through this, including the ones whose shape the
 * loader constrains. `@trackedBy` is the one that makes the rule non-optional: it is registered
 * free-form ON PURPOSE — `verify` never resolves it, because which sprint owns a gap belongs in
 * the tracker — so its contract invites arbitrary text.
 */
function docBlock(w: TsWriter, value: string, first = " * "): void {
  value
    .replace(/\*\//g, "* /")
    .split(/\r\n?|\n/)
    .forEach((line, n) => w.commentLine(n === 0 ? first : " * ", line));
}

function writeClaims(w: TsWriter, targets: readonly ResolvedClaim[]): void {
  if (targets.length === 0) {
    w.commentLine(" *   (none — this requirement names no model nodes)");
    return;
  }
  for (const t of targets) docBlock(w, `${t.ref}  (${t.concern})`, " *   - ");
}

function writeGap(w: TsWriter, a: RequirementTestArgs): void {
  const tracked = a.trackedBy ?? [];
  if (a.disposition === undefined && tracked.length === 0) return;
  const decided = a.disposition ?? "undecided";
  const refs = tracked.length > 0 ? ` — ${tracked.join(", ")}` : "";
  w.commentLine(" *");
  docBlock(w, `Known gap: ${decided}${refs}`);
}

/**
 * The import line per test runner. Bun and vitest share `test.skip` and `expect.unreachable`;
 * jest's stub throws instead, so it imports only `test`.
 */
const TEST_IMPORT: Readonly<Record<RequirementTestFramework, string>> = {
  bun: 'import { test, expect } from "bun:test";',
  vitest: 'import { test, expect } from "vitest";',
  jest: 'import { test } from "@jest/globals";',
};

export function renderRequirementTest(a: RequirementTestArgs): string {
  const skipped = a.view.status !== undefined && SKIPPED_STATUSES.has(a.view.status);
  const runner = skipped ? "test.skip" : "test";
  // The test NAME is the full requirement-test identity (`<package>::<path> [<unit>]`, or
  // `<path> [<unit>]` when unpackaged), pinned across ports by
  // `fixtures/requirement-test-identity-conformance/`. `meta verify --requirement-results`
  // joins JUnit XML testcase names against this exact identity.
  const testName = forStringLiteral(a.id);

  const w = new TsWriter();
  // The header states the CONDITION on the survival promise, not just the promise.
  // It used to say the body "survives regeneration" flat, which is true of the body and
  // false of the run: a stub is worthless until hand-edited, and the moment it is edited
  // and pushed, every clone that did not generate it refuses the file and exits 1 —
  // demonstrable by deleting the gitignored `.gen-state` bodies and re-running. Stating
  // the machine-local half here is what keeps a reader from reading a red CI run as a
  // broken promise. The remedy itself lives on the refusal, not in every stub.
  w.line(`// ${GENERATED_HEADER}.`);
  w.line("// The test IDENTITY is generated from the requirement; the BODY below is yours.");
  w.line("// Do not rename the test — the name is the link.");
  w.line("// Your body is never overwritten: MERGED where .metaobjects/.gen-state/ holds this");
  w.line("// file's snapshot body, REFUSED (run exits 1, body kept) where it does not. Those");
  w.line("// bodies are gitignored, so a fresh clone or CI is always the second case — see");
  w.line("// docs/features/own-your-codegen.md for the recovery.");
  w.line(TEST_IMPORT[a.framework ?? "bun"]);
  w.blank();
  w.line("/**");
  docBlock(w, a.statement);
  w.commentLine(" *");
  docBlock(w, `Counterexample: ${a.counterexample}`);
  writeGap(w, a);
  w.commentLine(" *");
  w.commentLine(" * Claims:");
  writeClaims(w, a.targets);
  w.commentLine(" */");
  w.block(`${runner}("${testName}", () => {`, () => {
    // A `live` or `partial` stub asserts FAILURE until someone writes the real
    // assertion over it. `expect.unreachable` names the requirement in the failure
    // message, so a red run says which claim is unproven rather than just "failed".
    // The two skipped statuses mean OPPOSITE things, so they must not share a body.
    // `planned` is intended-not-built and the instruction is to write the assertion when
    // it becomes live. `retired` is built-then-deliberately-removed, and telling a reader
    // to write it "when this becomes live" instructs them to revive the capability —
    // inverting the one guardrail 0.24.2 restored `retired` for. The repo's own harness
    // generator already branches here; the shipped renderer now does too.
    if (!skipped) {
      // Jest has no `expect.unreachable`; a thrown error fails the test the same way.
      w.block(a.framework === "jest" ? "throw new Error(" : "expect.unreachable(", () => {
        w.line(`"unimplemented requirement stub: ${testName} — " +`);
        w.line(`"replace this with an assertion that fails when: ${forStringLiteral(a.counterexample)}",`);
      }, ");");
    } else if (a.view.status === REQUIREMENT_STATUS_RETIRED) {
      w.line("// Retired: this capability was deliberately removed and must not be rebuilt.");
      w.line("// If you assert anything here, assert that it STAYS removed.");
    } else {
      w.line("// Intended, not built. Write the assertion when this becomes live.");
    }
  }, "});");
  return w.toString();
}
