// An extended object (a table plus an own read view) on ObjectManager: every write that answers a row
// answers it as a read does, joined fields included, and only `origin.*` declared on a field itself
// keeps that field out of a write (ADR-0029).

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Kysely, sql } from "kysely";
import { LibsqlDialect } from "@libsql/kysely-libsql";
import { MetaDataLoader, InMemoryStringSource } from "@metaobjectsdev/metadata";
import { ObjectManager } from "../src/index.js";
import { kyselyDriver } from "../src/drivers/index.js";
import type { Row } from "../src/persistence-driver.js";

const pk = { "identity.primary": { name: "pk", "@fields": "id", "@generation": "increment" } };
const MODEL = {
  "metadata.root": {
    package: "acme",
    children: [
      {
        "object.entity": {
          name: "Folder",
          children: [{ "source.rdb": { "@table": "folders" } }, { "field.long": { name: "id" } }, { "field.string": { name: "owner" } }, pk],
        },
      },
      {
        "object.entity": {
          name: "Card",
          children: [
            { "source.rdb": { "@role": "primary", "@table": "cards" } },
            { "source.rdb": { "@role": "replica", "@kind": "view", "@view": "v_cards" } },
            { "field.long": { name: "id" } },
            { "field.long": { name: "folderId" } },
            { "field.enum": { name: "status", "@values": ["draft", "filed"] } },
            {
              "field.string": {
                name: "folderOwner",
                children: [{ "origin.passthrough": { "@from": "Folder.owner", "@via": "Card.folder" } }],
              },
            },
            { "field.string": { name: "signedBy", extends: "Card.folderOwner" } },
            { "relationship.association": { name: "folder", "@objectRef": "Folder", "@cardinality": "one" } },
            pk,
            { "identity.reference": { name: "fkFolder", "@fields": "folderId", "@references": "Folder" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "Note",
          children: [
            { "source.rdb": { "@table": "notes" } },
            { "field.long": { name: "id" } },
            { "field.long": { name: "folderId" } },
            { "field.enum": { name: "status", "@values": ["draft", "filed"] } },
            { "relationship.association": { name: "folder", "@objectRef": "Folder", "@cardinality": "one" } },
            pk,
            { "identity.reference": { name: "fkFolder", "@fields": "folderId", "@references": "Folder" } },
          ],
        },
      },
      {
        "object.entity": {
          name: "NoteListing",
          extends: "Note",
          children: [
            { "source.rdb": { "@role": "replica", "@kind": "view", "@view": "v_note_listing" } },
            {
              "field.string": {
                name: "folderOwner",
                children: [{ "origin.passthrough": { "@from": "Folder.owner", "@via": "Note.folder" } }],
              },
            },
          ],
        },
      },
    ],
  },
};

// A file, not ":memory:": libsql opens a second connection for a transaction.
const dir = mkdtempSync(join(process.env["DEV_SCRATCH"] ?? tmpdir(), "om-extended-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function manager(name: string): Promise<ObjectManager> {
  const { root, errors } = await new MetaDataLoader({ strict: true }).load([new InMemoryStringSource(JSON.stringify(MODEL))]);
  expect(errors.map((e) => e.message)).toEqual([]);
  const db = new Kysely<Record<string, Row>>({ dialect: new LibsqlDialect({ url: `file:${join(dir, name)}.db` }) });
  for (const ddl of [
    "CREATE TABLE folders (id INTEGER PRIMARY KEY, owner TEXT)",
    "CREATE TABLE cards (id INTEGER PRIMARY KEY, folder_id INTEGER, status TEXT, signed_by TEXT)",
    "CREATE VIEW v_cards AS SELECT c.*, f.owner AS folder_owner FROM cards c LEFT JOIN folders f ON f.id = c.folder_id",
    "CREATE TABLE notes (id INTEGER PRIMARY KEY, folder_id INTEGER, status TEXT)",
    "CREATE VIEW v_note_listing AS SELECT n.*, f.owner AS folder_owner FROM notes n LEFT JOIN folders f ON f.id = n.folder_id",
    "INSERT INTO folders (id, owner) VALUES (1, 'ada')",
  ]) await sql.raw(ddl).execute(db);
  return new ObjectManager({ metadata: root, driver: kyselyDriver({ db, dialect: "sqlite" }) });
}

const sent = { folderId: 1, status: "draft", folderOwner: "ignored", signedBy: "bo" };
const answered = { folderId: 1, folderOwner: "ada", signedBy: "bo" };

describe("ObjectManager on an extended object", () => {
  test("an entity that inherits its table and declares only the view answers every write through the view", async () => {
    const om = await manager("inherited");
    const joined = { folderId: 1, folderOwner: "ada" };
    const created = await om.create("NoteListing", { folderId: 1, status: "draft" });
    expect(created).toMatchObject(joined);
    expect(await om.update("NoteListing", created["id"], { folderId: 1 })).toMatchObject(joined);
    expect(await om.guardedUpdate("NoteListing", created["id"], { field: "status", from: ["draft"], to: "filed" }))
      .toMatchObject({ ...joined, status: "filed" });
    expect((await om.createMany("NoteListing", [{ folderId: 1, status: "draft" }]))[0]).toMatchObject(joined);
  });

  test("create, update and guardedUpdate answer the row with its joined fields", async () => {
    const om = await manager("single");
    const created = await om.create("Card", sent);
    expect(created).toMatchObject({ ...answered, status: "draft" });
    expect(await om.update("Card", created["id"], { folderOwner: "ignored", signedBy: "cy" })).toMatchObject({ ...answered, signedBy: "cy" });
    expect(await om.guardedUpdate("Card", created["id"], { field: "status", from: ["draft"], to: "filed" }))
      .toMatchObject({ ...answered, signedBy: "cy", status: "filed" });
  });

  test("createMany answers the rows with their joined fields, and updateMany writes no derived field", async () => {
    const om = await manager("many");
    const rows = await om.createMany("Card", [sent, sent]);
    expect(rows).toMatchObject([answered, answered]);
    expect(await om.updateMany("Card", { folderId: 1 }, { folderOwner: "ignored", signedBy: "cy" })).toBe(2);
    expect(await om.findMany("Card")).toMatchObject([{ ...answered, signedBy: "cy" }, { ...answered, signedBy: "cy" }]);
  });
});
