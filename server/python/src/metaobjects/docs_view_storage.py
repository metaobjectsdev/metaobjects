"""The docs view's ``storage`` section: the tables and views the model declares, named by the
port's own naming helpers (``docs/features/docs-view.md``, "storage").

The Python port of TypeScript's ``storage.ts`` (``@metaobjectsdev/metadata``), held to the
same bytes by ``fixtures/explorer-conformance/``. MODEL-ONLY: a table per concrete object
whose primary source is a writable, managed table (abstract bases, sourceless values and
``@unmanaged`` tables have none; a TPH subtype shares its base's table and adds its own
columns after the base's, nullable), a view per object whose primary source is a view. The
physical facts (SQL type, default, indexes, checks, constraint names, referential actions)
are ``None`` here and ``physical`` is false: only the TypeScript run fills them.
"""
from __future__ import annotations

from typing import Any, Callable

from .codegen.model_walk import is_required
from .documentation.doc_constants import DOC_ATTR_DESCRIPTION
from .meta.core.field import field_constants as fc
from .meta.core.field.meta_field import MetaField
from .meta.core.identity.identity_constants import (
    GENERATION_INCREMENT,
    GENERATION_UUID,
    IDENTITY_ATTR_FIELDS,
    IDENTITY_ATTR_GENERATION,
    IDENTITY_REFERENCE_ATTR_ENFORCE,
    IDENTITY_REFERENCE_ATTR_REFERENCES,
    IDENTITY_SUBTYPE_REFERENCE,
)
from .meta.core.object.meta_object import MetaObject
from .meta.core.object.object_constants import OBJECT_ATTR_DISCRIMINATOR, OBJECT_ATTR_DISCRIMINATOR_VALUE
from .meta.meta_data import MetaData
from .meta.persistence.source.meta_source import MetaSource
from .naming import (
    apply_column_naming_strategy,
    naming_rules_of,
    resolve_column_name,
    resolve_flattened_column_name,
)
from .naming_refs import ref_target, split_child_tail
from .shared.base_types import TYPE_IDENTITY
from .shared_table import shared_table_base
from .source_resolution import primary_rdb_source

Json = dict[str, Any]

_SOURCE_KIND_VIEW = "view"


def _cu(s: str) -> bytes:
    return s.encode("utf-16-be")


def _description(node: MetaData) -> str:
    v = node.get_meta_attr(DOC_ATTR_DESCRIPTION)
    return v if isinstance(v, str) else ""


def _schema_of(source: MetaSource) -> str:
    v = source.schema()
    return v if isinstance(v, str) else ""


def _is_abstract(obj: MetaObject) -> bool:
    return obj.is_abstract is True


def _discriminator_base(entity: MetaData) -> MetaData | None:
    """The ``@discriminator``-bearing ANCESTOR of *entity*, or ``None``."""
    ancestor = entity.super_data
    while ancestor is not None:
        # ADR-0039 sanctioned own: an explicit super-resolution walk reads each ancestor's own attr.
        if ancestor.attr(OBJECT_ATTR_DISCRIMINATOR) is not None:
            return ancestor
        ancestor = ancestor.super_data
    return None


def _is_tph_subtype(entity: MetaData) -> bool:
    return (
        entity.get_meta_attr(OBJECT_ATTR_DISCRIMINATOR_VALUE) is not None
        and _discriminator_base(entity) is not None
    )


def _tph_concrete_subtypes(base: MetaObject, objects: list[MetaObject]) -> list[MetaObject]:
    if base.get_meta_attr(OBJECT_ATTR_DISCRIMINATOR) is None:
        return []
    return [
        o
        for o in objects
        if not _is_abstract(o)
        and o.get_meta_attr(OBJECT_ATTR_DISCRIMINATOR_VALUE) is not None
        and _discriminator_base(o) is base
    ]


def _identity_fields(identity: MetaData) -> list[str]:
    v = identity.get_meta_attr(IDENTITY_ATTR_FIELDS)
    if isinstance(v, str):
        return [s.strip() for s in v.split(",") if s.strip()]
    return [str(x) for x in v] if isinstance(v, (list, tuple)) else []


def _column_of(obj: MetaObject, name: str) -> str:
    f = obj.find_field(name)
    return resolve_column_name(f) if f is not None else apply_column_naming_strategy(name, naming_rules_of(obj).columns)


