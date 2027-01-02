"""``metaobjects verify`` — the requirement (capability) gate.

Requirements are METADATA: ``requirement.functional`` / ``requirement.architectural``
are registered metamodel types, declared beside the entities they describe. So this
module parses NOTHING. It reads ``requirement.*`` nodes off the already-loaded model and
checks the things the loader cannot.

Division of labour:

* LOADER (unconditional) — the ``@status`` enum, required attrs, child rules.
* VERIFY (conditional) — ``@implementedBy`` resolution, whose SEVERITY DEPENDS ON
  ``@status``: a ``planned`` requirement names nodes that do not exist YET, so a loader
  ``references`` descriptor (which always errors on an unresolved target) cannot hold it.

Two kinds, opposite checks: ``functional`` WARNS when nothing implements it (and a named
implementor that is gone is an error); ``architectural`` fails a live policy applied to
nothing — claim-set arithmetic, deliberately not a predicate DSL.

Mirrors the TS reference ``packages/cli/src/lib/requirement-check.ts`` — the codes, their
conditions, their order and their message text. The shared corpus is
``fixtures/requirement-check-conformance/``; ADR-0057.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Callable, cast

from metaobjects.documentation import DOC_ATTR_NOTES
from metaobjects.library import library_packages
from metaobjects.meta.core.renames.renamed_from import former_name_hints
from metaobjects.meta.core.requirement.meta_requirement import MetaRequirement
from metaobjects.meta.core.requirement.requirement_constants import (
    REQUIREMENT_DISPOSITION_ACCEPTED,
    REQUIREMENT_DISPOSITION_DEFERRED,
    REQUIREMENT_LEVEL_MEMBER,
    REQUIREMENT_LEVEL_SERVICE,
    REQUIREMENT_LEVEL_SOLUTION,
    REQUIREMENT_LINK_FLOOR_LEVEL,
    REQUIREMENT_MAX_LEVEL,
    REQUIREMENT_MIN_LEVEL,
    REQUIREMENT_STATUSES,
    REQUIREMENT_STATUSES_REQUIRING_LIVE_NODES,
    REQUIREMENT_STATUS_LIVE,
    REQUIREMENT_STATUS_RETIRED,
    REQUIREMENT_SUBTYPE_ARCHITECTURAL,
    REQUIREMENT_SUBTYPE_FUNCTIONAL,
)
from metaobjects.meta.core.requirement.resolve_claim import (
    resolve_claim,
    resolve_claim_target,
    resolve_member,
    split_member_ref,
)
from metaobjects.meta.core.object.object_constants import OBJECT_SUBTYPE_ENTITY
from metaobjects.meta.meta_data import MetaData
from metaobjects.naming_refs import did_you_mean_hint
from metaobjects.requirement_results import (
    OUTCOME_FAILED,
    OUTCOME_PASSED,
    OUTCOME_SKIPPED,
    merge_test_outcome,
)
from metaobjects.shared.base_types import TYPE_OBJECT, TYPE_REQUIREMENT
from metaobjects.shared.separators import PACKAGE_SEP

if TYPE_CHECKING:
    from metaobjects.codegen.requirement_walk import RequirementTestIdentity
    from metaobjects.rules_settings import RulesSettings

SEVERITY_ERROR = "error"
SEVERITY_WARN = "warn"

ERR_REQUIREMENT_LINK_ABOVE_FLOOR = "ERR_REQUIREMENT_LINK_ABOVE_FLOOR"
ERR_REQUIREMENT_DANGLING_REF = "ERR_REQUIREMENT_DANGLING_REF"
ERR_REQUIREMENT_BAD_LEVEL = "ERR_REQUIREMENT_BAD_LEVEL"
ERR_REQUIREMENT_LEVEL_NESTING = "ERR_REQUIREMENT_LEVEL_NESTING"
ERR_REQUIREMENT_NO_LEVEL = "ERR_REQUIREMENT_NO_LEVEL"
ERR_REQUIREMENT_NO_LEVEL_ONE = "ERR_REQUIREMENT_NO_LEVEL_ONE"
ERR_REQUIREMENT_L5_WITHOUT_L4 = "ERR_REQUIREMENT_L5_WITHOUT_L4"
ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE = "ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE"
ERR_REQUIREMENT_UNANSWERED = "ERR_REQUIREMENT_UNANSWERED"
ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS = "ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS"
WARN_REQUIREMENT_OBJECT_UNCLAIMED = "WARN_REQUIREMENT_OBJECT_UNCLAIMED"
WARN_REQUIREMENT_DISPOSITION_NOT_APPLICABLE = "WARN_REQUIREMENT_DISPOSITION_NOT_APPLICABLE"
WARN_REQUIREMENT_DEFERRED_UNTRACKED = "WARN_REQUIREMENT_DEFERRED_UNTRACKED"
WARN_REQUIREMENT_NOTHING_IMPLEMENTS = "WARN_REQUIREMENT_NOTHING_IMPLEMENTS"
WARN_REQUIREMENT_LEDGER_EMPTY = "WARN_REQUIREMENT_LEDGER_EMPTY"
WARN_REQUIREMENT_LIVE_NOT_VERIFIED = "WARN_REQUIREMENT_LIVE_NOT_VERIFIED"

#: Severity of the object-coverage gate. It stays ``"warn"``: on a real estate carrying a
#: single requirement the gate reports every entity, so at ``"error"`` a project adopting
#: requirements incrementally would fail its first ``verify`` after authoring one entry,
#: which teaches people to delete the entry. Promotion is a one-line flip here.
OBJECT_COVERAGE_SEVERITY = SEVERITY_WARN


@dataclass(frozen=True)
class Diagnostic:
    severity: str  # "error" | "warn"
    code: str
    message: str
    #: The subject's ADDRESS — the dotted child-name path. Two branches of a ledger may
    #: reuse a NAME, so a bare name does not locate the node. ``None`` on a diagnostic
    #: whose subject is not a requirement (object coverage names the entity instead).
    path: str | None = None


@dataclass(frozen=True)
class AddressedRequirement:
    """A requirement paired with its ADDRESS — the dotted child-name path from the root."""

    node: MetaRequirement
    path: str


@dataclass
class RequirementSummary:
    """Counts behind the summary line ``verify`` prints on every run, clean or not."""

    total: int
    functional: int = 0
    architectural: int = 0
    by_status: dict[str, int] = field(default_factory=dict)
    #: planned or partial with NO disposition recorded — the unreviewed gaps.
    undecided: int = 0
    #: deferred entries naming no ticket, so nobody will be reminded.
    deferred_untracked: int = 0
    #: live requirements with at least one resolved typed link and no dangling @implementedBy.
    live_linked: int = 0
    #: True when one or more JUnit XML results files were supplied.
    verification_measured: bool = False
    #: Count of live L4/L5 functional requirements with an untouched stub (0 in witness ports).
    untouched_stubs: int = 0
    live_verified: int | None = None
    live_not_verified: int | None = None
    live_failed: int | None = None
    live_skipped: int | None = None
    live_missing: int | None = None
    #: ``None`` when coverage was not measured: a number here is a ratio the project is
    #: held to; ``None`` is the honest reading of "this project authored no requirement
    #: of its own, so it asked to be held to none".
    entities_total: int | None = None
    entities_claimed: int | None = None


@dataclass(frozen=True)
class RequirementVerificationState:
    """Outcome of matching one live L4/L5 functional requirement against JUnit XML results."""

    status: str  # "verified" | "failed" | "skipped" | "missing"
    ids: tuple[str, ...] = ()
    #: Witness keys that could not count, each with the other requirements sharing it.
    shared_keys: tuple[tuple[str, tuple[str, ...]], ...] = ()


@dataclass(frozen=True)
class RequirementScan:
    """What one ``verify`` run computes once and both requirement passes read."""

    addressed: list[AddressedRequirement]
    claimed_objects: frozenset[str]
    #: Whether object coverage applies at all on this run (FR-043 §5.4).
    measure_coverage: bool
    #: ADR-0057 — the strict switch: ``WARN_REQUIREMENT_NOTHING_IMPLEMENTS`` is reported
    #: at severity ``error``. The code, path and message do not change.
    require_implementers: bool
    #: FR-023 — narrows which entities count; ``None`` means every non-abstract entity.
    coverable: Callable[[str], bool] | None = None
    #: ``verify.requirements.missing``: ``warn`` (default) reports
    #: ``WARN_REQUIREMENT_LEDGER_EMPTY`` on a project with writable entities and no requirement
    #: of its own; ``off`` does not.
    requirements_missing: str = "warn"
    #: Estate typed links per requirement (keyed by ``id(req)``), read from resolved ``ref`` facets.
    estate_links: dict[int, int] = field(default_factory=dict)
    #: Parsed JUnit XML results map (``name -> outcome``), or ``None`` when no results given.
    test_results: dict[str, str] | None = None
    #: ``--require-verified``, ``META_REQUIRE_VERIFIED=1``, or ``verify.requirements.verified: required``.
    require_verified: bool = False
    #: Per-requirement verification state, keyed by ``id(req)``.
    verification_by_req: dict[int, RequirementVerificationState] = field(default_factory=dict)
    #: ``verify.requirements.levels``: ``required`` refuses a requirement of the project's own
    #: that has no place in the tree.
    levels: str = "optional"
    #: ``verify.requirements.levelOne``: how many functional level 1s the project has of its
    #: own. ``None`` counts nothing.
    level_one: int | None = None
    #: ``verify.requirements.answered``: the packages whose non-functional requirements with no
    #: level, or at level 3 or deeper, each need an answer.
    answered: tuple[str, ...] = ()
    #: The requirements that are the PROJECT's (``id(req)``): not a shipped library's and not
    #: a dependency's. The level settings look at these only.
    project_owned: frozenset[int] = frozenset()


def effective_package(req: MetaRequirement) -> str:
    """A requirement's effective package (contract Table A): the one it declares, else the
    one the loader carried down from the nearest enclosing node that declares one, else its
    file's default, else ``""``. Public because the requirement-test identity function must
    use this ONE answer, not a second copy of it: it is also the referrer package every
    ``@implementedBy`` reference binds in."""
    # MINOR 4 item 4: own package, else the nearest enclosing node WITHIN THE SAME DOCUMENT that
    # declares one (recorded at parse time as ``scope_package`` -- an overlay's explicit package
    # reaches the children it contributes, though the merge leaves the target's alone), else the
    # file's default.
    return req.package or req.scope_package or req.file_default_package or ""


def collect_addressed_requirements(root: MetaData) -> list[AddressedRequirement]:
    """Every ``requirement.*`` node in the tree, at any depth, each with its dotted path.

    Hierarchy IS nesting, so this is a walk. Only a requirement contributes a path
    segment; an intervening non-requirement node is traversed THROUGH. The traversal
    descends through EVERY node, so a requirement somewhere the child rules did not
    anticipate is still gated — the fail-closed direction for a gate.
    """
    out: list[AddressedRequirement] = []

    def walk(n: MetaData, prefix: str) -> None:
        for c in n.children():
            is_req = c.type == TYPE_REQUIREMENT
            path = (c.name if prefix == "" else f"{prefix}.{c.name}") if is_req else prefix
            if is_req:
                out.append(AddressedRequirement(cast(MetaRequirement, c), path))
            walk(c, path)

    walk(root, "")
    return out


def _resolve_requirement_ref(
    addressed: list[AddressedRequirement], ref: str, referrer_pkg: str
) -> MetaRequirement | None:
    """Resolve a ``@supersededBy`` reference against the LEDGER, not the model: a
    capability is replaced by another capability. Keyed by ``<package>::<path>`` and by the
    bare path (first one wins, so a bare path ambiguous across packages still binds)."""
    keyed: dict[str, MetaRequirement] = {}
    for item in addressed:
        pkg = effective_package(item.node)
        if pkg != "":
            keyed[f"{pkg}{PACKAGE_SEP}{item.path}"] = item.node
        if item.path not in keyed:
            keyed[item.path] = item.node
    exact = keyed.get(ref)
    if exact is not None:
        return exact
    if referrer_pkg != "":
        return keyed.get(f"{referrer_pkg}{PACKAGE_SEP}{ref}")
    return None


def _missing_member_hint(obj: MetaData, path: list[str]) -> str:
    """Names the FIRST segment of a non-empty, unresolvable ``path`` under ``obj``, and the
    node it was looked for under."""
    found = 0
    while found < len(path) - 1 and resolve_member(obj, path[: found + 1]) is not None:
        found += 1
    parent = ".".join([obj.resolution_key(), *path[:found]])
    return f" '{parent}' has no member '{path[found]}'."


def _subtypes_of(root: MetaData, ancestor: MetaData) -> list[str]:
    """Resolution keys of every root-level object whose ``extends`` chain reaches
    ``ancestor``. Walks the RESOLVED super pointer, never the raw string."""
    out: list[str] = []
    for cand in root.children():
        if cand.type != TYPE_OBJECT or cand is ancestor:
            continue
        seen: set[int] = set()
        cur = cand.super_data
        while cur is not None and id(cur) not in seen:
            seen.add(id(cur))
            if cur is ancestor:
                out.append(cand.resolution_key())
                break
            cur = cur.super_data
    return out


def _resolving_meta_attrs(node: MetaData) -> list[MetaData]:
    """Resolving attribute nodes along ``node``'s ``super_data`` chain (ADR-0039)."""
    out: list[MetaData] = []
    seen_names: set[str] = set()
    seen_nodes: set[int] = set()
    cur: MetaData | None = node
    while cur is not None and id(cur) not in seen_nodes:
        seen_nodes.add(id(cur))
        # ADR-0039: own — walking super_data to implement resolving MetaAttr lookup.
        for attr in cur.own_meta_attrs():
            if attr.name in seen_names:
                continue
            seen_names.add(attr.name)
            out.append(attr)
        cur = cur.super_data
    return out


