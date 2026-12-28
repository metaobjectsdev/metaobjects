// The reference facet (spec/metamodel-definitions.md): the spec reader carries `ref` on
// an attr entry, the loader's generic resolver enforces it, the symbol table resolves
// `System.child` and `pkg::System.child`, the lookup is kind-typed, and the registry
// manifest writes the facet only when an attr has one.
//
// These tests compose a test provider with a small system vocabulary of their own, on
// core without the systems provider (which registers the same type names), so each case
// can use exactly the facet it needs. The shipped systems vocabulary is held by the
// conformance corpus.

import { describe, it, expect } from "bun:test";
import { MetaDataLoader } from "../src/loader/meta-data-loader.js";
import { InMemoryStringSource } from "../src/loader/meta-data-source.js";
import { composeRegistry, type MetaDataTypeProvider } from "../src/provider.js";
import { coreProviders } from "../src/core-types.js";
import { SYSTEMS_CORE_PROVIDER_ID } from "../src/core/systems/systems-provider.js";

/** Core without the systems provider, whose type names the test vocabulary reuses. */
const baseProviders = coreProviders.filter((p) => p.id !== SYSTEMS_CORE_PROVIDER_ID);
import {
  applyProviderDefinition,
  defineProviderFromData,
  type ChildDef,
  type FactoryMap,
  type ProviderDefinition,
} from "../src/provider-data.js";
import { TypeId, type TypeRegistry } from "../src/registry.js";
import { MetaData } from "../src/shared/meta-data.js";
import { buildRegistryManifest } from "../src/registry-manifest.js";
import { refTarget } from "../src/naming-refs.js";
import { canonicalSerialize } from "../src/serializer-json.js";
import type { ReferenceFacet } from "../src/validation-types.js";

class SystemTestNode extends MetaData {}

const attr = (name: string, extra: Partial<ChildDef> = {}): ChildDef => ({
  type: "attr",
  subType: "string",
  name,
  min: 0,
  max: 1,
  description: `Test attribute ${name}.`,
  ...extra,
});

const any = (type: string): ChildDef => ({ type, subType: "*", name: "*", min: 0, max: null });

/** A test vocabulary: systems holding apps, roles and resources, with references. */
const DEFINITION: ProviderDefinition = {
  provider: "test-reference-facet",
  types: [
    {
      type: "system",
      subType: "software",
      description: "A test system.",
      children: [any("app"), any("role"), any("resource")],
    },
    {
      type: "app",
      subType: "service",
      description: "A test app.",
      children: [
        attr("runsAs", { ref: { targetType: "role", sameSystem: true, wrongSystemCode: "ERR_RUNSAS_OTHER_SYSTEM" } }),
        attr("calls", { isArray: true, max: 1, ref: { targetType: "app" } }),
        attr("reads", { ref: { targetType: "resource", fieldPath: true } }),
        attr("uses", { ref: { targetType: ["role", "resource"] } }),
      ],
    },
    { type: "app", subType: "job", description: "A test job: an app subtype no facet lists." },
    {
      type: "role",
      subType: "service",
      description: "A test role.",
      children: [any("grant"), any("resource")],
    },
    {
      type: "grant",
      subType: "rdb",
      description: "A test grant.",
      children: [
        attr("resource", {
          ref: {
            targetType: "resource",
            targetSubTypes: ["rdb"],
            sameSystem: true,
            wrongSystemCode: "ERR_GRANT_CROSSES_SYSTEM",
          },
        }),
      ],
    },
    { type: "resource", subType: "rdb", description: "A test database." },
    { type: "resource", subType: "queue", description: "A test queue." },
    {
      type: "deployment",
      subType: "test",
      description: "A test deployment, outside any system.",
      children: [
        attr("app", { ref: { targetType: "app" } }),
        attr("anyRole", { ref: { targetType: "role", errorCode: "ERR_TEST_ROLE" } }),
        attr("pinnedRole", { ref: { targetType: "role", sameSystem: true, wrongSystemCode: "ERR_TEST_OUTSIDE" } }),
        attr("via", { ref: { targetType: "role" } }),
        attr("holder", { ref: { targetType: ["system", "app"], targetSubTypes: ["software", "service"] } }),
      ],
    },
  ],
  extends: [
    {
      type: "metadata",
      subType: "root",
      children: [any("system"), any("deployment"), any("app"), any("resource")],
    },
  ],
};

