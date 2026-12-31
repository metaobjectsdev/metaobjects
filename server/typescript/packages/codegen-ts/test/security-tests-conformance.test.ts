// Cross-port security-tests conformance runner (TypeScript reference).
// Runs every case in `fixtures/security-tests-conformance/` against `securityTestPlan`.

import { describe, expect, test } from "bun:test";
import { proveCase } from "@metaobjectsdev/conformance/proof";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadUris, rulesSettingsOf, type RulesConfigBlocks } from "@metaobjectsdev/metadata";
import {
  securityTestPlan,
  toSecurityTestConformancePlan,
  type SecurityTestConformancePlan,
  type SecurityTestPlanOpts,
} from "../src/security-tests-walk.js";

// test → codegen-ts → packages → typescript → server → repo root
const CORPUS_DIR = resolve(import.meta.dir, "..", "..", "..", "..", "..", "fixtures", "security-tests-conformance");

const cases = readdirSync(CORPUS_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

describe("fixtures/security-tests-conformance (cross-port security-tests plan)", () => {
  test("corpus is non-empty", () => {
    expect(cases.length).toBeGreaterThanOrEqual(5);
  });

  for (const name of cases) {
    test(name, async () => {
      const dir = join(CORPUS_DIR, name);
      const metaPath = join(dir, "meta.json");
      const loaded = await loadUris([pathToFileURL(metaPath).href]);
      expect(loaded.errors).toEqual([]);

      const cfgPath = join(dir, ".metaobjects", "config.json");
      if (existsSync(cfgPath)) {
        const cfg = JSON.parse(readFileSync(cfgPath, "utf8")) as {
          api?: { guard?: "required" | "open"; rowCheck?: "on" | "off"; pagination?: { defaultLimit: number; maxLimit: number } };
          rules?: RulesConfigBlocks["rules"];
        };
        if (cfg.api?.guard !== undefined) loaded.root.apiGuard = cfg.api.guard;
        if (cfg.api?.rowCheck !== undefined) loaded.root.apiRowCheck = cfg.api.rowCheck;
        if (cfg.api?.pagination !== undefined) loaded.root.apiPagination = cfg.api.pagination;
        if (cfg.rules !== undefined) loaded.root.rulesSettings = rulesSettingsOf({ rules: cfg.rules });
      }

      const optsPath = join(dir, "options.json");
      const opts = existsSync(optsPath)
        ? (JSON.parse(readFileSync(optsPath, "utf8")) as SecurityTestPlanOpts)
        : {};

      const expected = JSON.parse(
        readFileSync(join(dir, "expected.json"), "utf8"),
      ) as SecurityTestConformancePlan;
      const actual = toSecurityTestConformancePlan(securityTestPlan(loaded.root, opts));
      expect(actual).toEqual(expected);
      proveCase(`security-tests-conformance/${name}`);
    });
  }
});