def _resolved_targets_of(attr: MetaData) -> list[MetaData]:
    rt = getattr(attr, "resolved_target", None)
    if rt is None:
        return []
    if isinstance(rt, list):
        return [t for t in rt if isinstance(t, MetaData)]
    if isinstance(rt, MetaData):
        return [rt]
    return []


def _collect_estate_typed_link_counts(root: MetaData) -> dict[int, int]:
    """Count estate typed links per requirement (keyed by ``id(req)``), read from the loader's
    resolved ``ref``-facet attributes in both directions (excluding req-to-req links)."""
    counts: dict[int, int] = {}

    def bump(req: MetaData, delta: int) -> None:
        if delta > 0:
            counts[id(req)] = counts.get(id(req), 0) + delta

    def walk(node: MetaData) -> None:
        if node is not root:
            is_req = node.type == TYPE_REQUIREMENT
            for attr in _resolving_meta_attrs(node):
                targets = _resolved_targets_of(attr)
                if not targets:
                    continue
                if is_req:
                    non_req = [t for t in targets if t.type != TYPE_REQUIREMENT]
                    bump(node, len(non_req))
                else:
                    for t in targets:
                        if t.type == TYPE_REQUIREMENT:
                            bump(t, 1)
        for child in node.children():
            walk(child)

    walk(root)
    return counts


