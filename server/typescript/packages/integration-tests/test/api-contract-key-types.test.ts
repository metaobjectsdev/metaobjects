// key-types api-contract conformance (GENERATED lane).
//
// Drives fixtures/api-contract-conformance/key-types/ over HTTP against the GENERATED
// Device (uuid), Country (string) and Level (int) routes. Generated lane only — see the corpus README. One Postgres testcontainer per scenario.

import { describe, test } from "bun:test";
import { proveFile } from "@metaobjectsdev/conformance/proof";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { API_CONTRACT_KEY_TYPES_DIR, API_CONTRACT_KEY_TYPES_SCENARIOS_DIR } from "../src/paths.ts";
import { loadScenarios, assertResponse, type ApiScenario, parseBodyExact } from "../src/api-contract-scenario.ts";
import { OUTPUT_LAYOUTS, postgresFor } from "../src/output-layout.ts";
import {
  startGeneratedKeyTypesServer,
  type GeneratedKeyTypesServerHandle,
  type KeyTypesSeed,
} from "../src/api-contract-key-types-generated-server.ts";
import { API_LANES, laneLabel } from "../src/api-lane.ts";

const SEED = JSON.parse(readFileSync(join(API_CONTRACT_KEY_TYPES_DIR, "seed.json"), "utf8")) as KeyTypesSeed;
const META_PATH = join(API_CONTRACT_KEY_TYPES_DIR, "meta.json");

for (const lane of API_LANES) for (const layout of OUTPUT_LAYOUTS) describe(`api contract key types — ${laneLabel(lane)} [${layout}]`, () => {
  const startDb = postgresFor(layout);
  for (const scenario of loadScenarios(API_CONTRACT_KEY_TYPES_SCENARIOS_DIR)) {
    test(scenario.name, async () => {
      const pg = await startDb();
      let server: GeneratedKeyTypesServerHandle | null = null;
      try {
        server = await startGeneratedKeyTypesServer(pg.connectionUri, META_PATH, layout, lane);
        await server.applySeed(SEED);
        await runScenario(scenario, server);
      } finally {
        if (server) await server.close();
        await pg.stop();
      }
    }, { timeout: 60_000 });
  }
});

async function runScenario(scenario: ApiScenario, server: GeneratedKeyTypesServerHandle): Promise<void> {
  for (const req of scenario.requests) {
    const init: RequestInit = { method: req.method };
    if (req.body !== undefined) {
      init.body = JSON.stringify(req.body);
      init.headers = { "content-type": "application/json" };
    }
    const res = await fetch(server.baseUrl + req.path, init);
    const bodyText = await res.text();
    let body: unknown = null;
    if (bodyText.length > 0) {
      try { body = parseBodyExact(bodyText); } catch { body = bodyText; }
    }
    assertResponse(scenario.name, req, res.status, body);
  }
  proveFile(scenario.sourcePath);
}