const FACTORIES: FactoryMap = Object.fromEntries(
  (DEFINITION.types ?? []).map((t) => [
    `${t.type}.${t.subType}`,
    (typeId: TypeId, name: string) => new SystemTestNode(typeId, name),
  ]),
);

const testProvider: MetaDataTypeProvider = {
  id: "test-reference-facet",
  description: "Test vocabulary for the reference facet.",
  registerTypes(registry: TypeRegistry): void {
    applyProviderDefinition(registry, DEFINITION, FACTORIES);
  },
};

async function load(text: string, format: "yaml" | "json" = "yaml") {
  const registry = composeRegistry([...baseProviders, testProvider]);
  const loader = new MetaDataLoader({ registry, strict: true });
  const { root, errors } = await loader.load([
    new InMemoryStringSource(text, { id: `systems.${format}`, format }),
  ]);
  return {
    root,
    errors: errors.map((e) => ({ code: (e as { code?: string }).code, message: e.message })),
  };
}

const codes = (errors: readonly { code: string | undefined }[]) => errors.map((e) => e.code);

/** Two systems in package `acme`: Parcels (an app and a role both named `api`) and Ledger. */
const MODEL = (parcelsExtra: string, outside = "") => `
metadata.root:
  package: acme
  children:
    - system.software:
        name: Parcels
        children:
          - resource.rdb: { name: db }
          - resource.queue: { name: jobs }
          - role.service:
              name: api
              children:
                - grant.rdb: { name: g1, resource: db }
          - app.service:
              name: api
              runsAs: api
${parcelsExtra}
    - system.software:
        name: Ledger
        children:
          - resource.rdb: { name: books }
          - role.service: { name: clerk }
          - app.service: { name: web, runsAs: clerk }
${outside}
`;

describe("reference facet — the spec reader", () => {
  it("lowers `ref` onto the attribute's schema", () => {
    const defs = defineProviderFromData(DEFINITION, FACTORIES);
    const grant = defs.find((d) => d.typeId.type === "grant")!;
    expect(grant.attributes.find((a) => a.name === "resource")!.ref).toEqual({
      targetType: "resource",
      targetSubTypes: ["rdb"],
      sameSystem: true,
      wrongSystemCode: "ERR_GRANT_CROSSES_SYSTEM",
    });
  });

  const refuse = (ref: unknown, subType = "string") => () =>
    defineProviderFromData(
      {
        provider: "bad",
        types: [
          {
            type: "widget",
            subType: "x",
            description: "x",
            children: [attr("to", { subType, ref: ref as ReferenceFacet })],
          },
        ],
      },
      { "widget.x": (typeId, name) => new SystemTestNode(typeId, name) },
    );

  it("refuses a facet the format does not allow", () => {
    expect(refuse({ targetType: "role" }, "int")).toThrow(/only a string attr/);
    expect(refuse({ targetType: "*" })).toThrow(/targetType/);
    expect(refuse({ targetType: "role", targetSubTypes: [] })).toThrow(/targetSubTypes/);
    expect(refuse({ targetType: "role", targetSubTypes: ["*"] })).toThrow(/targetSubTypes/);
    expect(refuse({ targetType: "role", sameSystem: true })).toThrow(/wrongSystemCode/);
    expect(refuse({ targetType: "role", wrongSystemCode: "ERR_X" })).toThrow(/wrongSystemCode/);
    expect(refuse({ targetType: "role", fieldPath: true, sameSystem: true, wrongSystemCode: "ERR_X" })).toThrow(
      /fieldPath and sameSystem/,
    );
    expect(refuse({ targetType: "role", errorCode: "bad" })).toThrow(/loader code/);
    expect(refuse({ targetType: "role", targetSubType: "rdb" })).toThrow(/unknown key "targetSubType"/);
  });

  it("lowers a targetType list as written, and refuses a short, repeated or wildcard list", () => {
    const defs = defineProviderFromData(DEFINITION, FACTORIES);
    const app = defs.find((d) => d.typeId.type === "app")!;
    expect(app.attributes.find((a) => a.name === "uses")!.ref).toEqual({ targetType: ["role", "resource"] });
    expect(refuse({ targetType: [] })).toThrow(/targetType/);
    expect(refuse({ targetType: ["role"] })).toThrow(/targetType/);
    expect(refuse({ targetType: ["role", "role"] })).toThrow(/targetType/);
    expect(refuse({ targetType: ["role", "*"] })).toThrow(/targetType/);
    expect(refuse({ targetType: ["role", 7] })).toThrow(/targetType/);
  });

  it("refuses a facet on a structural child", () => {
    const child: ChildDef = { ...any("role"), ref: { targetType: "role" } };
    expect(() =>
      defineProviderFromData(
        { provider: "bad", types: [{ type: "widget", subType: "x", description: "x", children: [child] }] },
        { "widget.x": (typeId, name) => new SystemTestNode(typeId, name) },
      ),
    ).toThrow(/only an attr may be a reference/);
  });
});

