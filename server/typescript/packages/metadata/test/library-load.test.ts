import { describe, test, expect } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  librarySources,
  knownLibraryPackages,
  knownLibraryTokens,
  libraryManifests,
  splitLayerToken,
} from "../src/library/library-sources.js";
import {
  canonicalSerialize, deriveM2MFields, InMemoryStringSource, MetaDataLoader,
  type MetaField, type MetaRoot,
} from "../src/index.js";

async function textOf(sources: readonly { read: () => Promise<string> }[]): Promise<string> {
  return (await Promise.all(sources.map((s) => s.read()))).join("\n");
}

describe("librarySources — layer selection (FR-043 Amendment 1)", () => {
  test("a bare library name resolves its CORE layer only", async () => {
    const sources = librarySources(["ai"]);
    const text = await textOf(sources);
    expect(text).toContain("LlmCallBase");
    // The core layer is SOURCELESS — that is the whole point of the split. A bare name
    // must not drag the db layer in, or opting into a design would propose tables.
    expect(text).not.toContain("table: llm_call");
  });

  test("a layer token adds that layer AND implies the core", async () => {
    const text = await textOf(librarySources(["ai/db"]));
    // The core comes too: a db layer is nothing but `overlay: true` redeclarations, and
    // an overlay whose target was never declared is ERR_OVERLAY_NO_TARGET. Implying the
    // core is the only coherent reading, not a convenience.
    expect(text).toContain("LlmCallBase");
    expect(text).toContain("table: llm_call");
  });

  test("naming both the core and a layer resolves each ref ONCE", async () => {
    const both = librarySources(["ai", "ai/db"]);
    const layerOnly = librarySources(["ai/db"]);
    expect(both.length).toBe(layerOnly.length);
  });

  test("the core is ordered BEFORE its layers, however the tokens are written", async () => {
    const sources = librarySources(["ai/db", "ai"]);
    const first = await sources[0]!.read();
    // ADR-0055 applies overlays in a deferred pass, so this is belt rather than brace —
    // but a base parsed after its overlay is the shape #160's retired partition existed
    // to work around, and there is no reason to reintroduce the ordering question.
    expect(first).toContain("LlmCallBase");
  });

  test("an unknown library, and an unknown LAYER of a known library, yield no sources", () => {
    expect(librarySources(["does-not-exist"]).length).toBe(0);
    expect(librarySources(["ai/does-not-exist"]).length).toBe(0);
  });

  test("splitLayerToken splits on the FIRST separator only", () => {
    expect(splitLayerToken("iam")).toEqual(["iam", ""]);
    expect(splitLayerToken("iam/db")).toEqual(["iam", "db"]);
    // Not a prefix match: a typo stays a typo rather than resolving to something.
    expect(splitLayerToken("iam/db/extra")).toEqual(["iam", "db/extra"]);
  });
});

describe("library manifests", () => {
  test("every shipped library has a manifest, and the names agree", () => {
    const manifests = libraryManifests();
    expect(knownLibraryPackages()).toEqual(Object.keys(manifests).sort());
    for (const [name, m] of Object.entries(manifests)) {
      // `name` is RESOLVED against the key, and both against the last package segment —
      // a manifest that names itself differently from its directory would resolve
      // layers under one name and packages under another.
      expect(m.name, `${name}.name`).toBe(name);
      for (const pkg of m.packages ?? []) {
        expect(pkg.split("::").pop(), `${name} package ${pkg}`).toBe(name);
      }
    }
  });

  test("every layer's refs are really embedded", async () => {
    for (const [name, m] of Object.entries(libraryManifests())) {
      for (const [layer, spec] of Object.entries(m.layers ?? {})) {
        const token = layer === "" ? name : `${name}/${layer}`;
        const sources = librarySources([token]);
        // A ref the manifest declares but the embed does not carry makes
        // `librarySources` throw; getting here at all is the assertion.
        expect(sources.length, `${token} resolves`).toBeGreaterThan(0);
        expect(spec.refs.length, `${token} declares refs`).toBeGreaterThan(0);
      }
    }
  });

  test("knownLibraryTokens lists every library AND every layer", () => {
    const tokens = knownLibraryTokens();
    // What a config error prints. Listing only library names would show an adopter who
    // typed `iam/database` nothing about the layer they meant.
    expect(tokens).toContain("ai");
    expect(tokens).toContain("ai/db");
    expect(tokens).toContain("iam");
    expect(tokens).toContain("iam/db");
    expect(tokens).toContain("iam/signin");
    expect(tokens).toContain("iam/signin-db");
    expect(tokens).toContain("timers");
    expect([...tokens].sort()).toEqual(tokens);
  });
});

