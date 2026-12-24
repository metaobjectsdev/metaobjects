// The audit generator (`auditEvents()`): what a row may record of each object, and every project
// it refuses to write for. What the generated hook does on a real database is
// integration-tests/test/audit-events-e2e.test.ts.

import { describe, expect, test } from "bun:test";
import { InMemoryStringSource, MetaDataLoader, type MetaObject, type MetaRoot } from "@metaobjectsdev/metadata";
import { librarySources } from "@metaobjectsdev/metadata/library";
import { AUDIT_ENTRY } from "../src/audit-events-walk.js";
import { auditEvents, contractTypes, entityFile, serviceFile } from "../src/generators/index.js";
import type { Generator } from "../src/generator.js";
import { defineConfig, runGen } from "../src/index.js";
import { auditEvents as refAuditEvents } from "../src/reference/audit-events.js";
import { serviceFile as refServiceFile } from "../src/reference/service.js";
import { makeScratchDir, removeTree } from "../src/scratch-dir.js";

const pk = { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } };
const text = (name: string, attrs: Record<string, unknown> = {}, children: unknown[] = []) => ({ "field.string": { name, "@maxLength": 80, ...attrs, children } });
const secret = (name: string) => text(name, {}, [{ "view.password": { name: "form" } }]);
const vo = (name: string, children: unknown[]) => ({ "object.value": { name, children } });
const ref = (type: string, name: string, target: string, attrs: Record<string, unknown> = {}) => ({ [`field.${type}`]: { name, "@objectRef": target, ...attrs } });

const SHOP = [
  { "object.entity": { name: "Owned", abstract: true, children: [{ "field.long": { name: "id" } }, text("token"), { "field.timestamp": { name: "updatedAt", "@autoSet": "onUpdate" } }] } },
  vo("Key", [text("label"), secret("value"), text("hash")]),
  vo("Contact", [text("city"), text("pin")]),
  {
    "object.entity": {
      name: "Account", extends: "Owned",
      children: [
        { "source.rdb": { "@table": "accounts" } },
        text("title"),
        secret("password"),
        ref("object", "home", "Contact", { "@storage": "flattened" }),
        ref("object", "key", "Key", { "@storage": "jsonb" }),
        ref("object", "contact", "Contact", { "@storage": "jsonb" }),
        ref("map", "keys", "Key"),
        pk,
      ],
    },
  },
  {
    "object.entity": {
      name: "Event", "@discriminator": "kind",
      children: [{ "source.rdb": { "@table": "events" } }, { "field.long": { name: "id" } }, { "field.enum": { name: "kind", "@required": true, "@values": ["LOGIN", "CALL"] } }, pk],
    },
  },
  { "object.entity": { name: "Login", extends: "Event", "@discriminatorValue": "LOGIN", children: [text("device"), secret("code")] } },
  { "object.entity": { name: "Call", extends: "Event", "@discriminatorValue": "CALL", children: [text("number")] } },
];

const TENANT = { "object.entity": { name: "Tenant", children: [{ "source.rdb": { "@table": "tenants" } }, { "field.uuid": { name: "id" } }, { "identity.primary": { name: "pk", "@fields": "id", "@generation": "uuid" } }] } };
const OWNED_ENTRY = {
  "object.entity": {
    name: "AuditEntry", overlay: true,
    children: [
      { "field.uuid": { name: "organisationId", "@required": true } },
      { "identity.reference": { name: "organisation", "@fields": ["organisationId"], "@references": "acme::Tenant", "@enforce": false } },
    ],
  },
};
const source = (pkg: string, children: unknown[]) => new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: pkg, children } }));

async function load(children: unknown[] = SHOP, opts: { libraries?: string[]; overlay?: unknown[] } = {}): Promise<MetaRoot> {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([
    ...librarySources(opts.libraries ?? ["audit/db"]),
    source("acme", children),
    ...(opts.overlay === undefined ? [] : [source("metaobjects::audit", opts.overlay)]),
  ]);
  expect(errors.map((e) => e.message)).toEqual([]);
  root.appendOnly = [AUDIT_ENTRY];
  return root;
}

const noEntry = (e: MetaObject): boolean => e.resolutionKey() !== AUDIT_ENTRY;
const SERVICES = (): Generator[] => [entityFile(), contractTypes(), serviceFile({ filter: noEntry })];

