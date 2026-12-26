// Gate — MetaObjects' own requirements ledger loads, verifies, and says exactly
// what we expect it to say.
//
// WHY THIS PINS WARNINGS RATHER THAN JUST CHECKING THE EXIT CODE.
// `meta verify` exits 0 on warnings, so an exit-code-only gate would pass on a
// ledger that had quietly started emitting a hundred new ones. This ledger also
// emits a KNOWN warning by construction: it omits `implementedBy` on every node
// (its subject is a solution, not a domain model, and this repo declares no
// object.entity at all), so WARN_REQUIREMENT_NOTHING_IMPLEMENTS fires on every
// live functional node — the rule is `!architectural && live &&
// !subtreeClaimsAnything(req)`. Pinning the SET of codes turns that from noise
// into a fact under test: a new code, or the known one disappearing, both fail.
//
// WHY THE TOTAL IS PINNED TOO, AND WHY THIS GATE NO LONGER SCRAPES TEXT.
// This check used to read `meta verify`'s HUMAN output and reconstruct the total
// as "codes printed + the N in each '…and N more.' line", because the text
// output caps each section at 20 warnings. That left exactly one shape blind: a
// new code REPLACING an existing one one-for-one past position 20, leaving the
// total unchanged. The header said so, and said closing it "needs a
// machine-readable verify output, which is a product change".
//
// That product change shipped: `meta verify --format json` emits every gate's
// verdict and every requirement diagnostic UNCAPPED. So the gate reads the
// payload, and the blind spot is gone — the diagnostic SET is compared, not a
// sample of it, and the total is counted rather than reconstructed.
import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { REPO_ROOT } from "./lib/requirement-vocabulary.js";

/** The diagnostic codes this ledger is expected to emit, and why. */
const EXPECTED_WARNING = "WARN_REQUIREMENT_NOTHING_IMPLEMENTS";
const EXPECTED_UNVERIFIED_WARNING = "WARN_REQUIREMENT_LIVE_NOT_VERIFIED";

/** One per LIVE FUNCTIONAL node. Deliberately a pin rather than a derivation:
 *  the summary line reports functional-vs-architectural and live-vs-retired but
 *  never crosses them, and deriving it by re-reading the ledger here would be a
 *  second parser of the thing under test. Update it when the ledger grows, in
 *  the same commit — a count that moves without anyone noticing is the failure
 *  this pin exists to prevent. Retired, planned and architectural nodes do not
 *  contribute.
 *
 *  Overridable by `--expect-warnings=<n>` for ONE caller — the self-test, which
 *  drives this gate against throwaway ledgers of a few nodes. CI invokes the gate
 *  bare, so the pin is what runs against the real ledger.
 *
 *  A NAMED flag, not a positional one. The sibling gate beside this in the same lane
 *  reads its first POSITIONAL argument as a ledger directory, so
 *  `check-requirements-ledger.ts metaobjects` — the invocation a reader infers from
 *  the neighbour — became `Number("metaobjects")`, i.e. NaN. Every comparison against
 *  NaN is unequal, so the gate failed reporting "expected NaN" and a remedy paragraph
 *  about updating the pin. */
const DEFAULT_EXPECTED_WARNING_COUNT = 246;

interface Flags {
  expectWarnings: number;
  maxUnverified: number | undefined;
  requirementResults: string[];
}

