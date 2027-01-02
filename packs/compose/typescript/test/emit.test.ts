// The golden trees: the generator's output for Quillhaven's setups B and C (packs/delivery/
// fixtures/quillhaven/) and for this pack's own two small estates (packs/compose/fixtures/harbour/ and pilot/).
// UPDATE_GOLDEN=1 bun test rewrites them; review the diff.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { WARN_SETTING_UNREAD, deliveryNames, provisioningSql, settingsFindings } from "@metaobjectsdev/pack-delivery";
import { loadSettingsFile } from "@metaobjectsdev/sdk";
import { composeFiles, composeTree } from "../src/index.js";
import { quillhaven } from "./quillhaven.js";
import { render } from "./render.js";
import { GOLDEN, walk } from "./golden.js";
import { SCENARIOS, settingsOf } from "./scenarios.js";
import { stackModels } from "./stack-model.js";

const UPDATE = process.env["UPDATE_GOLDEN"] === "1";

describe.each(Object.keys(SCENARIOS))("%s", (scenario) => {
  test("the generator writes the golden tree, and only it", async () => {
    const s = SCENARIOS[scenario]!;
    const files = await render(await s.model(), s.settings());
    const golden = join(GOLDEN, scenario);
    if (UPDATE) {
      rmSync(golden, { recursive: true, force: true });
      for (const [path, content] of files) {
        mkdirSync(dirname(join(golden, path)), { recursive: true });
        writeFileSync(join(golden, path), content);
      }
    }
    expect(existsSync(golden)).toBe(true);
    const expected = new Map(walk(golden).map((p) => [relative(golden, p), readFileSync(p, "utf8")]));
    expect([...files.keys()].sort()).toEqual([...expected.keys()].sort());
    for (const [path, content] of files) expect(content).toBe(expected.get(path)!);
  });

  test("each provisioning script is the delivery pack's, byte for byte", async () => {
    const root = await SCENARIOS[scenario]!.model();
    const byDatabase = new Map(provisioningSql(root).map((p) => [p.database, p.sql]));
    const sql = walk(join(GOLDEN, scenario)).filter((p) => p.endsWith(".sql"));
    expect(sql.length > 0).toBe(byDatabase.size > 0);
    for (const p of sql) expect(readFileSync(p, "utf8")).toBe(byDatabase.get(basename(p, ".sql"))!);
  });
});

// After the trees, which say which test stacks there are.
test("stack-model.json is what the model declares about each test stack, so the live test tries all of it", async () => {
  const file = join(import.meta.dir, "stack-model.json");
  const derived = `${JSON.stringify(await stackModels(), null, 2)}\n`;
  if (UPDATE) writeFileSync(file, derived);
  expect(readFileSync(file, "utf8")).toBe(derived);
});

test("setup A runs nothing on Compose, so the generator writes nothing", async () => {
  expect((await render(await quillhaven(), settingsOf("a"))).size).toBe(0);
});

test("a project with no settings file gets no Compose tree", async () => {
  expect((await render(await quillhaven(), undefined)).size).toBe(0);
});

