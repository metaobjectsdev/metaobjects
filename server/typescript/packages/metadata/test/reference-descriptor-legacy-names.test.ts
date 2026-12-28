// The 1.3.6 descriptor names still work — the rename-compat contract.
//
// 1.4.0 renamed two settings of the reference descriptors a provider sets in code:
// `targetSubType` (one name) became `targetSubTypes` (a list), and `dottedFieldPath`
// became `fieldPath`. The loader ignored the old names without a word, so a provider
// that was right on 1.3.6 failed to load its own model with a misleading
// "does not resolve" — the subtype constraint and the field-path split were silently
// dropped. The loader reads the old names as the new ones (in one place, where the
// descriptors are collected), so a working provider keeps working: the same descriptor
// loads a right model, and still refuses a wrong entity and a non-entity with the
// provider's own error code. Both spellings with the same meaning are fine; in
// conflict the load errors, naming the attribute and both settings.

import { describe, it, expect } from "bun:test";
import { MetaDataLoader } from "../src/loader/meta-data-loader.js";
import { InMemoryStringSource } from "../src/loader/meta-data-source.js";
import { composeRegistry, type MetaDataTypeProvider } from "../src/provider.js";
import { coreProviders } from "../src/core-types.js";
import { TypeId, type TypeDefinition, type TypeRegistry } from "../src/registry.js";
import { MetaData } from "../src/shared/meta-data.js";
import { CHILD_RULE_WILDCARD } from "../src/shared/structural.js";
import { TYPE_METADATA, SUBTYPE_ROOT } from "../src/shared/base-types.js";
import type { ReferenceDescriptor } from "../src/validation-types.js";

class EntryNode extends MetaData {}
class StampNode extends MetaData {}

const OWNER_CODE = "ERR_LEDGER_OWNER_REF";

/** The descriptor exactly as 1.3.6 allowed it: `targetSubType` (one name),
 *  `dottedFieldPath`, and the then-required errorCode — the old names verbatim. */
const LEGACY_DESCRIPTOR: ReferenceDescriptor = {
  attr: "owner",
  targetType: "object",
  targetSubType: "entity",
  dottedFieldPath: true,
  errorCode: OWNER_CODE,
};

/** A provider in exactly the form 1.3.6 allowed: the legacy descriptor verbatim on a
 *  string attribute whose value holds `Entity.field`. */
function providerWith(descriptor: ReferenceDescriptor): MetaDataTypeProvider {
  return {
    id: "fake-ledger-legacy",
    description: "A downstream provider whose reference descriptor uses the 1.3.6 names.",
    registerTypes(registry: TypeRegistry): void {
      registry.register({
        typeId: new TypeId("ledger", "entry"),
        description: "A ledger entry whose @owner holds `Entity.field`.",
        factory: (typeId, name) => new EntryNode(typeId, name),
        childRules: [],
        attributes: [],
        references: [descriptor],
      } satisfies TypeDefinition);
      registry.register({
        typeId: new TypeId("ledger", "stamp"),
        description: "A top-level node that is not an object — a target that is not an entity.",
        factory: (typeId, name) => new StampNode(typeId, name),
        childRules: [],
        attributes: [],
      } satisfies TypeDefinition);
      // License the new top-level type under metadata.root (its child rules are closed).
      registry.extend(TYPE_METADATA, SUBTYPE_ROOT, {
        childRules: [
          { childType: "ledger", childSubType: CHILD_RULE_WILDCARD, childName: CHILD_RULE_WILDCARD },
        ],
      });
    },
  };
}

async function loadWith(provider: MetaDataTypeProvider, model: string) {
  const registry = composeRegistry([...coreProviders, provider]);
  const loader = new MetaDataLoader({ registry, strict: false });
  const { errors } = await loader.load([
    new InMemoryStringSource(model, { id: "app.yaml", format: "yaml" }),
  ]);
  return errors.map((e) => ({ code: (e as { code?: string }).code ?? "", message: e.message }));
}

/** A right model: @owner is `Order.orderNo`, and Order is an object.entity. */
const RIGHT_MODEL = `
metadata.root:
  package: app
  children:
    - object.entity:
        name: Order
        children:
          - field.string: { name: orderNo }
          - identity.primary: { fields: [orderNo] }
          - ledger.entry:
              name: first
              owner: Order.orderNo
`;

