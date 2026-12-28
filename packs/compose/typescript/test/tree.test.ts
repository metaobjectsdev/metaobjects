// composeTree's refusals and rules that the golden trees do not show on their own.
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keyVariable } from "@metaobjectsdev/pack-delivery";
import { ComposeError, ERR_COMPOSE_SERVICE_CLASH, ERR_COMPOSE_VOLUME } from "../src/index.js";
import { loadSettingsFile } from "@metaobjectsdev/sdk";
import { GOLDEN, walk } from "./golden.js";
import { HARBOUR, PILOT, composeTree, harbour, harbourSettings, harbourTrial, pilot } from "./harbour.js";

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

// ---- processes -------------------------------------------------------------------------------

const PILOT_YAML = readFileSync(join(PILOT, "meta.pilot.yaml"), "utf8");
const pilotSettings = () => loadSettingsFile(join(PILOT, "settings.json"));

interface Service {
  readonly entrypoint?: string[];
  readonly command?: string[];
  readonly ports?: string[];
  readonly restart?: string;
  readonly stop_grace_period?: string;
}
const servicesIn = (files: ReturnType<typeof composeTree>, suffix = "compose.yaml"): Record<string, Service> =>
  (Bun.YAML.parse(file(files, suffix)) as { services: Record<string, Service> }).services;

/** The pilot model with each `[from, to]` applied; each must change it. */
function pilotWith(...edits: (readonly [string, string])[]) {
  return pilot(
    edits.reduce((yaml, [from, to]) => {
      expect(yaml).toContain(from);
      return yaml.replace(from, to);
    }, PILOT_YAML),
  );
}

test("a web part and a worker are two services of one image, each with its own command, port, stop time and restart rule", async () => {
  const { board, "board-worker": worker } = servicesIn(composeTree(await pilot(), await pilotSettings()));
  expect(board).toMatchObject({ entrypoint: ["/bin/sh", "-c"], command: ["exec python3 -u /app/server.py 8080"], ports: ["127.0.0.1:8080:8080"], stop_grace_period: "5s", restart: "unless-stopped" });
  expect(worker).toMatchObject({ command: ['exec python3 -u /app/worker.py "100%" "$$RELEASE_APP"'], stop_grace_period: "20s", restart: "on-failure" });
  expect(worker!.ports).toBeUndefined();
});

test("two services on one machine that want the same port each get a free one, and unexpressed.md says so", async () => {
  const files = composeTree(await pilotWith(["port: 8081", "port: 8080"]), await pilotSettings());
  const services = servicesIn(files);
  expect(services["board"]!.ports).toEqual(["127.0.0.1::8080"]);
  expect(services["gauge"]!.ports).toEqual(["127.0.0.1::8080"]);
  expect(file(files, "unexpressed.md")).toContain("service gauge of pilot-production-pilot-01 listens on the same one. Docker picks a free one each time; `docker compose port board 8080` prints it.");
});

test("each copy of a service is published on a free port and checked", async () => {
  const settings = await pilotSettings();
  const env = settings.data.environments!["Production"]!;
  const apps = { ...env.apps, "pilot::Pilot.board": { tag: "3.0.0", replicas: 2 } };
  const files = composeTree(await pilot(), { ...settings, data: { ...settings.data, environments: { Production: { ...env, apps } } } });
  expect(servicesIn(files)["board"]!.ports).toEqual(["127.0.0.1::8080"]);
  expect(file(files, "deploy.sh")).toContain("\nis_held board || healthy board 2 10 8080 /health\n");
  expect(file(files, "unexpressed.md")).toContain("its 2 copies cannot share one");
});

test("a throwaway test stack has the commands and stop times, free ports and no restart rule", async () => {
  const files = composeTree(await pilotWith(["purpose: production", "purpose: test\n        lifespan: ephemeral"]), await pilotSettings());
  const { board, "board-worker": worker } = servicesIn(files, "compose.test.yaml");
  expect(board).toMatchObject({ command: ["exec python3 -u /app/server.py 8080"], ports: ["127.0.0.1::8080"], stop_grace_period: "5s" });
  expect(board!.restart).toBeUndefined();
  expect(worker!.restart).toBeUndefined();
  expect(file(files, "unexpressed.md")).toContain("has no restart rule in compose.test.yaml");
});

