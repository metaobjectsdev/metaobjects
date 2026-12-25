// append-only api-contract conformance (GENERATED service lane).
// Drives fixtures/api-contract-conformance/append-only/ over HTTP against the generated
// Fastify and Hono transports (ADR-0074).

import { describe, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { API_CONTRACT_APPEND_ONLY_DIR, API_CONTRACT_APPEND_ONLY_SCENARIOS_DIR } from "../src/paths.ts";
import { loadScenarios, runScenario } from "../src/api-contract-scenario.ts";
import { OUTPUT_LAYOUTS, postgresFor } from "../src/output-layout.ts";
import { laneLabel } from "../src/api-lane.ts";
import {
  startGeneratedAppendOnlyServer,
  type AppendOnlySeed,
  type GeneratedAppendOnlyServerHandle,
} from "../src/api-contract-append-only-generated-server.ts";

const SEED = JSON.parse(readFileSync(join(API_CONTRACT_APPEND_ONLY_DIR, "seed.json"), "utf8")) as AppendOnlySeed;
const META_PATH = join(API_CONTRACT_APPEND_ONLY_DIR, "meta.json");

for (const lane of ["service", "service-hono"] as const) for (const layout of OUTPUT_LAYOUTS) describe(`api contract append-only — ${laneLabel(lane)} [${layout}]`, () => {
  const startDb = postgresFor(layout);
  for (const scenario of loadScenarios(API_CONTRACT_APPEND_ONLY_SCENARIOS_DIR)) {
    test(scenario.name, async () => {
      const pg = await startDb();
      let server: GeneratedAppendOnlyServerHandle | null = null;
      try {
        server = await startGeneratedAppendOnlyServer(pg.connectionUri, META_PATH, layout, lane);
        await server.applySeed(SEED);
        await runScenario(scenario, server.baseUrl);
      } finally {
        if (server) await server.close();
        await pg.stop();
      }
    }, { timeout: 60_000 });
  }
});
