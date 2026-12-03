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
from ..shared.base_types import TYPE_OBJECT, TYPE_SYSTEM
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


def _check_reference(node: MetaData, desc: ReferenceDescriptor, ctx: ValidationContext) -> None:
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
        want_kind = " or ".join(f"{target_types[0]}.{s}" for s in facet.target_sub_types)
    else:
        want_kind = (
            f"{' or '.join(article(t) for t in target_types)} of subtype "
            f"{' or '.join(facet.target_sub_types)}"
        )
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
                f"{label(value)} does not resolve to {want_kind}.{hint}",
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
        for desc in _descriptors_of(type_def, registry, cache):
            _check_reference(node, desc, ctx)
        if type_def.validate is not None:
            type_def.validate(node, ctx)
    # ADR-0039 sanctioned own: the recursive validation walk visits each DECLARED
    # node once at its declaration site (own children); inherited nodes are
    # validated where they are declared. Mirrors the TS ``node.ownChildren()`` walk.
    for child in node.own_children():
        _walk(child, registry, ctx, cache)