describe("reference facet — the loader", () => {
  it("a valid model loads clean: bare names find the referrer's own system first", async () => {
    const { errors } = await load(MODEL(""));
    expect(errors).toEqual([]);
  });

  it("a role and an app both named `api`: the lookup is kind-typed", async () => {
    const { root, errors } = await load(
      MODEL(`          - app.service: { name: worker, runsAs: api, calls: [api, Parcels.api] }`),
    );
    expect(errors).toEqual([]);
    const parcels = root.children().find((c) => c.name === "Parcels")!;
    const worker = parcels.children().find((c) => c.name === "worker")!;
    // runsAs targets a role: the role `api`, not the app `api`.
    const runsAs = refTarget(worker, "runsAs");
    expect(runsAs?.type).toBe("role");
    expect(worker.attr("runsAs")).toBe("acme::Parcels.api");
    // calls targets an app: both spellings bind the app `api`.
    expect(worker.attr("calls")).toEqual(["acme::Parcels.api", "acme::Parcels.api"]);
  });

  it("unresolved: a value naming no node is ERR_REF_UNRESOLVED", async () => {
    const { errors } = await load(MODEL(`          - app.service: { name: worker, calls: [nobody] }`));
    expect(codes(errors)).toEqual(["ERR_REF_UNRESOLVED"]);
    expect(errors[0]!.message).toContain(`@calls "nobody"`);
  });

  it("wrong kind: a value naming another type is ERR_REF_WRONG_KIND (normative case a)", async () => {
    const { errors } = await load(MODEL(`          - app.service: { name: worker, runsAs: db }`));
    expect(codes(errors)).toEqual(["ERR_REF_WRONG_KIND"]);
    expect(errors[0]!.message).toContain("resource.rdb");
  });

  it("unresolved: normative case b", async () => {
    const { errors } = await load(MODEL(`          - app.service: { name: worker, runsAs: nobody }`));
    expect(codes(errors)).toEqual(["ERR_REF_UNRESOLVED"]);
  });

  it("wrong kind: two top-level nodes of other types share the name", async () => {
    const outside = `    - system.software: { name: Shared }
    - deployment.test: { name: Shared }`;
    const { errors } = await load(MODEL(`          - app.service: { name: worker, runsAs: Shared }`, outside));
    expect(codes(errors)).toEqual(["ERR_REF_WRONG_KIND"]);
  });

  it("wrong subtype: a grant.rdb naming a resource.queue", async () => {
    const { errors } = await load(
      MODEL(`          - role.service:
              name: mover
              children:
                - grant.rdb: { name: g2, resource: jobs }`),
    );
    expect(codes(errors)).toEqual(["ERR_REF_WRONG_KIND"]);
    expect(errors[0]!.message).toContain("resource.queue");
    expect(errors[0]!.message).toContain(`system "acme::Parcels"`);
  });

  it("crosses system: a grant on another system's resource raises the facet's wrongSystemCode", async () => {
    const { errors } = await load(
      MODEL(`          - role.service:
              name: auditor
              children:
                - grant.rdb: { name: g3, resource: Ledger.books }`),
    );
    expect(codes(errors)).toEqual(["ERR_GRANT_CROSSES_SYSTEM"]);
    expect(errors[0]!.message).toContain(`system "acme::Ledger"`);
  });

  it("a facet's errorCode replaces both default codes", async () => {
    const outside = `    - deployment.test: { name: d1, anyRole: Parcels.nobody }
    - deployment.test: { name: d2, anyRole: Parcels.db }`;
    const { errors } = await load(MODEL("", outside));
    expect(codes(errors)).toEqual(["ERR_TEST_ROLE", "ERR_TEST_ROLE"]);
  });

  it("`System.child` and `pkg::System.child` resolve from outside any system", async () => {
    const outside = `    - deployment.test: { name: d1, app: Parcels.api, anyRole: acme::Ledger.clerk }`;
    const { root, errors } = await load(MODEL("", outside));
    expect(errors).toEqual([]);
    const d1 = root.children().find((c) => c.name === "d1")!;
    expect(refTarget(d1, "app")?.type).toBe("app");
    expect(d1.attr("app")).toBe("acme::Parcels.api");
    expect(d1.attr("anyRole")).toBe("acme::Ledger.clerk");
  });

  it("a bare value from outside a system does not see inside one", async () => {
    const outside = `    - deployment.test: { name: d1, app: web }`;
    const { errors } = await load(MODEL("", outside));
    expect(codes(errors)).toEqual(["ERR_REF_UNRESOLVED"]);
  });

  it("sameSystem from a node outside any system fails with wrongSystemCode", async () => {
    const outside = `    - deployment.test: { name: d1, pinnedRole: Parcels.api }`;
    const { errors } = await load(MODEL("", outside));
    expect(codes(errors)).toEqual(["ERR_TEST_OUTSIDE"]);
  });

  it("an intermediate segment shared by two children is ambiguous", async () => {
    // `Parcels.api.g1`: `api` names both a role and an app under Parcels.
    const outside = `    - deployment.test: { name: d1, app: Parcels.api.g1 }`;
    const { errors } = await load(MODEL("", outside));
    expect(codes(errors)).toEqual(["ERR_REF_UNRESOLVED"]);
  });
});