test("a job runs its first process, and what it cannot keep is listed", async () => {
  const files = composeTree(
    await pilotWith([
      "                    command: exec python3 /app/log.py\n",
      "                    command: exec python3 /app/log.py\n                    port: 9000\n                    healthPath: /up\n",
    ], ["                    drainSeconds: 30\n                    restart: onFailure\n", "                    restart: onFailure\n                - runtime.process:\n                    name: extra\n"]),
    await pilotSettings(),
  );
  const services = servicesIn(files);
  expect(services["log"]!.command).toEqual(["exec python3 /app/log.py"]);
  expect(services["log"]!.ports).toBeUndefined();
  expect(services["log-extra"]).toBeUndefined();
  const unexpressed = file(files, "unexpressed.md");
  expect(unexpressed).toContain("app.job Pilot.log declares a second process, extra:");
  expect(unexpressed).toContain("app.job Pilot.log has @port, @healthPath on its process:");
  expect(unexpressed).toContain("app.job Pilot.log has @restart onFailure on its process:");
});

test("an app spelled like another app's process is refused (ERR_COMPOSE_SERVICE_CLASH)", async () => {
  const root = await pilotWith(["              name: gauge\n", "              name: boardWorker\n"]);
  const settings = await pilotSettings();
  expect(() => composeTree(root, settings)).toThrow('would both be service "board-worker"');
});

/** The harbour project's files with these values for its web app. */
async function withWeb(web: Record<string, string | boolean>, yaml?: string): Promise<(suffix: string) => string> {
  const settings = await harbourSettings();
  const files = composeTree(await harbour(yaml), {
    ...settings,
    data: { ...settings.data, environments: { ...settings.data.environments, Production: { ...settings.data.environments?.Production, apps: { "harbour::Tides.web": web } } } },
  });
  return (suffix) => file(files, suffix);
}

test("a digest in the settings is the image everywhere, whatever the tag says, and deploy.sh still checks it", async () => {
  const digest = `sha256:${"0a".repeat(32)}`;
  const at = await withWeb({ tag: "2.1.0", digest });
  expect(at("compose.yaml")).toContain(`\n    image: "registry.harbour.example/tides/web@${digest}"\n`);
  expect(at("deploy.sh")).toContain(`\nsh ../../../../stamp.sh pin --check production "registry.harbour.example/tides/web@${digest}" >/dev/null\n`);
  expect(at("deploy.sh")).not.toContain("TIDES_WEB_IMAGE");
});

test("an image Docker would not accept is refused by name, so nothing in it reaches a script", async () => {
  await expect(withWeb({ tag: "1.0$(touch x)" })).rejects.toThrow("harbour::Tides.web: the tag setting is");
  await expect(withWeb({ digest: "1.0" })).rejects.toThrow("harbour::Tides.web: the digest setting is");
  await expect(withWeb({ tag: "1.0" }, YAML.replace("repository: registry.harbour.example/tides/web", 'repository: "x}`touch y`"'))).rejects.toThrow("is not an image repository");
  await expect(withWeb({ digest: `sha256:${"0a".repeat(32)}` }, YAML.replace("build.image:\n                    repository: registry.harbour.example/tides/web", "build.command:\n                    command: make"))).rejects.toThrow("no build.image says whose");
});

test("requireReleaseTag asks the checkout and the image for a tag", async () => {
  const at = await withWeb({ requireReleaseTag: true });
  expect(at("deploy.sh")).toContain("stamp.sh --check production --require-tag)");
  expect(at("deploy.sh")).toContain('stamp.sh pin --check production --require-tag "registry.harbour.example/tides/web:${TIDES_WEB_TAG:?}")');
  expect(at("build.sh")).toContain("stamp.sh\" --check production --require-tag -C");
});

