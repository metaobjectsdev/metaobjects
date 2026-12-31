// Runs the shared corpus fixtures/shared-table-conformance/: when an entity that extends a
// stored one shares its table, and what is named when it does not.

import { describe, expect, test } from "bun:test";
import { proveCase } from "@metaobjectsdev/conformance/proof";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MetaDataLoader } from "../src/loader/meta-data-loader.js";
import { InMemoryStringSource } from "../src/loader/meta-data-source.js";
import { sharedTableBase, sharedTableDifferences } from "../src/persistence/source/shared-table.js";

const DIR = join(import.meta.dir, "../../../../../fixtures/shared-table-conformance");
const MODEL = readFileSync(join(DIR, "meta.orders.json"), "utf8");
interface Case { name: string; shares: boolean; differences?: string[]; children: unknown[] }
const { cases } = JSON.parse(readFileSync(join(DIR, "cases.json"), "utf8")) as { cases: Case[] };

describe("shared-table conformance", () => {
  for (const c of cases) {
    test(c.name, async () => {
      const listing = { "object.entity": { name: "OrderListing", extends: "Order", children: c.children } };
      const { root, errors } = await new MetaDataLoader().load([
        new InMemoryStringSource(MODEL),
        new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "acme", children: [listing] } })),
      ]);
      expect(errors).toEqual([]);
      const obj = root.findObject("OrderListing")!;
      expect(sharedTableBase(obj)?.name).toBe(c.shares ? "Order" : undefined);
      expect(sharedTableDifferences(obj)).toEqual(c.differences ?? []);
      proveCase(`shared-table-conformance/cases#${c.name}`);
    });
  }
});