/** A node by its path from the root; a step is `name` or `type:name`. */
const at = (root: MetaData, ...steps: string[]): MetaData =>
  steps.reduce<MetaData>((n, step) => {
    const [type, name] = step.includes(":") ? step.split(":") : [undefined, step];
    return n.ownChildren().find((c) => c.name === name && (type === undefined || c.type === type))!;
  }, root);

/** The node the loader bound `attrName` on `node` to (the first, for a list). */
const boundTo = (node: MetaData, attrName: string): unknown => {
  const t = node.ownMetaAttr(attrName)?.resolvedTarget;
  return Array.isArray(t) ? t[0] : t;
};

/** Load, serialize canonically, reload: the reloaded model loads clean and `attrName` on
 *  the node at `referrer` names the node at `target` in both trees. Returns the value written. */
async function roundTrip(yaml: string, referrer: string[], attrName: string, target: string[]): Promise<unknown> {
  const first = await load(yaml);
  expect(first.errors).toEqual([]);
  expect(boundTo(at(first.root, ...referrer), attrName)).toBe(at(first.root, ...target));
  const second = await load(canonicalSerialize(first.root), "json");
  expect(second.errors).toEqual([]);
  expect(boundTo(at(second.root, ...referrer), attrName)).toBe(at(second.root, ...target));
  return at(second.root, ...referrer).attr(attrName);
}