def _has_any_typed_link(req: MetaRequirement, estate_links: dict[int, int]) -> bool:
    return bool(req.implemented_by()) or estate_links.get(id(req), 0) > 0


def _subtree_has_typed_link(req: MetaRequirement, estate_links: dict[int, int]) -> bool:
    """True when this requirement, or anything nested beneath it, has a typed link."""
    if _has_any_typed_link(req, estate_links):
        return True
    for child in req.children():
        if child.type != TYPE_REQUIREMENT:
            continue
        if _subtree_has_typed_link(cast(MetaRequirement, child), estate_links):
            return True
    return False


def _place_errors(req: MetaRequirement) -> list[tuple[str, str]]:
    """What ``verify.requirements.levels: required`` refuses about one requirement, as
    ``(code, message)``. A requirement with no level has nothing to place, so it gets that one
    error; a functional one already has ``ERR_REQUIREMENT_BAD_LEVEL`` for it, as has a level
    outside 1 to 5. Nesting is checked on every run, so only the top entry is asked for the
    level 1 above it."""
    level = req.level()
    if level is None:
        if req.sub_type == REQUIREMENT_SUBTYPE_FUNCTIONAL:
            return []
        return [(
            ERR_REQUIREMENT_NO_LEVEL,
            'has no level. This project sets verify.requirements.levels to "required": nest it under '
            "the quality it belongs to and give it a level below its parent.",
        )]
    if level < REQUIREMENT_MIN_LEVEL or level > REQUIREMENT_MAX_LEVEL:
        return []

    out: list[tuple[str, str]] = []
    parent = req.parent if req.parent is not None and req.parent.type == TYPE_REQUIREMENT else None
    if parent is None and level > REQUIREMENT_LEVEL_SOLUTION:
        out.append((
            ERR_REQUIREMENT_NO_LEVEL_ONE,
            f"is level {level} and has no parent. Nest it under the level "
            f"{REQUIREMENT_LEVEL_SOLUTION} it belongs to.",
        ))
    if (
        req.sub_type == REQUIREMENT_SUBTYPE_FUNCTIONAL
        and level == REQUIREMENT_LEVEL_MEMBER
        and (parent is None or cast(MetaRequirement, parent).level() != REQUIREMENT_LINK_FLOOR_LEVEL)
    ):
        out.append((
            ERR_REQUIREMENT_L5_WITHOUT_L4,
            "says how something works, but no level 4 above it says what. Nest it under the level 4 it "
            "explains, or make it level 4 if it is a feature of its own.",
        ))
    return out


