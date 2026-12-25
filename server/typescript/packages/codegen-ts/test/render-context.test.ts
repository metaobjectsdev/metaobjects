import { describe, it, expect } from "bun:test";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { makeRenderContext } from "../src/render-context.js";
import type { ResolvedTarget } from "../src/import-path.js";
import { metaRoot } from "./_meta-build.js";

const root = metaRoot();
const baseInput = {
  dialect: "sqlite" as const, loadedRoot: root, outDir: "db/gen",
  dbImport: "../index", pkMap: new Map(), relationMap: new Map(),
};

describe("makeRenderContext — targets", () => {
  it("synthesizes a default selfTarget from outDir/outputLayout/dbImport when omitted", () => {
    const ctx = makeRenderContext({ ...baseInput, outputLayout: "package" });
    expect(ctx.selfTarget).toEqual({
      name: "default", outDir: "db/gen", importBase: undefined,
      outputLayout: "package", dbImport: "../index", runtime: true,
    });
    expect(ctx.entityModuleTarget).toEqual(ctx.selfTarget);
  });

  it("passes through explicit selfTarget + entityModuleTarget", () => {
    const em: ResolvedTarget = { name: "default", outDir: "db/gen", importBase: "@acme/db/generated", outputLayout: "package", dbImport: "../index", runtime: true };
    const web: ResolvedTarget = { name: "web", outDir: "web/gen", importBase: undefined, outputLayout: "package", dbImport: "../index", runtime: true };
    const ctx = makeRenderContext({ ...baseInput, outputLayout: "package", selfTarget: web, entityModuleTarget: em });
    expect(ctx.selfTarget.name).toBe("web");
    expect(ctx.entityModuleTarget.importBase).toBe("@acme/db/generated");
  });
});

describe("makeRenderContext — collectionName resolver", () => {
  it("defaults to always-pluralize when the knobs are omitted", () => {
    const ctx = makeRenderContext(baseInput);
    expect(ctx.collectionName("AgentConfig")).toBe("agentConfigs");
  });

  it("gives an extended object its base's variable, and a same-named object in another package its own", async () => {
    const table = (name: string) => ({ "source.rdb": { "@table": name } });
    const id = [{ "field.long": { name: "id" } }, { "identity.primary": { name: "id", "@fields": "id" } }];
    const docs = [
      { package: "a", children: [
        { "object.entity": { name: "Order", children: [table("orders"), ...id] } },
        { "object.entity": { name: "OrderListing", extends: "Order", children: [
          { "source.rdb": { "@role": "replica", "@kind": "view", "@view": "v_order_listing" } },
        ] } },
      ] },
      { package: "b", children: [{ "object.entity": { name: "OrderListing", children: [table("order_listings"), ...id] } }] },
    ].map((doc) => new InMemoryStringSource(JSON.stringify({ "metadata.root": doc })));
    const { root: loaded, errors } = await new MetaDataLoader().load(docs);
    expect(errors).toEqual([]);
    const ctx = makeRenderContext({ ...baseInput, loadedRoot: loaded });
    const listings = loaded.objects().filter((o) => o.name === "OrderListing");
    expect(listings.map((o) => ctx.collectionName(o))).toEqual(["orders", "orderListings"]);
  });

  it("honors pluralizeCollections:false", () => {
    const ctx = makeRenderContext({ ...baseInput, pluralizeCollections: false });
    expect(ctx.collectionName("AgentConfig")).toBe("agentConfig");
  });

  it("applies per-entity overrides over pluralization", () => {
    const ctx = makeRenderContext({
      ...baseInput,
      collectionNameOverrides: { AuditLog: "auditLog", LlmTierConfig: "llmTierConfig" },
    });
    expect(ctx.collectionName("AuditLog")).toBe("auditLog");
    expect(ctx.collectionName("LlmTierConfig")).toBe("llmTierConfig");
    expect(ctx.collectionName("AgentConfig")).toBe("agentConfigs");
  });
});
