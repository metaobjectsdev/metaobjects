// REFERENCE TEMPLATE — copy this into your repo (e.g. codegen/generators/requirement-tests.ts) and own it.
// Then import it LOCALLY in metaobjects.config.ts:
//   import { requirementTests } from "./codegen/generators/requirement-tests.js";
//
// RUNTIME: this file executes under whatever runs `meta gen`, and the published CLI's
// shebang is `#!/usr/bin/env node` — so it runs under NODE even in a Bun project. Do not
// reach for `Bun.*` globals here; they are undefined and take the whole run down with
// `Bun is not defined`. Use `node:` builtins instead.
// targets:       the project's test runner: bun:test, vitest or jest, read from its
//                package.json (vitest, else jest, else bun) or set with `framework`. Each
//                emitted stub imports from that runner and nothing from MetaObjects. For
//                node:test or another runner, change `TEST_IMPORT` and the failing call in
//                `renderRequirementTest` below.
// use-when:      the model declares `requirement.*` nodes and you want one test stub per
//                requirement the model claims. A live or partial requirement gets a stub
//                that FAILS until someone writes its assertion; a planned or retired one
//                gets a skipped stub.
// emits:         <target>/requirements/<path>.<concern>.test.ts for each requirement the
//                filter keeps, one per distinct `type.subType` it claims, and
//                <target>/requirements/<path>.test.ts when it claims nothing. Under
//                `grain: "member"` there is one stub per claimed reference instead.
//                <target> is this generator's output directory (`outDir`, or its
//                `target`'s): the test runner's include pattern must cover that folder,
//                or the stubs never run. Point `target` or `path` at the test folder
//                when the runner looks only there.
// customize:     the stub text (`renderRequirementTest`, below, is the default renderer),
//                which requirements get a stub (`filter`), one stub per concern or one per
//                reference (`grain`), and where stubs land (`path`, together with `owns`).
//                What stays in the package is the walk, the grouping into tests, each
//                test's identity and the digest of a claim. Every language port agrees on
//                those, so replace them only if you mean to stop agreeing.
// composes-with: nothing. It reads the requirement ledger, not another generator's output.
//
// THE DIVISION OF LABOUR: the package owns the MECHANISM; this file is the POLICY, and it
// is yours. Which requirements get tests, at which levels, in what style, or none at all,
// is the application's decision. The filter IS the policy declaration, which is why there
// is no opt-out vocabulary: a requirement no generator matches expects no stub.
//
// Everything below imports the engine from `@metaobjectsdev/codegen-ts` (the generator base and the
// requirement walk), the named constants of the requirement vocabulary from
// `@metaobjectsdev/metadata`, and the default stub renderer from `../templates/`. `meta eject`
// copies that module into your project, under `codegen/templates/`, and your copy of this file
// imports it from there: it is yours too.

import {
  GENERATED_HEADER,
  NO_CONCERN,
  assertRequirementTestFramework,
  assertRequirementTestGrain,
  defaultRequirementTestFilter,
  detectRequirementTestFramework,
  requirementTestIdentity,
  requirementTestUnits,
  walkRequirements,
  type EmittedFile,
  type GenContext,
  type Generator,
  type RequirementTestArgs,
  type RequirementTestFramework,
  type RequirementTestGrain,
  type RequirementTestRenderer,
  type RequirementView,
  type ResolvedClaim,
  TsWriter,
} from "@metaobjectsdev/codegen-ts/engine";
import {
  REQUIREMENT_ATTR_COUNTEREXAMPLE,
  REQUIREMENT_ATTR_STATEMENT,
  REQUIREMENT_STATUSES,
  REQUIREMENT_STATUSES_REQUIRING_LIVE_NODES,
  REQUIREMENT_STATUS_RETIRED,
} from "@metaobjectsdev/metadata";

// ---------------------------------------------------------------------------
// The default stub renderer.
//
// The package supplies DATA (statement, counterexample, status, claimed references, the
// test's identity and digest); a renderer supplies SYNTAX. This is the one you get when
// you register no renderer of your own, and the part of this file most worth editing.
//
// The load-bearing rule: an empty generated stub must NOT pass. A `live` entry claims the
// capability works, so an empty green test asserts the opposite of the claim.
// ---------------------------------------------------------------------------

/**
 * Statuses whose stub is SKIPPED rather than failing.
 *
 * The rule is "does this entry claim the capability works right now?" — only `live` and
 * `partial` do. A stub for anything else is skipped: a red build for something nobody
 * intends to build is noise an application silences wholesale, taking the live stubs
 * with it. Derived from the loader's status list, not restated from it, so a status
 * added later is skipped by construction instead of being left failing.
 */
const SKIPPED_STATUSES: ReadonlySet<string> = new Set(
  REQUIREMENT_STATUSES.filter((s) => !REQUIREMENT_STATUSES_REQUIRING_LIVE_NODES.includes(s)),
);