def _unanswered_message(req: MetaRequirement, estate_links: dict[int, int]) -> str | None:
    """Why a default from a package in ``verify.requirements.answered`` has no answer yet, or
    ``None`` when it has one. It reads THAT there is an answer, never whether the answer is
    true. ``deferred`` is an answer (an untracked one keeps its own warning), and so is
    ``retired``."""
    # ADR-0039: resolving — a requirement may take its notes through `extends`.
    notes = req.get_meta_attr(DOC_ATTR_NOTES)
    has_notes = isinstance(notes, str) and notes.strip() != ""
    if req.has_outstanding_work():
        disposition = req.disposition()
        if disposition is None:
            return (
                "nobody has answered this default. Set status live with the claim that makes it true, or "
                "disposition deferred with a ticket, or, when it does not apply, disposition accepted with the "
                "reason in notes."
            )
        if disposition == REQUIREMENT_DISPOSITION_ACCEPTED and not has_notes:
            return (
                "is accepted without a reason. Say in notes why this default does not apply here, or why the "
                "gap stays open."
            )
        return None
    if (
        req.status() == REQUIREMENT_STATUS_LIVE
        and not has_notes
        and not _subtree_has_typed_link(req, estate_links)
    ):
        return (
            "is live, and nothing says what makes it true. Nest the claim that makes it true under it, with "
            "its implementedBy, or name the tool or the person that checks it in notes."
        )
    return None


def _ledger_errors(scan: RequirementScan) -> list[Diagnostic]:
    """The two findings about the ledger as a whole, which name no one requirement."""
    out: list[Diagnostic] = []
    packages = {effective_package(a.node) for a in scan.addressed}
    for pkg in dict.fromkeys(scan.answered):
        if pkg in packages:
            continue
        out.append(
            Diagnostic(
                SEVERITY_ERROR,
                ERR_REQUIREMENT_UNANSWERED,
                f"verify.requirements.answered lists package '{pkg}', and this project's ledger holds no "
                "requirement of it. Check the name and that the package is loaded; a dependency's package "
                "must also be named in requirements.inherit.",
            )
        )
    if scan.level_one is not None:
        level_ones = sorted(
            a.path
            for a in scan.addressed
            if id(a.node) in scan.project_owned
            and a.node.sub_type == REQUIREMENT_SUBTYPE_FUNCTIONAL
            and a.node.level() == REQUIREMENT_LEVEL_SOLUTION
            and a.node.status() != REQUIREMENT_STATUS_RETIRED
        )
        if len(level_ones) > scan.level_one:
            out.append(
                Diagnostic(
                    SEVERITY_ERROR,
                    ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE,
                    f"{len(level_ones)} functional requirements at level {REQUIREMENT_LEVEL_SOLUTION}, and this "
                    f"project declares {scan.level_one} (verify.requirements.levelOne): {', '.join(level_ones)}. "
                    "Move what belongs under another one to level 2, "
                    "or raise the number if the application has more.",
                )
            )
    return out


def _is_cleanly_linked(root: MetaData, req: MetaRequirement, estate_links: dict[int, int]) -> bool:
    refs = req.implemented_by()
    if not refs and estate_links.get(id(req), 0) == 0:
        return False
    referrer_pkg = effective_package(req)
    for ref in refs:
        owner, path = split_member_ref(ref)
        node = resolve_claim_target(root, owner, referrer_pkg)
        if node is None:
            return False
        if path and resolve_member(node, path) is None:
            return False
    return True


def _quoted(names: tuple[str, ...]) -> str:
    return ", ".join(f"'{n}'" for n in names)


def is_verifiable_live_requirement(req: MetaRequirement) -> bool:
    """True when *req* is a ``live`` level 4 or 5 functional requirement."""
    if req.sub_type != REQUIREMENT_SUBTYPE_FUNCTIONAL:
        return False
    if req.status() != REQUIREMENT_STATUS_LIVE:
        return False
    level = req.level()
    return level in (REQUIREMENT_LINK_FLOOR_LEVEL, REQUIREMENT_LEVEL_MEMBER)


_GrainIdentities = tuple[list["RequirementTestIdentity"], list["RequirementTestIdentity"]]


def _identities_by_grain(root: MetaData, item: AddressedRequirement) -> _GrainIdentities:
    """The requirement's complete ``(concern, member)`` test identity sets."""
    from metaobjects.codegen.requirement_walk import (
        RequirementView,
        ResolvedClaim,
        WalkedRequirement,
        requirement_test_identity,
        requirement_test_units,
    )

    req = item.node
    referrer_pkg = effective_package(req)
    targets: list[ResolvedClaim] = []
    for ref in req.implemented_by():
        target = resolve_claim(root, ref, referrer_pkg)
        if target is None:
            continue
        targets.append(ResolvedClaim(ref=ref, node=target, concern=f"{target.type}.{target.sub_type}"))
    seen_concerns: list[str] = []
    for t in targets:
        if t.concern not in seen_concerns:
            seen_concerns.append(t.concern)
    walked = WalkedRequirement(
        node=req,
        view=RequirementView(
            sub_type=req.sub_type,
            level=req.level(),
            status=req.status(),
            path=item.path,
            package=referrer_pkg,
            implemented_by_types=tuple(seen_concerns),
        ),
        targets=tuple(targets),
    )
    return (
        [requirement_test_identity(walked, unit) for unit in requirement_test_units(walked, "concern")],
        [requirement_test_identity(walked, unit) for unit in requirement_test_units(walked, "member")],
    )


