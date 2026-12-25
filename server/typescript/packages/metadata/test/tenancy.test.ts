// ADR-0072 sections 1 and 5: how each object of a model is classified under the `tenancy`
// setting, and every model the setting cannot be applied to.

import { describe, expect, test } from "bun:test";
import { MetaDataLoader } from "../src/loader/meta-data-loader.js";
import { InMemoryStringSource } from "../src/loader/meta-data-source.js";
import type { MetaRoot } from "../src/shared/meta-root.js";
import { reportShape } from "../src/core/reporting/report-shape.js";
import { reportReadModel } from "../src/core/reporting/report-read-model.js";
import { classifyTenancy, reportTenantOwner, TenancyError, tenantEntityOf, tenantOwnerFieldOf, type TenancySettings } from "../src/tenancy.js";

type Node = Record<string, Record<string, unknown>>;

const PKG = "acme";
const long = (name: string, extra: Record<string, unknown> = {}): Node => ({ "field.long": { name, ...extra } });
const str = (name: string, extra: Record<string, unknown> = {}): Node => ({ "field.string": { name, ...extra } });
const pk: Node = { "identity.primary": { name: "id", "@fields": ["id"] } };
const table = (name: string): Node => ({ "source.rdb": { "@table": name } });
const ref = (field: string, target: string): Node => ({
  "identity.reference": { name: `${field}Ref`, "@fields": [field], "@references": target },
});
const entity = (name: string, children: Node[], extra: Record<string, unknown> = {}): Node => ({
  "object.entity": { name, ...extra, children: [table(name.toLowerCase()), long("id", { "@required": true }), pk, ...children] },
});
const orgField = long("orgId", { "@required": true });

const ORG = entity("Org", [str("name")]);
const ESTATE = entity("Estate", [
  orgField, ref("orgId", "Org"), str("name"),
  { "dimension.attribute": { name: "byName", "@of": "Estate.name" } },
  { "dimension.attribute": { name: "org", "@of": "Estate.orgId" } },
  { "measure.aggregate": { name: "estates", "@agg": "count", "@of": "Estate.id" } },
]);
const ROLE = entity("Role", [long("orgId"), ref("orgId", "Org"), str("name")]);
const COUNTRY = entity("Country", [str("name")]);

async function load(children: Node[], tenancy: Partial<TenancySettings> | undefined): Promise<MetaRoot> {
  const result = await new MetaDataLoader().load([
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: PKG, children } }), { id: "t.json" }),
  ]);
  expect(result.errors.map((e) => e.message)).toEqual([]);
  if (tenancy !== undefined) {
    result.root.tenancy = { tenant: "acme::Org", shared: [], ownedBy: {}, sharedDefaults: [], ...tenancy };
  }
  return result.root;
}

const classOf = (root: MetaRoot, name: string) => classifyTenancy(root.findObject(`${PKG}::${name}`)!, root);
function refusal(root: MetaRoot, name: string): string {
  try {
    classOf(root, name);
  } catch (e) {
    expect(e).toBeInstanceOf(TenancyError);
    return (e as Error).message;
  }
  throw new Error(`${name} was classified`);
}

describe("no tenancy setting", () => {
  test("nothing is classified and nothing is refused", async () => {
    const root = await load([ORG, ESTATE, COUNTRY], undefined);
    expect(classOf(root, "Estate")).toBeUndefined();
    expect(classOf(root, "Country")).toBeUndefined();
    expect(tenantEntityOf(root)).toBeUndefined();
    expect(tenantOwnerFieldOf(root.findObject("acme::Estate")!)).toBeUndefined();
  });
});

