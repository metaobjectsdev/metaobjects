// Provisioning SQL for @appendOnly tables: leaves out UPDATE, DELETE and TRUNCATE whatever
// the role asks for, while schemas without append-only tables stay unchanged.
import { describe, expect, test } from "bun:test";
import { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders, type MetaRoot } from "@metaobjectsdev/metadata";
import { provider as deliveryProvider, provisioningSql } from "../src/index.js";

const MODEL = {
  "metadata.root": {
    package: "acme::ledger",
    children: [
      {
        "system.software": {
          name: "Ledger",
          children: [
            { "resource.rdb": { name: "db", "@schemas": ["app"] } },
            { "role.service": { name: "migrator", children: [{ "grant.rdb": { "@resource": "db", "@access": "owner" } }] } },
            { "role.service": { name: "api", children: [{ "grant.rdb": { "@resource": "db", "@access": "readWrite", "@schema": "app" } }] } },
            { "role.service": { name: "reader", children: [{ "grant.rdb": { "@resource": "db", "@access": "read", "@schema": "app" } }] } },
            { "app.service": { name: "api", "@runsAs": "api" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "AuditEntry",
          "@appendOnly": true,
          children: [
            { "source.rdb": { "@resource": "Ledger.db", "@schema": "app", "@table": "audit_entry" } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "msg", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Note",
          children: [
            { "source.rdb": { "@resource": "Ledger.db", "@schema": "app", "@table": "notes" } },
            { "field.long": { name: "id" } },
            { "field.string": { name: "body", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
          ],
        },
      },
      { "organization.company": { name: "Acme" } },
      { "environment.stage": { name: "Production", "@owner": "acme::ledger::Acme", "@purpose": "production" } },
      { "location.jurisdiction": { name: "EU", "@countries": ["FR"], children: [{ "location.region": { name: "EuWest", children: [{ "location.zone": { name: "a" } }] } }] } },
      { "deployment.system": { name: "prod", "@system": "acme::ledger::Ledger", "@environment": "Production", "@locations": ["EU.EuWest"] } },
    ],
  },
};

describe("provisioningSql with @appendOnly tables", () => {
  test("leaves out UPDATE, DELETE and TRUNCATE on append-only tables for readWrite roles", async () => {
    const loaded = await new MetaDataLoader({ registry: composeRegistry([...coreProviders, deliveryProvider]), strict: true }).load([
      new InMemoryStringSource(JSON.stringify(MODEL), { id: "ledger.json", format: "json" }),
    ]);
    expect(loaded.errors).toEqual([]);
    const scripts = provisioningSql(loaded.root as MetaRoot);
    expect(scripts).toHaveLength(1);
    const sql = scripts[0]!.sql;
    // Does not blanket-grant UPDATE, DELETE on ALL TABLES in schema app.
    expect(sql).not.toContain("GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA app");
    // Grants SELECT, INSERT on all tables and excludes audit_entry from UPDATE, DELETE.
    expect(sql).toContain("GRANT SELECT, INSERT ON ALL TABLES IN SCHEMA app TO ledger_api;");
    expect(sql).toContain("AND c.relname NOT IN ('audit_entry')");
    // Explicitly revokes UPDATE, DELETE, TRUNCATE on app.audit_entry from non-owner roles + PUBLIC.
    expect(sql).toContain("REVOKE UPDATE, DELETE, TRUNCATE ON TABLE app.audit_entry FROM PUBLIC, ledger_api, ledger_reader;");
  });

  test("revokes on an append-only table from a role that owns only another schema", async () => {
    const model = structuredClone(MODEL);
    const [system] = model["metadata.root"].children as any[];
    const children = system["system.software"].children;
    children[0]["resource.rdb"]["@schemas"] = ["app", "jobs"];
    children.push({
      "role.service": {
        name: "worker",
        children: [
          { "grant.rdb": { "@resource": "db", "@access": "owner", "@schema": "jobs" } },
          { "grant.rdb": { "@resource": "db", "@access": "readWrite", "@schema": "app" } },
        ],
      },
    });
    const loaded = await new MetaDataLoader({ registry: composeRegistry([...coreProviders, deliveryProvider]), strict: true }).load([
      new InMemoryStringSource(JSON.stringify(model), { id: "ledger.json", format: "json" }),
    ]);
    expect(loaded.errors).toEqual([]);
    const sql = provisioningSql(loaded.root as MetaRoot)[0]!.sql;
    expect(sql).toContain("REVOKE UPDATE, DELETE, TRUNCATE ON TABLE app.audit_entry FROM PUBLIC, ledger_api, ledger_reader, ledger_worker;");
  });
});
