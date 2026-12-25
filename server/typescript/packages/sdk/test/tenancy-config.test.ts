// The `tenancy` block of .metaobjects/config.json (ADR-0072): what is read, and what is refused by key.

import { describe, expect, test } from "bun:test";
import { ConfigSchema, tenancyFromConfig, tenancyGlobalKeysFromConfig } from "../src/config.js";

const parse = (tenancy: unknown) => ConfigSchema.safeParse({ schema_version: 1, tenancy });
const refusal = (tenancy: unknown): string => {
  const result = parse(tenancy);
  if (result.success) throw new Error("the block was accepted");
  return result.error.issues.map((i) => i.message).join("\n");
};

describe("tenancy config", () => {
  test("absent is undefined", () => {
    expect(tenancyFromConfig(ConfigSchema.parse({ schema_version: 1 }))).toBeUndefined();
  });

  test("the absent lists are empty", () => {
    expect(tenancyFromConfig(ConfigSchema.parse({ schema_version: 1, tenancy: { tenant: "acme::Org" } }))).toEqual({
      tenant: "acme::Org", shared: [], ownedBy: {}, sharedDefaults: [],
    });
  });

  test("every key is read", () => {
    const block = {
      tenant: "acme::Org", shared: ["acme::Country"], ownedBy: { "acme::Transfer": "fromId" }, sharedDefaults: ["acme::Role"],
    };
    expect(tenancyFromConfig(ConfigSchema.parse({ schema_version: 1, tenancy: block }))).toEqual(block);
  });

  test("a missing tenant, an unknown key and a wrong shape are refused by name", () => {
    expect(refusal({})).toContain(`"tenancy.tenant"`);
    expect(refusal({ tenant: "acme::Org", share: [] })).toContain(`unknown key "share"`);
    expect(refusal("acme::Org")).toContain(`"tenancy" must be an object`);
    expect(refusal({ tenant: "acme::Org", shared: [""] })).toContain(`"tenancy.shared"`);
    expect(refusal({ tenant: "acme::Org", ownedBy: { "acme::Transfer": 1 } })).toContain(`"tenancy.ownedBy"`);
  });
});

test("verify.tenancy.globalKeys is read, and empty when absent", () => {
  const read = (verify: unknown) => tenancyGlobalKeysFromConfig(ConfigSchema.parse({ schema_version: 1, verify }));
  expect(read({ tenancy: { globalKeys: ["acme::User.byEmail"] } })).toEqual(["acme::User.byEmail"]);
  expect(read(undefined)).toEqual([]);
  expect(ConfigSchema.safeParse({ schema_version: 1, verify: { tenancy: { global: [] } } }).success).toBe(false);
});