describe("the classes", () => {
  test("tenant, owned, shared and shared defaults", async () => {
    const root = await load([ORG, ESTATE, ROLE, COUNTRY], { shared: ["acme::Country"], sharedDefaults: ["acme::Role"] });
    expect(classOf(root, "Org")).toEqual({ kind: "tenant", ownerField: "id" });
    expect(classOf(root, "Estate")).toEqual({ kind: "owned", ownerField: "orgId" });
    expect(classOf(root, "Role")).toEqual({ kind: "sharedDefaults", ownerField: "orgId" });
    expect(classOf(root, "Country")).toEqual({ kind: "shared" });
    expect(tenantEntityOf(root)?.keyField.name).toBe("id");
  });

  test("an owner field inherited through extends counts", async () => {
    const base: Node = {
      "object.entity": {
        name: "OwnedBase", abstract: true,
        children: [long("id", { "@required": true }), pk, orgField, ref("orgId", "Org")],
      },
    };
    const doc: Node = { "object.entity": { name: "Doc", extends: "OwnedBase", children: [table("docs"), str("title")] } };
    expect(classOf(await load([ORG, base, doc], {}), "Doc")).toEqual({ kind: "owned", ownerField: "orgId" });
  });

  test("two references need ownedBy", async () => {
    const transfer = entity("Transfer", [
      long("fromId", { "@required": true }), ref("fromId", "Org"), long("toId", { "@required": true }), ref("toId", "Org"),
    ]);
    expect(refusal(await load([ORG, transfer], {}), "Transfer")).toContain("tenancy.ownedBy does not name the owning field");
    const root = await load([ORG, transfer], { ownedBy: { "acme::Transfer": "fromId" } });
    expect(classOf(root, "Transfer")).toEqual({ kind: "owned", ownerField: "fromId" });
  });

  test("a tenant that holds rows inside a tenant is keyed by its self-reference", async () => {
    const org = entity("Org", [long("rootId", { "@required": true }), ref("rootId", "Org")]);
    const root = await load([org], { ownedBy: { "acme::Org": "rootId" } });
    expect(classOf(root, "Org")).toEqual({ kind: "tenant", ownerField: "rootId" });
    const optional = entity("Org", [long("rootId"), ref("rootId", "Org")]);
    expect(refusal(await load([optional], { ownedBy: { "acme::Org": "rootId" } }), "Org")).toContain("optional");
  });

  test("every level of a single-table hierarchy has the base's class", async () => {
    const base: Node = {
      "object.entity": {
        name: "Asset", "@discriminator": "kind",
        children: [
          table("assets"), long("id", { "@required": true }), pk, orgField, ref("orgId", "Org"),
          { "field.enum": { name: "kind", "@values": ["car", "house"], "@required": true } },
        ],
      },
    };
    const car: Node = { "object.entity": { name: "Car", extends: "Asset", "@discriminatorValue": "car", children: [str("plate")] } };
    expect(classOf(await load([ORG, base, car], {}), "Car")).toEqual({ kind: "owned", ownerField: "orgId" });
    expect(refusal(await load([ORG, base, car], { shared: ["acme::Car"] }), "Car")).toContain("Name 'acme::Asset'");
  });
});

describe("what nobody classified is refused", () => {
  test("no reference: the message names the object and the ways out", async () => {
    const message = refusal(await load([ORG, COUNTRY], {}), "Country");
    expect(message).toContain("'acme::Country' is not classified");
    expect(message).toContain("identity.reference");
    expect(message).toContain("tenancy.shared");
    expect(message).toContain("tenancy.sharedDefaults");
    expect(message).toContain("leave it out of this generator");
  });

  test("an optional reference on an object that is not listed", async () => {
    expect(refusal(await load([ORG, ROLE], {}), "Role")).toContain("is optional");
  });

  test("a parent that carries the tenant does not classify its child", async () => {
    const room = entity("Room", [long("estateId", { "@required": true }), ref("estateId", "Estate")]);
    expect(refusal(await load([ORG, ESTATE, room], {}), "Room")).toContain("has no reference to 'acme::Org'");
  });
});