def _evaluate_requirement_results(
    fqn: str,
    grains: _GrainIdentities,
    test_results: dict[str, str],
    key_owners: dict[str, set[str]],
) -> RequirementVerificationState:
    """Verified when the complete identity set of either grain passed. Matching is exact on
    ``id``, or on ``witness_key`` when no other requirement has that key."""

    def is_shared(identity: RequirementTestIdentity) -> bool:
        return len(key_owners.get(identity.witness_key, ())) > 1

    def outcome_of(identity: RequirementTestIdentity) -> str | None:
        outcome = test_results.get(identity.id)
        by_key = None if is_shared(identity) else test_results.get(identity.witness_key)
        return outcome if by_key is None else merge_test_outcome(outcome, by_key)

    concern, member = grains
    if any(all(outcome_of(i) == OUTCOME_PASSED for i in grain) for grain in grains):
        return RequirementVerificationState("verified")

    report_member = any(outcome_of(i) is not None for i in member) and all(
        outcome_of(i) is None for i in concern
    )
    failed_ids: list[str] = []
    skipped_ids: list[str] = []
    missing_ids: list[str] = []
    shared_keys: dict[str, tuple[str, ...]] = {}
    for identity in sorted(member if report_member else concern, key=lambda i: i.id):
        if is_shared(identity) and identity.id not in test_results:
            shared_keys[identity.witness_key] = tuple(sorted(key_owners[identity.witness_key] - {fqn}))
        outcome = outcome_of(identity)
        if outcome == OUTCOME_PASSED:
            continue
        if outcome == OUTCOME_FAILED:
            failed_ids.append(identity.id)
        elif outcome == OUTCOME_SKIPPED:
            skipped_ids.append(identity.id)
        else:
            missing_ids.append(identity.id)
    shared = tuple(shared_keys.items())
    if failed_ids:
        return RequirementVerificationState("failed", tuple(failed_ids), shared)
    if skipped_ids:
        return RequirementVerificationState("skipped", tuple(skipped_ids), shared)
    return RequirementVerificationState("missing", tuple(missing_ids), shared)


def _verification_states(
    root: MetaData, addressed: list[AddressedRequirement], test_results: dict[str, str]
) -> dict[int, RequirementVerificationState]:
    """Verification state of every live L4/L5 functional requirement, keyed by node id."""
    walked = [
        (a.node, requirement_fqn(effective_package(a.node), a.path), _identities_by_grain(root, a))
        for a in addressed
    ]
    key_owners: dict[str, set[str]] = {}
    for _, fqn, (concern, member) in walked:
        for identity in concern + member:
            key_owners.setdefault(identity.witness_key, set()).add(fqn)
    return {
        id(node): _evaluate_requirement_results(fqn, grains, test_results, key_owners)
        for node, fqn, grains in walked
        if is_verifiable_live_requirement(node)
    }


def _is_project_owned(
    item: AddressedRequirement, lib_pkgs: frozenset[str], imported: Callable[[str], bool] | None
) -> bool:
    """Did the ADOPTER author this requirement? (FR-043 §5.4.) Object coverage is measured
    when any requirement is the adopter's, and the level settings look at the adopter's only.

    Provenance is the library's declared PACKAGE, a manifest fact; a node's source id
    differs between a checkout and an installed wheel. An adopter OVERLAYING a library
    requirement stays in the library's package and is deliberately not authoring one.
    FR-023: a dependency's requirement, inherited or not, is the publisher's design for
    the same reason, and cannot switch coverage on either."""
    pkg = effective_package(item.node)
    return pkg not in lib_pkgs and not (
        imported is not None and imported(requirement_fqn(pkg, item.path))
    )


def requirement_fqn(pkg: str, path: str) -> str:
    """The key a collection predicate reads for a requirement: ``<package>::<path>``, or
    the bare path when the effective package is empty."""
    return path if pkg == "" else f"{pkg}::{path}"


def _claimed_object_keys(root: MetaData, reqs: list[MetaRequirement]) -> frozenset[str]:
    """Resolution keys of every object claimed by a requirement, shared by the gate and
    the summary so the two cannot disagree."""
    claimed: set[str] = set()
    for req in reqs:
        # A PLANNED requirement never contributes to coverage: otherwise the cheapest way
        # to clear an unclaimed-entity warning would be to declare an intention.
        if req.is_planned():
            continue
        referrer_pkg = effective_package(req)
        for ref in req.implemented_by():
            owner, path = split_member_ref(ref)
            node = resolve_claim_target(root, owner, referrer_pkg)
            if node is None:
                continue
            if path and resolve_member(node, path) is None:
                continue
            claimed.add(node.resolution_key())
            # ARCHITECTURAL claims propagate DOWN the extends chain; functional ones do not.
            if req.sub_type == REQUIREMENT_SUBTYPE_ARCHITECTURAL:
                claimed.update(_subtypes_of(root, node))
    return frozenset(claimed)


def scan_requirements(
    root: MetaData,
    *,
    coverable: Callable[[str], bool] | None = None,
    measure_coverage: bool | None = None,
    require_implementers: bool = False,
    requirements_missing: str = "warn",
    test_results: dict[str, str] | None = None,
    require_verified: bool = False,
    in_ledger: Callable[[str], bool] | None = None,
    imported: Callable[[str], bool] | None = None,
    levels: str = "optional",
    level_one: int | None = None,
    answered: tuple[str, ...] = (),
) -> RequirementScan:
    """Compute, once, what the gate and the summary both read.

    ``measure_coverage`` forces coverage on or off instead of deriving it; the one caller
    that legitimately knows better is a gate over a shipped library loaded standalone.

    ``in_ledger`` (FR-023, ``Collection.in_ledger``) keeps a dependency's requirement the
    project did not inherit out of everything here: it is loaded, so an overlay of it
    resolves, and is not checked, summarised, linted or counted as a claim. ``imported``
    (``Collection.imported``) marks a dependency's requirement, which never switches
    coverage on. Both read ``<package>::<path>``; ``None`` keeps every requirement.
    """
    addressed = [
        a
        for a in collect_addressed_requirements(root)
        if in_ledger is None or in_ledger(requirement_fqn(effective_package(a.node), a.path))
    ]
    lib_pkgs = library_packages()
    project_owned = frozenset(
        id(a.node) for a in addressed if _is_project_owned(a, lib_pkgs, imported)
    )
    estate_links = _collect_estate_typed_link_counts(root)
    verification_by_req = (
        {} if test_results is None else _verification_states(root, addressed, test_results)
    )
    return RequirementScan(
        addressed=addressed,
        claimed_objects=_claimed_object_keys(root, [a.node for a in addressed]),
        measure_coverage=(
            measure_coverage
            if measure_coverage is not None
            else bool(project_owned)
        ),
        require_implementers=require_implementers,
        coverable=coverable,
        requirements_missing=requirements_missing,
        estate_links=estate_links,
        test_results=test_results,
        require_verified=require_verified,
        verification_by_req=verification_by_req,
        levels=levels,
        level_one=level_one,
        answered=answered,
        project_owned=project_owned,
    )


