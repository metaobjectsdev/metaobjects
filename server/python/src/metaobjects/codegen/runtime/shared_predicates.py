"""Predicates more than one generator asks, in one module no generator owns.

`metaobjects eject` copies a generator into the adopter's repo and wires it in beside the
packaged ones. A generator that imported one of these from ANOTHER generator's module
would, in an owned copy, keep calling the packaged copy of that other generator, so an
edit to the owned one would never be seen. Both predicates therefore live here.

They are emit rules, so eject hands them over with the generator. Every generator that
needs one imports it relatively, from its ``runtime`` sibling
(``from ..runtime.shared_predicates import ...``), and lists this module in its registry
entry's ``runtime``. Eject copies it to ``codegen/runtime/shared_predicates.py``, and the
same import in an owned generator (``codegen/generators/``) then resolves to that copy:
owned generators agree with each other and never read the installed one.
``tests/codegen/test_eject_independence.py`` runs both halves.

Unlike ``filter_parser`` and ``constraint_errors``, no GENERATED code imports this module:
it runs at ``gen`` time only, which is why it may import ``metaobjects``.
"""
from __future__ import annotations

import json
import math
import re
from collections.abc import Callable
from dataclasses import dataclass

from metaobjects.codegen.generators.tph_plan import is_tph_subtype, tph_subtype_binding
from metaobjects.codegen.instance_artifacts import emits_instance_artifacts, is_abstract
from metaobjects.codegen.type_map import field_is_array
from metaobjects.loader.validate_field_mutability import is_read_only_mutability
from metaobjects.meta.core.field import field_constants as fc
from metaobjects.meta.core.field.credential import is_credential_field
from metaobjects.meta.core.field.meta_field import MetaField
from metaobjects.meta.core.identity.identity_constants import (
    GENERATION_INCREMENT,
    GENERATION_UUID,
    IDENTITY_ATTR_FIELDS,
    IDENTITY_ATTR_GENERATION,
)
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.core.object.object_constants import OBJECT_SUBTYPE_ENTITY
from metaobjects.meta.core.validator import validator_constants as vc
from metaobjects.meta.meta_data import MetaData
from metaobjects.meta.persistence.db.default_expression import has_starting_value, plain_default
from metaobjects.meta.persistence.source.source_constants import (
    SOURCE_KIND_MATERIALIZED_VIEW,
    SOURCE_KIND_TABLE,
    SOURCE_KIND_VIEW,
)
from metaobjects.meta.presentation.screens.group_views import group_views
from metaobjects.meta.presentation.screens.screens_constants import GROUP_SUBTYPE_VIEWS
from metaobjects.shared.base_types import TYPE_GROUP, TYPE_VALIDATOR
from metaobjects.source_resolution import primary_rdb_source


def _parse_bool_element(raw: object) -> bool:
    text = str(raw).lower()
    if text not in ("true", "false"):
        raise ValueError(raw)
    return text == "true"


def _parse_text_element(raw: object) -> str:
    """A string, or a JSON number or boolean read as its text. null and a nested value are
    refused."""
    if isinstance(raw, str):
        return raw
    if isinstance(raw, bool | int | float):
        return json.dumps(raw)
    raise ValueError(raw)


def _parse_int_element(raw: object) -> int:
    return int(str(raw))


def _parse_float_element(raw: object) -> float:
    """float() also reads ``nan`` and ``inf``, whose repr is not Python source."""
    value = float(str(raw))
    if not math.isfinite(value):
        raise ValueError(raw)
    return value


# How an array @default's non-empty elements read in Python, per element subtype. A subtype
# with no entry has no Python spelling here, so its array default stays with the database.
_ARRAY_ELEMENT_PARSERS: dict[str, Callable[[object], object]] = {
    fc.FIELD_SUBTYPE_STRING: _parse_text_element,
    fc.FIELD_SUBTYPE_INT: _parse_int_element,
    fc.FIELD_SUBTYPE_LONG: _parse_int_element,
    fc.FIELD_SUBTYPE_DOUBLE: _parse_float_element,
    fc.FIELD_SUBTYPE_FLOAT: _parse_float_element,
    fc.FIELD_SUBTYPE_BOOLEAN: _parse_bool_element,
}


