// `meta verify` — the requirement (capability) gate.
//
// Requirements are METADATA: `requirement.functional` / `requirement.architectural`
// are registered metamodel types, declared in `metaobjects/` beside the entities
// they describe. So this file parses NOTHING. It reads `requirement.*` nodes off
// the already-loaded model and checks the things the loader cannot.
//
// Division of labour, and the reason for it:
//
//   LOADER (unconditional)   the `@status` enum via `allowedValues`, required
//                            attrs, child rules, levels being integers.
//   VERIFY  (conditional)    `@implementedBy` resolution, whose SEVERITY DEPENDS
//                            ON `@status`. A loader `references` descriptor
//                            always errors on an unresolved target, and an
//                            `planned` requirement names nodes that do not exist
//                            YET — declaring it there would make every recorded
//                            intention fail to load.
//
// Two kinds, opposite checks: `functional` WARNS when nothing implements it (and a
// named implementor that is gone is an error); `architectural` is meant to fail
// when something VIOLATES it, and v1 enforces only an empty claim set on a live
// policy — claim-set arithmetic, deliberately not a predicate DSL.

import {
  TYPE_OBJECT,
  TYPE_REQUIREMENT,
  OBJECT_SUBTYPE_ENTITY,
  PACKAGE_SEPARATOR,
  REQUIREMENT_SUBTYPE_ARCHITECTURAL,
  REQUIREMENT_SUBTYPE_FUNCTIONAL,
  REQUIREMENT_STATUS_LIVE,
  REQUIREMENT_STATUSES,
  REQUIREMENT_LINK_FLOOR_LEVEL,
  REQUIREMENT_MIN_LEVEL,
  REQUIREMENT_MAX_LEVEL,
  REQUIREMENT_LEVEL_SOLUTION,
  REQUIREMENT_LEVEL_SERVICE,
  REQUIREMENT_LEVEL_MEMBER,
  REQUIREMENT_STATUS_RETIRED,
  REQUIREMENT_DISPOSITION_ACCEPTED,
  DOC_ATTR_NOTES,
  REQUIREMENT_DISPOSITION_DEFERRED,
  REQUIREMENT_STATUSES_REQUIRING_LIVE_NODES,
  // One shared resolver (FR-038): codegen's requirement-test fan-out needs the same
  // ADR-0042 package-local binding, so these moved to @metaobjectsdev/metadata rather
  // than being reimplemented there.
  effectiveRequirementPackage,
  resolveClaim,
  resolveClaimTarget,
  resolveMember,
  didYouMeanHint,
  formerNameHints,
  isWritableSource,
  type MetaAttr,
  type MetaData,
  type RulesSettings,
  type VerifyRequirementsLevels,
  type VerifyRequirementsMissing,
  type MetaRequirement,
  type RequirementStatus,
} from "@metaobjectsdev/metadata";
import {
  concernOf,
  requirementTestIdentity,
  requirementTestUnits,
  type RequirementTestIdentity,
  type ResolvedClaim,
  type WalkedRequirement,
} from "@metaobjectsdev/codegen-ts";
// FR-043 §5.4 — the provenance key for coverage activation. A node-only subpath, which
// is why it is a second import rather than a name on the barrel above: the library
// module reaches the filesystem and the root barrel stays browser-safe.
import { libraryPackages } from "@metaobjectsdev/metadata/library";
import { mergeTestOutcome, type TestOutcome } from "./requirement-results.js";

export type Severity = "error" | "warn";

export interface Diagnostic {
  severity: Severity;
  code: string;
  /** The subject's ADDRESS, when the diagnostic has one — the dotted child-name
   *  path. Two branches of a ledger may reuse a NAME, so a bare name does not
   *  locate the node, and a diagnostic you cannot locate is one you cannot act on.
   *  Absent on a diagnostic whose subject is not a requirement (object coverage
   *  names the entity in `node` instead). */
  path?: string;
  /** The entity a diagnostic is about when its subject is not a requirement (object
   *  coverage): its fully-qualified name, `<package>::<name>`. */
  node?: string;
  message: string;
}

/** The requirement node a gate or lint diagnostic is about. Two packages may each declare a
 *  requirement at the same path, so the path alone cannot tell their findings apart. Kept
 *  beside the diagnostic, not on it, so a diagnostic's shape is only its four fields. */
export const diagnosticRequirement = new WeakMap<Diagnostic, MetaRequirement>();

export const ERR_REQUIREMENT_LINK_ABOVE_FLOOR = "ERR_REQUIREMENT_LINK_ABOVE_FLOOR";
export const ERR_REQUIREMENT_DANGLING_REF = "ERR_REQUIREMENT_DANGLING_REF";
export const ERR_REQUIREMENT_BAD_LEVEL = "ERR_REQUIREMENT_BAD_LEVEL";
export const ERR_REQUIREMENT_LEVEL_NESTING = "ERR_REQUIREMENT_LEVEL_NESTING";
export const ERR_REQUIREMENT_NO_LEVEL = "ERR_REQUIREMENT_NO_LEVEL";
export const ERR_REQUIREMENT_NO_LEVEL_ONE = "ERR_REQUIREMENT_NO_LEVEL_ONE";
export const ERR_REQUIREMENT_L5_WITHOUT_L4 = "ERR_REQUIREMENT_L5_WITHOUT_L4";
export const ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE = "ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE";
export const ERR_REQUIREMENT_UNANSWERED = "ERR_REQUIREMENT_UNANSWERED";
export const ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS = "ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS";
export const WARN_REQUIREMENT_OBJECT_UNCLAIMED = "WARN_REQUIREMENT_OBJECT_UNCLAIMED";
export const WARN_REQUIREMENT_DISPOSITION_NOT_APPLICABLE = "WARN_REQUIREMENT_DISPOSITION_NOT_APPLICABLE";
export const WARN_REQUIREMENT_DEFERRED_UNTRACKED = "WARN_REQUIREMENT_DEFERRED_UNTRACKED";
export const WARN_REQUIREMENT_NOTHING_IMPLEMENTS = "WARN_REQUIREMENT_NOTHING_IMPLEMENTS";
export const WARN_REQUIREMENT_LEDGER_EMPTY = "WARN_REQUIREMENT_LEDGER_EMPTY";
export const WARN_REQUIREMENT_LIVE_NOT_VERIFIED = "WARN_REQUIREMENT_LIVE_NOT_VERIFIED";

/** Counts behind the summary line `meta verify` prints on every run, clean or
 *  not. A clean run that says nothing cannot distinguish "checked, all good"
 *  from "checked nothing" — and a ledger that skipped an entire grain reads
 *  identically to a complete one. */
export interface RequirementSummary {
  total: number;
  functional: number;
  architectural: number;
  byStatus: Record<string, number>;
  /** partial or planned with NO disposition recorded — the unreviewed gaps. */
  undecided: number;
  /** deferred entries naming no ticket, so nobody will be reminded. */
  deferredUntracked: number;
  /** Count of `live` requirements with at least one resolved typed link (`@implementedBy`
   *  or an estate `ref`-facet link in either direction) and no dangling `@implementedBy`. */
  liveLinked: number;
  /** True when one or more `--requirement-results` JUnit XML files were read. */
  verificationMeasured: boolean;
  /** Count of `live` L4/L5 functional requirements whose generated stub is untouched per
   *  the hash manifest (only among not-verified entries when results are measured). */
  untouchedStubs: number;
  /** Present only when `verificationMeasured` is true: how many `live` L4/L5 functional
   *  requirements passed all of their generated requirement tests. */
  liveVerified?: number;
  /** Present only when `verificationMeasured` is true: how many `live` L4/L5 functional
   *  requirements did not pass (equals `untouchedStubs + liveFailed + liveSkipped + liveMissing`). */
  liveNotVerified?: number;
  /** Present only when `verificationMeasured` is true: not-verified (excluding untouched
   *  stubs) because a test failed. */
  liveFailed?: number;
  /** Present only when `verificationMeasured` is true: not-verified (excluding untouched
   *  stubs) because a test was skipped. */
  liveSkipped?: number;
  /** Present only when `verificationMeasured` is true: not-verified (excluding untouched
   *  stubs) because no matching test appeared in the results. */
  liveMissing?: number;
  /** ABSENT when coverage was not measured — FR-043 §5.4. A number here is a
   *  ratio the project is held to; absence is the honest reading of "this project
   *  has authored no requirement of its own, so it asked to be held to none". */
  entitiesTotal?: number;
  entitiesClaimed?: number;
}

