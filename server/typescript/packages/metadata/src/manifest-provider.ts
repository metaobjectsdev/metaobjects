// A provider built from a registry manifest (ADR-0071).
//
// `buildRegistryManifest` writes down every type, subtype and attribute a build knows.
// `providerFromManifest` is the way back: a provider that registers, in a second process,
// whatever that process does not already have. With it an ordinary MetaDataLoader reads a
// model written in a vocabulary whose provider code is not installed. There is no second
// loader, and strict loading stays strict: a word in neither vocabulary is still refused.
//
// The reader's own definition wins for a type it already has. Such a type only GAINS what
// the manifest adds to it: attributes it lacks, and placements it does not admit yet.

import { TYPE_ATTR, SUBTYPE_BASE, TYPE_IDENTITY } from "./shared/base-types.js";
import { CHILD_RULE_WILDCARD } from "./shared/structural.js";
import {
  ATTR_SUBTYPE_BOOLEAN,
  ATTR_SUBTYPE_DOUBLE,
  ATTR_SUBTYPE_INT,
  ATTR_SUBTYPE_LONG,
} from "./core/attr/attr-constants.js";
import { MetaAttr, type ValueError } from "./core/attr/meta-attr.js";
import { MetaIdentity } from "./core/identity/meta-identity.js";
import { toAttrValue } from "./data-converter.js";
import { MetaData, type AttrValue } from "./shared/meta-data.js";
import type { MetaDataTypeProvider } from "./provider.js";
import {
  applyProviderDefinition,
  defineProviderFromData,
  type ChildDef,
  type ExtendDef,
  type FactoryMap,
  type TypeDef,
} from "./provider-data.js";
import { childRuleMatches, type ChildRule, type TypeRegistry } from "./registry.js";
import type { ManifestAttr, ManifestChild, ManifestType, RegistryManifest } from "./registry-manifest.js";

/** The id of the provider `providerFromManifest` returns. */
export const MANIFEST_PROVIDER_ID = "metaobjects-carried-vocabulary";

/** A node of a type the reader has no class for: name, attributes and children, no behaviour. */
class CarriedNode extends MetaData {}

/**
 * An attribute value type the reader has no class for. The value is kept as written: the
 * code that knows its shape did not travel, so nothing here converts or judges it.
 */
class CarriedAttr extends MetaAttr {
  override coerce(raw: unknown): AttrValue {
    return typeof raw === "object" && raw !== null ? (raw as AttrValue) : toAttrValue(raw);
  }
  override validateValue(): ValueError[] {
    return [];
  }
}

type Factory = FactoryMap[string];

/**
 * A provider that registers every type, subtype and attribute in `manifest` that the
 * registry does not already have.
 *
 * List it LAST in `composeRegistry([...ownProviders, providerFromManifest(manifest)])`: what
 * the reader "already has" is what is registered when this provider's turn comes.
 *
 * What a manifest does not carry is code: a type's validator, its model rules and its own
 * node class. The sender's load has already run those checks.
 */
export function providerFromManifest(manifest: RegistryManifest): MetaDataTypeProvider {
  return {
    id: MANIFEST_PROVIDER_ID,
    description: "Vocabulary read from a registry manifest: the types and attributes this build does not have itself.",
    registerTypes: (registry) => registerManifest(registry, manifest),
  };
}

