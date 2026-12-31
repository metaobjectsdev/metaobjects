// Composite foreign keys in generated Drizzle schemas:
//   - A multi-column identity.reference emits one table-level `foreignKey({ columns: [...], foreignColumns: [...] })`
//     (and no single-column inline `.references(...)`).
//   - Works for 2-part, 3-part, and self-referential composite keys across SQLite, Postgres, and MySQL.
//   - `@enforce: false` emits no `foreignKey(...)` and no `.references(...)`.
//   - Single-column references keep their exact inline `.references(...)`.
//   - Real SQLite (`PRAGMA foreign_keys = ON`) built from the generated Drizzle `getTableConfig`
//     refuses any row that matches only part of a composite key (both 2-part and 3-part).

import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { getTableConfig, type AnySQLiteTable } from "drizzle-orm/sqlite-core";
import { writeDrizzleSchema } from "../src/templates/drizzle-schema.js";
import { makeRenderContext } from "../src/render-context.js";
import { buildPkMap } from "../src/index.js";
import { buildRelationMap } from "../src/relation-resolver.js";
import { TsWriter } from "../src/writer/ts-writer.js";
import { proveCase } from "@metaobjectsdev/conformance/proof";

const MODEL = {
  "metadata.root": {
    package: "acme::ledger",
    children: [
      {
        "object.entity": {
          name: "Account",
          children: [
            { "source.rdb": { "@table": "accounts" } },
            { "field.long": { name: "tenantId", "@required": true } },
            { "field.long": { name: "accountId", "@required": true } },
            { "field.string": { name: "label", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": ["tenantId", "accountId"] } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Entry",
          children: [
            { "source.rdb": { "@table": "entries" } },
            { "field.long": { name: "id", "@required": true } },
            { "field.long": { name: "tenantId", "@required": true } },
            { "field.long": { name: "accountId", "@required": true } },
            { "field.long": { name: "auditTenantId" } },
            { "field.long": { name: "auditAccountId" } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
            {
              "identity.reference": {
                name: "accountRef",
                "@fields": ["tenantId", "accountId"],
                "@references": "Account",
              },
            },
            {
              "identity.reference": {
                name: "auditRef",
                "@fields": ["auditTenantId", "auditAccountId"],
                "@references": "Account",
                "@enforce": false,
              },
            },
          ],
        },
      },
      {
        "object.entity": {
          name: "Hub",
          children: [
            { "source.rdb": { "@table": "hubs" } },
            { "field.long": { name: "tenantId", "@required": true } },
            { "field.long": { name: "regionId", "@required": true } },
            { "field.string": { name: "hubCode", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": ["tenantId", "regionId", "hubCode"] } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Dispatch",
          children: [
            { "source.rdb": { "@table": "dispatches" } },
            { "field.long": { name: "id", "@required": true } },
            { "field.long": { name: "tenantId", "@required": true } },
            { "field.long": { name: "regionId", "@required": true } },
            { "field.string": { name: "hubCode", "@required": true } },
            { "identity.primary": { name: "pk", "@fields": ["id"] } },
            {
              "identity.reference": {
                name: "hubRef",
                "@fields": ["tenantId", "regionId", "hubCode"],
                "@references": "Hub",
              },
            },
          ],
        },
      },
      {
        "object.entity": {
          name: "Folder",
          children: [
            { "source.rdb": { "@table": "folders" } },
            { "field.long": { name: "tenantId", "@required": true } },
            { "field.long": { name: "folderId", "@required": true } },
            { "field.long": { name: "parentFolderId" } },
            { "identity.primary": { name: "pk", "@fields": ["tenantId", "folderId"] } },
            {
              "identity.reference": {
                name: "parentRef",
                "@fields": ["tenantId", "parentFolderId"],
                "@references": "Folder.tenantId,folderId",
              },
            },
          ],
        },
      },
    ],
  },
};

async function renderEntities(dialect: "sqlite" | "postgres" | "mysql") {
  const { root, errors } = await new MetaDataLoader().load([
    new InMemoryStringSource(JSON.stringify(MODEL), { id: "meta.ledger.json" }),
  ]);
  expect(errors).toEqual([]);
  const ctx = makeRenderContext({
    outputLayout: "flat",
    dialect,
    loadedRoot: root,
    outDir: "/tmp",
    dbImport: "../db",
    extStyle: "js",
    pkMap: buildPkMap(root),
    relationMap: buildRelationMap(root),
  });
  const out = new Map<string, string>();
  for (const obj of root.objects()) {
    const w = new TsWriter();
    writeDrizzleSchema(w, obj, ctx);
    out.set(obj.name, w.toString());
  }
  return out;
}

/** Build real SQLite CREATE TABLE DDL straight from a Drizzle table's getTableConfig(). */
function createTableSqlFromDrizzle(table: AnySQLiteTable): string {
  const cfg = getTableConfig(table);
  const parts: string[] = [];
  for (const col of cfg.columns) {
    const sqlType = col.getSQLType();
    const nn = col.notNull ? " NOT NULL" : "";
    const pk = col.primary ? " PRIMARY KEY" : "";
    parts.push(`"${col.name}" ${sqlType}${pk}${nn}`);
  }
  for (const pk of cfg.primaryKeys) {
    const cols = pk.columns.map((c) => `"${c.name}"`).join(", ");
    parts.push(`PRIMARY KEY (${cols})`);
  }
  for (const fk of cfg.foreignKeys) {
    const ref = fk.reference();
    const cols = ref.columns.map((c) => `"${c.name}"`).join(", ");
    const refTable = getTableConfig(ref.foreignTable as AnySQLiteTable).name;
    const refCols = ref.foreignColumns.map((c) => `"${c.name}"`).join(", ");
    parts.push(`FOREIGN KEY (${cols}) REFERENCES "${refTable}" (${refCols})`);
  }
  return `CREATE TABLE "${cfg.name}" (${parts.join(", ")})`;
}

describe("drizzle-schema composite foreign keys", () => {
  test("emits table-level foreignKey(...) for 2-part, 3-part, and self-ref composite FKs, and none for @enforce: false", async () => {
    for (const dialect of ["sqlite", "postgres", "mysql"] as const) {
      const files = await renderEntities(dialect);

      const entry = files.get("Entry")!;
      expect(entry).toContain("foreignKey({ columns: [table.tenantId, table.accountId], foreignColumns: [accounts.tenantId, accounts.accountId] })");
      expect(entry).not.toContain(".references(");
      expect(entry).not.toContain("auditTenantId, table.auditAccountId");
      expect(entry).not.toContain("auditAccountId]");

      const dispatch = files.get("Dispatch")!;
      expect(dispatch).toContain(
        "foreignKey({ columns: [table.tenantId, table.regionId, table.hubCode], foreignColumns: [hubs.tenantId, hubs.regionId, hubs.hubCode] })",
      );
      expect(dispatch).not.toContain(".references(");

      const folder = files.get("Folder")!;
      expect(folder).toContain(
        "foreignKey({ columns: [table.tenantId, table.parentFolderId], foreignColumns: [table.tenantId, table.folderId] })",
      );
      expect(folder).not.toContain(".references(");
    }
  });

  test("real SQLite built from generated Drizzle tables refuses rows matching only part of a 2-part or 3-part key", async () => {
    const files = await renderEntities("sqlite");
    const dir = mkdtempSync(join(tmpdir(), "mo-drizzle-comp-fk-"));
    const sqliteCorePath = import.meta.resolve("drizzle-orm/sqlite-core");
    try {
      for (const [name, content] of files) {
        writeFileSync(
          join(dir, `${name}.ts`),
          content
            .replaceAll(".js\"", ".ts\"")
            .replaceAll("\"drizzle-orm/sqlite-core\"", JSON.stringify(sqliteCorePath)),
        );
      }
      const accountMod = await import(join(dir, "Account.ts"));
      const entryMod = await import(join(dir, "Entry.ts"));
      const hubMod = await import(join(dir, "Hub.ts"));
      const dispatchMod = await import(join(dir, "Dispatch.ts"));

      const entryCfg = getTableConfig(entryMod.entries);
      expect(entryCfg.foreignKeys).toHaveLength(1);
      expect(entryCfg.foreignKeys[0]!.reference().columns.map((c) => c.name)).toEqual(["tenant_id", "account_id"]);
      expect(entryCfg.foreignKeys[0]!.reference().foreignColumns.map((c) => c.name)).toEqual(["tenant_id", "account_id"]);

      const dispatchCfg = getTableConfig(dispatchMod.dispatches);
      expect(dispatchCfg.foreignKeys).toHaveLength(1);
      expect(dispatchCfg.foreignKeys[0]!.reference().columns.map((c) => c.name)).toEqual(["tenant_id", "region_id", "hub_code"]);

      const db = new Database(":memory:");
      db.exec("PRAGMA foreign_keys = ON;");
      db.exec(createTableSqlFromDrizzle(accountMod.accounts));
      db.exec(createTableSqlFromDrizzle(entryMod.entries));
      db.exec(createTableSqlFromDrizzle(hubMod.hubs));
      db.exec(createTableSqlFromDrizzle(dispatchMod.dispatches));

      // 2-part composite FK: (1, 10) and (2, 20) exist; (1, 20) matches only tenant 1 or account 20.
      db.exec(`INSERT INTO accounts (tenant_id, account_id, label) VALUES (1, 10, 'A1'), (2, 20, 'A2');`);
      db.exec(`INSERT INTO entries (id, tenant_id, account_id, audit_tenant_id, audit_account_id) VALUES (1, 1, 10, 99, 999);`);
      expect(() =>
        db.exec(`INSERT INTO entries (id, tenant_id, account_id) VALUES (2, 1, 20);`),
      ).toThrow(/FOREIGN KEY constraint failed/);
      expect(() =>
        db.exec(`INSERT INTO entries (id, tenant_id, account_id) VALUES (3, 2, 10);`),
      ).toThrow(/FOREIGN KEY constraint failed/);

      // 3-part composite FK: (1, 5, 'N') and (1, 6, 'S') exist; (1, 5, 'S') matches 2 of 3 columns.
      db.exec(`INSERT INTO hubs (tenant_id, region_id, hub_code) VALUES (1, 5, 'N'), (1, 6, 'S');`);
      db.exec(`INSERT INTO dispatches (id, tenant_id, region_id, hub_code) VALUES (1, 1, 5, 'N');`);
      expect(() =>
        db.exec(`INSERT INTO dispatches (id, tenant_id, region_id, hub_code) VALUES (2, 1, 5, 'S');`),
      ).toThrow(/FOREIGN KEY constraint failed/);

      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    proveCase("own/composite-relationships");
  });
});