/** Severity of the object-coverage gate. Promotion to `"error"` is a one-line
 *  flip here, which activates an already-written test rather than requiring new
 *  authoring under release pressure.
 *
 *  It stays `"warn"`, and the reason is measured rather than cautious:
 *
 *  - On a real 120-file estate carrying a SINGLE requirement, this gate reports
 *    93 unclaimed entities — every entity in the repository. At `"error"` a
 *    project adopting requirements incrementally fails its first `verify` after
 *    authoring one entry, which teaches people to delete the entry.
 *  - The gate is satisfiable without being informative: `claimedObjects` below
 *    counts a claim from any requirement at any level and any status, so
 *    appending an FQN to an existing list clears it. Green proves an entity is
 *    NAMED, never that it is understood.
 *  - The experiment meant to settle whether forcing it yields real entries or
 *    padding stopped at its ceiling probe: at `"warn"` agents already authored
 *    proper L3/L4/L5 entries for what they added, so the arms could not differ.
 *    That is not evidence promotion is useless — it is evidence that instrument
 *    cannot see it.
 *
 *  spec/design-docs/2026-08-11-prereg-duplication-and-levels.md, "Round E result". */
export const OBJECT_COVERAGE_SEVERITY: Severity = "warn";

/**
 * Split a member reference into its owning object ref and the dotted member path.
 * `::` qualifies the ROOT-level node only, so the object ref ends at the FIRST
 * `.` after the last `::`.
 * `acme::sales::Order.total.display` -> `["acme::sales::Order", ["total","display"]]`
 */
export function splitMemberRef(ref: string): { owner: string; path: string[] } {
  const pkgEnd = ref.lastIndexOf(PACKAGE_SEPARATOR);
  const from = pkgEnd === -1 ? 0 : pkgEnd + PACKAGE_SEPARATOR.length;
  const dot = ref.indexOf(".", from);
  if (dot === -1) return { owner: ref, path: [] };
  return { owner: ref.slice(0, dot), path: ref.slice(dot + 1).split(".") };
}

/** Names the FIRST segment of a non-empty, unresolvable `path` under `obj`, and the node it
 *  was looked for under: `acme::shop::Order.reference.display` with `reference` still present
 *  reads "'acme::shop::Order.reference' has no member 'display'", not the whole tail. */
function missingMemberHint(obj: MetaData, path: string[]): string {
  let found = 0;
  while (found < path.length - 1 && resolveMember(obj, path.slice(0, found + 1)) !== undefined) found++;
  const parent = [obj.resolutionKey(), ...path.slice(0, found)].join(".");
  return ` '${parent}' has no member '${path[found]}'.`;
}

/** Resolution keys of every root-level object whose `extends` chain reaches
 *  `ancestor`. Walks the RESOLVED super pointer rather than the raw string, so a
 *  cross-package or dotted reference resolves the same way the loader resolved
 *  it — reading `superRef` here would be a second, divergent resolver. */
function subtypesOf(root: MetaData, ancestor: MetaData): string[] {
  const out: string[] = [];
  for (const cand of root.children()) {
    if (cand.type !== TYPE_OBJECT || cand === ancestor) continue;
    const seen = new Set<MetaData>();
    let cur = cand.superData;
    while (cur !== undefined && !seen.has(cur)) {
      seen.add(cur);
      if (cur === ancestor) { out.push(cand.resolutionKey()); break; }
      cur = cur.superData;
    }
  }
  return out;
}

/** Resolving attribute nodes on `node` along its `superData` chain (ADR-0039). */
function resolvingMetaAttrs(node: MetaData): MetaAttr[] {
  const out: MetaAttr[] = [];
  const seenNames = new Set<string>();
  const seenNodes = new Set<MetaData>();
  let cur: MetaData | undefined = node;
  while (cur !== undefined && !seenNodes.has(cur)) {
    seenNodes.add(cur);
    // ADR-0039: own — walking the superData chain to implement resolving MetaAttr lookup.
    for (const a of cur.ownMetaAttrs()) {
      if (seenNames.has(a.name)) continue;
      seenNames.add(a.name);
      out.push(a);
    }
    cur = cur.superData;
  }
  return out;
}

/** Resolved target nodes recorded on one `MetaAttr` by the loader's reference pass. */
function resolvedTargetsOf(attr: MetaAttr): MetaData[] {
  const rt = attr.resolvedTarget;
  if (rt === undefined) return [];
  if (Array.isArray(rt)) return rt.filter((t): t is MetaData => t !== undefined);
  return [rt as MetaData];
}

/**
 * Count estate typed links per requirement, read from the loader's resolved `ref`-facet
 * attributes in BOTH directions:
 *   - outgoing: a `ref`-facet attribute on a `requirement.*` pointing to a non-requirement node;
 *   - incoming: a `ref`-facet attribute on a non-requirement node pointing to a `requirement.*`.
 * Requirement-to-requirement references (such as `@supersededBy`) are excluded.
 */
function collectEstateTypedLinkCounts(root: MetaData): Map<MetaRequirement, number> {
  const counts = new Map<MetaRequirement, number>();
  const bump = (req: MetaRequirement, delta: number): void => {
    if (delta > 0) counts.set(req, (counts.get(req) ?? 0) + delta);
  };
  const walk = (node: MetaData): void => {
    if (node !== root) {
      const isReq = node.type === TYPE_REQUIREMENT;
      for (const attr of resolvingMetaAttrs(node)) {
        const targets = resolvedTargetsOf(attr);
        if (targets.length === 0) continue;
        if (isReq) {
          const nonReqTargets = targets.filter((t) => t.type !== TYPE_REQUIREMENT);
          bump(node as MetaRequirement, nonReqTargets.length);
        } else {
          for (const t of targets) {
            if (t.type === TYPE_REQUIREMENT) bump(t as MetaRequirement, 1);
          }
        }
      }
    }
    for (const child of node.children()) walk(child);
  };
  walk(root);
  return counts;
}

/** True when this requirement has at least one typed link (`@implementedBy` or an estate
 *  `ref`-facet link in either direction). */
function hasAnyTypedLink(
  req: MetaRequirement,
  estateLinks: ReadonlyMap<MetaRequirement, number>,
): boolean {
  return req.implementedBy().length > 0 || (estateLinks.get(req) ?? 0) > 0;
}

/** True when this requirement, or anything nested beneath it, has a typed link. Subtree-scoped
 *  deliberately: an L1 solution that delegates everything to its children links nothing directly,
 *  and flagging that would fire on the correct shape of every tree. */
function subtreeHasTypedLink(
  req: MetaRequirement,
  estateLinks: ReadonlyMap<MetaRequirement, number>,
): boolean {
  if (hasAnyTypedLink(req, estateLinks)) return true;
  for (const child of req.children()) {
    if (child.type !== TYPE_REQUIREMENT) continue;
    if (subtreeHasTypedLink(child as MetaRequirement, estateLinks)) return true;
  }
  return false;
}

/**
 * What `verify.requirements.levels: required` refuses about one requirement: no level, no
 * level 1 above it, a functional level 5 with no level 4 directly above it. A requirement with
 * no level has nothing to place, so it gets that one error; a functional one already has
 * `ERR_REQUIREMENT_BAD_LEVEL` for it, as has a level outside 1 to 5.
 *
 * Nesting is checked on every run (`ERR_REQUIREMENT_LEVEL_NESTING`), so a requirement with a
 * requirement above it is placed when its own top entry is: only the top entry is asked.
 */
function placeErrors(req: MetaRequirement): { code: string; message: string }[] {
  const level = req.level();
  if (level === undefined) {
    if (req.isFunctional()) return [];
    return [{
      code: ERR_REQUIREMENT_NO_LEVEL,
      message: `has no level. This project sets verify.requirements.levels to "required": nest it under ` +
        `the quality it belongs to and give it a level below its parent.`,
    }];
  }
  if (!Number.isInteger(level) || level < REQUIREMENT_MIN_LEVEL || level > REQUIREMENT_MAX_LEVEL) return [];

  const out: { code: string; message: string }[] = [];
  const parent = req.parent?.type === TYPE_REQUIREMENT ? (req.parent as MetaRequirement) : undefined;
  if (parent === undefined && level > REQUIREMENT_LEVEL_SOLUTION) {
    out.push({
      code: ERR_REQUIREMENT_NO_LEVEL_ONE,
      message: `is level ${level} and has no parent. Nest it under the level ${REQUIREMENT_LEVEL_SOLUTION} it belongs to.`,
    });
  }
  if (req.isFunctional() && level === REQUIREMENT_LEVEL_MEMBER && parent?.level() !== REQUIREMENT_LINK_FLOOR_LEVEL) {
    out.push({
      code: ERR_REQUIREMENT_L5_WITHOUT_L4,
      message: `says how something works, but no level 4 above it says what. Nest it under the level 4 it ` +
        `explains, or make it level 4 if it is a feature of its own.`,
    });
  }
  return out;
}

