import type { AttrValue, MetaData } from "./shared/meta-data.js";
import { SUBTYPE_BASE, TYPE_ATTR } from "./shared/base-types.js";
import { CHILD_RULE_WILDCARD } from "./shared/structural.js";
import { type AttrSubType } from "./core/attr/attr-constants.js";
import type { DataType } from "./data-type.js";
import type { NameFacet, ReferenceDescriptor, ReferenceFacet, NodeValidator } from "./validation-types.js";
import { MetaModelError } from "./errors.js";
import type { ModelRule, RegisteredModelRule } from "./model-rules.js";

export class TypeId {
  constructor(
    public readonly type: string,
    public readonly subType: string,
  ) {}

  toString(): string {
    return `${this.type}.${this.subType}`;
  }

  equals(other: TypeId): boolean {
    return this.type === other.type && this.subType === other.subType;
  }
}

export interface ChildRule {
  /** `"*"` matches any type. */
  childType: string;
  /**
   * `"*"` matches any subtype. A list (FR-033) admits any one of several
   * subtypes (e.g. a `source` child may be `["rdb", "view"]`).
   */
  childSubType: string | readonly string[];
  /** `"*"` matches any name. */
  childName: string;
  /**
   * FR-033 — cardinality lower bound. A required child has `min >= 1`. Optional
   * on the interface for back-compat with rules authored before FR-033.
   */
  min?: number;
  /**
   * FR-033 — cardinality upper bound; `null` means unbounded (0..∞). Optional
   * for back-compat.
   */
  max?: number | null;
  /** FR-033 — whether the child must carry an explicit name. */
  named?: boolean;
}

export interface AttrSchema {
  /** Attribute name WITHOUT the "@" prefix (e.g. "dbColumn", "currency"). */
  name: string;
  /**
   * The attribute's value type — one of the registered attr subtypes.
   *
   * Optional: when absent, the attr is declared-but-untyped (no parse-time
   * coercion; value stored raw via `toAttrValue`). Use this for polymorphic
   * attrs whose value type is determined by the owning node at consumption
   * time (e.g. `@default`, which is typed by its owning field's subtype).
   *
   * `SUBTYPE_BASE` ("base") MUST NOT be used here — it is the universal root
   * subtype for object/field/etc. nodes and carries no "untyped" semantics for
   * attrs. Attempting to register an AttrSchema with `valueType: "base"` throws.
   */
  valueType?: AttrSubType;
  /**
   * Whether this attribute is array-valued (a list of the scalar `valueType`).
   *
   * Array-ness is a single orthogonal axis — a `string` attr with `isArray: true`
   * is what was formerly the `stringarray` subtype. The loader coerces an
   * array-flagged attr through the array string-attr coercion (bare-string →
   * one-element array). Mirrors Java's `StringAttribute + @isArray` model.
   * Absent/false = scalar.
   */
  isArray?: boolean;
  /** Whether this attribute must be present on the node. */
  required: boolean;
  /** Default value applied when the attribute is absent. Optional. */
  default?: AttrValue;
  /** When set, the attribute's value must be one of these (a closed enum). Optional. */
  allowedValues?: readonly AttrValue[];
  /**
   * The ports that ACT on this attribute (`["csharp"]`), when it is language-specific
   * vocabulary. Every port registers and type-checks it; a port not named
   * loads it and does nothing with it. Absent = every port acts on it.
   */
  ports?: readonly string[];
  /**
   * The ports that implement this attribute so far (`["java"]`), when it is
   * cross-port vocabulary the others have not implemented yet. Every port registers and
   * type-checks it. Absent = every port implements it.
   */
  implementedIn?: readonly string[];
  /** Human/AI-facing description of what the attribute means. */
  description: string;
  /** FR-033 — prose documenting the complex rules enforced in code. Optional. */
  rules?: string;
  /** FR-033 — an example value, shown only in the provider detail page. Optional. */
  example?: string;
  /** FR-033 — guidance on when to reach for this attribute. Optional. */
  whenToUse?: string;
  /**
   * The reference facet (spec/metamodel-definitions.md): present when the attribute's
   * value names another node, and says what that node must be. The loader enforces it.
   */
  ref?: ReferenceFacet;
  /**
   * The name facet (spec/metamodel-definitions.md): present when the attribute holds a
   * name of the item it is written on, so `@renamedFrom` may carry an old value of it.
   */
  names?: NameFacet;
}

