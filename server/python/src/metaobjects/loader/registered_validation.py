"""The recursive validation walk, DERIVED FROM THE TYPE REGISTRY.

Each node's TypeDefinition carries its reference descriptors + imperative validator, so a
downstream provider's type validates itself just by being registered. Per node: apply the
type's declared references and every attribute whose schema carries the reference facet
(resolve against the symbol table), invoke its validator, recurse.
Mirrors the TS/Java/C# realization.
"""

from __future__ import annotations

from ..errors import ErrorCode, MetaError
from ..meta.meta_data import MetaData
from ..meta.meta_root import MetaRoot
from ..naming_refs import _declaring_node_for, did_you_mean_hint, referrer_package_of
from ..registry import TypeDefinition, TypeRegistry
from ..shared.base_types import TYPE_CREDENTIAL, TYPE_OBJECT, TYPE_SYSTEM
from ..validation_types import (
    REF_UNRESOLVED_CODE,
    REF_WRONG_KIND_CODE,
    ReferenceDescriptor,
    reference_target_types,
)
from .symbol_table import SymbolTable


class ValidationContext:
    def __init__(self, symbols: SymbolTable, root: MetaData) -> None:
        self.symbols = symbols
        self.root = root
        self.errors: list[MetaError] = []

    def error(self, code: str, node: MetaData, message: str) -> None:
        # Core descriptors use built-in codes; a downstream provider's custom code (not in
        # the enum) maps to ERR_UNKNOWN and keeps its spelling in ``provider_code``.
        try:
            ec = ErrorCode(code)
            provider_code = None
        except ValueError:
            ec = ErrorCode.ERR_UNKNOWN
            provider_code = code
        self.errors.append(MetaError(message, ec, envelope=node.source, provider_code=provider_code))


def run(root: MetaRoot, registry: TypeRegistry) -> list[MetaError]:
    ctx = ValidationContext(SymbolTable.build(root), root)
    cache: dict[int, list[ReferenceDescriptor]] = {}
    _walk(node=root, registry=registry, ctx=ctx, cache=cache)
    return ctx.errors


def _descriptors_of(
    type_def: TypeDefinition, registry: TypeRegistry, cache: dict[int, list[ReferenceDescriptor]]
) -> list[ReferenceDescriptor]:
    """A type's references: the descriptors set in code plus every attribute (its own and
    the common ones) whose schema carries the reference facet."""
    out = cache.get(id(type_def))
    if out is None:
        out = list(type_def.references)
        seen: set[str] = set()
        for attr in [*type_def.attrs, *registry.get_common_attrs()]:
            if attr.ref is None or attr.name in seen:
                continue
            seen.add(attr.name)
            out.append(ReferenceDescriptor(attr.name, attr.ref))
        cache[id(type_def)] = out
    return out


def _system_of(node: MetaData) -> MetaData | None:
    """The system of a node: its nearest ancestor, or itself, of type ``system``."""
    n: MetaData | None = node
    while n is not None:
        if n.type == TYPE_SYSTEM:
            return n
        n = n.parent
    return None


def _credential_hint(target_types: tuple[str, ...]) -> str:
    """What an unresolved credential reference adds to its message: how to declare the
    credential. A value from before the credential type (``keys/LARKSPUR_API_KEY``, a key's
    name in its store) lands here."""
    if TYPE_CREDENTIAL not in target_types:
        return ""
    return (
        " A credential is a node: declare it as a `credential.secret` child of the system"
        " (`name: larkspurApiKey`, with `issuerSystem` or `issuerOrganization` when another party issued it) and name that"
        " node here. The name of the key in its store is a setting, `credentials` keyed by the"
        " credential's fully qualified name (`key`, `store`), never part of the model."
    )


def _check_within(
    node: MetaData,
    desc: ReferenceDescriptor,
    values: list[str],
    siblings: list[ReferenceDescriptor],
    ctx: ValidationContext,
    label,  # noqa: ANN001 - the caller's label closure
    want_kind: str,
) -> None:
    """A facet with ``within``: each value is the bare name of a child of the node the
    sibling reference attribute ``within`` resolves to (``spec/metamodel-definitions.md``,
    "within"). When that attribute is absent or does not resolve, its own check reports it
    and the values here are not checked."""
    facet = desc.facet
    scope_desc = next((d for d in siblings if d.attr == facet.within), None)
    # ADR-0039: resolving -- the scope reference may be inherited.
    scope_raw = node.get_meta_attr(facet.within) if facet.within is not None else None
    if scope_desc is None or not isinstance(scope_raw, str) or scope_raw == "":
        return
    scope_declarer = _declaring_node_for(node, scope_desc.attr)
    found = ctx.symbols.lookup(scope_declarer, scope_raw, scope_desc.facet, referrer_package_of(scope_declarer))
    scope = found.target
    if scope is None:
        return
    target_types = reference_target_types(facet)
    # ADR-0039: resolving -- the scope's effective children, inherited ones included.
    children = scope.children()
    declared = [c.name for c in children if c.type in target_types]
    of = f'{scope.type}.{scope.sub_type} "{scope.name}"'
    for value in values:
        if value == "":
            continue
        named = [c for c in children if c.name == value]
        typed = next((c for c in named if c.type in target_types), None)
        if typed is not None and (facet.target_sub_types is None or typed.sub_type in facet.target_sub_types):
            continue
        wrong = typed if typed is not None else (named[0] if named else None)
        if wrong is not None:
            ctx.error(
                facet.error_code or REF_WRONG_KIND_CODE, node,
                f'{label(value)} names {wrong.type}.{wrong.sub_type} "{wrong.name}" of {of}, not {want_kind}.',
            )
            continue
        listed = "it declares none" if not declared else "it declares " + ", ".join(f'"{n}"' for n in declared)
        ctx.error(
            facet.error_code or REF_UNRESOLVED_CODE, node,
            f"{label(value)} is not {want_kind} of {of} (@{facet.within}): {listed}.",
        )