/**
 * Why a default from a package in `verify.requirements.answered` has no answer yet, or
 * undefined when it has one. It reads THAT there is an answer, never whether the answer is
 * true. `deferred` is an answer (an untracked one keeps its own warning), and so is `retired`.
 */
function unansweredMessage(
  req: MetaRequirement,
  estateLinks: ReadonlyMap<MetaRequirement, number>,
): string | undefined {
  const notes = req.attr(DOC_ATTR_NOTES);
  const hasNotes = typeof notes === "string" && notes.trim() !== "";
  if (req.hasOutstandingWork()) {
    const disposition = req.disposition();
    if (disposition === undefined) {
      return `nobody has answered this default. Set status live with the claim that makes it true, or ` +
        `disposition deferred with a ticket, or, when it does not apply, disposition accepted with the ` +
        `reason in notes.`;
    }
    if (disposition === REQUIREMENT_DISPOSITION_ACCEPTED && !hasNotes) {
      return `is accepted without a reason. Say in notes why this default does not apply here, or why the ` +
        `gap stays open.`;
    }
    return undefined;
  }
  if (req.status() === REQUIREMENT_STATUS_LIVE && !hasNotes && !subtreeHasTypedLink(req, estateLinks)) {
    return `is live, and nothing says what makes it true. Nest the claim that makes it true under it, with ` +
      `its implementedBy, or name the tool or the person that checks it in notes.`;
  }
  return undefined;
}

/** True when `req` has at least one typed link AND every `@implementedBy` ref on it resolves. */
function isCleanlyLinked(
  root: MetaData,
  req: MetaRequirement,
  estateLinks: ReadonlyMap<MetaRequirement, number>,
): boolean {
  const refs = req.implementedBy();
  const estateCount = estateLinks.get(req) ?? 0;
  if (refs.length === 0 && estateCount === 0) return false;
  const referrerPkg = effectiveRequirementPackage(req);
  for (const ref of refs) {
    const { owner, path } = splitMemberRef(ref);
    const node = resolveClaimTarget(root, owner, referrerPkg);
    if (node === undefined) return false;
    if (path.length > 0 && resolveMember(node, path) === undefined) return false;
  }
  return true;
}

/** True when `req` is a `live` level 4 or 5 functional requirement subject to test verification. */
function isVerifiableLiveRequirement(req: MetaRequirement): boolean {
  if (req.subType !== REQUIREMENT_SUBTYPE_FUNCTIONAL) return false;
  if (req.status() !== REQUIREMENT_STATUS_LIVE) return false;
  const level = req.level();
  return level === REQUIREMENT_LINK_FLOOR_LEVEL || level === REQUIREMENT_LEVEL_MEMBER;
}

/** One requirement's complete test identity set under each grain the generators emit. */
interface GrainIdentities {
  readonly concern: readonly RequirementTestIdentity[];
  readonly member: readonly RequirementTestIdentity[];
}

function identitiesByGrain(root: MetaData, entry: AddressedRequirement): GrainIdentities {
  const req = entry.node;
  const referrerPkg = effectiveRequirementPackage(req);
  const targets: ResolvedClaim[] = [];
  for (const ref of req.implementedBy()) {
    const target = resolveClaim(root, ref, referrerPkg);
    if (target === undefined) continue;
    targets.push({ ref, node: target, concern: concernOf(target) });
  }
  const walked: WalkedRequirement = {
    node: req,
    view: {
      subType: req.subType,
      level: req.level(),
      status: req.status(),
      path: entry.path,
      package: referrerPkg,
      implementedByTypes: [...new Set(targets.map((t) => t.concern))],
    },
    targets,
  };
  const of = (grain: "concern" | "member"): RequirementTestIdentity[] =>
    [...requirementTestUnits(walked, grain).keys()].map((unit) => requirementTestIdentity(walked, unit));
  return { concern: of("concern"), member: of("member") };
}

export type RequirementVerificationState =
  | { readonly status: "verified" }
  | {
      readonly status: "failed" | "skipped" | "missing";
      readonly ids: readonly string[];
      /** Witness keys that could not count, each with the other requirements sharing it. */
      readonly sharedKeys: ReadonlyMap<string, readonly string[]>;
    };

/**
 * Evaluate one requirement against a JUnit XML result map. It is verified when the complete
 * identity set of either grain passed. Matching is exact equality on `identity.id`, or on
 * `identity.witnessKey` when no other requirement has that key.
 */
function evaluateRequirementResults(
  fqn: string,
  grains: GrainIdentities,
  testResults: ReadonlyMap<string, TestOutcome>,
  keyOwners: ReadonlyMap<string, ReadonlySet<string>>,
): RequirementVerificationState {
  const isShared = (identity: RequirementTestIdentity): boolean =>
    (keyOwners.get(identity.witnessKey)?.size ?? 0) > 1;
  const outcomeOf = (identity: RequirementTestIdentity): TestOutcome | undefined => {
    const byId = testResults.get(identity.id);
    const byKey = isShared(identity) ? undefined : testResults.get(identity.witnessKey);
    return byKey === undefined ? byId : mergeTestOutcome(byId, byKey);
  };
  const passes = (set: readonly RequirementTestIdentity[]): boolean =>
    set.every((identity) => outcomeOf(identity) === "passed");
  if (passes(grains.concern) || passes(grains.member)) return { status: "verified" };

  const reportMember =
    grains.member.some((identity) => outcomeOf(identity) !== undefined) &&
    grains.concern.every((identity) => outcomeOf(identity) === undefined);
  const reported = [...(reportMember ? grains.member : grains.concern)].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );

  const failedIds: string[] = [];
  const skippedIds: string[] = [];
  const missingIds: string[] = [];
  const sharedKeys = new Map<string, readonly string[]>();
  for (const identity of reported) {
    if (isShared(identity) && !testResults.has(identity.id)) {
      sharedKeys.set(
        identity.witnessKey,
        [...(keyOwners.get(identity.witnessKey) ?? [])].filter((owner) => owner !== fqn).sort(),
      );
    }
    const outcome = outcomeOf(identity);
    if (outcome === "passed") continue;
    if (outcome === "failed") failedIds.push(identity.id);
    else if (outcome === "skipped") skippedIds.push(identity.id);
    else missingIds.push(identity.id);
  }
  if (failedIds.length > 0) return { status: "failed", ids: failedIds, sharedKeys };
  if (skippedIds.length > 0) return { status: "skipped", ids: skippedIds, sharedKeys };
  return { status: "missing", ids: missingIds, sharedKeys };
}

/** Verification state of every live L4/L5 functional requirement in `addressed`. */
function verificationStates(
  root: MetaData,
  addressed: readonly AddressedRequirement[],
  testResults: ReadonlyMap<string, TestOutcome>,
): Map<MetaRequirement, RequirementVerificationState> {
  const walked = addressed.map((entry) => ({
    node: entry.node,
    fqn: requirementFqn(effectiveRequirementPackage(entry.node), entry.path),
    grains: identitiesByGrain(root, entry),
  }));
  const keyOwners = new Map<string, Set<string>>();
  for (const { fqn, grains } of walked) {
    for (const identity of [...grains.concern, ...grains.member]) {
      const owners = keyOwners.get(identity.witnessKey);
      if (owners === undefined) keyOwners.set(identity.witnessKey, new Set([fqn]));
      else owners.add(fqn);
    }
  }
  const states = new Map<MetaRequirement, RequirementVerificationState>();
  for (const { node, fqn, grains } of walked) {
    if (!isVerifiableLiveRequirement(node)) continue;
    states.set(node, evaluateRequirementResults(fqn, grains, testResults, keyOwners));
  }
  return states;
}

/** A requirement paired with its ADDRESS — the dotted child-name path from the
 *  root, which is how every other node in the model is addressed, and which the
 *  requirement-test generator also turns into the stub's filename. */
export interface AddressedRequirement {
  readonly node: MetaRequirement;
  readonly path: string;
}

/**
 * Every `requirement.*` node in the tree, at any nesting depth, each with its
 * dotted path. Hierarchy IS nesting — an L1 solution contains its L2 segments —
 * so this is a walk, not a scan of a flat list keyed by a `parent` string.
 *
 * ONE derivation of the address for the gate AND the authoring lint, deliberately.
 * They are two sections of a single `meta verify` run, and when they walked
 * separately they addressed the same node two different ways — the gate by bare
 * `name`, which is ambiguous the moment two branches of a ledger reuse one, and the
 * lint by path. A reader cannot reconcile two addressings of one tree.
 *
 * The traversal descends through EVERY node rather than only through requirements:
 * a requirement somewhere the child rules did not anticipate is still gated, which
 * is the fail-closed direction for a gate.
 */
