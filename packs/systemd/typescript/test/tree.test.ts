// systemdTree's refusals and rules that the golden tree does not show on its own.
import { expect, test } from "bun:test";
import { ERR_SYSTEMD_SCHEDULE, ERR_SYSTEMD_SETTING, ERR_SYSTEMD_UNIT_CLASH, SystemdError, systemdTree, type HostFile } from "../src/index.js";
import { SETTINGS, YAML, lighthouse, settingsFrom } from "./lighthouse.js";

/** `text` with one piece replaced, which has to be there. */
function edit(text: string, from: string, to: string): string {
  expect(text).toContain(from);
  return text.replace(from, to);
}

async function tree(yaml: string, settings: string): Promise<HostFile[]> {
  return systemdTree(await lighthouse(yaml), await settingsFrom(settings));
}

async function refusal(yaml: string, settings: string): Promise<SystemdError> {
  try {
    await tree(yaml, settings);
  } catch (e) {
    if (e instanceof SystemdError) return e;
    throw e;
  }
  throw new Error("nothing was refused");
}

const SERVER = '"host": "deploy@beacon-01.lighthouse.example", "scope": "system", "installRoot": "/opt/apps", ';

test("a target that leaves out its host, scope or install root is refused, all three at once", async () => {
  const e = await refusal(YAML, edit(SETTINGS, SERVER, ""));
  expect(e.code).toBe(ERR_SYSTEMD_SETTING);
  expect(e.problems.map((p) => /targets\.beacon-01\.(\w+) is not set/.exec(p.message)?.[1])).toEqual(["host", "scope", "installRoot"]);
});

test.each([
  ["deploy@beacon-01.lighthouse.example", "-oProxyCommand=x", "targets.beacon-01.host"],
  ['"scope": "system"', '"scope": "root"', "targets.beacon-01.scope"],
  ['"/opt/apps"', '"opt/apps"', "targets.beacon-01.installRoot"],
  ['"/opt/apps"', '"/opt/../etc"', "targets.beacon-01.installRoot"],
  ['"/opt/apps"', '"~/apps"', "targets.beacon-01.installRoot"],
  ['"keepReleases": 3', '"keepReleases": 1', "keepReleases"],
  ['"user": "beacon", "keep', '"user": "a b", "keep', "Beacon.api.user"],
])("%s as %s is refused, naming the setting", async (from, to, setting) => {
  const e = await refusal(YAML, edit(SETTINGS, from, to));
  expect(e.code).toBe(ERR_SYSTEMD_SETTING);
  expect(e.message).toContain(setting);
});

test("a schedule with no exact systemd form is refused", async () => {
  const e = await refusal(edit(YAML, '"*/15 3 1,15 * 1"', '"@daily"'), SETTINGS);
  expect(e.code).toBe(ERR_SYSTEMD_SCHEDULE);
  expect(e.message).toContain('app.job Beacon.tidy: systemd has no exact form of @schedule "@daily"');
});

test("two apps that would be one unit on a host are refused, and the same app in two environments is not", async () => {
  const clash = await refusal(edit(YAML, "              name: reindex\n", "              name: apiWorker\n"), SETTINGS);
  expect(clash.code).toBe(ERR_SYSTEMD_UNIT_CLASH);
  expect(clash.message).toContain('would both be unit "beacon-production-api-worker"');
  const oneHost = edit(SETTINGS, '"location": "Coast.North", "target": "workstation"', '"location": "Coast.North", "target": "beacon-01"');
  const units = (await tree(YAML, oneHost)).map((f) => f.path.split("/").pop());
  expect(units).toContain("beacon-production-api.service");
  expect(units).toContain("beacon-development-api.service");
});

test("a target on a platform with another emitter gets nothing", async () => {
  expect(await tree(YAML, edit(SETTINGS, '"emitter": "systemd"', '"emitter": "compose"'))).toEqual([]);
});

test("no file holds a key's value, and every key is named with its store", async () => {
  const files = await tree(YAML, SETTINGS);
  const readme = files.find((f) => f.path.endsWith("beacon-01/api/README.md"))!.content;
  expect(readme).toContain("| `DB_PASSWORD` | key `BEACON_API_DB_PASSWORD` (generated) | store vault");
  for (const f of files.filter((x) => x.path.includes("/release/"))) expect(f.content).not.toContain("DB_PASSWORD=");
});

test("an app's own variables in the settings join the ones its grants give it: a value is in the unit, a key is listed for the host's file", async () => {
  const doc = JSON.parse(SETTINGS) as { secrets: Record<string, unknown>; environments: Record<string, Record<string, unknown>> };
  doc.secrets["adopted"] = "vault";
  doc.environments["Production"]!["variables"] = { "lighthouse::Beacon.api": { LOG_LEVEL: "info", MAPS_KEY: { key: "BEACON_MAPS_KEY" } } };
  const files = await tree(YAML, JSON.stringify(doc));
  const unit = files.find((f) => f.content.includes("LOG_LEVEL"))!;
  expect(unit.content).toContain("LOG_LEVEL=info");
  expect(files.some((f) => f.path.endsWith("README.md") && f.content.includes("BEACON_MAPS_KEY"))).toBe(true);
});
