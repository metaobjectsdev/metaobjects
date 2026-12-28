"""Table B of the FR-044 Plan 2 contract: a report's derived fields. The single
Python definition; every port has a rule-for-rule copy, gated by
``fixtures/persistence-conformance/report-shapes.json``. ``required`` follows Table C of
docs/superpowers/plans/2026-10-09-fr-044-zero-rows-and-measure-defaults.md, which amends
Table B for a report with ``@spine`` and a measure with ``@default``.

ADR-0039: every read is RESOLVING. Python naming inversion: ``attr()`` is
OWN-ONLY here, so the TypeScript reference's ``attr()`` is ``get_meta_attr()``
below, and ``fields()`` / ``children()`` are the resolving member accessors.
Mirrors TS ``core/reporting/report-shape.ts``.
"""
from __future__ import annotations

from dataclasses import dataclass

from ....naming_refs import CHILD_REF_SEP, ref_target, resolve_object_ref
from ....shared.base_types import TYPE_IDENTITY, TYPE_RELATIONSHIP
from ....shared.separators import PACKAGE_SEP
from ...meta_data import MetaData
from ...meta_root import MetaRoot
from ..field.field_constants import (
    FIELD_ATTR_OBJECT_REF,
    FIELD_ATTR_REQUIRED,
    FIELD_ATTR_STORAGE,
    FIELD_SUBTYPE_OBJECT,
    STORAGE_FLATTENED,
    FIELD_SUBTYPE_BOOLEAN,
    FIELD_SUBTYPE_CURRENCY,
    FIELD_SUBTYPE_DATE,
    FIELD_SUBTYPE_DECIMAL,
    FIELD_SUBTYPE_DOUBLE,
    FIELD_SUBTYPE_FLOAT,
    FIELD_SUBTYPE_INT,
    FIELD_SUBTYPE_LONG,
    FIELD_SUBTYPE_TIMESTAMP,
)
from ..field.meta_field import MetaField
from ..identity.identity_constants import (
    IDENTITY_ATTR_FIELDS,
    IDENTITY_REFERENCE_ATTR_ENFORCE,
    IDENTITY_REFERENCE_ATTR_REFERENCES,
    IDENTITY_SUBTYPE_REFERENCE,
)
from ..object.meta_object import MetaObject
from ..object.object_constants import OBJECT_ATTR_DISCRIMINATOR
from ..relationship.relationship_constants import (
    RELATIONSHIP_ATTR_OBJECT_REF,
    RELATIONSHIP_ATTR_SOURCE_REF_FIELD,
)
from ..relationship.relationship_references import (
    reference_fields,
    resolve_relationship_reference,
)
from .meta_dimension import MetaDimension
from .meta_measure import MetaMeasure
from .report_accessors import (
    ReportDimensionItem,
    report_derived_field_name,
    report_dimension_items,
    report_from,
    report_measure_item_name,
    report_measure_item_owner,
    report_measure_names,
    report_spine,
)
from .reporting_constants import (
    AGG_ALL,
    AGG_ANY,
    AGG_AVG,
    AGG_COUNT,
    AGG_SUM,
    GRAIN_HOUR,
    TIME_GRAINS,
    TYPE_DIMENSION,
    TYPE_MEASURE,
)

ROLE_DIMENSION = "dimension"
ROLE_MEASURE = "measure"

_SUM_LONG = frozenset({FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG})
_FLOATING = frozenset({FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT})


@dataclass(frozen=True)
class ReportField:
    name: str
    role: str  # ROLE_DIMENSION | ROLE_MEASURE
    #: A field subtype name (``FIELD_SUBTYPE_*``).
    sub_type: str
    required: bool
    #: The ``@of`` field whose type-shaping attrs this field carries (Table B).
    type_source: MetaField | None = None
    dimension: MetaDimension | None = None
    grain: str | None = None
    measure: MetaMeasure | None = None


@dataclass(frozen=True)
class ReportShape:
    report: MetaObject
    from_: MetaObject
    fields: tuple[ReportField, ...]


def _package_of_key(key: str) -> str:
    """Effective package of a node, taken from its resolution key (``<pkg>::<Name>``)."""
    i = key.rfind(PACKAGE_SEP)
    return key[:i] if i >= 0 else ""


