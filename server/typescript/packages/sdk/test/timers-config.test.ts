// The `timers` block in `.metaobjects/config.json`: off by default, strict keys, threaded onto MetaRoot.

import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { timersGenerateOf } from "@metaobjectsdev/metadata";
import { ConfigSchema, loadMemory, resolveCollection, timersFromConfig } from "../src/index.js";

const refusal = (timers: unknown): string => {
  const result = ConfigSchema.safeParse({ schema_version: 1, timers });
  if (result.success) throw new Error("expected timers config to be rejected");
  return result.error.issues.map((i) => i.message).join("\n");
};

describe("timers config in .metaobjects/config.json", () => {
  test("absent means undefined; false and empty mean off; true means on", () => {
    expect(timersFromConfig(ConfigSchema.parse({ schema_version: 1 }))).toBeUndefined();
    expect(timersFromConfig(ConfigSchema.parse({ schema_version: 1, timers: {} }))).toEqual({ generate: false });
    expect(timersFromConfig(ConfigSchema.parse({ schema_version: 1, timers: { generate: false } }))).toEqual({ generate: false });
    expect(timersFromConfig(ConfigSchema.parse({ schema_version: 1, timers: { generate: true } }))).toEqual({ generate: true });
  });

  test("rejects non-object, non-boolean generate, and unknown keys", () => {
    expect(refusal(true)).toContain('"timers" must be an object');
    expect(refusal({ generate: "yes" })).toContain('"timers.generate" must be a boolean');
    expect(refusal({ enabled: true })).toContain('"timers" has an unknown key "enabled"');
  });

  test("resolveCollection and loadMemory thread timers onto MetaRoot", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mo-timers-cfg-"));
    try {
      mkdirSync(join(dir, ".metaobjects"), { recursive: true });
      mkdirSync(join(dir, "metaobjects"), { recursive: true });
      writeFileSync(
        join(dir, "metaobjects", "parcel.yaml"),
        [
          "metadata:",
          "  package: acme::parcels",
          "  children:",
          "    - object.entity:",
          "        name: Parcel",
          "        children:",
          "          - field.long: { name: id }",
          "          - identity.primary: { name: pk, fields: [id] }",
          "          - source.rdb: { name: parcels }",
        ].join("\n") + "\n",
      );

      writeFileSync(join(dir, ".metaobjects", "config.json"), JSON.stringify({ schema_version: 1 }) + "\n");
      const offCollection = await resolveCollection(dir, { explicitDir: dir });
      expect(offCollection.timers).toBeUndefined();
      const offRoot = await loadMemory(dir);
      expect(timersGenerateOf(offRoot)).toBe(false);

      writeFileSync(
        join(dir, ".metaobjects", "config.json"),
        JSON.stringify({ schema_version: 1, timers: { generate: false } }) + "\n",
      );
      const explicitOffRoot = await loadMemory(dir);
      expect(timersGenerateOf(explicitOffRoot)).toBe(false);

      writeFileSync(
        join(dir, ".metaobjects", "config.json"),
        JSON.stringify({ schema_version: 1, timers: { generate: true } }) + "\n",
      );
      const onCollection = await resolveCollection(dir, { explicitDir: dir });
      expect(onCollection.timers).toEqual({ generate: true });
      const onRoot = await loadMemory(dir);
      expect(timersGenerateOf(onRoot)).toBe(true);
      const parcel = onRoot.findObject("acme::parcels::Parcel")!;
      expect(timersGenerateOf(parcel)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
