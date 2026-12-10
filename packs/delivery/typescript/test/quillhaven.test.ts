// Runs the Quillhaven estate corpus (packs/delivery/fixtures/quillhaven/, its README is the
// contract) through the delivery pack's model rules, placement and residency.
//
//   1. Base: the systems half and the estate's four files load as one model; the findings of
//      both rules, the derived provisions and the address list — handed, borrowed and the
//      adopted nearest-copy rule's resolved entries — equal expected/verify.json.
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
  residencyFindings,
  type AddressEntry,
  type DerivedProvision,
  type ResolvedAddressEntry,
} from "../src/index.js";
import type { MetaRoot, ModelRuleFinding } from "@metaobjectsdev/metadata";
import { changed, type Change } from "./changes.js";
import { ESTATE_CORPUS, estateFiles, loadEstate, type EstateFile } from "./estate.js";

const UPDATE = process.env.UPDATE_ESTATE_CONFORMANCE === "1";
const VERIFY_JSON = join(ESTATE_CORPUS, "expected", "verify.json");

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

  test("the base loads with no error, three advisories, 52 derived provisions and 27 addresses", async () => {
    const got = await verify(estateFiles());
    const text = JSON.stringify(got, null, 2) + "\n";
    if (UPDATE) {
      writeFileSync(VERIFY_JSON, text);
      return;
    }
    expect(got.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(got.findings.filter((f) => f.severity === "warn")).toHaveLength(3);
    expect(got.derivedProvisions).toHaveLength(52);
    // 11 handed or borrowed (the provider is not deployed in the environment) and 16 resolved
    // by the nearest-copy rule: the trial's 19 calls less the 3 eventing ones it does not cover.
    expect(got.addresses).toHaveLength(27);
    expect(text).toBe(readFileSync(VERIFY_JSON, "utf8"));
  });

  test("the nearest-copy rule decides the calls the trial left several (call 6, adopted)", async () => {
    const entries = addressList(await load(estateFiles())).filter(
      (e): e is ResolvedAddressEntry => e.kind === "resolved",
    );
    // The two cases: Parcels' api in the US calls Ledger's LedgerApi, and Ledger runs
    // activePassive in the EU — one copy, its first location — so the rule decides "only".
    for (const from of ["quillhaven::estate::US.UsEast", "quillhaven::estate::US.UsWest"]) {
      const entry = entries.find(
        (e) => e.app === "quillhaven::parcels::Parcels.api" && e.api === "quillhaven::ledger::api::LedgerApi" && e.from === from,
      );
      expect(entry?.rule).toBe("only");
      expect(entry?.reaches).toEqual(["ledger-production@quillhaven::estate::EU.EuWest"]);
    }
    // The active-passive provider contributes one copy: the failover site is not handed out.
    expect(entries.some((e) => e.reaches.some((r) => r.includes("EU.EuCentral")))).toBe(false);
    // Eventing APIs are not resolved: Ledger's call to Parcels' ShipmentEvents has no entry.
    expect(entries.some((e) => e.api === "quillhaven::parcels::api::ShipmentEvents")).toBe(false);
  });

  test("an app-level deployment that takes an activePassive provider's serving site leaves only the standby, which is not a copy", async () => {
    // Ledger's api is placed apart at EU.EuWest, the site ledger-production serves from, so the
    // system deployment holds only EU.EuCentral for it: a failover site, never handed out.
    const files = changed([
      {
        op: "addChild",
        file: "estate/meta.production.yaml",
        node: [],
        child: {
          "deployment.app": {
            name: "ledger-api-production-eu",
            app: "quillhaven::ledger::Ledger.api",
            environment: "Production",
            locations: ["EU.EuWest"],
          },
        },
      },
    ]);
    const entries = addressList(await load(files)).filter((e): e is ResolvedAddressEntry => e.kind === "resolved");
    for (const from of ["quillhaven::estate::US.UsEast", "quillhaven::estate::US.UsWest"]) {
      const entry = entries.find(
        (e) => e.app === "quillhaven::parcels::Parcels.api" && e.api === "quillhaven::ledger::api::LedgerApi" && e.from === from,
      );
      expect(entry?.rule).toBe("only");
      expect(entry?.reaches).toEqual(["ledger-api-production-eu@quillhaven::estate::EU.EuWest"]);
    }
    expect(entries.some((e) => e.reaches.some((r) => r.includes("EU.EuCentral")))).toBe(false);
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
