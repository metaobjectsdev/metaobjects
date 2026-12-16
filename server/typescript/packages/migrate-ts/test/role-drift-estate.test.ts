// `meta verify --db` reads the model's roles, grants and owners on the database the verified
// objects' sources name (round 2 design slice 12). The database side runs on a real PostgreSQL in
// cli/test/verify-db-roles.test.ts; these cover what the model is read as.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { ERR_VERIFY_ROLES_RESOURCES_MIXED, roleDriftEstate } from "../src/role-drift.js";

const FIXTURES = join(import.meta.dir, "../../../../../fixtures/conformance");

async function loadFixture(name: string): Promise<MetaRoot> {
  const result = await MetaDataLoader.fromDirectory(join(FIXTURES, name, "input"));
  if (result.errors.length > 0) throw new Error(result.errors.map((e) => e.message).join("\n"));
  return result.root as MetaRoot;
}

async function load(children: unknown[]): Promise<MetaRoot> {
  const result = await MetaDataLoader.fromString(JSON.stringify({ "metadata.root": { package: "acme::fit", children } }), "json");
  if (result.errors.length > 0) throw new Error(result.errors.map((e) => e.message).join("\n"));
  return result.root as MetaRoot;
}

const entity = (name: string, source: Record<string, unknown>) => ({
  "object.entity": {
    name,
    children: [{ "source.rdb": source }, { "field.long": { name: "id" } }, { "identity.primary": { name: "pk", "@fields": ["id"] } }],
  },
});

describe("roleDriftEstate", () => {
  test("the roles, schemas, owners and privileges the model grants on the database its sources name", async () => {
    const estate = roleDriftEstate(await loadFixture("systems-grants-and-sources"));
    expect(estate?.resource.name).toBe("db");
    expect(estate?.roles.map((r) => [r.name, r.login])).toEqual([
      ["parcels_api", true],
      ["parcels_exporter", true],
      ["parcels_migrator", true],
      ["parcels_support", false],
    ]);
    // No @schemas on the resource: the schemas its grants name.
    expect([...(estate?.schemas ?? [])].sort()).toEqual(["app", "reporting"]);
    expect(estate?.databaseOwner).toBe("parcels_migrator");
    expect([...(estate?.schemaOwners ?? [])]).toEqual([
      ["app", "parcels_migrator"],
      ["reporting", "parcels_migrator"],
    ]);
    const api = estate?.privileges.get("parcels_api")?.get("app");
    expect([...(api?.table ?? [])]).toEqual(["SELECT", "INSERT", "UPDATE", "DELETE"]);
    expect([...(api?.sequence ?? [])]).toEqual(["USAGE", "SELECT"]);
    expect([...(estate?.privileges.get("parcels_exporter")?.get("reporting")?.table ?? [])]).toEqual(["SELECT", "MAINTAIN"]);
    expect(estate?.privileges.get("parcels_migrator")).toBeUndefined();
    expect(estate?.maintain).toBe(true);
    expect(estate?.problems).toEqual([]);
  });

  test("a database no grant names is not judged, and neither is a model whose sources name none", async () => {
    const system = { "system.software": { name: "Fit", children: [{ "resource.rdb": { name: "db" } }] } };
    expect(roleDriftEstate(await load([system, entity("Member", { "@resource": "Fit.db", "@table": "members" })]))).toBeUndefined();
    expect(roleDriftEstate(await load([entity("Member", { "@table": "members" })]))).toBeUndefined();
  });

  test("a member of a group that holds a grant is one of the database's roles", async () => {
    const system = {
      "system.software": {
        name: "Fit",
        children: [
          { "resource.rdb": { name: "db" } },
          { "role.group": { name: "readers", children: [{ "grant.rdb": { "@resource": "db", "@access": "read" } }] } },
          { "role.user": { name: "ana", "@memberOf": ["readers"] } },
          { "role.service": { name: "unrelated" } },
        ],
      },
    };
    const estate = roleDriftEstate(await load([system, entity("Member", { "@resource": "Fit.db", "@table": "members" })]));
    expect(estate?.roles.map((r) => [r.name, r.memberOf])).toEqual([
      ["fit_ana", ["fit_readers"]],
      ["fit_readers", []],
    ]);
    expect(estate?.schemas).toEqual(["public"]);
    expect(estate?.databaseOwner).toBeUndefined();
  });

  test("two owners of one schema are a finding, not a guess", async () => {
    const owner = (name: string) => ({ "role.service": { name, children: [{ "grant.rdb": { "@resource": "db", "@schema": "app", "@access": "owner" } }] } });
    const system = { "system.software": { name: "Fit", children: [{ "resource.rdb": { name: "db" } }, owner("a"), owner("b")] } };
    const estate = roleDriftEstate(await load([system, entity("Member", { "@resource": "Fit.db", "@schema": "app", "@table": "members" })]));
    expect(estate?.problems).toEqual(["the model names 2 owners of schema app (fit_a, fit_b); a schema has one owner."]);
  });

  test("objects in two databases that both declare roles are refused: one run connects to one", async () => {
    const reader = { "role.service": { name: "r", children: [{ "grant.rdb": { "@resource": "one", "@access": "read" } }, { "grant.rdb": { "@resource": "two", "@access": "read" } }] } };
    const system = { "system.software": { name: "Fit", children: [{ "resource.rdb": { name: "one" } }, { "resource.rdb": { name: "two" } }, reader] } };
    const root = await load([system, entity("A", { "@resource": "Fit.one", "@table": "a" }), entity("B", { "@resource": "Fit.two", "@table": "b" })]);
    expect(() => roleDriftEstate(root)).toThrow(ERR_VERIFY_ROLES_RESOURCES_MIXED);
    // migrate.scope narrows the run to one database's objects.
    expect(roleDriftEstate(root, { governs: (fqn) => fqn === "acme::fit::A" })?.resource.name).toBe("one");
  });
});
