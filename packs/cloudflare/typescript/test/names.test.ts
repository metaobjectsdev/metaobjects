// Waypost (packs/cloudflare/fixtures/waypost/) on Cloudflare and on Compose: every app reads the
// same names, and a name a Worker reaches through a binding is said to be so, not dropped.
import { describe, expect, test } from "bun:test";
import { deliveryNames } from "@metaobjectsdev/pack-delivery";
import { cloudflareTree } from "../src/index.js";
import { load, settingsFrom, settingsOf } from "./estates.js";

describe("an app of Waypost reads the same names on every platform", () => {
  test("names.json is byte-identical whichever platform the settings choose", async () => {
    const root = await load("waypost");
    const names = await Promise.all(["", "compose"].map(async (p) => deliveryNames(root, await settingsFrom(settingsOf("waypost", p))).names));
    expect(new Set([deliveryNames(root).names, ...names]).size).toBe(1);
  });

  test("the Worker gets each of the api's names: a value, a secret, or a binding it reads instead", async () => {
    const root = await load("waypost");
    const contract = JSON.parse(deliveryNames(root).names) as { systems: { apps: { app: string; variables: { name: string }[] }[] }[] };
    const wanted = contract.systems.flatMap((s) => s.apps).find((a) => a.app === "waypost::Trips.api")!.variables.map((v) => v.name);
    expect(wanted.length).toBeGreaterThan(0);
    const files = cloudflareTree(root, await settingsFrom(settingsOf("waypost")), "ab".repeat(32));
    const said = files.filter((f) => f.path.startsWith("deploy/cloudflare/trips-api/wrangler.jsonc") || f.path === "deploy/cloudflare/unexpressed.md").map((f) => f.content).join("\n");
    for (const name of wanted) expect({ name, said: new RegExp(`\\b${name}\\b`).test(said) }).toEqual({ name, said: true });
  });
});
