"""FastAPI filter-allowlist codegen — one ``<entity_snake>_filter_allowlist.py``
per writable entity (``source.rdb`` with ``@kind="table"``).

FR-009 §3.5 (cross-port). Emits a per-entity static allowlist:

* ``<ENTITY>_FILTER_FIELDS: frozenset[str]`` — the field names that are
  filterable (gate against ``invalid_filter_field``).
* ``<ENTITY>_FILTER_OPS_BY_FIELD: dict[str, frozenset[str]]`` — the
  per-field operator vocabulary (gate against ``invalid_filter_op``).

Authoring contract: only fields with ``@filterable: true`` (and no ``view.password``
credential, #484) appear in the
allowlist. If no field is marked filterable, the file is still emitted (with
empty frozensets) so the generated router can unconditionally delegate to
it without conditional codegen branching.

Operators-per-subtype mapping (FR-009 §5, identical across ports):

* ``string`` / ``enum`` → ``eq, ne, in, like, isNull``
* ``uuid`` → ``eq, ne, in, isNull``  (no ``like`` — not a substring type, no ordering)
* ``int / long / float / double / decimal / currency / date / timestamp / time``
  → ``eq, ne, gt, gte, lt, lte, in, isNull``
* ``boolean`` → ``eq, isNull``

``object`` fields are skipped — they have no SQL column surface that filters
can target.

Mirrors the Java ``SpringFilterAllowlistGenerator`` + Kotlin
``KotlinFilterAllowlistGenerator`` + C# allowlist emission. View kinds
(``view`` / ``materializedView`` / ``storedProc`` / ``tableFunction``) get
no allowlist — they share the "no router emitted" gate with
``router_generator``.
"""
from __future__ import annotations

from typing import Any

from metaobjects.apidocs.naming import snake_case as _snake_case
from metaobjects.codegen.constants import generated_header_lines
from metaobjects.codegen.writer import PyWriter, call, group, str_lit
from metaobjects.codegen.name_claims import claimed_module_path
from metaobjects.codegen.value_objects import pkg_of
from metaobjects.codegen.generator import EmittedFile, GenContext, Generator, per_entity
from metaobjects.codegen.generators.tph_plan import (
    TphSubtypePlan,
    tph_credential_names,
    tph_plan_for,
)
from metaobjects.codegen.instance_artifacts import is_sourceless_entity
from metaobjects.meta.core.field import field_constants as fc
from metaobjects.meta.core.field.credential import is_credential_field
from metaobjects.meta.core.field.meta_field import MetaField
from metaobjects.meta.core.identity.identity_constants import (
    IDENTITY_REFERENCE_ATTR_REFERENCES,
    IDENTITY_SUBTYPE_REFERENCE,
)
from metaobjects.meta.core.relationship.relationship_constants import (
    CARDINALITY_MANY,
    RELATIONSHIP_ATTR_CARDINALITY,
    RELATIONSHIP_ATTR_OBJECT_REF,
    RELATIONSHIP_ATTR_SOURCE_REF_FIELD,
    RELATIONSHIP_ATTR_THROUGH,
)
from metaobjects.meta.core.relationship.relationship_references import (
    reference_fields,
    reference_pairing_keys,
)
from metaobjects.codegen.type_map import field_is_array
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.core.object.object_constants import (
    OBJECT_SUBTYPE_ENTITY,
    OBJECT_SUBTYPE_REPORT,
)
from metaobjects.naming_refs import ref_target
from metaobjects.shared.base_types import TYPE_IDENTITY, TYPE_RELATIONSHIP

from ..runtime.m2m_codegen import build_object_index
from ..runtime.shared_predicates import emits_router


# Operator sets — preserve insertion order (Python dict order == spec order).
_OPS_STRING: tuple[str, ...] = ("eq", "ne", "in", "like", "isNull")
# uuid: identity-comparison only — no `like` (not a substring type), no ordering.
_OPS_UUID: tuple[str, ...] = ("eq", "ne", "in", "isNull")
_OPS_NUMERIC: tuple[str, ...] = ("eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull")
# int-backed enum (@intValueMap, design D5): the enum band minus `like` — the column
# is an integer, and a substring match against an integer is meaningless. Distinct
# constant from _OPS_UUID despite the identical members: they narrow for different
# reasons and would diverge independently.
_OPS_ENUM_INT_BACKED: tuple[str, ...] = ("eq", "ne", "in", "isNull")
_OPS_BOOLEAN: tuple[str, ...] = ("eq", "isNull")


