"""Tests for the public ``route_surface`` helper.

``route_surface`` is the one-call answer to "where is this entity served and which verbs
does it answer" for generator authors who would otherwise reach into the router
generator's internals. These tests pin the four facts (collection path with prefix, item
path, id field, verbs) for the shapes the router generator actually distinguishes — and,
because the helper COMPOSES the router's own predicates and naming rather than
recomputing them, they double as a drift guard: if the router's gate or path math ever
moves, these move with it.

Mirrors the TypeScript ``api-surface`` decomposition (``servedPath`` +
``itemRouteField`` + ``hasItemRoute``); TypeScript has no single ``restSurface`` to match.
"""
from collections.abc import Sequence

import metaobjects.core_types  # noqa: F401  — side-effect: registers attr classes

import pytest

from metaobjects.codegen.route_surface import RouteSurface, route_surface
from metaobjects.meta.core.field.meta_field import MetaField
from metaobjects.meta.core.identity.identity_constants import (
    IDENTITY_ATTR_FIELDS,
    IDENTITY_SUBTYPE_PRIMARY,
)
from metaobjects.meta.core.identity.meta_identity import MetaIdentity
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.core.object.object_constants import OBJECT_ATTR_COLLECTION_NAME
from metaobjects.meta.persistence.source.meta_source import MetaSource
from metaobjects.meta.persistence.source.source_constants import (
    SOURCE_ATTR_KIND,
    SOURCE_KIND_MATERIALIZED_VIEW,
    SOURCE_KIND_VIEW,
    SOURCE_SUBTYPE_RDB,
)
from metaobjects.shared.base_types import (
    TYPE_FIELD,
    TYPE_IDENTITY,
    TYPE_OBJECT,
    TYPE_SOURCE,
)


def _field(name: str, sub: str = "string") -> MetaField:
    return MetaField(TYPE_FIELD, sub, name)


def _identity(entity: MetaObject, fields: list[str]) -> None:
    """Declare a primary identity on *entity* so it has a declared key (and thus an
    item route, for a read-only object)."""
    ident = MetaIdentity(TYPE_IDENTITY, IDENTITY_SUBTYPE_PRIMARY, "primary")
    ident.set_attr(IDENTITY_ATTR_FIELDS, fields, sub_type="string")
    entity.add_child(ident)


def _entity(
    name: str,
    *,
    source_kind: str | None = "table",
    key: Sequence[str] | None = ("id",),
    abstract: bool = False,
) -> MetaObject:
    o = MetaObject(TYPE_OBJECT, "entity", name)
    if abstract:
        # ``is_abstract`` is the loader-set instance attribute the instance-artifacts
        # guard reads (an abstract entity emits no instance/write artifacts).
        o.is_abstract = True
    if source_kind is not None:
        src = MetaSource(TYPE_SOURCE, SOURCE_SUBTYPE_RDB, "")
        if source_kind != "table":
            src.set_attr(SOURCE_ATTR_KIND, source_kind, sub_type="string")
        o.add_child(src)
    o.add_child(_field("id"))
    if key is not None:
        _identity(o, list(key))
    return o


# --- the writable surface ---------------------------------------------------------------


def test_writable_entity_serves_full_crud() -> None:
    surface = route_surface(_entity("Author"))
    assert surface is not None
    assert surface.collection == "/api/authors"
    assert surface.item == "/api/authors/{author_id}"
    assert surface.id_field == "id"
    assert surface.verbs == ("GET", "POST", "PATCH", "PUT", "DELETE")


@pytest.mark.parametrize("prefix", ["/v2", "/v2/"])
def test_api_prefix_is_baked_into_both_paths(prefix: str) -> None:
    surface = route_surface(_entity("Author"), api_prefix=prefix)
    assert surface is not None
    assert surface.collection == "/v2/authors"
    assert surface.item == "/v2/authors/{author_id}"


def test_empty_prefix_mounts_at_root() -> None:
    surface = route_surface(_entity("Author"), api_prefix="")
    assert surface is not None
    # ``""`` + ``/authors`` — the collection path leads with the separator, exactly as the
    # router composes ``{api_prefix}/{segment}``.
    assert surface.collection == "/authors"


# --- the read-only surface --------------------------------------------------------------


def test_read_only_projection_serves_get_only() -> None:
    # A view-backed projection: the read-only router, GET list + GET item, no write verbs.
    surface = route_surface(_entity("BookView", source_kind=SOURCE_KIND_VIEW))
    assert surface is not None
    assert surface.collection == "/api/book_views"
    assert surface.item == "/api/book_views/{book_view_id}"
    assert surface.verbs == ("GET",)


