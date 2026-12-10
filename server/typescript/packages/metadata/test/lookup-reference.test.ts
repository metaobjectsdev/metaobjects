// lookupReference: the reference facet's lookup for code that reads a loaded model (a pack's
// model rule or generator), with no validation context. It must find what the loader finds:
// a bare name in the referrer's own containers first, `System.child` and `pkg::System.child`
// from outside, typed by the kind wanted, and a wrong-kind node reported as such.

import { describe, expect, it } from "bun:test";
import { MetaDataLoader } from "../src/loader/meta-data-loader.js";
import { InMemoryStringSource } from "../src/loader/meta-data-source.js";
import { composeRegistry } from "../src/provider.js";
import { coreProviders } from "../src/core-types.js";
import { lookupReference } from "../src/index.js";
import type { MetaData } from "../src/shared/meta-data.js";

const SHOP = {
  "metadata.root": {
    package: "acme::shop",
    children: [
      {
        "system.software": {
          name: "Shop",
          children: [
            { "app.service": { name: "api", "@runsAs": "api" } },
            { "role.service": { name: "api" } },
            { "resource.rdb": { name: "db" } },
          ],
        },
      },
    ],
  },
};

const BILLING = {
  "metadata.root": {
    package: "acme::billing",
    children: [
      {
        "system.software": {
          name: "Billing",
          children: [{ "app.service": { name: "ledger" } }],
        },
      },
    ],
  },
};

async function load(): Promise<MetaData> {
  const registry = composeRegistry([...coreProviders]);
  const res = await new MetaDataLoader({ registry, strict: true }).load([
    new InMemoryStringSource(JSON.stringify(SHOP), { id: "shop.json", format: "json" }),
    new InMemoryStringSource(JSON.stringify(BILLING), { id: "billing.json", format: "json" }),
  ]);
  expect(res.errors.map((e) => e.message)).toEqual([]);
  return res.root!;
}

function child(root: MetaData, system: string, type: string, name: string): MetaData {
  const sys = root.children().find((c) => c.type === "system" && c.name === system)!;
  return sys.children().find((c) => c.type === type && c.name === name)!;
}

const last = (path: readonly MetaData[] | undefined): MetaData | undefined => path?.[path.length - 1];

describe("lookupReference", () => {
  it("a bare name is found in the referrer's own system, typed by the kind wanted", async () => {
    const root = await load();
    const api = child(root, "Shop", "app", "api");
    expect(last(lookupReference(api, "runsAs", "api", { targetType: "role" }).path)).toBe(child(root, "Shop", "role", "api"));
    expect(last(lookupReference(api, "runsAs", "api", { targetType: "app" }).path)).toBe(api);
    expect(last(lookupReference(api, "runsAs", "db", { targetType: "resource" }).path)).toBe(child(root, "Shop", "resource", "db"));
  });

  it("`System.child` and `pkg::System.child` resolve from another system and package", async () => {
    const root = await load();
    const ledger = child(root, "Billing", "app", "ledger");
    const db = child(root, "Shop", "resource", "db");
    expect(last(lookupReference(ledger, "needs", "acme::shop::Shop.db", { targetType: "resource" }).path)).toBe(db);
    // A bare system name resolves only in the referrer's own package.
    expect(lookupReference(ledger, "needs", "Shop.db", { targetType: "resource" }).path).toBeUndefined();
  });

  it("a name of the wrong kind is reported as wrongKind, and an unknown one as nothing", async () => {
    const root = await load();
    const api = child(root, "Shop", "app", "api");
    expect(lookupReference(api, "needs", "db", { targetType: "app" }).wrongKind).toBe(child(root, "Shop", "resource", "db"));
    expect(lookupReference(api, "needs", "nothing", { targetType: "resource" })).toEqual({});
  });
});