def _is_self_or_ancestor(candidate: MetaData | None, entity: MetaData) -> bool:
    """True when ``candidate`` is ``entity`` or an entity it extends (the super chain).
    The loader's own test (``validate_reporting._is_self_or_ancestor``), restated because
    this package cannot import the loader (the loader imports it)."""
    visited: set[int] = set()
    n: MetaData | None = entity
    while n is not None and id(n) not in visited:
        if n is candidate:
            return True
        visited.add(id(n))
        n = n.super_data
    return False


def reporting_member_owner(member: MetaData, from_: MetaObject) -> MetaData:
    """The entity that DECLARES a dimension or measure reached through ``from_``: the
    member's parent, which is ``from_`` itself or an entity ``from_`` extends. A bare
    entity name inside the member (``@of``, ``@via``) resolves in THIS entity's package,
    exactly as the loader's ``validate_reporting`` resolves it (``_pkg_of(ctx.declaring)``),
    never in ``from_``'s package or the report's."""
    return member.parent if member.parent is not None else from_


def resolve_reporting_field_ref(
    ref: str, declaring: MetaData, root: MetaRoot, host: MetaObject | None = None
) -> MetaField | None:
    """Resolve a dimension's or measure's ``Entity.field`` reference to the field node.
    The ONE rule, the same as the loader's (``validate_reporting`` D1 / M1) and as the
    TypeScript ``resolveReportingFieldRef``:

    1. The entity half resolves relative to the package of ``declaring``, the entity that
       declares the member (:func:`reporting_member_owner`).
    2. With ``host`` (a measure, or a dimension without ``@via``: the reference is about
       the ``@from`` entity's own rows) the named entity must be ``host`` or an entity it
       extends, and the field is read from ``host``, so a field ``host`` redeclares wins.
    3. Without ``host`` the field is read from the named entity. A dimension with ``@via``
       passes the entity its ``@via`` reaches as both ``declaring`` and ``host``
       (:func:`resolve_dimension_of`).

    ``None`` when any step fails.
    """
    named = _resolve_reporting_field_ref_named(ref, declaring, root, host)
    return None if named is None else named[1]


def _resolve_reporting_field_ref_named(
    ref: str, declaring: MetaData, root: MetaRoot, host: MetaObject | None = None
) -> tuple[MetaObject, MetaField] | None:
    """:func:`resolve_reporting_field_ref`, also returning the entity the reference's
    entity half NAMES (which, with ``host``, may be an ancestor of the entity the field is
    read from). Table C reads that entity's primary identity."""
    # ``Entity.field`` or ``Entity.field.member`` (FR-044 R12); a package qualifier uses ``::``
    # and holds no dot, so the entity half ends at the first dot after the last ``::``.
    last_sep = ref.rfind(PACKAGE_SEP)
    dot = ref.find(CHILD_REF_SEP, 0 if last_sep == -1 else last_sep + len(PACKAGE_SEP))
    if dot <= 0:
        return None
    path = ref[dot + len(CHILD_REF_SEP):].split(CHILD_REF_SEP)
    if len(path) > 2:
        return None
    named = resolve_object_ref(root, ref[:dot], _package_of_key(declaring.resolution_key()))
    if not isinstance(named, MetaObject):
        return None
    if host is not None and not _is_self_or_ancestor(named, host):
        return None
    # ADR-0039: resolving fields(), so a field inherited through extends is found.
    field = next((f for f in (host if host is not None else named).fields() if f.name == path[0]), None)
    if field is not None and len(path) == 2:
        field = flattened_member_of(field, path[1])
    return None if field is None else (named, field)


def is_flattened_field(field: MetaData) -> bool:
    """True for a ``field.object`` whose ``@storage`` is ``flattened`` (ADR-0039: resolving)."""
    return field.sub_type == FIELD_SUBTYPE_OBJECT and field.get_meta_attr(FIELD_ATTR_STORAGE) == STORAGE_FLATTENED


def flattened_member_of(embedding: MetaField, name: str) -> MetaField | None:
    """FR-044 R12: member *name* of the value object a flattened ``field.object`` embeds
    (resolving, so an inherited member counts). ``None`` when the field is not flattened,
    names no value object, or the value object has no such member."""
    if not is_flattened_field(embedding):
        return None
    value_object = ref_target(embedding, FIELD_ATTR_OBJECT_REF)
    if not isinstance(value_object, MetaObject):
        return None
    return next((f for f in value_object.fields() if f.name == name), None)