export interface TypeDefinition {
  typeId: TypeId;
  description: string;
  factory: (typeId: TypeId, name: string) => MetaData;
  childRules: ChildRule[];
  attributes: AttrSchema[];
  /** The coarse value-type classification, for (type, subType)s whose nodes
   *  carry a typed value (field, attr). Absent for non-value-bearing types. */
  dataType?: DataType;
  /**
   * FR-033 — the child-side placement claim: the `type.subType`s under which a
   * node of this type is allowed. Additive (an extension provider names a parent
   * without editing the parent's definition). Optional.
   */
  parents?: readonly string[];
  /** FR-033 — prose documenting the complex rules enforced in code. Optional. */
  rules?: string;
  /** FR-033 — an example, shown only in the provider detail page. Optional. */
  example?: string;
  /** FR-033 — guidance on when to reach for this type/subType. Optional. */
  whenToUse?: string;
  /**
   * The ports that implement this type so far, when the other ports have
   * not yet (`["typescript"]`). It is cross-port vocabulary: every port registers it
   * and loads it strictly. Absent = every port implements it.
   */
  implementedIn?: readonly string[];
  /**
   * The ports that ACT on this type, when it is language-specific by nature
   * (`["typescript"]` for the `view.*` controls the TypeScript client tier consumes).
   * Never "pending": every port still registers it and loads it strictly. Absent =
   * every port acts on it. Mirrors the attr-level `ports`.
   */
  ports?: readonly string[];
  /** Max children of this type.subType per parent (`1` = singleton). Loader-enforced. */
  maxOccurs?: number;
  /** Default name for a singleton (`maxOccurs===1`) child declared with no name. */
  defaultName?: string;
  /**
   * Cross-references this node's attrs declare — resolved generically against the symbol
   * table (a dangling/kind-mismatched target fails the load). Carried by the type's
   * registration, so a downstream provider's references validate with no core changes.
   */
  references?: ReferenceDescriptor[];
  /**
   * The type's imperative validator (logic config can't express). Invoked by the recursive
   * validation walk. Owned by the provider that owns the type.
   */
  validate?: NodeValidator;
}

export class TypeRegistry {
  /** Keyed by `"type.subType"`. */
  private readonly _defs = new Map<string, TypeDefinition>();

  /**
   * ADR-0062 — the provider whose `registerTypes` turn is running, set by
   * `runAsProvider` (which `composeRegistry` wraps around every provider). `undefined`
   * outside a compose loop (a hand-built registry in a unit test), where nothing is
   * attributed and nothing can collide.
   */
  private _currentProviderId: string | undefined;

  /** ADR-0062 — `"type.subType"` -> (attr name -> id of the provider that registered it). */
  private readonly _attrOwners = new Map<string, Map<string, string>>();

  /** ADR-0062 — common attr name -> id of the provider that registered it. */
  private readonly _commonAttrOwners = new Map<string, string>();

  /** Per-type insertion-ordered subtype lists. */
  private readonly _subTypes = new Map<string, string[]>();

  /** Per-type designated default subType (queried by the YAML desugar). */
  private readonly _defaultSubTypes = new Map<string, string>();

  /** Attrs accepted on every metatype (declared by providers). */
  private readonly _commonAttrs: AttrSchema[] = [];

  /**
   * ADR-0023 Decision 2 — sealed state. Once sealed, every mutating registration
   * method (`register`/`setDefaultSubType`/`registerCommonAttrs`/`extend`) throws
   * `ERR_REGISTRY_SEALED`. The library seals its composed registry after the agreed
   * metamodel providers bootstrap, so nothing can register made-up metamodel
   * attributes post-bootstrap. A downstream app composes its own (unsealed) registry.
   */
  private _sealed = false;

  /** Whole-model rules, in registration order (`registerModelRule`). */
  private readonly _modelRules: RegisteredModelRule[] = [];

  /** Seal the registry: every subsequent mutating registration throws
   *  `ERR_REGISTRY_SEALED`. Idempotent. Reads are unaffected. */
  seal(): void {
    this._sealed = true;
  }

