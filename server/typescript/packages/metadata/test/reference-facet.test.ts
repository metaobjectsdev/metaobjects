// The reference facet (spec/metamodel-definitions.md): the spec reader carries `ref` on
// an attr entry, the loader's generic resolver enforces it, the symbol table resolves
// `System.child` and `pkg::System.child`, the lookup is kind-typed, and the registry
// manifest writes the facet only when an attr has one.
//
// No shipped definition file uses the facet yet, so these tests compose a test provider
// with a small system vocabulary of their own.

import { describe, it, expect } from "bun:test";
import { MetaDataLoader } from "../src/loader/meta-data-loader.js";
import { InMemoryStringSource } from "../src/loader/meta-data-source.js";
import { composeRegistry, type MetaDataTypeProvider } from "../src/provider.js";
import { coreProviders } from "../src/core-types.js";
import {
  applyProviderDefinition,
  defineProviderFromData,
  type ChildDef,
  type FactoryMap,
  type ProviderDefinition,
} from "../src/provider-data.js";
import { TypeId, type TypeRegistry } from "../src/registry.js";
import { MetaData } from "../src/shared/meta-data.js";
import { buildRegistryManifest, emitRegistryManifest } from "../src/registry-manifest.js";
import { refTarget } from "../src/naming-refs.js";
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
      ],
    },
    {
      type: "role",
      subType: "service",
      description: "A test role.",
      children: [any("grant")],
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
      ],
    },
  ],
  extends: [
    {
      type: "metadata",
      subType: "root",
      children: [any("system"), any("deployment")],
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

async function load(yaml: string) {
  const registry = composeRegistry([...coreProviders, testProvider]);
  const loader = new MetaDataLoader({ registry, strict: true });
  const { root, errors } = await loader.load([
    new InMemoryStringSource(yaml, { id: "systems.yaml", format: "yaml" }),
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

describe("reference facet — the registry manifest", () => {
  it("writes `ref` only on an attribute that has one, in the fixed key order", () => {
    const registry = composeRegistry([...coreProviders, testProvider]);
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

  it("a registry with no facet writes no `ref` key", () => {
    const text = emitRegistryManifest(composeRegistry([...coreProviders]));
    expect(text).not.toContain(`"ref"`);
  });
});
