// definition-schema — spec/metamodel-definition.schema.json describes the provider
// definition format, including the reference facet (`ref` on an attr child) that
// spec/metamodel-definitions.md specifies.
//
// Two guarantees:
//   1. Every definition file in spec/metamodel/ validates against the schema
//      unchanged, so the schema is the format the files are written in and not a
//      looser or stricter one.
//   2. The reference facet's shape rules hold: where `ref` may appear, which keys
//      it takes, and the sameSystem/wrongSystemCode and fieldPath pairings.
//
// The TypeScript spec reader reads `ref`; the other ports do not yet.

import { describe, test, expect } from "bun:test";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import Ajv2020 from "ajv/dist/2020";
import { applyProviderDefinition, type ProviderDefinition } from "../src/provider-data.js";
import { TypeRegistry } from "../src/registry.js";

function repoRoot(): string {
  let dir = import.meta.dir;
  for (let i = 0; i < 12; i++) {
    if (existsSync(join(dir, "spec")) && existsSync(join(dir, "server"))) return dir;
    dir = dirname(dir);
  }
  throw new Error("repo root not found");
}
const root = repoRoot();
const schema = JSON.parse(readFileSync(join(root, "spec", "metamodel-definition.schema.json"), "utf-8"));
const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);

const specDir = join(root, "spec", "metamodel");
const definitionFiles = readdirSync(specDir).filter((f) => f.endsWith(".json")).sort();

function errorsOf(doc: unknown): string {
  return validate(doc) ? "" : JSON.stringify(validate.errors, null, 2);
}

/** A one-type definition whose single attr child is `attr`. */
function withAttr(attr: Record<string, unknown>): unknown {
  return {
    provider: "test",
    types: [
      {
        type: "grant",
        subType: "rdb",
        description: "test",
        children: [{ type: "attr", subType: "string", name: "resource", min: 1, max: 1, ...attr }],
      },
    ],
  };
}

describe("definition schema — the existing definition files", () => {
  test("spec/metamodel holds the 25 core definition files", () => {
    expect(definitionFiles.length).toBe(25);
  });

  for (const file of definitionFiles) {
    test(`${file} validates unchanged`, () => {
      const doc = JSON.parse(readFileSync(join(specDir, file), "utf-8"));
      expect(errorsOf(doc)).toBe("");
    });
  }

  test("the core definition files declare exactly the four core references with their existing codes, and the systems vocabulary's", () => {
    // spec/metamodel-definitions.md, "Existing references keep their codes": the four
    // references core once declared in code live in the definition files. The systems
    // vocabulary (ADR-0070) adds new references, which take the default codes; the grants
    // and @runsAs also stay inside their system, each with its own wrong-system code.
    const found: string[] = [];
    for (const file of definitionFiles) {
      const doc = JSON.parse(readFileSync(join(specDir, file), "utf-8")) as {
        types?: { type: string; subType: string; children?: { name?: string; ref?: unknown }[] }[];
        extends?: { type: string; subType?: string; children?: { name?: string; ref?: unknown }[] }[];
      };
      for (const t of [...(doc.types ?? []), ...(doc.extends ?? [])]) {
        for (const c of t.children ?? []) {
          if (c.ref !== undefined) found.push(`${t.type}.${t.subType ?? "*"} @${c.name} ${JSON.stringify(c.ref)}`);
        }
      }
    }
    const relationship = JSON.stringify({ targetType: "object", errorCode: "ERR_INVALID_RELATIONSHIP" });
    const objectRef = JSON.stringify({ targetType: "object", errorCode: "ERR_UNRESOLVED_OBJECT_REF" });
    expect(found.sort()).toEqual(
      [
        `field.map @objectRef ${objectRef}`,
        `field.object @objectRef ${objectRef}`,
        `identity.reference @references ${JSON.stringify({ targetType: "object", fieldPath: true, errorCode: "ERR_INVALID_REFERENCE" })}`,
        `relationship.aggregation @objectRef ${relationship}`,
        `relationship.association @objectRef ${relationship}`,
        `relationship.base @objectRef ${relationship}`,
        `relationship.composition @objectRef ${relationship}`,
        `app.base @runsAs ${JSON.stringify({ targetType: "role", targetSubTypes: ["service"], sameSystem: true, wrongSystemCode: "ERR_RUNSAS_OTHER_SYSTEM" })}`,
        ...["rdb", "keyValue", "objectStore", "volume", "document", "search", "queue", "stream"].map(
          (kind) =>
            `grant.${kind} @resource ${JSON.stringify({ targetType: "resource", targetSubTypes: [kind], sameSystem: true, wrongSystemCode: "ERR_GRANT_CROSSES_SYSTEM" })}`,
        ),
        `grant.api @api ${JSON.stringify({ targetType: "api" })}`,
        `app.service @provides ${JSON.stringify({ targetType: "api" })}`,
        `app.job @provides ${JSON.stringify({ targetType: "api" })}`,
        `app.job @extracts ${JSON.stringify({ targetType: "object", targetSubTypes: ["entity", "projection"] })}`,
        `app.job @onEvents ${JSON.stringify({ targetType: "operation", targetSubTypes: ["event"] })}`,
        `app.job @onFiles ${JSON.stringify({ targetType: "resource", targetSubTypes: ["objectStore"], sameSystem: true, wrongSystemCode: "ERR_TRIGGER_OTHER_SYSTEM" })}`,
        `app.job @onMessages ${JSON.stringify({ targetType: "resource", targetSubTypes: ["queue"], sameSystem: true, wrongSystemCode: "ERR_TRIGGER_OTHER_SYSTEM" })}`,
        `resource.objectStore @carries ${JSON.stringify({ targetType: "api", targetSubTypes: ["batch"] })}`,
        `resource.queue @carries ${JSON.stringify({ targetType: "api", targetSubTypes: ["eventing"] })}`,
        `resource.stream @carries ${JSON.stringify({ targetType: "api", targetSubTypes: ["eventing"] })}`,
        `source.rdb @resource ${JSON.stringify({ targetType: "resource", targetSubTypes: ["rdb"] })}`,
        `source.document @resource ${JSON.stringify({ targetType: "resource", targetSubTypes: ["document"] })}`,
        `source.search @resource ${JSON.stringify({ targetType: "resource", targetSubTypes: ["search"] })}`,
        `role.base @memberOf ${JSON.stringify({ targetType: "role", targetSubTypes: ["group"] })}`,
        `role.service @holds ${JSON.stringify({ targetType: "role", targetSubTypes: ["token"] })}`,
        `role.token @heldBy ${JSON.stringify({ targetType: ["organization", "system"] })}`,
        `system.base @owner ${JSON.stringify({ targetType: "organization" })}`,
        `role.base @credential ${JSON.stringify({ targetType: "credential", sameSystem: true, wrongSystemCode: "ERR_CREDENTIAL_OTHER_SYSTEM" })}`,
        ...["api", "rdb", "keyValue", "objectStore", "document", "search", "queue", "stream"].map(
          (kind) =>
            `grant.${kind} @credential ${JSON.stringify({ targetType: "credential", sameSystem: true, wrongSystemCode: "ERR_CREDENTIAL_OTHER_SYSTEM" })}`,
        ),
        `grant.api @operations ${JSON.stringify({ targetType: "operation", within: "api", errorCode: "ERR_GRANT_OPERATION_UNKNOWN" })}`,
        `credential.base @issuerOrganization ${JSON.stringify({ targetType: "organization" })}`,
        `credential.base @issuerSystem ${JSON.stringify({ targetType: "system" })}`,
      ].sort(),
    );
  });
});