function parseFlags(argv: readonly string[]): Flags {
  let expectWarnings = DEFAULT_EXPECTED_WARNING_COUNT;
  let maxUnverified: number | undefined;
  const requirementResults: string[] = [];
  for (const arg of argv) {
    if (arg.startsWith("--expect-warnings=")) {
      const n = Number(arg.slice("--expect-warnings=".length));
      if (!Number.isInteger(n) || n < 0) {
        console.error(`requirements-ledger: --expect-warnings must be a non-negative integer, got '${arg}'.\n`);
        process.exit(2);
      }
      expectWarnings = n;
    } else if (arg.startsWith("--max-unverified=")) {
      const n = Number(arg.slice("--max-unverified=".length));
      if (!Number.isInteger(n) || n < 0) {
        console.error(`requirements-ledger: --max-unverified must be a non-negative integer, got '${arg}'.\n`);
        process.exit(2);
      }
      maxUnverified = n;
    } else if (arg.startsWith("--requirement-results=")) {
      const file = arg.slice("--requirement-results=".length);
      if (file.length === 0) {
        console.error(`requirements-ledger: --requirement-results requires a file path.\n`);
        process.exit(2);
      }
      requirementResults.push(file);
    } else if (!arg.startsWith("--")) {
      console.error(
        `requirements-ledger: unexpected argument '${arg}'. This gate takes only\n` +
        `--expect-warnings=<n>, --max-unverified=<n>, and --requirement-results=<file>, and does NOT take a ledger directory — that is\n` +
        `check-requirements-vocabulary.ts, which sits beside it in the same lane.\n`,
      );
      process.exit(2);
    } else {
      console.error(`requirements-ledger: unknown flag '${arg}'.\n`);
      process.exit(2);
    }
  }
  return { expectWarnings, maxUnverified, requirementResults };
}

const {
  expectWarnings: EXPECTED_WARNING_COUNT,
  maxUnverified: MAX_UNVERIFIED_COUNT,
  requirementResults: REQUIREMENT_RESULTS,
} = parseFlags(process.argv.slice(2));

// REPO_ROOT (shared with the sibling gates, resolved against THAT FILE rather than the
// working directory) is what makes this safe to resolve here too: the self-test runs
// the gate from a temp directory holding a throwaway ledger, so a cwd-relative path to
// the CLI would resolve to nothing there and every case would "fail" for the wrong
// reason.
const CLI = resolve(REPO_ROOT, "server/typescript/packages/cli/bin/meta.ts");

/** The requirement diagnostics `meta verify --format json` reports. Mirrors the
 *  CLI's `AdvisoryDiagnosticRow`; declared here rather than imported because this
 *  gate consumes the CLI as a PRODUCT — over a process boundary, the same way an
 *  adopter does — and importing its internals would make the gate pass on a shape
 *  no published CLI actually emits. */
interface DiagnosticRow {
  code: string;
  path: string;
  severity: string;
  source: string;
  message: string;
}