  /** Whether this registry has been sealed (ADR-0023). */
  isSealed(): boolean {
    return this._sealed;
  }

  /**
   * Run `fn` with `providerId` recorded as the owner of every attribute registered or
   * extended during the call (ADR-0062). `composeRegistry` wraps each provider's
   * `registerTypes` in this; a hand-rolled composition may do the same.
   */
  runAsProvider<T>(providerId: string, fn: () => T): T {
    const previous = this._currentProviderId;
    this._currentProviderId = providerId;
    try {
      return fn();
    } finally {
      this._currentProviderId = previous;
    }
  }

  /**
   * The id of the provider that registered attribute `name` on exactly
   * `(type, subType)`, or `undefined` when it is not registered there or was registered
   * outside any provider's turn. Inherited attributes report the id of their declaring
   * slot, so ask `<type>.base` for those. Used by the collision rule and by `meta types`.
   */
  attrOwner(type: string, subType: string, name: string): string | undefined {
    return this._attrOwners.get(`${type}.${subType}`)?.get(name);
  }

  private stampAttrOwner(type: string, subType: string, name: string): void {
    if (this._currentProviderId === undefined) return;
    this.setAttrOwner(type, subType, name, this._currentProviderId);
  }

  private setAttrOwner(type: string, subType: string, name: string, owner: string): void {
    const key = `${type}.${subType}`;
    let owners = this._attrOwners.get(key);
    if (owners === undefined) {
      owners = new Map();
      this._attrOwners.set(key, owners);
    }
    owners.set(name, owner);
  }

  /**
   * ADR-0062 — the provider-collision rule. Provider P may not put attribute `name` on
   * `(type, subType)` when a DIFFERENT provider Q already put the same name on a related
   * slot: the slot itself, a type it inherits from (`<type>.base`), or — when this slot
   * is the shared root — any subtype that inherits from it; or registered it as a common
   * attribute, which every node type accepts. Checked in both directions
   * so the verdict does not depend on which provider happened to register first. The
   * same provider declaring a name on several related slots stays legal, and an
   * attribute registered outside any provider's turn claims nothing.
   */
  private checkAttrOwnership(type: string, subType: string, name: string): void {
    const claimant = this._currentProviderId;
    if (claimant === undefined) return;
    const commonOwner = this._commonAttrOwners.get(name);
    if (commonOwner !== undefined && commonOwner !== claimant) {
      throw new MetaModelError(
        `Provider "${claimant}" declares attribute "${name}" on "${type}.${subType}", but provider ` +
          `"${commonOwner}" already registers it as a common attribute, which every node type accepts; ` +
          `provider "${claimant}" cannot declare it again (ADR-0062). If "${commonOwner}" is part of ` +
          `MetaObjects, MetaObjects now has this itself: remove yours.`,
        { code: "ERR_PROVIDER_ATTR_CONFLICT" },
      );
    }
    const related: string[] = [];
    if (subType === SUBTYPE_BASE) {
      for (const sub of this._subTypes.get(type) ?? []) {
        if (sub !== SUBTYPE_BASE) related.push(sub);
      }
    } else if (this._defs.has(`${type}.${SUBTYPE_BASE}`)) {
      related.push(SUBTYPE_BASE);
    }
    related.unshift(subType);
    for (const sub of related) {
      const owner = this._attrOwners.get(`${type}.${sub}`)?.get(name);
      if (owner === undefined || owner === claimant) continue;
      if (sub === subType) {
        throw new MetaModelError(
          `TypeRegistry.extend: attribute "${name}" is already declared on "${type}.${subType}" ` +
            `by provider "${owner}"; provider "${claimant}" cannot declare it again (ADR-0062). ` +
            `If "${owner}" is part of MetaObjects, MetaObjects now has this itself: remove yours.`,
          { code: "ERR_PROVIDER_ATTR_CONFLICT" },
        );
      }
      throw new MetaModelError(
        `Provider "${claimant}" declares attribute "${name}" on "${type}.${subType}", but provider ` +
          `"${owner}" already declares it on the related slot "${type}.${sub}". Two providers ` +
          `may not claim one attribute name on a type and the type it inherits from; give the ` +
          `second provider its own idiomatic name (ADR-0062).`,
        { code: "ERR_PROVIDER_ATTR_SHADOW" },
      );
    }
  }