def _effective_fqn(entity: MetaObject) -> str:
    """``package::name`` via the canonical :meth:`MetaData.resolution_key` (own
    package, else file-default, else ancestor) — multi-file-merge safe. Mirror of
    the router generator's helper of the same name."""
    return entity.resolution_key()


def ops_for_subtype_ordered(sub_type: str | None) -> tuple[str, ...]:
    """Return the operator tuple for ``sub_type`` per the FR-009 §5 matrix.

    Ordered (canonical operator order), unlike the loader's
    ``validation_passes.ops_for_subtype`` which returns an order-free
    ``frozenset``. This is the single ordered source the codegen
    filter-allowlist emit + the cross-port ``field.filter-ops`` conformance
    capability consume.

    Returns an empty tuple for subtypes outside the FR-009 vocabulary
    (defensive — the allowlist effectively becomes a "field is unknown" gate
    when the subtype is unrecognized).

    Module-level back-compat shim; the override seam is
    :meth:`FilterAllowlistGenerator._ops_for_field`.
    """
    if sub_type is None:
        return ()
    if sub_type in (fc.FIELD_SUBTYPE_STRING, fc.FIELD_SUBTYPE_ENUM):
        return _OPS_STRING
    # ADR-0036/0037 Wave 3 — field.uri is string-like (substring searchable);
    # field.inet is uuid-like (identity value, no substring search, no ordering).
    if sub_type == fc.FIELD_SUBTYPE_URI:
        return _OPS_STRING
    if sub_type in (fc.FIELD_SUBTYPE_UUID, fc.FIELD_SUBTYPE_INET):
        return _OPS_UUID
    # field.duration is an orderable span (a Postgres interval; a microsecond integer on
    # SQLite, D1 and MySQL): the numeric band.
    if sub_type in (
        fc.FIELD_SUBTYPE_DURATION,
        fc.FIELD_SUBTYPE_INT,
        fc.FIELD_SUBTYPE_LONG,
        fc.FIELD_SUBTYPE_FLOAT,
        fc.FIELD_SUBTYPE_DOUBLE,
        fc.FIELD_SUBTYPE_DECIMAL,
        fc.FIELD_SUBTYPE_CURRENCY,
        fc.FIELD_SUBTYPE_DATE,
        fc.FIELD_SUBTYPE_TIMESTAMP,
        fc.FIELD_SUBTYPE_TIME,
    ):
        return _OPS_NUMERIC
    if sub_type == fc.FIELD_SUBTYPE_BOOLEAN:
        return _OPS_BOOLEAN
    return ()


def ops_for_field_ordered(field: MetaField) -> tuple[str, ...]:
    """The operator tuple for a FIELD, in canonical operator order.

    The ordered counterpart of ``validation_passes.ops_for_field``, and the entry
    point for every consumer that has a field in hand: the codegen allowlist emit
    and the cross-port ``field.filter-ops`` conformance capability.

    Identical to :func:`ops_for_subtype_ordered` except for ONE case: an int-backed
    ``field.enum`` (one declaring ``@intValueMap``, design D5) persists as an INTEGER
    column, so ``like`` -- a substring match -- is dropped. ``eq``/``ne``/``in``
    survive because the member symbol encodes to its integer before it reaches SQL;
    ``like`` has no such encoding, and an unencoded ``LIKE 'DRAFT'`` against an integer
    column is a request-time type error.

    ADR-0039: the ``@intValueMap`` read is RESOLVING (``attrs()``, NOT ``attr()`` --
    Python inverts the TS naming, ``attr()`` here is own-only). Post-#246 the map lives
    on a shared root-level abstract declaration and consuming fields INHERIT it, so an
    own-only read would see it absent on exactly the shape adopters are steered toward
    and wrongly keep ``like``.

    Cross-port: ``fixtures/conformance/filter-ops-matrix`` pins ``fEnum`` vs
    ``fEnumInt`` in all five ports.
    """
    if field.sub_type == fc.FIELD_SUBTYPE_ENUM and isinstance(
        field.attrs().get(fc.FIELD_ATTR_INT_VALUE_MAP), dict
    ):
        return _OPS_ENUM_INT_BACKED
    return ops_for_subtype_ordered(field.sub_type)


