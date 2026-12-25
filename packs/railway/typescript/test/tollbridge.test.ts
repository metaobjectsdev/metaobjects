// Tollbridge (packs/railway/fixtures/tollbridge/) on Railway, Compose and systemd: what Railway keeps
// beside the services, two services sharing a repository, and an upload.
import { describe, expect, test } from "bun:test";
import { deliveryNames } from "@metaobjectsdev/pack-delivery";
import { composeTree } from "../../../compose/typescript/src/index.js";
import { systemdTree } from "../../../systemd/typescript/src/index.js";
import { railwayTree } from "../src/index.js";
import { settingsFrom, tollbridge, tollbridgeSettings } from "./switchyard.js";

const APPS = ["gate", "ledger", "kiosk"] as const;

describe("an app of Tollbridge reads the same names on every platform", () => {
  test("names.json is byte-identical whichever platform the settings choose", async () => {
    const root = await tollbridge();
    const names = await Promise.all((["", "compose", "systemd"] as const).map(async (p) => deliveryNames(root, await settingsFrom(tollbridgeSettings(p))).names));
    expect(new Set([deliveryNames(root).names, ...names]).size).toBe(1);
  });

  test.each(APPS)("and %s gets each of them on Railway, Compose and systemd", async (app) => {
    const root = await tollbridge();
    const contract = JSON.parse(deliveryNames(root).names) as { systems: { apps: { app: string; variables: { name: string }[] }[] }[] };
    const wanted = contract.systems.flatMap((s) => s.apps).find((a) => a.app === `tollbridge::Tolls.${app}`)!.variables.map((v) => v.name).sort();
    expect(wanted.length).toBeGreaterThan(0);

    const file = railwayTree(root, await settingsFrom(tollbridgeSettings()), "ab".repeat(32)).find((f) => f.path === "deploy/railway/tolls/.railway/railway.ts")!.content;
    const service = file.slice(file.indexOf(`service("tolls-${app}"`));
    const onRailway = [...service.slice(0, service.indexOf("\n        }),")).matchAll(/^ {12}([A-Z_]+): /gm)].map((m) => m[1]!);
    expect(onRailway.filter((n) => !n.startsWith("RELEASE_") && n !== "PORT").sort()).toEqual(wanted);

    const compose = composeTree(root, await settingsFrom(tollbridgeSettings("compose")), "ab".repeat(32)).map((f) => f.content).join("\n");
    // systemd deploys a build.command or a build.image, which only ledger declares.
    const onHosts = systemdTree(root, await settingsFrom(tollbridgeSettings("systemd")), "ab".repeat(32)).filter((f) => f.path.includes(`/${app}/`)).map((f) => f.content).join("\n");
    expect(onHosts === "").toBe(app !== "ledger");
    for (const name of wanted) {
      expect(compose).toMatch(new RegExp(`\\b${name}\\b`));
      if (onHosts !== "") expect(onHosts).toMatch(new RegExp(`\\b${name}\\b`));
    }
  });
});
