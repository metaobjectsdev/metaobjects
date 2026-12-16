// The systems provider's model rules (src/core/systems/systems-rules.ts): the edges the
// Quillhaven corpus (fixtures/systems-conformance/, stage "verify") does not reach — weekly
// and monthly promises, cron's either-day rule, a schedule with no one meaning, a stub
// system, imported APIs and a model with no system at all.

import { describe, expect, it } from "bun:test";
import { MetaDataLoader } from "../src/loader/meta-data-loader.js";
import { InMemoryStringSource } from "../src/loader/meta-data-source.js";
import { composeRegistry } from "../src/provider.js";
import { coreProviders } from "../src/core-types.js";
import type { MetaRoot } from "../src/shared/meta-root.js";
import { modelRulesOf } from "../src/model-rules.js";
import { SYSTEMS_CORE_PROVIDER_ID } from "../src/core/systems/systems-provider.js";
import { apisRule, extractsRule, schedulesRule } from "../src/core/systems/systems-rules.js";

interface Shape {
  readonly schedule?: string;
  readonly frequency?: string;
  readonly availableBy?: string;
  readonly op?: "export" | "import";
  readonly carries?: boolean;
}

function model(s: Shape = {}): string {
  const op = s.op ?? "export";
  const by = s.availableBy === undefined ? "" : `\n              availableBy: "${s.availableBy}"`;
  return `
metadata:
  package: acme
  children:
    - system.software:
        name: Parcels
        children:
          - resource.rdb:
              name: db
              schemas: [reporting]
          - resource.objectStore:
              name: drops${s.carries === false ? "" : "\n              carries: [Feed]"}
          - role.service:
              name: exporter
              children:
                - grant.rdb:
                    resource: db
                    schema: reporting
                    access: read
                    maintain: true
          - app.job:
              name: feedJob
              runsAs: exporter
              schedule: "${s.schedule ?? "0 2 * * *"}"
              extracts: Line
              provides: [Feed]
    - object.value:
        name: Row
        children:
          - field.string: { name: code }
          - field.int: { name: count }
    - object.projection:
        name: Line
        children:
          - source.rdb:
              resource: Parcels.db
              schema: reporting
              kind: materializedView
              materializedView: line
          - field.string: { name: code }
          - field.int: { name: count }
    - api.batch:
        name: Feed
        children:
          - operation.${op}:
              name: lines
              ${op === "export" ? "outputRef" : "inputRef"}: Row
              frequency: ${s.frequency ?? "daily"}${by}
              children:
                - binding.file:
                    transport: sftp
                    path: lines/
                    fileName: "lines-{date}.csv"
                    format: csv
`;
}

async function load(yaml: string, setup?: (root: MetaRoot) => void): Promise<MetaRoot> {
  const res = await new MetaDataLoader({ registry: composeRegistry([...coreProviders]), strict: true }).load([
    new InMemoryStringSource(yaml, { id: "model.yaml", format: "yaml" }),
  ]);
  if (res.errors.length > 0) throw new Error(res.errors.map((e) => e.message).join("\n"));
  setup?.(res.root);
  return res.root;
}

const codes = (root: MetaRoot): string[] =>
  [apisRule, extractsRule, schedulesRule].flatMap((r) => [...r.check(root)].map((f) => f.code));