def _check_reference(
    node: MetaData,
    desc: ReferenceDescriptor,
    ctx: ValidationContext,
    siblings: list[ReferenceDescriptor] | None = None,
) -> None:
    """Enforce one reference attribute on *node*, every value of it when it is a list
    (``spec/metamodel-definitions.md``, "What the loader checks, in order")."""
    facet = desc.facet
    # ADR-0039: resolving -- a reference attr (e.g. @objectRef/@through) may be inherited
    # via extends; read the effective value.
    raw = node.get_meta_attr(desc.attr)
    if isinstance(raw, str):
        values = [raw]
    elif isinstance(raw, list):
        values = [v for v in raw if isinstance(v, str)]
    else:
        return
    # ADR-0059 R3 and rule 5: an inherited reference is looked up from the node that
    # physically declares it, in that node's package, not from the inheritor.
    declarer = _declaring_node_for(node, desc.attr)
    ref_pkg = referrer_package_of(declarer)
    # Qualify the node name with its owning entity (e.g. "Order.items") so the error is
    # locatable from the message alone, not just the source envelope.
    qname = f"{node.parent.name}.{node.name}" if node.parent and node.parent.name else node.name

    def label(value: str) -> str:
        return f'{node.type}.{node.sub_type} "{qname}" @{desc.attr} "{value}"'

    target_types = reference_target_types(facet)

    def article(t: str) -> str:
        return f"{'an' if t[:1].lower() in 'aeiou' else 'a'} {t}"

    if facet.target_sub_types is None:
        want_kind = " or ".join(article(t) for t in target_types)
    elif len(target_types) == 1:
        want_kind = " or ".join(article(f"{target_types[0]}.{s}") for s in facet.target_sub_types)
    else:
        want_kind = (
            f"{' or '.join(article(t) for t in target_types)} of subtype "
            f"{' or '.join(facet.target_sub_types)}"
        )
    if facet.within is not None:
        _check_within(node, desc, values, siblings or [], ctx, label, want_kind)
        return
    for value in values:
        if value == "":
            continue  # absence is the required-attr pass's job
        found = ctx.symbols.lookup(declarer, value, facet, ref_pkg)
        if found.over_drop:
            ctx.error(
                "ERR_BAD_ATTR_VALUE", node,
                f"{label(value)} climbs above the root package \u2014 each '..::' drops one "
                "segment of the declaring package.",
            )
            continue
        if found.ambiguous is not None:
            names = " and ".join(f'{n.type}.{n.sub_type} "{n.name}"' for n in found.ambiguous)
            ctx.error(
                facet.error_code or REF_UNRESOLVED_CODE, node,
                f"{label(value)} is ambiguous: it names both {names}. Rename one of them.",
            )
            continue
        path = found.path
        if not path:
            # ADR-0042 section 5: `did-you-mean` is object-scoped (its candidate scan is over
            # objects), so only append it for object targets.
            hint = did_you_mean_hint(ctx.root, value) if TYPE_OBJECT in target_types else ""
            w = found.wrong_kind
            if w is not None:
                ctx.error(
                    facet.error_code or REF_WRONG_KIND_CODE, node,
                    f'{label(value)} names {w.type}.{w.sub_type} "{w.name}", not {want_kind}.{hint}',
                )
                continue
            ctx.error(
                facet.error_code or REF_UNRESOLVED_CODE, node,
                f"{label(value)} does not resolve to {want_kind}.{hint}{_credential_hint(target_types)}",
            )
            continue
        target = path[-1]
        # The system the path went through: an inherited child is in the system it was
        # reached through.
        theirs = next((n for n in reversed(path) if n.type == TYPE_SYSTEM), None)
        where = "no system" if theirs is None else f'system "{theirs.resolution_key()}"'
        resolved = f'{label(value)} resolves to {target.type}.{target.sub_type} "{target.name}" in {where}'
        if facet.target_sub_types is not None and target.sub_type not in facet.target_sub_types:
            # The typed lookup already guarantees target.type is a listed type; only the
            # subtype can still mismatch.
            ctx.error(facet.error_code or REF_WRONG_KIND_CODE, node, f"{resolved}, not {want_kind}.")
            continue
        if facet.same_system:
            mine = _system_of(declarer)
            if mine is None or mine is not theirs:
                from_ = (
                    "a node outside any system"
                    if mine is None
                    else f'system "{mine.resolution_key()}"'
                )
                ctx.error(
                    facet.wrong_system_code or REF_WRONG_KIND_CODE, node,
                    f"{resolved}, but it must be in the same system as the node that declares "
                    f"it, which is in {from_}.",
                )


def _walk(
    node: MetaData,
    registry: TypeRegistry,
    ctx: ValidationContext,
    cache: dict[int, list[ReferenceDescriptor]],
) -> None:
    type_def = registry.find(node.type, node.sub_type)
    if type_def is not None:
        descs = _descriptors_of(type_def, registry, cache)
        for desc in descs:
            _check_reference(node, desc, ctx, descs)
        if type_def.validate is not None:
            type_def.validate(node, ctx)
    # ADR-0039 sanctioned own: the recursive validation walk visits each DECLARED
    # node once at its declaration site (own children); inherited nodes are
    # validated where they are declared. Mirrors the TS ``node.ownChildren()`` walk.
    for child in node.own_children():
        _walk(child, registry, ctx, cache)
