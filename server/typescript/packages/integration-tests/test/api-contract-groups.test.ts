// View groups and view validators on generated create/update routes (GENERATED lane).
//
// Drives fixtures/api-contract-conformance/groups/ against the generated routes across
// every API lane and output layout.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  API_CONTRACT_GROUPS_DIR,
  API_CONTRACT_GROUPS_SCENARIOS_DIR,
  API_CONTRACT_GROUPS_SCHEMA_SQL_PATH,
} from "../src/paths.ts";
import { loadScenarios, runScenario } from "../src/api-contract-scenario.ts";
import { OUTPUT_LAYOUTS, postgresFor } from "../src/output-layout.ts";
import { API_LANES, laneLabel } from "../src/api-lane.ts";
import {
  startGeneratedGroupsServer,
  type GeneratedGroupsServerHandle,
  type GroupsSeed,
} from "../src/api-contract-groups-generated-server.ts";
import { generateGroupsApiSchemaSql } from "../src/gen-api-contract-groups-schema.ts";
import { loadMetadataFile } from "../src/load-metadata.ts";

const SEED = JSON.parse(
  readFileSync(join(API_CONTRACT_GROUPS_DIR, "seed.json"), "utf8"),
) as GroupsSeed;
const META_PATH = join(API_CONTRACT_GROUPS_DIR, "meta.json");

describe("api contract groups — schema artifact", () => {
  test("the committed schema matches meta migrate output", async () => {
    const generated = await generateGroupsApiSchemaSql(await loadMetadataFile(META_PATH));
    if (readFileSync(API_CONTRACT_GROUPS_SCHEMA_SQL_PATH, "utf8") !== generated) {
      throw new Error("groups/schema.postgres.sql is stale. Run `bun run gen:groups-api-schema` in integration-tests.");
    }
    expect(generated).toContain('CREATE VIEW "v_article_listing"');
  });
});

for (const lane of API_LANES) for (const layout of OUTPUT_LAYOUTS) describe(`api contract groups — ${laneLabel(lane)} [${layout}]`, () => {
  const startDb = postgresFor(layout);
  for (const scenario of loadScenarios(API_CONTRACT_GROUPS_SCENARIOS_DIR)) {
    test(scenario.name, async () => {
      const pg = await startDb();
      let server: GeneratedGroupsServerHandle | null = null;
      try {
        server = await startGeneratedGroupsServer(pg.connectionUri, META_PATH, layout, lane);
        await server.applySeed(SEED);
        await runScenario(scenario, server.baseUrl);
      } finally {
        if (server) await server.close();
        await pg.stop();
      }
    }, { timeout: 60_000 });
  }
});