test("a Dockerfile the model names is built from the project's root with no argument", async () => {
  const at = await withWeb({}, YAML.replace("- build.image:\n                    repository: registry.harbour.example/tides/web", "- build.dockerfile:\n                    path: \"docker/it's.Dockerfile\"\n                    context: web app"));
  expect(at("build.sh")).toContain("      set -- --file 'docker/it'\\''s.Dockerfile' -- 'web app'\n");
  expect(at("build.sh")).toContain("    image=${TIDES_WEB_IMAGE:?the image to build, with its tag}\n");
  expect(at("deploy.sh")).toContain('pin --check production "${TIDES_WEB_IMAGE:?}")');
});

test.each(["$(touch x)", "a;b", "`id`", "a b", "../x", "-x"])("a process called %p is refused: services and scripts carry its name", async (name) => {
  const root = await pilotWith(["                    name: worker\n", `                    name: ${JSON.stringify(name)}\n`]);
  const settings = await pilotSettings();
  expect(() => composeTree(root, settings)).toThrow("would name a project, service or process");
});

test("@healthCommand writes a Docker healthcheck and deploy.sh waits for it (floored above the 5s interval)", async () => {
  const files = composeTree(
    await pilotWith([
      "                    drainSeconds: 20\n",
      "                    drainSeconds: 20\n                    healthCommand:\n                      - python3\n                      - /app/check.py\n                    healthTimeoutSeconds: 3\n",
    ]),
    await pilotSettings(),
  );
  const compose = file(files, "compose.yaml");
  expect(compose).toContain('      test: ["CMD", "python3", "/app/check.py"]\n');
  expect(file(files, "deploy.sh")).toContain("healthy board-worker 1 10 cmd -");
  expect(file(files, "control.sh")).toContain("service board-worker 1 on-failure 20 10 cmd -");
  expect(file(files, "README.md")).toContain("`python3 /app/check.py`");
});