def resolve_dimension_of(
    dim: MetaDimension, from_: MetaObject, root: MetaRoot
) -> tuple[MetaObject, MetaField] | None:
    """A dimension's ``@of`` field, read as the loader's rule D1 reads it. Without ``@via``
    it is :func:`resolve_reporting_field_ref` with ``from_`` as the host. With ``@via`` the
    host is the entity the ``@via`` reaches, and a bare entity name in ``@of`` resolves in
    THAT entity's package: the path already fixes the entity, so ``Realm.name`` after a hop
    onto ``world::Realm`` names ``world::Realm``. The field is read from the reached entity,
    so a field it redeclares wins. ``None`` when the ``@via`` or the ``@of`` does not resolve."""
    of = dim.of() or ""
    via = dim.via()
    if via is None:
        return _resolve_reporting_field_ref_named(of, reporting_member_owner(dim, from_), root, from_)
    terminal = _reporting_via_terminal(via, reporting_member_owner(dim, from_), from_, root)
    if terminal is None:
        return None
    return _resolve_reporting_field_ref_named(of, terminal, root, terminal)


def _resolve_via_hop(current: MetaObject, hop_name: str, root: MetaRoot) -> MetaObject | None:
    """The target of one hop of a ``@via``/``@spine`` path, as the loader's rule R8 walks it:
    the ``relationship.*`` (through its ``@objectRef``) or ``identity.reference`` (through
    its ``@references``) of ``current`` named ``hop_name``, with its target resolved in
    ``current``'s package (ADR-0042). ``None`` for an unresolvable hop or a ref attr that is
    not a string / does not reach a metadata object (TS ``resolveViaHop``, target only)."""
    rel = next((c for c in current.children() if c.type == TYPE_RELATIONSHIP and c.name == hop_name), None)
    is_reference = rel is None
    hop = rel
    if hop is None:
        hop = next(
            (
                c
                for c in current.children()
                if c.type == TYPE_IDENTITY and c.sub_type == IDENTITY_SUBTYPE_REFERENCE and c.name == hop_name
            ),
            None,
        )
    if hop is None:
        return None
    target = ref_target(hop, IDENTITY_REFERENCE_ATTR_REFERENCES if is_reference else RELATIONSHIP_ATTR_OBJECT_REF)
    return target if isinstance(target, MetaObject) else None


def _reporting_via_terminal(
    via: str, declaring: MetaData, from_: MetaObject, root: MetaRoot
) -> MetaObject | None:
    """The entity at the end of a ``@via`` walked from ``from_`` (hops as
    :func:`reporting_via_hops` reads them, each target as :func:`_resolve_via_hop` resolves
    it). ``None`` when any hop does not resolve."""
    hops = reporting_via_hops(via, declaring, from_, root)
    if hops is None:
        return None
    current: MetaObject = from_
    for hop in hops:
        target = _resolve_via_hop(current, hop, root)
        if target is None:
            return None
        current = target
    return current


def reporting_via_hops(via: str, declaring: MetaData, from_: MetaObject, root: MetaRoot) -> list[str] | None:
    """The hop names of a dimension's ``@via`` (``Owner.hop[.hop...]``), the owner resolving
    in the package of ``declaring`` and required to be ``from_`` or an entity it extends,
    as the loader's walk requires (TS ``reportingViaHops``). ``None`` when the path is
    malformed or its owner does not resolve so."""
    # The owner ends at the first ``.`` after the last ``::`` (a package qualifier has no ``.``).
    last_sep = via.rfind(PACKAGE_SEP)
    seg_start = 0 if last_sep == -1 else last_sep + len(PACKAGE_SEP)
    dot = via.find(CHILD_REF_SEP, seg_start)
    if dot <= seg_start:
        return None
    hops = via[dot + len(CHILD_REF_SEP):].split(CHILD_REF_SEP)
    if any(h == "" for h in hops):
        return None
    owner = resolve_object_ref(root, via[:dot], _package_of_key(declaring.resolution_key()))
    if owner is None or not _is_self_or_ancestor(owner, from_):
        return None
    return hops


def _unresolved(report_name: str, what: str) -> ValueError:
    return ValueError(f"report '{report_name}': {what} does not resolve.")


