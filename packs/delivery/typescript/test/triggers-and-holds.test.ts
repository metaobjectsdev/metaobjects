import { describe, expect, test } from "bun:test";
import {
  InMemoryStringSource,
  MetaDataLoader,
  composeRegistry,
  coreProviders,
  modelRulesOf,
} from "@metaobjectsdev/metadata";
import {
  ADDRESS_ADOPTED,
  ADDRESS_RESOLVED,
  ERR_DELIVERY_HEALTH_CONFLICT,
  ERR_NAMES_CLASH,
  ERR_PRODUCT_UNSET,
  ERR_REPLICATION_UNDECLARED,
  ERR_RESIDENCY_REACHED_FROM_OUTSIDE,
  ERR_SECRET_STORE_UNSET,
  ERR_TOKEN_RESOURCE_UNPROVISIONED,
  WARN_PROVISION_UNUSED,
  addressList,
  appGrants,
  derivedProvisions,
  heldTokens,
  namesContract,
  namesFindings,
  placementFindings,
  provider as deliveryProvider,
  readProcesses,
  residencyFindings,
  settingsFindings,
  usesOf,
} from "../src/index.js";
import type { Settings } from "@metaobjectsdev/sdk";

const errorCodes = (errors: readonly Error[]): (string | undefined)[] =>
  errors.map((e) => (e as { code?: string }).code);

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
    expect(errorCodes(res.errors)).toContain(ERR_DELIVERY_HEALTH_CONFLICT);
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
    expect(errorCodes(emptyRes.errors)).toContain("ERR_BAD_ATTR_VALUE");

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
    expect(errorCodes(blankRes.errors)).toContain("ERR_BAD_ATTR_VALUE");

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
    expect(errorCodes(multiLineRes.errors)).toContain("ERR_BAD_ATTR_VALUE");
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

  test("gives the holding role's app adopted variables while usesOf stays own-system only", async () => {
    const res = await loadYaml(baseYaml);
    expect(res.errors).toEqual([]);
    const shop = res.root.children().find((c) => c.type === "system" && c.name === "Shop")!;
    const reporterRole = shop.children().find((c) => c.type === "role" && c.name === "reporter")!;
    const reporterApp = shop.children().find((c) => c.type === "app" && c.name === "reporter")!;

    expect(heldTokens(reporterRole).map((t) => t.name)).toEqual(["shopReader"]);
    // appGrants includes the held token's grants (for residency, addressList and variable names);
    // usesOf stays own grants only so holding a token does not place or provision Billing's database.
    expect(appGrants(reporterApp).map((g) => ({ held: g.held, owner: g.owner.name, subType: g.grant.subType }))).toEqual([
      { held: true, owner: "shopReader", subType: "rdb" },
      { held: true, owner: "shopReader", subType: "api" },
    ]);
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
    const missingStore = findingsMissing.find((f) => f.code === ERR_SECRET_STORE_UNSET);
    expect(missingStore).toBeDefined();
    expect(missingStore!.message).toContain("copied by a person into the adopted store");
    // Holding a token of Billing does not place Billing.db on Shop's target, so no product is required for it here.
    expect(findingsMissing.some((f) => f.code === ERR_PRODUCT_UNSET)).toBe(false);

    const settingsWithAdopted = {
      ...settingsNoAdopted,
      data: {
        ...settingsNoAdopted.data,
        secrets: { ...settingsNoAdopted.data.secrets!, adopted: "vault" },
      },
    } as unknown as Settings;
    const findingsOk = settingsFindings(res.root, settingsWithAdopted);
    expect(findingsOk.some((f) => f.code === ERR_SECRET_STORE_UNSET)).toBe(false);
    expect(findingsOk.some((f) => f.code === ERR_PRODUCT_UNSET)).toBe(false);
  });

  test("residency, address list and nearest copy see held tokens while placement and derivedProvisions stay own-system only", async () => {
    const res = await loadYaml({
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
    - location.jurisdiction:
        name: US
        countries: [US]
        children:
          - location.region:
              name: UsEast
    - environment.stage:
        name: Production
        owner: Acme
        purpose: production
    - api.operational:
        name: BillingApi
    - api.operational:
        name: ExternalApi
    - system.software:
        name: Partner
        owner: Acme
        children:
          - app.service:
              name: ext
              provides: [ExternalApi]
    - system.software:
        name: Billing
        owner: Acme
        children:
          - resource.rdb:
              name: db
              residency: confined
          - resource.queue:
              name: jobs
          - app.service:
              name: api
              provides: [BillingApi]
          - role.token:
              name: shopReader
              heldBy: Shop
              children:
                - grant.rdb:
                    resource: db
                    access: read
                - grant.queue:
                    resource: jobs
                    access: publish
                - grant.api:
                    api: BillingApi
                - grant.api:
                    api: ExternalApi
    - system.software:
        name: Shop
        owner: Acme
        children:
          - role.service:
              name: reporter
              holds:
                - Billing.shopReader
          - app.service:
              name: reporter
              runsAs: reporter
    - provision.resource:
        name: billing-db-eu
        resource: Billing.db
        environment: Production
        locations: [EU.EuWest]
    - deployment.system:
        name: billing-prod
        system: Billing
        environment: Production
        locations: [EU.EuWest]
    - deployment.system:
        name: shop-prod
        system: Shop
        environment: Production
        locations: [EU.EuWest, US.UsEast]
        mode: activeActive
`,
    });
    expect(res.errors).toEqual([]);

    // Placement checks do not treat Billing.jobs (held via token) as Shop's own resource to provision.
    const place = placementFindings(res.root);
    expect(place.some((f) => f.code === ERR_REPLICATION_UNDECLARED && f.message.includes("acme::Billing.jobs"))).toBe(false);

    // Residency check P8: Shop.reporter runs in EU and US, reaching Billing.db confined to EU via @holds.
    const resid = residencyFindings(res.root);
    expect(resid.some((f) => f.code === ERR_RESIDENCY_REACHED_FROM_OUTSIDE && f.message.includes("acme::Billing.db"))).toBe(true);

    // Address list + nearest copy: BillingApi resolves in EU (sameRegion) and US (only); ExternalApi is adopted.
    const addrs = addressList(res.root);
    expect(addrs).toContainEqual(
      expect.objectContaining({
        app: "acme::Shop.reporter",
        api: "acme::BillingApi",
        kind: ADDRESS_RESOLVED,
        from: "acme::EU.EuWest",
        rule: "sameRegion",
        reaches: ["billing-prod@acme::EU.EuWest"],
      }),
    );
    expect(addrs).toContainEqual(
      expect.objectContaining({
        app: "acme::Shop.reporter",
        api: "acme::BillingApi",
        kind: ADDRESS_RESOLVED,
        from: "acme::US.UsEast",
        rule: "only",
        reaches: ["billing-prod@acme::EU.EuWest"],
      }),
    );
    expect(addrs).toContainEqual(
      expect.objectContaining({
        app: "acme::Shop.reporter",
        api: "acme::ExternalApi",
        kind: ADDRESS_ADOPTED,
      }),
    );

    // derivedProvisions does not derive Billing.db in Shop's region when Billing is not deployed there (case 11: no finding).
    const singleRegionRes = await loadYaml(baseYaml);
    expect(derivedProvisions(singleRegionRes.root)).toEqual([]);
    expect(residencyFindings(singleRegionRes.root).filter((f) => f.severity === "error")).toEqual([]);
  });

  test("case 6: residency checks a held token against a confined resource's derived copy in the owner's region", async () => {
    const res = await loadYaml({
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
    - location.jurisdiction:
        name: US
        countries: [US]
        children:
          - location.region:
              name: UsEast
    - environment.stage:
        name: Production
        owner: Acme
        purpose: production
    - system.software:
        name: Billing
        owner: Acme
        children:
          - resource.rdb:
              name: db
              residency: confined
          - role.service:
              name: api
              children:
                - grant.rdb:
                    resource: db
                    access: readWrite
          - app.service:
              name: api
              runsAs: api
          - role.token:
              name: shopReader
              heldBy: Shop
              children:
                - grant.rdb:
                    resource: db
                    access: read
    - system.software:
        name: Shop
        owner: Acme
        children:
          - role.service:
              name: reporter
              holds:
                - Billing.shopReader
          - app.service:
              name: reporter
              runsAs: reporter
    - deployment.system:
        name: billing-prod
        system: Billing
        environment: Production
        locations: [EU.EuWest]
    - deployment.system:
        name: shop-prod
        system: Shop
        environment: Production
        locations: [US.UsEast]
`,
    });
    expect(res.errors).toEqual([]);
    expect(derivedProvisions(res.root)).toEqual([
      { environment: "acme::Production", resource: "acme::Billing.db", location: "acme::EU.EuWest" },
    ]);
    const resid = residencyFindings(res.root);
    expect(
      resid.some(
        (f) =>
          f.code === ERR_RESIDENCY_REACHED_FROM_OUTSIDE &&
          f.message.includes("acme::Shop.reporter") &&
          f.message.includes("acme::Billing.db") &&
          f.message.includes("acme::EU.EuWest"),
      ),
    ).toBe(true);
  });

  test("case 7: with two written provisions outside the holder's region, residency fires and neither provision is falsely marked used", async () => {
    const res = await loadYaml({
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
          - location.region:
              name: EuCentral
    - location.jurisdiction:
        name: US
        countries: [US]
        children:
          - location.region:
              name: UsEast
    - environment.stage:
        name: Production
        owner: Acme
        purpose: production
    - system.software:
        name: Billing
        owner: Acme
        children:
          - resource.rdb:
              name: db
              residency: confined
          - role.service:
              name: api
              children:
                - grant.rdb:
                    resource: db
                    access: readWrite
          - app.service:
              name: api
              runsAs: api
          - role.token:
              name: shopReader
              heldBy: Shop
              children:
                - grant.rdb:
                    resource: db
                    access: read
    - system.software:
        name: Shop
        owner: Acme
        children:
          - role.service:
              name: reporter
              holds:
                - Billing.shopReader
          - app.service:
              name: reporter
              runsAs: reporter
    - provision.resource:
        name: billing-db-west
        resource: Billing.db
        environment: Production
        locations: [EU.EuWest]
    - provision.resource:
        name: billing-db-central
        resource: Billing.db
        environment: Production
        locations: [EU.EuCentral]
    - deployment.system:
        name: billing-prod
        system: Billing
        environment: Production
        locations: [EU.EuWest]
    - deployment.system:
        name: shop-prod
        system: Shop
        environment: Production
        locations: [US.UsEast]
`,
    });
    expect(res.errors).toEqual([]);
    const resid = residencyFindings(res.root);
    expect(
      resid.some(
        (f) =>
          f.code === ERR_RESIDENCY_REACHED_FROM_OUTSIDE &&
          f.message.includes("acme::Shop.reporter") &&
          f.message.includes("acme::Billing.db"),
      ),
    ).toBe(true);
    // billing-db-central has no deployment in EU.EuCentral; US holder must not mark it used.
    expect(
      resid.some((f) => f.code === WARN_PROVISION_UNUSED && f.node?.name === "billing-db-central"),
    ).toBe(true);
  });

  test("case 10: a resource reached only through a held token with no written provision is refused when owner and holder are both deployed", async () => {
    const res = await loadYaml({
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
    - system.software:
        name: Billing
        owner: Acme
        children:
          - resource.rdb:
              name: archive
          - app.service:
              name: api
          - role.token:
              name: shopReader
              heldBy: Shop
              children:
                - grant.rdb:
                    resource: archive
                    access: read
    - system.software:
        name: Shop
        owner: Acme
        children:
          - role.service:
              name: reporter
              holds:
                - Billing.shopReader
          - app.service:
              name: reporter
              runsAs: reporter
    - deployment.system:
        name: billing-prod
        system: Billing
        environment: Production
        locations: [EU.EuWest]
    - deployment.system:
        name: shop-prod
        system: Shop
        environment: Production
        locations: [EU.EuWest]
`,
    });
    expect(res.errors).toEqual([]);
    const resid = residencyFindings(res.root);
    const finding = resid.find((f) => f.code === ERR_TOKEN_RESOURCE_UNPROVISIONED);
    expect(finding).toBeDefined();
    expect(finding!.severity).toBe("error");
    expect(finding!.message).toContain("acme::Billing.archive");
    expect(finding!.message).toContain("acme::Shop.reporter");
    expect(finding!.message).toContain("provision.resource");
  });

  test("case 12: a token held inside its own system counts as used here and derives its resource", async () => {
    const res = await loadYaml({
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
    - system.software:
        name: Shop
        owner: Acme
        children:
          - resource.rdb:
              name: db
          - role.token:
              name: selfReader
              heldBy: Shop
              children:
                - grant.rdb:
                    resource: db
                    access: read
          - role.service:
              name: reporter
              holds:
                - Shop.selfReader
          - app.service:
              name: reporter
              runsAs: reporter
    - deployment.system:
        name: shop-prod
        system: Shop
        environment: Production
        locations: [EU.EuWest]
`,
    });
    expect(res.errors).toEqual([]);
    const shop = res.root.children().find((c) => c.type === "system" && c.name === "Shop")!;
    const reporter = shop.children().find((c) => c.type === "app" && c.name === "reporter")!;
    expect(usesOf(reporter).map((u) => u.resource.name)).toEqual(["db"]);
    expect(derivedProvisions(res.root)).toEqual([
      { environment: "acme::Production", resource: "acme::Shop.db", location: "acme::EU.EuWest" },
    ]);
    expect(residencyFindings(res.root).filter((f) => f.severity === "error")).toEqual([]);
  });

  test("stream consumerGroups matches held token app's <PREFIX>_GROUP variable", async () => {
    const res = await loadYaml({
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
    - system.software:
        name: Billing
        owner: Acme
        children:
          - resource.stream:
              name: ledger
          - app.service:
              name: api
          - role.token:
              name: shopReader
              heldBy: Shop
              children:
                - grant.stream:
                    resource: ledger
                    access: consume
    - system.software:
        name: Shop
        owner: Acme
        children:
          - role.service:
              name: reporter
              holds:
                - Billing.shopReader
          - app.service:
              name: reporter
              runsAs: reporter
    - deployment.system:
        name: billing-prod
        system: Billing
        environment: Production
        locations: [EU.EuWest]
    - deployment.system:
        name: shop-prod
        system: Shop
        environment: Production
        locations: [EU.EuWest]
`,
    });
    expect(res.errors).toEqual([]);
    const contract = namesContract(res.root);
    const billingStream = contract.systems
      .find((s) => s.system === "acme::Billing")!
      .resources.find((r) => r.resource === "acme::Billing.ledger")!;
    const shopGroup = contract.systems
      .find((s) => s.system === "acme::Shop")!
      .apps.find((a) => a.app === "acme::Shop.reporter")!
      .variables.find((v) => v.name === "BILLING_LEDGER_GROUP")!;
    expect(billingStream.consumerGroups).toEqual(["shop.reporter"]);
    expect(shopGroup.value).toBe("shop.reporter");
  });

  test("names rule refuses when a role's own grant.api and a held token grant the same API", async () => {
    const res = await loadYaml({
      "meta.yaml": `
metadata:
  package: acme
  children:
    - api.operational:
        name: BillingApi
    - system.software:
        name: Billing
        children:
          - role.token:
              name: shopReader
              heldBy: Shop
              children:
                - grant.api:
                    api: BillingApi
    - system.software:
        name: Shop
        children:
          - role.service:
              name: reporter
              holds:
                - Billing.shopReader
              children:
                - grant.api:
                    api: BillingApi
          - app.service:
              name: reporter
              runsAs: reporter
`,
    });
    expect(res.errors).toEqual([]);
    expect(modelRulesOf(res.root).map((r) => r.rule.id)).toContain("names");
    const findings = namesFindings(res.root);
    const addrClash = findings.find((f) => f.code === ERR_NAMES_CLASH && f.message.includes("BILLING_API_ADDRESS"));
    expect(addrClash).toBeDefined();
    expect(addrClash!.message).toContain("acme::Shop.reporter");
    expect(addrClash!.message).toContain('role "acme::Shop.reporter"');
    expect(addrClash!.message).toContain('held token "acme::Billing.shopReader"');
    expect(findings.some((f) => f.code === ERR_NAMES_CLASH && f.message.includes("BILLING_API_CREDENTIAL"))).toBe(true);
  });

  test("names rule refuses when two held tokens grant the same API", async () => {
    const res = await loadYaml({
      "meta.yaml": `
metadata:
  package: acme
  children:
    - api.operational:
        name: BillingApi
    - system.software:
        name: Billing
        children:
          - role.token:
              name: readerA
              heldBy: Shop
              children:
                - grant.api:
                    api: BillingApi
          - role.token:
              name: readerB
              heldBy: Shop
              children:
                - grant.api:
                    api: BillingApi
    - system.software:
        name: Shop
        children:
          - role.service:
              name: reporter
              holds:
                - Billing.readerA
                - Billing.readerB
          - app.service:
              name: reporter
              runsAs: reporter
`,
    });
    expect(res.errors).toEqual([]);
    const findings = namesFindings(res.root);
    const addrClash = findings.find((f) => f.code === ERR_NAMES_CLASH && f.message.includes("BILLING_API_ADDRESS"));
    expect(addrClash).toBeDefined();
    expect(addrClash!.message).toContain("acme::Shop.reporter");
    expect(addrClash!.message).toContain('held token "acme::Billing.readerA"');
    expect(addrClash!.message).toContain('held token "acme::Billing.readerB"');
  });

  test("names rule refuses when two held tokens of one system grant the same resource", async () => {
    const res = await loadYaml({
      "meta.yaml": `
metadata:
  package: acme
  children:
    - system.software:
        name: Billing
        children:
          - resource.rdb:
              name: db
          - role.token:
              name: readerA
              heldBy: Shop
              children:
                - grant.rdb:
                    resource: db
                    access: read
          - role.token:
              name: readerB
              heldBy: Shop
              children:
                - grant.rdb:
                    resource: db
                    access: read
    - system.software:
        name: Shop
        children:
          - role.service:
              name: reporter
              holds:
                - Billing.readerA
                - Billing.readerB
          - app.service:
              name: reporter
              runsAs: reporter
`,
    });
    expect(res.errors).toEqual([]);
    const findings = namesFindings(res.root);
    const hostClash = findings.find((f) => f.code === ERR_NAMES_CLASH && f.message.includes("BILLING_DB_HOST"));
    expect(hostClash).toBeDefined();
    expect(hostClash!.message).toContain("acme::Shop.reporter");
    expect(hostClash!.message).toContain('held token "acme::Billing.readerA"');
    expect(hostClash!.message).toContain('held token "acme::Billing.readerB"');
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
    expect(errorCodes(wrongSystem.errors)).toContain("ERR_TOKEN_NOT_HELD_BY_SYSTEM");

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
    expect(errorCodes(heldByRole.errors)).toContain("ERR_REF_WRONG_KIND");
  });

  test("appGrants follows @memberOf transitively: a job that is the only user of its queue gets usesOf, derivedProvisions, variables, and ERR_PRODUCT_UNSET", async () => {
    const res = await loadYaml({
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
    - system.software:
        name: Shop
        owner: Acme
        children:
          - resource.queue:
              name: jobs
          - role.group:
              name: outerConsumers
              children:
                - grant.queue:
                    resource: jobs
                    access: consume
          - role.group:
              name: innerConsumers
              memberOf:
                - outerConsumers
          - role.service:
              name: worker
              memberOf:
                - innerConsumers
          - app.job:
              name: drain
              runsAs: worker
              onMessages:
                - jobs
    - deployment.system:
        name: shop-prod
        system: Shop
        environment: Production
        locations: [EU.EuWest]
`,
    });
    expect(res.errors).toEqual([]);
    const triggersRule = modelRulesOf(res.root).find((r) => r.rule.id === "triggers")!.rule;
    expect(triggersRule.check(res.root)).toEqual([]);

    const shop = res.root.children().find((c) => c.type === "system" && c.name === "Shop")!;
    const drain = shop.children().find((c) => c.type === "app" && c.name === "drain")!;

    expect(appGrants(drain).map((g) => ({ held: g.held, owner: g.owner.name, subType: g.grant.subType }))).toEqual([
      { held: false, owner: "worker", subType: "queue" },
    ]);
    expect(usesOf(drain).map((u) => u.resource.name)).toEqual(["jobs"]);
    expect(derivedProvisions(res.root)).toEqual([
      { environment: "acme::Production", resource: "acme::Shop.jobs", location: "acme::EU.EuWest" },
    ]);

    const contract = namesContract(res.root);
    const drainEntry = contract.systems
      .find((s) => s.system === "acme::Shop")!
      .apps.find((a) => a.app === "acme::Shop.drain")!;
    const byName = new Map(drainEntry.variables.map((v) => [v.name, v]));
    expect(byName.get("JOBS_NAME")?.value).toBe("shop-jobs");
    expect(byName.get("JOBS_USERNAME")?.value).toBe("shop_worker");
    expect(byName.get("JOBS_PASSWORD")).toEqual({
      name: "JOBS_PASSWORD",
      of: "acme::Shop.jobs",
      output: "password",
      secret: true,
      key: "SHOP_WORKER_JOBS_PASSWORD",
      keySource: "generated",
    });

    const settingsWithoutQueueProduct = {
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
    const findings = settingsFindings(res.root, settingsWithoutQueueProduct);
    expect(findings.some((f) => f.code === ERR_PRODUCT_UNSET && f.message.includes("acme::Shop.jobs"))).toBe(true);
  });

  test("addressList names the credential held through a role group (@memberOf) when the app's @runsAs role carries @credential", async () => {
    const res = await loadYaml({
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
        name: ExternalApi
    - api.operational:
        name: InternalApi
    - system.software:
        name: Partner
        owner: Acme
        children:
          - app.service:
              name: ext
              provides: [ExternalApi]
    - system.software:
        name: Billing
        owner: Acme
        children:
          - app.service:
              name: api
              provides: [InternalApi]
    - system.software:
        name: Shop
        owner: Acme
        children:
          - credential.secret:
              name: ownerKey
          - credential.secret:
              name: groupKey
          - role.group:
              name: callers
              children:
                - grant.api:
                    api: ExternalApi
                - grant.api:
                    api: InternalApi
          - role.group:
              name: groupWithCred
              credential: groupKey
              children:
                - grant.api:
                    api: ExternalApi
          - role.service:
              name: worker
              credential: ownerKey
              memberOf:
                - callers
          - role.service:
              name: groupCredWorker
              credential: ownerKey
              memberOf:
                - groupWithCred
          - app.service:
              name: worker
              runsAs: worker
          - app.service:
              name: groupCredWorker
              runsAs: groupCredWorker
    - deployment.system:
        name: billing-prod
        system: Billing
        environment: Production
        locations: [EU.EuWest]
    - deployment.system:
        name: shop-prod
        system: Shop
        environment: Production
        locations: [EU.EuWest]
`,
    });
    expect(res.errors).toEqual([]);

    // checkAdoptedKeys sees ownerKey through grantCredential(grant, owner) and raises no WARN_ADOPTED_KEY_UNNAMED.
    expect(residencyFindings(res.root)).toEqual([]);

    // addressList must agree and include the credential for both adopted and resolved entries.
    const addrs = addressList(res.root);
    expect(addrs).toContainEqual({
      environment: "acme::Production",
      app: "acme::Shop.worker",
      api: "acme::ExternalApi",
      kind: ADDRESS_ADOPTED,
      credential: "acme::Shop.ownerKey",
    });
    expect(addrs).toContainEqual({
      environment: "acme::Production",
      app: "acme::Shop.worker",
      api: "acme::InternalApi",
      kind: ADDRESS_RESOLVED,
      from: "acme::EU.EuWest",
      rule: "sameRegion",
      reaches: ["billing-prod@acme::EU.EuWest"],
      credential: "acme::Shop.ownerKey",
    });
    // A credential on the group itself still takes precedence over the @runsAs owner's credential.
    expect(addrs).toContainEqual({
      environment: "acme::Production",
      app: "acme::Shop.groupCredWorker",
      api: "acme::ExternalApi",
      kind: ADDRESS_ADOPTED,
      credential: "acme::Shop.groupKey",
    });
  });
});
