// FR-044 view-backed-report api-contract conformance (GENERATED lane).
//
// Drives fixtures/api-contract-conformance/report/ over HTTP against the GENERATED
// report routes — the emitted <Report>.routes.ts files booted unmodified against a
// real Postgres testcontainer, with the views the real lowering produces. Generated
// lane only — see the corpus README. One Postgres database and one server per lane and layout,
// reseeded before every test.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { proveFile } from "@metaobjectsdev/conformance/proof";
import { API_LANES, laneLabel, type ApiLane } from "../src/api-lane.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { API_CONTRACT_REPORT_DIR, API_CONTRACT_REPORT_SCENARIOS_DIR } from "../src/paths.ts";
import { openApiCheck, type ContractCheck } from "../src/api-contract-openapi-check.ts";
import { loadScenarios, assertResponseFull, type ApiScenario } from "../src/api-contract-scenario.ts";
import { OUTPUT_LAYOUTS, type OutputLayout } from "../src/output-layout.ts";
import { startPostgres, type RunningPg } from "../src/postgres-container.ts";
import {
  startGeneratedReportServer,
  type GeneratedReportServerHandle,
  type ReportSeed,
} from "../src/api-contract-report-generated-server.ts";

const SEED = JSON.parse(
  readFileSync(join(API_CONTRACT_REPORT_DIR, "seed.json"), "utf8"),
) as ReportSeed;
const META_PATH = join(API_CONTRACT_REPORT_DIR, "meta.json");

const SERVED_PATHS: Array<[string, string]> = [
  ["InvoiceStatusTotals", "/api/invoice_status_totals"],
  ["InvoicesByMonth", "/api/invoices_by_months"],
  ["InvoiceTotals", "/api/invoice_totals"],
  ["InvoiceCalendar", "/api/invoice_calendars"],
  ["InvoiceDisputes", "/api/invoice_disputes"],
  ["ProductRevenue", "/api/product_revenues"],
  ["SalesByCategory", "/api/sales_by_categories"],
  ["SalesBySku", "/api/sales_by_skus"],
  ["ProductRefunds", "/api/product_refunds"],
];

const contractCheck: ContractCheck = openApiCheck("report");

// Generation, the schema and the server boot happen ONCE per lane and layout, not once per test, as in
// api-contract-report-sqlite.test.ts. A report is read-only, so every test here only reads or is
// refused a write; it reseeds (truncate, then insert) before it runs, so no state carries over.
function sharedServer(layout: OutputLayout, lane: ApiLane) {
  let pg: RunningPg | undefined;
  let server: GeneratedReportServerHandle | undefined;
  beforeAll(async () => {
    pg = await startPostgres();
    server = await startGeneratedReportServer(pg.connectionUri, META_PATH, layout, lane);
  }, 240_000);
  afterAll(async () => {
    await server?.close();
    await pg?.stop();
  }, 60_000);
  return async (fn: (server: GeneratedReportServerHandle) => Promise<void>): Promise<void> => {
    if (server === undefined) throw new Error("the report server did not start");
    await server.applySeed(SEED);
    await fn(server);
  };
}

for (const lane of API_LANES) for (const layout of OUTPUT_LAYOUTS) describe(`api contract report (FR-044) — ${laneLabel(lane)} [${layout}]`, () => {
  const withServer = sharedServer(layout, lane);

  for (const scenario of loadScenarios(API_CONTRACT_REPORT_SCENARIOS_DIR)) {
    test(scenario.name, async () => {
      await withServer((server) => runScenario(scenario, server));
    }, { timeout: 60_000 });
  }

  test("the seeded report rows are what the views return", async () => {
    await withServer(async (server) => {
      for (const [name, path] of SERVED_PATHS) {
        const res = await fetch(server.baseUrl + path);
        expect(res.status).toBe(200);
        const actual = (await res.json()) as Array<Record<string, unknown>>;
        const expected = SEED.reports?.[name];
        if (expected === undefined) throw new Error(`seed.json has no reports.${name}`);
        expect(actual.length).toBe(expected.length);
        const unmatched = [...actual];
        for (const want of expected) {
          const idx = unmatched.findIndex((got) => rowsEqual(got, want));
          if (idx < 0) {
            throw new Error(
              `${name}: no returned row equals ${JSON.stringify(want)}; got ${JSON.stringify(actual)}`,
            );
          }
          unmatched.splice(idx, 1);
        }
      }
    });
  }, { timeout: 60_000 });
});

/** paidShare compares numerically (a decimal's spelling is the port's own); every other
 *  key by strict equality. */
function rowsEqual(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  if (keysA.join(",") !== keysB.join(",")) return false;
  return keysA.every((k) =>
    k === "paidShare" ? Number(a[k]) === Number(b[k]) : a[k] === b[k],
  );
}

async function runScenario(
  scenario: ApiScenario,
  server: GeneratedReportServerHandle,
): Promise<void> {
  for (const req of scenario.requests) {
    const init: RequestInit = { method: req.method };
    const headers: Record<string, string> = { ...req.headers };
    if (req.body !== undefined) {
      init.body = JSON.stringify(req.body);
      headers["content-type"] = "application/json";
    }
    if (Object.keys(headers).length > 0) init.headers = headers;
    const res = await fetch(server.baseUrl + req.path, init);
    const bodyText = await res.text();
    assertResponseFull(scenario.name, req, res.status, bodyText, (name) => res.headers.get(name));
    contractCheck(req, res.status, bodyText);
  }
  proveFile(scenario.sourcePath);
}
