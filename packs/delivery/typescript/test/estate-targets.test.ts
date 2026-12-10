// estateTargets: what runs on each target under a setup's placement, for a platform emitter.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { loadSettingsFile } from "@metaobjectsdev/sdk";
import { estateTargets, nodeAddress } from "../src/index.js";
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
