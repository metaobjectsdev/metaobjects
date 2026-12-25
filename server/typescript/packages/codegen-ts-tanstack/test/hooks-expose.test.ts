// `expose` says which routes the routes generators mount, not which routes the project has: an
// application may serve a verb itself at the same path, and its generated hook calls that route.
// So `expose` never changes the hooks.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGen, defineConfig, type Generator } from "@metaobjectsdev/codegen-ts";
import { entityFile, routesFile, routesFileHono } from "@metaobjectsdev/codegen-ts/generators";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { tanstackQuery } from "../src/index.js";

const table = (name: string) => ({ "source.rdb": { "@table": name } });
const id = [
  { "field.long": { name: "id" } },
  { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
];
const META = JSON.stringify({
  "metadata.root": {
    package: "shop",
    children: [
      { "object.entity": { name: "Order", children: [table("orders"), { "field.string": { name: "note" } }, ...id] } },
      { "object.entity": { name: "Customer", children: [table("customers"), { "field.string": { name: "name" } }, ...id] } },
      { "object.entity": { name: "Auth", "@discriminator": "type", children: [
        table("auths"), { "field.enum": { name: "type", "@values": ["Bridge"] } }, ...id,
      ] } },
      { "object.entity": { name: "BridgeAuth", extends: "Auth", "@discriminatorValue": "Bridge",
        children: [{ "field.int": { name: "quantity" } }] } },
    ],
  },
});

let tmp: string;
beforeEach(() => { tmp = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "hooks-expose-")); });
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); });

/** The hooks files a run with these routes generators writes. */
async function hooksWith(routes: Generator[]): Promise<Record<"Order" | "Customer" | "Auth", string>> {
  const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(META)]);
  expect(errors).toEqual([]);
  await runGen({
    config: defineConfig({
      outDir: tmp, extStyle: "none", dbImport: "../db", dialect: "sqlite", outputLayout: "flat",
      generators: [entityFile(), ...routes, tanstackQuery()],
    }),
    metadata: root,
  });
  const read = (name: string) => readFileSync(join(tmp, `${name}.hooks.ts`), "utf-8");
  return { Order: read("Order"), Customer: read("Customer"), Auth: read("Auth") };
}

describe("the generated hooks do not depend on the routes generators' expose", () => {
  test("an entity whose expose leaves out delete still gets its delete hook", async () => {
    const hooks = await hooksWith([routesFile({ expose: ["list", "get", "create", "update"] })]);
    expect(hooks.Order).toContain("export function useDeleteOrder(");
    expect(hooks.Customer).toContain("export function useDeleteCustomer(");
    // A TPH subtype's hooks are in its base's file.
    expect(hooks.Auth).toContain("export function useDeleteBridgeAuth(");
  });

  test("the hook files are the same whatever the routes generators expose", async () => {
    const plain = await hooksWith([]);
    expect(await hooksWith([routesFile()])).toEqual(plain);
    expect(await hooksWith([routesFile({ expose: ["list", "get"] })])).toEqual(plain);
    expect(await hooksWith([routesFile({ expose: (e) => (e.name === "Order" ? [] : undefined) })])).toEqual(plain);
    expect(await hooksWith([routesFileHono({ expose: ["list"] })])).toEqual(plain);
  });
});