export function collectAddressedRequirements(root: MetaData): AddressedRequirement[] {
  const out: AddressedRequirement[] = [];
  const walk = (n: MetaData, prefix: string): void => {
    for (const c of n.children()) {
      // Only a requirement contributes a path segment. An intervening non-requirement
      // node is traversed THROUGH, so the address stays the requirement hierarchy.
      const isReq = c.type === TYPE_REQUIREMENT;
      const path = isReq ? (prefix === "" ? c.name : `${prefix}.${c.name}`) : prefix;
      if (isReq) out.push({ node: c as MetaRequirement, path });
      walk(c, path);
    }
  };
  walk(root, "");
  return out;
}


/**
 * Resolve a `@supersededBy` reference to a requirement in the same ledger (FR-039).
 *
 * A requirement is addressed the way every other node is: a package qualifies the
 * ROOT-level node only, and each dotted segment after it walks CHILD names — so
 * `acme::caps::Billing.InvoiceRecord` names the `InvoiceRecord` child of the
 * root-level `Billing`. A bare reference binds package-locally first and then at
 * root level, which is the ADR-0042 contract every other reference already follows.
 *
 * Deliberately resolves against the LEDGER, not the model: a capability is replaced
 * by another capability. Pointing this at an entity would be `@implementedBy` wearing
 * a different name, and `@implementedBy` is exactly what a retired entry may not have.
 */
export function resolveRequirementRef(
  addressed: readonly AddressedRequirement[],
  ref: string,
  referrerPkg: string,
): MetaRequirement | undefined {
  const keyed = new Map<string, MetaRequirement>();
  for (const { node, path } of addressed) {
    const pkg = effectiveRequirementPackage(node);
    if (pkg !== "") keyed.set(`${pkg}::${path}`, node);
    // Bare path is registered too, so a single-package ledger can reference
    // without repeating its own package on every line.
    if (!keyed.has(path)) keyed.set(path, node);
  }
  // An FQN binds exactly; a bare ref prefers the referrer's own package.
  const exact = keyed.get(ref);
  if (exact !== undefined) return exact;
  if (referrerPkg !== "") {
    const local = keyed.get(`${referrerPkg}::${ref}`);
    if (local !== undefined) return local;
  }
  return undefined;
}

/** The nodes alone, for callers with no use for the address. */
export function collectRequirements(root: MetaData): MetaRequirement[] {
  return collectAddressedRequirements(root).map((r) => r.node);
}

/**
 * What one `meta verify` run computes once and both requirement passes read.
 *
 * The gate and the summary each need the same two things, and each used to derive
 * both for itself — so a run walked the model twice and resolved every
 * `@implementedBy` claim twice, the second of which is the expensive half
 * (resolution is O(claims x root objects)). Threading the result rather than the
 * function is what the "SHARED by the gate and the summary" note on
 * `claimedObjectKeys` was always asking for.
 */
export interface RequirementScan {
  readonly addressed: readonly AddressedRequirement[];
  readonly claimedObjects: ReadonlySet<string>;
  /** FR-023 — narrows which entities `coverableEntities` counts. Undefined
   *  means "every non-abstract entity is coverable", exactly as before this
   *  option existed: a project with no dependencies gets no change at all.
   *  Threaded through so BOTH `coverableEntities` call sites (the gate and the
   *  summary) inherit the same narrowing — see `coverableEntities`. */
  readonly coverable?: (fqn: string) => boolean;
  /** FR-043 §5.4 — whether object coverage applies at all on this run. See
   *  {@link isProjectOwned}. Read by BOTH the gate and the summary from
   *  this one scan, for the same reason `claimedObjects` is shared: a summary that
   *  printed a ratio the gate had not enforced would be a measurement nobody could
   *  reconcile with the diagnostics beneath it. */
  readonly measureCoverage: boolean;
  /** ADR-0057 — the strict switch. When true, the functional EXISTENCE finding
   *  (`WARN_REQUIREMENT_NOTHING_IMPLEMENTS`) is reported at severity `error`; the code,
   *  path and message do not change, and no other diagnostic is touched. Carried on
   *  the scan, like `measureCoverage`, so a caller decides it once per run. */
  readonly requireImplementers: boolean;
  /** `verify.requirements.missing` — `warn` (default) reports `WARN_REQUIREMENT_LEDGER_EMPTY`
   *  on a project with writable entities and no requirement of its own; `off` does not. */
  readonly requirementsMissing: VerifyRequirementsMissing;
  /** `verify.requirements.levels` — `required` refuses a requirement of the project's own that
   *  has no place in the tree. */
  readonly levels: VerifyRequirementsLevels;
  /** `verify.requirements.levelOne` — how many functional level 1s the project has of its own.
   *  Undefined counts nothing. */
  readonly levelOne: number | undefined;
  /** `verify.requirements.answered` — the packages whose non-functional requirements with no
   *  level, or at level 3 or deeper, each need an answer. */
  readonly answered: readonly string[];
  /** The addressed requirements that are the PROJECT's: not a shipped library's and not a
   *  dependency's. See {@link isProjectOwned}. The level settings look at these only. */
  readonly projectOwned: ReadonlySet<MetaRequirement>;
  /** Estate typed links per requirement, read from the loader's resolved `ref`-facet
   *  attributes in both directions (excluding requirement-to-requirement references). */
  readonly estateLinks: ReadonlyMap<MetaRequirement, number>;
  /** Parsed JUnit XML test outcomes (`name -> outcome`), or undefined when no results file
   *  was supplied on this run. */
  readonly testResults?: ReadonlyMap<string, TestOutcome>;
  /** `--require-verified`, `META_REQUIRE_VERIFIED=1`, or `verify.requirements.verified: required`.
   *  Raises `WARN_REQUIREMENT_LIVE_NOT_VERIFIED` to severity `error`, and fails when live L4/L5
   *  functional requirements exist with no results file supplied. */
  readonly requireVerified: boolean;
  /** Qualified paths (`<pkg>::<path>` or `<path>`) of live L4/L5 functional requirements whose
   *  generated stub still matches the hash recorded in `.metaobjects/.gen-state/.hashes/`. */
  readonly untouchedStubs: ReadonlySet<string>;
  /** Per-requirement verification state, computed once when `testResults` is defined. */
  readonly verificationByReq: ReadonlyMap<MetaRequirement, RequirementVerificationState>;
}

/**
 * Did the ADOPTER author this requirement?
 *
 * Two answers hang on it. Object coverage is measured when any requirement is the
 * adopter's, and the level settings (`verify.requirements.levels`, `levelOne`) look at the
 * adopter's only, so a library or a dependency never fails a project for its own shape.
 *
 * FR-043 §5.4, and the rule exists because `checkRequirements` activates object
 * coverage on the presence of any requirement at all. A library ships its own ledger
 * — `iam` ships eleven entries — so without this, opting into a library would switch
 * the unclaimed-entity gate on across a project that has never written a requirement,
 * and report every entity in it. The gate would then be measuring the LIBRARY's
 * decision to ship a ledger rather than anything the adopter did.
 *
 * Provenance is the library's declared PACKAGE. That is a manifest fact the standalone
 * library gate resolves against the library loaded alone, whereas a node's source id
 * differs between the on-disk dev layout (an absolute path) and the embedded one
 * (`library:<ref>.yaml`) — a rule keyed on source would hold in this repo and stop
 * holding in an installed build.
 *
 * An adopter OVERLAYING a library requirement (§5.5) is deliberately not authoring one:
 * the overlay merges into the library's node, in the library's package, and disagreeing
 * with a shipped verdict is a statement about the library's design rather than about
 * what the adopter's own model is for. Treating it as activation would mean correcting
 * one library entry silently acquired a coverage gate over the whole estate.
 */
function isProjectOwned(
  r: AddressedRequirement,
  libPkgs: ReadonlySet<string>,
  imported?: (fqn: string) => boolean,
): boolean {
  const pkg = effectiveRequirementPackage(r.node);
  // FR-023 — a dependency's requirement, inherited or not, is the publisher's design for
  // the same reason a library's is, and cannot switch coverage on either.
  return !libPkgs.has(pkg) && !(imported?.(requirementFqn(pkg, r.path)) ?? false);
}

/** The key a collection predicate reads for a requirement: its effective package and its
 *  dotted path, as `<package>::<path>` (just the path when the package is empty). */
function requirementFqn(pkg: string, path: string): string {
  return pkg === "" ? path : `${pkg}::${path}`;
}

