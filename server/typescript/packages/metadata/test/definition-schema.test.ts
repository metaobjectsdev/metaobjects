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
// No reader reads `ref` yet; each port's spec reader learns it in its own change.

import { describe, test, expect } from "bun:test";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import Ajv2020 from "ajv/dist/2020";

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
  test("spec/metamodel holds the 22 core definition files", () => {
    expect(definitionFiles.length).toBe(22);
  });

  for (const file of definitionFiles) {
    test(`${file} validates unchanged`, () => {
      const doc = JSON.parse(readFileSync(join(specDir, file), "utf-8"));
      expect(errorsOf(doc)).toBe("");
    });
  }

  test("no existing definition file uses the reference facet yet", () => {
    for (const file of definitionFiles) {
      const doc = JSON.parse(readFileSync(join(specDir, file), "utf-8")) as {
        types?: { children?: object[] }[];
        extends?: { children?: object[] }[];
      };
      const children = [...(doc.types ?? []), ...(doc.extends ?? [])].flatMap((t) => t.children ?? []);
      expect(children.filter((c) => "ref" in c)).toEqual([]);
    }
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
