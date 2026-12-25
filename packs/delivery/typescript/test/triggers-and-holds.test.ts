import { describe, expect, test } from "bun:test";
import {
  InMemoryStringSource,
  MetaDataLoader,
  composeRegistry,
  coreProviders,
} from "@metaobjectsdev/metadata";
import {
  ERR_DELIVERY_HEALTH_CONFLICT,
  ERR_SECRET_STORE_UNSET,
  heldTokens,
  namesContract,
  provider as deliveryProvider,
  readProcesses,
  settingsFindings,
  usesOf,
} from "../src/index.js";
import type { Settings } from "@metaobjectsdev/sdk";

async function loadYaml(files: Record<string, string>) {
  const registry = composeRegistry([...coreProviders, deliveryProvider]);
  return new MetaDataLoader({ registry, strict: true }).load(
    Object.entries(files).map(([id, text]) => new InMemoryStringSource(text, { id, format: "yaml" })),
  );
}

describe("runtime.process @healthCommand", () => {
  test("readProcesses reads healthCommand as an array of strings", async () => {
    const res = await loadYaml({
      "meta.yaml": `
metadata:
  package: acme
  children:
    - system.software:
        name: Shop
        children:
          - app.service:
              name: worker
              children:
                - runtime.process:
                    name: main
                    healthCommand:
                      - worker
                      - --check
`,
    });
    expect(res.errors).toEqual([]);
    const shop = res.root.children().find((c) => c.type === "system" && c.name === "Shop")!;
    const app = shop.children().find((c) => c.type === "app" && c.name === "worker")!;
    const processes = readProcesses(app);
    expect(processes).toHaveLength(1);
    expect(processes[0]!.healthCommand).toEqual(["worker", "--check"]);
    expect(processes[0]!.healthPath).toBeUndefined();
  });

  test("rejects @healthPath and @healthCommand on the same process", async () => {
    const res = await loadYaml({
      "meta.yaml": `
metadata:
  package: acme
  children:
    - system.software:
        name: Shop
        children:
          - app.service:
              name: worker
              children:
                - runtime.process:
                    name: main
                    port: 8080
                    healthPath: /health
                    healthCommand:
                      - worker
                      - --check
`,
    });
    expect(res.errors.map((e) => e.code)).toContain(ERR_DELIVERY_HEALTH_CONFLICT);
  });

  test("rejects empty @healthCommand or blank first element", async () => {
    const emptyRes = await loadYaml({
      "meta.yaml": `
metadata:
  package: acme
  children:
    - system.software:
        name: Shop
        children:
          - app.service:
              name: worker
              children:
                - runtime.process:
                    name: main
                    healthCommand: []
`,
    });
    expect(emptyRes.errors.map((e) => e.code)).toContain("ERR_BAD_ATTR_VALUE");

    const blankRes = await loadYaml({
      "meta.yaml": `
metadata:
  package: acme
  children:
    - system.software:
        name: Shop
        children:
          - app.service:
              name: worker
              children:
                - runtime.process:
                    name: main
                    healthCommand: ["   "]
`,
    });
    expect(blankRes.errors.map((e) => e.code)).toContain("ERR_BAD_ATTR_VALUE");

    const multiLineRes = await loadYaml({
      "meta.yaml": `
metadata:
  package: acme
  children:
    - system.software:
        name: Shop
        children:
          - app.service:
              name: worker
              children:
                - runtime.process:
                    name: main
                    healthCommand: ["sh", "-c", "true\\nfalse"]
`,
    });
    expect(multiLineRes.errors.map((e) => e.code)).toContain("ERR_BAD_ATTR_VALUE");
  });
});