function registerManifest(registry: TypeRegistry, manifest: RegistryManifest): void {
  const isKnown = (t: ManifestType): boolean => registry.has(t.type, t.subType);
  const known = manifest.types.filter(isKnown);
  const unknown = manifest.types.filter((t) => !isKnown(t));

  // A common attribute whose name another provider already uses on some type cannot be
  // registered as common (ADR-0062). It is declared type by type instead.
  const heldNames = new Set(
    registry.allTypes().flatMap((id) => registry.attrsOf(id.type, id.subType).map((a) => a.name)),
  );
  const common = manifest.commonAttrs.filter((a) => !isCommon(registry, a.name));
  const perType = common.filter((a) => heldNames.has(a.name));

  const extensions: ExtendDef[] = [];
  for (const t of known) {
    const children = withCommon(t.attrs, perType)
      .filter((a) => mayAdd(registry, t.type, t.subType, a.name))
      // Optional whatever the sender said: the reader's type is complete without it (ADR-0050).
      .map((a) => attrChild(a, 0));
    if (children.length > 0) extensions.push({ type: t.type, subType: t.subType, children });
    const childRules = missingPlacements(registry.find(t.type, t.subType)?.childRules ?? [], t.children);
    if (childRules.length > 0) registry.extend(t.type, t.subType, { childRules });
  }
  const universal: TypeDef = {
    type: CHILD_RULE_WILDCARD,
    subType: CHILD_RULE_WILDCARD,
    description: "Common attributes read from the manifest.",
    children: common.filter((a) => !heldNames.has(a.name)).map((a) => attrChild(a, 0)),
  };
  applyProviderDefinition(registry, { provider: MANIFEST_PROVIDER_ID, types: [universal], extends: extensions }, {});
  registerUnknownTypes(registry, unknown, perType);

  for (const [type, subType] of Object.entries(manifest.defaultSubTypes)) {
    if (registry.defaultSubTypeOf(type) === undefined) registry.setDefaultSubType(type, subType);
  }
}

function registerUnknownTypes(
  registry: TypeRegistry,
  rows: readonly ManifestType[],
  perType: readonly ManifestAttr[],
): void {
  const factories: FactoryMap = {};
  const types: TypeDef[] = [];
  for (const row of rows) {
    factories[`${row.type}.${row.subType}`] = factoryFor(registry, row.type);
    types.push({
      type: row.type,
      subType: row.subType,
      description: row.description,
      ...(row.rules !== undefined ? { rules: row.rules } : {}),
      ...(row.example !== undefined ? { example: row.example } : {}),
      ...(row.whenToUse !== undefined ? { whenToUse: row.whenToUse } : {}),
      ...(row.implementedIn !== undefined ? { implementedIn: row.implementedIn } : {}),
      ...(row.ports !== undefined ? { ports: row.ports } : {}),
      ...(row.parents !== undefined ? { parents: row.parents } : {}),
      children: withCommon(row.attrs, perType)
        .filter((a) => !isCommon(registry, a.name))
        .map((a) => attrChild(a, a.required ? 1 : 0)),
    });
  }
  const placements = new Map(rows.map((row) => [`${row.type}.${row.subType}`, row.children.map(placementRule)]));
  for (const def of defineProviderFromData({ provider: MANIFEST_PROVIDER_ID, types }, factories)) {
    const { type, subType } = def.typeId;
    // A new subtype of a type the reader has carries that type's own attributes too. They
    // stay the reader's, as they do when a pack adds a subtype with `extendsBase`.
    const base = subType === SUBTYPE_BASE ? [] : registry.attrsOf(type, SUBTYPE_BASE);
    const attributes = def.attributes
      .map((a) => base.find((b) => b.name === a.name) ?? a)
      .filter((a) => base.includes(a) || mayAdd(registry, type, subType, a.name));
    registry.register({ ...def, attributes, childRules: placements.get(`${type}.${subType}`) ?? [] });
  }
}

/**
 * The class for a new subtype. For a type the reader has, it is the reader's own class for
 * that type, because the loader calls that class's methods on every node of the type. For a
 * type the reader has never seen, it is a plain node.
 */
function factoryFor(registry: TypeRegistry, type: string): Factory {
  if (type === TYPE_ATTR) return (typeId, name) => new CarriedAttr(typeId, name);
  const base = registry.find(type, SUBTYPE_BASE);
  if (base !== undefined) return base.factory;
  // The one type with a class per subtype and no `base` of its own.
  if (type === TYPE_IDENTITY) return (typeId, name) => new MetaIdentity(typeId, name);
  const sibling = registry.allSubTypesOf(type)[0];
  const def = sibling === undefined ? undefined : registry.find(type, sibling);
  return def?.factory ?? ((typeId, name) => new CarriedNode(typeId, name));
}

function isCommon(registry: TypeRegistry, name: string): boolean {
  return registry.getCommonAttrs().some((a) => a.name === name);
}

/** The row's attributes, plus each per-type common one the row does not declare itself. */
function withCommon(attrs: readonly ManifestAttr[], perType: readonly ManifestAttr[]): ManifestAttr[] {
  const own = new Set(attrs.map((a) => a.name));
  return [...attrs, ...perType.filter((a) => !own.has(a.name))];
}

