// The validation contract — the small, dependency-light types that a TypeDefinition (and
// thus a provider) carries so its types validate themselves. Kept separate from the
// implementation (loader/validation-registry.ts) so registry.ts can reference these on
// TypeDefinition without an import cycle. See
// docs/superpowers/specs/2026-06-19-metadata-validation-architecture-design.md.

import type { MetaData } from "./shared/meta-data.js";
import type { ErrorCode } from "./errors.js";

/** A loader error code. Widened to allow DOWNSTREAM providers their own codes — the core
 *  union still surfaces in editor suggestions via the `string & {}` idiom. */
export type LoaderCode = ErrorCode | (string & {});

/**
 * The reference facet (spec/metamodel-definitions.md, "The reference facet"): what a
 * reference attribute may point at. A provider definition carries it as `ref` on a
 * `type: "attr"` child; the spec reader lowers it onto the attribute's `AttrSchema`,
 * and the loader enforces it with no code per provider.
 */
export interface ReferenceFacet {
  /** The type the value must resolve to, or a list of two or more distinct types it may
   *  resolve to. Never `*`. Read it through `referenceTargetTypes`. */
  readonly targetType: string | readonly string[];
  /** The subtypes the value may resolve to, whichever listed type it resolves to. Absent:
   *  any. Never empty. */
  readonly targetSubTypes?: readonly string[];
  /** The value is `Target.field`: only `Target` is resolved, and it is top-level. */
  readonly fieldPath?: boolean;
  /** The target must be in the same system as the node that declares the attribute. */
  readonly sameSystem?: boolean;
  /** The value names a child of the node another reference attribute of the same node
   *  resolves to: `within` names that attribute (`grant.api @operations` within `@api`).
   *  The value is a bare child name, of `targetType`. */
  readonly within?: string;
  /** Raised when the value does not resolve or resolves to the wrong kind. Absent:
   *  `ERR_REF_UNRESOLVED` and `ERR_REF_WRONG_KIND`. */
  readonly errorCode?: LoaderCode;
  /** Raised when `sameSystem` fails. Present exactly when `sameSystem` is true. */
  readonly wrongSystemCode?: LoaderCode;
}

/**
 * The name facet (spec/metamodel-definitions.md, "The name facet"): the attribute holds a
 * NAME of the item it is written on (a column, a table, a topic), so the item's
 * `@renamedFrom` may carry an old value of it. A provider definition carries it as `names`
 * on a `type: "attr"` child, beside `ref`; the spec reader lowers it onto the attribute's
 * `AttrSchema`.
 */
export interface NameFacet {
  /** The full form of an old name: labels joined by dots (`schema.table.column`). An old
   *  value has one part per label, and the labels are printed in the error. */
  readonly form: string;
}

/** The types a facet's value may resolve to: `targetType` as a list. */
export function referenceTargetTypes(facet: ReferenceFacet): readonly string[] {
  return typeof facet.targetType === "string" ? [facet.targetType] : facet.targetType;
}

/** The code a facet with no `errorCode` raises when its value names no node. */
export const REF_UNRESOLVED_CODE = "ERR_REF_UNRESOLVED";
/** The code a facet with no `errorCode` raises when its value names a node of the wrong kind. */
export const REF_WRONG_KIND_CODE = "ERR_REF_WRONG_KIND";

/**
 * Declares that one attribute on a node is a cross-reference to another node: the
 * attribute name plus its reference facet. A provider either attaches these to its
 * TypeDefinition in code, or (the data form) sets `ref` on the attribute in its
 * definition file; the generic resolver enforces both against the symbol table — so a
 * new reference attr validates for free, present and future.
 */
