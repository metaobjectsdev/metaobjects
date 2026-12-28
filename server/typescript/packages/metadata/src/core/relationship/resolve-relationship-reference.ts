// Association -> identity.reference resolution (issue #368).
//
// An entity may declare more than one identity.reference onto the SAME target
// entity (Match.homeTeamRef and Match.awayTeamRef both -> Team). A
// `@cardinality: one` relationship names only its target, so when two
// references match, the target alone cannot say which FK the navigation uses.
// Taking the first match emits a join on the wrong column that typechecks, has
// correct DDL and passes verify — so the ladder below resolves it explicitly or
// not at all. ADR-0029 §5: ambiguity is a load error naming the candidates.

import type { MetaObject } from "../object/meta-object.js";
import type { MetaReferenceIdentity } from "../identity/meta-identity.js";
import type { MetaData } from "../../shared/meta-data.js";
import { refTarget } from "../../naming-refs.js";
import { IDENTITY_REFERENCE_ATTR_REFERENCES } from "../identity/identity-constants.js";

/**
 * Trailing suffixes stripped from a CANDIDATE's name/FK field when building its
 * pairing keys. Ordered — first match wins, so "reference" is tested before
 * "ref". Never applied to the relationship name (see referencePairingKeys).
 */
const PAIRING_SUFFIXES = ["reference", "ref", "id", "key"] as const;

function stripOneSuffix(value: string): string {
  for (const suffix of PAIRING_SUFFIXES) {
    if (value.length > suffix.length && value.endsWith(suffix)) {
      return value.slice(0, value.length - suffix.length);
    }
  }
  return value;
}

/** The FK field a reference is anchored on (first column). */
function refFkField(ref: MetaReferenceIdentity): string | undefined {
  return ref.fields.length > 0 ? ref.fields[0] : undefined;
}

/**
 * Render candidate references as `name(fkField)` or `name(fieldA, fieldB, ...)`
 * so composite references sharing a prefix column print distinguishably.
 */
export function formatReferenceCandidates(candidates: readonly MetaReferenceIdentity[]): string {
  return candidates.map((c) => `${c.name}(${c.fields.join(", ")})`).join(", ");
}

/** Result of matching `@sourceRefField` against a set of candidate references. */
export type SourceRefFieldMatch =
  | { readonly kind: "matched"; readonly ref: MetaReferenceIdentity }
  | { readonly kind: "ambiguous"; readonly matches: readonly MetaReferenceIdentity[] }
  | { readonly kind: "none" };

/**
 * Pick one candidate reference by `@sourceRefField`:
 *   1. candidates whose FIRST column is `declared`: exactly one -> take it.
 *   2. otherwise candidates that have `declared` as ANY column: exactly one -> take it.
 *   3. otherwise -> ambiguous (more than one) or none (zero).
 */
export function matchReferenceBySourceRefField(
  candidates: readonly MetaReferenceIdentity[],
  declared: string,
): SourceRefFieldMatch {
  const firstMatches = candidates.filter((c) => c.fields[0] === declared);
  if (firstMatches.length === 1) return { kind: "matched", ref: firstMatches[0]! };
  const anyMatches = candidates.filter((c) => c.fields.includes(declared));
  if (anyMatches.length === 1) return { kind: "matched", ref: anyMatches[0]! };
  if (anyMatches.length > 1) return { kind: "ambiguous", matches: anyMatches };
  return { kind: "none" };
}

function pairingKeysFor(ref: MetaReferenceIdentity, fields: readonly string[]): Set<string> {
  const keys = new Set<string>();
  const add = (value: string | undefined): void => {
    if (!value) return;
    const lower = value.toLowerCase();
    keys.add(lower);
    keys.add(stripOneSuffix(lower));
  };
  add(ref.name);
  for (const field of fields) add(field);
  return keys;
}

/**
 * The set of lowercased names a candidate reference answers to: its own name
 * and every FK column in its `@fields`, each with and without one stripped suffix.
 */
export function referencePairingKeys(ref: MetaReferenceIdentity): Set<string> {
  return pairingKeysFor(ref, ref.fields);
}

/**
 * Every identity.reference on `holder` whose @references targets `targetEntity`: a
 * reference matches when its @references is bound to that node (ADR-0059 R7: identity,
 * never a short name). An unresolved target (undefined) matches nothing.
 */
export function referenceCandidatesFor(
  holder: MetaObject,
  targetEntity: MetaData | undefined,
): MetaReferenceIdentity[] {
  if (targetEntity === undefined) return [];
  // ADR-0039: resolving — referenceIdentities() honors references inherited via extends.
  return holder
    .referenceIdentities()
    .filter((ref) => refFkField(ref) !== undefined)
    .filter((ref) => refTarget(ref, IDENTITY_REFERENCE_ATTR_REFERENCES) === targetEntity);
}

/**
 * Which identity.reference does this `@cardinality: one` relationship navigate
 * through? The ladder, in order:
 *
 *   1. exactly one candidate            -> that one (the common case; unchanged behaviour)
 *   2. `@sourceRefField` declared       -> unique first-column match, else unique any-column
 *                                          match, else undefined (never falls through)
 *   3. exactly one candidate name-pairs -> unique match on name + first column, else unique
 *                                          match on name + any column
 *   4. otherwise                        -> undefined (caller reports the ambiguity)
 *
 * Returns undefined for "no candidate" and "cannot choose" alike; callers that
 * need to tell them apart use referenceCandidatesFor().
 */
export function resolveRelationshipReference(
  holder: MetaObject,
  relationshipName: string,
  targetEntity: MetaData | undefined,
  sourceRefField?: string,
): MetaReferenceIdentity | undefined {
  const candidates = referenceCandidatesFor(holder, targetEntity);
  if (candidates.length === 0) return undefined;
  if (candidates.length === 1) return candidates[0];

  if (sourceRefField !== undefined && sourceRefField !== "") {
    const match = matchReferenceBySourceRefField(candidates, sourceRefField);
    return match.kind === "matched" ? match.ref : undefined;
  }

  const wanted = relationshipName.toLowerCase();
  const pairedFirst = candidates.filter((ref) =>
    pairingKeysFor(ref, ref.fields.slice(0, 1)).has(wanted),
  );
  if (pairedFirst.length === 1) return pairedFirst[0];
  const pairedAny = candidates.filter((ref) => referencePairingKeys(ref).has(wanted));
  return pairedAny.length === 1 ? pairedAny[0] : undefined;
}
