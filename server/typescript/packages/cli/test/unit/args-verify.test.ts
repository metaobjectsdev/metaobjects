import { describe, test, expect } from "bun:test";
import { parseMigrateArgs, parseVerifyArgs } from "../../src/lib/args.js";
import { DEFAULT_ADVISORY_LIMIT } from "../../src/lib/advisory.js";

describe("parseVerifyArgs", () => {
  test("defaults: prompts/db/dialect undefined, allow empty, skipSchema false, no explicit subverb", () => {
    expect(parseVerifyArgs([])).toEqual({
      prompts: undefined, db: undefined, dialect: undefined, allow: [], skipSchema: false, migrationFormat: undefined,
      templates: false, codegen: false, forbidHandEdits: false, allowHandEdits: false, detailedExitcode: false, full: false, docs: false, deps: false, uuidValues: false, anyExplicit: false, noAntipatterns: false, noRequirementLint: false, requireImplementers: false, requirementResults: [], requireVerified: false, noOverlayLint: false, noNameLint: false, noDeprecationLint: false, noFieldLint: false, lax: false,
      replay: false, replaySnapshot: false,
      d1: undefined, remote: false, limit: DEFAULT_ADVISORY_LIMIT, newOnly: false, writeAdvisoryBaseline: false,
    });
  });
  test("--prompts <dir> is captured", () => {
    expect(parseVerifyArgs(["--prompts", "templates"])).toEqual({
      prompts: "templates", db: undefined, dialect: undefined, allow: [], skipSchema: false, migrationFormat: undefined,
      templates: false, codegen: false, forbidHandEdits: false, allowHandEdits: false, detailedExitcode: false, full: false, docs: false, deps: false, uuidValues: false, anyExplicit: false, noAntipatterns: false, noRequirementLint: false, requireImplementers: false, requirementResults: [], requireVerified: false, noOverlayLint: false, noNameLint: false, noDeprecationLint: false, noFieldLint: false, lax: false,
      replay: false, replaySnapshot: false,
      d1: undefined, remote: false, limit: DEFAULT_ADVISORY_LIMIT, newOnly: false, writeAdvisoryBaseline: false,
    });
  });
  test("--db / --dialect / --skip-schema are captured", () => {
    expect(parseVerifyArgs(["--db", "file:x.db", "--dialect", "sqlite", "--skip-schema"])).toEqual({
      prompts: undefined, db: "file:x.db", dialect: "sqlite", allow: [], skipSchema: true, migrationFormat: undefined,
      templates: false, codegen: false, forbidHandEdits: false, allowHandEdits: false, detailedExitcode: false, full: false, docs: false, deps: false, uuidValues: false, anyExplicit: true, noAntipatterns: false, noRequirementLint: false, requireImplementers: false, requirementResults: [], requireVerified: false, noOverlayLint: false, noNameLint: false, noDeprecationLint: false, noFieldLint: false, lax: false,
      replay: false, replaySnapshot: false,
      d1: undefined, remote: false, limit: DEFAULT_ADVISORY_LIMIT, newOnly: false, writeAdvisoryBaseline: false,
    });
  });
  // #225 — --d1 <binding> and --remote, mirroring `meta migrate`'s spelling.
  // --dialect d1 alone is already an explicit subverb selector (D1 has no --db URL).
  test("--dialect d1 --d1 <binding> --remote are captured; --dialect d1 alone is an explicit subverb", () => {
    expect(parseVerifyArgs(["--dialect", "d1", "--d1", "DB", "--remote"])).toEqual({
      prompts: undefined, db: undefined, dialect: "d1", allow: [], skipSchema: false, migrationFormat: undefined,
      templates: false, codegen: false, forbidHandEdits: false, allowHandEdits: false, detailedExitcode: false, full: false, docs: false, deps: false, uuidValues: false, anyExplicit: true, noAntipatterns: false, noRequirementLint: false, requireImplementers: false, requirementResults: [], requireVerified: false, noOverlayLint: false, noNameLint: false, noDeprecationLint: false, noFieldLint: false, lax: false,
      replay: false, replaySnapshot: false,
      d1: "DB", remote: true, limit: DEFAULT_ADVISORY_LIMIT, newOnly: false, writeAdvisoryBaseline: false,
    });
    const bare = parseVerifyArgs(["--dialect", "d1"]);
    expect(parseVerifyArgs(["--new-only", "--write-advisory-baseline"])).toMatchObject({ newOnly: true, writeAdvisoryBaseline: true, anyExplicit: false });
    expect(bare.anyExplicit).toBe(true);
    expect(bare.d1).toBeUndefined();
    expect(bare.remote).toBe(false);
  });
  // One format vocabulary for `meta migrate` and `meta verify`: the same values, and the same
  // refusal for anything else.
  test("--migration-format takes meta migrate's values and refuses the rest with its message", () => {
    expect(parseVerifyArgs([]).migrationFormat).toBeUndefined();
    expect(parseVerifyArgs(["--migration-format", "flyway"]).migrationFormat).toBe("flyway");
    expect(parseVerifyArgs(["--migration-format", "default"]).migrationFormat).toBe("default");
    expect(parseVerifyArgs(["--migration-format", "flyway"]).anyExplicit).toBe(false);
    const refusal = (parse: () => unknown): string => {
      try { parse(); } catch (err) { return (err as Error).message; }
      return "(accepted)";
    };
    expect(refusal(() => parseVerifyArgs(["--migration-format", "liquibase"])))
      .toBe("invalid --migration-format 'liquibase'; expected: default, flyway");
    expect(refusal(() => parseVerifyArgs(["--migration-format", "liquibase"])))
      .toBe(refusal(() => parseMigrateArgs(["--migration-format", "liquibase"])));
  });
  test("--no-antipatterns is captured", () => {
    expect(parseVerifyArgs(["--no-antipatterns"]).noAntipatterns).toBe(true);
    expect(parseVerifyArgs([]).noAntipatterns).toBe(false);
  });
  // #305 — the deprecated-reference authoring lint's mute flag.
  test("--no-deprecation-lint is captured", () => {
    expect(parseVerifyArgs(["--no-deprecation-lint"]).noDeprecationLint).toBe(true);
    expect(parseVerifyArgs([]).noDeprecationLint).toBe(false);
  });
  // #96 — strict-by-default; --lax opts out (not a subverb, so anyExplicit stays false).
  test("--lax is captured and does not count as an explicit subverb", () => {
    const f = parseVerifyArgs(["--lax"]);
    expect(f.lax).toBe(true);
    expect(f.anyExplicit).toBe(false);
    expect(parseVerifyArgs([]).lax).toBe(false);
  });
  test("--allow csv is parsed into tokens", () => {
    expect(parseVerifyArgs(["--allow", "drop-column,drop-table"])).toEqual({
      prompts: undefined, db: undefined, dialect: undefined,
      allow: ["drop-column", "drop-table"], skipSchema: false, migrationFormat: undefined,
      templates: false, codegen: false, forbidHandEdits: false, allowHandEdits: false, detailedExitcode: false, full: false, docs: false, deps: false, uuidValues: false, anyExplicit: false, noAntipatterns: false, noRequirementLint: false, requireImplementers: false, requirementResults: [], requireVerified: false, noOverlayLint: false, noNameLint: false, noDeprecationLint: false, noFieldLint: false, lax: false,
      replay: false, replaySnapshot: false,
      d1: undefined, remote: false, limit: DEFAULT_ADVISORY_LIMIT, newOnly: false, writeAdvisoryBaseline: false,
    });
  });

  // The same repeated-flag defect F59 fixed for `migrate`. Both parsers share
  // `parseAllowTokens`, so the union behaviour depends entirely on `multiple: true` in each
  // command's own options table — a per-command fact nothing here was asserting. Reverting
  // `VERIFY_OPTIONS.allow` to `{ type: "string" }` left the whole cli suite green while
  // `--allow drop-fk --allow drop-view` silently kept only the last one, on the command whose
  // own remedy line tells you which token to add.
  test("a REPEATED --allow is the union, not the last one", () => {
    const f = parseVerifyArgs(["--allow", "drop-fk", "--allow", "drop-view"]);
    expect([...f.allow].sort()).toEqual(["drop-fk", "drop-view"]);
  });
  test("...and mixes with the comma form, collapsing duplicates", () => {
    const f = parseVerifyArgs(["--allow", "drop-fk,drop-view", "--allow", "drop-fk"]);
    expect([...f.allow].sort()).toEqual(["drop-fk", "drop-view"]);
  });
  test("an invalid token in ANY occurrence is still rejected", () => {
    expect(() => parseVerifyArgs(["--allow", "drop-fk", "--allow", "drop-everything"]))
      .toThrow(/invalid --allow token/);
  });

  // ADR-0021 D2 — explicit subverbs.
  test("--templates sets the explicit-subverb flags", () => {
    const f = parseVerifyArgs(["--templates"]);
    expect(f.templates).toBe(true);
    expect(f.codegen).toBe(false);
    expect(f.anyExplicit).toBe(true);
  });
  test("--docs selects the docs gate and nothing else", () => {
    const f = parseVerifyArgs(["--docs"]);
    expect(f.docs).toBe(true);
    expect(f.codegen).toBe(false);
    expect(f.templates).toBe(false);
    // It is a subverb, so passing it suppresses the bare-verify template default.
    expect(f.anyExplicit).toBe(true);
    expect(parseVerifyArgs([]).docs).toBe(false);
  });
  test("--codegen sets the explicit-subverb flags", () => {
    const f = parseVerifyArgs(["--codegen"]);
    expect(f.codegen).toBe(true);
    expect(f.docs).toBe(false);
    expect(f.templates).toBe(false);
    expect(f.anyExplicit).toBe(true);
  });
  test("--templates --codegen together both set; anyExplicit true", () => {
    const f = parseVerifyArgs(["--templates", "--codegen"]);
    expect(f.templates).toBe(true);
    expect(f.codegen).toBe(true);
    expect(f.anyExplicit).toBe(true);
  });
  // Task 15 — --deps is its own subverb, same shape as --codegen/--docs: it
  // counts toward anyExplicit (so a lone `verify --deps` does not ALSO run the
  // bare-verify template default) but is never itself part of that default.
  test("--deps sets the explicit-subverb flags and nothing else", () => {
    const f = parseVerifyArgs(["--deps"]);
    expect(f.deps).toBe(true);
    expect(f.templates).toBe(false);
    expect(f.codegen).toBe(false);
    expect(f.docs).toBe(false);
    expect(f.anyExplicit).toBe(true);
    expect(parseVerifyArgs([]).deps).toBe(false);
  });
  test("--no-requirement-lint mutes the advisory lint, and defaults off", () => {
    expect(parseVerifyArgs([]).noRequirementLint).toBe(false);
    expect(parseVerifyArgs(["--no-requirement-lint"]).noRequirementLint).toBe(true);
    // It is a mute for the ADVISORY half only — nothing here touches the gate, which
    // is the whole reason the two print as separate sections.
    expect(parseVerifyArgs(["--no-requirement-lint"]).anyExplicit).toBe(false);
  });
  test("--require-implementers parses to requireImplementers: true, and defaults false", () => {
    expect(parseVerifyArgs([]).requireImplementers).toBe(false);
    expect(parseVerifyArgs(["--require-implementers"]).requireImplementers).toBe(true);
    // A modifier on the requirement gate, which runs on every verify — not a subverb,
    // so it must not switch the bare-verify template default off.
    expect(parseVerifyArgs(["--require-implementers"]).anyExplicit).toBe(false);
  });
  test("--requirement-results and --require-verified are captured and do not count as explicit subverbs", () => {
    expect(parseVerifyArgs([]).requirementResults).toEqual([]);
    expect(parseVerifyArgs([]).requireVerified).toBe(false);
    const f = parseVerifyArgs(["--requirement-results", "a.xml", "--requirement-results", "b.xml", "--require-verified"]);
    expect(f.requirementResults).toEqual(["a.xml", "b.xml"]);
    expect(f.requireVerified).toBe(true);
    expect(f.anyExplicit).toBe(false);
  });
  test("--allow-hand-edits rides on --codegen, and is refused without it or beside --forbid-hand-edits", () => {
    expect(parseVerifyArgs(["--codegen"]).allowHandEdits).toBe(false);
    expect(parseVerifyArgs(["--codegen", "--allow-hand-edits"]).allowHandEdits).toBe(true);
    expect(() => parseVerifyArgs(["--allow-hand-edits"])).toThrow(/only applies to the codegen gate/);
    expect(() => parseVerifyArgs(["--codegen", "--allow-hand-edits", "--forbid-hand-edits"])).toThrow(/opposite/);
  });

  test("--forbid-hand-edits rides on --codegen, and is refused without it", () => {
    expect(parseVerifyArgs(["--codegen"]).forbidHandEdits).toBe(false);
    expect(parseVerifyArgs(["--codegen", "--forbid-hand-edits"]).forbidHandEdits).toBe(true);
    expect(() => parseVerifyArgs(["--forbid-hand-edits"])).toThrow(/only applies to the codegen gate/);
  });
  test("throws on an invalid --dialect", () => {
    expect(() => parseVerifyArgs(["--dialect", "oracle"])).toThrow(/invalid --dialect 'oracle'/);
  });
  test("throws on an invalid --allow token", () => {
    expect(() => parseVerifyArgs(["--allow", "drop-everything"])).toThrow(
      /invalid --allow token 'drop-everything'/,
    );
  });
  test("throws on an unknown flag", () => {
    expect(() => parseVerifyArgs(["--bogus"])).toThrow(/unknown flag --bogus for `meta verify`\. Valid flags: .*--codegen/);
  });
  test("throws on a positional argument", () => {
    expect(() => parseVerifyArgs(["extra"])).toThrow(/Unexpected argument 'extra'/);
  });
});
