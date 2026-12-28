// FR-010 metamodel attrs — cross-port parity.
//
// Registers the FR-010 field-teaching + prompt-presentation vocabulary in the TS
// loader, matching the Java pilot / C# port:
//   - @promptStyle  : closed enum (guide|inline|exampleOnly) on template.prompt ONLY
//                     (ADR-0052 moved it off template.output), enforced via
//                     allowedValues like @format. Default "guide".
//   - @responseFormat : closed enum (json|xml) on template.prompt ONLY (ADR-0053) —
//                     the syntax of the model's REPLY, distinct from @format, which
//                     is the syntax of the rendered prompt BODY. Default "json".
//   - @example      : free-text string on any field (commonFieldAttrs).
//   - @instruction  : free-text string on any field (commonFieldAttrs).
//   - @enumAlias    : properties (map) on field.enum — off-vocab → canonical member.
//   - @enumDoc      : properties (map) on field.enum — member → human doc.

import { describe, it, expect } from "bun:test";
import { MetaDataLoader } from "../src/loader/meta-data-loader.js";
import { InMemoryStringSource } from "../src/loader/meta-data-source.js";
import { composeRegistry } from "../src/provider.js";
import { coreProviders } from "../src/core-types.js";
import { MetaObject } from "../src/core/object/meta-object.js";
import { MetaField } from "../src/core/field/meta-field.js";
import {
  TYPE_FIELD,
  TYPE_TEMPLATE,
  TEMPLATE_SUBTYPE_OUTPUT,
  TEMPLATE_SUBTYPE_PROMPT,
  TEMPLATE_ATTR_PROMPT_STYLE,
  TEMPLATE_ATTR_FORMAT,
  TEMPLATE_ATTR_RESPONSE_FORMAT,
  RESPONSE_FORMAT_JSON,
  RESPONSE_FORMAT_XML,
  RESPONSE_FORMAT_DEFAULT,
  PROMPT_STYLE_GUIDE,
  PROMPT_STYLE_INLINE,
  PROMPT_STYLE_EXAMPLE_ONLY,
  PROMPT_STYLE_DEFAULT,
  FIELD_SUBTYPE_ENUM,
  FIELD_SUBTYPE_STRING,
  FIELD_ATTR_ENUM_ALIAS,
  FIELD_ATTR_ENUM_DOC,
  FIELD_ATTR_EXAMPLE,
  FIELD_ATTR_INSTRUCTION,
  ATTR_SUBTYPE_STRING,
  ATTR_SUBTYPE_PROPERTIES,
} from "../src/index.js";

async function load(doc: unknown) {
  const loader = new MetaDataLoader();
  return loader.load([new InMemoryStringSource(JSON.stringify(doc), { id: "meta.ai.json" })]);
}

function registry() {
  return composeRegistry(coreProviders);
}

function codes(errors: readonly unknown[]): (string | undefined)[] {
  return errors.map((e) => (e as { code?: string }).code);
}

// ---------------------------------------------------------------------------
// @promptStyle — registered on template.PROMPT, closed enum, default guide.
//
// ADR-0052 moved it off template.output. It governs a fragment that instructs an
// LLM how to format its reply, so its home was the subtype defined as "every
// rendered artifact OTHER than an LLM prompt" — a contradiction visible in the
// attribute's own description. Alongside it, ADR-0053's @responseFormat.
// ---------------------------------------------------------------------------