export interface ReferenceDescriptor extends ReferenceFacet {
  /** Attr name carrying the reference value (e.g. "objectRef", "references"). */
  readonly attr: string;
  /**
   * @deprecated Renamed in 1.4.0 — use {@link ReferenceFacet.targetSubTypes} (a list).
   * The loader still reads this name, as a one-element `targetSubTypes` (the one place
   * the old names are read is descriptor collection, so every check sees only the new
   * name). Give it only when the new name is absent: both spellings with the same
   * meaning are fine; in conflict the load errors, naming the attribute and both
   * settings. Kept so a provider written against 1.3.6 keeps working.
   */
  readonly targetSubType?: string;
  /**
   * @deprecated Renamed in 1.4.0 — use {@link ReferenceFacet.fieldPath}.
   * The loader still reads this name, under the new one; give it only when the new
   * name is absent. Both spellings with the same meaning are fine; in conflict the
   * load errors, naming the attribute and both settings. Kept so a provider written
   * against 1.3.6 keeps working.
   */
  readonly dottedFieldPath?: boolean;
}

/** What one reference value names: the path to the target, or the wrong-kind node the
 *  untyped lookup found instead, or neither. `overDrop` marks a `..::` that climbs
 *  above the root package. */
export interface ReferenceMatch {
  /** The nodes the lookup walked, from the top-level owner to the target (the last
   *  entry). A child inherited through `extends` is reached through the node it was
   *  looked up in, so the path is the address the value used, not the target's
   *  physical parents. */
  readonly path?: readonly MetaData[];
  readonly wrongKind?: MetaData;
  /** Nodes of two or more listed types that share the name at the step that finds the
   *  target: the value is ambiguous and resolves to none of them (rule 1). */
  readonly ambiguous?: readonly MetaData[];
  readonly overDrop?: boolean;
}

/** Resolve a ref string to a top-level node under the ADR-0042 package-local
 *  contract. `referrerPkg` is the effective package of the node that declares
 *  the ref (a bare ref resolves in that package, else root-level). */
export interface SymbolTable {
  /**
   * Resolve a ref to a node of the given target TYPE. A `ReferenceDescriptor` may
   * target a non-`object` node kind (its `targetType` is a free string), so the
   * resolver is keyed by type — a downstream provider's `adapter.*`→`adapter.*`
   * reference resolves for free, matching the descriptor mechanism's "present and
   * future" promise. (Previously only `object.*` targets were indexed, so a
   * non-object `targetType` was silently unsatisfiable.)
   */
  resolve(type: string, ref: string, referrerPkg: string): MetaData | undefined;
  /** The common case — an `object`-target reference. Delegates to `resolve("object", …)`. */
  resolveObject(ref: string, referrerPkg: string): MetaData | undefined;
  /**
   * Look up one reference value under a facet (spec/metamodel-definitions.md, "How a
   * reference is looked up"): kind-typed final segment, `System.child` and
   * `pkg::System.child` paths, a bare value found in the referrer's own containers
   * first, and an untyped second lookup that only tells "wrong kind" from "unresolved".
   * `referrer` is the node that carries the attribute; `referrerPkg` its R3 package.
   */
  lookup(referrer: MetaData, value: string, facet: ReferenceFacet, referrerPkg: string): ReferenceMatch;
}

/** Handed to every validator: the symbol table + an error sink. */
export interface ValidationContext {
  readonly symbols: SymbolTable;
  error(code: LoaderCode, node: MetaData, message: string): void;
}

/**
 * An imperative validator for a node of a given (type, subType), carried by its
 * TypeDefinition — the provider that owns the type owns its validation.
 *
 * INTENTIONALLY UNUSED BY CORE — do not remove as "dead code". This is an EXTENSION
 * POINT: a downstream provider registers a new type WITH its own validator (+ its own
 * error codes) and it runs via the registry with zero core changes — see the
 * `widget.gauge` proof in test/validation-registry.test.ts (the ADR-0023 thesis). It is
 * also the documented escape hatch in the config-driven-validation design (issue #51) for
 * novel cross-field rules that fit no declarative shape. Core's own per-type validation
 * lives in reference descriptors (live) + declarative rule-shapes (#51, planned), NOT in
 * this imperative per-node hook — putting a core rule here would contradict #51.
 */
export type NodeValidator = (node: MetaData, ctx: ValidationContext) => void;