describe("the CORE layer of every shipped library is INERT", () => {
  test("no core layer declares a source, in any library", async () => {
    // FR-043 §8 item 2b — the inertness promise, RESOLVED rather than trusted.
    //
    // A sourceless object generates nothing and migrates to nothing (migrate skips an
    // object with no writable source; codegen emits no route, queries, hooks, grid or
    // form for one, both citing #248). That is what makes `libraries: ["iam"]` add zero
    // tables. A single `source.rdb` slipped into a core layer breaks it SILENTLY — the
    // adopter's next `meta migrate` simply proposes a table.
    for (const name of knownLibraryPackages()) {
      const result = await new MetaDataLoader({ strict: true }).load(librarySources([name]));
      expect(result.errors, `${name} core loads clean`).toEqual([]);
      const sourced = result.root
        .objects()
        .filter((o) => o.children().some((c) => c.type === "source"))
        .map((o) => o.name);
      expect(sourced, `${name} core declares no source`).toEqual([]);
    }
  });

  test("...and the db layer is what adds them", async () => {
    // The inverse, so the test above cannot pass by the library shipping nothing at all.
    const result = await new MetaDataLoader({ strict: true }).load(librarySources(["iam/db"]));
    expect(result.errors).toEqual([]);
    const sourced = result.root
      .objects()
      .filter((o) => o.children().some((c) => c.type === "source"))
      .map((o) => o.name)
      .sort();
    expect(sourced).toEqual([
      "Group", "GroupMember", "GroupMemberRole", "GroupType",
      "Permission", "Role", "RolePermission", "User", "UserRole",
    ]);
  });
});

// ---------------------------------------------------------------------------
// App YAML: one concrete entity that extends the library-shipped abstract base.
// Needs identity.primary to avoid WARN_LEGACY (entity without primary identity).
// ---------------------------------------------------------------------------
const APP_YAML = [
  "metadata:",
  "  package: app::ops",
  "  children:",
  "    - object.entity:",
  "        name: ApiCall",
  "        extends: metaobjects::ai::LlmCallBase",
  "        children:",
  "          - source.rdb: { table: api_call, role: primary }",
  '          - identity.primary: { name: id, fields: ["spanId"] }',
].join("\n");

describe("loader libraries option", () => {
  test("app entity extends a library-shipped abstract base", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ai-libload-"));
    writeFileSync(join(dir, "meta.app.yaml"), APP_YAML);
    const result = await MetaDataLoader.fromDirectory(dir, { libraries: ["ai"] });
    rmSync(dir, { recursive: true, force: true });

    expect(result.errors).toEqual([]);
    const apiCall = result.root.objects().find((o) => o.name === "ApiCall");
    expect(apiCall).toBeDefined();
    expect(apiCall!.fields().some((f) => f.name === "llmRequest")).toBe(true);
  });

  test("without the libraries option, the same extends is unresolved", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ai-libload-no-"));
    writeFileSync(join(dir, "meta.app.yaml"), APP_YAML);
    const result = await MetaDataLoader.fromDirectory(dir);
    rmSync(dir, { recursive: true, force: true });
    expect(result.errors.some((e) => (e as { code?: string }).code === "ERR_UNRESOLVED_SUPER")).toBe(true);
  });
});