test("a model with no package keeps the first character of resource and API variable names", async () => {
  const { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders } = await import("@metaobjectsdev/metadata");
  const { provider: deliveryProvider } = await import("@metaobjectsdev/pack-delivery");
  const registry = composeRegistry([...coreProviders, deliveryProvider]);
  const res = await new MetaDataLoader({ registry, strict: true }).load([
    new InMemoryStringSource(
      `
metadata:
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
        name: Shop
        owner: Acme
        children:
          - resource.rdb:
              name: db
          - role.service:
              name: api
              children:
                - grant.rdb:
                    resource: db
                    access: readWrite
                - grant.api:
                    api: BillingApi
          - app.service:
              name: api
              runsAs: api
              children:
                - build.image:
                    repository: registry.example/shop/api
                - runtime.process:
                    name: web
                    port: 8080
                    healthPath: /health
    - deployment.system:
        name: shop-prod
        system: Shop
        environment: Production
        locations: [EU.EuWest]
`,
      { id: "meta.yaml", format: "yaml" },
    ),
  ]);
  expect(res.errors).toEqual([]);
  const dir = mkdtempSync(join(tmpdir(), "mo-compose-nopkg-"));
  try {
    const sf = join(dir, "settings.json");
    writeFileSync(
      sf,
      JSON.stringify({
        platforms: { docker: { emitter: "compose" } },
        targets: { box: { platform: "docker", country: "NL" } },
        placement: [{ location: "EU.EuWest", target: "box" }],
        resourceDefaults: { docker: { rdb: { product: "postgres", provision: "existing" } } },
        secrets: { stores: { env: { product: "env-file", path: ".env" } }, generated: { docker: "env" }, adopted: "env" },
        environments: { Production: { apps: { "Shop.api": { tag: "1.0.0" } } } },
      }),
    );
    const settings = await loadSettingsFile(sf);
    const files = composeTree(res.root, settings);
    const compose = file(files, "compose.yaml");
    expect(compose).toContain('DB_HOST: "${SHOP_DB_HOST:?}"');
    expect(compose).not.toContain("${HOP_DB_HOST:?}");
    expect(compose).toContain('BILLING_API_ADDRESS: "${BILLING_API_ADDRESS:?}"');
    expect(compose).not.toContain("${ILLING_API_ADDRESS:?}");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("job triggers (@onMessages, @onFiles) are listed in unexpressed.md", async () => {
  const files = composeTree(
    await pilotWith([
      "          - app.job:\n              name: log\n              schedule: \"0 4 * * *\"\n",
      "          - resource.queue:\n              name: inbox\n          - resource.objectStore:\n              name: drops\n          - app.job:\n              name: log\n              schedule: \"0 4 * * *\"\n              onMessages:\n                - inbox\n              onFiles:\n                - drops\n",
    ]),
    await pilotSettings(),
  );
  const unexpressed = file(files, "unexpressed.md");
  expect(unexpressed).toContain("app.job Pilot.log declares @onMessages pilot::Pilot.inbox, @onFiles pilot::Pilot.drops");
});

test("an app holding a token for another system's database creates nothing of that system and only gets adopted variables", async () => {
  const withToken = YAML
    .replace(
      "    - system.software:\n        name: Tides\n",
      `    - system.software:\n        name: Billing\n        owner: Harbour\n        children:\n          - resource.rdb:\n              name: ledger\n          - role.token:\n              name: tidesReader\n              heldBy: Tides\n              children:\n                - grant.rdb:\n                    resource: ledger\n                    access: read\n\n    - system.software:\n        name: Tides\n`,
    )
    .replace(
      "          - role.service:\n              name: web\n",
      "          - role.service:\n              name: web\n              holds:\n                - Billing.tidesReader\n",
    );
  const files = composeTree(await harbour(withToken), await harbourSettings());
  expect(files.some((f) => f.path.includes("/billing/"))).toBe(false);
  const compose = file(files, "compose.yaml");
  expect(compose).not.toContain("\n  ledger:\n");
  expect(compose).toContain('BILLING_LEDGER_HOST: "${BILLING_LEDGER_HOST:?}"');
  expect(compose).toContain('BILLING_LEDGER_PASSWORD: "${BILLING_TIDES_READER_LEDGER_PASSWORD:?}"');
});

// ---------------------------------------------------------------------------------------------
// Volumes
// ---------------------------------------------------------------------------------------------

interface Mount { type: string; source: string; target: string; read_only?: boolean; bind?: { create_host_path: boolean } }
interface Written { services: Record<string, { environment: Record<string, string>; volumes?: (Mount | string)[] }>; volumes?: Record<string, unknown> }
const written = (files: ReturnType<typeof composeTree>, suffix = "compose.yaml"): Written => Bun.YAML.parse(file(files, suffix)) as Written;
/** The harbour settings with keys on its volume. */
const uploads = (keys: Record<string, unknown>) =>
  editedSettings((t) => t.replace(/^\{/, `{\n  "resources": { "harbour::Tides.uploads": ${JSON.stringify(keys)} },`));
const refusal = async (settings: Awaited<ReturnType<typeof harbourSettings>>, yaml?: string): Promise<ComposeError> => {
  const root = await harbour(yaml);
  try {
    composeTree(root, settings);
  } catch (e) {
    if (e instanceof ComposeError) return e;
    throw e;
  }
  throw new Error("nothing was refused");
};

test("an app that writes a volume and a job that only reads it mount the one volume, and each is told the path", async () => {
  const files = composeTree(await harbour(), await harbourSettings());
  const { services, volumes } = written(files);
  const mount = { type: "volume", source: "tides-uploads", target: "/mnt/uploads" };
  expect(services["web"]!.volumes).toEqual([mount]);
  expect(services["sweep"]!.volumes).toEqual([{ ...mount, read_only: true }]);
  for (const name of ["web", "sweep"]) expect(services[name]!.environment["UPLOADS_PATH"]).toBe("/mnt/uploads");
  expect(volumes!["tides-uploads"]).toEqual({});
  expect(file(files, "README.md")).toContain("3 copies of web write one directory; the app must not assume it is alone.");
  expect(file(files, "README.md")).toContain("| `sweep` | `tides-uploads` | `/mnt/uploads` | read only |");
  expect(file(files, "unexpressed.md")).not.toContain("no service mounts it");
});

test("without a grant the volume is declared as before, no service mounts it, and the files say so", async () => {
  const yaml = YAML.replaceAll(/ {16}- grant\.volume:\n {20}resource: uploads\n {20}access: \w+\n/g, "");
  expect(yaml).not.toContain("grant.volume");
  const files = composeTree(await harbour(yaml), await harbourSettings());
  const { services, volumes } = written(files);
  expect(services["web"]!.volumes).toBeUndefined();
  expect(Object.keys(volumes!)).toContain("tides-uploads");
  expect(file(files, "compose.yaml")).toContain("no service mounts it, since no app here runs as a role with a grant.volume on it");
  expect(file(files, "unexpressed.md")).toContain("no service mounts it");
  expect(file(files, "README.md")).not.toContain("## Volumes");
});

test("mountPath moves the mount and the variable together", async () => {
  const { services } = written(composeTree(await harbour(), await uploads({ mountPath: "/var/lib/app/files" })));
  expect((services["web"]!.volumes![0] as Mount).target).toBe("/var/lib/app/files");
  expect(services["web"]!.environment["UPLOADS_PATH"]).toBe("/var/lib/app/files");
});

test("an existing volume is external under its own name, and an existing directory is a bind mount that has to be there", async () => {
  const named = written(composeTree(await harbour(), await uploads({ provision: "existing", name: "old_uploads" })));
  expect(named.volumes!["old_uploads"]).toEqual({ external: true, name: "old_uploads" });
  expect((named.services["web"]!.volumes![0] as Mount).source).toBe("old_uploads");

  const files = composeTree(await harbour(), await uploads({ provision: "existing", hostPath: "/srv/uploads" }));
  const bound = written(files);
  expect(Object.keys(bound.volumes ?? {})).not.toContain("tides-uploads");
  expect(bound.services["sweep"]!.volumes).toEqual([{ type: "bind", source: "/srv/uploads", target: "/mnt/uploads", read_only: true, bind: { create_host_path: false } }]);
  expect(bound.services["web"]!.environment["UPLOADS_PATH"]).toBe("/mnt/uploads");
});

test("a throwaway test stack keeps even an existing volume in memory", async () => {
  const { services, volumes } = written(composeTree(await harbourTrial(), await uploads({ provision: "existing", hostPath: "/srv/uploads" })), "compose.test.yaml");
  const [name] = Object.keys(volumes!);
  expect(volumes![name!]).toMatchObject({ driver_opts: { type: "tmpfs" } });
  expect(services["web"]!.volumes).toEqual([{ type: "volume", source: name!, target: "/mnt/uploads" }]);
});

test("a volume this pack cannot make or mount is refused, with what to change (ERR_COMPOSE_VOLUME)", async () => {
  for (const [keys, says] of [
    [{ product: "efs" }, "remove `product`"],
    [{ hostPath: "/srv/uploads" }, '`"provision": "existing"`'],
    [{ provision: "existing", hostPath: "srv/uploads" }, "not an absolute path"],
  ] as const) {
    const err = await refusal(await uploads(keys));
    expect(err.code).toBe(ERR_COMPOSE_VOLUME);
    expect(err.message).toContain("resource.volume Tides.uploads");
    expect(err.message).toContain(says);
  }
});

test("a job with @timeZone reports its zone in compose.yaml and unexpressed.md without refusing", async () => {
  const yaml = YAML.replace(
    '              schedule: "*/10 * * * *"\n',
    '              schedule: "*/10 * * * *"\n              timeZone: America/New_York\n',
  );
  expect(yaml).not.toBe(YAML);
  const files = composeTree(await harbour(yaml), await harbourSettings());
  expect(file(files, "compose.yaml")).toContain('schedule "*/10 * * * *" in America/New_York.');
  expect(file(files, "unexpressed.md")).toContain('app.job Tides.sweep runs on "*/10 * * * *" in America/New_York:');
});