describe("definition schema — the name facet", () => {
  test("names with a dotted form is accepted on a single-valued string attr", () => {
    expect(errorsOf(withAttr({ names: { form: "schema.table.column" } }))).toBe("");
    expect(errorsOf(withAttr({ names: { form: "topic" } }))).toBe("");
  });

  for (const [why, attr] of [
    ["an empty facet", { names: {} }],
    ["an unknown key", { names: { form: "topic", other: true } }],
    ["a form with an empty label", { names: { form: "schema..table" } }],
    ["an array attr", { names: { form: "topic" }, isArray: true }],
    ["an attr that is not a string", { names: { form: "topic" }, subType: "int" }],
    ["an attr that is also a reference", { names: { form: "topic" }, ref: { targetType: "resource" } }],
  ] as const) {
    test(`${why} is refused, by the schema and by the reader`, () => {
      const doc = withAttr(attr as Record<string, unknown>);
      expect(errorsOf(doc)).not.toBe("");
      expect(() => applyProviderDefinition(new TypeRegistry(), doc as ProviderDefinition, {})).toThrow();
    });
  }

  test("the core definitions mark exactly these attributes", () => {
    const found = new Set<string>();
    for (const file of definitionFiles) {
      const doc = JSON.parse(readFileSync(join(specDir, file), "utf-8")) as {
        types?: { type: string; children?: { name?: string; names?: { form: string } }[] }[];
        extends?: { type: string; children?: { name?: string; names?: { form: string } }[] }[];
      };
      for (const t of [...(doc.types ?? []), ...(doc.extends ?? [])]) {
        for (const c of t.children ?? []) {
          if (c.names !== undefined) found.add(`${t.type} @${c.name} ${c.names.form}`);
        }
      }
    }
    expect([...found].sort()).toEqual([
      "field @column schema.table.column",
      "object @collectionName collection",
      "source @table schema.table",
      "source @view schema.view",
    ]);
  });
});