def report_spine_hops(report: MetaObject, from_: MetaObject, root: MetaRoot) -> list[str] | None:
    """The hop names of a report's ``@spine`` (``Owner.hop[.hop...]``), read as
    :func:`reporting_via_hops` reads a ``@via``, the owner resolving in ``from_``'s package
    (loader rule R8): Owner must be ``from_`` or an entity it extends, so a bare name means
    ``from_``'s package even when the report lives in another one. ``None`` when the report
    declares no ``@spine``. Raises a ``ValueError`` naming the report when a declared
    ``@spine`` does not resolve (a report that passed ``validate_reporting`` always
    resolves): reading it as "no spine" would claim a column non-null that a spine row with
    no facts leaves null."""
    spine = report_spine(report)
    if spine is None:
        return None
    hops = reporting_via_hops(spine, from_, from_, root)
    if hops is None:
        raise _unresolved(report.name, f"@spine '{report.authored_attr('spine')}'")
    return hops


def _is_primary_key_field(entity: MetaObject, field: MetaField) -> bool:
    """True when ``field`` is one of the ``@fields`` of ``entity``'s ``identity.primary``."""
    # ADR-0039: resolving — an identity.primary (and its @fields) inherited from an
    # abstract base counts (primary_identity() reads children(); get_meta_attr resolves).
    pk = entity.primary_identity()
    if pk is None:
        return False
    raw = pk.get_meta_attr(IDENTITY_ATTR_FIELDS)
    if isinstance(raw, list):
        names = [str(v).strip() for v in raw]
    elif isinstance(raw, str):
        names = [s.strip() for s in raw.split(",") if s.strip()]
    else:
        names = []
    return field.name in names


def _declared_member(from_: MetaObject, type_: str, name: str, cls: type[MetaData]) -> MetaData | None:
    # ADR-0039: resolving children(), so a member declared on an abstract base is found.
    return next(
        (c for c in from_.children() if c.type == type_ and c.name == name and isinstance(c, cls)),
        None,
    )


def _is_required_field(field: MetaField) -> bool:
    """ADR-0039 resolving: the field's effective required-ness, the ``@required`` attr OR a
    ``validator.required`` child (``children()`` is the effective set, own + inherited)."""
    return field.get_meta_attr(FIELD_ATTR_REQUIRED) is True or any(
        c.type == "validator" and c.sub_type == "required" for c in field.children()
    )


def _via_joins_inner(hops: list[str], from_: MetaObject, root: MetaRoot) -> bool:
    """True when every hop of ``hops``, walked from ``from_``, is a belongs-to hop over a
    required foreign key: the hops the view joins INNER, so every row of the report has a
    match. This is the join-type rule of the view lowering (TypeScript ``walkViaPath``, #209):
    the reference is held by the entity the hop leaves, is enforced, every FK field exists and
    is effectively required, its target hides no rows (:func:`_hides_rows`), and every earlier
    hop matches too. A hop that does not resolve, an ambiguous reference or a has-many hop does
    not."""
    current = from_
    for hop_name in hops:
        # ADR-0039: resolving children(), so a hop inherited through extends is found.
        rel = next((c for c in current.children() if c.type == "relationship" and c.name == hop_name), None)
        ref_node = None
        if rel is None:
            ref_node = next(
                (
                    c
                    for c in current.children()
                    if c.type == "identity" and c.sub_type == IDENTITY_SUBTYPE_REFERENCE and c.name == hop_name
                ),
                None,
            )
        hop = rel if rel is not None else ref_node
        if hop is None:
            return False
        target = ref_target(
            hop, RELATIONSHIP_ATTR_OBJECT_REF if rel is not None else IDENTITY_REFERENCE_ATTR_REFERENCES
        )
        if not isinstance(target, MetaObject):
            return False
        # The reference the hop crosses, as the lowering resolves it. A has-many hop, whose
        # FK sits on the child, matches none of the current entity's own references.
        reference: MetaData | None
        if ref_node is not None:
            reference = ref_node
        else:
            source_ref_field = hop.get_meta_attr(RELATIONSHIP_ATTR_SOURCE_REF_FIELD)
            reference = resolve_relationship_reference(
                current,
                hop_name,
                target,
                source_ref_field if isinstance(source_ref_field, str) else None,
            )
        # ADR-0039: resolving — @enforce may be inherited; absent is enforced.
        if reference is None or reference.get_meta_attr(IDENTITY_REFERENCE_ATTR_ENFORCE) is False:
            return False
        fk_fields = reference_fields(reference)
        if not fk_fields:
            return False
        for fk_name in fk_fields:
            fk = current.find_field(fk_name)
            if fk is None or not _is_required_field(fk):
                return False
        if _hides_rows(target):
            return False
        current = target
    return True