def _is_filterable(field: MetaField) -> bool:
    """True iff ``field`` carries ``@filterable: true`` as a metadata attribute.

    Accepts a real boolean ``True`` or the string ``"true"`` (case-insensitive),
    matching the Java/Kotlin/C# tolerance for either YAML-bool or raw-string
    value forms.
    """
    raw = field.attrs().get(fc.FIELD_ATTR_FILTERABLE)
    if raw is True:
        return True
    if isinstance(raw, str):
        return raw.lower() == "true"
    return False


def _resolve_inverse_fk_field(
    source: MetaObject, rel: Any, target: MetaObject
) -> str | None:
    """Single-field FK on *target* pointing back to *source* (or its lineage) for a 1:N to-many."""
    lineage: list[Any] = []
    cur: Any = source
    while cur is not None and all(cur is not seen for seen in lineage):
        lineage.append(cur)
        cur = cur.super_data

    candidates: list[tuple[Any, str]] = []
    for child in target.children():
        if child.type != TYPE_IDENTITY or child.sub_type != IDENTITY_SUBTYPE_REFERENCE:
            continue
        fields = reference_fields(child)
        if len(fields) != 1:
            continue
        ref_obj = ref_target(child, IDENTITY_REFERENCE_ATTR_REFERENCES)
        if ref_obj is not None and any(ref_obj is anc for anc in lineage):
            candidates.append((child, fields[0]))

    if not candidates:
        return None
    if len(candidates) == 1:
        return candidates[0][1]

    declared = rel.get_meta_attr(RELATIONSHIP_ATTR_SOURCE_REF_FIELD)
    if isinstance(declared, str) and declared:
        for _, field_name in candidates:
            if field_name == declared:
                return field_name

    wanted = rel.name.lower()
    paired = [field_name for ref, field_name in candidates if wanted in reference_pairing_keys(ref)]
    if len(paired) == 1:
        return paired[0]

    for ref, field_name in candidates:
        if ref_target(ref, IDENTITY_REFERENCE_ATTR_REFERENCES) is source:
            return field_name
    return candidates[0][1]


def request_key_field_names(
    entity: MetaObject, object_index: dict[str, MetaObject] | None = None
) -> set[str]:
    """Fields of *entity* the generated screens filter by without ``@filterable`` (with ``eq``
    and ``in`` only): the single-field primary key and each reference field a to-many relationship
    of another entity points back through. Entities only."""
    names: set[str] = set()
    if entity.sub_type != OBJECT_SUBTYPE_ENTITY:
        return names
    pk = entity.primary_identity()
    if pk is not None:
        pk_fields = reference_fields(pk)
        if len(pk_fields) == 1:
            names.add(pk_fields[0])
    if object_index is None:
        return names
    seen_sources: set[int] = set()
    for source in object_index.values():
        if id(source) in seen_sources:
            continue
        seen_sources.add(id(source))
        for rel in source.children():
            if rel.type != TYPE_RELATIONSHIP:
                continue
            if rel.get_meta_attr(RELATIONSHIP_ATTR_CARDINALITY) != CARDINALITY_MANY:
                continue
            if rel.get_meta_attr(RELATIONSHIP_ATTR_THROUGH) is not None:
                continue
            if ref_target(rel, RELATIONSHIP_ATTR_OBJECT_REF) is not entity:
                continue
            back_ref = _resolve_inverse_fk_field(source, rel, entity)
            if back_ref is not None:
                names.add(back_ref)
    return names


def route_rules_suffix(
    base: MetaObject, subtype: TphSubtypePlan, object_index: dict[str, MetaObject] | None
) -> str:
    """``""`` when a TPH subtype route answers with the base's allowlist, else the suffix
    of the constants that are its own."""
    if request_key_field_names(subtype.entity, object_index) == request_key_field_names(
        base, object_index
    ):
        return ""
    return f"_{subtype.value}"


def _compute_filterable_ops(entity: MetaObject) -> dict[str, tuple[str, ...]]:
    """Module-level back-compat wrapper. Delegates to a default
    :class:`FilterAllowlistGenerator`."""
    return FilterAllowlistGenerator()._compute_filterable_ops(entity)


