// Runtime ObjectManager refuses update, guardedUpdate, delete, updateMany, and deleteMany
// on an @appendOnly entity (direct, inherited, or sharing a table) while allowing create/read.
import { describe, expect, test } from "bun:test";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { ObjectManager } from "../src/object-manager.js";
import { MetadataError } from "../src/errors.js";
import type { PersistenceDriver, Row } from "../src/persistence-driver.js";

function noopDriver(): PersistenceDriver {
  let nextId = 1;
  return {
    dialect: "sqlite",
    selectOne: async () => null,
    selectMany: async () => [],
    count: async () => 0,
    insert: async (spec) => ({ id: nextId++, ...spec.values }) as Row,
    insertMany: async () => [],
    update: async () => { throw new Error("driver.update should never be called on append-only"); },
    updateMany: async () => { throw new Error("driver.updateMany should never be called on append-only"); },
    delete: async () => { throw new Error("driver.delete should never be called on append-only"); },
    deleteMany: async () => { throw new Error("driver.deleteMany should never be called on append-only"); },
    transaction: async (fn) => fn(noopDriver()),
  };
}

describe("ObjectManager @appendOnly enforcement", () => {
  test("allows create and refuses update, guardedUpdate, delete, updateMany, deleteMany", async () => {
    const model = {
      "metadata.root": {
        package: "acme",
        children: [
          {
            "object.entity": {
              name: "BaseLog", abstract: true, "@appendOnly": true,
              children: [
                { "field.long": { name: "id" } },
                { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } },
              ],
            },
          },
          {
            "object.entity": {
              name: "AuditEntry", extends: "BaseLog",
              children: [
                { "source.rdb": { "@table": "audit_entries" } },
                { "field.string": { name: "message", "@required": true } },
                { "field.enum": { name: "status", "@values": ["OPEN", "CLOSED"], "@default": "OPEN" } },
              ],
            },
          },
        ],
      },
    };
    const { root, errors } = await new MetaDataLoader({ strict: true }).load([
      new InMemoryStringSource(JSON.stringify(model)),
    ]);
    expect(errors).toEqual([]);
    const om = new ObjectManager({ metadata: root, driver: noopDriver() });

    const created = await om.create("AuditEntry", { message: "hello" });
    expect(created.message).toBe("hello");

    await expect(om.update("AuditEntry", 1, { message: "edited" })).rejects.toThrow(MetadataError);
    await expect(om.update("AuditEntry", 1, { message: "edited" })).rejects.toThrow(/@appendOnly/);
    await expect(om.guardedUpdate("AuditEntry", 1, { field: "status", from: ["OPEN"], to: "CLOSED" })).rejects.toThrow(/@appendOnly/);
    await expect(om.delete("AuditEntry", 1)).rejects.toThrow(/@appendOnly/);
    await expect(om.updateMany("AuditEntry", { id: 1 }, { message: "edited" })).rejects.toThrow(/@appendOnly/);
    await expect(om.deleteMany("AuditEntry", { id: 1 })).rejects.toThrow(/@appendOnly/);
  });
});