describe("reference facet — a list of target types", () => {
  const deploy = (holder: string, extraTop = "") => `
metadata.root:
  package: acme
  children:
    - system.software:
        name: Ledger
        children:
          - app.service: { name: web }
    - app.service: { name: Feeds }
${extraTop}
    - deployment.test: { name: d1, holder: ${holder} }
`;

  it("a value resolves to a node of any listed type", async () => {
    for (const [holder, type] of [["Ledger", "system"], ["Feeds", "app"], ["Ledger.web", "app"]] as const) {
      const { root, errors } = await load(deploy(holder));
      expect(errors).toEqual([]);
      const d1 = root.children().find((c) => c.name === "d1")!;
      expect(refTarget(d1, "holder")?.type).toBe(type);
    }
  });

  it("a node of an unlisted type is the wrong kind, and the message lists every type", async () => {
    const wrong = await load(`
metadata.root:
  package: acme
  children:
    - resource.rdb: { name: Store }
    - deployment.test: { name: d1, holder: Store }
`);
    expect(codes(wrong.errors)).toEqual(["ERR_REF_WRONG_KIND"]);
    expect(wrong.errors[0]!.message).toContain("not a system or an app of subtype software or service");
  });

  it("targetSubTypes narrows whichever listed type the value resolves to", async () => {
    // `holder` lists app and system, narrowed to service and software. An app.service
    // passes; an app.job is a listed type with an unlisted subtype, so it is the wrong kind.
    const jobs = "    - app.job: { name: Jobs }";
    expect((await load(deploy("Feeds", jobs))).errors).toEqual([]);
    const wrong = await load(deploy("Jobs", jobs));
    expect(codes(wrong.errors)).toEqual(["ERR_REF_WRONG_KIND"]);
    expect(wrong.errors[0]!.message).toContain("not a system or an app of subtype software or service");
  });

  it("two listed types sharing the name at the top level are ambiguous", async () => {
    const { errors } = await load(deploy("Shared", "    - system.software: { name: Shared }\n    - app.service: { name: Shared }"));
    expect(codes(errors)).toEqual(["ERR_REF_UNRESOLVED"]);
    expect(errors[0]!.message).toMatch(/ambiguous: it names both system\.software "Shared" and app\.service "Shared"/);
  });

  it("two listed types sharing the name in a container are ambiguous; a nearer container still shadows", async () => {
    const yaml = (uses: string) => `
metadata.root:
  package: acme
  children:
    - system.software:
        name: Ledger
        children:
          - role.service: { name: shared }
          - resource.rdb: { name: shared }
          - app.service: { name: web, uses: ${uses} }
    - resource.rdb: { name: top }
`;
    expect(codes((await load(yaml("shared"))).errors)).toEqual(["ERR_REF_UNRESOLVED"]);
    expect(codes((await load(yaml("top"))).errors)).toEqual([]);
  });

  it("the manifest writes a targetType list sorted", () => {
    const manifest = buildRegistryManifest(composeRegistry([...baseProviders, testProvider]));
    const deployment = manifest.types.find((t) => t.type === "deployment")!;
    expect(JSON.stringify(deployment.attrs.find((a) => a.name === "holder")!.ref)).toBe(
      JSON.stringify({ targetType: ["app", "system"], targetSubTypes: ["service", "software"] }),
    );
  });
});