describe("FR-010 @promptStyle — template.prompt (ADR-0052)", () => {
  it("is registered as a closed enum with default 'guide'", () => {
    const def = registry().find(TYPE_TEMPLATE, TEMPLATE_SUBTYPE_PROMPT);
    expect(def).toBeDefined();
    const ps = def!.attributes.find((a) => a.name === TEMPLATE_ATTR_PROMPT_STYLE);
    expect(ps).toBeDefined();
    expect(ps!.required).toBe(false);
    expect(ps!.default).toBe(PROMPT_STYLE_DEFAULT);
    expect(new Set(ps!.allowedValues)).toEqual(
      new Set([PROMPT_STYLE_GUIDE, PROMPT_STYLE_INLINE, PROMPT_STYLE_EXAMPLE_ONLY]),
    );
  });

  it("is NOT carried by template.output (which is outbound only and parses nothing)", () => {
    const def = registry().find(TYPE_TEMPLATE, TEMPLATE_SUBTYPE_OUTPUT);
    expect(def).toBeDefined();
    expect(def!.attributes.map((a) => a.name)).not.toContain(TEMPLATE_ATTR_PROMPT_STYLE);
  });

  it("loads template.prompt with a valid @promptStyle", async () => {
    const { root, errors } = await load({
      "metadata.root": {
        package: "acme::ai",
        children: [
          {
            "object.value": {
              name: "AskPayload",
              children: [{ "field.string": { name: "question" } }],
            },
          },
          {
            "object.value": {
              name: "AnswerPayload",
              children: [{ "field.string": { name: "text" } }],
            },
          },
          {
            "template.prompt": {
              name: "ask",
              "@payloadRef": "AskPayload",
              "@responseRef": "AnswerPayload",
              "@textRef": "ai/ask",
              "@format": "text",
              "@promptStyle": "inline",
            },
          },
        ],
      },
    });
    expect(errors).toHaveLength(0);
    const tmpl = root
      .ownChildren()
      .find((c) => c.type === TYPE_TEMPLATE && c.subType === TEMPLATE_SUBTYPE_PROMPT);
    expect(tmpl).toBeDefined();
    expect(tmpl!.ownAttr(TEMPLATE_ATTR_PROMPT_STYLE)).toBe(PROMPT_STYLE_INLINE);
  });

  it("emits ERR_BAD_ATTR_VALUE for a bad @promptStyle value", async () => {
    const { errors } = await load({
      "metadata.root": {
        package: "acme::ai",
        children: [
          {
            "object.value": {
              name: "AskPayload",
              children: [{ "field.string": { name: "question" } }],
            },
          },
          {
            "template.prompt": {
              name: "ask",
              "@payloadRef": "AskPayload",
              "@textRef": "ai/ask",
              "@format": "text",
              "@promptStyle": "bogus",
            },
          },
        ],
      },
    });
    const err = errors.find(
      (e) =>
        (e as { code?: string }).code === "ERR_BAD_ATTR_VALUE" &&
        (e as { message?: string }).message?.includes("promptStyle"),
    );
    expect(err).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// @responseFormat — ADR-0053. The syntax of the model's REPLY, on template.prompt.
// ---------------------------------------------------------------------------

describe("ADR-0053 @responseFormat — template.prompt", () => {
  it("is registered as a json|xml closed enum defaulting to json", () => {
    const def = registry().find(TYPE_TEMPLATE, TEMPLATE_SUBTYPE_PROMPT);
    expect(def).toBeDefined();
    const rf = def!.attributes.find((a) => a.name === TEMPLATE_ATTR_RESPONSE_FORMAT);
    expect(rf).toBeDefined();
    expect(rf!.required).toBe(false);
    expect(rf!.default).toBe(RESPONSE_FORMAT_DEFAULT);
    // Deliberately TWO members, not TEMPLATE_FORMATS' seven: the rest are
    // reserved-not-registered until a shipping consumer dispatches on them.
    expect(new Set(rf!.allowedValues)).toEqual(
      new Set([RESPONSE_FORMAT_JSON, RESPONSE_FORMAT_XML]),
    );
  });

  it("is NOT carried by template.output (an output has no reply to parse)", () => {
    const def = registry().find(TYPE_TEMPLATE, TEMPLATE_SUBTYPE_OUTPUT);
    expect(def).toBeDefined();
    expect(def!.attributes.map((a) => a.name)).not.toContain(TEMPLATE_ATTR_RESPONSE_FORMAT);
  });

  it("accepts a text-bodied prompt whose reply is XML — the shape @format alone could not express", async () => {
    const { root, errors } = await load({
      "metadata.root": {
        package: "acme::ai",
        children: [
          {
            "object.value": {
              name: "AskPayload",
              children: [{ "field.string": { name: "question" } }],
            },
          },
          {
            "object.value": {
              name: "AnswerPayload",
              children: [{ "field.string": { name: "text" } }],
            },
          },
          {
            "template.prompt": {
              name: "ask",
              "@payloadRef": "AskPayload",
              "@responseRef": "AnswerPayload",
              "@textRef": "ai/ask",
              "@format": "text",
              "@responseFormat": "xml",
            },
          },
        ],
      },
    });
    expect(errors).toHaveLength(0);
    const tmpl = root
      .ownChildren()
      .find((c) => c.type === TYPE_TEMPLATE && c.subType === TEMPLATE_SUBTYPE_PROMPT);
    expect(tmpl!.ownAttr(TEMPLATE_ATTR_FORMAT)).toBe("text");
    expect(tmpl!.ownAttr(TEMPLATE_ATTR_RESPONSE_FORMAT)).toBe(RESPONSE_FORMAT_XML);
  });

  it("emits ERR_BAD_ATTR_VALUE for a @responseFormat outside the closed set", async () => {
    const { errors } = await load({
      "metadata.root": {
        package: "acme::ai",
        children: [
          {
            "object.value": {
              name: "AskPayload",
              children: [{ "field.string": { name: "question" } }],
            },
          },
          {
            "template.prompt": {
              name: "ask",
              "@payloadRef": "AskPayload",
              "@textRef": "ai/ask",
              // "markdown" is a legal @format but NOT a legal @responseFormat —
              // nothing dispatches on it inbound (ADR-0053).
              "@responseFormat": "markdown",
            },
          },
        ],
      },
    });
    const err = errors.find(
      (e) =>
        (e as { code?: string }).code === "ERR_BAD_ATTR_VALUE" &&
        (e as { message?: string }).message?.includes("responseFormat"),
    );
    expect(err).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// @enumAlias / @enumDoc — properties maps on field.enum.
// @example / @instruction — strings on any field.
// ---------------------------------------------------------------------------

describe("FR-010 field-teaching attrs — registration", () => {
  it("registers @enumAlias / @enumDoc (properties) + @example / @instruction (string) on field.enum", () => {
    const def = registry().find(TYPE_FIELD, FIELD_SUBTYPE_ENUM);
    expect(def).toBeDefined();
    const byName = new Map(def!.attributes.map((a) => [a.name, a]));
    expect(byName.get(FIELD_ATTR_ENUM_ALIAS)?.valueType).toBe(ATTR_SUBTYPE_PROPERTIES);
    expect(byName.get(FIELD_ATTR_ENUM_DOC)?.valueType).toBe(ATTR_SUBTYPE_PROPERTIES);
    expect(byName.get(FIELD_ATTR_EXAMPLE)?.valueType).toBe(ATTR_SUBTYPE_STRING);
    expect(byName.get(FIELD_ATTR_INSTRUCTION)?.valueType).toBe(ATTR_SUBTYPE_STRING);
  });

  it("registers @example / @instruction on a plain string field (they live on commonFieldAttrs)", () => {
    const def = registry().find(TYPE_FIELD, FIELD_SUBTYPE_STRING);
    expect(def).toBeDefined();
    const names = new Set(def!.attributes.map((a) => a.name));
    expect(names).toContain(FIELD_ATTR_EXAMPLE);
    expect(names).toContain(FIELD_ATTR_INSTRUCTION);
  });

  it("does NOT register @enumAlias / @enumDoc on a non-enum field", () => {
    const def = registry().find(TYPE_FIELD, FIELD_SUBTYPE_STRING);
    const names = new Set(def!.attributes.map((a) => a.name));
    expect(names).not.toContain(FIELD_ATTR_ENUM_ALIAS);
    expect(names).not.toContain(FIELD_ATTR_ENUM_DOC);
  });
});

describe("FR-010 field-teaching attrs — loading + round-trip", () => {
  it("loads a field.enum with @enumAlias / @enumDoc / @example / @instruction", async () => {
    const { root, errors } = await load({
      "metadata.root": {
        package: "acme::ai",
        children: [
          {
            "object.value": {
              name: "AnswerPayload",
              children: [
                {
                  "field.enum": {
                    name: "confidence",
                    "@values": ["HIGH", "LOW"],
                    "@enumAlias": { hi: "HIGH", lo: "LOW" },
                    "@enumDoc": { HIGH: "Directly supported.", LOW: "A guess." },
                    "@example": "HIGH",
                    "@instruction": "Pick one.",
                  },
                },
              ],
            },
          },
        ],
      },
    });
    expect(errors).toHaveLength(0);

    const obj = root.ownChildren().find((c) => c.name === "AnswerPayload") as MetaObject;
    const field = obj.findField("confidence");
    expect(field).toBeInstanceOf(MetaField);
    expect(field!.subType).toBe(FIELD_SUBTYPE_ENUM);

    const alias = field!.ownAttr(FIELD_ATTR_ENUM_ALIAS) as Record<string, unknown>;
    expect(alias.hi).toBe("HIGH");
    expect(alias.lo).toBe("LOW");

    const doc = field!.ownAttr(FIELD_ATTR_ENUM_DOC) as Record<string, unknown>;
    expect(doc.HIGH).toBe("Directly supported.");
    expect(doc.LOW).toBe("A guess.");

    expect(field!.ownAttr(FIELD_ATTR_EXAMPLE)).toBe("HIGH");
    expect(field!.ownAttr(FIELD_ATTR_INSTRUCTION)).toBe("Pick one.");
  });

  it("emits ERR_BAD_ATTR_VALUE when @enumAlias is not a map", async () => {
    const { errors } = await load({
      "metadata.root": {
        package: "acme::ai",
        children: [
          {
            "object.value": {
              name: "AnswerPayload",
              children: [
                {
                  "field.enum": {
                    name: "confidence",
                    "@values": ["HIGH", "LOW"],
                    "@enumAlias": "not-a-map",
                  },
                },
              ],
            },
          },
        ],
      },
    });
    const err = errors.find(
      (e) =>
        (e as { code?: string }).code === "ERR_BAD_ATTR_VALUE" &&
        (e as { message?: string }).message?.includes("enumAlias"),
    );
    expect(err).toBeDefined();
    expect(codes(errors)).toContain("ERR_BAD_ATTR_VALUE");
  });

  it("refuses a list value inside @enumDoc / @enumAlias / @stringValueMap (inline, attr.properties child, overlay, YAML)", async () => {
    const { MetaDataLoader } = await import("../src/loader/meta-data-loader.js");
    const { InMemoryStringSource } = await import("../src/loader/meta-data-source.js");

    // 1. Inline JSON @enumDoc with a list
    const inlineRes = await load({
      "metadata.root": {
        package: "acme::ai",
        children: [
          {
            "object.value": {
              name: "AnswerPayload",
              children: [
                {
                  "field.enum": {
                    name: "confidence",
                    "@values": ["HIGH", "LOW"],
                    "@enumDoc": { HIGH: ["Directly supported.", "Verified."], LOW: "A guess." },
                  },
                },
              ],
            },
          },
        ],
      },
    });
    expect(codes(inlineRes.errors)).toEqual(["ERR_BAD_ATTR_VALUE"]);
    expect(inlineRes.errors[0]!.message).toContain("field.enum 'confidence'");
    expect(inlineRes.errors[0]!.message).toContain("@enumDoc");
    expect(inlineRes.errors[0]!.message).toContain("'HIGH'");
    expect(inlineRes.errors[0]!.message).toContain("single text, number or true/false");

    // 2. Explicit attr.properties child for declared @enumAlias with a list
    const childRes = await load({
      "metadata.root": {
        package: "acme::ai",
        children: [
          {
            "object.value": {
              name: "AnswerPayload",
              children: [
                {
                  "field.enum": {
                    name: "confidence",
                    "@values": ["HIGH", "LOW"],
                    children: [
                      {
                        "attr.properties": {
                          name: "enumAlias",
                          value: { hi: ["HIGH", "VERY_HIGH"] },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    });
    expect(codes(childRes.errors)).toEqual(["ERR_BAD_ATTR_VALUE"]);
    expect(childRes.errors[0]!.message).toContain("field.enum 'confidence'");
    expect(childRes.errors[0]!.message).toContain("@enumAlias");
    expect(childRes.errors[0]!.message).toContain("'hi'");
    expect(childRes.errors[0]!.message).toContain("single text, number or true/false");

    // 3. @stringValueMap with a list emits one ERR_BAD_ATTR_VALUE naming the key
    const svmRes = await load({
      "metadata.root": {
        package: "acme::ai",
        children: [
          {
            "object.value": {
              name: "AnswerPayload",
              children: [
                {
                  "field.enum": {
                    name: "confidence",
                    "@values": ["HIGH", "LOW"],
                    "@stringValueMap": { HIGH: ["hi"], LOW: "lo" },
                  },
                },
              ],
            },
          },
        ],
      },
    });
    expect(codes(svmRes.errors)).toEqual(["ERR_BAD_ATTR_VALUE"]);
    expect(svmRes.errors[0]!.message).toContain("@stringValueMap");
    expect(svmRes.errors[0]!.message).toContain("'HIGH'");
    expect(svmRes.errors[0]!.message).toContain("single text, number or true/false");

    // 4. Overlay file adding @enumDoc with a list
    const overlayLoader = new MetaDataLoader({ strict: true });
    const overlayRes = await overlayLoader.load([
      new InMemoryStringSource(
        JSON.stringify({
          "metadata.root": {
            package: "acme::ai",
            children: [
              {
                "object.value": {
                  name: "AnswerPayload",
                  children: [{ "field.enum": { name: "confidence", "@values": ["HIGH", "LOW"] } }],
                },
              },
            ],
          },
        }),
        { id: "meta.base.json" },
      ),
      new InMemoryStringSource(
        JSON.stringify({
          "metadata.root": {
            package: "acme::ai",
            children: [
              {
                "object.value": {
                  name: "AnswerPayload",
                  overlay: true,
                  children: [
                    {
                      "field.enum": {
                        name: "confidence",
                        overlay: true,
                        "@enumDoc": { HIGH: ["a", "b"] },
                      },
                    },
                  ],
                },
              },
            ],
          },
        }),
        { id: "meta.overlay.json" },
      ),
    ]);
    expect(codes(overlayRes.errors)).toEqual(["ERR_BAD_ATTR_VALUE"]);
    expect(overlayRes.errors[0]!.message).toContain("'HIGH'");

    // 5. YAML inline enumDoc with a list
    const yamlLoader = new MetaDataLoader({ strict: true });
    const yamlRes = await yamlLoader.load([
      new InMemoryStringSource(
        [
          "metadata:",
          "  package: acme::ai",
          "  children:",
          "    - object.value:",
          "        name: AnswerPayload",
          "        children:",
          "          - field.enum:",
          "              name: confidence",
          "              values: [HIGH, LOW]",
          "              enumDoc:",
          "                HIGH: [a, b]",
          "                LOW: A guess.",
        ].join("\n"),
        { id: "meta.ai.yaml", format: "yaml" },
      ),
    ]);
    expect(codes(yamlRes.errors)).toEqual(["ERR_BAD_ATTR_VALUE"]);
    expect(yamlRes.errors[0]!.message).toContain("field.enum 'confidence'");
    expect(yamlRes.errors[0]!.message).toContain("@enumDoc");
    expect(yamlRes.errors[0]!.message).toContain("'HIGH'");

    // 6. Undeclared attr.properties bag stays free-form and still allows lists
    const bagRes = await load({
      "metadata.root": {
        package: "acme::ai",
        children: [
          {
            "object.value": {
              name: "Cli",
              children: [
                {
                  "attr.properties": {
                    name: "cli",
                    value: { bin: "tool", refused: ["add", "rm"] },
                  },
                },
              ],
            },
          },
        ],
      },
    });
    expect(bagRes.errors).toHaveLength(0);
  });

  it("refuses a nested object value inside @enumDoc / @enumAlias / @stringValueMap (inline, attr.properties child, overlay, YAML)", async () => {
    const { MetaDataLoader } = await import("../src/loader/meta-data-loader.js");
    const { InMemoryStringSource } = await import("../src/loader/meta-data-source.js");

    // 1. Inline JSON @enumDoc with a nested object
    const inlineRes = await load({
      "metadata.root": {
        package: "acme::ai",
        children: [
          {
            "object.value": {
              name: "AnswerPayload",
              children: [
                {
                  "field.enum": {
                    name: "confidence",
                    "@values": ["HIGH", "LOW"],
                    "@enumDoc": { HIGH: { short: "Direct", detail: "Verified." }, LOW: "A guess." },
                  },
                },
              ],
            },
          },
        ],
      },
    });
    expect(codes(inlineRes.errors)).toEqual(["ERR_BAD_ATTR_VALUE"]);
    expect(inlineRes.errors[0]!.message).toContain("field.enum 'confidence'");
    expect(inlineRes.errors[0]!.message).toContain("@enumDoc");
    expect(inlineRes.errors[0]!.message).toContain("'HIGH'");
    expect(inlineRes.errors[0]!.message).toContain("cannot be an object");
    expect(inlineRes.errors[0]!.message).toContain("single text, number or true/false");

    // 2. Explicit attr.properties child for declared @enumAlias with a nested object
    const childRes = await load({
      "metadata.root": {
        package: "acme::ai",
        children: [
          {
            "object.value": {
              name: "AnswerPayload",
              children: [
                {
                  "field.enum": {
                    name: "confidence",
                    "@values": ["HIGH", "LOW"],
                    children: [
                      {
                        "attr.properties": {
                          name: "enumAlias",
                          value: { hi: { target: "HIGH" } },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    });
    expect(codes(childRes.errors)).toEqual(["ERR_BAD_ATTR_VALUE"]);
    expect(childRes.errors[0]!.message).toContain("@enumAlias");
    expect(childRes.errors[0]!.message).toContain("'hi'");
    expect(childRes.errors[0]!.message).toContain("cannot be an object");

    // 3. @stringValueMap with a nested object emits one ERR_BAD_ATTR_VALUE
    const svmRes = await load({
      "metadata.root": {
        package: "acme::ai",
        children: [
          {
            "object.value": {
              name: "AnswerPayload",
              children: [
                {
                  "field.enum": {
                    name: "confidence",
                    "@values": ["HIGH", "LOW"],
                    "@stringValueMap": { HIGH: { db: "hi" }, LOW: "lo" },
                  },
                },
              ],
            },
          },
        ],
      },
    });
    expect(codes(svmRes.errors)).toEqual(["ERR_BAD_ATTR_VALUE"]);
    expect(svmRes.errors[0]!.message).toContain("@stringValueMap");
    expect(svmRes.errors[0]!.message).toContain("'HIGH'");
    expect(svmRes.errors[0]!.message).toContain("cannot be an object");

    // 4. Overlay file adding @enumDoc with a nested object
    const overlayLoader = new MetaDataLoader({ strict: true });
    const overlayRes = await overlayLoader.load([
      new InMemoryStringSource(
        JSON.stringify({
          "metadata.root": {
            package: "acme::ai",
            children: [
              {
                "object.value": {
                  name: "AnswerPayload",
                  children: [{ "field.enum": { name: "confidence", "@values": ["HIGH", "LOW"] } }],
                },
              },
            ],
          },
        }),
        { id: "meta.base.json" },
      ),
      new InMemoryStringSource(
        JSON.stringify({
          "metadata.root": {
            package: "acme::ai",
            children: [
              {
                "object.value": {
                  name: "AnswerPayload",
                  overlay: true,
                  children: [
                    {
                      "field.enum": {
                        name: "confidence",
                        overlay: true,
                        "@enumDoc": { HIGH: { summary: "Direct" } },
                      },
                    },
                  ],
                },
              },
            ],
          },
        }),
        { id: "meta.overlay.json" },
      ),
    ]);
    expect(codes(overlayRes.errors)).toEqual(["ERR_BAD_ATTR_VALUE"]);
    expect(overlayRes.errors[0]!.message).toContain("'HIGH'");
    expect(overlayRes.errors[0]!.message).toContain("cannot be an object");

    // 5. YAML inline enumDoc with a nested object
    const yamlLoader = new MetaDataLoader({ strict: true });
    const yamlRes = await yamlLoader.load([
      new InMemoryStringSource(
        [
          "metadata:",
          "  package: acme::ai",
          "  children:",
          "    - object.value:",
          "        name: AnswerPayload",
          "        children:",
          "          - field.enum:",
          "              name: confidence",
          "              values: [HIGH, LOW]",
          "              enumDoc:",
          "                HIGH:",
          "                  summary: Direct",
          "                LOW: A guess.",
        ].join("\n"),
        { id: "meta.ai.yaml", format: "yaml" },
      ),
    ]);
    expect(codes(yamlRes.errors)).toEqual(["ERR_BAD_ATTR_VALUE"]);
    expect(yamlRes.errors[0]!.message).toContain("field.enum 'confidence'");
    expect(yamlRes.errors[0]!.message).toContain("@enumDoc");
    expect(yamlRes.errors[0]!.message).toContain("'HIGH'");
    expect(yamlRes.errors[0]!.message).toContain("cannot be an object");

    // 6. Undeclared attr.properties bag stays free-form and allows nested objects, lists, and numbers
    const bagRes = await load({
      "metadata.root": {
        package: "acme::ai",
        children: [
          {
            "object.value": {
              name: "Cli",
              children: [
                {
                  "attr.properties": {
                    name: "cli",
                    value: { bin: "tool", retries: 3, refused: ["add", "rm"], nested: { mode: "fast" } },
                  },
                },
              ],
            },
          },
        ],
      },
    });
    expect(bagRes.errors).toHaveLength(0);
  });

  it("refuses a null value inside @enumDoc / @enumAlias / @stringValueMap (inline, attr.properties child, overlay, YAML)", async () => {
    const { MetaDataLoader } = await import("../src/loader/meta-data-loader.js");
    const { InMemoryStringSource } = await import("../src/loader/meta-data-source.js");

    // 1. Inline JSON @enumDoc with null
    const inlineRes = await load({
      "metadata.root": {
        package: "acme::ai",
        children: [
          {
            "object.value": {
              name: "AnswerPayload",
              children: [
                {
                  "field.enum": {
                    name: "confidence",
                    "@values": ["HIGH", "LOW"],
                    "@enumDoc": { HIGH: "Direct.", LOW: null },
                  },
                },
              ],
            },
          },
        ],
      },
    });
    expect(codes(inlineRes.errors)).toEqual(["ERR_BAD_ATTR_VALUE"]);
    expect(inlineRes.errors[0]!.message).toContain("field.enum 'confidence'");
    expect(inlineRes.errors[0]!.message).toContain("@enumDoc");
    expect(inlineRes.errors[0]!.message).toContain("'LOW'");
    expect(inlineRes.errors[0]!.message).toContain("cannot be empty (null)");
    expect(inlineRes.errors[0]!.message).toContain("single text, number or true/false");

    // 2. Explicit attr.properties child for declared @enumAlias with null
    const childRes = await load({
      "metadata.root": {
        package: "acme::ai",
        children: [
          {
            "object.value": {
              name: "AnswerPayload",
              children: [
                {
                  "field.enum": {
                    name: "confidence",
                    "@values": ["HIGH", "LOW"],
                    children: [
                      {
                        "attr.properties": {
                          name: "enumAlias",
                          value: { hi: null },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    });
    expect(codes(childRes.errors)).toEqual(["ERR_BAD_ATTR_VALUE"]);
    expect(childRes.errors[0]!.message).toContain("@enumAlias");
    expect(childRes.errors[0]!.message).toContain("'hi'");
    expect(childRes.errors[0]!.message).toContain("cannot be empty (null)");

    // 3. @stringValueMap with null emits one ERR_BAD_ATTR_VALUE
    const svmRes = await load({
      "metadata.root": {
        package: "acme::ai",
        children: [
          {
            "object.value": {
              name: "AnswerPayload",
              children: [
                {
                  "field.enum": {
                    name: "confidence",
                    "@values": ["HIGH", "LOW"],
                    "@stringValueMap": { HIGH: "hi", LOW: null },
                  },
                },
              ],
            },
          },
        ],
      },
    });
    expect(codes(svmRes.errors)).toEqual(["ERR_BAD_ATTR_VALUE"]);
    expect(svmRes.errors[0]!.message).toContain("@stringValueMap");
    expect(svmRes.errors[0]!.message).toContain("'LOW'");
    expect(svmRes.errors[0]!.message).toContain("cannot be empty (null)");

    // 4. Overlay file adding @enumDoc with null
    const overlayLoader = new MetaDataLoader({ strict: true });
    const overlayRes = await overlayLoader.load([
      new InMemoryStringSource(
        JSON.stringify({
          "metadata.root": {
            package: "acme::ai",
            children: [
              {
                "object.value": {
                  name: "AnswerPayload",
                  children: [{ "field.enum": { name: "confidence", "@values": ["HIGH", "LOW"] } }],
                },
              },
            ],
          },
        }),
        { id: "meta.base.json" },
      ),
      new InMemoryStringSource(
        JSON.stringify({
          "metadata.root": {
            package: "acme::ai",
            children: [
              {
                "object.value": {
                  name: "AnswerPayload",
                  overlay: true,
                  children: [
                    {
                      "field.enum": {
                        name: "confidence",
                        overlay: true,
                        "@enumDoc": { LOW: null },
                      },
                    },
                  ],
                },
              },
            ],
          },
        }),
        { id: "meta.overlay.json" },
      ),
    ]);
    expect(codes(overlayRes.errors)).toEqual(["ERR_BAD_ATTR_VALUE"]);
    expect(overlayRes.errors[0]!.message).toContain("'LOW'");
    expect(overlayRes.errors[0]!.message).toContain("cannot be empty (null)");

    // 5. YAML inline enumDoc with null
    const yamlLoader = new MetaDataLoader({ strict: true });
    const yamlRes = await yamlLoader.load([
      new InMemoryStringSource(
        [
          "metadata:",
          "  package: acme::ai",
          "  children:",
          "    - object.value:",
          "        name: AnswerPayload",
          "        children:",
          "          - field.enum:",
          "              name: confidence",
          "              values: [HIGH, LOW]",
          "              enumDoc:",
          "                HIGH: Direct.",
          "                LOW: null",
        ].join("\n"),
        { id: "meta.ai.yaml", format: "yaml" },
      ),
    ]);
    expect(codes(yamlRes.errors)).toEqual(["ERR_BAD_ATTR_VALUE"]);
    expect(yamlRes.errors[0]!.message).toContain("field.enum 'confidence'");
    expect(yamlRes.errors[0]!.message).toContain("@enumDoc");
    expect(yamlRes.errors[0]!.message).toContain("'LOW'");
    expect(yamlRes.errors[0]!.message).toContain("cannot be empty (null)");

    // 6. Undeclared attr.properties bag stays free-form and allows null
    const bagRes = await load({
      "metadata.root": {
        package: "acme::ai",
        children: [
          {
            "object.value": {
              name: "Cli",
              children: [
                {
                  "attr.properties": {
                    name: "cli",
                    value: { bin: "tool", empty: null },
                  },
                },
              ],
            },
          },
        ],
      },
    });
    expect(bagRes.errors).toHaveLength(0);
  });
});