  /** Guard at the top of every mutating registration method. */
  private checkNotSealed(operation: string): void {
    if (this._sealed) {
      throw new MetaModelError(
        `TypeRegistry is sealed (ADR-0023): ${operation} is not permitted after metamodel ` +
        `bootstrap. Made-up metamodel attributes/types are structurally disallowed — a new ` +
        `metamodel attribute requires a registered provider + human agreement. Downstream apps ` +
        `that need extra vocabulary must compose their own (unsealed) registry.`,
        { code: "ERR_REGISTRY_SEALED" },
      );
    }
  }

  /**
   * Register a whole-model rule (`model-rules.ts`), attributed to the provider whose turn is
   * running. `meta verify` runs it once over the loaded model; the loader never does. Refused
   * on a sealed registry, like every other registration.
   */
  registerModelRule(rule: ModelRule): void {
    this.checkNotSealed(`registerModelRule("${rule.id}")`);
    this._modelRules.push({ rule, providerId: this._currentProviderId });
  }

  /** The registered model rules, in registration order. */
  modelRules(): readonly RegisteredModelRule[] {
    return [...this._modelRules];
  }

  register(def: TypeDefinition): void {
    this.checkNotSealed(`register("${def.typeId.toString()}")`);
    const key = def.typeId.toString();
    if (this._defs.has(key)) {
      throw new Error(
        `TypeRegistry: duplicate registration for "${key}" (type="${def.typeId.type}", subType="${def.typeId.subType}")`,
      );
    }

    // Reject SUBTYPE_BASE as an attr valueType. "base" is the universal root
    // subtype for object/field/etc. nodes; it must NOT be used as an attr value
    // type because it carries no meaningful type semantics for attrs (its DataType
    // resolves to DATA_TYPE_STRING, silently coercing boolean/number defaults to
    // strings). Polymorphic attrs (e.g. @default) must omit valueType instead.
    for (const attr of def.attributes) {
      if (attr.valueType === SUBTYPE_BASE) {
        throw new Error(
          `TypeRegistry.register: attr "${attr.name}" on "${key}" declares valueType "${SUBTYPE_BASE}", ` +
          `which is not valid for attrs. Use no valueType (omit the field) for a polymorphic/untyped attr.`,
        );
      }
    }

    // ADR-0062: refuse a name another provider already put on a related slot, BEFORE
    // the definition becomes visible, so a refused registration leaves no trace.
    const list = this._subTypes.get(def.typeId.type);
    // An attribute folded in unchanged from the registered `<type>.base` (a pack's
    // subtype with `extendsBase`, e.g. object.report) is the base owner's, not a new
    // claim: it is not checked against the registering provider, and is stamped with
    // the owner the base attribute already has.
    const baseAttrs = new Set(
      def.typeId.subType === SUBTYPE_BASE ? [] : (this.find(def.typeId.type, SUBTYPE_BASE)?.attributes ?? []),
    );
    const claimed = def.attributes.filter((attr) => !baseAttrs.has(attr));
    for (const attr of claimed) {
      this.checkAttrOwnership(def.typeId.type, def.typeId.subType, attr.name);
    }
    this._defs.set(key, def);
    if (list !== undefined) {
      list.push(def.typeId.subType);
    } else {
      this._subTypes.set(def.typeId.type, [def.typeId.subType]);
    }
    for (const attr of claimed) {
      this.stampAttrOwner(def.typeId.type, def.typeId.subType, attr.name);
    }
    for (const attr of def.attributes) {
      if (!baseAttrs.has(attr)) continue;
      const baseOwner = this.attrOwner(def.typeId.type, SUBTYPE_BASE, attr.name);
      if (baseOwner !== undefined) this.setAttrOwner(def.typeId.type, def.typeId.subType, attr.name, baseOwner);
    }
  }

  find(type: string, subType: string): TypeDefinition | undefined {
    return this._defs.get(`${type}.${subType}`);
  }

  has(type: string, subType: string): boolean {
    return this.find(type, subType) !== undefined;
  }

  allTypes(): TypeId[] {
    return Array.from(this._defs.values()).map((def) => def.typeId);
  }

