"""Tests for the FR-009 FilterAllowlist generator.

One ``<entity_snake>_filter_allowlist.py`` per writable entity
(``source.rdb @kind="table"``); emits a per-entity
``<ENTITY>_FILTER_FIELDS`` frozenset + ``<ENTITY>_FILTER_OPS_BY_FIELD``
dict, gated by the cross-port operator/subtype matrix.

Mirror of ``SpringFilterAllowlistGenerator`` (Java) +
``KotlinFilterAllowlistGenerator`` (Kotlin).
"""
from pathlib import Path

import metaobjects.core_types  # noqa: F401  — side-effect: registers attr classes

from metaobjects.codegen.generators.filter_allowlist_generator import (
    render_filter_allowlist,
)
from metaobjects.codegen.generators.router_generator import render_router
from metaobjects.meta.core.field import field_constants as fc
from metaobjects.meta.core.field.meta_field import MetaField
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.persistence.source.meta_source import MetaSource
from metaobjects.meta.persistence.source.source_constants import (
    SOURCE_ATTR_KIND,
    SOURCE_KIND_VIEW,
    SOURCE_SUBTYPE_RDB,
)
from metaobjects.shared.base_types import TYPE_FIELD, TYPE_OBJECT, TYPE_SOURCE


def _entity(
    name: str,
    fields: list[MetaField],
    *,
    source_kind: str | None = "table",
    package: str | None = None,
) -> MetaObject:
    o = MetaObject(TYPE_OBJECT, "entity", name)
    o.package = package
    if source_kind is not None:
        src = MetaSource(TYPE_SOURCE, SOURCE_SUBTYPE_RDB, "")
        if source_kind != "table":
            src.set_attr(SOURCE_ATTR_KIND, source_kind, sub_type="string")
        o.add_child(src)
    for f in fields:
        o.add_child(f)
    return o


def _f(name: str, sub: str, *, filterable: bool = False) -> MetaField:
    f = MetaField(TYPE_FIELD, sub, name)
    if filterable:
        f.set_attr(fc.FIELD_ATTR_FILTERABLE, True)
    return f


def test_empty_allowlist_when_no_filterable_fields() -> None:
    """Entities without any ``@filterable: true`` field still get a file emitted
    so the router can unconditionally delegate. The constants are empty
    frozenset / empty dict."""
    entity = _entity(
        "Author",
        [
            _f("id", fc.FIELD_SUBTYPE_INT),
            _f("name", fc.FIELD_SUBTYPE_STRING),
        ],
        package="acme::blog",
    )
    out = render_filter_allowlist(entity)
    assert out is not None
    # Empty frozenset literal — `frozenset()` not `frozenset({})` (the latter
    # is invalid Python with `{}` parsing as an empty dict).
    assert "AUTHOR_FILTER_FIELDS: frozenset[str] = frozenset()" in out
    # Empty dict literal for the per-field op map.
    assert "AUTHOR_FILTER_OPS_BY_FIELD: dict[str, frozenset[str]] = {}" in out
    # No field names leak into the file.
    assert '"name"' not in out
    assert '"id"' not in out


def test_per_subtype_operator_gating() -> None:
    """Each subtype gets its FR-009-spec'd operator vocabulary. Verifies the
    cross-port matrix:

    * string  → eq, ne, in, like, isNull
    * int / timestamp / currency → eq, ne, gt, gte, lt, lte, in, isNull
    * boolean → eq, isNull
    """
    entity = _entity(
        "Mixed",
        [
            _f("name", fc.FIELD_SUBTYPE_STRING, filterable=True),
            _f("createdAt", fc.FIELD_SUBTYPE_TIMESTAMP, filterable=True),
            _f("active", fc.FIELD_SUBTYPE_BOOLEAN, filterable=True),
            _f("price", fc.FIELD_SUBTYPE_CURRENCY, filterable=True),
            _f("ref", fc.FIELD_SUBTYPE_UUID, filterable=True),
            _f("notFilterable", fc.FIELD_SUBTYPE_STRING),  # no @filterable
        ],
        package="acme::shop",
    )
    out = render_filter_allowlist(entity)
    assert out is not None

    # FIELDS contains every filterable field, skips the un-flagged one.
    assert '"name"' in out
    assert '"createdAt"' in out
    assert '"active"' in out
    assert '"price"' in out
    assert '"ref"' in out
    assert '"notFilterable"' not in out

    # Per-subtype operator gating — exact set, in spec order.
    assert (
        '"name": frozenset({"eq", "ne", "in", "like", "isNull"})'
        in out
    )
    assert (
        '"createdAt": frozenset({"eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"})'
        in out
    )
    assert '"active": frozenset({"eq", "isNull"})' in out
    assert (
        '"price": frozenset({"eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull"})'
        in out
    )
    # uuid — identity-comparison only, no like, no ordering.
    assert '"ref": frozenset({"eq", "ne", "in", "isNull"})' in out


def test_view_kind_gets_an_allowlist_in_lock_step_with_the_router() -> None:
    """The invariant this test has always asserted — the allowlist is emitted for
    exactly the objects the router is emitted for, so the router never imports a
    module nothing generated — now holds in the OTHER direction for a view.

    It used to read ``assert render_filter_allowlist(view) is None``, which was
    correct while a view got no router. F22 gave a view-only object a read-only
    router, and that router imports this allowlist; leaving this returning None
    would have been the exact ImportError-at-startup the lock-step exists to
    prevent. Both sides now ask the ONE predicate (``emits_router``), so the
    assertion is written as lock-step rather than as a second copy of the rule.
    """
    view = _entity(
        "AuthorView",
        [_f("name", fc.FIELD_SUBTYPE_STRING, filterable=True)],
        source_kind=SOURCE_KIND_VIEW,
        package="acme::blog",
    )
    assert (render_filter_allowlist(view) is None) == (render_router(view) is None)
    assert render_filter_allowlist(view) is not None


