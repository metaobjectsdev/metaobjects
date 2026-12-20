// guarded api-contract conformance (GENERATED lanes: flat Fastify, flat Hono, service Fastify,
// and service Hono).
//
// Drives `fixtures/api-contract-conformance/guarded/` over HTTP against the generated TS artifacts
// under `api.guard: required` (ADR-0066 Amendment 1). Flat Hono (`routesFileHono`) does not yet
// emit TPH subtypes or M:N traversal routes, so it runs the entity, projection and report scenarios
// while flat Fastify, service Fastify and service Hono run all 12 scenarios.

import { describe, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { API_CONTRACT_GUARDED_DIR, API_CONTRACT_GUARDED_SCENARIOS_DIR } from "../src/paths.ts";
import { openApiCheck } from "../src/api-contract-openapi-check.ts";
import { loadScenarios, runScenario } from "../src/api-contract-scenario.ts";
import { OUTPUT_LAYOUTS, postgresFor } from "../src/output-layout.ts";
import { API_LANES, laneLabel } from "../src/api-lane.ts";
import {
  startGeneratedGuardedServer,
  type GeneratedGuardedServerHandle,
  type GuardedLane,
  type GuardedSeed,
} from "../src/api-contract-guarded-generated-server.ts";

const SEED = JSON.parse(readFileSync(join(API_CONTRACT_GUARDED_DIR, "seed.json"), "utf8")) as GuardedSeed;
const META_PATH = join(API_CONTRACT_GUARDED_DIR, "meta.json");
const ALL_SCENARIOS = loadScenarios(API_CONTRACT_GUARDED_SCENARIOS_DIR);
const FLAT_HONO_SKIP = new Set(["m2m-traversal", "tph-base-reads", "tph-subtype-verbs"]);
const contractCheck = openApiCheck("guarded");

const LANES: readonly { lane: GuardedLane; label: string }[] = [
  ...API_LANES.map((lane) => ({ lane, label: laneLabel(lane) })),
  { lane: "routes-hono", label: "GENERATED flat Hono routes lane" },
];

for (const { lane, label } of LANES) {
  for (const layout of OUTPUT_LAYOUTS) {
    describe(`api contract guarded — ${label} [${layout}]`, () => {
      const startDb = postgresFor(layout);
      const scenarios =
        lane === "routes-hono"
          ? ALL_SCENARIOS.filter((s) => !FLAT_HONO_SKIP.has(s.name))
          : ALL_SCENARIOS;
      for (const scenario of scenarios) {
        test(scenario.name, async () => {
          const pg = await startDb();
          let server: GeneratedGuardedServerHandle | null = null;
          try {
            server = await startGeneratedGuardedServer(pg.connectionUri, META_PATH, API_CONTRACT_GUARDED_DIR, layout, lane);
            await server.applySeed(SEED);
            await runScenario(scenario, server.baseUrl, contractCheck);
          } finally {
            if (server) await server.close();
            await pg.stop();
          }
        }, { timeout: 60_000 });
      }
    });
  }
}
