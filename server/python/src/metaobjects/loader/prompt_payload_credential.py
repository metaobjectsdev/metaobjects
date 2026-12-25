"""ERR_PROMPT_PAYLOAD_CREDENTIAL: a ``template.prompt``'s payload may not reach a credential field.

A port of the TypeScript reference ``loader/prompt-payload-credential.ts``. A prompt sends its
payload to an LLM, so a credential anywhere in the payload is a credential sent out. The reach is
typed links only, never a name or the prompt text:

- the payload's effective fields (inherited ones too);
- the objects a ``field.object`` / ``field.map`` holds, at any depth;
- the field a value is COPIED from: ``origin.passthrough @from``, ``origin.first @of``, and
  ``origin.aggregate`` ``min`` / ``max`` / ``collect`` (and ``sum`` of a currency). A whole object is
  copied member by member, by name.

``origin.computed`` and ``origin.function`` are not followed: ``isNotNull(passwordHash)`` is a fact
about a secret, not the secret. Nor is an ``avg``, a ``count`` or another ``sum``.
"""
from __future__ import annotations

from typing import NamedTuple

from ..meta.core.field.credential import is_credential_field, is_secret_field
from ..meta.core.field.field_constants import (
    FIELD_ATTR_OBJECT_REF,
    FIELD_SUBTYPE_CURRENCY,
    FIELD_SUBTYPE_MAP,
    FIELD_SUBTYPE_OBJECT,
)
from ..meta.core.field.flattened_member import resolve_flattened_member
from ..meta.core.object.object_constants import OBJECT_SUBTYPE_VALUE
from ..meta.core.reporting.reporting_constants import AGG_MAX, AGG_MIN, AGG_SUM
from ..meta.meta_data import MetaData
from ..meta.persistence.origin.origin_constants import (
    AGG_COLLECT,
    ORIGIN_ATTR_AGG,
    ORIGIN_ATTR_FROM,
    ORIGIN_ATTR_OF,
    ORIGIN_SUBTYPE_AGGREGATE,
    ORIGIN_SUBTYPE_FIRST,
    ORIGIN_SUBTYPE_PASSTHROUGH,
)
from ..naming_refs import ref_target, split_child_tail
from ..shared.base_types import TYPE_FIELD, TYPE_ORIGIN


class _FieldOn(NamedTuple):
    """A field as one object has it; ``embedding`` when it is a member of a flattened value object."""

    owner: MetaData
    field: MetaData
    embedding: MetaData | None = None


def credentials_reached_by(payload: MetaData, root: MetaData) -> list[tuple[str, str]]:
    """The credentials *payload* reaches, in declaration order, each payload path once: the path
    that carries it, and the ``Object.field`` it is."""
    reached: dict[str, str] = {}
    seen: set[tuple[int, int | None]] = set()

    def walk(owner: MetaData, copied: MetaData | None, prefix: str) -> None:
        """Walk *owner*'s fields; *copied* is the object its members are copied from by name."""
        key = (id(owner), None if copied is None else id(copied))
        if key in seen:
            return
        seen.add(key)
        for field in _fields_of(owner):
            path = prefix + field.name
            starts = [_FieldOn(owner, field)]
            if copied is not None and (source := _field_named(copied, field.name)) is not None:
                starts.append(_FieldOn(copied, source))
            sources = _value_sources(starts)
            credential = next((n for n in map(_credential_name, sources) if n is not None), None)
            if credential is not None:
                reached.setdefault(path, credential)
                continue
            nested = _held_object(field)
            if nested is None:
                continue
            walk(nested, None, f"{path}.")
            for at in sources:
                for held in (_held_object(at.field), *_collected_objects(at.field, root)):
                    if held is not None and held is not nested:
                        walk(nested, held, f"{path}.")

    walk(payload, None, "")
    return list(reached.items())


def _credential_name(at: _FieldOn) -> str | None:
    """``Object.field`` when the field is a credential where it sits, else ``None``."""
    # A flattened value object's members are columns of the owning row, so its mark covers them.
    if at.embedding is not None and is_credential_field(at.embedding):  # type: ignore[arg-type]
        return f"{at.owner.name}.{at.embedding.name}"
    marked = (
        _is_value_member_credential if at.owner.sub_type == OBJECT_SUBTYPE_VALUE else is_credential_field
    )
    return f"{at.owner.name}.{at.field.name}" if marked(at.field) else None  # type: ignore[arg-type]


