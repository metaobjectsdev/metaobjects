// FR-017 Tier 5 — TPH polymorphic CRUD api-contract conformance (BOTH lanes).
//
// Drives the fixtures/api-contract-conformance/tph/ scenarios (polymorphic
// list/get, per-subtype list/create, per-subtype update/delete, cross-subtype
// 404) over HTTP against:
//   1. the HAND-ROLLED reference server (api-contract-tph-server.ts), and
//   2. the GENERATED routes artifact (api-contract-tph-generated-server.ts) —
//      the emitted Auth.routes.ts booted unmodified.
//
// One Postgres testcontainer per scenario per lane (full isolation, mirrors the
// single-entity + M:N api-contract lanes). The two lanes share the same corpus
// + assertion runner, so a contract drift in either surfaces here.

import { describe, test } from "bun:test";
import { proveFile } from "@metaobjectsdev/conformance/proof";
import { API_LANES, laneLabel } from "../src/api-lane.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { API_CONTRACT_TPH_DIR, API_CONTRACT_TPH_SCENARIOS_DIR } from "../src/paths.ts";
import { openApiCheck, type ContractCheck } from "../src/api-contract-openapi-check.ts";
import { loadScenarios, assertResponse, type ApiScenario, parseBodyExact, runScenario as runFullScenario } from "../src/api-contract-scenario.ts";
import { startPostgres } from "../src/postgres-container.ts";
import { OUTPUT_LAYOUTS, postgresFor } from "../src/output-layout.ts";
import { startTphServer, type TphServerHandle } from "../src/api-contract-tph-server.ts";
import {
  startGeneratedTphServer,
  type GeneratedTphServerHandle,
  type TphSeed,
} from "../src/api-contract-tph-generated-server.ts";

const SEED = JSON.parse(readFileSync(join(API_CONTRACT_TPH_DIR, "seed.json"), "utf8")) as TphSeed;
const META_PATH = join(API_CONTRACT_TPH_DIR, "meta.json");
const API_CONTRACT_TPH_LIST_SCENARIOS_DIR = join(API_CONTRACT_TPH_DIR, "list-query");

// 120s per scenario: each spins up its own server + Testcontainers PG. The old
// 60s ceiling was hit once by the generated lane under cold 4-way parallel
// docker load on the local-ci runner; the headroom absorbs that startup jitter
// without weakening the assertions. Both lanes share the same boot cost.
const TPH_SCENARIO_TIMEOUT_MS = 120_000;

interface Lane { baseUrl: string; applySeed(s: TphSeed): Promise<void>; close(): Promise<void>; }

describe("api contract TPH — hand-rolled reference lane", () => {
  for (const scenario of loadScenarios(API_CONTRACT_TPH_SCENARIOS_DIR)) {
    test(scenario.name, async () => {
      const pg = await startPostgres();
      let server: TphServerHandle | null = null;
      try {
        server = await startTphServer(pg.connectionUri);
        await server.applySeed(SEED);
        await runScenario(scenario, server);
      } finally {
        if (server) await server.close();
        await pg.stop();
      }
    }, { timeout: TPH_SCENARIO_TIMEOUT_MS });
  }
});

for (const lane of API_LANES) for (const layout of OUTPUT_LAYOUTS) describe(`api contract TPH — ${laneLabel(lane)} [${layout}]`, () => {
  const startDb = postgresFor(layout);
  for (const scenario of loadScenarios(API_CONTRACT_TPH_SCENARIOS_DIR)) {
    test(scenario.name, async () => {
      const pg = await startDb();
      let server: GeneratedTphServerHandle | null = null;
      try {
        server = await startGeneratedTphServer(pg.connectionUri, META_PATH, layout, lane);
        await server.applySeed(SEED);
        await runScenario(scenario, server, openApiCheck("tph"));
      } finally {
        if (server) await server.close();
        await pg.stop();
      }
    }, { timeout: TPH_SCENARIO_TIMEOUT_MS });
  }
  for (const scenario of loadScenarios(API_CONTRACT_TPH_LIST_SCENARIOS_DIR)) {
    test(scenario.name, async () => {
      const pg = await startDb();
      let server: GeneratedTphServerHandle | null = null;
      try {
        server = await startGeneratedTphServer(pg.connectionUri, META_PATH, layout, lane);
        await server.applySeed(SEED);
        await runFullScenario(scenario, server.baseUrl);
      } finally {
        if (server) await server.close();
        await pg.stop();
      }
    }, { timeout: TPH_SCENARIO_TIMEOUT_MS });
  }
});

async function runScenario(scenario: ApiScenario, server: Lane, check?: ContractCheck): Promise<void> {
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
    check?.(req, res.status, bodyText);
  }
  proveFile(scenario.sourcePath);
}