function main(): number {
  // --format json, not the human text: the payload carries EVERY diagnostic, so
  // the set under test is the real one rather than the first 20 of each section.
  // stdout goes to a file, not a pipe. Under Bun, once the CLI has touched
  // process.stdout, a large console.log into a pipe whose reader has not caught up
  // is cut at the first 64 KiB when the process exits; the JSON here is ~270 KB, so
  // a slow CI reader saw half a document. A file never pushes back, so the whole
  // payload lands.
  const scratch = mkdtempSync(join(process.env.DEV_SCRATCH || tmpdir(), "requirements-ledger-"));
  const outPath = join(scratch, "verify.json");
  const verifyArgs = [CLI, "verify", "--format", "json", "--cwd", "."];
  // Pass real JUnit XML files when supplied so passing tests lower the unverified count.
  // Only synthesize an empty JUnit XML when the caller explicitly asks for a
  // `--max-unverified=<n>` ceiling without providing real results.
  if (REQUIREMENT_RESULTS.length > 0) {
    for (const file of REQUIREMENT_RESULTS) {
      verifyArgs.push("--requirement-results", file);
    }
  } else if (MAX_UNVERIFIED_COUNT !== undefined) {
    const emptyPath = join(scratch, "empty-results.xml");
    writeFileSync(emptyPath, '<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="ledger-pin"/>\n');
    verifyArgs.push("--requirement-results", emptyPath);
  }
  const outFd = openSync(outPath, "w");
  let stdout: string;
  let run: ReturnType<typeof spawnSync>;
  try {
    run = spawnSync("bun", verifyArgs, {
      encoding: "utf8",
      stdio: ["ignore", outFd, "pipe"],
    });
    closeSync(outFd);
    stdout = readFileSync(outPath, "utf8");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const output = `${stdout}${run.stderr ?? ""}`;

  if (run.status !== 0) {
    console.error("requirements-ledger: `meta verify` exited non-zero.\n");
    console.error(output);
    return 1;
  }

  let payload: { requirements?: { status?: string; rows?: DiagnosticRow[] }; summary?: string };
  try {
    payload = JSON.parse(stdout) as typeof payload;
  } catch {
    // A parse failure means verify put something other than one document on
    // stdout. Reported loudly rather than degraded into a text scrape: a gate
    // that silently falls back to the weaker check is a gate that stops testing
    // what it claims to.
    console.error(
      "requirements-ledger: `meta verify --format json` did not emit parseable JSON on stdout.\n",
    );
    console.error(output);
    return 1;
  }

  const section = payload.requirements;
  if (section?.status !== "ran" || section.rows === undefined) {
    console.error(
      `requirements-ledger: the payload's requirements section did not run ` +
      `(status '${section?.status ?? "absent"}') — did the ledger load at all?\n`,
    );
    console.error(output);
    return 1;
  }
  const rows = section.rows;

  const errors = rows.filter((r) => r.severity === "error");
  if (errors.length > 0) {
    const codes = [...new Set(errors.map((e) => e.code))];
    console.error(`requirements-ledger: ${errors.length} error(s): ${codes.join(", ")}\n`);
    console.error(output);
    return 1;
  }

  const warnings = rows.filter((r) => r.severity === "warn");
  const checkingResults = REQUIREMENT_RESULTS.length > 0 || MAX_UNVERIFIED_COUNT !== undefined;
  const unexpected = [
    ...new Set(
      warnings
        .map((w) => w.code)
        .filter((c) => c !== EXPECTED_WARNING && (!checkingResults || c !== EXPECTED_UNVERIFIED_WARNING)),
    ),
  ];
  if (unexpected.length > 0) {
    console.error(
      `requirements-ledger: unexpected diagnostic code(s): ${unexpected.join(", ")}.\n` +
      `Only ${checkingResults ? `${EXPECTED_WARNING} and ${EXPECTED_UNVERIFIED_WARNING} are` : `${EXPECTED_WARNING} is`} expected. If a new code is correct, decide deliberately\n` +
      `and add it here with a reason — do not widen this check to make a run pass.\n`,
    );
    console.error(output);
    return 1;
  }

  // The summary line still comes from the human narration (stderr in a structured
  // run) — it is a sentence for a person, and the payload carries the same counts
  // as fields for everything this gate actually decides on.
  const summary = output.split("\n").find((l) => l.includes("meta verify — requirements:"));
  if (summary === undefined) {
    console.error("requirements-ledger: no requirements summary line — did the ledger load at all?\n");
    console.error(output);
    return 1;
  }

  // Counted, not reconstructed: the payload is uncapped.
  const total = warnings.filter((w) => w.code === EXPECTED_WARNING).length;
  if (total !== EXPECTED_WARNING_COUNT) {
    console.error(
      `requirements-ledger: ${total} warning(s), expected ${EXPECTED_WARNING_COUNT}.\n` +
      `One per live functional node. If the ledger grew, update EXPECTED_WARNING_COUNT\n` +
      `in the same commit; if it did not, something new is being reported.\n`,
    );
    console.error(output);
    return 1;
  }

  const unverified = warnings.filter((w) => w.code === EXPECTED_UNVERIFIED_WARNING).length;
  if (MAX_UNVERIFIED_COUNT !== undefined && unverified > MAX_UNVERIFIED_COUNT) {
    console.error(
      `requirements-ledger: ${unverified} unverified live promise(s) (${EXPECTED_UNVERIFIED_WARNING}), ` +
      `exceeding the ceiling of ${MAX_UNVERIFIED_COUNT}.\n` +
      `This count may only fall — bind a passing test rather than raising the ceiling.\n`,
    );
    console.error(output);
    return 1;
  }

  // The narration reaches stderr with the CLI's own `meta: ` prefix in a structured
  // run; strip it so this gate's OK line reads as one sentence.
  console.log(`requirements-ledger: OK — ${summary.trim().replace(/^meta: /, "")}`);
  console.log(`requirements-ledger: ${total} × ${EXPECTED_WARNING} (expected; implementedBy is omitted by design)`);
  if (checkingResults) {
    const cap = MAX_UNVERIFIED_COUNT !== undefined ? `/${MAX_UNVERIFIED_COUNT}` : "";
    console.log(`requirements-ledger: ${unverified}${cap} × ${EXPECTED_UNVERIFIED_WARNING}`);
  }
  return 0;
}

process.exit(main());