describe("iam: organisations, memberships and permission keys", () => {
  // An operation guarded by the very key the library's own prose gives as its example.
  const operation = (permission: string): string => [
    "metadata:",
    "  package: acme::purchasing",
    "  children:",
    "    - api.operational:",
    "        name: Purchasing",
    "        children:",
    `          - operation.command: { name: approve, permission: "${permission}" }`,
  ].join("\n");
  const load = (permission: string) =>
    new MetaDataLoader({ strict: true }).load([
      ...librarySources(["iam/db"]),
      new InMemoryStringSource(operation(permission), { id: "app.yaml", format: "yaml" }),
    ]);

  test("the permission key the library documents is a valid @permission", async () => {
    const { root } = await load("placeholder");
    const key = root.findObject("Permission")!.findField("key")!;
    const example = /such as `([^`]+)`/.exec(String(key.attr("description")))?.[1];
    expect(example).toBe("purchasing.approve");
    expect((await load(example!)).errors).toEqual([]);
    // The form the library used to document, so the pass above is not vacuous.
    expect((await load("purchasing:approve")).errors.length).toBeGreaterThan(0);
  });

  test("group and role keys are unique within an organisation; built-in roles by a partial key", async () => {
    const { root } = await load("purchasing.approve");
    const keys = (name: string) => root.findObject(name)!.secondaryIdentities()
      .map((i) => [i.name, i.fields, i.attr("where")]);
    expect(root.findObject("Group")!.findField("organisationId")!.attr("required")).toBe(true);
    expect(keys("Group")).toEqual([["uqGroupKey", ["organisationId", "key"], undefined]]);
    expect(root.findObject("Role")!.findField("organisationId")!.attr("required")).toBeUndefined();
    expect(keys("Role")).toEqual([
      ["uqRoleKey", ["organisationId", "key"], undefined],
      ["uqBuiltInRoleKey", ["key"], "organisation_id IS NULL"],
    ]);
  });

  test("a membership with a status and a source is still a many-to-many junction", async () => {
    const { root } = await load("purchasing.approve");
    const member = root.findObject("GroupMember")!;
    for (const [field, dflt, values] of [
      ["status", "active", ["invited", "active", "suspended"]],
      ["source", "manual", ["manual", "invitation", "sign_in", "provisioning"]],
    ] as const) {
      const f = member.findField(field)!;
      expect([f.attr("required"), f.attr("default"), f.attr("values")]).toEqual([true, dflt, [...values]]);
    }
    const user = root.findObject("User")!;
    const groups = user.relationships().find((r) => r.name === "groups")!;
    expect(deriveM2MFields(groups, user, root)).toEqual({ sourceField: "userId", targetField: "groupId" });
  });
});

describe("iam: the sign-in records", () => {
  const SIGN_IN = [
    "ApiToken", "EmailDomain", "Invitation", "Session", "SignInConnection", "UserIdentity",
  ];
  const load = async (...tokens: string[]): Promise<MetaRoot> => {
    const { root, errors } = await new MetaDataLoader({ strict: true }).load(librarySources(tokens));
    expect(errors).toEqual([]);
    return root;
  };
  const nodes = (root: MetaRoot): Map<string, string> =>
    new Map(root.children().map((c) => [`${c.type}:${c.name}`, canonicalSerialize(c)]));
  const sourced = (root: MetaRoot): string[] =>
    root.objects().filter((o) => o.children().some((c) => c.type === "source")).map((o) => o.name).sort();

  test("`iam` and `iam/db` still read exactly the files they read before", () => {
    const ids = (token: string) => librarySources([token]).map((s) => s.id);
    expect(ids("iam")).toHaveLength(2);
    expect(ids("iam/db")).toHaveLength(3);
    expect([...ids("iam"), ...ids("iam/db")].filter((id) => id.includes("signin"))).toEqual([]);
  });

  for (const [base, layer] of [["iam", "iam/signin"], ["iam/db", "iam/signin-db"]] as const) {
    test(`\`${layer}\` adds the six records and their requirements to \`${base}\`, and changes nothing`, async () => {
      const before = nodes(await load(base));
      const after = nodes(await load(layer));
      for (const [key, text] of before) expect(after.get(key), key).toBe(text);
      const added = [...after.keys()].filter((k) => !before.has(k));
      expect(added.filter((k) => k.startsWith("object:")).sort()).toEqual(SIGN_IN.map((n) => `object:${n}`));
      expect(added.filter((k) => !/^(object|requirement):/.test(k))).toEqual([]);
    });
  }

  test("only `iam/signin-db` says where the rows go", async () => {
    expect(sourced(await load("iam/signin"))).toEqual([]);
    const core = sourced(await load("iam/db"));
    expect(sourced(await load("iam/signin-db"))).toEqual([...core, ...SIGN_IN].sort());
  });

  test("every record of an organisation references it as Role and Group do", async () => {
    const root = await load("iam/signin");
    for (const name of ["Invitation", "ApiToken", "SignInConnection", "EmailDomain"]) {
      const entity = root.findObject(name)!;
      expect(entity.findField("organisationId")!.attr("required"), name).toBe(true);
      const fk = entity.children().find((c) => c.name === "fkOrganisation")!;
      expect([fk.attr("fields"), fk.attr("references"), fk.attr("onDelete")], name)
        .toEqual([["organisationId"], "metaobjects::iam::Group", "restrict"]);
    }
  });

  // What holds the "no secret is stored readable" rule. Every field that could hold text and
  // whose name or description speaks of a secret must be listed here, with wording that says
  // why it is safe. A field added later that is not listed fails.
  const SPEAKS_OF_A_SECRET =
    /pass(word|phrase|code)|secret|credential|token|cookie|private.?key|(api|access|signing).?key|one.?time|otp|salt|assertion/i;
  const HASH = /^Hash of the .*token\b.*never stored/;
  const PREFIX = /^The first few characters of the token\b.*Not secret/;
  const SAFE: Record<string, RegExp> = {
    "Invitation.tokenHash": HASH, "Session.tokenHash": HASH, "ApiToken.tokenHash": HASH,
    "Invitation.tokenPrefix": PREFIX, "Session.tokenPrefix": PREFIX, "ApiToken.tokenPrefix": PREFIX,
    "ApiToken.name": /^What the token is for/,
    "SignInConnection.clientSecretKeyName": /^The NAME of the key\b.*Never the secret itself/,
    "SignInConnection.metadataUrl": /public signing keys/,
    "EmailDomain.verificationRecord": /Public by design, so not secret/,
  };
  // Ids, times, numbers, flags and closed enums cannot hold a secret.
  const HOLDS_TEXT = (f: MetaField): boolean =>
    !["uuid", "timestamp", "date", "time", "boolean", "enum", "int", "long"].includes(f.subType);
  const problems = (root: MetaRoot): string[] => root.objects().flatMap((o) =>
    o.fields().filter(HOLDS_TEXT).flatMap((f) => {
      const path = `${o.name}.${f.name}`;
      const description = String(f.attr("description") ?? "");
      if (SIGN_IN.includes(o.name) && description === "" && f.name !== "name") return [`${path}: no description`];
      if (!SPEAKS_OF_A_SECRET.test(`${f.name} ${description}`)) return [];
      return SAFE[path]?.test(description) ? [] : [`${path}: speaks of a secret`];
    }));

  test("no field holds a secret that can be read back, and `User` has no credential field", async () => {
    const root = await load("iam/signin-db");
    expect(problems(root)).toEqual([]);
    // The list above is not stale either.
    for (const path of Object.keys(SAFE)) {
      const [entity, field] = path.split(".") as [string, string];
      expect(root.findObject(entity)?.findField(field), path).toBeDefined();
    }
    const fields = (r: MetaRoot) => r.findObject("User")!.fields().map((f) => f.name);
    expect(fields(root)).toEqual(fields(await load("iam")));
    expect(fields(root).filter((n) => SPEAKS_OF_A_SECRET.test(n))).toEqual([]);
  });

  test("each token row holds a required, unique hash and no other form of the token", async () => {
    const root = await load("iam/signin");
    for (const name of ["Invitation", "Session", "ApiToken"]) {
      const entity = root.findObject(name)!;
      expect(entity.fields().map((f) => f.name).filter((n) => /token/i.test(n)), name)
        .toEqual(["tokenHash", "tokenPrefix"]);
      expect(entity.findField("tokenHash")!.attr("required"), name).toBe(true);
      expect(entity.secondaryIdentities().map((i) => i.fields), name).toContainEqual(["tokenHash"]);
    }
  });

  test("the scan fails on a readable secret added later", async () => {
    const plant = (entity: string, field: string) => new InMemoryStringSource([
      "metadata:",
      "  package: metaobjects::iam",
      "  children:",
      `    - object.entity: { name: ${entity}, overlay: true, children: [ ${field} ] }`,
    ].join("\n"), { id: "planted.yaml", format: "yaml" });
    for (const [entity, field] of [
      ["User", "{ field.string: { name: passwordHash } }"],
      ["SignInConnection", '{ field.string: { name: clientSecret, description: "The client secret." } }'],
      ["Session", '{ field.string: { name: value, description: "The session token." } }'],
      ["ApiToken", "{ field.string: { name: value } }"],
    ] as const) {
      const { root, errors } = await new MetaDataLoader({ strict: true })
        .load([...librarySources(["iam/signin-db"]), plant(entity, field)]);
      expect(errors).toEqual([]);
      expect(problems(root).length, field).toBe(1);
    }
  });
});