/**
 * Escape an author-supplied value for a double-quoted TS string literal.
 *
 * Unescaped, a quote closes the literal and a newline breaks it, and the stub no longer
 * parses. Applied to EVERY value that reaches a literal, not only the two that are
 * obviously prose: the requirement path and the concern land in the same literals.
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
  // The test NAME is the link between the ledger entry and the assertion: the full
  // cross-port identity (`<package>::<path> [<unit>]`, or `<path> [<unit>]` when
  // unpackaged), matching `fixtures/requirement-test-identity-conformance/` and
  // `meta verify --requirement-results` exactly.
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

// ---------------------------------------------------------------------------
// The generator.
// ---------------------------------------------------------------------------

export interface RequirementTestsOpts {
  /** Generator name — surfaces in diagnostics and drift logs. */
  name?: string;
  /** WHICH requirements get stubs. This is the app's policy declaration. */
  filter?: (r: RequirementView) => boolean;
  /**
   * What one stub stands for. `"concern"` (the default): one per distinct
   * `type.subType` a requirement claims. `"member"`: one per distinct `@implementedBy`
   * reference that resolves, for an application that wants a test per claimed node.
   */
  grain?: RequirementTestGrain;
  /** Renderer per concern key: exact `type.subType`, `type.*`, or `*`. In both grains
   *  the key is what the stub's target RESOLVES to, never the reference text. */
  renderers?: Record<string, RequirementTestRenderer>;
  /** Full control over renderer selection — beats `renderers` when it returns one. */
  resolveRenderer?: (concern: string) => RequirementTestRenderer | undefined;
  /** Where each stub lands. The second argument is the stub's fan-out key: the
   *  concern, or under `grain: "member"` the reference exactly as authored — which
   *  may hold `::`, so mangle it before it reaches a filename. */
  path?: (view: RequirementView, concern: string) => string;
  /** Named output target (registry key). The stubs land in its output directory, under
   *  `requirements/`: the test runner's include pattern must cover that folder. */
  target?: string;
  /**
   * The test runner the default renderer writes for: `"bun"`, `"vitest"` or `"jest"`.
   * Absent, it is read from the project's `package.json`: vitest when the project depends
   * on it, else jest, else bun.
   */
  framework?: RequirementTestFramework;
  /** Name requirements no filter covered. Default true; never fails the build. */
  warnUncovered?: boolean;
  /**
   * Which emitted paths this generator is the sole producer of, so the runner may
   * remove a stub whose requirement was deleted. Given a path relative to this
   * generator's output directory, `/`-separated.
   *
   * Defaults to the directory `defaultPath` writes into. Supply this whenever you
   * supply `path`: the two describe the same namespace from opposite directions and
   * only you can keep them in agreement.
   */
  owns?: (relPathInTarget: string) => boolean;
  /** Delete a hand-edited orphan rather than refusing it. Default false. */
  forceOrphanDelete?: boolean;
  /** `false` keeps every stub in this generator's namespace (`owns`), even an untouched
   *  one whose requirement is gone. Default true — a stub whose requirement is gone is
   *  drift, and leaving it is how a deleted claim keeps a green test. */
  reconcileOrphans?: boolean;
}

/** How many uncovered requirements to name before "…and N more". */
const MAX_NAMED_UNCOVERED = 5;

/** The directory `defaultPath` writes into — and therefore the namespace the default
 *  policy claims. Kept beside it so the pair cannot drift. */
const DEFAULT_STUB_DIR = "requirements/";

const defaultPath = (view: RequirementView, concern: string): string =>
  concern === NO_CONCERN
    ? `${DEFAULT_STUB_DIR}${view.path}.test.ts`
    : `${DEFAULT_STUB_DIR}${view.path}.${concern}.test.ts`;

/**
 * The default path under `grain: "member"`, where the fan-out key is a reference.
 *
 * The reference is MANGLED into the last segment — every run of characters outside
 * `[A-Za-z0-9]` becomes one `_` — because a reference may be package-qualified and
 * `::` is not a legal filename on every platform this output is checked out on.
 */
const defaultMemberPath = (view: RequirementView, ref: string): string =>
  defaultPath(view, ref === NO_CONCERN ? ref : ref.replace(/[^A-Za-z0-9]+/g, "_"));

/** Exact concern → `type.*` → `*` → the default renderer above. */
function pickRenderer(concern: string, opts: RequirementTestsOpts): RequirementTestRenderer {
  const viaFn = opts.resolveRenderer?.(concern);
  if (viaFn !== undefined) return viaFn;
  const map = opts.renderers ?? {};
  const typeOnly = `${concern.split(".")[0] ?? ""}.*`;
  return map[concern] ?? map[typeOnly] ?? map[NO_CONCERN] ?? renderRequirementTest;
}

