// FR-044 view-backed-report api-contract conformance, GENERATED lane, on MySQL 8.4.
//
// The cross-port corpus (api-contract-report.test.ts) runs the emitted routes on Postgres and
// api-contract-report-sqlite.test.ts on SQLite. This boots the same EMITTED report routes,
// unmodified, on a real MySQL with the views `buildReportViews({ dialect: "mysql" })` produces,
// and runs every shared scenario plus the seeded view rows. MySQL differs on the wire in the
// places the engine does: a ratio keeps its DECIMAL scale (`"0.4000"` where Postgres says
// `"0.4"`), so a decimal compares numerically, as the Postgres lane does. Requires Docker (or
// METAOBJECTS_TEST_MYSQL_URL).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { API_LANES, laneLabel, type ApiLane } from "../src/api-lane.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { API_CONTRACT_REPORT_DIR, API_CONTRACT_REPORT_SCENARIOS_DIR } from "../src/paths.ts";
import { loadScenarios, runScenario } from "../src/api-contract-scenario.ts";
import { rowsEqual, type ReportSeed } from "../src/api-contract-report-generated-server.ts";
import { OUTPUT_LAYOUTS, type OutputLayout } from "../src/output-layout.ts";
import { startMysqlReportServer, type MysqlReportServerHandle } from "../src/api-contract-report-mysql-server.ts";
import { startMysql, type MysqlContainerHandle } from "../src/mysql-container.ts";

const SEED = JSON.parse(readFileSync(join(API_CONTRACT_REPORT_DIR, "seed.json"), "utf8")) as ReportSeed;
const META_PATH = join(API_CONTRACT_REPORT_DIR, "meta.json");

const SERVED_PATHS: Array<[string, string]> = [
  ["InvoiceStatusTotals", "/api/invoice_status_totals"],
  ["InvoicesByMonth", "/api/invoices_by_months"],
  ["InvoiceTotals", "/api/invoice_totals"],
  ["ProductRevenue", "/api/product_revenues"],
  ["ProductRefunds", "/api/product_refunds"],
];

let container: MysqlContainerHandle;
beforeAll(async () => { container = await startMysql(); }, 240_000);
afterAll(async () => { await container?.stop(); }, 60_000);

// Generation and the server boot happen ONCE per lane and layout, not once per test, as in
// api-contract-report-sqlite.test.ts. A report is read-only, so every test here only reads or is
// refused a write; it reseeds before it runs, so no state carries from one test into the next. The
// zero-row test reseeds too: a second server would rebuild the one database this one is reading.
function sharedServer(layout: OutputLayout, lane: ApiLane) {
  let server: MysqlReportServerHandle | undefined;
  beforeAll(async () => { server = await startMysqlReportServer(container.url, META_PATH, layout, lane); }, 120_000);
  afterAll(async () => { await server?.close(); }, 60_000);
  return async (fn: (server: MysqlReportServerHandle) => Promise<void>, seed: ReportSeed = SEED): Promise<void> => {
    if (server === undefined) throw new Error("the report server did not start");
    await server.applySeed(seed);
    await fn(server);
  };
}

for (const lane of API_LANES) for (const layout of OUTPUT_LAYOUTS) describe(`api contract report (FR-044) — ${laneLabel(lane)} on MySQL [${layout}]`, () => {
  const withServer = sharedServer(layout, lane);

  test("a ratio is a decimal string (MySQL keeps its scale), and the integers around it stay numbers", async () => {
    await withServer(async (server) => {
      const res = await fetch(server.baseUrl + "/api/invoice_totals");
      expect(res.status).toBe(200);
      const rows = (await res.json()) as Array<Record<string, unknown>>;
      expect(rows.length).toBe(1);
      expect(typeof rows[0]!["paidShare"]).toBe("string");
      expect(Number(rows[0]!["paidShare"])).toBe(0.4);
      expect(rows[0]!["invoices"]).toBe(5);
      expect(rows[0]!["totalCents"]).toBe(315500);
    });
  }, { timeout: 120_000 });

  test("a ratio over zero rows is null", async () => {
    await withServer(async (server) => {
      const res = await fetch(server.baseUrl + "/api/invoice_totals");
      expect(await res.json()).toEqual([{ invoices: 0, totalCents: null, paidShare: null }]);
    }, { invoices: [] });
  }, { timeout: 120_000 });

  test("the seeded report rows are what the views return", async () => {
    await withServer(async (server) => {
      for (const [name, path] of SERVED_PATHS) {
        const res = await fetch(server.baseUrl + path);
        expect(res.status).toBe(200);
        const actual = (await res.json()) as Array<Record<string, unknown>>;
        const expected = SEED.reports![name]!;
        expect(actual.length).toBe(expected.length);
        const unmatched = [...actual];
        for (const want of expected) {
          const idx = unmatched.findIndex((got) => rowsEqual(got, want));
          if (idx < 0) throw new Error(`${name}: no returned row equals ${JSON.stringify(want)}; got ${JSON.stringify(actual)}`);
          unmatched.splice(idx, 1);
        }
      }
    });
  }, { timeout: 120_000 });

  // The package layout runs the named tests above only: it does not change what a scenario
  // asserts, and the Postgres report lane runs every scenario in both layouts.
  for (const scenario of layout === "flat" ? loadScenarios(API_CONTRACT_REPORT_SCENARIOS_DIR) : []) {
    test(`shared scenario: ${scenario.name}`, async () => {
      await withServer((server) => runScenario(scenario, server.baseUrl));
    }, { timeout: 120_000 });
  }
});