export function scanRequirements(
  root: MetaData,
  opts?: {
    coverable?: (fqn: string) => boolean;
    /** Force coverage on or off instead of deriving it. The one caller that legitimately
     *  knows better is the gate over a SHIPPED library loaded standalone: there the
     *  library IS the project under test, and "every entity this library ships is claimed
     *  by its own ledger" is exactly what is being asserted — so the derivation would
     *  switch the check off precisely where it is the point. */
    measureCoverage?: boolean;
    /** Raise WARN_REQUIREMENT_NOTHING_IMPLEMENTS to severity "error". Default false. */
    requireImplementers?: boolean;
    /** `verify.requirements.missing`. Default `warn`. */
    requirementsMissing?: VerifyRequirementsMissing;
    /** `verify.requirements.levels`. Default `optional`. */
    levels?: VerifyRequirementsLevels;
    /** `verify.requirements.levelOne`. Undefined counts nothing. */
    levelOne?: number | undefined;
    /** `verify.requirements.answered`. Default none. */
    answered?: readonly string[];
    /** Parsed JUnit XML test outcomes (`name -> outcome`). Undefined when no results file
     *  was supplied. */
    testResults?: ReadonlyMap<string, TestOutcome>;
    /** Raise `WARN_REQUIREMENT_LIVE_NOT_VERIFIED` to severity "error" and fail when no
     *  results file is given for live L4/L5 functional requirements. Default false. */
    requireVerified?: boolean;
    /** Requirement qualified paths whose generated stub is untouched per the hash manifest. */
    untouchedStubs?: ReadonlySet<string>;
    /** FR-023 — which requirements are this project's ledger (`Collection.inLedger`), read
     *  with `<package>::<path>`. One left out is still loaded, so an overlay of it resolves,
     *  but nothing here addresses it: not checked, summarised, linted or claimed. Undefined
     *  means every loaded requirement, as before the option existed. */
    inLedger?: (fqn: string) => boolean;
    /** FR-023 — is `<package>::<path>` a dependency's (`Collection.imported`)? Such a
     *  requirement, even an inherited one, never switches object coverage on. */
    imported?: (fqn: string) => boolean;
  },
): RequirementScan {
  const inLedger = opts?.inLedger;
  const addressed = collectAddressedRequirements(root).filter(
    (r) => inLedger === undefined || inLedger(requirementFqn(effectiveRequirementPackage(r.node), r.path)),
  );
  const libPkgs = libraryPackages();
  const projectOwned = new Set(
    addressed.filter((r) => isProjectOwned(r, libPkgs, opts?.imported)).map((r) => r.node),
  );
  const estateLinks = collectEstateTypedLinkCounts(root);
  const verificationByReq =
    opts?.testResults === undefined
      ? new Map<MetaRequirement, RequirementVerificationState>()
      : verificationStates(root, addressed, opts.testResults);
  return {
    addressed,
    claimedObjects: claimedObjectKeys(root, addressed.map((r) => r.node)),
    measureCoverage: opts?.measureCoverage ?? projectOwned.size > 0,
    requireImplementers: opts?.requireImplementers ?? false,
    requirementsMissing: opts?.requirementsMissing ?? "warn",
    levels: opts?.levels ?? "optional",
    levelOne: opts?.levelOne,
    answered: opts?.answered ?? [],
    projectOwned,
    estateLinks,
    requireVerified: opts?.requireVerified ?? false,
    untouchedStubs: opts?.untouchedStubs ?? new Set<string>(),
    verificationByReq,
    // `exactOptionalPropertyTypes` — an omitted key, never an explicit `undefined`.
    ...(opts?.testResults !== undefined ? { testResults: opts.testResults } : {}),
    ...(opts?.coverable !== undefined ? { coverable: opts.coverable } : {}),
  };
}

/**
 * Format one `Diagnostic` as a printed TEXT line. Named `formatDiagnostic`, not
 * `fmt`: `fmt` is the commands' OUTPUT FORMAT parameter, and a shadow of it
 * anywhere near this code is how a structured run quietly reverts to text.
 * Shared by the requirement gate/lint, `meta gen`'s stop on it AND the overlay lint — every advisory or
 * gate pass that speaks in `Diagnostic` prints it identically.
 */
export function formatDiagnostic(d: Diagnostic): string {
  return `  ${d.code}${d.path !== undefined ? ` [${d.path}]` : ""}: ${d.message}`;
}

/** The options a project's settings decide, as every reader of them passes them on: `meta
 *  verify`, `meta gen` and the explorer's ledger. One place, so a new setting reaches all three. */
export function scanOptionsOf(settings: RequirementSettings): {
  requirementsMissing: VerifyRequirementsMissing;
  levels: VerifyRequirementsLevels;
  levelOne: number | undefined;
  answered: readonly string[];
} {
  return {
    requirementsMissing: settings.requirementsMissing,
    levels: settings.requirementsLevels,
    levelOne: settings.requirementsLevelOne,
    answered: settings.requirementsAnswered,
  };
}

/** The `verify.requirements` settings the gate reads from a project's config. */
export type RequirementSettings = Pick<
  RulesSettings,
  "requirementsMissing" | "requirementsLevels" | "requirementsLevelOne" | "requirementsAnswered"
>;

/** Has the project switched on any of `levels`, `levelOne` or `answered`? Then code generation
 *  writes nothing while the requirement gate reports an error (ADR-0057 Amendment 3). */
export function refusesBeforeGenerating(settings: RequirementSettings): boolean {
  return settings.requirementsLevels === "required"
    || settings.requirementsLevelOne !== undefined
    || settings.requirementsAnswered.length > 0;
}

/**
 * Resolution keys of every object claimed by a requirement.
 *
 * SHARED by the gate and the summary deliberately. The two used to compute this
 * separately and drifted: the summary missed the extends-chain propagation the
 * gate applies to an ARCHITECTURAL claim, so a project using the documented
 * BaseEntity pattern got a summary reporting entities as unclaimed while the
 * gate beneath it named none. A summary that contradicts its own diagnostics
 * reads as a measurement and cannot be reconciled with the run that produced it.
 */
function claimedObjectKeys(root: MetaData, reqs: MetaRequirement[]): Set<string> {
  const claimed = new Set<string>();
  for (const req of reqs) {
    // A PLANNED requirement never contributes to coverage. Otherwise the
    // cheapest way to clear an unclaimed-entity warning would be to declare an
    // intention — the gate would measure ambition rather than work.
    if (req.isPlanned()) continue;
    // referrerPkg is the requirement's own effective package, so a bare ref
    // binds package-locally under the ADR-0042 contract — the loader's own
    // resolver, never a parallel name scan (#228).
    const referrerPkg = effectiveRequirementPackage(req);
    for (const ref of req.implementedBy()) {
      const { owner, path } = splitMemberRef(ref);
      const node = resolveClaimTarget(root, owner, referrerPkg);
      if (node === undefined) continue;
      if (path.length > 0 && resolveMember(node, path) === undefined) continue;
      claimed.add(node.resolutionKey());
      // ARCHITECTURAL claims propagate DOWN the extends chain; functional ones
      // do not. A policy ("every row is addressable") claimed on an abstract
      // BaseEntity genuinely holds for everything extending it — that is what
      // universality means, and without this the documented BaseEntity pattern
      // is worse than not using it. A functional claim is the opposite: it says
      // this entity exists for a REASON, and inheriting a reason from a shared
      // base would mean adding an entity no longer forces anyone to say what it
      // is for. Same mechanism, opposite polarity — as everywhere else in the
      // subtype split.
      if (req.subType === REQUIREMENT_SUBTYPE_ARCHITECTURAL) {
        for (const sub of subtypesOf(root, node)) claimed.add(sub);
      }
    }
  }
  return claimed;
}

/**
 * The entities object coverage measures — and the same set for the gate and the
 * summary, for the reason given on `claimedObjectKeys`.
 *
 * An ABSTRACT entity is shape, not data: there is no table and no rows, so
 * demanding a capability claim for it is the same category error as demanding
 * one for an object.value. It is exempt for the same reason.
 *
 * FR-023: an entity loaded from a dependency's synced snapshot is load-only —
 * the publisher owns it, and this project never declared it — unless the
 * project's own `scope.include` names the dependency's package literally
 * (`Collection.inScope`, threaded in as `coverable`). Demanding a capability
 * claim for an import nobody here opted into owning would report a project as
 * failing to claim entities it does not own. `coverable` is applied INSIDE
 * this function, once, so every call site inherits it — the alternative
 * (filtering at a call site) is exactly the shape of bug this task exists to
 * avoid: the other call site would keep counting imports.
 */
function coverableEntities(root: MetaData, coverable?: (fqn: string) => boolean): MetaData[] {
  return root.children().filter(
    (n) =>
      n.type === TYPE_OBJECT && n.subType === OBJECT_SUBTYPE_ENTITY && !n.isAbstract &&
      (coverable === undefined || coverable(n.resolutionKey())),
  );
}

