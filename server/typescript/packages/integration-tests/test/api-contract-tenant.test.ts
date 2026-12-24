// tenant api-contract conformance (GENERATED service lanes on Fastify and Hono).
//
// Drives `fixtures/api-contract-conformance/tenant/` over HTTP against the service generated with
// `tenancy` set (ADR-0072), on the schema `meta migrate` would write for the same model. One server
// per lane and layout; the seed is applied again before every scenario.

import { afterAll, beforeAll, beforeEach, describe, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { laneLabel } from "../src/api-lane.ts";
import { loadScenarios, runScenario } from "../src/api-contract-scenario.ts";
import {
  startGeneratedTenantServer,
  type GeneratedTenantServerHandle,
  type TenantLane,
  type TenantSeed,
} from "../src/api-contract-tenant-generated-server.ts";
import { OUTPUT_LAYOUTS } from "../src/output-layout.ts";
import { API_CONTRACT_TENANT_DIR, API_CONTRACT_TENANT_SCENARIOS_DIR } from "../src/paths.ts";
import { startPostgres, type RunningPg } from "../src/postgres-container.ts";

const SEED = JSON.parse(readFileSync(join(API_CONTRACT_TENANT_DIR, "seed.json"), "utf8")) as TenantSeed;
const META_PATH = join(API_CONTRACT_TENANT_DIR, "meta.json");
const SCENARIOS = loadScenarios(API_CONTRACT_TENANT_SCENARIOS_DIR);
const LANES: readonly TenantLane[] = ["service", "service-hono"];

let pg: RunningPg;
beforeAll(async () => {
  pg = await startPostgres();
}, 120_000);
afterAll(async () => {
  await pg?.stop();
}, 60_000);

for (const lane of LANES) {
  for (const layout of OUTPUT_LAYOUTS) {
    describe(`api contract tenant — ${laneLabel(lane)} [${layout}]`, () => {
      let server: GeneratedTenantServerHandle;
      beforeAll(async () => {
        server = await startGeneratedTenantServer(pg.connectionUri, META_PATH, layout, lane);
      }, 60_000);
      afterAll(async () => {
        await server?.close();
      });
      beforeEach(async () => {
        await server.applySeed(SEED);
      });
      for (const scenario of SCENARIOS) {
        test(scenario.name, async () => {
          await runScenario(scenario, server.baseUrl);
        }, { timeout: 30_000 });
      }
    });
  }
}
