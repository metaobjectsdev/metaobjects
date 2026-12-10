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

/** One node in a file, by the steps from the document root: `type.subType:name`. */
type NodePath = readonly string[];

type Change =
  | { readonly op: "set"; readonly file: string; readonly node: NodePath; readonly attr: string; readonly value: unknown }
  | { readonly op: "unset"; readonly file: string; readonly node: NodePath; readonly attr: string }
  | { readonly op: "addChild"; readonly file: string; readonly node: NodePath; readonly child: Record<string, unknown> }
  | { readonly op: "removeNode"; readonly file: string; readonly node: NodePath };

interface Case {
  readonly name: string;
  readonly stage: string;
  readonly changes: readonly Change[];
  /** The code the case is about. */
  readonly expectError?: string;
  /** Every finding the change raises, in order, as (code, path). */
  readonly expectFindings: readonly { readonly code: string; readonly path: string }[];
}

type YamlMap = Record<string, unknown>;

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

function childrenOf(doc: YamlMap, path: NodePath): { list: unknown[]; body?: YamlMap; at?: number } {
  let list = (doc.metadata as YamlMap).children as unknown[];
  let found: { list: unknown[]; body?: YamlMap; at?: number } = { list };
  for (const step of path) {
    const colon = step.indexOf(":");
    const at = list.findIndex((item) => {
      const [key, body] = Object.entries(item as YamlMap)[0]!;
      return key === step.slice(0, colon) && (body as YamlMap).name === step.slice(colon + 1);
    });
    if (at === -1) throw new Error(`no node at step "${step}" of [${path.join(" / ")}]`);
    const body = Object.values(list[at] as YamlMap)[0] as YamlMap;
    found = { list, body, at };
    list = (body.children as unknown[] | undefined) ?? [];
  }
  return found;
}

function nodeAt(doc: YamlMap, path: NodePath): { body: YamlMap; list: unknown[]; at: number } {
  const found = childrenOf(doc, path);
  if (found.body === undefined || found.at === undefined) throw new Error("this change names a node: give at least one step");
  return { body: found.body, list: found.list, at: found.at };
}

function apply(doc: YamlMap, change: Change): void {
  switch (change.op) {
    case "set":
      nodeAt(doc, change.node).body[change.attr] = change.value;
      return;
    case "unset": {
      const { body } = nodeAt(doc, change.node);
      if (!(change.attr in body)) throw new Error(`no "${change.attr}" to unset`);
      delete body[change.attr];
      return;
    }
    case "addChild": {
      if (change.node.length === 0) {
        ((doc.metadata as YamlMap).children as unknown[]).push(change.child);
        return;
      }
      const { body } = nodeAt(doc, change.node);
      body.children = [...((body.children as unknown[] | undefined) ?? []), change.child];
      return;
    }
    case "removeNode": {
      const { list, at } = nodeAt(doc, change.node);
      list.splice(at, 1);
      return;
    }
  }
}

/** The estate's files with `changes` applied; an edited file is given as JSON text, which is YAML. */
function changed(changes: readonly Change[]): EstateFile[] {
  const files = estateFiles();
  return files.map((f) => {
    const mine = changes.filter((c) => c.file === f.id);
    if (mine.length === 0) return f;
    const doc = Bun.YAML.parse(f.yaml) as YamlMap;
    for (const c of mine) apply(doc, c);
    return { id: f.id, yaml: JSON.stringify(doc, null, 2) + "\n" };
  });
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