def test_keyless_read_only_projection_has_no_item_route() -> None:
    # No declared primary identity → no item route (a field called ``id`` is a
    # convention, not a key), and no id field to address a row by.
    surface = route_surface(_entity("BookView", source_kind=SOURCE_KIND_VIEW, key=None))
    assert surface is not None
    assert surface.collection == "/api/book_views"
    assert surface.item is None
    assert surface.id_field is None
    assert surface.verbs == ("GET",)


def test_id_field_is_the_first_identity_component() -> None:
    # A projection keyed on ``code`` (not ``id``): the item path still uses the router's
    # pk_param spelling, but id_field names the column the by-id lookup reads.
    e = _entity("BookView", source_kind=SOURCE_KIND_VIEW, key=None)
    _identity(e, ["code"])
    surface = route_surface(e)
    assert surface is not None
    assert surface.id_field == "code"
    assert surface.item == "/api/book_views/{book_view_id}"


# --- the refusals -----------------------------------------------------------------------


def test_abstract_entity_is_served_by_nothing() -> None:
    assert route_surface(_entity("Base", abstract=True)) is None


def test_entity_with_no_source_is_served_by_nothing() -> None:
    assert route_surface(_entity("Author", source_kind=None)) is None


def _report(source_kind: str, name: str = "Sales") -> MetaObject:
    report = MetaObject(TYPE_OBJECT, "report", name)
    src = MetaSource(TYPE_SOURCE, SOURCE_SUBTYPE_RDB, "")
    src.set_attr(SOURCE_ATTR_KIND, source_kind, sub_type="string")
    report.add_child(src)
    return report


def test_view_backed_report_serves_the_collection_only() -> None:
    surface = route_surface(_report(SOURCE_KIND_VIEW))
    assert surface == RouteSurface("/api/sales", None, None, ("GET",))


def test_report_collection_name_does_not_move_the_served_path() -> None:
    # The router serves a report from its detached read model, which keeps neither the
    # report's @collectionName nor the root's naming, so the default rule names the path.
    report = _report(SOURCE_KIND_VIEW, "SalesByMonth")
    report.set_attr(OBJECT_ATTR_COLLECTION_NAME, "MonthlySales", sub_type="string")
    surface = route_surface(report)
    assert surface == RouteSurface("/api/sales_by_months", None, None, ("GET",))


def test_unserved_report_is_served_by_nothing() -> None:
    assert route_surface(_report(SOURCE_KIND_MATERIALIZED_VIEW)) is None


def test_route_surface_is_frozen() -> None:
    surface = route_surface(_entity("Author"))
    assert surface is not None
    with pytest.raises(Exception):
        surface.collection = "/x"  # type: ignore[misc]


def test_returns_a_route_surface_dataclass() -> None:
    assert isinstance(route_surface(_entity("Author")), RouteSurface)

def test_report_surface_is_the_path_the_router_serves(tmp_path) -> None:
    # End to end over the shared report corpus: give a served report a @collectionName,
    # route it from its read model as `gen` does, and the helper names the path the
    # rendered router mounts.
    import json
    from pathlib import Path

    from metaobjects import MetaDataLoader
    from metaobjects.codegen.generators.router_generator import render_router
    from metaobjects.meta.core.reporting.report_read_model import report_read_model

    corpus = Path(__file__).parents[3].parent / "fixtures" / "api-contract-conformance" / "report"
    meta = json.loads((corpus / "meta.json").read_text())
    for child in meta["metadata.root"]["children"]:
        report = child.get("object.report")
        if report is not None and report["name"] == "InvoiceTotals":
            report["@collectionName"] = "MonthlyInvoiceTotals"
    (tmp_path / "meta.json").write_text(json.dumps(meta))
    result = MetaDataLoader.from_directory(str(tmp_path))
    assert not result.errors, [e.message for e in result.errors]
    declared = next(
        c for c in result.root.children() if c.type == TYPE_OBJECT and c.name == "InvoiceTotals"
    )

    surface = route_surface(declared)
    assert surface is not None
    assert surface.collection == "/api/invoice_totals"
    assert route_surface(report_read_model(declared, result.root)) == surface
    router = render_router(report_read_model(declared, result.root))
    assert router is not None
    assert '"/api/invoice_totals"' in router
    assert "monthly_invoice_totals" not in router
