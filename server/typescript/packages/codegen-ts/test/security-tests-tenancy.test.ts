// ADR-0072: the generated security suite asks, for every object whose rows belong to a tenant, for
// another tenant's row by its id. Which routes that is, and which writes answer 405, over the shared
// tenant corpus' model. `integration-tests/test/security-tests-e2e.test.ts` runs a generated suite.

import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { InMemoryStringSource, MetaDataLoader, type MetaRoot, type TenancySettings } from "@metaobjectsdev/metadata";
import { securityTestPlan, type SecurityTestSurface } from "../src/security-tests-walk.js";
import { renderSecurityTests } from "../src/templates/security-tests.js";

const CORPUS = resolve(import.meta.dir, "../../../../../fixtures/api-contract-conformance/tenant");
const CONFIG = JSON.parse(readFileSync(resolve(CORPUS, ".metaobjects/config.json"), "utf8")) as { tenancy: TenancySettings };

let root: MetaRoot;
beforeAll(async () => {
  const json = readFileSync(resolve(CORPUS, "meta.json"), "utf8");
  const res = await new MetaDataLoader().load([new InMemoryStringSource(json, { id: "meta.json", format: "json" })]);
  expect(res.errors).toEqual([]);
  root = res.root;
  root.apiGuard = "required";
  root.tenancy = CONFIG.tenancy;
});

const OWNED = [
  "documents",
  "documents/invoice",
  "documents/memo",
  "labels",
  "member_roles",
  "members",
  "orgs",
  "project_labels",
  "project_summaries",
  "projects",
  "roles",
  "tasks",
].map((p) => `GET /${p}/{id}`).sort();

describe("the security plan under tenancy", () => {
  for (const surface of ["all", "service"] as const satisfies readonly SecurityTestSurface[]) {
    test(`one cross-tenant case per object with a tenant's rows (${surface})`, () => {
      const plan = securityTestPlan(root, { surface });
      const cases = plan.cases.filter((c) => c.case === "cross_tenant");
      const served = new Set(plan.routes.map((r) => `${r.method} ${r.path}`));
      expect(cases.map((c) => `${c.method} ${c.path}`).sort()).toEqual(OWNED.filter((r) => served.has(r)));
      expect(cases.length).toBeGreaterThan(9);
      expect(cases.every((c) => c.permission !== null)).toBe(true);
    });

    test(`a shared object's writes and the tenant's create are refusals (${surface})`, () => {
      const refused = securityTestPlan(root, { surface }).routes.filter((r) => r.readOnlyRefusal === true);
      const keys = refused.map((r) => `${r.method} ${r.path}`);
      expect(keys).toContain("POST /regions");
      expect(keys).toContain("DELETE /regions/{id}");
      expect(keys).toContain("POST /orgs");
      expect(keys).not.toContain("PATCH /orgs/{id}");
      expect(refused.every((r) => r.permission === null)).toBe(true);
    });
  }

  test("without a get route the case falls to the next item route", () => {
    const plan = securityTestPlan(root, { surface: "service", filter: (o) => o.name === "Task", expose: ["delete"] });
    expect(plan.cases.filter((c) => c.case === "cross_tenant").map((c) => c.method)).toEqual(["DELETE"]);
  });

  test("the harness must name another tenant's row, and only then", () => {
    const opts = { framework: "bun", harnessImport: "./security.harness" } as const;
    expect(renderSecurityTests(securityTestPlan(root, { surface: "service" }), opts)).toContain("readonly otherTenant: {");
    root.tenancy = undefined;
    try {
      expect(renderSecurityTests(securityTestPlan(root), opts)).not.toMatch(/tenant/i);
    } finally {
      root.tenancy = CONFIG.tenancy;
    }
  });
});