/**
 * How many coverable entities store data: concrete, with a writable source (declared or
 * inherited, ADR-0039), and not in a shipped library's package. The count behind
 * `WARN_REQUIREMENT_LEDGER_EMPTY`.
 */
function writableProjectEntities(root: MetaData, coverable?: (fqn: string) => boolean): number {
  const libPkgs = libraryPackages();
  let n = 0;
  for (const ent of coverableEntities(root, coverable)) {
    const key = ent.resolutionKey();
    const sep = key.lastIndexOf(PACKAGE_SEPARATOR);
    if (libPkgs.has(sep < 0 ? "" : key.slice(0, sep))) continue;
    if (ent.children().some((c) => isWritableSource(c))) n++;
  }
  return n;
}

/**
 * Check the requirement tree against the loaded model.
 *
 * What a clean run proves: referential integrity — links sit at or below the
 * link floor, nesting agrees with levels, and references resolve. What it CANNOT
 * prove: that a status is *true*, or that a node actually implements the
 * requirement claiming it. No test can. That truth is the adopter's job.
 */
export function checkRequirements(root: MetaData, scan: RequirementScan = scanRequirements(root)): Diagnostic[] {
  const out: Diagnostic[] = [];
  const { addressed, claimedObjects, coverable, measureCoverage } = scan;

  // The one finding about an ABSENT ledger. Pillar 5 used to promise a project with no
  // requirement "no change at all"; the captain reversed that on 2026-12-05 for projects
  // that store data: a project with writable entities and no requirement of its own gets
  // ONE advisory, never an error (no setting raises it), and `verify.requirements.missing:
  // off` silences it. "Of its own" is the coverage-activation rule (FR-043 §5.4): an empty
  // ledger file, a library's ledger or a dependency's counts as none. A library's entities
  // (`iam/db`) and a dependency's do not make a project one that stores data. A forced
  // `measureCoverage` (the standalone library gate) is the library's own ledger, so no advice.
  if (!measureCoverage && scan.requirementsMissing !== "off") {
    const n = writableProjectEntities(root, coverable);
    if (n > 0) {
      out.push({
        severity: "warn", code: WARN_REQUIREMENT_LEDGER_EMPTY,
        message:
          `${n} writable ${n === 1 ? "entity" : "entities"} and no requirement of the project's own, ` +
          `so nothing records what the software is for. Declare a requirement.functional for each ` +
          `feature, or set "verify": { "requirements": { "missing": "off" } } in .metaobjects/config.json.`,
      });
    }
  }
  // -- the two findings about the ledger as a whole ----------------------------
  // Before the early return: a listed package that is not in the ledger is refused, and never
  // read as "nothing to answer", above all when no requirement loaded at all.
  for (const pkg of new Set(scan.answered)) {
    if (addressed.some((r) => effectiveRequirementPackage(r.node) === pkg)) continue;
    out.push({
      severity: "error", code: ERR_REQUIREMENT_UNANSWERED,
      message:
        `verify.requirements.answered lists package '${pkg}', and this project's ledger holds no requirement ` +
        `of it. Check the name and that the package is loaded; a dependency's package must also be named in ` +
        `requirements.inherit.`,
    });
  }
  if (scan.levelOne !== undefined) {
    const levelOnes = addressed
      .filter(({ node }) =>
        scan.projectOwned.has(node) && node.subType === REQUIREMENT_SUBTYPE_FUNCTIONAL
        && node.level() === REQUIREMENT_LEVEL_SOLUTION && node.status() !== REQUIREMENT_STATUS_RETIRED)
      .map((r) => r.path)
      .sort();
    if (levelOnes.length > scan.levelOne) {
      out.push({
        severity: "error", code: ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE,
        message:
          `${levelOnes.length} functional requirements at level ${REQUIREMENT_LEVEL_SOLUTION}, and this project ` +
          `declares ${scan.levelOne} (verify.requirements.levelOne): ${levelOnes.join(", ")}. Move what belongs ` +
          `under another one to level 2, or raise the number if the application has more.`,
      });
    }
  }

  if (addressed.length === 0) return out; // opt-in by declaration — no requirements, nothing more to say

  const formerNameHint = formerNameHints(root);
  for (const { node: req, path: reqPath } of addressed) {
    const report = (d: Diagnostic): void => { diagnosticRequirement.set(d, req); out.push(d); };
    const architectural = req.subType === REQUIREMENT_SUBTYPE_ARCHITECTURAL;
    const level = req.level();
    const refs = req.implementedBy();

    // -- the level rules -------------------------------------------------------
    // A functional requirement MUST be levelled. An architectural one MAY be,
    // and levelling is the OPT-IN: unlevelled it is the original flat,
    // object-independent policy and these rules must not touch it. Once a level
    // is present the node has joined a tree, and `@level`'s own registered
    // description promises that "the same rules as functional apply: nesting
    // must agree with the level". Enforcing that here is what makes the promise
    // true — a levelled architectural node used to be exempt from BOTH checks,
    // so an ISO-25010 tree could re-ascend or declare a level 7 in silence.
    const levelled = level !== undefined;
    if (!architectural || levelled) {
      if (!levelled || !Number.isInteger(level)
          || level < REQUIREMENT_MIN_LEVEL || level > REQUIREMENT_MAX_LEVEL) {
        report({
          severity: "error", code: ERR_REQUIREMENT_BAD_LEVEL, path: reqPath,
          message: `level must be an integer ${REQUIREMENT_MIN_LEVEL}-${REQUIREMENT_MAX_LEVEL} (got ${String(level)}). ` +
            `L1 solution, L2 segment (app/library), L3 service, L4 what it does, L5 how it does it.` +
            (architectural ? ` On an architectural requirement the level is optional — omit it for a flat policy.` : ``),
        });
      }
      // Nesting IS the hierarchy, so a child must sit strictly below its parent.
      const parent = req.parent;
      if (parent !== undefined && parent.type === TYPE_REQUIREMENT) {
        const pl = (parent as MetaRequirement).level();
        if (pl !== undefined && level !== undefined && level <= pl) {
          report({
            severity: "error", code: ERR_REQUIREMENT_LEVEL_NESTING, path: reqPath,
            message: `nested under "${parent.name}" (level ${pl}) but declares level ${level}. ` +
              `Nesting is the hierarchy — a child sits strictly below its parent.`,
          });
        }
      }
    }

    // -- a place in the tree (verify.requirements.levels: required) -------------
    if (scan.levels === "required" && scan.projectOwned.has(req)) {
      for (const d of placeErrors(req)) report({ severity: "error", ...d, path: reqPath });
    }

    // -- an answer to every default (verify.requirements.answered) --------------
    if (architectural && (level === undefined || level >= REQUIREMENT_LEVEL_SERVICE)
        && scan.answered.includes(effectiveRequirementPackage(req))) {
      const message = unansweredMessage(req, scan.estateLinks);
      if (message !== undefined) {
        report({ severity: "error", code: ERR_REQUIREMENT_UNANSWERED, path: reqPath, message });
      }
    }

    // -- the link boundary ----------------------------------------------------
    if (refs.length > 0 && !req.mayReferenceModel()) {
      report({
        severity: "error", code: ERR_REQUIREMENT_LINK_ABOVE_FLOOR, path: reqPath,
        message: `'implementedBy' is legal at L${REQUIREMENT_LINK_FLOOR_LEVEL} and ` +
          `L${REQUIREMENT_MAX_LEVEL} only. L1-L3 are organisational and never reference ` +
          `the model — move the links to a nested L${REQUIREMENT_LINK_FLOOR_LEVEL} child.`,
      });
      continue;
    }

    for (const ref of refs) {
      const { owner, path } = splitMemberRef(ref);
      // referrerPkg is the requirement's own effective package, so a bare ref
      // binds package-locally under the ADR-0042 contract — the loader's own
      // resolver, never a parallel name scan (#228).
      const referrerPkg = effectiveRequirementPackage(req);
      const node = resolveClaimTarget(root, owner, referrerPkg);
      const isObjectRef = path.length === 0;

      const resolved = node !== undefined && (isObjectRef || resolveMember(node, path) !== undefined);
      if (!resolved) {
        // Severity is CONDITIONAL ON STATUS, and the asymmetry inverts as a pair.
        // On `planned` the nodes do not exist YET — that is the entry doing its
        // job, and the reason this check cannot live in the loader.
        if (req.requiresLiveNodes()) {
          // The did-you-mean hint answers an OBJECT that failed to resolve. When the object
          // resolved and only the member is gone, it listed that same object back and said
          // to qualify it: name the member instead.
          // A name the model says was renamed has one answer, so it replaces the guesses.
          const renamed = formerNameHint(`'${ref}'.`);
          const hint = renamed !== "" ? renamed
            : node === undefined ? didYouMeanHint(root, owner) : missingMemberHint(node, path);
          report({
            severity: "error", code: ERR_REQUIREMENT_DANGLING_REF, path: reqPath,
            message: `'${ref}' does not resolve in the loaded model (status '${String(req.status())}' — ` +
              `the model moved and the requirement is stale).` + hint,
          });
        }
      }
    }

    // -- @supersededBy resolution (FR-039) ------------------------------------
    // The 2026-08-10 ruling asked for exactly this at point 4 — "a supersededBy
    // that RESOLVES (FQN-checked, so verify can fail on a dangling one), turning
    // 'deleted in S6' from an inert comment into a build gate" — and 0.24.0
    // deregistered the unresolved string version without ever building it.
    //
    // Resolution is what makes a supersession CHAIN survive. A prose note points
    // one hop and rots when that hop is itself retired; a resolved reference does
    // not, because the target is a real node carrying its own @supersededBy.
    //
    // The target is a REQUIREMENT, not a model node: a capability is replaced by
    // another capability. It resolves package-locally under ADR-0042 through the
    // requirement's own effective package, exactly as @implementedBy does.
    const superseded = req.supersededBy();
    if (superseded !== undefined) {
      const referrerPkg = effectiveRequirementPackage(req);
      if (resolveRequirementRef(addressed, superseded, referrerPkg) === undefined) {
        report({
          severity: "error", code: ERR_REQUIREMENT_DANGLING_REF, path: reqPath,
          message: `@supersededBy '${superseded}' does not name a requirement in the loaded ` +
            `ledger. It must name the requirement that REPLACED this one — if nothing did, ` +
            `drop the attribute and let \`notes\` carry why the capability went.`,
        });
      }
    }

    // -- architectural universality, v1: claim-set arithmetic -----------------
    // A live policy claimed by nothing is the audited-base case: declared and
    // applied to nothing. Deliberately NOT a violation-predicate DSL — that
    // would be the registration this design already argued its way to, arriving
    // a second time through the back door.
    const status = req.status();
    const live = status !== undefined
      && REQUIREMENT_STATUSES_REQUIRING_LIVE_NODES.includes(status as RequirementStatus);
    // Two exemptions, both structural rather than lenient, and a third a project asks for: in a
    // package `verify.requirements.answered` lists, the answer decides.
    //
    // `planned` — a policy that is not built yet is SUPPOSED to be applied to
    // nothing, so the check would fire on precisely the entries it should stay
    // quiet about.
    //
    // An ORGANISATIONAL node in a levelled architectural tree — an "ISO 25010
    // Security" at L1 delegates to its children and names nothing, exactly as
    // an L1 functional node does. mayReferenceModel() is the right predicate
    // because it already encodes "is this tier allowed to name the model at
    // all": true for a flat policy (the original form), false for L1-L3 of a
    // levelled one, true again at the link floor.
    if (architectural && live && req.implementedBy().length === 0 && req.mayReferenceModel()
        && !scan.answered.includes(effectiveRequirementPackage(req))) {
      report({
        severity: "error", code: ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS, path: reqPath,
        message: `architectural requirement is '${String(status)}' but nothing implements it. ` +
          `Its check is universality — a claim set of zero means the policy is declared and unapplied.`,
      });
    }

    // -- disposition: the decision, not the state -----------------------------
    const disposition = req.disposition();
    if (disposition !== undefined && !req.hasOutstandingWork()) {
      report({
        severity: "warn", code: WARN_REQUIREMENT_DISPOSITION_NOT_APPLICABLE, path: reqPath,
        message: `carries @disposition '${disposition}' but its status is '${String(status)}', which has no ` +
          `outstanding work to decide about. A disposition is meaningful on 'planned' and 'partial' only — ` +
          `on any other status the decision IS the status.`,
      });
    }
    // -- functional existence, SUBTREE-scoped ---------------------------------
    // A functional requirement's check is EXISTENCE: it is flagged when nothing
    // links to it — a WARNING, deliberately (a ledger authored ahead of its links
    // is the normal incremental state). Counts both `@implementedBy` and any
    // estate `ref`-facet link in either direction.
    //
    // The strict switch (ADR-0057, `meta verify --require-implementers`) raises the
    // SEVERITY for a project whose ledger has caught up with its links. The code
    // keeps its `WARN_` name on purpose: it identifies the finding, and one finding
    // under two codes would split every suppression and corpus case that keys on it.
    if (!architectural && live && !subtreeHasTypedLink(req, scan.estateLinks)) {
      report({
        severity: scan.requireImplementers ? "error" : "warn",
        code: WARN_REQUIREMENT_NOTHING_IMPLEMENTS, path: reqPath,
        message: `is '${String(status)}' but neither it nor anything nested under it has a typed link. ` +
          `A functional requirement's check is existence — a subtree with no typed link is connected ` +
          `to nothing in the model.`,
      });
    }

    // -- test-result verification for live L4/L5 functional requirements -------
    // A link proves both ends exist; only a passing test bound to the requirement
    // proves the behaviour ran and passed. `planned`, `partial` and `retired` raise
    // nothing here.
    if (isVerifiableLiveRequirement(req)) {
      if (scan.testResults !== undefined) {
        const state = scan.verificationByReq.get(req);
        if (state !== undefined && state.status !== "verified") {
          const idsText = state.ids.map((id) => `'${id}'`).join(", ");
          const reason = state.status === "failed"
            ? `failed (${idsText})`
            : state.status === "skipped"
              ? `was skipped (${idsText})`
              : `is not in the results (${idsText})`;
          const shared = [...state.sharedKeys]
            .map(([key, others]) =>
              ` Witness key '${key}' is shared with ${others.map((o) => `'${o}'`).join(", ")}, so only the full id counts.`)
            .join("");
          report({
            severity: scan.requireVerified ? "error" : "warn",
            code: WARN_REQUIREMENT_LIVE_NOT_VERIFIED,
            path: reqPath,
            message: `is 'live' but its requirement test ${reason}.${shared}`,
          });
        }
      } else if (scan.requireVerified) {
        report({
          severity: "error",
          code: WARN_REQUIREMENT_LIVE_NOT_VERIFIED,
          path: reqPath,
          message: `is 'live' and verification is required, but no test results file was supplied.`,
        });
      }
    }

    if (disposition === REQUIREMENT_DISPOSITION_DEFERRED && req.trackedBy().length === 0) {
      report({
        severity: "warn", code: WARN_REQUIREMENT_DEFERRED_UNTRACKED, path: reqPath,
        message: `is deferred but names no @trackedBy issue. Deferring without a ticket is how a known gap ` +
          `becomes an unknown one — nothing will raise it again.`,
      });
    }
  }

  // -- object coverage: adding an entity forces a requirement -----------------
  // Binary per entity, never a ratio: a "% claimed" number measures what the
  // schema can express, is biased against the hardest rules, and invites
  // optimising the number.
  //
  // SCOPE, stated because it is a decision and not an oversight:
  //
  //   ENTITIES ONLY. `object.value` and `object.projection` are exempt. A value is a
  //   shape (a DTO, a payload, a message) and a projection is DERIVED from an entity
  //   that is itself claimable — requiring both to carry their own capability claim
  //   would multiply entries without adding information.
  //
  //   OBJECT GRAIN ONLY. Fields, views, validators and identities are never required
  //   to be claimed. Member-grain coverage is the "thousands of meaningless links"
  //   failure `spec/capability-ledger.md` argues against: plumbing members are covered
  //   by ARCHITECTURAL requirements with high fan-out (one uuid-PK rule claims every
  //   entity), not by a per-member entry. L5 exists so a claim about a specific member
  //   CAN be made when it carries real meaning — never so that every member must.
  //
  // So a green run means "every entity is claimed by something", not "every node is
  // described". The stronger reading would be false.
  //   ADOPTER-AUTHORED ONLY. FR-043 §5.4 — see `isProjectOwned`. A library's
  //   ledger is counted and checked, but it cannot volunteer you for coverage.
  for (const ent of measureCoverage ? coverableEntities(root, coverable) : []) {
    const key = ent.resolutionKey();
    if (!claimedObjects.has(key)) {
      out.push({
        severity: OBJECT_COVERAGE_SEVERITY, code: WARN_REQUIREMENT_OBJECT_UNCLAIMED, node: key,
        message: `no requirement claims '${key}'. Add it to an L${REQUIREMENT_LINK_FLOOR_LEVEL} requirement's 'implementedBy'.`,
      });
    }
  }

  return out;
}

