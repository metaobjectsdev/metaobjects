import { describe, expect, test } from "bun:test";
import { InMemoryStringSource, MetaDataLoader, TYPE_APP, TYPE_SYSTEM, composeRegistry, coreProviders, isMetaObject } from "@metaobjectsdev/metadata";
import {
  ConfigModelError,
  appSettingsGroups,
  configProvider,
  deriveEnvName,
  misplacedSettingAttrs,
  readAppSettings,
  readSettings,
  settingEnvName,
  validateSettingValue,
  validateSettingsGroup,
} from "../src/index.js";
import { MODEL, loadModel } from "./model.js";

function withSettings(children: unknown[]): unknown {
  return { "metadata.root": { package: "acme::app", children } };
}

async function objects(model: unknown = MODEL) {
  const root = await loadModel(model);
  return root.children().filter(isMetaObject);
}

describe("readSettings", () => {
  test("derives names, reads types, defaults and flags", async () => {
    const groups = readSettings(await objects());
    expect(groups.map((g) => g.name)).toEqual(["Database", "LlmProvider", "Build"]);
    const db = groups[0]!;
    expect(db.description).toBe("The primary database.");
    expect(db.settings).toEqual([
      { envName: "DATABASE_URL", setting: "acme::app::Database.url", type: "string", required: true, secret: true, phase: "runtime", description: "Connection URL." },
      { envName: "DATABASE_USERNAME", setting: "acme::app::Database.username", type: "string", required: true, secret: false, phase: "runtime" },
      { envName: "DB_POOL_SIZE", setting: "acme::app::Database.poolSize", type: "int", required: false, secret: false, phase: "runtime", default: "10" },
    ]);
    expect(groups[1]!.settings.map((s) => [s.envName, s.default])).toEqual([
      ["LLM_PROVIDER_API_KEY", undefined],
      ["LLM_PROVIDER_MODEL", "a model name"],
      ["LLM_PROVIDER_TRACE", "false"],
    ]);
    expect(groups[2]!.settings[0]!.phase).toBe("build");
  });

  test("names every problem a loader cannot see, together", async () => {
    const model = withSettings([
      { "object.settings": { name: "Database", children: [
        { "field.string": { name: "url", "@secret": true, "@default": "postgres://x" } },
        { "field.string": { name: "host", "@envName": "db-host" } },
        { "field.string": { name: "tags", "isArray": true } },
      ] } },
      { "object.settings": { name: "Db", children: [{ "field.string": { name: "x", "@envName": "DATABASE_URL" } }] } },
    ]);
    let err: unknown;
    try {
      readSettings(await objects(model));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ConfigModelError);
    const problems = (err as ConfigModelError).problems.join("\n");
    expect(problems).toContain("acme::app::Database.url: a @secret setting may not declare @default");
    expect(problems).toContain('acme::app::Database.host: @envName "db-host" is not an environment variable name');
    expect(problems).toContain("acme::app::Database.tags: a setting holds one value");
    expect(problems).toContain("acme::app::Db.x: environment variable DATABASE_URL is also acme::app::Database.url");
  });

  test("refuses a derived name that is no variable, a non-scalar field, and invalid settings on an abstract base", async () => {
    const model = withSettings([
      { "object.settings": { name: "Database", children: [{ "field.string": { name: "pool-size" } }] } },
      { "object.value": { name: "Nested", children: [{ "field.object": { name: "inner", "@objectRef": "acme::app::Nested" } }] } },
      { "object.settings": { name: "Api", extends: "Nested" } },
      { "object.settings": { name: "Base", abstract: true, children: [
        { "field.string": { name: "key", "@secret": true, "@default": "x", "@envName": "not-valid" } },
      ] } },
    ]);
    let err: unknown;
    try {
      readSettings(await objects(model));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ConfigModelError);
    const problems = (err as ConfigModelError).problems.join("\n");
    expect(problems).toContain('acme::app::Database.pool-size: the derived environment variable name "DATABASE_POOL-SIZE" is not valid');
    expect(problems).toContain("set @envName");
    expect(problems).toContain("acme::app::Api.inner: a setting is a scalar; field.object is not one of");
    expect(problems).toContain("acme::app::Base.key: a @secret setting may not declare @default");
    expect(problems).toContain('acme::app::Base.key: @envName "not-valid" is not an environment variable name');
  });

  test("an abstract group is read only through the groups that extend it", async () => {
    const groups = readSettings(await objects(withSettings([
      { "object.settings": { name: "Base", abstract: true, children: [{ "field.string": { name: "host" } }] } },
      { "object.settings": { name: "Db", extends: "Base", children: [{ "field.int": { name: "port" } }] } },
    ])));
    expect(groups.map((g) => g.name)).toEqual(["Db"]);
    expect(groups[0]!.settings.map((s) => s.envName).sort()).toEqual(["DB_HOST", "DB_PORT"]);
  });

  test("names setting attributes put on a field of something other than settings (and accepts @secret anywhere)", async () => {
    const found = misplacedSettingAttrs(await objects(withSettings([
      { "object.value": { name: "Token", children: [{ "field.string": { name: "value", "@secret": true, "@envName": "TOKEN" } }] } },
      { "object.value": { name: "Cred", children: [{ "field.string": { name: "hash", "@secret": true } }] } },
      { "object.settings": { name: "Ok", children: [{ "field.string": { name: "x", "@secret": true } }] } },
    ])));
    expect(found).toEqual(["acme::app::Token.value: @envName only mean something on a field of an object.settings; here nothing reads them"]);
  });

  test("derives upper snake case through acronyms and digits", () => {
    expect(deriveEnvName("Database", "poolSize")).toBe("DATABASE_POOL_SIZE");
    expect(deriveEnvName("OAuth2", "clientID")).toBe("O_AUTH2_CLIENT_ID");
    expect(deriveEnvName("S3", "bucketName")).toBe("S3_BUCKET_NAME");
  });
});

