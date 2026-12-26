// estateTargets: what runs on each target under a setup's placement, for a platform emitter.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders } from "@metaobjectsdev/metadata";
import { loadSettingsFile, type Settings } from "@metaobjectsdev/sdk";
import {
  ERR_PRODUCT_UNSET,
  ERR_REPLICATION_UNDECLARED,
  addressList,
  derivedProvisions,
  estateTargets,
  nodeAddress,
  placementFindings,
  provider as deliveryProvider,
  settingsFindings,
} from "../src/index.js";
import { ESTATE_CORPUS, estateFiles, loadEstate } from "./estate.js";

const { root } = await loadEstate(estateFiles());

test("setup C: Rates runs at Rotterdam and Ashburn in Production, each with its own copy of the provision", async () => {
  const settings = await loadSettingsFile(join(ESTATE_CORPUS, "setups", "c", "settings.json"));
  const t = estateTargets(root!, settings);
  const rates = t.apps.filter((a) => nodeAddress(a.app) === "quillhaven::rates::Rates.api" && a.environment.name === "Production");
  expect(rates.map((a) => a.target).sort()).toEqual(["dc-ashburn", "dc-rotterdam"]);
  expect(rates.every((a) => a.deployment.name === "rates-production")).toBe(true);
  const db = t.resources.filter((r) => nodeAddress(r.resource) === "quillhaven::rates::Rates.db" && r.environment.name === "Production");
  expect(db.map((r) => [r.target, r.provision?.node.name])).toEqual([
    ["dc-ashburn", "rates-db"],
    ["dc-rotterdam", "rates-db"],
  ].sort());
});

test("a resource an app uses where it runs is kept there even with no provision", async () => {
  const settings = await loadSettingsFile(join(ESTATE_CORPUS, "setups", "c", "settings.json"));
  const t = estateTargets(root!, settings);
  const laptop = t.resources.filter((r) => r.target === "laptop").map((r) => nodeAddress(r.resource));
  expect(laptop).toContain("quillhaven::rates::Rates.cache");
  expect(t.resources.filter((r) => r.target === "laptop").every((r) => r.provision === undefined)).toBe(true);
});

test("P9 on Quillhaven: parcels-production-us places jobs at the first location only, and Parcels.drops is not derived in the west", async () => {
  const parcelsJobs = [
    "quillhaven::parcels::Parcels.labelBatch",
    "quillhaven::parcels::Parcels.manifestExport",
    "quillhaven::parcels::Parcels.orderImport",
    "quillhaven::parcels::Parcels.scanImport",
  ];
  const parcelsServices = [
    "quillhaven::parcels::Parcels.api",
    "quillhaven::parcels::Parcels.indexer",
    "quillhaven::parcels::Parcels.labelWorker",
    "quillhaven::parcels::Parcels.tracker",
  ];

  const labelBatchFrom = addressList(root!)
    .filter((e) => e.app === "quillhaven::parcels::Parcels.labelBatch")
    .map((e) => (e.kind === "resolved" ? e.from : undefined));
  expect(labelBatchFrom).toContain("quillhaven::estate::US.UsEast");
  expect(labelBatchFrom).not.toContain("quillhaven::estate::US.UsWest");

  for (const [setup, east, west] of [
    ["a", "aws-us-east", "aws-us-west"],
    ["c", "dc-ashburn", "dc-reno"],
  ] as const) {
    const settings = await loadSettingsFile(join(ESTATE_CORPUS, "setups", setup, "settings.json"));
    const t = estateTargets(root!, settings);

    for (const job of parcelsJobs) {
      const targets = t.apps
        .filter((a) => nodeAddress(a.app) === job && a.deployment.name === "parcels-production-us")
        .map((a) => a.target);
      expect(targets).toEqual([east]);
    }
    for (const svc of parcelsServices) {
      const targets = t.apps
        .filter((a) => nodeAddress(a.app) === svc && a.deployment.name === "parcels-production-us")
        .map((a) => a.target)
        .sort();
      expect(targets).toEqual([east, west].sort());
    }

    // Parcels.drops is used only by jobs and its US provision names only US.UsEast.
    const dropsUs = t.resources.filter(
      (r) =>
        nodeAddress(r.resource) === "quillhaven::parcels::Parcels.drops" &&
        r.environment.name === "Production" &&
        (r.target === east || r.target === west),
    );
    expect(dropsUs.map((r) => [r.target, r.provision?.node.name])).toEqual([[east, "parcels-drops-us"]]);

    // Resources also used by services stay in the second region.
    for (const shared of [
      "quillhaven::parcels::Parcels.db",
      "quillhaven::parcels::Parcels.documents",
      "quillhaven::parcels::Parcels.labelJobs",
      "quillhaven::parcels::Parcels.tracking",
    ]) {
      const resTargets = t.resources
        .filter((r) => nodeAddress(r.resource) === shared && r.environment.name === "Production" && (r.target === east || r.target === west))
        .map((r) => r.target)
        .sort();
      expect(resTargets).toEqual([east, west].sort());
    }
  }
});

test("P9: activePassive system deployments keep jobs on standby sites too", async () => {
  const settings = await loadSettingsFile(join(ESTATE_CORPUS, "setups", "a", "settings.json"));
  const t = estateTargets(root!, settings);
  for (const job of ["quillhaven::ledger::Ledger.deliveryBilling", "quillhaven::ledger::Ledger.settlementExport"]) {
    const targets = t.apps
      .filter((a) => nodeAddress(a.app) === job && a.deployment.name === "ledger-production")
      .map((a) => a.target)
      .sort();
    expect(targets).toEqual(["aws-eu-central", "aws-eu-west"]);
  }
});