describe("lists that contradict the model are refused", () => {
  test("shared, but owned", async () => {
    expect(refusal(await load([ORG, ESTATE], { shared: ["acme::Estate"] }), "Estate")).toContain("Remove it from the list");
  });

  test("shared, but references an owned object", async () => {
    const pin = entity("Pin", [long("estateId"), ref("estateId", "Estate")]);
    expect(refusal(await load([ORG, ESTATE, pin], { shared: ["acme::Pin"] }), "Pin")).toContain("references 'acme::Estate'");
  });

  test("sharedDefaults with a required reference, and with none", async () => {
    expect(refusal(await load([ORG, ESTATE], { sharedDefaults: ["acme::Estate"] }), "Estate")).toContain("no built-in row");
    expect(refusal(await load([ORG, COUNTRY], { sharedDefaults: ["acme::Country"] }), "Country")).toContain("one optional reference");
  });

  test("a name that is no object, and a listed tenant", async () => {
    expect(refusal(await load([ORG], { shared: ["acme::Nope"] }), "Org")).toContain("tenancy.shared names 'acme::Nope'");
    expect(refusal(await load([ORG], { tenant: "acme::Nope" }), "Org")).toContain("tenancy.tenant names 'acme::Nope'");
    expect(refusal(await load([ORG], { shared: ["acme::Org"] }), "Org")).toContain("it is the boundary");
  });
});

describe("projections", () => {
  const view = (children: Node[]): Node => ({
    "object.projection": { name: "EstateView", children: [{ "source.rdb": { "@kind": "view", "@view": "v_estate" } }, ...children] },
  });
  const id: Node = { "field.long": { name: "id", extends: "Estate.id" } };
  const viewPk: Node = { "identity.primary": { name: "id", extends: "Estate.id" } };

  test("owned when it carries the owner field, refused when it does not", async () => {
    const owner: Node = { "field.long": { name: "ownerOrg", extends: "Estate.orgId" } };
    expect(classOf(await load([ORG, ESTATE, view([id, viewPk, owner])], {}), "EstateView")).toEqual({
      kind: "owned", ownerField: "ownerOrg",
    });
    expect(refusal(await load([ORG, ESTATE, view([id, viewPk])], {}), "EstateView")).toContain("carries the tenant");
  });

  test("listed as shared while it carries a tenant is refused", async () => {
    const owner: Node = { "field.long": { name: "orgId", extends: "Estate.orgId" } };
    const root = await load([ORG, ESTATE, view([id, viewPk, owner])], { shared: ["acme::EstateView"] });
    expect(refusal(root, "EstateView")).toContain("Remove it from the list");
  });
});

describe("reports", () => {
  const report = (dimensions: string[], from = "Estate"): Node => ({
    "object.report": {
      name: "EstateCounts", "@from": from, "@dimensions": dimensions, "@measures": ["estates"],
      children: [{ "source.rdb": { "@kind": "view", "@view": "v_counts" } }],
    },
  });

  test("the owner is a leading dimension, hidden from the response and from filters", async () => {
    const root = await load([ORG, ESTATE, report(["byName"])], {});
    const r = root.findObject("acme::EstateCounts")!;
    expect(reportShape(r, root).fields.map((f) => [f.name, f.tenantOwner])).toEqual([
      ["orgId", "added"], ["byName", undefined], ["estates", undefined],
    ]);
    expect(classOf(root, "EstateCounts")).toEqual({ kind: "owned", ownerField: "orgId" });
    const field = reportReadModel(r, root).findField("orgId")!;
    expect(field.hiddenFromResponse).toBe(true);
    expect(field.attr("filterable")).toBeUndefined();
  });

  test("a listed dimension over the owner is used as it is", async () => {
    const root = await load([ORG, ESTATE, report(["byName", "org"])], {});
    const r = root.findObject("acme::EstateCounts")!;
    expect(reportShape(r, root).fields.map((f) => [f.name, f.tenantOwner])).toEqual([
      ["byName", undefined], ["org", "listed"], ["estates", undefined],
    ]);
    expect(classOf(root, "EstateCounts")).toEqual({ kind: "owned", ownerField: "org" });
  });

  test("with no tenancy the shape is the declared one", async () => {
    const root = await load([ORG, ESTATE, report(["byName"])], undefined);
    expect(reportShape(root.findObject("acme::EstateCounts")!, root).fields.map((f) => f.name)).toEqual(["byName", "estates"]);
  });

  // Its rows are the spine's, so the owner is the spine's too: an estate with no visit has no fact
  // row to read a tenant from.
  test("a report with a spine takes the owner from the spine", async () => {
    const visit = (owner: Node[]): Node => entity("Visit", [
      ...owner, long("estateId", { "@required": true }), ref("estateId", "Estate"),
      { "relationship.association": { name: "estate", "@objectRef": "Estate", "@cardinality": "one" } },
      { "dimension.attribute": { name: "estateName", "@of": "Estate.name", "@via": "Visit.estate" } },
      { "measure.aggregate": { name: "visits", "@agg": "count", "@of": "Visit.id" } },
    ]);
    const visits: Node = {
      "object.report": {
        name: "VisitCounts", "@from": "Visit", "@spine": "Visit.estate", "@dimensions": ["estateName"], "@measures": ["visits"],
        children: [{ "source.rdb": { "@kind": "view", "@view": "v_visits" } }],
      },
    };
    const root = await load([ORG, ESTATE, visit([orgField, ref("orgId", "Org")]), visits], {});
    expect(reportTenantOwner(root.findObject("acme::VisitCounts")!, root)!.rows.name).toBe("Estate");
    expect(classOf(root, "VisitCounts")).toEqual({ kind: "owned", ownerField: "orgId" });
  });

  test("listed as shared over a tenant's rows is refused", async () => {
    const root = await load([ORG, ESTATE, report(["byName"])], { shared: ["acme::EstateCounts"] });
    expect(refusal(root, "EstateCounts")).toContain("belong to tenants");
  });
});