// vault.infisical and scope.env were retired in 1.4.0 with their last reader, the cloudflare
// emitter: where keys are kept is secrets.stores in the settings file.
describe("the retired vault vocabulary", () => {
  test("a vault is refused, and the error names secrets.stores", async () => {
    let caught: unknown;
    try {
      await loadModel(withSettings([
        { "vault.infisical": { name: "keys", children: [{ "scope.env": { name: "dev", "@project": "acme-app" } }] } },
      ]));
    } catch (e) {
      caught = e;
    }
    expect(String(caught)).toContain("vault.infisical");
    expect(String(caught)).toContain("Use secrets.stores in .metaobjects/settings.json");
    expect(String(caught)).toContain("Migration: packs/cloudflare/CHANGELOG.md");
  });
});

describe("app @settings typed link and value validation", () => {
  async function loadStrict(children: unknown[]) {
    const registry = composeRegistry([...coreProviders, configProvider]);
    return new MetaDataLoader({ registry, strict: true }).load([
      new InMemoryStringSource(JSON.stringify(withSettings(children)), { id: "meta.app.json", format: "json" }),
    ]);
  }

  test("app @settings resolves concrete groups and concrete children of an abstract group, and derives env names once", async () => {
    const res = await loadStrict([
      { "organization.company": { name: "Acme" } },
      { "object.settings": { name: "Base", abstract: true, children: [{ "field.string": { name: "tenantId", "@required": true } }] } },
      {
        "object.settings": {
          name: "Shop",
          extends: "Base",
          children: [
            { "field.int": { name: "pageSize", "@default": 25 } },
            { "field.string": { name: "apiKey", "@required": true, "@secret": true, "@envName": "SHOP_SECRET" } },
          ],
        },
      },
      {
        "system.software": {
          name: "Store",
          "@owner": "Acme",
          children: [{ "app.service": { name: "api", "@settings": ["Shop", "Shop"] } }],
        },
      },
    ]);
    expect(res.errors).toEqual([]);
    const system = res.root.children().find((c) => c.type === TYPE_SYSTEM)!;
    const app = system.children().find((c) => c.type === TYPE_APP)!;
    const groups = appSettingsGroups(app);
    expect(groups.map((g) => g.resolutionKey())).toEqual(["acme::app::Shop"]);
    const settings = readAppSettings(app);
    expect(settings.map((s) => [s.envName, s.setting, s.required, s.secret, s.default])).toEqual([
      ["SHOP_TENANT_ID", "acme::app::Shop.tenantId", true, false, undefined],
      ["SHOP_PAGE_SIZE", "acme::app::Shop.pageSize", false, false, "25"],
      ["SHOP_SECRET", "acme::app::Shop.apiKey", true, true, undefined],
    ]);
    expect(settingEnvName(groups[0]!, settings[0]!.field)).toBe("SHOP_TENANT_ID");
    expect(settingEnvName(groups[0]!, settings[2]!.field)).toBe("SHOP_SECRET");
  });

  test("a misspelled group, a non-settings object, and an abstract group are all refused at load", async () => {
    const misspelled = await loadStrict([
      { "organization.company": { name: "Acme" } },
      { "object.settings": { name: "Shop", children: [{ "field.string": { name: "tenantId" } }] } },
      { "system.software": { name: "Store", "@owner": "Acme", children: [{ "app.service": { name: "api", "@settings": ["Shpo"] } }] } },
    ]);
    expect(misspelled.errors.map((e) => (e as { code?: string }).code)).toEqual(["ERR_REF_UNRESOLVED"]);

    const wrongKind = await loadStrict([
      { "organization.company": { name: "Acme" } },
      { "object.value": { name: "Payload", children: [{ "field.string": { name: "id" } }] } },
      { "system.software": { name: "Store", "@owner": "Acme", children: [{ "app.service": { name: "api", "@settings": ["Payload"] } }] } },
    ]);
    expect(wrongKind.errors.map((e) => (e as { code?: string }).code)).toEqual(["ERR_REF_WRONG_KIND"]);

    const abstractGroup = await loadStrict([
      { "organization.company": { name: "Acme" } },
      { "object.settings": { name: "Base", abstract: true, children: [{ "field.string": { name: "tenantId" } }] } },
      { "system.software": { name: "Store", "@owner": "Acme", children: [{ "app.service": { name: "api", "@settings": ["Base"] } }] } },
    ]);
    expect(abstractGroup.errors.map((e) => (e as { code?: string }).code)).toEqual(["ERR_REF_WRONG_KIND"]);
    expect(abstractGroup.errors[0]!.message).toContain("abstract object.settings");
  });

  test("validateSettingValue checks scalar field subtypes, format attributes, and field validators", async () => {
    const root = await loadModel(
      withSettings([
        {
          "object.settings": {
            name: "All",
            children: [
              { "field.string": { name: "slug", "@required": true, children: [{ "validator.length": { name: "len", "@min": 2, "@max": 10 } }, { "validator.regex": { name: "pat", "@pattern": "^[a-z-]+$" } }] } },
              { "field.string": { name: "email", "@stringFormat": "email" } },
              { "field.string": { name: "host", "@stringFormat": "hostname" } },
              { "field.int": { name: "port", children: [{ "validator.numeric": { name: "range", "@min": 1, "@max": 65535 } }] } },
              { "field.boolean": { name: "enabled" } },
              { "field.enum": { name: "mode", "@values": ["live", "sandbox"] } },
              { "field.date": { name: "cutoff" } },
              { "field.time": { name: "window" } },
              { "field.timestamp": { name: "since" } },
              { "field.uuid": { name: "id" } },
              { "field.uri": { name: "endpoint" } },
              { "field.inet": { name: "bind" } },
              { "field.duration": { name: "ttl" } },
            ],
          },
        },
      ]),
    );
    const group = root.children().filter(isMetaObject).find((o) => o.name === "All")!;
    const field = (name: string) => group.fields().find((f) => f.name === name)!;

    expect(validateSettingValue(field("slug"), "prod-eu")).toEqual([]);
    expect(validateSettingValue(field("slug"), "X").length).toBeGreaterThanOrEqual(2);
    expect(validateSettingValue(field("slug"), "")).not.toEqual([]);
    expect(validateSettingValue(field("slug"), 42)).not.toEqual([]);

    expect(validateSettingValue(field("email"), "ops@example.com")).toEqual([]);
    expect(validateSettingValue(field("email"), "not-an-email")).not.toEqual([]);
    expect(validateSettingValue(field("host"), "api.example.com")).toEqual([]);
    expect(validateSettingValue(field("host"), "bad host!")).not.toEqual([]);

    expect(validateSettingValue(field("port"), 8080)).toEqual([]);
    expect(validateSettingValue(field("port"), 0)).not.toEqual([]);
    expect(validateSettingValue(field("port"), 3.14)).not.toEqual([]);
    expect(validateSettingValue(field("port"), "8080")).not.toEqual([]);

    expect(validateSettingValue(field("enabled"), true)).toEqual([]);
    expect(validateSettingValue(field("enabled"), "true")).not.toEqual([]);

    expect(validateSettingValue(field("mode"), "live")).toEqual([]);
    expect(validateSettingValue(field("mode"), "staging")).not.toEqual([]);

    expect(validateSettingValue(field("cutoff"), "2026-02-28")).toEqual([]);
    expect(validateSettingValue(field("cutoff"), "2026-02-30")).not.toEqual([]);
    expect(validateSettingValue(field("window"), "09:30:00")).toEqual([]);
    expect(validateSettingValue(field("window"), "25:00")).not.toEqual([]);
    expect(validateSettingValue(field("since"), "2026-12-25T10:00:00Z")).toEqual([]);
    expect(validateSettingValue(field("since"), "not-a-timestamp")).not.toEqual([]);
    expect(validateSettingValue(field("id"), "123e4567-e89b-12d3-a456-426614174000")).toEqual([]);
    expect(validateSettingValue(field("id"), "not-a-uuid")).not.toEqual([]);
    expect(validateSettingValue(field("endpoint"), "https://api.example.com/v1")).toEqual([]);
    expect(validateSettingValue(field("endpoint"), "not a uri")).not.toEqual([]);
    expect(validateSettingValue(field("bind"), "127.0.0.1")).toEqual([]);
    expect(validateSettingValue(field("bind"), "999.999.999.999")).not.toEqual([]);
    expect(validateSettingValue(field("ttl"), "PT30S")).toEqual([]);
    expect(validateSettingValue(field("ttl"), "PT1.5S")).toEqual([]);
    expect(validateSettingValue(field("ttl"), "P1Y")).not.toEqual([]);
    expect(validateSettingValue(field("ttl"), "30s")).not.toEqual([]);
  });

  test("validateSettingsGroup checks cross-field validators on a settings group", async () => {
    const root = await loadModel(
      withSettings([
        {
          "object.settings": {
            name: "Pool",
            children: [
              { "field.int": { name: "minSize", "@default": 2 } },
              { "field.int": { name: "maxSize", "@default": 10 } },
              { "validator.comparison": { name: "bounds", "@left": "minSize", "@op": "lte", "@right": "maxSize" } },
            ],
          },
        },
      ]),
    );
    const group = root.children().filter(isMetaObject).find((o) => o.name === "Pool")!;
    expect(validateSettingsGroup(group, new Map([["minSize", 2], ["maxSize", 10]]))).toEqual([]);
    expect(validateSettingsGroup(group, new Map([["minSize", 20], ["maxSize", 10]]))).toHaveLength(1);
  });

  test("validateSettingsGroup compares decimal strings by value, not by text", async () => {
    const root = await loadModel(
      withSettings([
        {
          "object.settings": {
            name: "Rate",
            children: [
              { "field.decimal": { name: "minRate", "@precision": 6, "@scale": 2 } },
              { "field.decimal": { name: "maxRate", "@precision": 6, "@scale": 2 } },
              { "validator.comparison": { name: "bounds", "@left": "minRate", "@op": "lte", "@right": "maxRate" } },
            ],
          },
        },
      ]),
    );
    const group = root.children().filter(isMetaObject).find((o) => o.name === "Rate")!;
    expect(validateSettingsGroup(group, new Map([["minRate", "2.5"], ["maxRate", "10.5"]]))).toEqual([]);
    expect(validateSettingsGroup(group, new Map([["minRate", "10.5"], ["maxRate", "2.5"]]))).toHaveLength(1);
  });

  test("validateSettingsGroup compares durations as spans in comparison and equals checks", async () => {
    const root = await loadModel(
      withSettings([
        {
          "object.settings": {
            name: "Timing",
            children: [
              { "field.duration": { name: "minWait" } },
              { "field.duration": { name: "maxWait" } },
              { "field.string": { name: "note" } },
              { "field.string": { name: "strictNote" } },
              { "validator.comparison": { name: "bounds", "@left": "minWait", "@op": "lte", "@right": "maxWait" } },
              { "validator.requiredWhen": { name: "needNote", "@field": "note", "@when": "minWait", "@equals": "PT1M" } },
              { "validator.presentIff": { name: "iffNote", "@field": "strictNote", "@when": "maxWait", "@equals": "PT1M" } },
            ],
          },
        },
      ]),
    );
    const group = root.children().filter(isMetaObject).find((o) => o.name === "Timing")!;

    // PT10M > PT9M (lexicographic order gets this backwards: "PT10M" < "PT9M").
    expect(validateSettingsGroup(group, new Map([["minWait", "PT10M"], ["maxWait", "PT9M"]]))).toHaveLength(1);
    // PT90S <= P1D (lexicographic order gets this backwards: "PT90S" > "P1D").
    expect(validateSettingsGroup(group, new Map([["minWait", "PT90S"], ["maxWait", "P1D"]]))).toEqual([]);
    // PT60S equals PT1M in requiredWhen and presentIff.
    expect(validateSettingsGroup(group, new Map([["minWait", "PT60S"], ["maxWait", "PT60S"]]))).toHaveLength(2);
    expect(
      validateSettingsGroup(group, new Map([["minWait", "PT60S"], ["maxWait", "PT60S"], ["note", "ok"], ["strictNote", "ok"]])),
    ).toEqual([]);
    // When maxWait is PT2M (!= PT1M), strictNote must not be set.
    expect(validateSettingsGroup(group, new Map([["minWait", "PT30S"], ["maxWait", "PT2M"], ["strictNote", "bad"]]))).toHaveLength(1);
  });

  test("validateSettingsGroup does not report unprovable errors when fields have unknown presence", async () => {
    const root = await loadModel(
      withSettings([
        {
          "object.settings": {
            name: "Provider",
            children: [
              { "field.string": { name: "provider" } },
              { "field.string": { name: "apiKey", "@secret": true } },
              { "field.string": { name: "backupKey", "@secret": true } },
              { "field.string": { name: "plainA" } },
              { "field.string": { name: "plainB" } },
              { "validator.presentIff": { name: "keyForMaps", "@field": "apiKey", "@when": "provider", "@equals": "maps" } },
              { "validator.exactlyOne": { name: "oneAuth", "@fields": ["apiKey", "backupKey", "plainA", "plainB"] } },
            ],
          },
        },
      ]),
    );
    const group = root.children().filter(isMetaObject).find((o) => o.name === "Provider")!;
    const unknown = new Set(["apiKey", "backupKey"]);

    // Secret might be unset when provider=none, and one of the secrets might be set for exactlyOne.
    expect(validateSettingsGroup(group, new Map([["provider", "none"]]), new Set(), unknown)).toEqual([]);
    // Secret might be set when provider=maps.
    expect(validateSettingsGroup(group, new Map([["provider", "maps"]]), new Set(), unknown)).toEqual([]);
    // One plain field set alongside unknown secrets: secrets could both be unset -> count=1 possible.
    expect(validateSettingsGroup(group, new Map([["provider", "none"], ["plainA", "tok"]]), new Set(), unknown)).toEqual([]);
    // Two plain fields set alongside unknown secrets: provably >= 2 -> violation reported!
    expect(
      validateSettingsGroup(group, new Map([["provider", "none"], ["plainA", "a"], ["plainB", "b"]]), new Set(), unknown),
    ).toHaveLength(1);
  });
});