test("P9: unprovisioned job-only resource follows the job to the first location; shared resource stays in the second; keptOf and estateTargets agree", async () => {
  const yaml = `
metadata:
  package: acme
  children:
    - organization.company: { name: Acme }
    - location.jurisdiction:
        name: US
        countries: [US]
        children:
          - location.region:
              name: UsEast
              children:
                - location.zone: { name: a }
                - location.zone: { name: b }
          - location.region:
              name: UsWest
              children:
                - location.zone: { name: a }
    - environment.stage: { name: Production, owner: Acme, purpose: production }
    - system.software:
        name: Shop
        owner: Acme
        children:
          - resource.objectStore: { name: jobDrops }
          - resource.objectStore: { name: sharedDocs }
          - role.service:
              name: svcRole
              children:
                - grant.objectStore: { resource: sharedDocs, access: readWrite }
          - role.service:
              name: jobRole
              children:
                - grant.objectStore: { resource: jobDrops, access: readWrite }
                - grant.objectStore: { resource: sharedDocs, access: read }
          - app.service: { name: api, runsAs: svcRole }
          - app.job: { name: nightly, runsAs: jobRole, schedule: "0 2 * * *" }
          - app.job: { name: pinned, runsAs: jobRole, schedule: "0 3 * * *" }
    - deployment.system:
        name: shop-prod
        system: Shop
        environment: Production
        mode: activeActive
        locations: [US.UsEast.a, US.UsEast.b, US.UsWest.a]
    - deployment.app:
        name: shop-pinned-east
        app: Shop.pinned
        environment: Production
        locations: [US.UsEast.b]
`;
  const registry = composeRegistry([...coreProviders, deliveryProvider]);
  const res = await new MetaDataLoader({ registry, strict: true }).load([new InMemoryStringSource(yaml, { id: "meta.yaml", format: "yaml" })]);
  expect(res.errors).toEqual([]);

  // Put US.UsEast on platform p1 (has objectStore product) and US.UsWest on platform p2 (lacks objectStore product when tested).
  const makeSettings = (p2HasObjectStore: boolean): Settings =>
    ({
      files: [],
      origins: new Map(),
      originOf: () => undefined,
      data: {
        targets: {
          east: { platform: "p1", country: "US", zones: { a: "east-a", b: "east-b" } },
          west: { platform: "p2", country: "US", zones: { a: "west-a" } },
        },
        placement: [
          { location: "US.UsEast", target: "east" },
          { location: "US.UsWest", target: "west" },
        ],
        platforms: { p1: { emitter: "compose" }, p2: { emitter: "compose" } },
        resourceDefaults: {
          p1: { objectStore: { product: "s3" } },
          p2: p2HasObjectStore ? { objectStore: { product: "s3" } } : {},
        },
        secrets: { stores: { v: { product: "openbao" } }, generated: { p1: "v", p2: "v" } },
      },
    }) as unknown as Settings;

  const t = estateTargets(res.root, makeSettings(true));

  // nightly runs at the first location only (US.UsEast.a on target east).
  const nightly = t.apps.filter((a) => nodeAddress(a.app) === "acme::Shop.nightly");
  expect(nightly.map((a) => [a.target, a.locations.map(nodeAddress)])).toEqual([["east", ["acme::US.UsEast.a"]]]);

  // pinned has a deployment.app taking US.UsEast, so shop-prod's leftover US.UsWest must not run it a second time.
  const pinned = t.apps.filter((a) => nodeAddress(a.app) === "acme::Shop.pinned");
  expect(pinned.map((a) => [a.deployment.name, a.target, a.locations.map(nodeAddress)])).toEqual([
    ["shop-pinned-east", "east", ["acme::US.UsEast.b"]],
  ]);

  // jobDrops is used only by jobs -> east only. sharedDocs is also used by api -> east and west.
  const jobDrops = t.resources.filter((r) => nodeAddress(r.resource) === "acme::Shop.jobDrops").map((r) => r.target);
  expect(jobDrops).toEqual(["east"]);
  const sharedDocs = t.resources.filter((r) => nodeAddress(r.resource) === "acme::Shop.sharedDocs").map((r) => r.target).sort();
  expect(sharedDocs).toEqual(["east", "west"]);

  // The model rules follow the same placement: only the shared resource spans regions.
  const spanning = placementFindings(res.root).filter((f) => f.code === ERR_REPLICATION_UNDECLARED);
  expect(spanning.some((f) => f.message.includes("acme::Shop.sharedDocs"))).toBe(true);
  expect(spanning.some((f) => f.message.includes("acme::Shop.jobDrops"))).toBe(false);
  expect(derivedProvisions(res.root).filter((d) => d.resource === "acme::Shop.jobDrops").map((d) => d.location)).toEqual([
    "acme::US.UsEast",
  ]);

  // keptOf inside settingsFindings agrees: ERR_PRODUCT_UNSET on p2 names sharedDocs, NOT jobDrops.
  const unset = settingsFindings(res.root, makeSettings(false)).filter((f) => f.code === ERR_PRODUCT_UNSET);
  expect(unset).toHaveLength(1);
  expect(unset[0]!.message).toContain("acme::Shop.sharedDocs");
  expect(unset[0]!.message).not.toContain("acme::Shop.jobDrops");
});
