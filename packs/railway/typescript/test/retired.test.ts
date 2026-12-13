// A model written for the pack's own deployment type, before 1.4.0.
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders } from "@metaobjectsdev/metadata";
import { provider as deliveryProvider } from "@metaobjectsdev/pack-delivery";
import { provider as railwayProvider } from "../src/index.js";

test("deployment.railway is refused, and the error names what replaces it and where the steps are", async () => {
  const registry = composeRegistry([...coreProviders, deliveryProvider, railwayProvider]);
  const yaml = `metadata:
  package: shop
  children:
    - deployment.railway:
        name: server-production
`;
  const { errors } = await new MetaDataLoader({ registry, strict: true }).load([new InMemoryStringSource(yaml, { id: "meta.shop.yaml", format: "yaml" })]);
  expect(errors.map((e) => (e as { code?: unknown }).code)).toEqual(["ERR_UNKNOWN_SUBTYPE"]);
  const message = errors[0]!.message;
  expect(message).toContain("Use deployment.system (or deployment.app)");
  expect(message).toContain('"emitter": "railway-ts"');
  const steps = /Migration: (\S+\.md)/.exec(message)![1]!;
  expect(existsSync(resolve(import.meta.dir, "../../../..", steps))).toBe(true);
});
