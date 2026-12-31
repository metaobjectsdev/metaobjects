// ADR-0078: a user who asks `meta` for a generator that only another language ships is told so. This
// asks the config reader and `meta eject` for every one, and checks that the answer names the generator,
// the language and its row of the public page.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { proveCase } from "@metaobjectsdev/conformance/proof";
import { resolveGenerators } from "@metaobjectsdev/codegen-ts";
import { ejectCommand, ejectGenerator } from "../src/commands/eject.js";

const REGISTRY = resolve(import.meta.dir, "../../../../../fixtures/generator-registry-conformance/registry.json");
const { generators } = JSON.parse(readFileSync(REGISTRY, "utf8")) as { generators: Record<string, { ports: string[] }> };

async function messageOf(ask: () => unknown): Promise<string> {
  try {
    await ask();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("nothing was refused");
}

describe("a generator only another language ships", () => {
  test("gets a clear answer from the config and from eject", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "meta-port-gaps-"));
    const elsewhere = Object.keys(generators).filter((name) => !generators[name]!.ports.includes("typescript"));
    const rows = new Set<string>();
    try {
      expect(elsewhere.length).toBeGreaterThan(0);
      for (const name of elsewhere) {
        for (const ask of [() => resolveGenerators([name]), () => ejectGenerator({ cwd, name, force: false })]) {
          const answer = await messageOf(ask);
          expect(answer).toContain(`"${name}" is not available in TypeScript.`);
          const row = /\/docs\/features\/language-differences\.md#([a-z0-9-]+)$/.exec(answer);
          expect(row, answer).not.toBeNull();
          rows.add(row![1]!);
        }
        const erred: string[] = [];
        const original = console.error;
        console.error = (...line: unknown[]) => { erred.push(line.join(" ")); };
        try {
          expect(await ejectCommand([name], cwd)).toBe(2);
        } finally {
          console.error = original;
        }
        expect(erred.join("\n")).toContain(`"${name}" is not available in TypeScript.`);
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
    for (const row of rows) proveCase(`asks/${row}`);
  });

  test("a misspelled name keeps the plain answer", async () => {
    expect(await messageOf(() => resolveGenerators(["entitty"]))).toStartWith('unknown generator "entitty". Available generators:');
  });
});