async function run(root: MetaRoot, generators: Generator[], extra: Record<string, unknown> = {}) {
  const dir = makeScratchDir("audit-events-");
  try {
    const out = await runGen({
      config: defineConfig({ outDir: "gen", extStyle: "none", outputLayout: "package", dialect: "postgres", dbImport: "../db", generators, ...extra }),
      metadata: root, projectRoot: dir, dryRun: true,
    });
    const files = new Map([...(out.rendered ?? new Map<string, string>())].map(([path, body]) => [path.replace(/^.*?\bgen\//, ""), body]));
    return { files, warnings: out.warnings };
  } finally {
    removeTree(dir);
  }
}

describe("what a row records", () => {
  test("a credential and a field the project names never reach a row, wherever they are stored", async () => {
    const { files, warnings } = await run(await load(), [...SERVICES(), auditEvents({ omit: ["acme::Owned.token", "acme::Contact.pin", "acme::Key.hash"] })]);
    expect(warnings).toEqual([]);
    const events = files.get("acme/audit/events.ts") ?? "";
    expect(events).toContain('name: "acme::Account",');
    expect(events).toContain('recorded: ["id", "updatedAt", "title", "homeCity", "key", "contact", "keys"],');
    expect(events).toContain('leftOut: ["token", "password", "homePin"],');
    expect(events).toContain('stamps: ["updatedAt"],');
    expect(events).toContain('nested: { "key": { members: { "label": true } }, "contact": { members: { "city": true } }, "keys": { map: true, members: { "label": true } } },');
    // Each type of a shared table: the columns of them all, less every type's credentials.
    expect(events.match(/recorded: \["id", "kind", "number", "device"\],\n\s+leftOut: \["code"\],/g)).toHaveLength(2);
    expect(events).toContain("export function auditAcmeEvents<A>(options: AuditOptions<A>, own?: AcmeEvents<A>): AcmeEvents<A> {");
  });

  test("a value object with nothing to leave out is recorded whole", async () => {
    const { files } = await run(await load(), [...SERVICES(), auditEvents({ omit: ["acme::Account.homePin"] })]);
    // The flat name is the value object's own member, so it is left out where that is stored too.
    expect(files.get("acme/audit/events.ts")).toContain('"contact": { members: { "city": true } }');
    const whole = (await run(await load(), [...SERVICES(), auditEvents()])).files.get("acme/audit/events.ts") ?? "";
    expect(whole).not.toContain('"contact": { members');
    expect(whole).toContain('"key": { members: { "label": true, "hash": true } }');
  });

  test("a value object that contains itself ends", async () => {
    const node = vo("Node", [text("label"), secret("pin"), ref("object", "next", "Node", { "@storage": "jsonb" })]);
    const holder = { "object.entity": { name: "Tree", children: [{ "source.rdb": { "@table": "trees" } }, { "field.long": { name: "id" } }, ref("object", "top", "Node", { "@storage": "jsonb" }), pk] } };
    const { files } = await run(await load([node, holder]), [...SERVICES(), auditEvents()]);
    expect(files.get("acme/audit/events.ts")).toContain('nested: { "top": { members: { "label": true } } },');
  });

  test("the reference template writes the same files as the built-in", async () => {
    for (const layout of ["flat", "package"] as const) {
      const built = await run(await load(), [...SERVICES(), auditEvents()], { outputLayout: layout });
      const reference = await run(await load(), [entityFile(), contractTypes(), refServiceFile({ filter: noEntry }), refAuditEvents({ runtimeImport: "@metaobjectsdev/runtime-ts" })], { outputLayout: layout });
      const audit = (files: Map<string, string>) => [...files].filter(([path]) => path.includes("audit/e"));
      expect(audit(built.files).map(([path]) => path).sort()).toEqual(["acme/audit/events.ts", "audit/entry.ts"]);
      expect(audit(reference.files)).toEqual(audit(built.files));
    }
  });

  test("a run that selects one entity still writes every object's rows", async () => {
    const dir = makeScratchDir("audit-events-");
    try {
      const out = await runGen({
        config: defineConfig({ outDir: "gen", extStyle: "none", dialect: "postgres", dbImport: "../db", generators: [...SERVICES(), auditEvents()] }),
        metadata: await load(), projectRoot: dir, dryRun: true, entityFilter: ["Call"],
      });
      const events = [...(out.rendered ?? new Map<string, string>())].find(([path]) => path.endsWith("acme/audit/events.ts"))?.[1] ?? "";
      expect(events).toContain('"Account": {');
    } finally {
      removeTree(dir);
    }
  });
});

describe("what it refuses", () => {
  const refused = async (root: MetaRoot, generators: Generator[]): Promise<string> => {
    try {
      await run(root, generators);
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
    return "";
  };

  test("an audit table that is not append-only, with the entry to add", async () => {
    const root = await load();
    root.appendOnly = undefined;
    expect(await refused(root, [...SERVICES(), auditEvents()])).toContain('"appendOnly": ["metaobjects::audit::AuditEntry"]');
  });

  test("a model without the table", async () => {
    for (const libraries of [[], ["audit"]]) {
      const root = await load(SHOP, { libraries });
      if (libraries.length === 0) root.appendOnly = undefined;
      expect(await refused(root, [...SERVICES(), auditEvents()])).toContain('Add "audit/db" to "libraries"');
    }
  });

  test("an entity module that is not generated", async () => {
    expect(await refused(await load(), [entityFile({ filter: noEntry }), contractTypes(), serviceFile({ filter: noEntry }), auditEvents()])).toContain("Widen the entity-module generator's filter");
  });

  test("no service, a service from an older copy, and one with no write hook", async () => {
    expect(await refused(await load(), [entityFile(), auditEvents()])).toContain("Add serviceFile()");
    const { provides: _provides, ...older } = serviceFile({ filter: noEntry });
    expect(await refused(await load(), [entityFile(), contractTypes(), older, auditEvents()])).toContain("eject it again");
    expect(await refused(await load(), [entityFile(), contractTypes(), serviceFile({ filter: noEntry, interactiveTransactions: false }), auditEvents()])).toContain("have no write hook");
  });

  test("a service that would offer a create of an audit row", async () => {
    expect(await refused(await load(), [entityFile(), contractTypes(), serviceFile(), auditEvents()])).toContain(`filter: (e) => e.resolutionKey() !== "${AUDIT_ENTRY}"`);
  });

  test("an omit that names nothing", async () => {
    expect(await refused(await load(), [...SERVICES(), auditEvents({ omit: ["acme::Account.tokn"] })])).toContain("has no such field. It has: id, token,");
    for (const entry of ["acme::Acount.token", "token"]) {
      expect(await refused(await load(), [...SERVICES(), auditEvents({ omit: [entry] })])).toContain("the model has no such object");
    }
  });

  test("under tenancy, a table whose rows belong to no organisation, with the overlay to add", async () => {
    const order = { "object.entity": { name: "Order", children: [
      { "source.rdb": { "@table": "orders" } }, { "field.long": { name: "id" } }, text("title"), pk,
      { "field.uuid": { name: "tenantId", "@required": true } },
      { "identity.reference": { name: "tenant", "@fields": ["tenantId"], "@references": "acme::Tenant" } },
    ] } };
    const tenancy = { tenant: "acme::Tenant", shared: [] as string[], sharedDefaults: [] as string[], ownedBy: {} };
    const onlyOrders = (): Generator[] => [entityFile(), contractTypes(), serviceFile({ filter: (e) => e.name === "Order" }), auditEvents()];
    for (const shared of [[], [AUDIT_ENTRY]]) {
      const root = await load([TENANT, order]);
      root.tenancy = { ...tenancy, shared };
      const message = await refused(root, onlyOrders());
      expect(message).toContain("does not say which tenant owns it");
      expect(message).toContain(JSON.stringify(OWNED_ENTRY));
    }
    // The overlay the message prints is the whole fix.
    const root = await load([TENANT, order], { overlay: [OWNED_ENTRY] });
    root.tenancy = tenancy;
    const { files } = await run(root, onlyOrders());
    expect(files.get("acme/audit/events.ts")).toContain("ctx.tx, ctx.tenant");
    expect(files.get("audit/entry.ts")).not.toContain("organisation?(event");
  });
});
