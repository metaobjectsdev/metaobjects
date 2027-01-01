// Runs the shared corpus fixtures/shared-table-conformance/ through the expected schema: a pair
// that shares a table migrates to one, and any other pair is refused with the difference named.

import { describe, expect, test } from "bun:test";
import { proveCase } from "@metaobjectsdev/conformance/proof";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { InMemoryStringSource, MetaDataLoader } from "@metaobjectsdev/metadata";
import { buildExpectedSchema } from "../../src/expected-schema.js";
import { DuplicateSqlNameError } from "../../src/errors.js";

const DIR = join(import.meta.dir, "../../../../../../fixtures/shared-table-conformance");
const MODEL = readFileSync(join(DIR, "meta.orders.json"), "utf8");
interface Case { name: string; shares: boolean; differences?: string[]; children: unknown[] }
const { cases } = JSON.parse(readFileSync(join(DIR, "cases.json"), "utf8")) as { cases: Case[] };

describe("buildExpectedSchema: shared-table conformance", () => {
  for (const c of cases) {
    test(c.name, async () => {
      const listing = { "object.entity": { name: "OrderListing", extends: "Order", children: c.children } };
      const { root } = await new MetaDataLoader().load([
        new InMemoryStringSource(MODEL),
        new InMemoryStringSource(JSON.stringify({ "metadata.root": { package: "acme", children: [listing] } })),
      ]);
      const build = () => buildExpectedSchema(root, { dialect: "postgres" });
      if (c.shares) {
        expect(build().tables.map((t) => t.name).sort()).toEqual(["customers", "orders"]);
        proveCase(`shared-table-conformance/cases#${c.name}`);
        return;
      }
      let refusal: unknown;
      try { build(); } catch (e) { refusal = e; }
      expect(refusal).toBeInstanceOf(DuplicateSqlNameError);
      const { message, collisions } = refusal as DuplicateSqlNameError;
      expect(message).toContain("ERR_DUPLICATE_SQL_NAME");
      expect(collisions.find((x) => x.name === "orders")?.storageDifferences).toEqual(c.differences ?? []);
      for (const d of c.differences ?? []) expect(message).toContain(d);
      proveCase(`shared-table-conformance/cases#${c.name}`);
    });
  }
});