test("overrides setup: two environments get two bucket names, an existing database is not created, and names.json stays unchanged", async () => {
  const root = await quillhaven();
  const overridesPath = join(import.meta.dir, "../../../delivery/fixtures/quillhaven/setups/overrides/settings.json");
  const settings = await loadSettingsFile(overridesPath);
  expect(deliveryNames(root, settings).names).toBe(deliveryNames(root).names);

  const files = new Map(composeTree(root, settings, "ab".repeat(32)).map((f) => [f.path, f.content] as const));
  const prodParcels = files.get("deploy/docker/production/parcels/dc-rotterdam/compose.yaml")!;
  const stgParcels = files.get("deploy/docker/staging/parcels/lab-rotterdam/compose.yaml")!;
  expect(prodParcels).toContain('DOCUMENTS_BUCKET: "quillhaven-prod-documents"');
  expect(stgParcels).toContain('DOCUMENTS_BUCKET: "quillhaven-staging-documents"');
  expect(prodParcels).toContain('EVENTS_GROUP: "parcels.custom-indexer"');

  // Existing Ledger.db in Production: no postgres service, no provision.sh or SQL, still wired.
  const prodLedgerDir = "deploy/docker/production/ledger/dc-rotterdam";
  const prodLedgerCompose = files.get(`${prodLedgerDir}/compose.yaml`)!;
  expect(prodLedgerCompose).not.toContain("image: \"postgres");
  expect(prodLedgerCompose).not.toContain("depends_on:");
  expect(prodLedgerCompose).toContain('DB_NAME: "ledger_prod_existing"');
  expect(prodLedgerCompose).toContain('DB_HOST: "${LEDGER_DB_HOST:?}"');
  expect(prodLedgerCompose).toContain('DB_PORT: "${LEDGER_DB_PORT:?}"');
  expect(files.has(`${prodLedgerDir}/provision.sh`)).toBe(false);
  expect([...files.keys()].some((p) => p.startsWith(`${prodLedgerDir}/provision/`))).toBe(false);
  expect(files.get("deploy/docker/unexpressed.md")).toContain('resource.rdb Ledger.db is marked provision: "existing"');
  expect(files.get("deploy/docker/unexpressed.md")).toContain("route paths (/api/*, /health)");

  // In Staging Ledger.db is NOT marked existing, so Compose still creates and provisions it.
  expect(files.has("deploy/docker/staging/ledger/lab-rotterdam/provision.sh")).toBe(true);
  expect(files.has("deploy/docker/staging/ledger/lab-rotterdam/provision/ledger_db.sql")).toBe(true);
});

test("composeFiles declares its settingsKeys, and settingsFindings reports unread keys against it", async () => {
  const keys = composeFiles().settingsKeys!;
  expect(keys.emitter).toBe("compose");
  expect(keys.target).toContain("host");
  expect(keys.app).toContain("replicas");
  expect(keys.resource).toContain("provision");
  expect(keys.resource).toContain("name");
  expect(keys.resource).toContain("backupSchedule");
  expect(keys.resource).toContain("backupDays");

  const root = await quillhaven();
  const overridesPath = join(import.meta.dir, "../../../delivery/fixtures/quillhaven/setups/overrides/settings.json");
  const settings = await loadSettingsFile(overridesPath);
  // Every key added in overrides/settings.json is declared by composeFiles()/delivery.
  const unreadFromOverrides = settingsFindings(root, settings, [keys]).filter(
    (f) => f.code === WARN_SETTING_UNREAD && f.message.includes("overrides/settings.json"),
  );
  expect(unreadFromOverrides).toEqual([]);
});

