/**
 * `meta verify` — `WARN_HIDDEN_FIELD_WRITABLE` conformance corpus
 * (`fixtures/hidden-field-writable-conformance/`) and CLI end-to-end check.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { proveCase } from "@metaobjectsdev/conformance/proof";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { MetaDataLoader, composeRegistry, coreProviders } from "@metaobjectsdev/metadata";
import { verifyCommand } from "../src/commands/verify.js";
import {
  scanForWritableHiddenFields,
  WARN_HIDDEN_FIELD_WRITABLE,
} from "../src/lib/hidden-field-writable-advisory.js";

const CORPUS = resolve(import.meta.dir, "../../../../../fixtures/hidden-field-writable-conformance");
const SCRATCH = process.env.DEV_SCRATCH ?? tmpdir();
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const caseNames = readdirSync(CORPUS, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();

describe("hidden-field-writable conformance corpus", () => {
  test("corpus is non-empty", () => {
    expect(caseNames.length).toBeGreaterThanOrEqual(2);
  });

  for (const name of caseNames) {
    test(`case: ${name}`, async () => {
      const dir = join(CORPUS, name);
      const loaded = await MetaDataLoader.fromDirectory(join(dir, "input"), {
        registry: composeRegistry(coreProviders),
        strict: true,
      });
      expect(loaded.errors).toEqual([]);

      const expected = JSON.parse(readFileSync(join(dir, "expected.json"), "utf8")) as {
        findings: { code: string; construct: string }[];
      };
      const got = scanForWritableHiddenFields(loaded.root).map((f) => ({
        code: WARN_HIDDEN_FIELD_WRITABLE,
        construct: f.construct,
      }));
      expect(got).toEqual(expected.findings);
      proveCase(`hidden-field-writable-conformance/${name}`);
    });
  }
});

describe("meta verify CLI reports WARN_HIDDEN_FIELD_WRITABLE as an advisory", () => {
  test("emits WARN_HIDDEN_FIELD_WRITABLE in JSON payload and exits 0", async () => {
    const root = mkdtempSync(join(SCRATCH, "verify-hidden-writable-"));
    dirs.push(root);
    mkdirSync(join(root, "metaobjects"), { recursive: true });
    cpSync(
      join(CORPUS, "writable-hidden-field", "input", "meta.app.json"),
      join(root, "metaobjects", "meta.app.json"),
    );

    const lines: string[] = [];
    const log = console.log;
    const err = console.error;
    console.log = (...a: unknown[]) => {
      lines.push(a.map(String).join(" "));
    };
    console.error = () => {};
    let code: number;
    try {
      code = await verifyCommand([], root, undefined, "json");
    } finally {
      console.log = log;
      console.error = err;
    }

    expect(code).toBe(0);
    const payload = JSON.parse(lines.join("\n")) as {
      antiPatterns: { rows: { rule: string; construct: string; message: string }[] };
    };
    const rows = payload.antiPatterns.rows.filter((r) => r.rule === WARN_HIDDEN_FIELD_WRITABLE);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.construct).toBe("acme::app::Account.role");
    expect(rows[0]!.message).toContain("@formExclude: true");
  });

  test("silent on form-exclude-clean case", async () => {
    const root = mkdtempSync(join(SCRATCH, "verify-hidden-clean-"));
    dirs.push(root);
    mkdirSync(join(root, "metaobjects"), { recursive: true });
    cpSync(
      join(CORPUS, "form-exclude-clean", "input", "meta.app.json"),
      join(root, "metaobjects", "meta.app.json"),
    );

    const lines: string[] = [];
    const log = console.log;
    const err = console.error;
    console.log = (...a: unknown[]) => {
      lines.push(a.map(String).join(" "));
    };
    console.error = () => {};
    let code: number;
    try {
      code = await verifyCommand([], root, undefined, "json");
    } finally {
      console.log = log;
      console.error = err;
    }

    expect(code).toBe(0);
    const payload = JSON.parse(lines.join("\n")) as {
      antiPatterns: { rows: { rule: string; construct: string }[] };
    };
    const rows = payload.antiPatterns.rows.filter((r) => r.rule === WARN_HIDDEN_FIELD_WRITABLE);
    expect(rows).toEqual([]);
  });
});