class FilterAllowlistGenerator:
    """``object.entity`` + ``source.rdb @kind="table"`` → one
    ``<entity_snake>_filter_allowlist.py`` per writable entity (FR-009 §3.5).

    EXTENSION SEAM (open-for-extension). Adopters subclass this and override one of
    the protected hooks to customize the emitted allowlist without forking. The
    factory ``filter_allowlist_generator()`` and the module-level
    ``render_filter_allowlist()`` both delegate to a default instance, so the
    default suite stays byte-identical.

    Override points:

    * ``_ops_for_field(field)`` — the operator tuple a filterable field is allowed
      (defaults to the FR-009 §5 per-subtype matrix). Override to widen/narrow the
      operator vocabulary for a custom field shape.
    * ``_emit_constants(fields_const, ops_const, ops_by_field)`` — the emitted
      ``frozenset`` / ``dict`` literal lines.
    * ``render_filter_allowlist(entity)`` — the whole module (last resort).

    Skips entities without a ``source.rdb`` child and read-only kinds
    (view / materializedView / storedProc / tableFunction) — same gate as
    ``RouterGenerator``, so the two generators emit in lock-step. The exception is a
    sourceless entity (``is_sourceless_entity``): no router, but an allowlist for the
    adopter's own endpoint.
    """

    name = "filter-allowlist-generator"

    def _ops_for_field(self, field: MetaField) -> tuple[str, ...]:
        """The operator tuple allowed for ``field`` (FR-009 §5 matrix by default).
        Override to customize the per-field operator vocabulary; returning an empty
        tuple excludes the field from the allowlist."""
        return ops_for_field_ordered(field)

    def _compute_filterable_ops(
        self,
        entity: MetaObject,
        object_index: dict[str, MetaObject] | None = None,
        route: MetaObject | None = None,
    ) -> dict[str, tuple[str, ...]]:
        """Build the ``{field_name: op_tuple}`` map for ``entity`` (own + inherited
        effective fields). Only fields with ``@filterable: true`` are included;
        object fields, credential fields (``view.password``) and fields whose ``_ops_for_field`` yields no operators are
        skipped. Preserves declaration order so the emitted source is deterministic.

        FR-017 TPH: when ``entity`` is a discriminator base (``object_index`` given),
        the union also folds in each subtype's own filterable fields, so the single
        table's per-subtype routes (and the polymorphic base) can filter on a
        subtype-only column. Non-TPH entities are unaffected. The unmarked request keys
        are those of *route* (a subtype of ``entity``), by default of ``entity`` itself."""
        out: dict[str, tuple[str, ...]] = {}
        hierarchy_credentials = (
            tph_credential_names(entity, object_index) if object_index is not None else frozenset()
        )
        request_keys = request_key_field_names(route or entity, object_index)
        plan = tph_plan_for(entity, object_index) if object_index is not None else None

        def add(f: MetaField) -> None:
            if f.sub_type in (fc.FIELD_SUBTYPE_OBJECT, fc.FIELD_SUBTYPE_MAP) or f.name in out:
                return
            # #484: a credential is never a filter key (eq/like probing is an oracle); not on
            # the allowlist, so the existing invalid_filter_field refusal answers it. A column
            # any sibling subtype of the same table marks as a credential is one too.
            if is_credential_field(f) or f.name in hierarchy_credentials:
                return
            # A derived report field over an array or a map is not filterable.
            if entity.sub_type == OBJECT_SUBTYPE_REPORT and (
                f.sub_type == fc.FIELD_SUBTYPE_MAP or field_is_array(f)
            ):
                return
            declared = _is_filterable(f)
            request_key = not declared and not field_is_array(f) and f.name in request_keys
            if not declared and not request_key:
                return
            ops = self._ops_for_field(f)
            if request_key:
                ops = tuple(op for op in ops if op in ("eq", "in"))
            if ops:
                out[f.name] = ops

        for f in entity.fields():
            add(f)
        if plan is not None:
            for st in plan.subtypes:
                # ADR-0039 sanctioned own: TPH subtype delta — the base's
                # effective fields are added above via entity.fields(); each
                # subtype contributes ONLY its own additional fields (inherited
                # base fields must not be re-added).
                for f in st.entity.own_fields():
                    add(f)
        return out

    def _emit_constants(
        self,
        w: PyWriter,
        fields_const: str,
        ops_const: str,
        ops_by_field: dict[str, tuple[str, ...]],
    ) -> None:
        """Write the ``<ENTITY>_FILTER_FIELDS`` frozenset + ``<ENTITY>_FILTER_OPS_BY_FIELD``
        dict literal onto ``w``. Override to change the emitted data-structure shape."""
        if not ops_by_field:
            w.line(f"{fields_const}: frozenset[str] = frozenset()")
            w.blank()
            w.line(f"{ops_const}: dict[str, frozenset[str]] = {{}}")
            return
        names = group("{", [str_lit(n) for n in ops_by_field], "}")
        w.line(f"{fields_const}: frozenset[str] = ", call("frozenset", [names]))
        w.blank()
        entries = [
            [str_lit(name), ": ", call("frozenset", [group("{", [str_lit(op) for op in ops], "}")])]
            for name, ops in ops_by_field.items()
        ]
        w.line(f"{ops_const}: dict[str, frozenset[str]] = ", group("{", entries, "}"))

    def render_filter_allowlist(
        self, entity: MetaObject, object_index: dict[str, MetaObject] | None = None
    ) -> str | None:
        """Render the filter allowlist module for ``entity`` (or ``None`` to skip).

        Returns ``None`` for exactly the objects that get no router — asked of
        :func:`~metaobjects.codegen.runtime.shared_predicates.emits_router`
        rather than re-derived here, because the generated router IMPORTS this
        module and a disagreement is an ImportError at app startup, not a
        cosmetic mismatch.

        ``object_index`` (optional) lets a TPH discriminator base fold in its
        subtypes' filterable fields (see :meth:`_compute_filterable_ops`).
        """
        # ONE predicate, shared with the router generator (see `shared_predicates.emits_router`).
        # This gate previously carried its own copy of the rule, and the copy is
        # what broke twice: once for a view-source-first write-through entity, and
        # again at F22 when the router learned to serve view-only projections and
        # this module did not — the emitted router imported an allowlist nothing
        # had generated.
        #
        # The one addition: a sourceless entity (identity, no source — a record in a store
        # MetaObjects does not manage) gets no router but does get the allowlist, for the
        # list endpoint its adopter writes. Nothing generated imports it, so the lock-step
        # rule above is not at stake.
        if not emits_router(entity) and not is_sourceless_entity(entity):
            return None

        short_name = entity.name
        upper = short_name.upper()
        fields_const = f"{upper}_FILTER_FIELDS"
        ops_const = f"{upper}_FILTER_OPS_BY_FIELD"

        ops_by_field = self._compute_filterable_ops(entity, object_index)

        w = PyWriter()
        w.header(*generated_header_lines(short_name, _effective_fqn(entity)))
        w.module_doc(
            f"GENERATED — per-entity FR-009 filter allowlist for {short_name}.",
            "",
            f"{fields_const} lists the filterable field names; {ops_const}",
            "constrains the operator vocabulary for each field by its subtype.",
        )
        w.use_future()
        self._emit_constants(w, fields_const, ops_const, ops_by_field)
        plan = tph_plan_for(entity, object_index) if object_index is not None else None
        for st in plan.subtypes if plan is not None else ():
            suffix = route_rules_suffix(entity, st, object_index)
            if suffix:
                w.blank()
                self._emit_constants(
                    w, f"{fields_const}{suffix}", f"{ops_const}{suffix}",
                    self._compute_filterable_ops(entity, object_index, st.entity),
                )
        return w.to_string()

    def generate(self, ctx: GenContext) -> list[EmittedFile]:
        index = build_object_index(ctx.entities)

        def emit(entity: MetaObject, c: GenContext) -> list[EmittedFile]:
            source = self.render_filter_allowlist(entity, index)
            if source is None:
                return []
            snake = _snake_case(entity.name)
            return [
                EmittedFile(
                    path=claimed_module_path(
                        c.claims, c.config, pkg_of(entity), f"{snake}_filter_allowlist",
                        entity.resolution_key(),
                    ),
                    content=source,
                )
            ]

        return per_entity(emit)(ctx)


def render_filter_allowlist(
    entity: MetaObject, object_index: dict[str, MetaObject] | None = None
) -> str | None:
    """Module-level back-compat wrapper. Delegates to a default
    :class:`FilterAllowlistGenerator`. Subclass it to customize."""
    return FilterAllowlistGenerator().render_filter_allowlist(entity, object_index)


def filter_allowlist_generator() -> Generator:
    """Generator factory: ``object.entity`` + ``source.rdb @kind="table"`` → one
    ``<entity_snake>_filter_allowlist.py`` per writable entity.

    Returns a :class:`FilterAllowlistGenerator` (subclassable extension seam)."""
    return FilterAllowlistGenerator()
