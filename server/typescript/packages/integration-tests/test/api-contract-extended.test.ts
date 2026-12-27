// An entity and the entity that extends it over HTTP (GENERATED lane).
//
// Drives fixtures/api-contract-conformance/extended/ against the generated Order and
// OrderListing APIs. The two objects share one table; OrderListing adds a view and a joined,
// read-only field. Generated lane only: a hand-written server would prove its own join.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  API_CONTRACT_EXTENDED_DIR,
  API_CONTRACT_EXTENDED_SCENARIOS_DIR,
  API_CONTRACT_EXTENDED_SCHEMA_SQL_PATH,
} from "../src/paths.ts";
import { loadScenarios, runScenario } from "../src/api-contract-scenario.ts";
import { OUTPUT_LAYOUTS, postgresFor } from "../src/output-layout.ts";
import { API_LANES, laneLabel } from "../src/api-lane.ts";
import {
  startGeneratedExtendedServer,
  type GeneratedExtendedServerHandle,
  type ExtendedSeed,
} from "../src/api-contract-extended-generated-server.ts";

import { generateExtendedApiSchemaSql } from "../src/gen-api-contract-extended-schema.ts";
import { loadMetadataFile } from "../src/load-metadata.ts";

const SEED = JSON.parse(
  readFileSync(join(API_CONTRACT_EXTENDED_DIR, "seed.json"), "utf8"),
) as ExtendedSeed;
const META_PATH = join(API_CONTRACT_EXTENDED_DIR, "meta.json");

describe("api contract extended — schema artifact", () => {
  test("the migration makes one table and one view for the pair, and the committed file is current", async () => {
    const generated = await generateExtendedApiSchemaSql(await loadMetadataFile(META_PATH));
    expect(generated.match(/CREATE TABLE "\w+"/g)).toEqual(['CREATE TABLE "customers"', 'CREATE TABLE "orders"']);
    expect(generated.match(/CREATE VIEW "\w+"/g)).toEqual(['CREATE VIEW "v_order_listing"']);
    if (readFileSync(API_CONTRACT_EXTENDED_SCHEMA_SQL_PATH, "utf8") !== generated) {
      throw new Error("extended/schema.postgres.sql is stale. Run `bun run gen:extended-api-schema` in integration-tests.");
    }
  });
});

for (const lane of API_LANES) for (const layout of OUTPUT_LAYOUTS) describe(`api contract extended — ${laneLabel(lane)} [${layout}]`, () => {
  const startDb = postgresFor(layout);
  for (const scenario of loadScenarios(API_CONTRACT_EXTENDED_SCENARIOS_DIR)) {
    test(scenario.name, async () => {
      const pg = await startDb();
      let server: GeneratedExtendedServerHandle | null = null;
      try {
        server = await startGeneratedExtendedServer(pg.connectionUri, META_PATH, layout, lane);
        await server.applySeed(SEED);
        await runScenario(scenario, server.baseUrl);
      } finally {
        if (server) await server.close();
        await pg.stop();
      }
    }, { timeout: 60_000 });
  }
});