describe("systems model rules", () => {
  it("the systems provider registers apis, extracts and schedules, in that order", async () => {
    const root = await load(model());
    expect(modelRulesOf(root).filter((r) => r.providerId === SYSTEMS_CORE_PROVIDER_ID).map((r) => r.rule.id)).toEqual([
      "apis",
      "extracts",
      "schedules",
    ]);
  });

  it("a model that keeps every promise finds nothing", async () => {
    expect(codes(await load(model()))).toEqual([]);
  });

  describe("schedules", () => {
    const cases: [string, Shape, boolean][] = [
      ["weekly by Mon 06:00, run Mondays at 05:00", { frequency: "weekly", availableBy: "Mon 06:00", schedule: "0 5 * * 1" }, true],
      ["weekly by Mon 06:00, run Mondays at 07:00", { frequency: "weekly", availableBy: "Mon 06:00", schedule: "0 7 * * 1" }, false],
      ["weekly by Wed 06:00, run Tuesdays", { frequency: "weekly", availableBy: "Wed 06:00", schedule: "0 23 * * 2" }, true],
      ["weekly, no time, run Sundays", { frequency: "weekly", schedule: "0 23 * * 7" }, true],
      ["weekly, run on the 1st of the month", { frequency: "weekly", schedule: "0 1 1 * *" }, false],
      ["monthly by 1 06:00, run on the 1st at 05:00", { frequency: "monthly", availableBy: "1 06:00", schedule: "0 5 1 * *" }, true],
      ["monthly by 3 06:00, run on the 2nd", { frequency: "monthly", availableBy: "3 06:00", schedule: "0 9 2 * *" }, true],
      ["monthly, run on the 31st", { frequency: "monthly", schedule: "0 1 31 * *" }, false],
      ["monthly, run on the 28th", { frequency: "monthly", schedule: "0 1 28 * *" }, true],
      ["monthly, run in January only", { frequency: "monthly", schedule: "0 1 1 1 *" }, false],
      // Both day fields restricted: cron runs on either, so the 1st OR any Monday.
      ["daily, the 1st or Mondays", { frequency: "daily", schedule: "0 1 1 * 1" }, false],
      ["weekly, the 1st or Mondays", { frequency: "weekly", schedule: "0 1 1 * 1" }, true],
      ["hourly by :30, run at :15", { frequency: "hourly", availableBy: ":30", schedule: "15 * * * *" }, true],
      ["hourly by :10, run at :15", { frequency: "hourly", availableBy: ":10", schedule: "15 * * * *" }, false],
      ["hourly, every other hour", { frequency: "hourly", schedule: "0 */2 * * *" }, false],
      ["daily by 03:00, run twice, the first before", { frequency: "daily", availableBy: "03:00", schedule: "0 2,14 * * *" }, true],
      ["an import, daily, run weekly", { op: "import", frequency: "daily", schedule: "0 2 * * 1" }, false],
      ["an import, weekly, run daily", { op: "import", frequency: "weekly", schedule: "0 2 * * *" }, true],
    ];
    for (const [name, shape, keeps] of cases) {
      it(name, async () => {
        const got = codes(await load(model(shape)));
        expect(got).toEqual(keeps ? [] : ["ERR_SCHEDULE_BREAKS_PROMISE"]);
      });
    }

    it("a schedule with no one meaning is not judged", async () => {
      expect(codes(await load(model({ frequency: "hourly", schedule: "not a cron" })))).toEqual([]);
    });
  });

  describe("extracts", () => {
    const viaGroup = (grant: string): string =>
      model()
        .replace(
          /          - role\.service:[\s\S]*?maintain: true\n/,
          `          - role.group:
              name: support
              children:
                - grant.rdb:
                    resource: db
                    schema: reporting
${grant}
          - role.service:
              name: exporter
              memberOf: [support]
`,
        );

    it("a grant the job's role holds through a group counts", async () => {
      expect(codes(await load(viaGroup("                    access: read\n                    maintain: true")))).toEqual([]);
    });

    it("a group grant with no maintain leaves a materialized view unrefreshed, not ungranted", async () => {
      const root = await load(viaGroup("                    access: read"));
      expect([...extractsRule.check(root)].map((f) => f.code)).toEqual(["WARN_MATVIEW_NEVER_REFRESHED"]);
    });

    it("a grant held through a group of a group counts, and a membership cycle ends", async () => {
      const yaml = viaGroup("                    access: owner")
        .replace("memberOf: [support]", "memberOf: [staff]")
        .replace(
          "          - role.service:",
          `          - role.group:
              name: staff
              memberOf: [support]
          - role.service:`,
        )
        .replace("name: support\n", "name: support\n              memberOf: [staff]\n");
      expect(codes(await load(yaml))).toEqual([]);
    });
  });

  describe("apis", () => {
    it("a batch API nothing carries is ERR_API_NOT_CARRIED, at the providing app", async () => {
      const root = await load(model({ carries: false }));
      const found = [...apisRule.check(root)];
      expect(found.map((f) => f.code)).toEqual(["ERR_API_NOT_CARRIED"]);
      expect(found[0]!.node?.name).toBe("feedJob");
      expect(found[0]!.message).toContain("resource.objectStore");
    });

    it("a system that declares no resource is known by its contract and not judged", async () => {
      const yaml = `
metadata:
  package: broker
  children:
    - system.software:
        name: Brokerage
        children:
          - app.service: { name: intake, provides: [Intake] }
    - object.value:
        name: Filing
        children:
          - field.string: { name: ref }
    - api.batch:
        name: Intake
        children:
          - operation.import:
              name: filings
              inputRef: Filing
              frequency: daily
              children:
                - binding.file: { transport: sftp, path: in/, fileName: "f-{date}.csv", format: csv }
`;
      expect(codes(await load(yaml))).toEqual([]);
    });

    it("an API in a package a dependency owns is the owner's: no provider in sight is not an error", async () => {
      const yaml = model().replace("provides: [Feed]", "provides: []");
      expect(codes(await load(yaml))).toContain("ERR_API_NO_PROVIDER");
      const root = await load(yaml, (r) => {
        r.importedPackages = new Set(["acme"]);
      });
      expect(codes(root)).toEqual([]);
    });

    it("a model whose own sources declare no system runs no provider check (ADR-0066 projects)", async () => {
      const yaml = `
metadata:
  package: shop
  children:
    - object.value:
        name: Quote
        children:
          - field.string: { name: sku }
    - api.operational:
        name: Pricing
        children:
          - operation.query:
              name: quote
              outputRef: Quote
              children:
                - binding.rest: { method: GET, path: /quote }
`;
      expect(codes(await load(yaml))).toEqual([]);
    });
  });
});