def test_stored_proc_gets_no_allowlist_in_lock_step_with_the_router() -> None:
    """The other side of the same invariant: a storedProc gets no router, so it
    gets no allowlist either. F22 widened the routed set to views and
    materialized views only."""
    proc = _entity(
        "RunReport",
        [_f("name", fc.FIELD_SUBTYPE_STRING, filterable=True)],
        source_kind="storedProc",
        package="acme::blog",
    )
    assert (render_filter_allowlist(proc) is None) == (render_router(proc) is None)
    assert render_filter_allowlist(proc) is None


def test_object_fields_skipped() -> None:
    """``field.object`` has no SQL column surface — even with ``@filterable:
    true`` it must not appear in the allowlist."""
    entity = _entity(
        "WithObject",
        [
            _f("name", fc.FIELD_SUBTYPE_STRING, filterable=True),
            _f("nested", fc.FIELD_SUBTYPE_OBJECT, filterable=True),
        ],
        package="acme::blog",
    )
    out = render_filter_allowlist(entity)
    assert out is not None
    assert '"name"' in out
    assert '"nested"' not in out


def test_unmarked_primary_key_and_to_many_back_reference_get_eq_and_in_only(tmp_path: Path) -> None:
    """Entities get eq and in on their single-field PK and to-many back-references without
    @filterable; ordinary references, credentials and projections stay refused."""
    import json
    from metaobjects import MetaDataLoader
    from metaobjects.codegen.runtime.m2m_codegen import build_object_index

    model = {
        "metadata.root": {
            "package": "acme::keys",
            "children": [
                {
                    "object.entity": {
                        "name": "Program",
                        "children": [
                            {"source.rdb": {"@table": "programs"}},
                            {"field.long": {"name": "id"}},
                            {"field.string": {"name": "name"}},
                            {"identity.primary": {"name": "pk", "@fields": "id"}},
                            {
                                "relationship.composition": {
                                    "name": "lessons",
                                    "@objectRef": "Lesson",
                                    "@cardinality": "many",
                                }
                            },
                        ],
                    }
                },
                {
                    "object.entity": {
                        "name": "Instructor",
                        "children": [
                            {"source.rdb": {"@table": "instructors"}},
                            {"field.long": {"name": "id"}},
                            {"identity.primary": {"name": "pk", "@fields": "id"}},
                        ],
                    }
                },
                {
                    "object.entity": {
                        "name": "Vault",
                        "children": [
                            {"source.rdb": {"@table": "vaults"}},
                            {"field.long": {"name": "id"}},
                            {"identity.primary": {"name": "pk", "@fields": "id"}},
                            {
                                "relationship.association": {
                                    "name": "lessons",
                                    "@objectRef": "Lesson",
                                    "@cardinality": "many",
                                }
                            },
                        ],
                    }
                },
                {
                    "object.entity": {
                        "name": "Lesson",
                        "children": [
                            {"source.rdb": {"@table": "lessons"}},
                            {"field.long": {"name": "id"}},
                            {"field.long": {"name": "programId"}},
                            {"field.long": {"name": "instructorId"}},
                            {"field.long": {"name": "secretVaultId", "@secret": True}},
                            {"field.string": {"name": "status", "@filterable": True}},
                            {"identity.primary": {"name": "pk", "@fields": "id"}},
                            {
                                "identity.reference": {
                                    "name": "fkProgram",
                                    "@fields": "programId",
                                    "@references": "Program",
                                }
                            },
                            {
                                "identity.reference": {
                                    "name": "fkInstructor",
                                    "@fields": "instructorId",
                                    "@references": "Instructor",
                                }
                            },
                            {
                                "identity.reference": {
                                    "name": "fkVault",
                                    "@fields": "secretVaultId",
                                    "@references": "Vault",
                                }
                            },
                        ],
                    }
                },
                {
                    "object.projection": {
                        "name": "ProgramView",
                        "children": [
                            {"source.rdb": {"@kind": "view", "@table": "v_programs"}},
                            {"field.long": {"name": "id", "extends": "Program.id"}},
                            {"field.string": {"name": "name", "extends": "Program.name"}},
                            {"identity.primary": {"name": "pk", "extends": "Program.pk"}},
                        ],
                    }
                },
            ],
        }
    }
    (tmp_path / "meta.json").write_text(json.dumps(model), encoding="utf-8")
    res = MetaDataLoader.from_directory(str(tmp_path))
    assert not res.errors, "; ".join(f"{e.code}: {e.message}" for e in res.errors)
    objs = [c for c in res.root.children() if isinstance(c, MetaObject)]
    index = build_object_index(objs)
    by_name = {o.name: o for o in objs}

    lesson = render_filter_allowlist(by_name["Lesson"], index)
    assert lesson is not None
    assert '"id": frozenset({"eq", "in"})' in lesson
    assert '"programId": frozenset({"eq", "in"})' in lesson
    assert '"status": frozenset({"eq", "ne", "in", "like", "isNull"})' in lesson
    assert '"instructorId"' not in lesson
    assert '"secretVaultId"' not in lesson

    view = render_filter_allowlist(by_name["ProgramView"], index)
    assert view is not None
    assert "PROGRAMVIEW_FILTER_FIELDS: frozenset[str] = frozenset()" in view