def scan_settings_of(settings: RulesSettings) -> dict[str, Any]:
    """The :func:`scan_requirements` arguments a project's settings decide, as ``verify`` and
    ``gen`` both pass them on. One place, so a new setting reaches both."""
    return {
        "requirements_missing": settings.requirements_missing,
        "levels": settings.requirements_levels,
        "level_one": settings.requirements_level_one,
        "answered": settings.requirements_answered,
    }


def refuses_before_generating(settings: RulesSettings) -> bool:
    """Has the project switched on any of ``levels``, ``levelOne`` or ``answered``? Then code
    generation writes nothing while the requirement gate reports an error (ADR-0057
    Amendment 3)."""
    return (
        settings.requirements_levels == "required"
        or settings.requirements_level_one is not None
        or bool(settings.requirements_answered)
    )


def _coverable_entities(root: MetaData, coverable: Callable[[str], bool] | None) -> list[MetaData]:
    """The entities object coverage measures — the same set for the gate and the summary.

    An ABSTRACT entity is shape, not data, so it is exempt; ``object.value`` and
    ``object.projection`` are exempt too. ``coverable`` (FR-023) is applied INSIDE this
    function so every call site inherits it."""
    return [
        n
        for n in root.children()
        if n.type == TYPE_OBJECT
        and n.sub_type == OBJECT_SUBTYPE_ENTITY
        # ADR-0039 sanctioned own-only read: abstractness describes THIS declaration and is
        # never inherited, so `is_abstract` is read as the node's own flag.
        and not n.is_abstract
        and (coverable is None or coverable(n.resolution_key()))
    ]


def _writable_project_entities(root: MetaData, coverable: Callable[[str], bool] | None) -> int:
    """How many coverable entities store data: concrete, with a writable source (declared or
    inherited, ADR-0039: the resolving ``children()``), and not in a shipped library's package.
    The count behind ``WARN_REQUIREMENT_LEDGER_EMPTY``."""
    from metaobjects.meta.persistence.source.meta_source import MetaSource

    lib_pkgs = library_packages()
    n = 0
    for ent in _coverable_entities(root, coverable):
        key = ent.resolution_key()
        sep = key.rfind(PACKAGE_SEP)
        if (key[:sep] if sep >= 0 else "") in lib_pkgs:
            continue
        if any(isinstance(c, MetaSource) and c.is_writable() for c in ent.children()):
            n += 1
    return n