describe("definition schema — the reference facet", () => {
  test("a full facet on a string attr is accepted", () => {
    const doc = withAttr({
      ref: {
        targetType: "resource",
        targetSubTypes: ["rdb"],
        sameSystem: true,
        errorCode: "ERR_REF_UNRESOLVED",
        wrongSystemCode: "ERR_GRANT_CROSSES_SYSTEM",
      },
    });
    expect(errorsOf(doc)).toBe("");
  });

  test("within names a sibling reference attribute, and is never used with sameSystem or fieldPath", () => {
    expect(errorsOf(withAttr({ ref: { targetType: "operation", within: "api" } }))).toBe("");
    expect(errorsOf(withAttr({ ref: { targetType: "operation", within: "" } }))).not.toBe("");
    expect(
      errorsOf(withAttr({ ref: { targetType: "operation", within: "api", sameSystem: true, wrongSystemCode: "ERR_X" } })),
    ).not.toBe("");
    expect(errorsOf(withAttr({ ref: { targetType: "operation", within: "api", fieldPath: true } }))).not.toBe("");
  });

  test("the minimal facet is targetType alone", () => {
    expect(errorsOf(withAttr({ ref: { targetType: "role" } }))).toBe("");
  });

  test("a list-valued string attr may carry the facet", () => {
    expect(errorsOf(withAttr({ isArray: true, ref: { targetType: "location" } }))).toBe("");
  });

  test("a fieldPath facet (an existing descriptor's shape) is accepted", () => {
    const doc = withAttr({ ref: { targetType: "object", fieldPath: true, errorCode: "ERR_INVALID_REFERENCE" } });
    expect(errorsOf(doc)).toBe("");
  });

  test("targetType is required", () => {
    expect(errorsOf(withAttr({ ref: { targetSubTypes: ["rdb"] } }))).not.toBe("");
  });

  test("targetType may not be the wildcard", () => {
    expect(errorsOf(withAttr({ ref: { targetType: "*" } }))).not.toBe("");
  });

  test("targetType may list two or more distinct types", () => {
    expect(errorsOf(withAttr({ ref: { targetType: ["organization", "system"] } }))).toBe("");
    expect(errorsOf(withAttr({ ref: { targetType: ["system", "organization", "app"] } }))).toBe("");
  });

  test("a targetType list may not be short, repeat, or hold the wildcard", () => {
    expect(errorsOf(withAttr({ ref: { targetType: [] } }))).not.toBe("");
    expect(errorsOf(withAttr({ ref: { targetType: ["organization"] } }))).not.toBe("");
    expect(errorsOf(withAttr({ ref: { targetType: ["system", "system"] } }))).not.toBe("");
    expect(errorsOf(withAttr({ ref: { targetType: ["system", "*"] } }))).not.toBe("");
    expect(errorsOf(withAttr({ ref: { targetType: ["system", ""] } }))).not.toBe("");
  });

  test("targetSubTypes may not be empty, repeat, or hold the wildcard", () => {
    expect(errorsOf(withAttr({ ref: { targetType: "resource", targetSubTypes: [] } }))).not.toBe("");
    expect(errorsOf(withAttr({ ref: { targetType: "resource", targetSubTypes: ["rdb", "rdb"] } }))).not.toBe("");
    expect(errorsOf(withAttr({ ref: { targetType: "resource", targetSubTypes: ["*"] } }))).not.toBe("");
  });

  test("an unknown facet key is refused", () => {
    expect(errorsOf(withAttr({ ref: { targetType: "resource", targetSubType: "rdb" } }))).not.toBe("");
  });

  test("sameSystem requires wrongSystemCode", () => {
    expect(errorsOf(withAttr({ ref: { targetType: "role", sameSystem: true } }))).not.toBe("");
  });

  test("wrongSystemCode without sameSystem is refused", () => {
    expect(errorsOf(withAttr({ ref: { targetType: "role", wrongSystemCode: "ERR_X" } }))).not.toBe("");
    expect(
      errorsOf(withAttr({ ref: { targetType: "role", sameSystem: false, wrongSystemCode: "ERR_X" } })),
    ).not.toBe("");
  });

  test("fieldPath and sameSystem do not combine", () => {
    const doc = withAttr({
      ref: { targetType: "object", fieldPath: true, sameSystem: true, wrongSystemCode: "ERR_X" },
    });
    expect(errorsOf(doc)).not.toBe("");
  });

  test("error codes must look like loader codes", () => {
    expect(errorsOf(withAttr({ ref: { targetType: "role", errorCode: "not a code" } }))).not.toBe("");
  });

  test("the facet is refused on a non-string attr", () => {
    expect(errorsOf(withAttr({ subType: "boolean", ref: { targetType: "role" } }))).not.toBe("");
  });

  test("the facet is refused on a structural child", () => {
    const doc = {
      provider: "test",
      types: [
        {
          type: "role",
          subType: "service",
          description: "test",
          children: [{ type: "grant", subType: "*", name: "*", min: 0, max: null, ref: { targetType: "resource" } }],
        },
      ],
    };
    expect(errorsOf(doc)).not.toBe("");
  });

  test("the facet is accepted in an extends entry", () => {
    const doc = {
      provider: "test",
      extends: [
        {
          type: "source",
          subType: "rdb",
          children: [{ type: "attr", subType: "string", name: "resource", min: 0, max: 1, ref: { targetType: "resource", targetSubTypes: ["rdb"] } }],
        },
      ],
    };
    expect(errorsOf(doc)).toBe("");
  });
});
