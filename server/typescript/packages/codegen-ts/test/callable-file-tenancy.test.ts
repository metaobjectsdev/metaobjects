// ADR-0072 on the callable wrapper: rows that carry a tenant are read for one tenant, which the
// wrapper takes as a required argument and hands to the procedure when its parameters name it.

import { describe, expect, test } from "bun:test";
import { InMemoryStringSource, MetaDataLoader, type MetaObject, type TenancySettings } from "@metaobjectsdev/metadata";
import { renderCallableFile } from "../src/templates/callable-file.js";

const field = (name: string, required = true) => ({ "field.long": { name, ...(required ? { "@required": true } : {}) } });
const table = (name: string, children: unknown[]) => ({
  "object.entity": {
    name,
    children: [{ "source.rdb": { "@table": name.toLowerCase() } }, field("id"), { "identity.primary": { name: "pk", "@fields": "id" } }, ...children],
  },
});
const owner = { "identity.reference": { name: "org", "@fields": "orgId", "@references": "Org" } };
const proc = (name: string, parameterRef: string, children: unknown[]) => ({
  "object.projection": {
    name,
    children: [{ "source.rdb": { "@kind": "tableFunction", "@function": `fn_${name.toLowerCase()}`, "@parameterRef": parameterRef } }, ...children],
  },
});

const MODEL = [
  table("Org", []),
  table("Ticket", [field("orgId"), owner]),
  table("Role", [field("orgId", false), owner]),
  { "object.value": { name: "SinceInput", children: [field("since")] } },
  { "object.value": { name: "OrgInput", children: [field("orgId"), field("since")] } },
  proc("RecentTickets", "SinceInput", [{ "field.long": { name: "id", extends: "Ticket.id" } }, { "field.long": { name: "orgId", extends: "Ticket.orgId" } }]),
  proc("OrgTickets", "OrgInput", [{ "field.long": { name: "id", extends: "Ticket.id" } }, { "field.long": { name: "orgId", extends: "Ticket.orgId" } }]),
  proc("RecentRoles", "SinceInput", [{ "field.long": { name: "id", extends: "Role.id" } }, { "field.long": { name: "orgId", extends: "Role.orgId" } }]),
  proc("Ownerless", "SinceInput", [{ "field.long": { name: "id", extends: "Ticket.id" } }]),
];

async function render(name: string, tenancy?: TenancySettings): Promise<string> {
  const json = JSON.stringify({ "metadata.root": { package: "acme", children: MODEL } });
  const { root, errors } = await new MetaDataLoader().load([new InMemoryStringSource(json)]);
  expect(errors.map((e) => e.message)).toEqual([]);
  if (tenancy !== undefined) root.tenancy = tenancy;
  return renderCallableFile(root.children().find((c) => c.name === name) as MetaObject);
}

const TENANCY = { tenant: "acme::Org", shared: [], ownedBy: {}, sharedDefaults: ["acme::Role"] } as TenancySettings;

describe("callable-file under tenancy", () => {
  test("an owned result takes the tenant and keeps only its rows", async () => {
    const out = await render("RecentTickets", TENANCY);
    expect(out).toContain("tenantId: number, args: SinceInput)");
    expect(out).toContain('(${args.since}) WHERE ${sql.identifier("org_id")} = ${tenantId}`');
  });

  test("a parameter with the owner's name is the tenant, and the caller cannot pass it", async () => {
    const out = await render("OrgTickets", TENANCY);
    expect(out).toContain('args: Omit<OrgInput, "orgId">');
    expect(out).toContain("(${tenantId}, ${args.since}) WHERE");
  });

  test("a shared-defaults result keeps the built-in rows too", async () => {
    expect(await render("RecentRoles", TENANCY)).toContain(
      ' WHERE (${sql.identifier("org_id")} = ${tenantId} OR ${sql.identifier("org_id")} IS NULL)`',
    );
  });

  test("a result without the owner is refused, unless it is listed as shared", async () => {
    await expect(render("Ownerless", TENANCY)).rejects.toThrow("acme::Ownerless");
    expect(await render("Ownerless", { ...TENANCY, shared: ["acme::Ownerless"] })).not.toContain("tenantId");
  });

  test("a project with no tenancy gets no tenant", async () => {
    expect(await render("RecentTickets")).not.toContain("tenant");
  });
});
