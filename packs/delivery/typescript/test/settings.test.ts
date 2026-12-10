// Runs the Quillhaven setups (packs/delivery/fixtures/quillhaven/setups/, the fixture README is the
// contract) through the delivery pack's settings rules, beside its placement rules.
//
//   1. Base: the estate, unchanged, against each setup's settings.json raises exactly what
//      setups/expected.json pins for it: the advisories the design states, and no error.
//   2. Cases: each entry of setups/cases.json changes the model (as cases.json does) and the
//      settings (by JSON Pointer), then, for each setup it names, raises exactly its findings.
//
// UPDATE_ESTATE_CONFORMANCE=1 rewrites setups/expected.json instead of comparing. Review the
// diff: it is the contract.
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { modelRulesOf, type ModelRuleFinding } from "@metaobjectsdev/metadata";
import { loadSettingsFile, type Settings } from "@metaobjectsdev/sdk";
import { DELIVERY_PROVIDER_ID, nodeAddress, placementFindings, settingsFindings } from "../src/index.js";
import { changed, type Change } from "./changes.js";
import { ESTATE_CORPUS, estateFiles, loadEstate, type EstateFile } from "./estate.js";

const UPDATE = process.env.UPDATE_ESTATE_CONFORMANCE === "1";
const SETUPS = join(ESTATE_CORPUS, "setups");
const EXPECTED_JSON = join(SETUPS, "expected.json");
const SETUP_NAMES = ["a", "b", "c"] as const;
type SetupName = (typeof SETUP_NAMES)[number];

interface Finding {
  readonly severity: string;
  readonly code: string;
  /** The node's address, or the settings key as a JSON Pointer. */
  readonly at: string;
}

/** An edit to the settings, by JSON Pointer; `set` makes the objects it walks through, `-` appends to an array. */
type SettingsChange = { readonly op: "set"; readonly pointer: string; readonly value: unknown } | { readonly op: "unset"; readonly pointer: string };

interface Case {
  readonly name: string;
  readonly about: string;
  readonly changes?: readonly Change[];
  readonly settings?: readonly SettingsChange[];
  /** The code the case is about. */
  readonly expectError?: string;
  /** Every finding each named setup raises, in order. */
  readonly expect: Readonly<Partial<Record<SetupName, readonly Finding[]>>>;
}

const settingsText = (s: SetupName): string => readFileSync(join(SETUPS, s, "settings.json"), "utf8");

const scratch = await mkdtemp(join(process.env.DEV_SCRATCH ?? tmpdir(), "mo-delivery-settings-"));
afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});
let n = 0;
async function settingsFrom(doc: unknown): Promise<Settings> {
  const file = join(scratch, `settings-${n++}.json`);
  await writeFile(file, JSON.stringify(doc, null, 2));
  return loadSettingsFile(file);
}

function tokens(pointer: string): string[] {
  if (!pointer.startsWith("/")) throw new Error(`"${pointer}" is not a JSON Pointer`);
  return pointer.slice(1).split("/").map((t) => t.replace(/~1/g, "/").replace(/~0/g, "~"));
}

function applySettings(doc: Record<string, unknown>, change: SettingsChange): void {
  const path = tokens(change.pointer);
  const last = path.pop()!;
  let at: unknown = doc;
  for (const t of path) {
    const box = at as Record<string, unknown>;
    if (box[t] === undefined) {
      if (change.op === "unset") throw new Error(`nothing at ${change.pointer} to unset`);
      box[t] = {};
    }
    at = box[t];
  }
  if (Array.isArray(at)) {
    if (change.op === "set" && last === "-") at.push(change.value);
    else if (change.op === "set") at[Number(last)] = change.value;
    else at.splice(Number(last), 1);
    return;
  }
  const box = at as Record<string, unknown>;
  if (change.op === "set") box[last] = change.value;
  else if (!(last in box)) throw new Error(`nothing at ${change.pointer} to unset`);
  else delete box[last];
}

function shape(f: ModelRuleFinding): Finding {
  return { severity: f.severity, code: f.code, at: f.node !== undefined ? nodeAddress(f.node) : (f.path ?? "") };
}

async function verify(files: readonly EstateFile[], settings: Settings): Promise<Finding[]> {
  const { root, errors } = await loadEstate(files);
  if (root === undefined) throw new Error(`the estate does not load:\n${errors.map((e) => `${e.code}: ${e.message}`).join("\n")}`);
  return [...placementFindings(root), ...settingsFindings(root, settings)].map(shape);
}

describe("Quillhaven setups: settings", () => {
  test("the delivery provider registers the settings rule, so meta verify runs it", async () => {
    const { root } = await loadEstate(estateFiles());
    expect(modelRulesOf(root!).map((r) => [r.providerId, r.rule.id])).toContainEqual([DELIVERY_PROVIDER_ID, "settings"]);
  });

  test("the setups are the design's three settings files, as the sdk's settings tests read them", () => {
    const sdk = join(import.meta.dir, "../../../../server/typescript/packages/sdk/test/fixtures/settings");
    for (const s of SETUP_NAMES) expect(settingsText(s)).toBe(readFileSync(join(sdk, `setup-${s}.settings.json`), "utf8"));
  });

  test("without settings the rule says nothing", async () => {
    const { root } = await loadEstate(estateFiles());
    expect(settingsFindings(root!, undefined)).toEqual([]);
  });

  test("each setup passes the unchanged estate with the advisories expected.json pins", async () => {
    const got: Record<string, Finding[]> = {};
    for (const s of SETUP_NAMES) got[s] = await verify(estateFiles(), await settingsFrom(JSON.parse(settingsText(s))));
    const text = JSON.stringify(got, null, 2) + "\n";
    if (UPDATE) {
      writeFileSync(EXPECTED_JSON, text);
      return;
    }
    for (const s of SETUP_NAMES) expect(got[s]!.filter((f) => f.severity === "error")).toEqual([]);
    expect(text).toBe(readFileSync(EXPECTED_JSON, "utf8"));
  });

  const cases = (JSON.parse(readFileSync(join(SETUPS, "cases.json"), "utf8")) as { cases: Case[] }).cases;
  test("every case changes a file the estate holds and names a setup", () => {
    const ids = new Set(estateFiles().map((f) => f.id));
    for (const c of cases) {
      for (const ch of c.changes ?? []) expect(ids.has(ch.file)).toBe(true);
      expect(Object.keys(c.expect).length).toBeGreaterThan(0);
      for (const s of Object.keys(c.expect)) expect(SETUP_NAMES as readonly string[]).toContain(s);
    }
  });

  for (const c of cases) {
    for (const [s, want] of Object.entries(c.expect) as [SetupName, readonly Finding[]][]) {
      test(`${c.name} (setup ${s.toUpperCase()})`, async () => {
        const doc = JSON.parse(settingsText(s)) as Record<string, unknown>;
        for (const ch of c.settings ?? []) applySettings(doc, ch);
        const got = await verify(changed(c.changes ?? []), await settingsFrom(doc));
        if (c.expectError !== undefined && want.some((f) => f.code === c.expectError)) expect(got.map((f) => f.code)).toContain(c.expectError);
        expect(got).toEqual([...want]);
      });
    }
  }
});