  allSubTypesOf(type: string): string[] {
    return [...(this._subTypes.get(type) ?? [])];
  }

  /** Designate the default subType for a bare `type` key (used by YAML authoring sugar). */
  setDefaultSubType(type: string, subType: string): void {
    this.checkNotSealed(`setDefaultSubType("${type}")`);
    this._defaultSubTypes.set(type, subType);
  }

  /** The designated default subType for a type, or undefined if none was designated. */
  defaultSubTypeOf(type: string): string | undefined {
    return this._defaultSubTypes.get(type);
  }

  /** The declared attribute schema for a (type, subType), or [] if the
   *  pair is unregistered or declares no attributes. */
  attrsOf(type: string, subType: string): AttrSchema[] {
    return [...(this.find(type, subType)?.attributes ?? [])];
  }

  /**
   * Register attrs that are accepted on every metatype. Callers (providers) use
   * this to declare cross-cutting attrs (e.g. doc attrs). The same provider (or a
   * registration outside any provider's turn) re-registering a name is deduped; a
   * different provider registering a name another provider holds, as a common attr or
   * on any type, is `ERR_PROVIDER_ATTR_CONFLICT` (ADR-0062). A name one provider holds
   * both ways is resolved at validation time (Task 1.3).
   */
  registerCommonAttrs(attrs: AttrSchema[]): void {
    this.checkNotSealed("registerCommonAttrs");
    // ADR-0062: a common attr is on every node type, so another provider may not register
    // a common attr name a provider already holds, as a common attr or on any type.
    // Checked for the whole batch first, so a refusal leaves no trace.
    const claimant = this._currentProviderId;
    for (const attr of attrs) {
      if (claimant === undefined) break;
      const owner = this._commonAttrOwners.get(attr.name);
      if (owner !== undefined && owner !== claimant) {
        throw new MetaModelError(
          `Provider "${claimant}" registers common attribute "${attr.name}", but provider "${owner}" ` +
            `already registers it as a common attribute; provider "${claimant}" cannot declare it again ` +
            `(ADR-0062). If "${owner}" is part of MetaObjects, MetaObjects now has this itself: remove yours.`,
          { code: "ERR_PROVIDER_ATTR_CONFLICT" },
        );
      }
      for (const [slot, owners] of this._attrOwners) {
        const slotOwner = owners.get(attr.name);
        if (slotOwner === undefined || slotOwner === claimant) continue;
        throw new MetaModelError(
          `Provider "${claimant}" registers common attribute "${attr.name}", which every node type accepts, ` +
            `but provider "${slotOwner}" already declares it on "${slot}"; provider "${claimant}" cannot ` +
            `declare it again (ADR-0062). If "${slotOwner}" is part of MetaObjects, MetaObjects now has ` +
            `this itself: remove yours.`,
          { code: "ERR_PROVIDER_ATTR_CONFLICT" },
        );
      }
    }
    for (const attr of attrs) {
      if (attr.valueType === SUBTYPE_BASE) {
        throw new Error(
          `TypeRegistry.registerCommonAttrs: attr "${attr.name}" declares valueType "${SUBTYPE_BASE}", ` +
          `which is not valid for attrs. Use no valueType (omit the field) for a polymorphic/untyped attr.`,
        );
      }
      // ADR-0050, the second door. A common attr is a projection onto EVERY type, so a
      // required one is the same defect as a required `extend` — with the widest possible
      // blast radius: drop the provider and every type in the registry silently loses a
      // required-attr rule. Java makes this unrepresentable (its registerCommonAttribute
      // takes no `required` parameter); TS's AttrSchema carries `required`, so it needs the
      // explicit guard.
      if (attr.required === true) {
        throw new MetaModelError(
          `TypeRegistry.registerCommonAttrs: attribute "${attr.name}" is REQUIRED. A common attr ` +
            `is projected onto every registered type, so a required one would vanish from all of ` +
            `them whenever its provider is composed out. Common attrs must be optional (ADR-0050).`,
          { code: "ERR_EXTEND_REQUIRED_ATTR" },
        );
      }
      if (this._commonAttrs.some((existing) => existing.name === attr.name)) {
        continue; // dedupe same-name re-registration
      }
      this._commonAttrs.push(attr);
      if (claimant !== undefined) this._commonAttrOwners.set(attr.name, claimant);
    }
  }