describe("reference facet — inheritance and canonical spelling", () => {
  it("an inherited reference is looked up where it was written, not from the inheritor", async () => {
    // Ledger has no role `api`: `web` inherits `runsAs: api` from Parcels' `base`.
    const { root, errors } = await load(`
metadata.root:
  package: acme
  children:
    - system.software:
        name: Parcels
        children:
          - role.service: { name: api }
          - app.service: { name: base, runsAs: api }
    - system.software:
        name: Ledger
        children:
          - app.service: { name: web, extends: acme::Parcels.base }
`);
    expect(errors).toEqual([]);
    expect(refTarget(at(root, "Ledger", "web"), "runsAs")).toBe(at(root, "Parcels", "api"));
  });

  it("an inherited sameSystem reference is judged where it was written, even when the inheritor's system has a match", async () => {
    // Ledger has its own role `api`, but `web`'s `runsAs: api` was written in Parcels.
    const { root, errors } = await load(`
metadata.root:
  package: acme
  children:
    - system.software:
        name: Parcels
        children:
          - role.service: { name: api }
          - app.service: { name: base, runsAs: api }
    - system.software:
        name: Ledger
        children:
          - role.service: { name: api }
          - app.service: { name: web, extends: acme::Parcels.base }
`);
    expect(errors).toEqual([]);
    expect(refTarget(at(root, "Ledger", "web"), "runsAs")).toBe(at(root, "Parcels", "role:api"));
  });

  const INHERITING = (extra: string) => `
metadata.root:
  package: acme
  children:
    - system.software:
        name: Parcels
        children:
          - role.service: { name: clerk }
    - system.software:
        name: Ledger
        extends: Parcels
        children:
          - app.service: { name: web, runsAs: clerk }
${extra}
`;

  it("an inherited child keeps the path it was addressed by, and is in that system", async () => {
    const written = await roundTrip(
      INHERITING(`    - deployment.test: { name: d1, anyRole: Ledger.clerk }`),
      ["d1"],
      "anyRole",
      ["Parcels", "clerk"],
    );
    expect(written).toBe("acme::Ledger.clerk");
    const { root } = await load(INHERITING(""));
    expect(at(root, "Ledger", "web").attr("runsAs")).toBe("acme::Ledger.clerk");
  });

  it("a path through a shared intermediate name keeps the value as written", async () => {
    const written = await roundTrip(
      `
metadata.root:
  package: acme
  children:
    - system.software:
        name: Parcels
        children:
          - app.service: { name: api }
          - role.service:
              name: api
              children:
                - resource.rdb: { name: local }
                - grant.rdb: { name: g1, resource: local }
`,
      ["Parcels", "role:api", "g1"],
      "resource",
      ["Parcels", "role:api", "local"],
    );
    expect(written).toBe("local");
  });

  it("a top-level key shared by two types keeps the value as written", async () => {
    const written = await roundTrip(
      `
metadata.root:
  package: acme
  children:
    - deployment.test: { name: Shared }
    - system.software:
        name: Shared
        children:
          - role.service: { name: r }
          - app.service: { name: a, runsAs: r }
`,
      ["system:Shared", "a"],
      "runsAs",
      ["system:Shared", "r"],
    );
    expect(written).toBe("r");
  });

  it("a root-absolute value a container child would shadow keeps its `::`", async () => {
    const written = await roundTrip(
      `
metadata.root:
  children:
    - app.service: { name: api }
    - system.software:
        name: S
        children:
          - app.service: { name: api }
          - app.service: { name: worker, calls: ["::api"] }
`,
      ["S", "worker"],
      "calls",
      ["app:api"],
    );
    expect(written).toEqual(["::api"]);
  });

  it("a fieldPath value names a top-level target, never a container child", async () => {
    const { root, errors } = await load(
      MODEL(`          - app.service: { name: worker, reads: db.name }`, `    - resource.rdb: { name: db }`),
    );
    expect(errors).toEqual([]);
    const worker = at(root, "Parcels", "worker");
    expect(refTarget(worker, "reads")).toBe(at(root, "db"));
    expect(worker.attr("reads")).toBe("acme::db.name");
  });

  it("a facet attribute named like a core reference is bound by its facet", async () => {
    const { root, errors } = await load(MODEL("", `    - deployment.test: { name: d1, via: Parcels.api }`));
    expect(errors).toEqual([]);
    const d1 = at(root, "d1");
    expect(refTarget(d1, "via")?.type).toBe("role");
    expect(d1.attr("via")).toBe("acme::Parcels.api");
  });
});

describe("reference facet — the core object references", () => {
  it("a wrong-kind object reference still suggests the object in another package", async () => {
    // `@objectRef: Address` finds the field itself among its containers (wrong kind); the
    // object `Address` exists only in package `common`.
    const { errors } = await load(`
metadata.root:
  children:
    - object.value: { name: Address, package: common, children: [ { field.string: { name: street } } ] }
    - object.value:
        name: Order
        package: shop
        children:
          - field.object: { name: Address, objectRef: Address }
`);
    expect(codes(errors)).toEqual(["ERR_UNRESOLVED_OBJECT_REF"]);
    expect(errors[0]!.message).toContain("An object named \"Address\" exists in: common::Address.");
  });
});