// `attr()` RESOLVES in TypeScript, so a requirement that inherits its statement through
// `extends` renders what it effectively says.
function attrString(node: { attr: (n: string) => unknown }, name: string): string {
  const v = node.attr(name);
  return typeof v === "string" ? v : "";
}

export function requirementTests(opts: RequirementTestsOpts = {}): Generator {
  const filter = opts.filter ?? defaultRequirementTestFilter;
  const grain = opts.grain ?? "concern";
  // Refused here, when the generator is built, rather than on the first requirement:
  // an unknown grain is a mistake in the config whatever the model holds.
  assertRequirementTestGrain(grain);
  if (opts.framework !== undefined) assertRequirementTestFramework(opts.framework);
  const toPath = opts.path ?? (grain === "member" ? defaultMemberPath : defaultPath);
  // A custom `path` with no custom `owns` leaves the default namespace pointing
  // somewhere the generator no longer writes, so the policy claims nothing. The run-wide
  // sweep still deletes an untouched orphan there; `reconcileOrphans: false` cannot keep
  // files it cannot name, hence the warning.
  const namespaceUnknown = opts.path !== undefined && opts.owns === undefined;

  const generator: Generator = {
    name: opts.name ?? "requirement-tests",
    generate: (ctx: GenContext): EmittedFile[] => {
      const files: EmittedFile[] = [];
      const uncovered: string[] = [];
      const framework = opts.framework ?? detectRequirementTestFramework(ctx.inputRoot ?? ctx.projectRoot);

      if (namespaceUnknown && opts.reconcileOrphans === false) {
        ctx.warn(
          "a custom 'path' was supplied without a matching 'owns', so reconcileOrphans: " +
            "false cannot tell which files are its stubs: a stub left behind by a deleted " +
            "requirement is deleted like any other generated file no generator emits any " +
            "more (an edited one is refused). Supply 'owns' to describe where 'path' writes.",
        );
      }

      // FR-023 — a dependency's requirement the project did not inherit is not its ledger.
      for (const walked of walkRequirements(ctx.loadedRoot, ctx.inLedger)) {
        if (!filter(walked.view)) {
          uncovered.push(walked.view.path);
          continue;
        }
        for (const [unit, targets] of requirementTestUnits(walked, grain)) {
          const identity = requirementTestIdentity(walked, unit);
          const args: RequirementTestArgs = {
            view: walked.view,
            concern: unit,
            targets,
            statement: attrString(walked.node, REQUIREMENT_ATTR_STATEMENT),
            counterexample: attrString(walked.node, REQUIREMENT_ATTR_COUNTEREXAMPLE),
            disposition: walked.node.disposition(),
            trackedBy: walked.node.trackedBy(),
            package: identity.package,
            unit,
            id: identity.id,
            witnessKey: identity.witnessKey,
            skip: identity.skip,
            digest: identity.digest,
            framework,
          };
          // The renderer is chosen by what the stub's target IS, in both grains. Under
          // the member grain the unit is a reference, and keying on it would match no
          // `type.subType` entry and silently retire every renderer you registered.
          const rendererKey = targets[0]?.concern ?? NO_CONCERN;
          files.push({
            path: toPath(walked.view, unit),
            content: pickRenderer(rendererKey, opts)(args),
          });
        }
      }

      // Policy living only in config means an uncovered requirement is indistinguishable
      // from a deliberate exclusion. One warning, never failing, and CAPPED: the default
      // filter excludes every architectural node and every L1-L3 functional one, so an
      // uncapped list buries the one actionable sentence under a wall of dotted paths.
      if ((opts.warnUncovered ?? true) && uncovered.length > 0) {
        const shown = uncovered.slice(0, MAX_NAMED_UNCOVERED).join(", ");
        const more =
          uncovered.length > MAX_NAMED_UNCOVERED
            ? `, and ${uncovered.length - MAX_NAMED_UNCOVERED} more`
            : "";
        ctx.warn(
          `${uncovered.length} requirement(s) matched no filter and get no stub. If that is deliberate, set warnUncovered: false to silence this. Uncovered: ${shown}${more}.`,
        );
      }

      return files;
    },
  };

  if (opts.target !== undefined) generator.target = opts.target;
  generator.orphanPolicy = {
    // With a custom `path` and no `owns`, claim NOTHING rather than guess: the default
    // namespace would be a claim over a directory this generator does not write to,
    // and a wrong claim deletes another generator's files.
    owns:
      opts.owns ??
      (namespaceUnknown ? () => false : (relPath) => relPath.startsWith(DEFAULT_STUB_DIR)),
    ...(opts.reconcileOrphans === false
      ? { keep: true }
      : opts.forceOrphanDelete === true && { force: true }),
  };
  generator.handFilled = true;
  return generator;
}