def _hides_rows(obj: MetaData) -> bool:
    """True when a join onto ``obj`` carries a row scope of its own: a TPH subtype, or an
    abstract level beneath a TPH base (both scoped by the discriminator), whose FK may name a
    sibling's row. The model has no soft-delete or query-filter vocabulary, so this is the only
    row-hiding scope."""
    # ADR-0039: own — the discriminator is declared on the level that owns it.
    if OBJECT_ATTR_DISCRIMINATOR in obj.own_attrs():
        return False
    seen = {id(obj)}
    sup = obj.super_data
    while sup is not None and id(sup) not in seen:
        seen.add(id(sup))
        # ADR-0039: own — the TPH base is the ancestor that declares @discriminator.
        if OBJECT_ATTR_DISCRIMINATOR in sup.own_attrs():
            return True
        sup = sup.super_data
    return False


def _dimension_required(
    dim: MetaDimension,
    named: MetaObject,
    of: MetaField,
    from_: MetaObject,
    root: MetaRoot,
    spine: list[str] | None,
    report_name: str,
) -> bool:
    """Table C (``required`` of a dimension). Without ``@spine``: only a dimension over an
    ``@of`` field whose effective ``@required`` is true and, when it has a ``@via``, only
    when every hop is a required belongs-to reference, the hops the view joins INNER
    (:func:`_via_joins_inner`). With ``@spine``:
    only a dimension whose ``@via`` hops equal the spine's (a column of the spine entity
    itself, whose rows are the report's rows) over an ``@of`` field that is ``@required`` or
    a primary-key column of the entity ``@of`` names. A dimension beyond the spine is
    reached by a LEFT OUTER join."""
    via = dim.via()
    of_required = _is_required_field(of)
    if spine is None:
        if via is None:
            return of_required
        if not of_required:
            return False
        hops = reporting_via_hops(via, reporting_member_owner(dim, from_), from_, root)
        if hops is None:
            raise _unresolved(report_name, f"dimension '{dim.name}' @via '{dim.authored_attr('via')}'")
        return _via_joins_inner(hops, from_, root)
    if via is None:
        return False  # a column of @from: null in a spine row with no facts
    hops = reporting_via_hops(via, reporting_member_owner(dim, from_), from_, root)
    if hops is None:
        raise _unresolved(report_name, f"dimension '{dim.name}' @via '{dim.authored_attr('via')}'")
    return hops == spine and (of_required or _is_primary_key_field(named, of))


def _dimension_field(
    item: ReportDimensionItem,
    from_: MetaObject,
    root: MetaRoot,
    report_name: str,
    spine: list[str] | None,
) -> ReportField:
    dim = _declared_member(from_, TYPE_DIMENSION, item.name, MetaDimension)
    if not isinstance(dim, MetaDimension):
        raise _unresolved(report_name, f"dimension '{item.name}' on '{from_.name}'")
    via = dim.via()
    # A @via that does not walk is the @via's error, not the @of's (the @of resolves at its end).
    if via is not None and _reporting_via_terminal(via, reporting_member_owner(dim, from_), from_, root) is None:
        raise _unresolved(report_name, f"dimension '{dim.name}' @via '{dim.authored_attr('via')}'")
    ref = resolve_dimension_of(dim, from_, root)
    if ref is None:
        raise _unresolved(report_name, f"dimension '{item.name}' @of")
    named, of = ref
    name = report_derived_field_name(item)
    required = _dimension_required(dim, named, of, from_, root, spine, report_name)
    if dim.is_time():
        # Loader rule R2 guarantees a grain from the closed set; a tree built in code does not.
        grain = item.grain
        if grain is None or grain not in TIME_GRAINS:
            raise _unresolved(report_name, f"time dimension '{item.name}' grain '{grain or ''}'")
        if grain == GRAIN_HOUR:
            return ReportField(
                name, ROLE_DIMENSION, FIELD_SUBTYPE_TIMESTAMP, required, of, dimension=dim, grain=grain
            )
        return ReportField(name, ROLE_DIMENSION, FIELD_SUBTYPE_DATE, required, None, dimension=dim, grain=grain)
    return ReportField(name, ROLE_DIMENSION, of.sub_type, required, of, dimension=dim)


