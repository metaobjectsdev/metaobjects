// Runs the Quillhaven estate corpus (packs/delivery/fixtures/quillhaven/, its README is the
// contract) through the delivery pack's placement rules.
//
//   1. Base: the systems half and the estate's four files load as one model, and the
//      placement rules and the derived provisions equal expected/verify.json.
//   2. Cases: each entry of cases.json, applied in memory to the estate's files, loads and
//      raises exactly its `expectFindings`, its `expectError` among them.
//
// UPDATE_ESTATE_CONFORMANCE=1 rewrites expected/verify.json from the rules instead of
// comparing. Review the diff: it is the contract.
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { modelRulesOf } from "@metaobjectsdev/metadata";
import { DELIVERY_PROVIDER_ID, derivedProvisions, nodeAddress, placementFindings, type DerivedProvision } from "../src/index.js";
import { changed, type Change } from "./changes.js";
import { ESTATE_CORPUS, estateFiles, loadEstate, type EstateFile } from "./estate.js";

const UPDATE = process.env.UPDATE_ESTATE_CONFORMANCE === "1";
const VERIFY_JSON = join(ESTATE_CORPUS, "expected", "verify.json");

interface Finding {
  readonly severity: string;
  readonly code: string;
  readonly path?: string;
}

interface Verify {
  readonly findings: readonly Finding[];
  readonly derivedProvisions: readonly DerivedProvision[];
}

interface Case {
  readonly name: string;
  readonly stage: string;
  readonly changes: readonly Change[];
  /** The code the case is about. */
  readonly expectError?: string;
  /** Every finding the change raises, in order, as (code, path). */
  readonly expectFindings: readonly { readonly code: string; readonly path: string }[];
}

async function verify(files: readonly EstateFile[]): Promise<Verify> {
  const { root, errors } = await loadEstate(files);
  if (root === undefined) throw new Error(`the estate does not load:\n${errors.map((e) => `${e.code}: ${e.message}`).join("\n")}`);
  return {
    findings: placementFindings(root).map((f) => ({
      severity: f.severity,
      code: f.code,
      ...(f.node !== undefined ? { path: nodeAddress(f.node) } : {}),
    })),
    derivedProvisions: derivedProvisions(root),
  };
}

describe("Quillhaven estate: placement", () => {
  test("the delivery provider registers the placement rule, so meta verify runs it", async () => {
    const { root } = await loadEstate(estateFiles());
    const rules = modelRulesOf(root!).map((r) => [r.providerId, r.rule.id]);
    expect(rules).toContainEqual([DELIVERY_PROVIDER_ID, "placement"]);
  });

  test("the base loads, raises no placement finding, and derives the provisions nobody wrote", async () => {
    const got = await verify(estateFiles());
    const text = JSON.stringify(got, null, 2) + "\n";
    if (UPDATE) {
      writeFileSync(VERIFY_JSON, text);
      return;
    }
    expect(got.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(text).toBe(readFileSync(VERIFY_JSON, "utf8"));
  });

  const cases = (JSON.parse(readFileSync(join(ESTATE_CORPUS, "cases.json"), "utf8")) as { cases: Case[] }).cases;
  test("every case changes a file the estate holds", () => {
    const ids = new Set(estateFiles().map((f) => f.id));
    for (const c of cases) for (const ch of c.changes) expect(ids.has(ch.file)).toBe(true);
  });

  for (const c of cases) {
    test(c.name, async () => {
      expect(c.stage).toBe("verify");
      const got = await verify(changed(c.changes));
      // Every placement rule is an error; the case names the code it is about, and pins every
      // finding the change raises, since one change can trip a second rule.
      expect(got.findings.every((f) => f.severity === "error")).toBe(true);
      if (c.expectError !== undefined) expect(got.findings.map((f) => f.code)).toContain(c.expectError);
      expect(got.findings.map(({ code, path }) => ({ code, path }))).toEqual([...c.expectFindings]);
    });
  }
});