def array_default(field: MetaField) -> list[object] | None:
    """The list an array field's ``@default`` spells, or None when it is not one this can
    read. The metadata value is a string — ``{}``, ``[]``, ``{a,b}`` or ``["a","b"]`` — or a
    native list (``default: [a, b]`` in YAML, which the loader keeps as written). The four
    string shapes the TS column-mapper's parseArrayDefault accepts are read here, with the
    same refusals: a quote or nested brace in the Postgres form is an escaping shape neither
    port models. A native list goes through the same element parsers."""
    raw = field.attrs().get(fc.FIELD_ATTR_DEFAULT)
    elements: list[object]
    if isinstance(raw, list):
        elements = raw
    elif not isinstance(raw, str):
        return None
    elif (text := raw.strip()).startswith("[") and text.endswith("]"):
        try:
            elements = json.loads(text)
        except ValueError:
            return None
        if not isinstance(elements, list):
            return None
    elif text.startswith("{") and text.endswith("}"):
        inner = text[1:-1].strip()
        if re.search(r'["{}]', inner):
            return None
        elements = [p.strip() for p in inner.split(",")] if inner else []
    else:
        return None
    if not elements:
        return []
    parse = _ARRAY_ELEMENT_PARSERS.get(field.sub_type)
    if parse is None:
        return None
    try:
        return [parse(e) for e in elements]
    except ValueError:
        return None


def has_literal_default(field: MetaField) -> bool:
    """True iff the read model gives *field* a Python default: a plain ``@default``, not one
    the database works out (nor an array default Python cannot spell). Such a field is
    annotated ``T`` (not ``T | None``) with that default, so code that builds the model
    without a value for it must OMIT the keyword rather than pass ``None`` — the extractor's
    mapper relies on exactly this."""
    if plain_default(field) is None:
        return False
    return not field_is_array(field) or array_default(field) is not None


# F22 — the read-only source kinds that still get a REST surface. A view (and a
# materialized view) is a collection of rows addressable by the identity the
# projection inherits, which is exactly the shape a collection-and-item REST
# resource needs. `storedProc` / `tableFunction` are invocations, not collections:
# they have no such shape and stay skipped, as they are for the writable router.
READ_ONLY_ROUTED_KINDS = frozenset({SOURCE_KIND_VIEW, SOURCE_KIND_MATERIALIZED_VIEW})


def emits_router(entity: MetaObject) -> bool:
    """Whether this object gets a generated router — writable CRUD or read-only.

    THE single source of truth for the router emit set, exported so
    ``filter_allowlist_generator`` can gate on the same answer instead of a
    second copy of the rule. The generated router does ``from
    .<snake>_filter_allowlist import ...``, so an allowlist emitted for a
    different set than the routers is not a cosmetic mismatch — the module is
    missing at import and the app fails to start. That failure mode is already
    recorded in this codebase for the write-through case; keeping two copies of
    the predicate is what let it happen, so there is now one.
    """
    if not emits_instance_artifacts(entity):
        return False
    src = primary_rdb_source(entity)
    if src is None:
        return False
    kind = src.effective_kind()
    return (
        entity.is_write_through()
        or kind == SOURCE_KIND_TABLE
        or kind in READ_ONLY_ROUTED_KINDS
    )


def is_read_only_routed(entity: MetaObject) -> bool:
    """Whether the router generator chooses the READ-ONLY router for this object (a view /
    materialized-view source that is not write-through): GET list, GET by id when it has an
    item route, and the 405 refusals, with no write surface.

    THE predicate behind that choice, shared with the API-docs generator so a page can never
    present write verbs for an object whose router refuses them."""
    if not emits_router(entity) or entity.is_write_through():
        return False
    src = primary_rdb_source(entity)
    return src is not None and src.effective_kind() in READ_ONLY_ROUTED_KINDS


def emits_writable_router(entity: MetaObject) -> bool:
    """Whether the router generator emits the full CRUD router for this object: it gets a
    router, that router is not the read-only one, and it is not a table-per-hierarchy subtype
    (a subtype is folded into its base's single table, so its CRUD lives under the base).

    THE predicate behind that choice, shared with the API-docs generator so a page can never
    document write routes for an object the router does not give them."""
    return (
        emits_router(entity)
        and not is_read_only_routed(entity)
        and not is_tph_subtype(entity)
    )


#: The generated package's copy of the ``field.duration`` codec (``codegen/runtime/duration_wire.py``,
#: emitted by the entity tier beside any model with a duration). The models import their
#: validator and serializer from it, and a router its response formatter.
DURATION_WIRE_MODULE = "_duration_wire"


def has_duration_field(objects: list[MetaObject]) -> bool:
    """True when any of *objects* has a ``field.duration`` (ADR-0039 resolving)."""
    return any(f.sub_type == fc.FIELD_SUBTYPE_DURATION for o in objects for f in o.fields())


