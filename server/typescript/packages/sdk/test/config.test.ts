import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigSchema, DEFAULT_CONFIG, apiGuardFromConfig, apiRowCheckFromConfig, apiPaginationFromConfig, apiUnknownFieldsFromConfig, loadConfig, rulesSettingsFromConfig, saveConfig, setConfigWarningSink, type Config } from "../src/config.js";

let metaRoot: string;
beforeEach(() => {
  metaRoot = mkdtempSync(join(tmpdir(), "metaobjects-config-"));
  mkdirSync(metaRoot, { recursive: true });
});
afterEach(() => {
  rmSync(metaRoot, { recursive: true, force: true });
});

describe("ConfigSchema", () => {
  test("accepts defaults", () => {
    const parsed = ConfigSchema.parse({ schema_version: 1 });
    expect(parsed.pending_in_git).toBe(true);
    expect(parsed.confidence_thresholds.pending_promote).toBe(0.8);
    expect(parsed.sources).toEqual([]);
  });
  test("accepts a path source", () => {
    const parsed = ConfigSchema.parse({
      schema_version: 1,
      sources: [{ path: "../shared/.meta" }],
    });
    expect(parsed.sources).toHaveLength(1);
  });
  test("accepts a package source", () => {
    const parsed = ConfigSchema.parse({
      schema_version: 1,
      sources: [{ package: "@acme/entities" }],
    });
    expect(parsed.sources).toHaveLength(1);
  });
  test("rejects invalid threshold", () => {
    expect(
      ConfigSchema.safeParse({
        schema_version: 1,
        confidence_thresholds: { pending_promote: 5 },
      }).success,
    ).toBe(false);
  });
});

describe("DEFAULT_CONFIG", () => {
  test("is a valid ConfigSchema", () => {
    expect(ConfigSchema.safeParse(DEFAULT_CONFIG).success).toBe(true);
  });
});