/**
 * Whether this provider may put attribute `name` on the slot: nothing there or on every node
 * already has the name, and no other provider holds it on a related slot (the ownership rule
 * of ADR-0062, asked before the registry would refuse).
 */
function mayAdd(registry: TypeRegistry, type: string, subType: string, name: string): boolean {
  const has = (sub: string): boolean => registry.attrsOf(type, sub).some((a) => a.name === name);
  if (has(subType) || isCommon(registry, name)) return false;
  const related = subType === SUBTYPE_BASE ? registry.allSubTypesOf(type) : [SUBTYPE_BASE];
  return !related.some((sub) => {
    const owner = registry.attrOwner(type, sub, name);
    return owner !== undefined && owner !== MANIFEST_PROVIDER_ID;
  });
}

/** The manifest placements the reader's rules do not admit, narrowed to the new subtypes. */
function missingPlacements(rules: readonly ChildRule[], children: readonly ManifestChild[]): ChildRule[] {
  const out: ChildRule[] = [];
  for (const child of children) {
    const listed = typeof child.childSubType === "string" ? [child.childSubType] : child.childSubType;
    const missing = listed.filter(
      (subType) =>
        !rules.some((rule) => childRuleMatches(rule, { type: child.childType, subType, name: child.childName })),
    );
    // Optional for the same reason an added attribute is.
    const min = child.min !== undefined ? { min: 0 } : {};
    if (missing.length > 0) out.push({ ...placementRule({ ...child, childSubType: missing }), ...min });
  }
  return out;
}

/**
 * A placement as the registry holds it. Not a `ChildDef`: a provider written in code may
 * register a rule for attributes (`attr`, any name), which a definition file cannot say.
 */
function placementRule(child: ManifestChild): ChildRule {
  const { childSubType } = child;
  return {
    childType: child.childType,
    childSubType: typeof childSubType !== "string" && childSubType.length === 1 ? childSubType[0]! : childSubType,
    childName: child.childName,
    ...(child.min !== undefined ? { min: child.min } : {}),
    ...(child.max !== undefined ? { max: child.max } : {}),
    ...(child.named !== undefined ? { named: child.named } : {}),
  };
}

function attrChild(attr: ManifestAttr, min: 0 | 1): ChildDef {
  return {
    type: TYPE_ATTR,
    ...(attr.valueType !== null ? { subType: attr.valueType } : {}),
    name: attr.name,
    min,
    max: 1,
    ...(attr.isArray ? { isArray: true } : {}),
    ...(attr.allowedValues !== undefined ? { allowedValues: allowedValues(attr) } : {}),
    ...(attr.implementedIn !== undefined ? { implementedIn: attr.implementedIn } : {}),
    ...(attr.ports !== undefined ? { ports: attr.ports } : {}),
    ...(attr.ref !== undefined ? { ref: attr.ref } : {}),
    ...(attr.names !== undefined ? { names: attr.names } : {}),
    description: attr.description,
    ...(attr.rules !== undefined ? { rules: attr.rules } : {}),
    ...(attr.example !== undefined ? { example: attr.example } : {}),
    ...(attr.whenToUse !== undefined ? { whenToUse: attr.whenToUse } : {}),
  };
}

/**
 * A manifest writes every allowed value as a string; the loader compares it with the loaded
 * value, so a number or boolean is turned back into one. An array's elements load as strings.
 * An untyped attribute does not say which form was meant, so both are allowed.
 */
function allowedValues(attr: ManifestAttr): readonly AttrValue[] {
  const written = attr.allowedValues ?? [];
  if (attr.isArray) return written;
  switch (attr.valueType) {
    case ATTR_SUBTYPE_INT:
    case ATTR_SUBTYPE_LONG:
    case ATTR_SUBTYPE_DOUBLE:
      return written.map(Number);
    case ATTR_SUBTYPE_BOOLEAN:
      return written.map((v) => v === "true");
    case null:
      return written.flatMap((v): AttrValue[] => {
        if (v === "true" || v === "false") return [v, v === "true"];
        return v.trim() !== "" && String(Number(v)) === v ? [v, Number(v)] : [v];
      });
    default:
      return written;
  }
}
