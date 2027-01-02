import { describe, expect, test } from "bun:test";
import { MetaDataLoader } from "../src/loader/meta-data-loader.js";
import { InMemoryStringSource } from "../src/loader/meta-data-source.js";
import { findReferencesBetween } from "../src/core/relationship/find-reference.js";
import type { MetaObject } from "../src/core/object/meta-object.js";

async function loadDocs(docs: Record<string, unknown>) {
  const sources = Object.entries(docs).map(
    ([id, doc]) => new InMemoryStringSource(JSON.stringify(doc), { id }),
  );
  const result = await new MetaDataLoader().load(sources);
  expect(result.errors).toEqual([]);
  return result.root;
}

describe("findReferencesBetween across extends lineage", () => {
  test("finds a child's reference to a concrete base when queried with an extending entity (1 and 2 levels)", async () => {
    const root = await loadDocs({
      "meta.orders.json": {
        "metadata.root": {
          package: "acme::orders",
          children: [
            {
              "object.entity": {
                name: "Order",
                children: [
                  { "source.rdb": { "@table": "orders" } },
                  { "field.long": { name: "id" } },
                  { "identity.primary": { name: "pk", "@fields": ["id"] } },
                ],
              },
            },
            {
              "object.entity": {
                name: "OrderLine",
                children: [
                  { "source.rdb": { "@table": "order_lines" } },
                  { "field.long": { name: "id" } },
                  { "field.long": { name: "orderId" } },
                  { "identity.primary": { name: "pk", "@fields": ["id"] } },
                  { "identity.reference": { name: "orderRef", "@fields": ["orderId"], "@references": "Order" } },
                ],
              },
            },
          ],
        },
      },
      "meta.board.json": {
        "metadata.root": {
          package: "acme::board",
          children: [
            {
              "object.entity": {
                name: "OrderListing",
                extends: "acme::orders::Order",
                children: [
                  { "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_order_listing" } },
                ],
              },
            },
            {
              "object.entity": {
                name: "OrderBoardRow",
                extends: "OrderListing",
                children: [
                  { "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_order_board_row" } },
                ],
              },
            },
          ],
        },
      },
    });

    const line = root.objects().find((o) => o.name === "OrderLine") as MetaObject;
    const listing = root.objects().find((o) => o.name === "OrderListing") as MetaObject;
    const boardRow = root.objects().find((o) => o.name === "OrderBoardRow") as MetaObject;

    const oneLevel = findReferencesBetween(listing, line);
    expect(oneLevel).toHaveLength(1);
    expect(oneLevel[0]!.holder).toBe(line);
    expect(oneLevel[0]!.other).toBe(listing);
    expect(oneLevel[0]!.referenceIdentity.name).toBe("orderRef");

    const twoLevels = findReferencesBetween(boardRow, line);
    expect(twoLevels).toHaveLength(1);
    expect(twoLevels[0]!.holder).toBe(line);
    expect(twoLevels[0]!.other).toBe(boardRow);
    expect(twoLevels[0]!.referenceIdentity.name).toBe("orderRef");
  });

  test("preserves ambiguity when two references target an ancestor in the lineage", async () => {
    const root = await loadDocs({
      "meta.teams.json": {
        "metadata.root": {
          package: "acme::teams",
          children: [
            {
              "object.entity": {
                name: "Team",
                children: [
                  { "source.rdb": { "@table": "teams" } },
                  { "field.long": { name: "id" } },
                  { "identity.primary": { name: "pk", "@fields": ["id"] } },
                ],
              },
            },
            {
              "object.entity": {
                name: "TeamRow",
                extends: "Team",
                children: [
                  { "source.rdb": { "@kind": "view", "@role": "replica", "@view": "v_team_row" } },
                ],
              },
            },
            {
              "object.entity": {
                name: "Match",
                children: [
                  { "source.rdb": { "@table": "matches" } },
                  { "field.long": { name: "id" } },
                  { "field.long": { name: "homeTeamId" } },
                  { "field.long": { name: "awayTeamId" } },
                  { "identity.primary": { name: "pk", "@fields": ["id"] } },
                  { "identity.reference": { name: "homeTeamRef", "@fields": ["homeTeamId"], "@references": "Team" } },
                  { "identity.reference": { name: "awayTeamRef", "@fields": ["awayTeamId"], "@references": "Team" } },
                ],
              },
            },
          ],
        },
      },
    });

    const teamRow = root.objects().find((o) => o.name === "TeamRow") as MetaObject;
    const match = root.objects().find((o) => o.name === "Match") as MetaObject;

    expect(findReferencesBetween(teamRow, match).map((r) => r.referenceIdentity.name)).toEqual([
      "homeTeamRef",
      "awayTeamRef",
    ]);
  });

  test("finds a reference targeting an abstract base when queried with a concrete subtype", async () => {
    const root = await loadDocs({
      "meta.records.json": {
        "metadata.root": {
          package: "acme::records",
          children: [
            {
              "object.entity": {
                name: "BaseRecord",
                abstract: true,
                children: [
                  { "field.long": { name: "id" } },
                  { "identity.primary": { name: "pk", "@fields": ["id"] } },
                ],
              },
            },
            {
              "object.entity": {
                name: "Order",
                extends: "BaseRecord",
                children: [
                  { "source.rdb": { "@table": "orders" } },
                ],
              },
            },
            {
              "object.entity": {
                name: "AuditEntry",
                children: [
                  { "source.rdb": { "@table": "audit_entries" } },
                  { "field.long": { name: "id" } },
                  { "field.long": { name: "recordId" } },
                  { "identity.primary": { name: "pk", "@fields": ["id"] } },
                  { "identity.reference": { name: "recordRef", "@fields": ["recordId"], "@references": "BaseRecord" } },
                ],
              },
            },
          ],
        },
      },
    });

    const order = root.objects().find((o) => o.name === "Order") as MetaObject;
    const entry = root.objects().find((o) => o.name === "AuditEntry") as MetaObject;

    const found = findReferencesBetween(order, entry);
    expect(found).toHaveLength(1);
    expect(found[0]!.holder).toBe(entry);
    expect(found[0]!.other).toBe(order);
    expect(found[0]!.referenceIdentity.name).toBe("recordRef");
  });

  test("a reference to the entity itself wins over one to its ancestor", async () => {
    const root = await loadDocs({
      "meta.fleet.json": {
        "metadata.root": {
          package: "acme::fleet",
          children: [
            {
              "object.entity": {
                name: "Asset",
                children: [
                  { "source.rdb": { "@table": "assets" } },
                  { "field.long": { name: "id" } },
                  { "identity.primary": { name: "pk", "@fields": ["id"] } },
                ],
              },
            },
            { "object.entity": { name: "Vehicle", extends: "Asset" } },
            {
              "object.entity": {
                name: "Log",
                children: [
                  { "source.rdb": { "@table": "logs" } },
                  { "field.long": { name: "id" } },
                  { "field.long": { name: "assetId" } },
                  { "field.long": { name: "vehicleId" } },
                  { "identity.primary": { name: "pk", "@fields": ["id"] } },
                  { "identity.reference": { name: "assetRef", "@fields": ["assetId"], "@references": "Asset" } },
                  { "identity.reference": { name: "vehicleRef", "@fields": ["vehicleId"], "@references": "Vehicle" } },
                ],
              },
            },
          ],
        },
      },
    });

    const vehicle = root.objects().find((o) => o.name === "Vehicle") as MetaObject;
    const log = root.objects().find((o) => o.name === "Log") as MetaObject;

    expect(findReferencesBetween(vehicle, log).map((r) => r.referenceIdentity.name)).toEqual(["vehicleRef"]);
  });

  test("an exact reference in one direction wins over an ancestor reference in the other", async () => {
    const root = await loadDocs({
      "meta.files.json": {
        "metadata.root": {
          package: "acme::files",
          children: [
            {
              "object.entity": {
                name: "Node",
                children: [
                  { "source.rdb": { "@table": "nodes" } },
                  { "field.long": { name: "id" } },
                  { "identity.primary": { name: "pk", "@fields": ["id"] } },
                ],
              },
            },
            { "object.entity": { name: "Document", extends: "Node", children: [
              { "field.long": { name: "folderId" } },
              { "identity.reference": { name: "folderRef", "@fields": ["folderId"], "@references": "Folder" } },
            ] } },
            {
              "object.entity": {
                name: "Folder",
                children: [
                  { "source.rdb": { "@table": "folders" } },
                  { "field.long": { name: "id" } },
                  { "field.long": { name: "parentId" } },
                  { "identity.primary": { name: "pk", "@fields": ["id"] } },
                  { "identity.reference": { name: "parentRef", "@fields": ["parentId"], "@references": "Node" } },
                ],
              },
            },
          ],
        },
      },
    });

    const folder = root.objects().find((o) => o.name === "Folder") as MetaObject;
    const document = root.objects().find((o) => o.name === "Document") as MetaObject;

    expect(findReferencesBetween(folder, document).map((r) => r.referenceIdentity.name)).toEqual(["folderRef"]);
  });
});
