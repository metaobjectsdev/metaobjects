// ADR-0072 in the generated service: what its statements carry where a scenario of the shared
// tenant corpus cannot tell the difference. The corpus gates the behaviour; here are the terms two
// statements share, the refusal of an owner in a body, nested tenants, and a store with no
// interactive transaction.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { InMemoryStringSource, MetaDataLoader, type TenancySettings } from "@metaobjectsdev/metadata";
import { entityFile, serviceFile, serviceRoutesFile } from "../src/generators/index.js";
import { defineConfig, runGen } from "../src/index.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";

const field = (name: string, required = true) => ({ "field.long": { name, ...(required ? { "@required": true } : {}) } });
const reference = (name: string, fields: string, target: string) => ({ "identity.reference": { name, "@fields": fields, "@references": target } });
const table = (name: string, children: unknown[] = []) => ({
  "object.entity": {
    name,
    children: [
      { "source.rdb": { "@table": `${name.toLowerCase()}s` } },
      { "field.long": { name: "id" } },
      { "field.string": { name: "title", "@required": true, "@maxLength": 80 } },
      { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
      ...children,
    ],
  },
});

const MODEL = [
  table("Org"),
  table("Ticket", [field("orgId"), reference("org", "orgId", "Org")]),
  table("Role", [field("orgId", false), reference("org", "orgId", "Org")]),
];
const TENANCY: TenancySettings = { tenant: "acme::Org", shared: [], ownedBy: {}, sharedDefaults: ["acme::Role"] };

/** The generated service files by operation name (`updateRole`), and the transport as `routes`. */
async function service(options: Parameters<typeof serviceFile>[0] = {}, children: unknown[] = MODEL, tenancy = TENANCY): Promise<Record<string, string>> {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "acme", children } })),
  ]);
  expect(errors.map((e) => e.message)).toEqual([]);
  root.tenancy = tenancy;
  const dir = makeScratchDir("service-tenancy-");
  try {
    const run = await runGen({
      config: defineConfig({ outDir: "gen", extStyle: "none", dialect: "postgres", generators: [entityFile(), serviceFile(options), serviceRoutesFile()] }),
      metadata: root,
      projectRoot: dir,
      dryRun: true,
    });
    return Object.fromEntries(
      [...(run.rendered ?? new Map<string, string>())]
        .filter(([path]) => path.includes(join("service", "")))
        .map(([path, text]) => [path.replace(/^.*\/|\.ts$/g, ""), text]),
    );
  } finally {
    removeTree(dir);
  }
}

describe("the generated service under tenancy", () => {
  // The read already refuses another tenant's row, so no request shows that the write lost its own
  // term. It is what holds when the row changes hands between the two, or when nothing is locked.
  for (const op of ["updateRole", "deleteRole"]) {
    test(`${op} loads in the read's reach and writes in the tenant's own`, async () => {
      const text = (await service())[op]!;
      expect(text).toContain('const readable = scoped(keyCondition(roles, "id", id), tenantOrBuiltInScope(roles, "orgId", tenant));');
      expect(text).toContain('const cond = scoped(keyCondition(roles, "id", id), tenantScope(roles, "orgId", tenant));');
      expect(text).toContain("loadForWrite(tx, roles, readable,");
      expect(text).toMatch(op === "updateRole" ? /updateRow\(tx, roles, data, cond,/ : /deleteRows?\(tx, roles, cond/);
      expect(text).not.toMatch(/(updateRow|deleteRows?)\([^;]*readable/);
    });
  }

  test("the owner is no field a write body may name, so the default refuses it", async () => {
    const files = await service();
    for (const op of ["createTicket", "updateTicket", "createRole", "updateRole"]) {
      const rules = /const writeRules: WriteBodyRules = [\s\S]*?;\n/.exec(files[op]!)![0];
      expect(rules, op).toContain('"title"');
      expect(rules, op).not.toContain("orgId");
    }
  });

  test("with no interactive transaction the write carries the term itself, and the header says so", async () => {
    const files = await service({ interactiveTransactions: false });
    for (const op of ["updateTicket", "deleteTicket"]) {
      expect(files[op]!, op).toContain('const cond = scoped(keyCondition(tickets, "id", id), tenantScope(tickets, "orgId", tenant));');
      expect(files[op]!, op).toMatch(/(updateRow|deleteRows?)\(tx, tickets, (data, )?cond/);
      expect(files[op]!, op).toMatch(/two statements/i);
    }
  });

  test("a nested tenant is scoped by the field that names its tenant, not by its own key", async () => {
    const nested = [table("Org", [field("groupId"), reference("group", "groupId", "Org")]), MODEL[1]];
    const files = await service({}, nested, { tenant: "acme::Org", shared: [], ownedBy: { "acme::Org": "groupId" }, sharedDefaults: [] });
    for (const op of ["getOrg", "listOrgs", "updateOrg", "deleteOrg"]) {
      expect(files[op]!, op).toContain('tenantScope(orgs, "groupId", tenant)');
    }
  });
});
