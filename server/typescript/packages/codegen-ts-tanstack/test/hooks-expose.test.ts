// The mutation hooks follow the verbs the run's routes generators mount: a hook for a route
// the project chose not to `expose` compiles, and answers 404 the first time it is called.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGen, defineConfig, type Generator } from "@metaobjectsdev/codegen-ts";
import { entityFile, routesFile, routesFileHono } from "@metaobjectsdev/codegen-ts/generators";
import { InMemoryStringSource, MetaDataLoader, type MetaObject } from "@metaobjectsdev/metadata";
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

const mutations = (src: string): string[] =>
  [...src.matchAll(/export function use(Create|Update|Delete)\w+/g)].map((m) => m[1]!);
const ALL = ["Create", "Update", "Delete"];
const only = (...names: string[]) => (e: MetaObject) => names.includes(e.name);

describe("mutation hooks follow the exposed routes", () => {
  test("a read-only entity gets its query hooks and no mutation hook", async () => {
    const hooks = await hooksWith([routesFile({ expose: (e) => (e.name === "Order" ? ["list", "get"] : undefined) })]);
    expect(mutations(hooks.Order)).toEqual([]);
    expect(hooks.Order).toContain("export function useOrder(");
    expect(hooks.Order).toContain("export function useOrders(");
    // No import is left behind for a hook that is not there.
    expect(hooks.Order).not.toMatch(/OrderInsert|OrderUpdate|useMutation|useQueryClient|UseMutation/);
    expect(mutations(hooks.Customer)).toEqual(ALL);
  });

  test("each write verb is decided on its own", async () => {
    const hooks = await hooksWith([routesFile({ expose: ["list", "get", "update"] })]);
    expect(mutations(hooks.Order)).toEqual(["Update"]);
    expect(hooks.Order).toContain("OrderUpdate");
    expect(hooks.Order).not.toContain("OrderInsert");
  });

  test("the Hono routes generator's expose counts the same way", async () => {
    const hooks = await hooksWith([routesFileHono({ expose: ["list", "get", "create"] })]);
    expect(mutations(hooks.Order)).toEqual(["Create"]);
  });

  test("a TPH subtype's hooks follow the base's expose, as its routes do", async () => {
    const hooks = await hooksWith([routesFile({ expose: (e) => (e.name === "Auth" ? ["list", "get", "create"] : undefined) })]);
    expect(mutations(hooks.Auth)).toEqual(["Create"]);
    expect(hooks.Auth).toContain("export function useBridgeAuth(");
  });

  test("several routes generators are read together", async () => {
    const hooks = await hooksWith([
      routesFile({ expose: ["list", "get"] }),
      routesFileHono({ filter: only("Customer") }),
    ]);
    expect(mutations(hooks.Order)).toEqual([]);
    expect(mutations(hooks.Customer)).toEqual(ALL);
  });

  test("with no expose set, the output does not change", async () => {
    const plain = await hooksWith([]);
    expect(mutations(plain.Order)).toEqual(ALL);
    expect(await hooksWith([routesFile()])).toEqual(plain);
    // A filter says which entities this generator writes, not which routes the project has.
    expect(await hooksWith([routesFile({ filter: only("Customer") })])).toEqual(plain);
    expect(await hooksWith([routesFile({ filter: only("Customer"), expose: CRUD })])).toEqual(plain);
  });

  test("an entity the service routes serve keeps its mutation hooks", async () => {
    const serviceRoutes: Generator = { name: "service-routes", filter: only("Order"), generate: () => [] };
    const hooks = await hooksWith([routesFile({ expose: ["list", "get"] }), serviceRoutes]);
    expect(mutations(hooks.Order)).toEqual(ALL);
    expect(mutations(hooks.Customer)).toEqual([]);
  });
});

const CRUD = ["list", "get", "create", "update", "delete"] as const;
