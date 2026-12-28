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
import { apisRule, extractsRule, schedulesRule, securityRule } from "../src/core/systems/systems-rules.js";

interface Shape {
  readonly schedule?: string;
  readonly timeZone?: string;
  readonly frequency?: string;
  readonly availableBy?: string;
  readonly op?: "export" | "import";
  readonly carries?: boolean;
}

function model(s: Shape = {}): string {
  const op = s.op ?? "export";
  const by = s.availableBy === undefined ? "" : `\n              availableBy: "${s.availableBy}"`;
  const tz = s.timeZone === undefined ? "" : `\n              timeZone: "${s.timeZone}"`;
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
              schedule: "${s.schedule ?? "0 2 * * *"}"${tz}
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
  [apisRule, extractsRule, schedulesRule, securityRule].flatMap((r) => [...r.check(root)].map((f) => f.code));

describe("systems model rules", () => {
  it("the systems provider registers apis, extracts, schedules, security and triggers, in that order", async () => {
    const root = await load(model());
    expect(modelRulesOf(root).filter((r) => r.providerId === SYSTEMS_CORE_PROVIDER_ID).map((r) => r.rule.id)).toEqual([
      "apis",
      "extracts",
      "schedules",
      "security",
      "triggers",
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
      ["daily by 03:00 UTC, run at 04:00 America/New_York (@availableBy not judged outside UTC)", { frequency: "daily", availableBy: "03:00", schedule: "0 4 * * *", timeZone: "America/New_York" }, true],
      ["daily by 03:00 UTC, run Mondays in America/New_York (@frequency still judged)", { frequency: "daily", availableBy: "03:00", schedule: "0 4 * * 1", timeZone: "America/New_York" }, false],
      ["daily by 03:00 UTC, run at 04:00 explicit UTC (@availableBy still judged)", { frequency: "daily", availableBy: "03:00", schedule: "0 4 * * *", timeZone: "UTC" }, false],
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

  describe("security", () => {
    it("a client holding a bucket grant through a @memberOf group fails with ERR_CLIENT_STORE_GRANT", async () => {
      const yaml = `
metadata:
  package: acme
  children:
    - system.software:
        name: Shop
        children:
          - resource.objectStore: { name: uploads }
          - role.group:
              name: readers
              children:
                - grant.objectStore: { resource: uploads, access: read }
          - role.service:
              name: browser
              memberOf: [readers]
          - app.client: { name: web, runsAs: browser }
`;
      const found = [...securityRule.check(await load(yaml))];
      expect(found.map((f) => [f.severity, f.code, f.node?.name])).toEqual([
        ["error", "ERR_CLIENT_STORE_GRANT", "web"],
      ]);
      expect(found[0]!.message).toContain("grant.objectStore");
      expect(found[0]!.message).toContain("acme::Shop.uploads");
    });

    it("a client whose role holds a volume grant fails with ERR_CLIENT_STORE_GRANT", async () => {
      const yaml = `
metadata:
  package: acme
  children:
    - system.software:
        name: Shop
        children:
          - resource.volume: { name: photos }
          - role.service:
              name: browser
              children:
                - grant.volume: { resource: photos, access: read }
          - app.client: { name: web, runsAs: browser }
`;
      const found = [...securityRule.check(await load(yaml))];
      expect(found.map((f) => [f.severity, f.code, f.node?.name])).toEqual([["error", "ERR_CLIENT_STORE_GRANT", "web"]]);
      expect(found[0]!.message).toContain("grant.volume");
    });

    it("a service running as schema owner through a @memberOf group warns with WARN_SERVICE_RUNS_AS_OWNER", async () => {
      const yaml = `
metadata:
  package: acme
  children:
    - system.software:
        name: Shop
        children:
          - resource.rdb: { name: db, schemas: [app] }
          - role.group:
              name: admins
              children:
                - grant.rdb: { resource: db, schema: app, access: owner }
          - role.service:
              name: api
              memberOf: [admins]
          - app.service: { name: api, runsAs: api }
`;
      const found = [...securityRule.check(await load(yaml))];
      expect(found.map((f) => [f.severity, f.code, f.node?.name])).toEqual([
        ["warn", "WARN_SERVICE_RUNS_AS_OWNER", "api"],
      ]);
      expect(found[0]!.message).toContain("schema app");
    });

    it("one role presenting a credential on two grants is not shared; two roles via grant.api are", async () => {
      const base = `
metadata:
  package: acme
  children:
    - object.value:
        name: Ping
        children:
          - field.string: { name: ok }
    - api.operational:
        name: ApiA
        children:
          - operation.query: { name: a, outputRef: Ping }
    - api.operational:
        name: ApiB
        children:
          - operation.query: { name: b, outputRef: Ping }
    - system.software:
        name: Shop
        children:
          - credential.secret: { name: sharedKey }
          - role.service:
              name: worker
              children:
                - grant.api: { api: ApiA, credential: sharedKey }
                - grant.api: { api: ApiB, credential: sharedKey }
          - role.service:
              name: second
              children:
                - grant.api: { api: ApiA%SECOND_CRED% }
`;
      expect([...securityRule.check(await load(base.replace("%SECOND_CRED%", "")))]).toEqual([]);
      const found = [...securityRule.check(await load(base.replace("%SECOND_CRED%", ", credential: sharedKey")))];
      expect(found.map((f) => [f.severity, f.code, f.node?.name])).toEqual([
        ["warn", "WARN_CREDENTIAL_SHARED", "sharedKey"],
      ]);
      expect(found[0]!.message).toContain("2 roles (acme::Shop.worker, acme::Shop.second)");
    });

    it("two roles naming the same credential on store grants trigger WARN_CREDENTIAL_SHARED; one role does not", async () => {
      const base = `
metadata:
  package: acme
  children:
    - system.software:
        name: Shop
        children:
          - resource.rdb: { name: db }
          - resource.keyValue: { name: cache }
          - credential.secret: { name: storeKey }
          - role.service:
              name: worker
              children:
                - grant.rdb: { resource: db, access: readWrite, credential: storeKey }
                - grant.keyValue: { resource: cache, access: read, credential: storeKey }
          - role.service:
              name: second
              children:
                - grant.rdb: { resource: db, access: read%SECOND_CRED% }
`;
      expect([...securityRule.check(await load(base.replace("%SECOND_CRED%", "")))]).toEqual([]);
      const found = [...securityRule.check(await load(base.replace("%SECOND_CRED%", ", credential: storeKey")))];
      expect(found.map((f) => [f.severity, f.code, f.node?.name])).toEqual([
        ["warn", "WARN_CREDENTIAL_SHARED", "storeKey"],
      ]);
      expect(found[0]!.message).toContain("2 roles (acme::Shop.worker, acme::Shop.second)");
    });

    it("a grant.api on a single-operation API omits @operations cleanly; a multi-operation API warns", async () => {
      const yaml = `
metadata:
  package: acme
  children:
    - object.value:
        name: Ping
        children:
          - field.string: { name: ok }
    - api.operational:
        name: OneOp
        children:
          - operation.query: { name: only, outputRef: Ping }
    - api.operational:
        name: TwoOps
        children:
          - operation.query: { name: first, outputRef: Ping }
          - operation.query: { name: second, outputRef: Ping }
    - system.software:
        name: Shop
        children:
          - role.service:
              name: caller
              children:
                - grant.api: { api: OneOp }
                - grant.api: { api: TwoOps }
`;
      const found = [...securityRule.check(await load(yaml))];
      expect(found.map((f) => [f.severity, f.code, f.node?.name])).toEqual([
        ["warn", "WARN_GRANT_ALL_OPERATIONS", "caller"],
      ]);
      expect(found[0]!.message).toContain("acme::TwoOps");
      expect(found[0]!.message).toContain("all 2 operations");
    });
  });
});
