// Runs the Quillhaven estate corpus (packs/delivery/fixtures/quillhaven/, its README is the
// contract) through the delivery pack's model rules, placement and residency.
//
//   1. Base: the systems half and the estate's four files load as one model; the findings of
//      both rules, the derived provisions and the address list equal expected/verify.json,
//      and the nearest-copy trial equals expected/nearest-copy.json.
//   2. Cases: each entry of cases.json, applied in memory to the estate's files, loads and
//      raises exactly its `expectFindings` from the rules it names (`rules`, placement when
//      absent), its `expectError` among them.
//
// UPDATE_ESTATE_CONFORMANCE=1 rewrites the expected files from the rules instead of
// comparing. Review the diff: it is the contract.
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { modelRulesOf } from "@metaobjectsdev/metadata";
import {
  DELIVERY_PROVIDER_ID,
  addressList,
  derivedProvisions,
  nodeAddress,
  placementFindings,
  providerCopies,
  residencyFindings,
  type AddressEntry,
  type DerivedProvision,
} from "../src/index.js";
import type { MetaRoot, ModelRuleFinding } from "@metaobjectsdev/metadata";
import { changed, type Change } from "./changes.js";
import { ESTATE_CORPUS, estateFiles, loadEstate, type EstateFile } from "./estate.js";

const UPDATE = process.env.UPDATE_ESTATE_CONFORMANCE === "1";
const VERIFY_JSON = join(ESTATE_CORPUS, "expected", "verify.json");
const NEAREST_COPY_JSON = join(ESTATE_CORPUS, "expected", "nearest-copy.json");

/** The delivery pack's model rules, by id, in the order meta verify runs them. */
const RULES: Record<string, (root: MetaRoot) => ModelRuleFinding[]> = {
  placement: placementFindings,
  residency: residencyFindings,
};

interface Finding {
  readonly severity: string;
  readonly code: string;
  readonly path?: string;
}

interface Verify {
  readonly findings: readonly Finding[];
  readonly derivedProvisions: readonly DerivedProvision[];
  readonly addresses: readonly AddressEntry[];
}

interface Case {
  readonly name: string;
  readonly stage: string;
  readonly changes: readonly Change[];
  /** The model rules whose findings the case pins, by id; placement when absent. */
  readonly rules?: readonly string[];
  /** The code the case is about. */
  readonly expectError?: string;
  /** Every finding the change raises, in order, as (code, path). */
  readonly expectFindings: readonly { readonly severity?: string; readonly code: string; readonly path: string }[];
}

async function load(files: readonly EstateFile[]): Promise<MetaRoot> {
  const { root, errors } = await loadEstate(files);
  if (root === undefined) throw new Error(`the estate does not load:\n${errors.map((e) => `${e.code}: ${e.message}`).join("\n")}`);
  return root;
}

async function verify(files: readonly EstateFile[], rules: readonly string[] = Object.keys(RULES)): Promise<Verify> {
  const root = await load(files);
  return {
    findings: rules.flatMap((id) => {
      const rule = RULES[id];
      if (rule === undefined) throw new Error(`no model rule "${id}"`);
      return rule(root).map((f) => ({
        severity: f.severity,
        code: f.code,
        ...(f.node !== undefined ? { path: nodeAddress(f.node) } : {}),
      }));
    }),
    derivedProvisions: derivedProvisions(root),
    addresses: addressList(root),
  };
}

describe("Quillhaven estate: placement and residency", () => {
  test("the delivery provider registers both model rules, in order, then settings, so meta verify runs them", async () => {
    const { root } = await loadEstate(estateFiles());
    const rules = modelRulesOf(root!)
      .filter((r) => r.providerId === DELIVERY_PROVIDER_ID)
      .map((r) => r.rule.id);
    // The settings rule reads .metaobjects/settings.json and has its own runner (settings.test.ts).
    expect(rules).toEqual([...Object.keys(RULES), "settings"]);
  });

  test("the base loads with no error, three advisories, 52 derived provisions and 11 addresses", async () => {
    const got = await verify(estateFiles());
    const text = JSON.stringify(got, null, 2) + "\n";
    if (UPDATE) {
      writeFileSync(VERIFY_JSON, text);
      return;
    }
    expect(got.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(got.findings.filter((f) => f.severity === "warn")).toHaveLength(3);
    expect(got.derivedProvisions).toHaveLength(52);
    expect(got.addresses).toHaveLength(11);
    expect(text).toBe(readFileSync(VERIFY_JSON, "utf8"));
  });

  test("the nearest-copy trial (call 6) reads as expected/nearest-copy.json", async () => {
    const text = JSON.stringify({ providerCopies: providerCopies(await load(estateFiles())) }, null, 2) + "\n";
    if (UPDATE) {
      writeFileSync(NEAREST_COPY_JSON, text);
      return;
    }
    expect(text).toBe(readFileSync(NEAREST_COPY_JSON, "utf8"));
  });

  const cases = (JSON.parse(readFileSync(join(ESTATE_CORPUS, "cases.json"), "utf8")) as { cases: Case[] }).cases;
  test("every case changes a file the estate holds", () => {
    const ids = new Set(estateFiles().map((f) => f.id));
    for (const c of cases) for (const ch of c.changes) expect(ids.has(ch.file)).toBe(true);
  });

  for (const c of cases) {
    test(c.name, async () => {
      expect(c.stage).toBe("verify");
      const rules = c.rules ?? ["placement"];
      const got = await verify(changed(c.changes), rules);
      // The case names the code it is about, and pins every finding of its rules the change
      // raises, since one change can trip a second rule. Every placement finding is an error;
      // a case over the residency rule pins severities too, since it holds advice.
      if (c.expectError !== undefined) expect(got.findings.map((f) => f.code)).toContain(c.expectError);
      if (c.rules === undefined) {
        expect(got.findings.every((f) => f.severity === "error")).toBe(true);
        expect(got.findings.map(({ code, path }) => ({ code, path }))).toEqual([...c.expectFindings]);
      } else {
        expect(got.findings as readonly unknown[]).toEqual([...c.expectFindings]);
      }
    });
  }
});