/**
 * Count what the ledger contains, for the line `meta verify` prints on EVERY
 * run — including a clean one.
 *
 * This exists because silence is ambiguous. A run that prints nothing cannot be
 * told apart from a run that checked nothing, and an entry that skipped a whole
 * grain of the model looks exactly like one that covered it. The counts below
 * are deliberately the ones an author would otherwise have to write a script to
 * get: how many gaps are recorded, and how many of those nobody has ruled on.
 */
export function summariseRequirements(
  root: MetaData,
  scan: RequirementScan = scanRequirements(root),
): RequirementSummary | undefined {
  const reqs = scan.addressed.map((r) => r.node);
  if (reqs.length === 0) return undefined; // opt-in by declaration

  const measured = scan.testResults !== undefined;
  const summary: RequirementSummary = {
    total: reqs.length,
    functional: 0,
    architectural: 0,
    byStatus: {},
    undecided: 0,
    deferredUntracked: 0,
    liveLinked: 0,
    verificationMeasured: measured,
    untouchedStubs: 0,
    ...(measured ? { liveVerified: 0, liveNotVerified: 0, liveFailed: 0, liveSkipped: 0, liveMissing: 0 } : {}),
    // The coverage pair is filled in below only when the run measures coverage —
    // `exactOptionalPropertyTypes`, so the keys are absent rather than undefined.
  };

  // `undecided` counts only the requirements a `@disposition` could actually
  // SETTLE. A parent is `partial` because a descendant is, so a disposition on it
  // would have to mean "we accept that memory is incomplete" — which settles
  // nothing, names no work, and cannot be acted on.
  //
  // Measured on a real ledger before this was written: one adopter's tree printed
  // "19 recorded gap(s) with no @disposition", and SIXTEEN of the nineteen were
  // roll-up parents (`assistant`, `memory`, `security`, `understanding`,
  // `conversation`, `growth`, `action`). Three were leaves anyone could rule on.
  // Overstating by 6x is not cosmetic: a count nobody can action is a count
  // everybody learns to skip, and the real gaps then ride along inside it
  // invisibly — the opposite of what the line exists to do.
  //
  // Ancestry comes from the scan's own dotted PATHS rather than a second
  // traversal, so this cannot disagree with how every other check addresses a
  // node. `::` carries no dot, so splitting on "." keeps a package-qualified root
  // segment intact. EVERY ancestor is excluded, not only the immediate parent:
  // real ledgers are five deep, and an L1 node three levels above the work is no
  // more actionable than the L2 one.
  //
  // A descendant marks its ancestors whether or not it is itself DISPOSED, and
  // that asymmetry is the point. Once the only outstanding leaf under a parent has
  // been ruled on, nothing beneath that parent is owed — so the parent must not be
  // resurrected as a fresh decision by the roll-up status the ruled-on child gave
  // it. Skipping disposed descendants here would do exactly that: it was the first
  // implementation, and the test for the disposed-child tree caught it.
  const rollUpAncestors = new Set<string>();
  for (const { node, path } of scan.addressed) {
    if (!node.hasOutstandingWork()) continue;
    const segments = path.split(".");
    for (let i = 1; i < segments.length; i++) {
      rollUpAncestors.add(segments.slice(0, i).join("."));
    }
  }

  for (const { node: req, path } of scan.addressed) {
    if (req.subType === REQUIREMENT_SUBTYPE_ARCHITECTURAL) summary.architectural++;
    else summary.functional++;

    const status = req.status();
    // byStatus is UNCHANGED on purpose: a roll-up parent is still genuinely
    // `partial`, and the status breakdown is where that belongs. Only the
    // "decisions owed" line narrows.
    if (status !== undefined) summary.byStatus[status] = (summary.byStatus[status] ?? 0) + 1;

    if (
      req.hasOutstandingWork() &&
      req.disposition() === undefined &&
      !rollUpAncestors.has(path)
    ) {
      summary.undecided++;
    }
    if (req.disposition() === REQUIREMENT_DISPOSITION_DEFERRED && req.trackedBy().length === 0) {
      summary.deferredUntracked++;
    }
    if (status === REQUIREMENT_STATUS_LIVE && isCleanlyLinked(root, req, scan.estateLinks)) {
      summary.liveLinked++;
    }
    if (isVerifiableLiveRequirement(req)) {
      const qual = requirementFqn(effectiveRequirementPackage(req), path);
      const isUntouched = scan.untouchedStubs.has(qual);
      if (measured) {
        const state = scan.verificationByReq.get(req);
        if (state?.status === "verified") {
          summary.liveVerified = (summary.liveVerified ?? 0) + 1;
        } else {
          summary.liveNotVerified = (summary.liveNotVerified ?? 0) + 1;
          if (isUntouched) {
            summary.untouchedStubs++;
          } else if (state?.status === "failed") {
            summary.liveFailed = (summary.liveFailed ?? 0) + 1;
          } else if (state?.status === "skipped") {
            summary.liveSkipped = (summary.liveSkipped ?? 0) + 1;
          } else {
            summary.liveMissing = (summary.liveMissing ?? 0) + 1;
          }
        }
      } else if (isUntouched) {
        summary.untouchedStubs++;
      }
    }
  }

  // Both sides of the ratio come from the SAME scan the gate read, so the printed
  // summary cannot disagree with the diagnostics printed beneath it — previously
  // the same helper, now literally the same result.
  if (scan.measureCoverage) {
    const claimed = scan.claimedObjects;
    let total = 0;
    let claimedCount = 0;
    for (const ent of coverableEntities(root, scan.coverable)) {
      total++;
      if (claimed.has(ent.resolutionKey())) claimedCount++;
    }
    summary.entitiesTotal = total;
    summary.entitiesClaimed = claimedCount;
  }

  return summary;
}