describe("audit: one table, and the view people read it through", () => {
  for (const [layer, sources] of [["audit", 0], ["audit/db", 1]] as const) {
    test(`\`${layer}\``, async () => {
      const { root, errors, warnings } = await new MetaDataLoader({ strict: true }).load(librarySources([layer]));
      expect(errors).toEqual([]);
      expect(warnings).toEqual([]);
      expect(root.objects().map((o) => `${o.subType} ${o.name}`)).toEqual(["entity AuditEntry", "projection AuditRecord"]);
      for (const obj of root.objects()) {
        expect(obj.fields().map((f) => f.name)).toEqual([
          "id", "occurredAt", "actorKind", "actorId", "organisationId", "objectName",
          "recordKey", "action", "operation", "valuesBefore", "valuesAfter", "reason",
        ]);
        expect(obj.children().filter((c) => c.type === "source")).toHaveLength(sources);
        // It has to work without `iam`, so it names no user and no organisation entity.
        expect(obj.referenceIdentities()).toEqual([]);
      }
    });
  }
});

describe("timers: filter shape, row shape and guarded GET /timers query", () => {
  test("`timers` loads clean with no sources and declares TimerQuestion, TimerRow and Timers", async () => {
    const { root, errors, warnings } = await new MetaDataLoader({ strict: true }).load(librarySources(["timers"]));
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(root.objects().map((o) => `${o.subType} ${o.name}`)).toEqual(["value TimerQuestion", "value TimerRow"]);
    expect(root.findObject("TimerQuestion")!.fields().map((f) => f.name)).toEqual([
      "includeZero", "slowerThanMs", "minCalls", "changedSince", "top",
    ]);
    expect(root.findObject("TimerRow")!.fields().map((f) => f.name)).toEqual([
      "name", "kind", "calls", "failed", "totalMs", "p50Ms", "p95Ms", "maxMs",
    ]);
    const api = root.children().find((c) => c.type === "api" && c.subType === "operational" && c.name === "Timers");
    expect(api).toBeDefined();
    const op = api!.children().find((c) => c.type === "operation" && c.subType === "query" && c.name === "timers");
    expect(op).toBeDefined();
    expect(op!.attr("inputRef")).toBe("metaobjects::timers::TimerQuestion");
    expect(op!.attr("outputRef")).toBe("metaobjects::timers::TimerRow");
    expect(op!.attr("many")).toBe(true);
    expect(op!.attr("permission")).toBe("timers.read");
    const binding = op!.children().find((c) => c.type === "binding" && c.subType === "rest");
    expect(binding?.attr("method")).toBe("GET");
    expect(binding?.attr("path")).toBe("/timers");
  });
});