describe("role.service @holds", () => {
  const baseYaml = {
    "meta.estate.yaml": `
metadata:
  package: acme
  children:
    - organization.company:
        name: Acme
    - location.jurisdiction:
        name: EU
        countries: [NL]
        children:
          - location.region:
              name: EuWest
    - environment.stage:
        name: Production
        owner: Acme
        purpose: production
    - api.operational:
        name: BillingApi
    - system.software:
        name: Billing
        owner: Acme
        children:
          - resource.rdb:
              name: db
          - role.token:
              name: shopReader
              heldBy: Shop
              children:
                - grant.rdb:
                    resource: db
                    access: read
                - grant.api:
                    api: BillingApi
    - system.software:
        name: Shop
        owner: Acme
        children:
          - role.service:
              name: reporter
              holds:
                - Billing.shopReader
          - role.service:
              name: auditor
              holds:
                - Billing.shopReader
          - app.service:
              name: reporter
              runsAs: reporter
          - app.service:
              name: auditor
              runsAs: auditor
    - deployment.system:
        name: shop-prod
        system: Shop
        environment: Production
        locations: [EU.EuWest]
`,
  };

  test("gives the holding role's app adopted variables for the token's grants without claiming ownership of the resource", async () => {
    const res = await loadYaml(baseYaml);
    expect(res.errors).toEqual([]);
    const shop = res.root.children().find((c) => c.type === "system" && c.name === "Shop")!;
    const reporterRole = shop.children().find((c) => c.type === "role" && c.name === "reporter")!;
    const reporterApp = shop.children().find((c) => c.type === "app" && c.name === "reporter")!;

    expect(heldTokens(reporterRole).map((t) => t.name)).toEqual(["shopReader"]);
    // Holding a token of Billing does not make Shop provision Billing's database.
    expect(usesOf(reporterApp)).toEqual([]);

    const contract = namesContract(res.root);
    const shopEntry = contract.systems.find((s) => s.system === "acme::Shop")!;
    const appEntry = shopEntry.apps.find((a) => a.app === "acme::Shop.reporter")!;
    const byName = new Map(appEntry.variables.map((v) => [v.name, v]));

    expect(byName.get("BILLING_DB_NAME")?.value).toBe("billing_db");
    expect(byName.get("BILLING_DB_USERNAME")?.value).toBe("billing_shop_reader");
    expect(byName.get("BILLING_DB_PASSWORD")).toEqual({
      name: "BILLING_DB_PASSWORD",
      of: "acme::Billing.db",
      output: "password",
      secret: true,
      key: "BILLING_SHOP_READER_DB_PASSWORD",
      keySource: "adopted",
    });
    expect(byName.get("BILLING_API_ADDRESS")).toEqual({
      name: "BILLING_API_ADDRESS",
      of: "acme::BillingApi",
      output: "address",
    });
    expect(byName.get("BILLING_API_CREDENTIAL")).toEqual({
      name: "BILLING_API_CREDENTIAL",
      of: "acme::BillingApi",
      output: "credential",
      secret: true,
      key: "BILLING_SHOP_READER_BILLING_API_CREDENTIAL",
      keySource: "adopted",
    });
  });

  test("requires an adopted secret store when a role holds a token with secrets", async () => {
    const res = await loadYaml(baseYaml);
    expect(res.errors).toEqual([]);
    const settingsNoAdopted = {
      files: [],
      origins: new Map(),
      originOf: () => undefined,
      data: {
        targets: { t1: { platform: "docker", country: "NL" } },
        placement: [{ location: "EU.EuWest", target: "t1" }],
        platforms: { docker: { emitter: "compose" } },
        secrets: {
          stores: { vault: { product: "infisical" } },
          generated: { docker: "vault" },
        },
      },
    } as unknown as Settings;
    const findingsMissing = settingsFindings(res.root, settingsNoAdopted);
    expect(findingsMissing.some((f) => f.code === ERR_SECRET_STORE_UNSET)).toBe(true);

    const settingsWithAdopted = {
      ...settingsNoAdopted,
      data: {
        ...settingsNoAdopted.data,
        secrets: { ...settingsNoAdopted.data.secrets!, adopted: "vault" },
      },
    } as unknown as Settings;
    const findingsOk = settingsFindings(res.root, settingsWithAdopted);
    expect(findingsOk.some((f) => f.code === ERR_SECRET_STORE_UNSET)).toBe(false);
  });

  test("refuses holding a token whose @heldBy does not name the role's system and refuses @heldBy pointing at a role", async () => {
    const wrongSystem = await loadYaml({
      "meta.yaml": `
metadata:
  package: acme
  children:
    - organization.company:
        name: Partner
    - system.software:
        name: Billing
        children:
          - role.token:
              name: partnerTok
              heldBy: Partner
    - system.software:
        name: Shop
        children:
          - role.service:
              name: reporter
              holds:
                - Billing.partnerTok
`,
    });
    expect(wrongSystem.errors.map((e) => e.code)).toContain("ERR_TOKEN_NOT_HELD_BY_SYSTEM");

    const heldByRole = await loadYaml({
      "meta.yaml": `
metadata:
  package: acme
  children:
    - system.software:
        name: Shop
        children:
          - role.service:
              name: reporter
    - system.software:
        name: Billing
        children:
          - role.token:
              name: shopTok
              heldBy: Shop.reporter
`,
    });
    expect(heldByRole.errors.map((e) => e.code)).toContain("ERR_REF_WRONG_KIND");
  });
});
