// #484: an M:N whose TARGET is a TPH base serves shared-table rows of every subtype, so a
// credential declared by a SUBTYPE is hidden from the traversal too (the route-level option
// is the only thing between the column and the wire).

import { describe, test, expect } from "bun:test";
import { MetaDataLoader, InMemoryStringSource, type MetaObject, type MetaRoot } from "@metaobjectsdev/metadata";
import { routesFile } from "../src/generators/routes-file.js";
import { makeRenderContext } from "../src/render-context.js";
import { buildPkMap } from "../src/pk-resolver.js";
import { buildRelationMap } from "../src/relation-resolver.js";
import type { EmittedFile, GenContext } from "../src/generator.js";

const MODEL = {
  "metadata.root": {
    package: "acme::auth",
    children: [
      { "object.entity": { name: "Payer", children: [
        { "source.rdb": { "@table": "payers" } },
        { "field.long": { name: "id" } },
        { "relationship.association": { name: "auths", "@cardinality": "many", "@objectRef": "Auth", "@through": "PayerAuth" } },
        { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
      ]}},
      { "object.entity": { name: "Auth", "@discriminator": "type", children: [
        { "source.rdb": { "@table": "auths" } },
        { "field.long": { name: "id" } },
        { "field.enum": { name: "type", "@values": ["Bridge", "Coupon"] } },
        { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
      ]}},
      { "object.entity": { name: "BridgeAuth", extends: "Auth", "@discriminatorValue": "Bridge", children: [
        { "field.string": { name: "pinHash", children: [{ "view.password": {} }] } },
      ]}},
      { "object.entity": { name: "CouponAuth", extends: "Auth", "@discriminatorValue": "Coupon", children: [
        { "field.int": { name: "couponCents" } },
      ]}},
      { "object.entity": { name: "PayerAuth", children: [
        { "source.rdb": { "@table": "payer_auths" } },
        { "field.long": { name: "payerId", "@required": true } },
        { "field.long": { name: "authId", "@required": true } },
        { "identity.primary": { name: "pk", "@fields": ["payerId", "authId"] } },
        { "identity.reference": { name: "fkPayer", "@fields": "payerId", "@references": "Payer" } },
        { "identity.reference": { name: "fkAuth", "@fields": "authId", "@references": "Auth" } },
      ]}},
    ],
  },
};

// A TPH base whose subtypes share `token` and `memo`: plain on AThing, marked on BThing.
const SHARED_COLUMN_MODEL = {
  "metadata.root": {
    package: "acme::things",
    children: [
      { "object.entity": { name: "Thing", "@discriminator": "kind", children: [
        { "source.rdb": { "@table": "things" } },
        { "field.long": { name: "id" } },
        { "field.enum": { name: "kind", "@values": ["A", "B"] } },
        { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
      ]}},
      { "object.entity": { name: "AThing", extends: "Thing", "@discriminatorValue": "A", children: [
        { "field.string": { name: "token" } },
        { "field.string": { name: "memo" } },
      ]}},
      { "object.entity": { name: "BThing", extends: "Thing", "@discriminatorValue": "B", children: [
        { "field.string": { name: "token", children: [{ "view.password": {} }] } },
        { "field.string": { name: "memo", "@formExclude": true } },
      ]}},
    ],
  },
};

async function loadModel(model: object = MODEL): Promise<MetaRoot> {
  const result = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify(model), { id: "tph-m2m-credential.json" }),
  ]);
  expect(result.errors.map((e) => e.message)).toEqual([]);
  return result.root;
}

async function generate(root: MetaRoot): Promise<EmittedFile[]> {
  const renderContext = makeRenderContext({ outputLayout: "flat",
    dialect: "postgres",
    loadedRoot: root,
    outDir: "/x",
    dbImport: "./db",
    pkMap: buildPkMap(root),
    relationMap: buildRelationMap(root),
    includeNames: true,
  });
  const gen = routesFile();
  const genCtx: GenContext = {
    entities: root.objects(),
    loadedRoot: root,
    matches: (e: MetaObject) => gen.filter?.(e) ?? true,
    projectRoot: "/x",
    config: { outputLayout: "flat", outDir: "/x", extStyle: "none", dbImport: "./db", dialect: "postgres" } as never,
    renderContext,
    warn: () => {},
  };
  return await gen.generate(genCtx);
}

/** An emitted file with its whitespace collapsed, so assertions survive the formatter. */
function fileNamed(files: EmittedFile[], path: string): string {
  const f = files.find((x) => x.path === path);
  if (f === undefined) throw new Error(`no emitted file ${path}; got ${files.map((x) => x.path).join(", ")}`);
  return f.content.replace(/\s+/g, " ");
}

/** One `mountM2mRoute({...})` call, selected by its relationName. */
function m2mMount(src: string, relationName: string): string {
  const m = new RegExp(`mountM2mRoute\\(\\{(?:(?!mountM2mRoute).)*?relationName: "${relationName}"(?:(?!mountM2mRoute).)*?\\}\\);`).exec(src);
  if (m === null) throw new Error(`no mountM2mRoute for "${relationName}" in: ${src.slice(0, 400)}`);
  return m[0];
}


describe("M:N onto a TPH base target (#484)", () => {
  test("the traversal hides a credential declared on a subtype of the target", async () => {
    const routes = fileNamed(await generate(await loadModel()), "Payer.routes.ts");
    expect(m2mMount(routes, "auths")).toContain('hiddenColumns: ["pinHash"]');
  });
});

describe("a TPH column marked on one subtype only (#484)", () => {
  test("every subtype mount hides and ignores it", async () => {
    const routes = fileNamed(await generate(await loadModel(SHARED_COLUMN_MODEL)), "Thing.routes.ts");
    for (const segment of ["/a", "/b"]) {
      const start = routes.indexOf(`path: Thing.$path + "${segment}"`);
      expect(start).toBeGreaterThan(-1);
      const mount = routes.slice(start, routes.indexOf("});", start));
      expect(mount).toContain('hiddenColumns: ["token"]');
      expect(mount).toContain('writeDeniedColumns: ["token", "memo"]');
    }
  });
});

describe("M:N onto one subtype of a hierarchy", () => {
  const model = structuredClone(MODEL) as { "metadata.root": { children: Record<string, { name: string; children: unknown[] }>[] } };
  const payer = model["metadata.root"].children[0]!["object.entity"]!;
  payer.children.push({ "relationship.association": { name: "coupons", "@cardinality": "many", "@objectRef": "CouponAuth", "@through": "PayerCoupon" } });
  model["metadata.root"].children.push({ "object.entity": { name: "PayerCoupon", children: [
    { "source.rdb": { "@table": "payer_coupons" } },
    { "field.long": { name: "payerId", "@required": true } },
    { "field.long": { name: "couponId", "@required": true } },
    { "identity.primary": { name: "pk", "@fields": ["payerId", "couponId"] } },
    { "identity.reference": { name: "fkPayer", "@fields": "payerId", "@references": "Payer" } },
    { "identity.reference": { name: "fkCoupon", "@fields": "couponId", "@references": "CouponAuth" } },
  ]}});

  test("the traversal takes the column options of the whole hierarchy", async () => {
    const routes = fileNamed(await generate(await loadModel(model)), "Payer.routes.ts");
    expect(m2mMount(routes, "coupons")).toContain('hiddenColumns: ["pinHash"]');
  });
});