describe("loadConfig — an invalid config says what is wrong, in words", () => {
  // An adopter estate wrote `"sources": ["model"]` and got a raw Zod union dump: three
  // copies of one issue, no file name, and no hint of the accepted `{"path": ...}` form.
  test("a bare-string source names the file, the entry, and the shape that works", async () => {
    await Bun.write(join(metaRoot, "config.json"), JSON.stringify({ schema_version: 1, sources: ["model"] }));
    const err = await loadConfig(metaRoot).then(() => undefined, (e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    const msg = err!.message;
    expect(msg).toContain("config.json");
    expect(msg).toContain("sources[0]");
    expect(msg).toContain('{ "path": "model" }');
    expect(msg).not.toContain("unionErrors");
    expect(msg.split("sources[0]").length - 1).toBe(1);
  });

  test("a missing schema_version is one plain line", async () => {
    await Bun.write(join(metaRoot, "config.json"), JSON.stringify({ sources: [] }));
    const err = await loadConfig(metaRoot).then(() => undefined, (e: unknown) => e as Error);
    expect(err!.message).toContain("schema_version");
    expect(err!.message).not.toContain('"code"');
  });
});

describe("loadConfig — forward-tolerant at the top level (a newer MetaObjects may have written the key)", () => {
  async function load(doc: unknown): Promise<{ result?: Config; error?: Error; warnings: string[] }> {
    const warnings: string[] = [];
    const prev = setConfigWarningSink((m) => warnings.push(m));
    try {
      await Bun.write(join(metaRoot, "config.json"), JSON.stringify(doc));
      return { result: await loadConfig(metaRoot), warnings };
    } catch (e) {
      return { error: e as Error, warnings };
    } finally {
      setConfigWarningSink(prev);
    }
  }

  test("an unknown top-level key warns, naming it and saying a newer MetaObjects may have written it", async () => {
    const r = await load({ schema_version: 1, fromTheFuture: { x: 1 }, migrate: { dialect: "sqlite" } });
    expect(r.error).toBeUndefined();
    expect(r.result!.migrate?.dialect).toBe("sqlite");
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain('"fromTheFuture"');
    expect(r.warnings[0]).toContain("newer MetaObjects");
    expect((r.result as Record<string, unknown>).fromTheFuture).toBeUndefined();
  });

  test("a type error on a KNOWN key stays fatal", async () => {
    const r = await load({ schema_version: 1, pending_in_git: "yes", fromTheFuture: 1 });
    expect(r.error?.message).toContain("pending_in_git");
  });

  test("a typo INSIDE a known block stays fatal", async () => {
    const r = await load({ schema_version: 1, migrate: { d1: { bindingg: "DB" } } });
    expect(r.error).toBeDefined();
  });

  test("the schema itself is still strict, so saveConfig never writes an unknown key", () => {
    expect(() => ConfigSchema.parse({ schema_version: 1, foo: 1 })).toThrow();
  });
});

describe("loadConfig / saveConfig", () => {
  test("round-trips defaults", async () => {
    await saveConfig(metaRoot, DEFAULT_CONFIG);
    const loaded = await loadConfig(metaRoot);
    expect(loaded).toEqual(DEFAULT_CONFIG);
  });
});

describe("ConfigSchema — migrate block", () => {
  test("accepts a config with full migrate block", () => {
    const parsed = ConfigSchema.parse({
      schema_version: 1,
      migrate: {
        outDir: "./.meta/migrations",
        databaseUrl: "file:./local.db",
        dialect: "sqlite",
        onAmbiguous: "abort",
        allow: ["drop-column", "drop-table"],
      },
    });
    expect(parsed.migrate?.dialect).toBe("sqlite");
    expect(parsed.migrate?.allow).toEqual(["drop-column", "drop-table"]);
  });

  test("rejects invalid migrate.onAmbiguous", () => {
    expect(
      ConfigSchema.safeParse({
        schema_version: 1,
        migrate: { onAmbiguous: "guess" },
      }).success,
    ).toBe(false);
  });

  test("rejects invalid migrate.allow token", () => {
    expect(
      ConfigSchema.safeParse({
        schema_version: 1,
        migrate: { allow: ["drop-column", "burn-everything"] },
      }).success,
    ).toBe(false);
  });

  test("partial migrate block accepted", () => {
    const parsed = ConfigSchema.parse({
      schema_version: 1,
      migrate: { databaseUrl: "postgres://localhost/db" },
    });
    expect(parsed.migrate?.databaseUrl).toBe("postgres://localhost/db");
  });
});

describe("ConfigSchema — phase-1 source resolution", () => {
  test("accepts a path source", () => {
    const p = ConfigSchema.parse({ schema_version: 1, sources: [{ path: "../model" }] });
    expect(p.sources).toEqual([{ path: "../model" }]);
  });
  test("accepts resource and package source kinds", () => {
    const p = ConfigSchema.parse({
      schema_version: 1,
      sources: [{ resource: "acme/model" }, { package: "@acme/model" }],
    });
    expect(p.sources).toHaveLength(2);
  });
  test("rejects an unknown source kind", () => {
    expect(() => ConfigSchema.parse({ schema_version: 1, sources: [{ nope: "x" }] })).toThrow();
  });
  test("rejects a source with an unrecognized extra key (fail-closed, not stripped)", () => {
    // A typo'd sibling key must not silently vanish and leave a
    // valid-looking single-key source behind — .strict() on every
    // SourceSpecSchema arm means an unknown key is a hard parse error,
    // matching this project's fail-closed posture elsewhere (ADR-0023).
    expect(() =>
      ConfigSchema.parse({ schema_version: 1, sources: [{ path: "model", pathh: "typo" }] }),
    ).toThrow();
  });
  test("accepts a scope block", () => {
    const p = ConfigSchema.parse({
      schema_version: 1,
      scope: { include: ["acme::**"], exclude: ["acme::internal::**"] },
    });
    expect(p.scope?.include).toEqual(["acme::**"]);
  });
  test("scope defaults to undefined (match everything)", () => {
    expect(ConfigSchema.parse({ schema_version: 1 }).scope).toBeUndefined();
  });
  test("accepts migrate.scope", () => {
    const p = ConfigSchema.parse({
      schema_version: 1,
      migrate: { scope: ["acme::platform::**"] },
    });
    expect(p.migrate?.scope).toEqual(["acme::platform::**"]);
  });
  test("rejects a typo'd key inside `migrate` — a stripped `scopee` silently means UNSCOPED", () => {
    // The nested blocks were `.partial()` under zod's default strip policy, so
    // `{ migrate: { scopee: [...], dialect: "postgres" } }` parsed to
    // `{ dialect: "postgres" }` — the typo vanished and the run governed the whole
    // database. That is the `migrate.scope`-matched-nothing hazard through a
    // second door, and the exact fail-open `.strict()` exists to prevent.
    expect(() =>
      ConfigSchema.parse({
        schema_version: 1,
        migrate: { scopee: ["acme::platform::**"], dialect: "postgres" },
      }),
    ).toThrow();
  });
  test("rejects a typo'd key inside `migrate.d1`", () => {
    expect(() =>
      ConfigSchema.parse({ schema_version: 1, migrate: { d1: { bindingg: "DB" } } }),
    ).toThrow();
  });
  test("rejects a genuinely unknown TOP-LEVEL key — TypeScript's half of a ruled asymmetry", () => {
    // Java, C# and Python model only `schema_version` + `sources`, so they resolve
    // this config successfully, ignoring `foo`. That divergence is INTENDED and is
    // ruled in fixtures/source-resolution-conformance/README.md: TypeScript owns
    // this file and is the only port that knows its whole vocabulary, so it is the
    // only one that can tell a typo from a key a sibling owns. A partial reader
    // could only imitate strictness by embedding TS's key list, and would then
    // reject a config a newer `meta` had just written.
    //
    // Deliberately kept OFF the shared corpus: a shared case asserts one outcome,
    // and the correct outcome here differs by port. This is TS's half; the tolerant
    // half is pinned in each of the other three ports.
    expect(() => ConfigSchema.parse({ schema_version: 1, foo: 1 })).toThrow();
  });
  test("an existing config with no new keys still parses (back-compat)", () => {
    const p = ConfigSchema.parse({
      schema_version: 1, pending_in_git: true,
      confidence_thresholds: { pending_promote: 0.8, drift_warn: 0.7 },
      sources: [], extract: {},
    });
    expect(p.sources).toEqual([]);
    expect(p.scope).toBeUndefined();
  });
});

describe("ConfigSchema — dependencies (FR-023)", () => {
  test("dependencies: a valid spec parses with no mode", () => {
    const cfg = ConfigSchema.parse({ schema_version: 1, dependencies: [{ name: "acme-common", path: "../lib/metaobjects" }] });
    expect(cfg.dependencies).toEqual([{ name: "acme-common", path: "../lib/metaobjects" }]);
  });
  test("dependencies: npm and python accept dir; path does not", () => {
    expect(() => ConfigSchema.parse({ schema_version: 1, dependencies: [{ name: "a", npm: "@acme/model", dir: "metaobjects" }] })).not.toThrow();
    expect(() => ConfigSchema.parse({ schema_version: 1, dependencies: [{ name: "a", python: "acme_model", dir: "metaobjects" }] })).not.toThrow();
    expect(() => ConfigSchema.parse({ schema_version: 1, dependencies: [{ name: "a", path: "x", dir: "y" }] })).toThrow();
  });
  test("dependencies: two transports, no transport, a bad name, a mode key, a duplicate name, an unknown key are all refused", () => {
    for (const bad of [
      [{ name: "a", path: "x", npm: "y" }], [{ name: "a" }], [{ name: "Bad Name", path: "x" }],
      [{ name: "a", path: "x", mode: "shared" }], [{ name: "a", path: "x", mode: "reference" }],
      [{ name: "a", path: "x" }, { name: "a", npm: "y" }], [{ name: "a", path: "x", pathh: "typo" }],
    ]) expect(() => ConfigSchema.parse({ schema_version: 1, dependencies: bad })).toThrow();
  });
  test("dependencies: absent means []", () => { expect(ConfigSchema.parse({ schema_version: 1 }).dependencies).toEqual([]); });
});

describe("csharp.namespace (the C# port's flat namespace)", () => {
  test("is a known, validated key beside outDir", () => {
    const ok = ConfigSchema.safeParse({ schema_version: 1, csharp: { outDir: "Generated", namespace: "Acme.Blog" } });
    expect(ok.success).toBe(true);
    expect(ConfigSchema.safeParse({ schema_version: 1, csharp: { namespace: "" } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ schema_version: 1, csharp: { Namespace: "Acme" } }).success).toBe(false);
  });
});

describe("csharp.outDir (the C# port's generated-code directory)", () => {
  test("is a known, validated key", () => {
    const ok = ConfigSchema.safeParse({ schema_version: 1, csharp: { outDir: "src/Generated" } });
    expect(ok.success).toBe(true);
    expect(ConfigSchema.safeParse({ schema_version: 1, csharp: { outdir: "x" } }).success).toBe(false);
    expect(ConfigSchema.safeParse({ schema_version: 1, csharp: { outDir: "" } }).success).toBe(false);
  });
});

describe("csharp.providers (read by the C# port only)", () => {
  test("a config carrying provider assemblies validates", () => {
    const ok = ConfigSchema.safeParse({
      schema_version: 1,
      csharp: { providers: [{ assembly: "bin/Debug/net8.0/Acme.Vocabulary.dll", type: "Acme.Vocabulary.AcmeProvider" }] },
    });
    expect(ok.success).toBe(true);
  });
  test("rejects an empty field, a missing field, and an unknown key", () => {
    const bad = (p: unknown) => ConfigSchema.safeParse({ schema_version: 1, csharp: { providers: p } }).success;
    expect(bad([{ assembly: "", type: "A.B" }])).toBe(false);
    expect(bad([{ assembly: "a.dll" }])).toBe(false);
    expect(bad([{ assembly: "a.dll", type: "A.B", extra: 1 }])).toBe(false);
  });
});

describe("ConfigSchema — rules and verify blocks (ADR-0066)", () => {
  test("absent keys take the defaults, which behave as before the blocks existed", () => {
    expect(rulesSettingsFromConfig(ConfigSchema.parse({ schema_version: 1 }))).toEqual({
      permissionNames: "derive", lifecycleCreate: "initial", lifecycleCommands: "unclaimed", lifecycleUnreachable: "warn",
      requirementsMissing: "warn",
      requirementsVerified: "warn",
      requirementsLevels: "optional",
      requirementsLevelOne: undefined,
      requirementsAnswered: [],
    });
  });

  test("every key is read", () => {
    const cfg = ConfigSchema.parse({
      schema_version: 1,
      rules: { permissions: { names: "require" }, lifecycle: { create: "any", commands: "none" } },
      verify: { handEdits: "fail", lifecycle: { unreachable: "error" }, requirements: { missing: "off", verified: "required", levels: "required", levelOne: 0, answered: ["shared::requirements"] } },
    });
    expect(rulesSettingsFromConfig(cfg)).toEqual({
      permissionNames: "require", lifecycleCreate: "any", lifecycleCommands: "none", lifecycleUnreachable: "error",
      requirementsMissing: "off",
      requirementsVerified: "required",
      requirementsLevels: "required",
      requirementsLevelOne: 0,
      requirementsAnswered: ["shared::requirements"],
    });
  });

  test.each([
    ["levels", "yes"], ["levels", true],
    ["levelOne", -1], ["levelOne", 1.5], ["levelOne", "1"],
    ["answered", [""]], ["answered", "shared::requirements"],
  ])("verify.requirements.%s refuses %p and names the key", (key, value) => {
    const parsed = ConfigSchema.safeParse({ schema_version: 1, verify: { requirements: { [key]: value } } });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((i) => i.path.slice(0, 3).join("."))).toContain(`verify.requirements.${key}`);
  });

  test.each([
    [{ rules: { permission: { names: "advise" } } }],
    [{ rules: { lifecycle: { initial: "any" } } }],
    [{ rules: { permissions: { names: "strict" } } }],
    [{ rules: { lifecycle: { commands: true } } }],
    [{ rules: "advise" }],
    [{ verify: { lifecycle: { unreachable: "fail" } } }],
    [{ verify: { lifecycles: {} } }],
    [{ verify: { handEdits: "warn" } }],
    // The advisory never fails a build, so `error` is not a value it takes.
    [{ verify: { requirements: { missing: "error" } } }],
    [{ verify: { requirements: { absent: "off" } } }],
    [{ verify: { requirements: { verified: "error" } } }],
    [{ verify: { requirements: { verified: "off" } } }],
  ])("a mistake is refused, not defaulted: %j", (extra) => {
    expect(ConfigSchema.safeParse({ schema_version: 1, ...extra }).success).toBe(false);
  });
});

describe("api.pagination (the generated list routes' page size)", () => {
  const parse = (api: unknown) => ConfigSchema.safeParse({ schema_version: 1, api });
  const messages = (api: unknown) => {
    const r = parse(api);
    return r.success ? [] : r.error.issues.map((i) => i.message);
  };

  test("absent: no page size, so lists behave as they always have", () => {
    expect(DEFAULT_CONFIG.api).toBeUndefined();
    expect(apiPaginationFromConfig(DEFAULT_CONFIG)).toBeUndefined();
    expect(apiPaginationFromConfig(ConfigSchema.parse({ schema_version: 1, api: {} }))).toBeUndefined();
  });

  test("present: read as given", () => {
    const cfg = ConfigSchema.parse({ schema_version: 1, api: { pagination: { defaultLimit: 50, maxLimit: 1000 } } });
    expect(apiPaginationFromConfig(cfg)).toEqual({ defaultLimit: 50, maxLimit: 1000 });
  });

  test("a default above the cap is refused in words", () => {
    expect(messages({ pagination: { defaultLimit: 100, maxLimit: 10 } }))
      .toContain(`"api.pagination.defaultLimit" must not exceed "api.pagination.maxLimit"`);
  });

  test("a zero, negative or fractional size is refused", () => {
    expect(messages({ pagination: { defaultLimit: 0, maxLimit: 10 } }).join(" ")).toContain("defaultLimit");
    expect(messages({ pagination: { defaultLimit: 5, maxLimit: -1 } }).join(" ")).toContain("maxLimit");
    expect(messages({ pagination: { defaultLimit: 2.5, maxLimit: 10 } }).join(" ")).toContain("defaultLimit");
  });

  test("a half-declared block or an unknown key is refused, naming the expected keys", () => {
    expect(messages({ pagination: { defaultLimit: 5 } }).join(" ")).toContain("maxLimit");
    expect(messages({ pagination: { defaultLimit: 5, maxLimit: 10, max: 3 } }).join(" ")).toContain('unknown key "max"');
    expect(messages({ paging: {} }).join(" ")).toContain('"api" has an unknown key "paging"');
  });
});

describe("api.unknownFields (what a generated write does with an undeclared key)", () => {
  const messages = (api: unknown) => {
    const r = ConfigSchema.safeParse({ schema_version: 1, api });
    return r.success ? [] : r.error.issues.map((i) => i.message);
  };

  test("absent: undefined here, which the routes read as the default, reject", () => {
    expect(apiUnknownFieldsFromConfig(DEFAULT_CONFIG)).toBeUndefined();
  });

  test("reject and drop are read as given", () => {
    for (const mode of ["reject", "drop"] as const) {
      expect(apiUnknownFieldsFromConfig(ConfigSchema.parse({ schema_version: 1, api: { unknownFields: mode } }))).toBe(mode);
    }
  });

  test("any other value is refused, naming the two it may be", () => {
    expect(messages({ unknownFields: "ignore" })).toEqual([`"api.unknownFields" must be "reject" or "drop"`]);
  });

  test("an unknown api key names the keys the block takes", () => {
    expect(messages({ unknown: "drop" }).join(" ")).toContain(`(expected "pagination", "unknownFields", "guard" or "rowCheck")`);
  });
});

describe("api.guard (derived CRUD permission guard mode)", () => {
  const messages = (api: unknown) => {
    const r = ConfigSchema.safeParse({ schema_version: 1, api });
    return r.success ? [] : r.error.issues.map((i) => i.message);
  };

  test("absent: undefined here (open on upgrade, advised by verify)", () => {
    expect(apiGuardFromConfig(DEFAULT_CONFIG)).toBeUndefined();
  });

  test("required and open are read as given", () => {
    for (const mode of ["required", "open"] as const) {
      expect(apiGuardFromConfig(ConfigSchema.parse({ schema_version: 1, api: { guard: mode } }))).toBe(mode);
    }
  });

  test("any other value or non-string is refused, naming the two it may be", () => {
    expect(messages({ guard: "strict" })).toEqual([`"api.guard" must be "required" or "open"`]);
    expect(messages({ guard: true })).toEqual([`"api.guard" must be "required" or "open"`]);
  });
});

describe("api.rowCheck (the policy is asked again with the loaded row, ADR-0073)", () => {
  const messages = (api: unknown) => {
    const r = ConfigSchema.safeParse({ schema_version: 1, api });
    return r.success ? [] : r.error.issues.map((i) => i.message);
  };

  test("absent: undefined here (off)", () => {
    expect(apiRowCheckFromConfig(DEFAULT_CONFIG)).toBeUndefined();
  });

  test("on and off are read as given", () => {
    for (const mode of ["on", "off"] as const) {
      expect(apiRowCheckFromConfig(ConfigSchema.parse({ schema_version: 1, api: { guard: "required", rowCheck: mode } }))).toBe(mode);
    }
    expect(messages({ rowCheck: "off" })).toEqual([]);
  });

  test("any other value or non-string is refused, naming the two it may be", () => {
    expect(messages({ guard: "required", rowCheck: "strict" })).toEqual([`"api.rowCheck" must be "on" or "off"`]);
    expect(messages({ guard: "required", rowCheck: true })).toEqual([`"api.rowCheck" must be "on" or "off"`]);
  });

  test("on needs a required guard", () => {
    for (const api of [{ rowCheck: "on" }, { guard: "open", rowCheck: "on" }]) {
      expect(messages(api).join(" ")).toContain(`"api.rowCheck": "on" needs "api.guard": "required"`);
    }
  });
});