def _is_flattened(field: MetaField) -> bool:
    return (
        field.sub_type == fc.FIELD_SUBTYPE_OBJECT
        and field.get_meta_attr(fc.FIELD_ATTR_STORAGE) == fc.STORAGE_FLATTENED
    )


def _raw_column(field: MetaData, is_pk: bool, generation: str, name: str) -> Json:
    return {
        "name": name,
        "nullable": not is_pk and not is_required(field),
        "identity": generation if is_pk and generation in (GENERATION_INCREMENT, GENERATION_UUID) else "",
        "description": _description(field),
    }


def _field_columns(field: MetaField, is_pk: bool, generation: str) -> list[Json]:
    if _is_flattened(field):
        target = ref_target(field, fc.FIELD_ATTR_OBJECT_REF)
        if not isinstance(target, MetaObject):
            return []
        return [
            _raw_column(nested, False, "", resolve_flattened_column_name(field, nested))
            for nested in target.fields()
        ]
    return [_raw_column(field, is_pk, generation, resolve_column_name(field))]


def _target_columns(ref: MetaData, target: MetaObject) -> list[str]:
    """The referenced key's columns: an explicit dotted tail on ``@references``, else the
    target's primary identity (its first field), else ``id``."""
    raw = ref.get_meta_attr(IDENTITY_REFERENCE_ATTR_REFERENCES)
    tail = split_child_tail(raw)[1] if isinstance(raw, str) else ""
    names = [s.strip() for s in tail.lstrip(".").split(",") if s.strip()]
    if not names:
        identity = target.primary_identity()
        pk = _identity_fields(identity) if identity is not None else []
        names = [pk[0] if pk else "id"]
    return [_column_of(target, n) for n in names]


def _is_ref(c: MetaData) -> bool:
    return c.type == TYPE_IDENTITY and c.sub_type == IDENTITY_SUBTYPE_REFERENCE


def _foreign_keys(entity: MetaObject, objects: list[MetaObject], table_of: dict[int, str]) -> list[Json]:
    refs: list[tuple[MetaObject, MetaData]] = [(entity, c) for c in entity.children() if _is_ref(c)]
    if entity.get_meta_attr(OBJECT_ATTR_DISCRIMINATOR) is not None:
        base_names = {r.name for _h, r in refs}
        for sub in _tph_concrete_subtypes(entity, objects):
            for c in sub.children():
                if _is_ref(c) and c.name not in base_names:
                    refs.append((sub, c))
    fks: list[Json] = []
    for holder, ref in refs:
        if ref.get_meta_attr(IDENTITY_REFERENCE_ATTR_ENFORCE) is False:
            continue  # a logical-only reference is no constraint
        target = ref_target(ref, IDENTITY_REFERENCE_ATTR_REFERENCES)
        if not isinstance(target, MetaObject):
            continue
        ref_table = table_of.get(id(target))
        if not ref_table:
            continue
        names = _identity_fields(ref)
        if not names:
            continue
        fk: Json = {
            "columns": [_column_of(holder, n) for n in names],
            "refTable": ref_table,
            "refColumns": _target_columns(ref, target),
            "name": None,
            "onDelete": None,
            "onUpdate": None,
        }
        if fk not in fks:  # two subtypes may declare the same column: one constraint
            fks.append(fk)
    return fks


def _key(name: str, schema: str) -> str:
    return name if schema == "" else f"{schema}.{name}"


