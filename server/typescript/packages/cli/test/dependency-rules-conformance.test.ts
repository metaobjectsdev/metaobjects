// The RULES arm of fixtures/dependency-conformance (FR-023, ADR-0066): the business-rules
// gate run over a project that loads a dependency. The permission-name check judges only
// what the project owns, so a dependency's operation or derived command is never reported,
// while the project's own with the same problem still is. Run here rather than in the sdk
// runner because the rules gate lives in this package.

import { describe, expect, test } from "bun:test";
import { proveCase } from "@metaobjectsdev/conformance/proof";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DEFAULT_METAOBJECTS_DIR, LOCK_FILE, loadMemory, resolveCollection } from "@metaobjectsdev/sdk";
import { checkRules } from "../src/lib/rules-check.js";
import type { Diagnostic } from "../src/lib/requirement-check.js";

interface Case {
  readonly name: string;
  readonly tree: Record<string, string>;
  readonly treeFiles?: Record<string, string>;
  readonly config: unknown | null;
  readonly lock?: unknown;
  /** The rules gate's diagnostics, an unordered multiset. */
  readonly expectRules?: readonly Diagnostic[];
}

const CORPUS_DIR = resolve(import.meta.dir, "../../../../../fixtures/dependency-conformance");

async function materialize(c: Case): Promise<string> {
  const root = await mkdtemp(join(process.env["DEV_SCRATCH"] ?? tmpdir(), "mo-dep-rules-"));
  for (const [rel, content] of Object.entries(c.tree)) {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await writeFile(join(root, rel), content);
  }
  for (const [rel, corpusRel] of Object.entries(c.treeFiles ?? {})) {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await copyFile(join(CORPUS_DIR, corpusRel), join(root, rel));
  }
  const dir = join(root, DEFAULT_METAOBJECTS_DIR);
  await mkdir(dir, { recursive: true });
  if (c.config !== null) await writeFile(join(dir, "config.json"), JSON.stringify(c.config, null, 2));
  if (c.lock !== undefined) await writeFile(join(dir, LOCK_FILE), JSON.stringify(c.lock, null, 2));
  return root;
}

const key = (d: Diagnostic): string => JSON.stringify([d.severity, d.code, d.path, d.message]);

const rulesCases: Case[] = (JSON.parse(await readFile(join(CORPUS_DIR, "cases.json"), "utf8")).cases as Case[])
  .filter((c) => c.expectRules !== undefined);

describe("dependency conformance: the rules arm", () => {
  test("corpus has rules cases (a silent zero-case run is a failed gate)", () => {
    expect(rulesCases.length).toBeGreaterThan(0);
  });

  for (const c of rulesCases) {
    test(c.name, async () => {
      const root = await materialize(c);
      try {
        const collection = await resolveCollection(root, { explicitDir: root });
        const loaded = await loadMemory(root, {
          files: collection.files,
          fileIds: collection.fileIds,
          importedPackages: collection.importedPackages,
          importedNodes: collection.importedNodes,
        });
        const result = checkRules(loaded, collection.rulesSettings);
        expect(result.diagnostics.map(key).sort()).toEqual((c.expectRules ?? []).map(key).sort());
      } finally {
        await rm(root, { recursive: true, force: true });
      }
      proveCase(`dependency-conformance/cases#${c.name}`);
    });
  }
});