def check_requirements(root: MetaData, scan: RequirementScan | None = None) -> list[Diagnostic]:
    """Check the requirement tree against the loaded model.

    What a clean run proves: referential integrity — links sit at or below the link floor,
    nesting agrees with levels, and references resolve. What it CANNOT prove: that a status
    is *true*, or that a node actually implements the requirement claiming it.
    """
    scan = scan if scan is not None else scan_requirements(root)
    out: list[Diagnostic] = []

    # The one finding about an ABSENT ledger: a project with writable entities and no
    # requirement of its own gets ONE advisory (never an error; no setting raises it), and
    # ``verify.requirements.missing: off`` silences it. "Of its own" is the coverage-activation
    # rule, so an empty ledger file, a library's ledger or a dependency's counts as none, and a
    # forced ``measure_coverage`` (the standalone library gate) gets no advice.
    if not scan.measure_coverage and scan.requirements_missing != "off":
        n = _writable_project_entities(root, scan.coverable)
        if n > 0:
            out.append(
                Diagnostic(
                    SEVERITY_WARN,
                    WARN_REQUIREMENT_LEDGER_EMPTY,
                    f"{n} writable {'entity' if n == 1 else 'entities'} and no requirement of the "
                    "project's own, so nothing records what the software is for. Declare a "
                    "requirement.functional for each feature, or set "
                    '"verify": { "requirements": { "missing": "off" } } in .metaobjects/config.json.',
                )
            )
    # Before the early return: a listed package that is not in the ledger is refused, and never
    # read as "nothing to answer", above all when no requirement loaded at all.
    out.extend(_ledger_errors(scan))
    if not scan.addressed:
        return out  # opt-in by declaration — no requirements, nothing more to say

    former_name_hint = former_name_hints(root)
    for item in scan.addressed:
        req, req_path = item.node, item.path
        architectural = req.sub_type == REQUIREMENT_SUBTYPE_ARCHITECTURAL
        level = req.level()
        refs = req.implemented_by()

        # -- the level rules. A functional requirement MUST be levelled; an architectural
        # one MAY be, and levelling is the OPT-IN.
        levelled = level is not None
        if not architectural or levelled:
            if level is None or level < REQUIREMENT_MIN_LEVEL or level > REQUIREMENT_MAX_LEVEL:
                out.append(
                    Diagnostic(
                        SEVERITY_ERROR,
                        ERR_REQUIREMENT_BAD_LEVEL,
                        f"level must be an integer {REQUIREMENT_MIN_LEVEL}-{REQUIREMENT_MAX_LEVEL} "
                        f"(got {'undefined' if level is None else level}). "
                        "L1 solution, L2 segment (app/library), L3 service, L4 what it does, L5 how it does it."
                        + (
                            " On an architectural requirement the level is optional — omit it for a flat policy."
                            if architectural
                            else ""
                        ),
                        req_path,
                    )
                )
            # Nesting IS the hierarchy, so a child must sit strictly below its parent.
            parent = req.parent
            if parent is not None and parent.type == TYPE_REQUIREMENT:
                pl = cast(MetaRequirement, parent).level()
                if pl is not None and level is not None and level <= pl:
                    out.append(
                        Diagnostic(
                            SEVERITY_ERROR,
                            ERR_REQUIREMENT_LEVEL_NESTING,
                            f'nested under "{parent.name}" (level {pl}) but declares level {level}. '
                            "Nesting is the hierarchy — a child sits strictly below its parent.",
                            req_path,
                        )
                    )

        # -- a place in the tree (verify.requirements.levels: required)
        if scan.levels == "required" and id(req) in scan.project_owned:
            out.extend(
                Diagnostic(SEVERITY_ERROR, code, message, req_path)
                for code, message in _place_errors(req)
            )

        # -- an answer to every default (verify.requirements.answered)
        if (
            architectural
            and (level is None or level >= REQUIREMENT_LEVEL_SERVICE)
            and effective_package(req) in scan.answered
        ):
            unanswered = _unanswered_message(req, scan.estate_links)
            if unanswered is not None:
                out.append(Diagnostic(SEVERITY_ERROR, ERR_REQUIREMENT_UNANSWERED, unanswered, req_path))

        # -- the link boundary
        if refs and not req.may_reference_model():
            out.append(
                Diagnostic(
                    SEVERITY_ERROR,
                    ERR_REQUIREMENT_LINK_ABOVE_FLOOR,
                    f"'implementedBy' is legal at L{REQUIREMENT_LINK_FLOOR_LEVEL} and "
                    f"L{REQUIREMENT_MAX_LEVEL} only. L1-L3 are organisational and never reference "
                    f"the model — move the links to a nested L{REQUIREMENT_LINK_FLOOR_LEVEL} child.",
                    req_path,
                )
            )
            continue

        for ref in refs:
            owner, path = split_member_ref(ref)
            referrer_pkg = effective_package(req)
            node = resolve_claim_target(root, owner, referrer_pkg)
            is_object_ref = not path

            resolved = node is not None and (is_object_ref or resolve_member(node, path) is not None)
            if not resolved and req.requires_live_nodes():
                # The did-you-mean hint answers an OBJECT that failed to resolve. When the
                # object resolved and only the member is gone, name the member instead.
                # A name the model says was renamed has one answer, so it replaces the guesses.
                hint = former_name_hint(f"'{ref}'.") or (
                    did_you_mean_hint(root, owner) if node is None else _missing_member_hint(node, path)
                )
                out.append(
                    Diagnostic(
                        SEVERITY_ERROR,
                        ERR_REQUIREMENT_DANGLING_REF,
                        f"'{ref}' does not resolve in the loaded model (status '{req.status()}' — "
                        "the model moved and the requirement is stale)." + hint,
                        req_path,
                    )
                )

        # -- @supersededBy resolution (FR-039): the target is a REQUIREMENT, resolved
        # package-locally under ADR-0042 through the requirement's own effective package.
        superseded = req.superseded_by()
        if superseded is not None:
            if _resolve_requirement_ref(scan.addressed, superseded, effective_package(req)) is None:
                out.append(
                    Diagnostic(
                        SEVERITY_ERROR,
                        ERR_REQUIREMENT_DANGLING_REF,
                        f"@supersededBy '{superseded}' does not name a requirement in the loaded "
                        "ledger. It must name the requirement that REPLACED this one — if nothing did, "
                        "drop the attribute and let `notes` carry why the capability went.",
                        req_path,
                    )
                )

        # -- architectural universality, v1: claim-set arithmetic. Two structural
        # exemptions: `planned` (supposed to be applied to nothing), and an
        # ORGANISATIONAL node of a levelled tree (may_reference_model() is false there).
        # And in a package `verify.requirements.answered` lists, the answer decides.
        status = req.status()
        live = status is not None and status in REQUIREMENT_STATUSES_REQUIRING_LIVE_NODES
        if (
            architectural
            and live
            and not req.implemented_by()
            and req.may_reference_model()
            and effective_package(req) not in scan.answered
        ):
            out.append(
                Diagnostic(
                    SEVERITY_ERROR,
                    ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS,
                    f"architectural requirement is '{status}' but nothing implements it. "
                    "Its check is universality — a claim set of zero means the policy is declared and unapplied.",
                    req_path,
                )
            )

        # -- disposition: the decision, not the state
        disposition = req.disposition()
        if disposition is not None and not req.has_outstanding_work():
            out.append(
                Diagnostic(
                    SEVERITY_WARN,
                    WARN_REQUIREMENT_DISPOSITION_NOT_APPLICABLE,
                    f"carries @disposition '{disposition}' but its status is '{status}', which has no "
                    "outstanding work to decide about. A disposition is meaningful on 'planned' and 'partial' only — "
                    "on any other status the decision IS the status.",
                    req_path,
                )
            )

        # -- functional existence, SUBTREE-scoped. Counts @implementedBy and estate ref links.
        if not architectural and live and not _subtree_has_typed_link(req, scan.estate_links):
            out.append(
                Diagnostic(
                    SEVERITY_ERROR if scan.require_implementers else SEVERITY_WARN,
                    WARN_REQUIREMENT_NOTHING_IMPLEMENTS,
                    f"is '{status}' but neither it nor anything nested under it has a typed link. "
                    "A functional requirement's check is existence — a subtree with no typed link is connected "
                    "to nothing in the model.",
                    req_path,
                )
            )

        # -- test-result verification for live L4/L5 functional requirements
        if is_verifiable_live_requirement(req):
            if scan.test_results is not None:
                state = scan.verification_by_req.get(id(req))
                if state is not None and state.status != "verified":
                    ids_text = _quoted(state.ids)
                    if state.status == "failed":
                        reason = f"failed ({ids_text})"
                    elif state.status == "skipped":
                        reason = f"was skipped ({ids_text})"
                    else:
                        reason = f"is not in the results ({ids_text})"
                    shared = "".join(
                        f" Witness key '{key}' is shared with {_quoted(others)}, so only the full id counts."
                        for key, others in state.shared_keys
                    )
                    out.append(
                        Diagnostic(
                            SEVERITY_ERROR if scan.require_verified else SEVERITY_WARN,
                            WARN_REQUIREMENT_LIVE_NOT_VERIFIED,
                            f"is 'live' but its requirement test {reason}.{shared}",
                            req_path,
                        )
                    )
            elif scan.require_verified:
                out.append(
                    Diagnostic(
                        SEVERITY_ERROR,
                        WARN_REQUIREMENT_LIVE_NOT_VERIFIED,
                        "is 'live' and verification is required, but no test results file was supplied.",
                        req_path,
                    )
                )

        if disposition == REQUIREMENT_DISPOSITION_DEFERRED and not req.tracked_by():
            out.append(
                Diagnostic(
                    SEVERITY_WARN,
                    WARN_REQUIREMENT_DEFERRED_UNTRACKED,
                    "is deferred but names no @trackedBy issue. Deferring without a ticket is how a known gap "
                    "becomes an unknown one — nothing will raise it again.",
                    req_path,
                )
            )

    # -- object coverage: adding an entity forces a requirement. Binary per entity, never a
    # ratio. ENTITIES ONLY, OBJECT GRAIN ONLY, ADOPTER-AUTHORED ONLY (FR-043 §5.4).
    if scan.measure_coverage:
        for ent in _coverable_entities(root, scan.coverable):
            key = ent.resolution_key()
            if key not in scan.claimed_objects:
                out.append(
                    Diagnostic(
                        OBJECT_COVERAGE_SEVERITY,
                        WARN_REQUIREMENT_OBJECT_UNCLAIMED,
                        f"no requirement claims '{key}'. Add it to an L{REQUIREMENT_LINK_FLOOR_LEVEL} "
                        "requirement's 'implementedBy'.",
                    )
                )

    return out