describe("reference facet — the did-you-mean hint on a field path", () => {
  it("a parent-relative `@references` still suggests the object in another package", async () => {
    // ADR-0059 §2: `..::Address.id` from `acme::shop` names `acme::Address`; only `common::Address` exists.
    const { errors } = await load(`
metadata.root:
  children:
    - object.value: { name: Address, package: common, children: [ { field.string: { name: id } } ] }
    - object.value:
        name: Order
        package: acme::shop
        children:
          - field.string: { name: addressId }
          - identity.reference: { name: address, fields: [addressId], references: "..::Address.id" }
`);
    expect(errors.some((e) => e.message.includes('An object named "Address" exists in: common::Address.'))).toBe(true);
  });
});

describe("reference facet — the registry manifest", () => {
  it("writes `ref` only on an attribute that has one, in the fixed key order", () => {
    const registry = composeRegistry([...baseProviders, testProvider]);
    const manifest = buildRegistryManifest(registry);
    const grant = manifest.types.find((t) => t.type === "grant" && t.subType === "rdb")!;
    const resource = grant.attrs.find((a) => a.name === "resource")!;
    expect(Object.keys(resource)).toEqual(["name", "valueType", "isArray", "required", "ref", "description"]);
    expect(JSON.stringify(resource.ref)).toBe(
      JSON.stringify({
        targetType: "resource",
        targetSubTypes: ["rdb"],
        sameSystem: true,
        wrongSystemCode: "ERR_GRANT_CROSSES_SYSTEM",
      }),
    );
    const deployment = manifest.types.find((t) => t.type === "deployment")!;
    expect(deployment.attrs.find((a) => a.name === "anyRole")!.ref).toEqual({
      targetType: "role",
      errorCode: "ERR_TEST_ROLE",
    });
  });

  it("an attribute with no facet writes no `ref` key", () => {
    const manifest = buildRegistryManifest(composeRegistry([...coreProviders]));
    const withRef = manifest.types.flatMap((t) =>
      t.attrs.filter((a) => a.ref !== undefined).map((a) => `${t.type}.${t.subType} @${a.name}`),
    );
    // The four core references (spec/metamodel-definitions.md) and the systems
    // vocabulary's (ADR-0070), each written on every subtype that inherits it.
    expect(withRef.sort()).toEqual([
      "app.base @runsAs",
      "app.client @runsAs",
      "app.job @extracts",
      "app.job @onEvents",
      "app.job @onFiles",
      "app.job @onMessages",
      "app.job @provides",
      "app.job @runsAs",
      "app.service @provides",
      "app.service @runsAs",
      "credential.base @issuerOrganization",
      "credential.base @issuerSystem",
      "credential.secret @issuerOrganization",
      "credential.secret @issuerSystem",
      "field.map @objectRef",
      "field.object @objectRef",
      "grant.api @api",
      "grant.api @credential",
      "grant.api @operations",
      "grant.document @credential",
      "grant.document @resource",
      "grant.keyValue @credential",
      "grant.keyValue @resource",
      "grant.objectStore @credential",
      "grant.objectStore @resource",
      "grant.queue @credential",
      "grant.queue @resource",
      "grant.rdb @credential",
      "grant.rdb @resource",
      "grant.search @credential",
      "grant.search @resource",
      "grant.stream @credential",
      "grant.stream @resource",
      "grant.volume @resource",
      "identity.reference @references",
      "relationship.aggregation @objectRef",
      "relationship.association @objectRef",
      "relationship.base @objectRef",
      "relationship.composition @objectRef",
      "resource.objectStore @carries",
      "resource.queue @carries",
      "resource.stream @carries",
      "role.base @credential",
      "role.base @memberOf",
      "role.group @credential",
      "role.group @memberOf",
      "role.service @credential",
      "role.service @holds",
      "role.service @memberOf",
      "role.token @credential",
      "role.token @heldBy",
      "role.token @memberOf",
      "role.user @credential",
      "role.user @memberOf",
      "source.document @resource",
      "source.rdb @resource",
      "source.search @resource",
      "system.base @owner",
      "system.software @owner",
    ]);
    const plain = manifest.types.find((t) => t.type === "relationship" && t.subType === "association")!;
    expect(Object.keys(plain.attrs.find((a) => a.name === "cardinality")!)).not.toContain("ref");
  });
});