describe("junctions", () => {
  const LABEL = entity("Label", [orgField, ref("orgId", "Org")]);
  const PROJECT = entity("Project", [
    orgField, ref("orgId", "Org"),
    { "relationship.association": { name: "labels", "@cardinality": "many", "@objectRef": "Label", "@through": "ProjectLabel" } },
  ]);
  const junction = (owner: Node[]): Node => entity("ProjectLabel", [
    ...owner, long("projectId", { "@required": true }), long("labelId", { "@required": true }),
    ref("projectId", "Project"), ref("labelId", "Label"),
  ]);
  const ownedBy = { "acme::ProjectLabel": "orgId" };
  const of = (owner: Node[], entry: Record<string, string> = ownedBy) => load([ORG, LABEL, PROJECT, junction(owner)], { ownedBy: entry });

  test("ownedBy names the plain field that carries the tenant", async () => {
    const root = await of([orgField]);
    expect(classOf(root, "ProjectLabel")).toEqual({ kind: "owned", ownerField: "orgId" });
    expect(tenantOwnerFieldOf(root.findObject("acme::ProjectLabel")!, root)).toBe("orgId");
  });

  test("with no entry it is refused, naming ownedBy", async () => {
    expect(refusal(await of([orgField], {}), "ProjectLabel")).toContain("name it in tenancy.ownedBy");
  });

  test.each([
    ["missing", [], "declares no such field"],
    ["optional", [long("orgId")], "is optional"],
    ["an array", [long("orgId", { "@required": true, isArray: true })], "is an array"],
    ["another type", [str("orgId", { "@required": true })], "is a field.string where the key of 'acme::Org' is a field.long"],
  ] as [string, Node[], string][])("a field that is %s is refused", async (_, owner, why) => {
    expect(refusal(await of(owner), "ProjectLabel")).toContain(why);
  });

  test("a plain field owns no other object", async () => {
    const root = await load([ORG, entity("Note", [orgField])], { ownedBy: { "acme::Note": "orgId" } });
    expect(refusal(root, "Note")).toContain("is no reference to 'acme::Org'");
  });

  test("with the tenant as one of its ends, that reference is the owner", async () => {
    const root = await load([
      entity("Org", [{ "relationship.association": { name: "labels", "@cardinality": "many", "@objectRef": "Label", "@through": "OrgLabel" } }]),
      LABEL,
      entity("OrgLabel", [orgField, long("labelId", { "@required": true }), ref("orgId", "Org"), ref("labelId", "Label")]),
    ], {});
    expect(classOf(root, "OrgLabel")).toEqual({ kind: "owned", ownerField: "orgId" });
  });
});