def summarise_requirements(root: MetaData, scan: RequirementScan | None = None) -> RequirementSummary | None:
    """Count what the ledger contains, for the line ``verify`` prints on EVERY run —
    including a clean one, because silence cannot be told apart from "checked nothing".
    ``None`` when the model declares no requirement."""
    scan = scan if scan is not None else scan_requirements(root)
    if not scan.addressed:
        return None  # opt-in by declaration

    measured = scan.test_results is not None
    summary = RequirementSummary(
        total=len(scan.addressed),
        verification_measured=measured,
        live_verified=0 if measured else None,
        live_not_verified=0 if measured else None,
        live_failed=0 if measured else None,
        live_skipped=0 if measured else None,
        live_missing=0 if measured else None,
    )

    # `undecided` counts only the requirements a `@disposition` could actually SETTLE. A
    # parent is `partial` because a descendant is, so a disposition on it would settle
    # nothing. EVERY ancestor of a node with outstanding work is excluded, by path
    # SEGMENT (`::` carries no dot, so a package-qualified root segment stays intact), and
    # whether or not that descendant is itself disposed: once the only outstanding leaf has
    # been ruled on, nothing beneath the parent is owed.
    roll_up_ancestors: set[str] = set()
    for item in scan.addressed:
        if not item.node.has_outstanding_work():
            continue
        segments = item.path.split(".")
        for i in range(1, len(segments)):
            roll_up_ancestors.add(".".join(segments[:i]))

    for item in scan.addressed:
        req = item.node
        if req.sub_type == REQUIREMENT_SUBTYPE_ARCHITECTURAL:
            summary.architectural += 1
        else:
            summary.functional += 1

        status = req.status()
        # by_status is UNCHANGED by the roll-up rule: a parent is still genuinely `partial`.
        if status is not None:
            summary.by_status[status] = summary.by_status.get(status, 0) + 1

        if req.has_outstanding_work() and req.disposition() is None and item.path not in roll_up_ancestors:
            summary.undecided += 1
        if req.disposition() == REQUIREMENT_DISPOSITION_DEFERRED and not req.tracked_by():
            summary.deferred_untracked += 1
        if status == REQUIREMENT_STATUS_LIVE and _is_cleanly_linked(root, req, scan.estate_links):
            summary.live_linked += 1
        if measured and is_verifiable_live_requirement(req):
            state = scan.verification_by_req.get(id(req))
            if state is not None and state.status == "verified":
                summary.live_verified = (summary.live_verified or 0) + 1
            else:
                summary.live_not_verified = (summary.live_not_verified or 0) + 1
                if state is not None and state.status == "failed":
                    summary.live_failed = (summary.live_failed or 0) + 1
                elif state is not None and state.status == "skipped":
                    summary.live_skipped = (summary.live_skipped or 0) + 1
                else:
                    summary.live_missing = (summary.live_missing or 0) + 1

    # Both sides of the ratio come from the SAME scan the gate read.
    if scan.measure_coverage:
        total = 0
        claimed_count = 0
        for ent in _coverable_entities(root, scan.coverable):
            total += 1
            if ent.resolution_key() in scan.claimed_objects:
                claimed_count += 1
        summary.entities_total = total
        summary.entities_claimed = claimed_count

    return summary


def format_requirement_summary(
    prefix: str, summary: RequirementSummary, metadata_files: int, dependency_count: int = 0
) -> str:
    """Format the one-line requirements summary printed on every ``verify`` run."""
    parts: list[str] = []
    for k in REQUIREMENT_STATUSES:
        count = summary.by_status.get(k, 0)
        if count <= 0:
            continue
        if k != REQUIREMENT_STATUS_LIVE:
            parts.append(f"{count} {k}")
            continue
        details = [f"{summary.live_linked} linked"]
        if summary.verification_measured:
            details.append(f"{summary.live_verified or 0} verified")
            not_verified = summary.live_not_verified or 0
            if not_verified > 0:
                breakdown: list[str] = []
                if (summary.live_failed or 0) > 0:
                    breakdown.append(f"{summary.live_failed} failed")
                if (summary.live_skipped or 0) > 0:
                    breakdown.append(f"{summary.live_skipped} skipped")
                if (summary.live_missing or 0) > 0:
                    breakdown.append(f"{summary.live_missing} not in results")
                details.append(f"{not_verified} not verified ({', '.join(breakdown)})")
        else:
            details.append("verified: not measured")
        parts.append(f"{count} live: {', '.join(details)}")

    if summary.entities_total is None:
        coverage = "coverage: not measured (no project-authored requirements)."
    else:
        from_dependencies = f", {dependency_count} from dependencies." if dependency_count > 0 else "."
        coverage = (
            f"{summary.entities_claimed}/{summary.entities_total} entities claimed, "
            f"counted over {metadata_files} metadata file(s)" + from_dependencies
        )
    return (
        f"{prefix} {summary.total} entries ({summary.functional} functional, "
        f"{summary.architectural} architectural) — {', '.join(parts)}; {coverage}"
    )
