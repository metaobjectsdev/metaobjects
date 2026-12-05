// A source.document or source.search places an object in a document store or a search index,
// not in a relational table (ADR-0070). Writability is defined for source.rdb only, so the
// expected schema `meta migrate` diffs against plans a table for the rdb-backed object and for
// nothing kept only in a document store or a search index. The models are the shared
// conformance fixtures, so every port loads the same input.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { MetaDataLoader } from "@metaobjectsdev/metadata";
import type { MetaData } from "@metaobjectsdev/metadata";
import { buildExpectedSchema } from "../src/expected-schema.js";

const FIXTURES = join(import.meta.dir, "../../../../../fixtures/conformance");

async function loadFixture(name: string): Promise<MetaData> {
  const result = await MetaDataLoader.fromDirectory(join(FIXTURES, name, "input"));
  if (result.errors.length > 0) {
    throw new Error(`Loader errors:\n${result.errors.map((e) => e.message).join("\n")}`);
  }
  return result.root;
}

describe("buildExpectedSchema — document and search sources plan no table", () => {
  test("an entity kept only in a document store or a search index gets no table", async () => {
    // Shipment: source.rdb @table shipments. TrackingScan: only a source.document.
    // ShipmentHit: only a source.search.
    const root = await loadFixture("systems-grants-and-sources");
    const snapshot = buildExpectedSchema(root);
    expect(snapshot.tables.map((t) => t.name)).toEqual(["shipments"]);
  });

  test("a table with a search copy plans the table once", async () => {
    const root = await loadFixture("systems-rdb-with-search-copy");
    const snapshot = buildExpectedSchema(root);
    expect(snapshot.tables.map((t) => t.name)).toEqual(["shipments"]);
  });
});
