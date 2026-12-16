// A model written for the pack's own vocabulary, before 1.4.0: each retired name is refused, and
// the error names what replaces it and where the steps are.
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders } from "@metaobjectsdev/metadata";
import { provider as configProvider } from "@metaobjectsdev/pack-config";
import { provider as deliveryProvider } from "@metaobjectsdev/pack-delivery";
import { provider as cloudflareProvider } from "../src/index.js";

async function refusal(children: string): Promise<{ codes: unknown[]; message: string }> {
  const registry = composeRegistry([...coreProviders, deliveryProvider, configProvider, cloudflareProvider]);
  const yaml = `metadata:\n  package: shop\n  children:\n${children}`;
  const { errors } = await new MetaDataLoader({ registry, strict: true }).load([
    new InMemoryStringSource(yaml, { id: "meta.shop.yaml", format: "yaml" }),
  ]);
  return { codes: errors.map((e) => (e as { code?: unknown }).code), message: errors.map((e) => e.message).join("\n") };
}

/** In a system, so an app or resource is where it may be. */
const inSystem = (node: string): string => `    - system.software:\n        name: Shop\n        children:\n${node}`;

// [what, the YAML, its code, a phrase of the replacement]
const RETIRED: readonly (readonly [string, string, string, string])[] = [
  ["deployment.worker", "    - deployment.worker:\n        name: shop-production\n", "ERR_UNKNOWN_SUBTYPE", '"emitter": "wrangler"'],
  ["deployment.pages", "    - deployment.pages:\n        name: docs-production\n", "ERR_UNKNOWN_SUBTYPE", '"emitter": "wrangler"'],
  ["cloudflare.d1", "    - cloudflare.d1:\n        name: db\n", "ERR_UNKNOWN_TYPE", 'a resource.rdb granted to the app\'s role, with "product": "cloudflare-d1"'],
  ["cloudflare.kv", "    - cloudflare.kv:\n        name: cache\n", "ERR_UNKNOWN_TYPE", '"product": "cloudflare-kv"'],
  ["cloudflare.r2", "    - cloudflare.r2:\n        name: photos\n", "ERR_UNKNOWN_TYPE", '"product": "cloudflare-r2"'],
  ["cloudflare.queue", "    - cloudflare.queue:\n        name: events\n", "ERR_UNKNOWN_TYPE", '"product": "cloudflare-queues"'],
  ["cloudflare.ratelimit", "    - cloudflare.ratelimit:\n        name: perIp\n", "ERR_UNKNOWN_TYPE", "a `ratelimits` entry added by hand to the Worker's wrangler.jsonc"],
  ["vault.infisical", "    - vault.infisical:\n        name: keys\n", "ERR_UNKNOWN_TYPE", "secrets.stores in .metaobjects/settings.json"],
  ["scope.env", "    - scope.env:\n        name: dev\n", "ERR_UNKNOWN_TYPE", "a store in secrets.stores"],
  ["resource.database", inSystem("          - resource.database:\n              name: db\n"), "ERR_UNKNOWN_SUBTYPE", "resource.rdb"],
  ["resource.bucket", inSystem("          - resource.bucket:\n              name: photos\n"), "ERR_UNKNOWN_SUBTYPE", "resource.objectStore"],
  ["resource.keyvalue", inSystem("          - resource.keyvalue:\n              name: cache\n"), "ERR_UNKNOWN_SUBTYPE", "resource.keyValue"],
  ["@needs", inSystem("          - resource.rdb:\n              name: db\n          - app.service:\n              name: api\n              '@needs': [db]\n"), "ERR_UNKNOWN_ATTR", "a grant on the role in the app's @runsAs"],
  ["@settings", inSystem("          - app.service:\n              name: api\n              '@settings': [Mail]\n"), "ERR_UNKNOWN_ATTR", "environments.<environment>.variables.<app>"],
  ["@engine", inSystem("          - resource.rdb:\n              name: db\n              '@engine': postgres\n"), "ERR_UNKNOWN_ATTR", '"product" in resourceDefaults'],
  ["@managedBy", inSystem("          - resource.rdb:\n              name: db\n              '@managedBy': platform\n"), "ERR_UNKNOWN_ATTR", '"product" in resourceDefaults'],
];

describe("the vocabulary 1.4.0 retired", () => {
  for (const [what, yaml, code, replacement] of RETIRED) {
    test(`${what} is refused, and the error names what replaces it and where the steps are`, async () => {
      const { codes, message } = await refusal(yaml);
      expect(codes).toEqual([code]);
      expect(message).toContain("retired in 1.4.0");
      expect(message).toContain(replacement);
      const steps = /Migration: (\S+\.md)/.exec(message)![1]!;
      expect(steps).toBe("packs/cloudflare/CHANGELOG.md");
      expect(existsSync(resolve(import.meta.dir, "../../../..", steps))).toBe(true);
    });
  }
});