  /** The id of the provider that registered common attr `name`, if one was composed in. */
  commonAttrOwner(name: string): string | undefined {
    return this._commonAttrOwners.get(name);
  }

  /** Returns the registered common attrs (attrs accepted on every metatype).
   *  Returns a defensive copy so callers cannot mutate internal state, matching
   *  the spread-copy pattern used by `attrsOf` and `allSubTypesOf`. */
  getCommonAttrs(): readonly AttrSchema[] {
    return [...this._commonAttrs];
  }

  /**
   * Additively enrich an already-registered (type, subType): append attributes
   * and/or child rules. Does NOT touch factory / typeId / dataType / default
   * subType — a type's identity belongs to whoever registered it. Used by
   * providers to extend types another provider defined.
   */
  extend(
    type: string,
    subType: string,
    ext: { attributes?: AttrSchema[]; childRules?: ChildRule[] },
  ): void {
    this.checkNotSealed(`extend("${type}.${subType}")`);
    const def = this.find(type, subType);
    if (def === undefined) {
      throw new Error(
        `TypeRegistry.extend: no registered type "${type}.${subType}" to extend`,
      );
    }
    for (const attr of ext.attributes ?? []) {
      if (attr.valueType === SUBTYPE_BASE) {
        throw new Error(
          `TypeRegistry.extend: attr "${attr.name}" being added to "${type}.${subType}" declares valueType "${SUBTYPE_BASE}", ` +
          `which is not valid for attrs. Use no valueType (omit the field) for a polymorphic/untyped attr.`,
        );
      }
      if (def.attributes.some((a) => a.name === attr.name)) {
        // ADR-0062: name the provider that holds the slot when it is a different one.
        this.checkAttrOwnership(type, subType, attr.name);
        throw new MetaModelError(
          `TypeRegistry.extend: attribute "${attr.name}" is already declared on "${type}.${subType}"`,
          { code: "ERR_PROVIDER_ATTR_CONFLICT" },
        );
      }
      this.checkAttrOwnership(type, subType, attr.name);
      // ADR-0050: a REQUIRED attr may never be PROJECTED onto someone else's type.
      // `extend` is how a concern provider decorates a type another provider owns, and
      // a concern can be composed out. A required attr arriving this way makes the
      // target type's validity depend on an optional provider — and the failure is
      // silent: drop the provider and the type stays registered while its required-attr
      // rule simply stops firing, so invalid metadata begins loading clean.
      //
      // If the attr is genuinely required, it is OWN, not projected: declare it with the
      // type, in the type's own provider. This is exactly how FR-033 broke template.*'s
      // @payloadRef / @toolName, and this guard makes that class unrepresentable rather
      // than merely fixed.
      if (attr.required === true) {
        throw new MetaModelError(
          `TypeRegistry.extend: attribute "${attr.name}" being added to "${type}.${subType}" is REQUIRED. ` +
            `A provider may only project OPTIONAL attributes onto a type it does not own — a required ` +
            `attr registered this way disappears, silently, whenever that provider is composed out. ` +
            `Declare it with the type instead (ADR-0050).`,
          { code: "ERR_EXTEND_REQUIRED_ATTR" },
        );
      }
      def.attributes.push(attr);
      this.stampAttrOwner(type, subType, attr.name);
    }
    for (const rule of ext.childRules ?? []) {
      def.childRules.push(rule);
    }
  }
}

export function childRuleMatches(
  rule: ChildRule,
  child: { type: string; subType: string; name: string },
): boolean {
  // FR-033 — childSubType may be a wildcard, a single subtype, or a list of
  // admitted subtypes.
  const subTypeMatches =
    rule.childSubType === CHILD_RULE_WILDCARD ||
    (Array.isArray(rule.childSubType)
      ? rule.childSubType.includes(child.subType)
      : rule.childSubType === child.subType);
  return (
    (rule.childType === CHILD_RULE_WILDCARD || rule.childType === child.type) &&
    subTypeMatches &&
    (rule.childName === CHILD_RULE_WILDCARD || rule.childName === child.name)
  );
}
