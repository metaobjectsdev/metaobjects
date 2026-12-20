// operations api-contract conformance (GENERATED service lane).
//
// Drives fixtures/api-contract-conformance/operations/ over HTTP against the GENERATED service
// of one operational API's declared commands and queries (ADR-0066 §1), behind its emitted
// Fastify and Hono transports (ADR-0067 layers 4 and 5). Generated lane only — see the corpus
// README. One Postgres testcontainer per scenario (shared per file in the package layout).

import { describe, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { API_CONTRACT_OPERATIONS_DIR, API_CONTRACT_OPERATIONS_SCENARIOS_DIR } from "../src/paths.ts";
import { loadScenarios, runScenario, type ApiScenario } from "../src/api-contract-scenario.ts";
import { OUTPUT_LAYOUTS, postgresFor } from "../src/output-layout.ts";
import { laneLabel } from "../src/api-lane.ts";
import {
  startGeneratedOperationsServer,
  type GeneratedOperationsServerHandle,
  type OperationsSeed,
} from "../src/api-contract-operations-generated-server.ts";

const SEED = JSON.parse(readFileSync(join(API_CONTRACT_OPERATIONS_DIR, "seed.json"), "utf8")) as OperationsSeed;
const META_PATH = join(API_CONTRACT_OPERATIONS_DIR, "meta.json");

// ADR-0066 Amendment 1 §§3–4: TypeScript enforces the 401 `unauthenticated` rule on no-actor
// permission refusals, while the shared corpus YAML stays at 403 until the last port PR lands.
function with401NoActor(scenario: ApiScenario): ApiScenario {
  if (scenario.name !== "command-permission-refused") return scenario;
  return {
    ...scenario,
    requests: scenario.requests.map((r) =>
      r.id === "r1" ? { ...r, expect: { ...r.expect, status: 401, body: { error: "unauthenticated" } } } : r,
    ),
  };
}

for (const lane of ["service", "service-hono"] as const) for (const layout of OUTPUT_LAYOUTS) describe(`api contract operations — ${laneLabel(lane)} [${layout}]`, () => {
  const startDb = postgresFor(layout);
  for (const scenario of loadScenarios(API_CONTRACT_OPERATIONS_SCENARIOS_DIR).map(with401NoActor)) {
    test(scenario.name, async () => {
      const pg = await startDb();
      let server: GeneratedOperationsServerHandle | null = null;
      try {
        server = await startGeneratedOperationsServer(pg.connectionUri, META_PATH, API_CONTRACT_OPERATIONS_DIR, layout, lane);
        await server.applySeed(SEED);
        await runScenario(scenario, server.baseUrl);
      } finally {
        if (server) await server.close();
        await pg.stop();
      }
    }, { timeout: 60_000 });
  }
});