def _is_value_member_credential(field: MetaData) -> bool:
    """``view.password`` on a value object's member only masks a form input
    (WARN_CREDENTIAL_BY_VIEW says so); ``@secret`` marks it, and so does a credential it
    ``extends`` from outside a value object."""
    if is_secret_field(field):
        return True
    at: MetaData | None = field
    seen: set[int] = set()
    while at is not None and id(at) not in seen:
        seen.add(id(at))
        parent = at.parent
        outside = parent is None or parent.sub_type != OBJECT_SUBTYPE_VALUE
        if outside and is_credential_field(at):  # type: ignore[arg-type]
            return True
        at = at.super_data
    return False


def _value_sources(starts: list[_FieldOn]) -> list[_FieldOn]:
    """*starts*, then every field their values are copied from, however many origins away."""
    out = list(starts)
    # ``out`` grows while it is walked; a field already in it is not added again, so a cycle ends.
    for at in out:
        for origin in _origins_of(at.field):
            source = _copied_field(origin)
            if source is not None and not any(o.field is source.field and o.owner is source.owner for o in out):
                out.append(source)
    return out


def _copied_field(origin: MetaData) -> _FieldOn | None:
    """The field an origin copies its value from, or ``None`` when it derives a new value."""
    if origin.sub_type == ORIGIN_SUBTYPE_PASSTHROUGH:
        return _field_at(origin, ORIGIN_ATTR_FROM)
    if origin.sub_type == ORIGIN_SUBTYPE_FIRST:
        return _field_at(origin, ORIGIN_ATTR_OF)
    if origin.sub_type != ORIGIN_SUBTYPE_AGGREGATE:
        return None
    agg = origin.get_meta_attr(ORIGIN_ATTR_AGG)
    source = _field_at(origin, ORIGIN_ATTR_OF)
    if agg in (AGG_MIN, AGG_MAX, AGG_COLLECT):
        return source
    is_money = source is not None and source.field.sub_type == FIELD_SUBTYPE_CURRENCY
    return source if agg == AGG_SUM and is_money else None


def _field_at(origin: MetaData, attr_name: str) -> _FieldOn | None:
    """The ``Entity.field`` an origin attribute names, or ``None`` when it does not resolve
    (the origin pass reports that)."""
    ref = origin.get_meta_attr(attr_name)
    owner = ref_target(origin, attr_name)
    if not isinstance(ref, str) or owner is None:
        return None
    path = split_child_tail(ref)[1][1:]
    field = _field_named(owner, path)
    if field is not None:
        return _FieldOn(owner, field)
    flattened = resolve_flattened_member(owner, path)
    return None if flattened is None else _FieldOn(owner, flattened.member, flattened.embedding)


def _collected_objects(field: MetaData, root: MetaData) -> list[MetaData]:
    """The entity whose rows a whole-object ``collect`` (no ``@of``) copies into the field's value object."""
    from .validation_passes import origin_filter_entity  # it imports this module

    return [
        rows
        for origin in _origins_of(field)
        if origin.sub_type == ORIGIN_SUBTYPE_AGGREGATE
        and origin.get_meta_attr(ORIGIN_ATTR_AGG) == AGG_COLLECT
        and origin.get_meta_attr(ORIGIN_ATTR_OF) is None
        and (rows := origin_filter_entity(origin, root)) is not None
    ]


def _held_object(field: MetaData) -> MetaData | None:
    """The object a ``field.object`` / ``field.map`` holds."""
    if field.sub_type not in (FIELD_SUBTYPE_OBJECT, FIELD_SUBTYPE_MAP):
        return None
    return ref_target(field, FIELD_ATTR_OBJECT_REF)


# ADR-0039: resolving throughout. A payload field that ``extends`` a derived field takes its origin.
def _origins_of(field: MetaData) -> list[MetaData]:
    return [c for c in field.children() if c.type == TYPE_ORIGIN]


def _fields_of(obj: MetaData) -> list[MetaData]:
    return [c for c in obj.children() if c.type == TYPE_FIELD]


def _field_named(obj: MetaData, name: str) -> MetaData | None:
    return next((f for f in _fields_of(obj) if f.name == name), None)