@dataclass(frozen=True)
class WriteGroupResolution:
    """Resolved ``create`` or ``update`` view group for an entity (ADR-0075)."""

    explicit: bool
    allowed_fields: frozenset[str] | None
    view_validators_by_field: dict[str, tuple[MetaData, ...]]


_EMPTY_WRITE_GROUP = WriteGroupResolution(
    explicit=False, allowed_fields=None, view_validators_by_field={}
)


def _has_explicit_group(entity: MetaObject, verb: str) -> bool:
    return any(
        c.type == TYPE_GROUP and c.sub_type == GROUP_SUBTYPE_VIEWS and c.name == verb
        for c in entity.children()
    )


def resolve_write_group(entity: MetaObject, verb: str) -> WriteGroupResolution:
    """Resolve the reserved ``create`` or ``update`` view group for *entity* (ADR-0075).

    Only writable ``object.entity`` declarations participate; value objects, projections and
    reports return an empty resolution. When a field appears more than once in the group, its
    first entry supplies any view-level validators.
    """
    if entity.sub_type != OBJECT_SUBTYPE_ENTITY or is_read_only_routed(entity):
        return _EMPTY_WRITE_GROUP
    explicit = _has_explicit_group(entity, verb)
    entries = group_views(entity, verb)
    allowed: set[str] | None = set() if explicit else None
    seen: set[str] = set()
    view_vals: dict[str, tuple[MetaData, ...]] = {}
    for entry in entries:
        if entry.field is None:
            continue
        name = entry.field.name
        if allowed is not None:
            allowed.add(name)
        if name in seen:
            continue
        seen.add(name)
        if entry.view is not None:
            vals = tuple(c for c in entry.view.children() if c.type == TYPE_VALIDATOR)
            if vals:
                view_vals[name] = vals
    return WriteGroupResolution(
        explicit=explicit,
        allowed_fields=frozenset(allowed) if allowed is not None else None,
        view_validators_by_field=view_vals,
    )


def _pk_field_names(entity: MetaObject) -> list[str]:
    primary = entity.primary_identity()
    if primary is None:
        return []
    fields = primary.get_meta_attr(IDENTITY_ATTR_FIELDS)
    if isinstance(fields, (list, tuple)):
        return [str(f) for f in fields]
    if isinstance(fields, str) and fields:
        return [s.strip() for s in fields.split(",") if s.strip()]
    return []


def _auto_gen_pk_names(entity: MetaObject) -> set[str]:
    primary = entity.primary_identity()
    if primary is None:
        return set()
    gen = primary.get_meta_attr(IDENTITY_ATTR_GENERATION)
    if gen not in (GENERATION_INCREMENT, GENERATION_UUID):
        return set()
    return set(_pk_field_names(entity))


def _is_field_required_on_model(field: MetaField) -> bool:
    if field.attrs().get(fc.FIELD_ATTR_REQUIRED) is True:
        return True
    return any(
        c.type == TYPE_VALIDATOR and c.sub_type == vc.VALIDATOR_SUBTYPE_REQUIRED
        for c in field.children()
    )


def check_create_group_required_fields(
    entity: MetaObject, create_group: WriteGroupResolution
) -> None:
    """Refuse an explicit ``create`` group on a concrete entity that omits a required
    caller-supplied field with no default or generated value (ADR-0075 §5.2)."""
    if not create_group.explicit or create_group.allowed_fields is None:
        return
    if entity.sub_type != OBJECT_SUBTYPE_ENTITY or is_abstract(entity) or is_read_only_routed(entity):
        return
    auto_gen_pk = _auto_gen_pk_names(entity)
    assigned_pk = {n for n in _pk_field_names(entity) if n not in auto_gen_pk}
    binding = tph_subtype_binding(entity)
    disc_field = binding[0] if binding is not None else None
    for f in entity.fields():
        if f.name in create_group.allowed_fields:
            continue
        if f.name in auto_gen_pk:
            continue
        if is_read_only_mutability(f) or f.is_derived():
            continue
        if disc_field is not None and f.name == disc_field:
            continue
        auto_set = f.attrs().get(fc.FIELD_ATTR_AUTO_SET)
        if auto_set in (fc.AUTO_SET_ON_CREATE, fc.AUTO_SET_ON_UPDATE):
            continue
        if f.get_meta_attr(fc.FIELD_ATTR_FORM_EXCLUDE) is True or is_credential_field(f):
            continue
        if has_starting_value(f):
            continue
        if _is_field_required_on_model(f) or f.name in assigned_pk:
            raise ValueError(
                f'Entity "{entity.name}" omits required field "{f.name}" from its "create" group '
                "with no default or generated value."
            )
