// The `appendOnly` list of .metaobjects/config.json (ADR-0074): what is read, and what is refused.

import { describe, expect, test } from "bun:test";
import { appendOnlyFromConfig, ConfigSchema } from "../src/config.js";

const refusal = (appendOnly: unknown): string => {
  const result = ConfigSchema.safeParse({ schema_version: 1, appendOnly });
  if (result.success) throw new Error("the list was accepted");
  return result.error.issues.map((i) => i.message).join("\n");
};

describe("appendOnly config", () => {
  test("absent and empty both mean no object is listed", () => {
    expect(appendOnlyFromConfig(ConfigSchema.parse({ schema_version: 1 }))).toBeUndefined();
    expect(appendOnlyFromConfig(ConfigSchema.parse({ schema_version: 1, appendOnly: [] }))).toBeUndefined();
  });

  test("the names are read as written", () => {
    expect(appendOnlyFromConfig(ConfigSchema.parse({ schema_version: 1, appendOnly: ["acme::Entry"] }))).toEqual(["acme::Entry"]);
  });

  test("anything but a list of names is refused, naming the key", () => {
    expect(refusal("acme::Entry")).toContain('"appendOnly" must be a list');
    for (const bad of [[""], [1]]) expect(refusal(bad)).toContain('"appendOnly" must name objects');
  });
});
