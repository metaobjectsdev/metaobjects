// The pack's definition file is its vocabulary, and the embedded copy is what a built or
// bundled install registers: the pack reads no file outside its own package. Both are held
// here — the copy fails when it is stale against packs/delivery/metamodel/delivery.json.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { DEFINITION_JSON, EMBEDDED_TS, renderEmbedded } from "../scripts/embed-definition.js";

describe("delivery pack definition", () => {
  test("the embedded copy is current (bun run embed)", () => {
    expect(readFileSync(EMBEDDED_TS, "utf8")).toBe(renderEmbedded(readFileSync(DEFINITION_JSON, "utf8")));
  });
});
