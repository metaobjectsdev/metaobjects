// composeTree's refusals and rules that the golden trees do not show on their own.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keyVariable } from "@metaobjectsdev/pack-delivery";
import { ComposeError, ERR_COMPOSE_SERVICE_CLASH, composeTree } from "../src/index.js";
import { loadSettingsFile } from "@metaobjectsdev/sdk";
import { GOLDEN, walk } from "./golden.js";
import { HARBOUR, harbour, harbourSettings, harbourTrial } from "./harbour.js";

const YAML = readFileSync(join(HARBOUR, "meta.harbour.yaml"), "utf8");

test("an app spelled like a resource of its system is refused, naming both (ERR_COMPOSE_SERVICE_CLASH)", async () => {
  const clash = YAML.replace(
    "          - app.service:\n              name: web\n",
    "          - app.service:\n              name: sessions\n              runsAs: web\n          - app.service:\n              name: web\n",
  );
  const root = await harbour(clash);
  let err: unknown;
  try {
    composeTree(root, await harbourSettings());
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(ComposeError);
  expect((err as ComposeError).code).toBe(ERR_COMPOSE_SERVICE_CLASH);
  expect((err as ComposeError).message).toContain('resource.keyValue harbour::Tides.sessions and app.service harbour::Tides.sessions would both be service "sessions"');
});

test("a key that is not a variable name is read from one that is", () => {
  expect(keyVariable("RATES_API_DB_PASSWORD")).toBe("RATES_API_DB_PASSWORD");
  expect(keyVariable("keys/LARKSPUR_API_KEY")).toBe("KEYS_LARKSPUR_API_KEY");
  expect(keyVariable("9lives")).toBe("_9LIVES");
});

test("a target on a platform with another emitter gets nothing", async () => {
  const settings = await harbourSettings();
  const other = { ...settings, data: { ...settings.data, platforms: { docker: { emitter: "railway-ts" } } } };
  expect(composeTree(await harbour(), other)).toEqual([]);
});

/** The harbour settings with `edit` applied to the file's text; `edit` must change it. */
async function editedSettings(edit: (json: string) => string) {
  const text = readFileSync(join(HARBOUR, "settings.json"), "utf8");
  const changed = edit(text);
  expect(changed).not.toBe(text);
  const dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "pack-compose-settings-"));
  try {
    writeFileSync(join(dir, "settings.json"), changed);
    return await loadSettingsFile(join(dir, "settings.json"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const file = (files: ReturnType<typeof composeTree>, suffix: string): string => files.find((f) => f.path.endsWith(suffix))!.content;

test("PostgreSQL older than 15, whose psql has no \\getenv for the passwords, is not started and is listed with why", async () => {
  const settings = await editedSettings((t) => t.replace('"version": "16"', '"version": "14"'));
  const files = composeTree(await harbour(), settings);
  expect(file(files, "compose.yaml")).not.toContain("\n  db:\n");
  expect(file(files, "provision.sh")).not.toContain("pg db");
  expect(file(files, "unexpressed.md")).toContain("which PostgreSQL 15 added, and the settings give version 14");
});

test("a key prefix with a space and a quote stays one ACL rule when provision.sh builds the line", async () => {
  const root = await harbour(YAML.replace('keyPrefix: "rate:"', 'keyPrefix: "rate +@all \\"x"'));
  const sh = file(composeTree(root, await harbourSettings()), "provision.sh");
  const acl = sh.slice(sh.indexOf("vq() {"), sh.indexOf("# Runs the commands on its input"));
  const call = sh.split("\n").find((l) => l.includes("acl_user tides_web"))!.trim();
  // Bash builds the line the script would send; valkey-cli reads each double-quoted word as one argument.
  const r = spawnSync("bash", ["-c", `${acl}\n${call.replace('"$TIDES_WEB_SESSIONS_PASSWORD"', "'p w'")}`], { encoding: "utf8" });
  expect(r.stdout).toBe('ACL SETUSER tides_web reset on ">p w" "%R~flag:*" "~rate +@all \\"x*" "~session:*" "+@read" "+@write" +@connection -@dangerous\n');
});

test("each target's project has its own Compose name, so two targets on one Docker host do not share containers", async () => {
  const compose = file(composeTree(await harbour(), await harbourSettings()), "compose.yaml");
  expect(compose).toContain("\nname: tides-production-harbour-01\n");
});

test("every clash of every project is named in one refusal: a service clash and a variable clash on each of two targets", async () => {
  const clash = YAML.replace(
    "          - app.service:\n              name: web\n",
    "          - app.service:\n              name: sessions\n              runsAs: web\n          - app.service:\n              name: web\n",
  )
    // Two declared credentials whose settings keep their keys under names that read as one variable,
    // each presented to an API another party runs.
    .replace(
      "    - system.software:\n        name: Tides\n",
      "    - api.operational:\n        name: Weather\n        children:\n          - operation.query:\n              name: forecast\n              children:\n                - binding.rest:\n                    method: GET\n                    path: /forecast\n\n    - system.software:\n        name: Tides\n",
    )
    .replace(
      "          - resource.volume:\n",
      "          - credential.secret:\n              name: first\n          - credential.secret:\n              name: second\n          - resource.volume:\n",
    )
    .replace("              name: web\n              children:\n                - grant.rdb:", "              name: web\n              credential: first\n              children:\n                - grant.api:\n                    api: Weather\n                - grant.rdb:")
    .replace("              name: sweeper\n", "              name: sweeper\n              credential: second\n")
    .replace("              name: sweeper\n              credential: second\n              memberOf:\n                - readers\n              children:\n", "              name: sweeper\n              credential: second\n              memberOf:\n                - readers\n              children:\n                - grant.api:\n                    api: Weather\n")
    .replace("              name: North\n", "              name: North\n          - location.region:\n              name: South\n")
    .replace("        locations:\n          - Coast.North\n\n    - provision", "        locations:\n          - Coast.North\n          - Coast.South\n\n    - provision");
  const settings = await editedSettings((t) =>
    t
      .replace('"harbour-01": {', '"harbour-02": { "platform": "docker", "host": "harbour-02.harbour.example", "country": "NL" },\n    "harbour-01": {')
      .replace('{ "location": "Coast.North", "target": "harbour-01" }', '{ "location": "Coast.North", "target": "harbour-01" },\n    { "location": "Coast.South", "target": "harbour-02" }')
      .replace(/^\{/, '{\n  "credentials": { "harbour::Tides.first": { "key": "keys/X" }, "harbour::Tides.second": { "key": "keys-X" } },'),
  );
  let err: unknown;
  try {
    composeTree(await harbour(clash), settings);
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(ComposeError);
  expect((err as ComposeError).code).toBe(ERR_COMPOSE_SERVICE_CLASH);
  const variable = (target: string): string =>
    `deploy/docker/production/tides/${target}: variable KEYS_X would hold both key keys/X and key keys-X`;
  const service = (target: string): string =>
    `deploy/docker/production/tides/${target}: resource.keyValue harbour::Tides.sessions and app.service harbour::Tides.sessions would both be service "sessions"`;
  expect([...(err as ComposeError).clashes].sort()).toEqual([service("harbour-01"), variable("harbour-01"), service("harbour-02"), variable("harbour-02")].sort());
});

const TRIAL = readFileSync(join(HARBOUR, "meta.trial.yaml"), "utf8");
const testFiles = (files: ReturnType<typeof composeTree>): string[] => files.map((f) => f.path).filter((p) => p.endsWith("compose.test.yaml"));

test("purpose test with lifespan ephemeral gives compose.test.yaml, whatever the environment is called", async () => {
  const settings = await harbourSettings();
  expect(testFiles(composeTree(await harbourTrial(), settings))).toEqual(["deploy/docker/trial/tides/harbour-01/compose.test.yaml"]);
  // Either attribute alone does not, even for an environment named Test; nor does a lifespan left to its default.
  const named = TRIAL.replace("name: Trial", "name: Test").replace("environment: Trial", "environment: Test").replace("environment: Trial", "environment: Test");
  for (const [from, to] of [
    ["purpose: test", "purpose: development"],
    ["lifespan: ephemeral", "lifespan: standing"],
    ["        lifespan: ephemeral\n", ""],
  ] as const) {
    const changed = named.replace(from, to);
    expect(changed).not.toBe(named);
    const files = composeTree(await harbourTrial(changed), settings);
    expect(files.some((f) => f.path.startsWith("deploy/docker/test/"))).toBe(true);
    expect(testFiles(files)).toEqual([]);
    expect(file(files.filter((f) => f.path.startsWith("deploy/docker/test/")), "README.md")).not.toContain("Throwaway test stack");
  }
});

test("a test environment changes no other environment's files", () => {
  const production = (scenario: string): Map<string, string> => {
    const dir = join(GOLDEN, scenario, "deploy/docker/production");
    return new Map(walk(dir).map((p) => [p.slice(dir.length), readFileSync(p, "utf8")]));
  };
  expect(production("harbour-trial")).toEqual(production("harbour"));
});

test("an app's own variables in the settings join the ones its grants give it: a value is written, a key is taken from the environment", async () => {
  const settings = await harbourSettings();
  const [envName, env] = Object.entries(settings.data.environments!)[0]!;
  const app = Object.keys(env.apps!)[0]!;
  const variables = { [app]: { LOG_LEVEL: "info", MAPS_KEY: { key: "TIDES_MAPS_KEY" } } };
  const data = { ...settings.data, environments: { ...settings.data.environments, [envName]: { ...env, variables } } };
  const compose = composeTree(await harbour(), { ...settings, data }).find((f) => f.path.endsWith("/compose.yaml") && f.content.includes("LOG_LEVEL"))!.content;
  expect(compose).toContain('      LOG_LEVEL: "info"\n');
  expect(compose).toMatch(/      MAPS_KEY: "\$\{TIDES_MAPS_KEY:\?.*\}"\n/);
});