test("app @settings: environment values reach Compose, secrets come from store, and @phase: build uses --build-arg or notes unexpressed", async () => {
  const { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders } = await import("@metaobjectsdev/metadata");
  const { configProvider } = await import("@metaobjectsdev/pack-config");
  const { provider: deliveryProvider } = await import("@metaobjectsdev/pack-delivery");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");

  const yaml = `
metadata:
  package: acme
  children:
    - organization.company: { name: Acme }
    - location.jurisdiction: { name: US, countries: [US], children: [ { location.region: { name: East } } ] }
    - environment.stage: { name: Production, owner: Acme, purpose: production }
    - environment.stage: { name: Staging, owner: Acme, purpose: staging }
    - object.settings:
        name: AppCfg
        children:
          - field.string: { name: tenantId, required: true }
          - field.string: { name: apiKey, required: true, secret: true }
          - field.string: { name: buildTag, phase: build, default: dev }
          - field.string: { name: npmToken, phase: build, secret: true }
    - system.software:
        name: Shop
        owner: Acme
        children:
          - app.service:
              name: api
              settings: [AppCfg]
              children:
                - build.dockerfile: { name: b, path: Dockerfile }
          - app.service:
              name: admin
              children:
                - build.dockerfile: { name: b, path: Dockerfile.admin }
          - app.service:
              name: worker
              settings: [AppCfg]
              children:
                - build.image: { name: b, repository: registry.example/shop/worker }
    - deployment.system: { name: shop-prod, system: Shop, environment: Production, locations: [US.East] }
    - deployment.system: { name: shop-stg, system: Shop, environment: Staging, locations: [US.East] }
`;
  const registry = composeRegistry([...coreProviders, configProvider, deliveryProvider]);
  const res = await new MetaDataLoader({ registry, strict: true }).load([new InMemoryStringSource(yaml, { id: "meta.yaml", format: "yaml" })]);
  expect(res.errors).toEqual([]);

  const dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "mo-compose-app-settings-"));
  try {
    const file = join(dir, "settings.json");
    writeFileSync(
      file,
      JSON.stringify({
        platforms: { docker: { emitter: "compose" } },
        targets: { box: { platform: "docker", country: "US" } },
        placement: [{ location: "US.East", target: "box" }],
        secrets: { stores: { vault: { product: "openbao" } }, generated: { docker: "vault" }, adopted: "vault" },
        environments: {
          Production: {
            apps: { "acme::Shop.worker": { tag: "1.0.0" } },
            settings: { "acme::AppCfg.tenantId": "prod-tenant", "acme::AppCfg.buildTag": "prod-build" },
          },
          Staging: {
            apps: { "acme::Shop.worker": { tag: "1.0.0" } },
            settings: { "acme::AppCfg.tenantId": "stg-tenant" },
          },
        },
      }),
    );
    const settings = await loadSettingsFile(file);
    const files = new Map(composeTree(res.root, settings, "ab".repeat(32)).map((f) => [f.path, f.content] as const));
    const prodCompose = files.get("deploy/docker/production/shop/box/compose.yaml")!;
    const stgCompose = files.get("deploy/docker/staging/shop/box/compose.yaml")!;
    expect(prodCompose).toContain('APP_CFG_TENANT_ID: "prod-tenant"');
    expect(stgCompose).toContain('APP_CFG_TENANT_ID: "stg-tenant"');
    expect(prodCompose).toContain('APP_CFG_API_KEY: "${APP_CFG_API_KEY:?}"');
    expect(prodCompose).not.toContain("APP_CFG_BUILD_TAG");
    const prodBuildSh = files.get("deploy/docker/production/shop/box/build.sh")!;
    expect(prodBuildSh).toContain("--build-arg APP_CFG_BUILD_TAG=prod-build");
    expect(prodBuildSh).toContain('${build_args[@]+"${build_args[@]}"}');

    // Run build.sh with a stub docker & stamp.sh for BOTH admin (no build args, empty array under set -u)
    // and api (with --build-arg), proving neither fails under `set -euo pipefail`.
    const { spawnSync } = await import("node:child_process");
    const { chmodSync, mkdirSync, readFileSync } = await import("node:fs");
    const runDir = join(dir, "run");
    const projDir = join(runDir, "deploy/docker/production/shop/box");
    const binDir = join(runDir, "bin");
    mkdirSync(projDir, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    const callsLog = join(runDir, "docker.calls");
    writeFileSync(join(projDir, "build.sh"), prodBuildSh);
    writeFileSync(
      join(runDir, "deploy/stamp.sh"),
      [
        "#!/usr/bin/env sh",
        'if [ "${1:-}" = build-info ]; then printf \'{}\\n\'; exit 0; fi',
        "printf \"RELEASE_VERSION=1.0.0\\nRELEASE_COMMIT=abc123\\nRELEASE_CREATED=2026-01-01T00:00:00Z\\nRELEASE_REPOSITORY=example/shop\\nRELEASE_MODEL=deadbeef\\n\"",
      ].join("\n") + "\n",
    );
    chmodSync(join(runDir, "deploy/stamp.sh"), 0o755);
    writeFileSync(
      join(binDir, "docker"),
      `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> ${JSON.stringify(callsLog)}\nexit 0\n`,
    );
    chmodSync(join(binDir, "docker"), 0o755);
    const env = { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ""}`, SHOP_API_IMAGE: "shop/api:1", SHOP_ADMIN_IMAGE: "shop/admin:1" };
    const rAdmin = spawnSync("bash", [join(projDir, "build.sh"), "admin"], { cwd: runDir, env, encoding: "utf8" });
    expect(rAdmin.status).toBe(0);
    const rApi = spawnSync("bash", [join(projDir, "build.sh"), "api"], { cwd: runDir, env, encoding: "utf8" });
    expect(rApi.status).toBe(0);
    const dockerCalls = readFileSync(callsLog, "utf8");
    expect(dockerCalls).toContain("--tag shop/admin:1");
    expect(dockerCalls).toContain("--build-arg APP_CFG_BUILD_TAG=prod-build");

    const prodReadme = files.get("deploy/docker/production/shop/box/README.md")!;
    expect(prodReadme).toContain("`APP_CFG_API_KEY` | key `APP_CFG_API_KEY` (adopted) | store vault");
    const unexpressed = files.get("deploy/docker/unexpressed.md")!;
    expect(unexpressed).toContain("`APP_CFG_NPM_TOKEN` (@phase: build): build.sh does not pass secrets via --build-arg");
    expect(unexpressed).toContain("app.service Shop.worker has build-time settings `APP_CFG_BUILD_TAG`, `APP_CFG_NPM_TOKEN` (@phase: build): it runs a pre-built image");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a job that is the only user of its queue through a role group (@memberOf) gets its variables and product check on Compose", async () => {
  const { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders } = await import("@metaobjectsdev/metadata");
  const { ERR_PRODUCT_UNSET, provider: deliveryProvider } = await import("@metaobjectsdev/pack-delivery");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");

  const yaml = `
metadata:
  package: acme
  children:
    - organization.company: { name: Acme }
    - location.jurisdiction: { name: US, countries: [US], children: [ { location.region: { name: East } } ] }
    - environment.stage: { name: Production, owner: Acme, purpose: production }
    - system.software:
        name: Shop
        owner: Acme
        children:
          - resource.queue: { name: jobs }
          - role.group:
              name: consumers
              children:
                - grant.queue: { resource: jobs, access: consume }
          - role.service:
              name: worker
              memberOf: [consumers]
          - app.job:
              name: drain
              runsAs: worker
              onMessages: [jobs]
              children:
                - build.image: { name: b, repository: registry.example/shop/drain }
    - deployment.system: { name: shop-prod, system: Shop, environment: Production, locations: [US.East] }
`;
  const registry = composeRegistry([...coreProviders, deliveryProvider]);
  const res = await new MetaDataLoader({ registry, strict: true }).load([new InMemoryStringSource(yaml, { id: "meta.yaml", format: "yaml" })]);
  expect(res.errors).toEqual([]);

  const dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "mo-compose-group-grant-"));
  try {
    const file = join(dir, "settings.json");
    writeFileSync(
      file,
      JSON.stringify({
        platforms: { docker: { emitter: "compose" } },
        targets: { box: { platform: "docker", country: "US" } },
        placement: [{ location: "US.East", target: "box" }],
        secrets: { stores: { vault: { product: "openbao" } }, generated: { docker: "vault" } },
        environments: { Production: { apps: { "acme::Shop.drain": { tag: "1.0.0" } } } },
      }),
    );
    const settingsNoProduct = await loadSettingsFile(file);
    expect(settingsFindings(res.root, settingsNoProduct).some((f) => f.code === ERR_PRODUCT_UNSET && f.message.includes("acme::Shop.jobs"))).toBe(true);

    writeFileSync(
      file,
      JSON.stringify({
        platforms: { docker: { emitter: "compose" } },
        targets: { box: { platform: "docker", country: "US" } },
        placement: [{ location: "US.East", target: "box" }],
        resourceDefaults: { docker: { queue: { product: "rabbitmq", version: "4" } } },
        secrets: { stores: { vault: { product: "openbao" } }, generated: { docker: "vault" } },
        environments: { Production: { apps: { "acme::Shop.drain": { tag: "1.0.0" } } } },
      }),
    );
    const settings = await loadSettingsFile(file);
    expect(settingsFindings(res.root, settings).filter((f) => f.severity === "error")).toEqual([]);
    const files = new Map(composeTree(res.root, settings, "ab".repeat(32)).map((f) => [f.path, f.content] as const));
    const compose = files.get("deploy/docker/production/shop/box/compose.yaml")!;
    expect(compose).toContain('JOBS_NAME: "shop-jobs"');
    expect(compose).toContain('JOBS_USERNAME: "shop_worker"');
    expect(compose).toContain('JOBS_PASSWORD: "${SHOP_WORKER_JOBS_PASSWORD:?}"');
    expect(compose).toContain('JOBS_HOST: "${SHOP_JOBS_HOST:?}"');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a resource.rdb with product sqlite drops host, port, username and password on Compose and keeps only the database name", async () => {
  const { InMemoryStringSource, MetaDataLoader, composeRegistry, coreProviders } = await import("@metaobjectsdev/metadata");
  const { provider: deliveryProvider } = await import("@metaobjectsdev/pack-delivery");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");

  const yaml = `
metadata:
  package: acme
  children:
    - organization.company: { name: Acme }
    - location.jurisdiction: { name: US, countries: [US], children: [ { location.region: { name: East } } ] }
    - environment.stage: { name: Production, owner: Acme, purpose: production }
    - system.software:
        name: Shop
        owner: Acme
        children:
          - resource.rdb: { name: db }
          - role.service:
              name: api
              children:
                - grant.rdb: { resource: db, access: owner }
          - app.service:
              name: api
              runsAs: api
              children:
                - build.image: { name: b, repository: registry.example/shop/api }
    - deployment.system: { name: shop-prod, system: Shop, environment: Production, locations: [US.East] }
`;
  const registry = composeRegistry([...coreProviders, deliveryProvider]);
  const res = await new MetaDataLoader({ registry, strict: true }).load([new InMemoryStringSource(yaml, { id: "meta.yaml", format: "yaml" })]);
  expect(res.errors).toEqual([]);

  const dir = mkdtempSync(join(process.env.DEV_SCRATCH ?? tmpdir(), "mo-compose-sqlite-"));
  try {
    const file = join(dir, "settings.json");
    writeFileSync(
      file,
      JSON.stringify({
        platforms: { docker: { emitter: "compose" } },
        targets: { box: { platform: "docker", country: "US" } },
        placement: [{ location: "US.East", target: "box" }],
        resourceDefaults: { docker: { rdb: { product: "sqlite" } } },
        secrets: { stores: { vault: { product: "openbao" } }, generated: { docker: "vault" } },
        environments: { Production: { apps: { "acme::Shop.api": { tag: "1.0.0" } } } },
      }),
    );
    const settings = await loadSettingsFile(file);
    const files = new Map(composeTree(res.root, settings, "ab".repeat(32)).map((f) => [f.path, f.content] as const));
    const compose = files.get("deploy/docker/production/shop/box/compose.yaml")!;
    expect(compose).toContain('DB_NAME: "shop_db"');
    expect(compose).not.toContain("DB_HOST");
    expect(compose).not.toContain("DB_PORT");
    expect(compose).not.toContain("DB_USERNAME");
    expect(compose).not.toContain("DB_PASSWORD");
    const readme = files.get("deploy/docker/production/shop/box/README.md")!;
    expect(readme).not.toContain("DB_PASSWORD");
    expect(readme).not.toContain("DB_HOST");
    expect(readme).not.toContain("SHOP_API_DB_PASSWORD");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