def _measure_field(item: str, report: MetaObject, from_: MetaObject, root: MetaRoot) -> ReportField:
    """One ``@measures`` item, bare (``total``) or dotted (``Sale.total``, loader rule R3).
    The measure is named by the item's last segment and looked up on ``from_``; a qualifier
    resolves in the REPORT's package and must be ``from_`` or an entity ``from_`` extends."""
    report_name = report.name
    name = report_measure_item_name(item)
    qualifier = report_measure_item_owner(item)
    if qualifier is not None:
        owner = resolve_object_ref(root, qualifier, _package_of_key(report.resolution_key()))
        if owner is None or not _is_self_or_ancestor(owner, from_):
            raise _unresolved(report_name, f"measure '{item}' on '{from_.name}'")
    m = _declared_member(from_, TYPE_MEASURE, name, MetaMeasure)
    if not isinstance(m, MetaMeasure):
        raise _unresolved(report_name, f"measure '{item}' on '{from_.name}'")
    derived = _derive_measure(m, from_, root)
    if derived is None:
        raise _unresolved(report_name, f"measure '{name}' @of")
    sub_type, type_source = derived
    # Table C: a count is never null; any other measure is not null when it has a @default.
    required = (not m.is_ratio() and m.agg() == AGG_COUNT) or m.default_value() is not None
    return ReportField(name, ROLE_MEASURE, sub_type, required, type_source, measure=m)


def _derive_measure(m: MetaMeasure, from_: MetaObject, root: MetaRoot) -> tuple[str, MetaField | None] | None:
    """Table B for one measure: its subtype, and the ``@of`` field it carries type attrs from
    (if any). None when its ``@of`` does not resolve."""
    # A quotient, and (R13) an arithmetic expression, are decimal whatever their operands.
    if m.is_ratio() or m.is_derived():
        return FIELD_SUBTYPE_DECIMAL, None
    agg = m.agg()
    if agg == AGG_COUNT:
        return FIELD_SUBTYPE_LONG, None
    # any / all are boolean whatever the source (the loader's M4 refuses a non-boolean @of).
    if agg in (AGG_ANY, AGG_ALL):
        return FIELD_SUBTYPE_BOOLEAN, None
    cols = m.of_columns()
    of = resolve_reporting_field_ref(cols[0] if cols else "", reporting_member_owner(m, from_), root, from_)
    if of is None:
        return None
    src = of.sub_type
    if agg == AGG_SUM:
        if src == FIELD_SUBTYPE_CURRENCY:
            return FIELD_SUBTYPE_CURRENCY, of
        return (
            FIELD_SUBTYPE_LONG
            if src in _SUM_LONG
            else FIELD_SUBTYPE_DOUBLE
            if src in _FLOATING
            else FIELD_SUBTYPE_DECIMAL
        ), None
    if agg == AGG_AVG:
        return (FIELD_SUBTYPE_DOUBLE if src in _FLOATING else FIELD_SUBTYPE_DECIMAL), None
    # min / max keep the source field's type.
    return src, of


def measure_result_sub_type(measure: MetaMeasure, from_: MetaObject, root: MetaRoot) -> str | None:
    """Table B's subtype for one measure of ``from_``, whether or not a report lists it (a
    ratio's operands are measures a report need not list). The same rule ``report_shape``
    applies to a listed measure. None when its ``@of`` does not resolve, which the loader
    (rule M6) reads before the model is known to be valid."""
    derived = _derive_measure(measure, from_, root)
    return None if derived is None else derived[0]


def report_shape(report: MetaObject, root: MetaRoot) -> ReportShape:
    """Table B, with Table C's ``required``. Raises a ``ValueError`` naming the report when
    a reference does not resolve (a report that passed ``validate_reporting`` always
    resolves)."""
    from_name = report_from(report)
    if from_name is None:
        raise _unresolved(report.name, "@from")
    from_ = resolve_object_ref(root, from_name, _package_of_key(report.resolution_key()))
    if not isinstance(from_, MetaObject):
        raise _unresolved(report.name, f"@from '{from_name}'")
    spine = report_spine_hops(report, from_, root)
    fields = (
        *(_dimension_field(item, from_, root, report.name, spine) for item in report_dimension_items(report)),
        *(_measure_field(item, report, from_, root) for item in report_measure_names(report)),
    )
    return ReportShape(report, from_, tuple(fields))