/** A wrong entity: the owner is an object, but not an entity (a value object). */
const WRONG_ENTITY_MODEL = `
metadata.root:
  package: app
  children:
    - object.value: { name: Money, children: [ { field.string: { name: cents } } ] }
    - object.entity:
        name: Order
        children:
          - field.string: { name: orderNo }
          - identity.primary: { fields: [orderNo] }
          - ledger.entry:
              name: first
              owner: Money.cents
`;

/** A non-entity: the owner names a top-level node that is not an object at all. */
const NON_ENTITY_MODEL = `
metadata.root:
  package: app
  children:
    - ledger.stamp: { name: Wax }
    - object.entity:
        name: Order
        children:
          - field.string: { name: orderNo }
          - identity.primary: { fields: [orderNo] }
          - ledger.entry:
              name: first
              owner: Wax.seal
`;

describe("reference descriptors set in code — the 1.3.6 names still work", () => {
  it("a 1.3.6 descriptor (targetSubType + dottedFieldPath) loads a right model", async () => {
    const errors = await loadWith(providerWith(LEGACY_DESCRIPTOR), RIGHT_MODEL);
    expect(errors).toEqual([]);
  });

  it("the same descriptor refuses a wrong entity with its own error code", async () => {
    const errors = await loadWith(providerWith(LEGACY_DESCRIPTOR), WRONG_ENTITY_MODEL);
    expect(errors.map((e) => e.code)).toEqual([OWNER_CODE]);
    // The subtype constraint came from the legacy name: the message says what the
    // value resolved to and what it must be — not a misleading "does not resolve".
    expect(errors[0]!.message).toContain('resolves to object.value "Money"');
    expect(errors[0]!.message).toContain("not an object.entity");
  });

  it("the same descriptor refuses a non-entity with its own error code", async () => {
    const errors = await loadWith(providerWith(LEGACY_DESCRIPTOR), NON_ENTITY_MODEL);
    expect(errors.map((e) => e.code)).toEqual([OWNER_CODE]);
    // The field-path split came from the legacy name: only the top-level owner is
    // resolved, and the message names the node the owner actually is.
    expect(errors[0]!.message).toContain('names ledger.stamp "Wax"');
    expect(errors[0]!.message).toContain("not an object.entity");
  });

  it("an unresolved single-type subtype reference keeps the indefinite article", async () => {
    const missing = NON_ENTITY_MODEL.replace("owner: Wax.seal", "owner: Missing.id");
    const errors = await loadWith(providerWith(LEGACY_DESCRIPTOR), missing);
    expect(errors.map((e) => e.code)).toEqual([OWNER_CODE]);
    expect(errors[0]!.message).toContain("does not resolve to an object.entity.");
  });

  it("both spellings with the same meaning are fine", async () => {
    const both: ReferenceDescriptor = {
      attr: "owner",
      targetType: "object",
      targetSubType: "entity",
      targetSubTypes: ["entity"],
      dottedFieldPath: true,
      fieldPath: true,
      errorCode: OWNER_CODE,
    };
    const errors = await loadWith(providerWith(both), RIGHT_MODEL);
    expect(errors).toEqual([]);
  });

  it("conflicting spellings error, naming the attribute and both settings", async () => {
    const conflicting: ReferenceDescriptor = {
      attr: "owner",
      targetType: "object",
      targetSubType: "group",
      targetSubTypes: ["entity"],
      dottedFieldPath: false,
      fieldPath: true,
      errorCode: OWNER_CODE,
    };
    // The model itself is right; the descriptor is what conflicts. The new names
    // win for enforcement (fieldPath + ["entity"]), so the ONLY errors are the two
    // conflicts — each naming the attribute and both of its settings.
    const errors = await loadWith(providerWith(conflicting), RIGHT_MODEL);
    expect(errors.map((e) => e.code)).toEqual(["ERR_BAD_ATTR_VALUE", "ERR_BAD_ATTR_VALUE"]);
    const messages = errors.map((e) => e.message).join("\n");
    expect(messages).toContain('"owner"');
    expect(messages).toContain('targetSubType "group"');
    expect(messages).toContain('targetSubTypes ["entity"]');
    expect(messages).toContain("dottedFieldPath false");
    expect(messages).toContain("fieldPath true");
    expect(messages).toContain("targetSubTypes replaces targetSubType");
    expect(messages).toContain("fieldPath replaces dottedFieldPath");
  });
});