def build_storage(
    root: MetaData,
    node: Callable[[MetaData], Json],
    member: Callable[[MetaData, MetaData], Json | None],
) -> Json:
    """The storage section of the docs view for the top-level nodes of *root*, in declaration
    order. *node* is a top-level node's link; *member* the link to a field as a member of its
    top-level owner (its own row of an inherited one), or ``None``."""
    objects = [c for c in root.children() if isinstance(c, MetaObject)]

    # Pass 1: which objects own a table, and which are only a foreign-key target.
    entities: list[tuple[MetaObject, MetaSource]] = []
    target_only: list[tuple[MetaObject, MetaSource]] = []
    sharers: list[tuple[MetaObject, MetaData]] = []
    for obj in objects:
        base = _discriminator_base(obj)
        if base is not None and (_is_abstract(obj) or _is_tph_subtype(obj)):
            sharers.append((obj, base))
            continue
        if _is_abstract(obj):
            continue
        if not any(isinstance(c, MetaSource) and c.is_writable() for c in obj.children()):
            continue
        table_owner = shared_table_base(obj)
        if table_owner is not None:
            sharers.append((obj, table_owner))
            continue
        source = primary_rdb_source(obj)
        if source is None:
            continue
        # ADR-0039 sanctioned own: @unmanaged is read off the object's OWN writable source.
        own = next((c for c in obj.own_children() if isinstance(c, MetaSource) and c.is_writable()), None)
        if own is not None and own.is_unmanaged():
            target_only.append((obj, source))
            continue
        entities.append((obj, source))
    table_of: dict[int, str] = {id(o): s.physical_name() for o, s in [*entities, *target_only]}
    for m, base in sharers:
        name = table_of.get(id(base))
        if name is not None and id(m) not in table_of:
            table_of[id(m)] = name

    # Every object at each storage key, in declaration order: the column -> declaring field map
    # (first writer wins on a shared table) and the objects a page lists.
    at_key: dict[str, list[MetaObject]] = {}
    for obj in objects:
        source = primary_rdb_source(obj)
        if source is None:
            continue
        at_key.setdefault(_key(source.physical_name(), _schema_of(source)), []).append(obj)

    def field_of(k: str) -> dict[str, tuple[MetaObject, MetaField]]:
        mapping: dict[str, tuple[MetaObject, MetaField]] = {}
        for obj in at_key.get(k, []):
            for field in obj.fields():
                column = resolve_column_name(field)
                if column not in mapping:
                    mapping[column] = (obj, field)
        return mapping

    def objects_at(k: str) -> list[Json]:
        return [node(o) for o in at_key.get(k, []) if not _is_abstract(o)]

    tables: list[Json] = []
    keys: set[str] = set()
    for entity, source in entities:
        identity = entity.primary_identity()
        pk_names = _identity_fields(identity) if identity is not None else []
        gen = identity.get_meta_attr(IDENTITY_ATTR_GENERATION) if identity is not None else None
        generation = gen if isinstance(gen, str) else ""
        raw: list[Json] = []
        for field in entity.fields():
            if field.is_derived():
                continue
            is_pk = field.name in pk_names
            raw.extend(_field_columns(field, is_pk, generation if is_pk else ""))
        if entity.get_meta_attr(OBJECT_ATTR_DISCRIMINATOR) is not None:
            existing = {c["name"] for c in raw}
            base_fields = {f.name for f in entity.fields()}
            for sub in _tph_concrete_subtypes(entity, objects):
                for field in sub.fields():
                    if field.name in base_fields or field.is_derived():
                        continue
                    col = _raw_column(field, False, "", resolve_column_name(field))
                    if col["name"] in existing:
                        continue
                    col["nullable"] = True  # a row of any other subtype stores NULL here
                    raw.append(col)
                    existing.add(col["name"])
        schema = _schema_of(source)
        k = _key(source.physical_name(), schema)
        mapping = field_of(k)
        columns: list[Json] = []
        for c in raw:
            m = mapping.get(c["name"])
            columns.append({
                "name": c["name"],
                "field": None if m is None else member(m[0], m[1]),
                "nullable": c["nullable"],
                "identity": c["identity"],
                "description": c["description"],
                "sqlType": None,
                "default": None,
            })
        tables.append({
            "name": source.physical_name(),
            "schema": schema,
            "declaredBy": node(entity),
            "objects": objects_at(k),
            "description": _description(entity),
            "primaryKey": [_column_of(entity, n) for n in pk_names],
            "columns": columns,
            "foreignKeys": _foreign_keys(entity, objects, table_of),
            "indexes": None,
            "checks": None,
        })
        keys.add(k)

    views: list[Json] = []
    for obj in objects:
        if _is_abstract(obj):
            continue
        source = primary_rdb_source(obj)
        if source is None or source.effective_kind() != _SOURCE_KIND_VIEW:
            continue
        schema = _schema_of(source)
        k = _key(source.physical_name(), schema)
        if k in keys:
            continue
        keys.add(k)
        views.append({
            "name": source.physical_name(),
            "schema": schema,
            "declaredBy": node(obj),
            "objects": objects_at(k),
            "columns": [{"name": name, "field": member(m[0], m[1])} for name, m in field_of(k).items()],
        })

    tables.sort(key=lambda t: _cu(t["name"]))
    views.sort(key=lambda v: _cu(v["name"]))
    return {"physical": False, "dialect": "", "tables": tables, "views": views}
