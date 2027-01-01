// Shared conformance runner for `fixtures/ai-cost-conformance/cases.json`:
// verifies costMicros (integer USD millionths) beside costMinor (integer USD cents) in
// buildLlmCallRow() — deriving costMinor when only costMicros is given, preserving legacy
// costMinor-only callers, and rejecting conflicting values.
import { describe, expect, test } from "bun:test";
import { proveTogether } from "@metaobjectsdev/conformance/proof";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildLlmCallRow, type LlmCallInput } from "../src/llm-recorder.js";

const FIXTURE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
  "..",
  "fixtures",
  "ai-cost-conformance",
  "cases.json",
);

interface CostCase {
  readonly name: string;
  readonly description: string;
  readonly input: { readonly costMicros: number | null; readonly costMinor: number | null };
  readonly expect?: { readonly costMicros: number | null; readonly costMinor: number | null };
  readonly expectError?: boolean;
}

const CORPUS = JSON.parse(readFileSync(FIXTURE, "utf8")) as { readonly cases: readonly CostCase[] };

function baseInput(c: CostCase): LlmCallInput {
  const input: LlmCallInput = {
    spanId: "11111111-1111-4111-8111-111111111111",
    traceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    callType: "chat",
    startedAt: "2026-12-31T00:00:00.000Z",
    llmRequest: { prompt: "hi" },
    llmResponseText: '{"ok":true}',
    status: "ok",
    errorDetail: null,
  };
  if (c.input.costMicros !== null) input.costMicros = c.input.costMicros;
  if (c.input.costMinor !== null) input.costMinor = c.input.costMinor;
  return input;
}

describe("ai-cost-conformance (shared corpus)", () => {
  const proved = proveTogether("ai-cost-conformance", CORPUS.cases.length);
  for (const c of CORPUS.cases) {
    test(`${c.name}: ${c.description}`, () => {
      if (c.expectError) {
        expect(() => buildLlmCallRow(baseInput(c))).toThrow(/costMinor.*costMicros|costMicros.*costMinor/i);
      } else {
        const row = buildLlmCallRow(baseInput(c));
        expect(row.costMicros).toBe(c.expect!.costMicros);
        expect(row.costMinor).toBe(c.expect!.costMinor);
      }
      proved();
    });
  }

  test("a negative cost under half a cent derives 0 cents, not -0", () => {
    const c = { name: "negative", description: "", input: { costMicros: -1000, costMinor: null } };
    expect(buildLlmCallRow(baseInput(c)).costMinor).toBe(0);
  });
});