/**
 * Format the one-line requirements summary printed on every `verify` run.
 * Shared across the CLI and tests so every surface uses the same wording.
 *
 * Example (with results):
 *   `meta verify — requirements: 6 entries (6 functional, 0 architectural) — 1 planned, 5 live: 3 linked, 1 verified, 3 not verified (2 untouched stubs, 1 failed); 2/2 entities claimed, counted over 1 metadata file(s).`
 * Example (without results):
 *   `meta verify — requirements: 6 entries (6 functional, 0 architectural) — 1 planned, 5 live: 3 linked, verified: not measured (2 untouched stubs); 2/2 entities claimed, counted over 1 metadata file(s).`
 */
export function formatRequirementSummary(
  prefix: string,
  s: RequirementSummary,
  metadataFiles: number,
  dependencyCount = 0,
): string {
  const order = [...REQUIREMENT_STATUSES];
  const parts = order
    .filter((k) => (s.byStatus[k] ?? 0) > 0)
    .map((k) => {
      const count = s.byStatus[k] ?? 0;
      if (k !== REQUIREMENT_STATUS_LIVE) return `${count} ${k}`;
      const details: string[] = [`${s.liveLinked} linked`];
      if (s.verificationMeasured) {
        details.push(`${s.liveVerified ?? 0} verified`);
        const notVerified = s.liveNotVerified ?? 0;
        if (notVerified > 0) {
          const breakdown: string[] = [];
          if (s.untouchedStubs > 0) {
            breakdown.push(`${s.untouchedStubs} untouched ${s.untouchedStubs === 1 ? "stub" : "stubs"}`);
          }
          if ((s.liveFailed ?? 0) > 0) breakdown.push(`${s.liveFailed} failed`);
          if ((s.liveSkipped ?? 0) > 0) breakdown.push(`${s.liveSkipped} skipped`);
          if ((s.liveMissing ?? 0) > 0) breakdown.push(`${s.liveMissing} not in results`);
          details.push(`${notVerified} not verified (${breakdown.join(", ")})`);
        }
      } else if (s.untouchedStubs > 0) {
        details.push(
          `verified: not measured (${s.untouchedStubs} untouched ${s.untouchedStubs === 1 ? "stub" : "stubs"})`,
        );
      } else {
        details.push("verified: not measured");
      }
      return `${count} live: ${details.join(", ")}`;
    });

  const coverage =
    s.entitiesTotal === undefined
      ? `coverage: not measured (no project-authored requirements).`
      : `${s.entitiesClaimed}/${s.entitiesTotal} entities claimed, ` +
        `counted over ${metadataFiles} metadata file(s)` +
        (dependencyCount > 0 ? `, ${dependencyCount} from dependencies.` : `.`);

  return (
    `${prefix} ${s.total} entries (${s.functional} functional, ` +
    `${s.architectural} architectural) — ${parts.join(", ")}; ${coverage}`
  );
}
