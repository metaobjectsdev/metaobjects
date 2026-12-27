// Unit tests for append-only database rights in migrate-ts (role-drift estate + postgres emit).
import { describe, expect, test } from "bun:test";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot } from "@metaobjectsdev/metadata";
import { appendOnlyTablesOf, buildExpectedSchema, diff, emit, roleDriftEstate } from "../src/index.js";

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
    ],
  },
};

describe("migrate-ts append-only database rights", () => {
  test("roleDriftEstate records append-only tables and postgres emit revokes UPDATE/DELETE/TRUNCATE on create", async () => {
    const { root, errors } = await new MetaDataLoader({ strict: true }).load([
      new InMemoryStringSource(JSON.stringify(MODEL)),
    ]);
    expect(errors).toEqual([]);
    const ao = appendOnlyTablesOf(root as MetaRoot);
    expect([...ao]).toEqual(["app\u0000audit_entry"]);

    const estate = roleDriftEstate(root as MetaRoot);
    expect(estate).toBeDefined();
    expect([...estate!.appendOnlyTables]).toEqual(["app\u0000audit_entry"]);

    const expected = buildExpectedSchema(root as MetaRoot, { dialect: "postgres" });
    const { changes } = await diff({ expected, actual: { tables: [], views: [] }, dialect: "postgres" });
    const sql = emit(changes, { dialect: "postgres", appendOnlyTables: ao }).up;
    expect(sql).toContain('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "app"."audit_entry" FROM PUBLIC');
    expect(sql).not.toContain('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "app"."notes"');
  });
});
