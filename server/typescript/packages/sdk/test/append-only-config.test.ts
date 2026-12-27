// The removed `appendOnly` preview setting of .metaobjects/config.json (ADR-0074):
// rejected with a clear error naming the `@appendOnly` word in the model.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigSchema, CONFIG_TOP_LEVEL_KEYS, loadConfig } from "../src/config.js";

describe("removed appendOnly config setting", () => {
  test("not in CONFIG_TOP_LEVEL_KEYS", () => {
    expect(CONFIG_TOP_LEVEL_KEYS).not.toContain("appendOnly");
  });

  test("ConfigSchema refuses appendOnly and names @appendOnly", () => {
    const result = ConfigSchema.safeParse({ schema_version: 1, appendOnly: ["acme::Entry"] });
    expect(result.success).toBe(false);
    if (!result.success) {
      const msg = result.error.issues.map((i) => i.message).join("; ");
      expect(msg).toContain("appendOnly");
      expect(msg).toContain("@appendOnly");
    }
  });

  test("loadConfig refuses appendOnly (even empty) and names @appendOnly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-cfg-append-only-"));
    try {
      writeFileSync(join(dir, "config.json"), JSON.stringify({ schema_version: 1, appendOnly: [] }));
      await expect(loadConfig(dir)).rejects.toThrow(/@appendOnly/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
