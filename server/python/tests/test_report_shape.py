"""FR-044 Plan 2 — Table B (a report's derived fields), byte-matched across ports.

TypeScript produces ``fixtures/persistence-conformance/report-shapes.json`` from the
canonical model; every other port derives the same shapes from the same model and
compares BYTES, in a container-free test, so the derivation cannot drift between ports.
The format is a contract (reports in declaration order; keys ``report, from, view,
fields``, then per field ``name, role, subType, required, typeSource``; two-space
indent; one trailing newline), and ``type_source`` is the resolution key of the entity
that DECLARES the ``@of`` field, a dot, and the field name.
"""
from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any, cast

import pytest

from metaobjects import load_directory
from metaobjects.loader.meta_data_loader import MetaDataLoader
from metaobjects.loader.sources import InMemoryStringSource
from metaobjects.meta.core.field.meta_field import MetaField
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.meta.core.object.object_constants import (
    OBJECT_REPORT_ATTR_DIMENSIONS,
    OBJECT_REPORT_ATTR_FROM,
    OBJECT_REPORT_ATTR_MEASURES,
    OBJECT_REPORT_ATTR_SPINE,
    OBJECT_SUBTYPE_REPORT,
)
from metaobjects.meta.core.reporting.report_accessors import (
    report_measure_item_name,
    report_measure_item_owner,
)
from metaobjects.meta.core.reporting.report_read_model import report_read_source
from metaobjects.meta.core.reporting.report_shape import report_shape, report_spine_hops
from metaobjects.meta.meta_root import MetaRoot
from metaobjects.shared.base_types import TYPE_OBJECT
from tests.proof import prove_case

CORPUS = Path(__file__).parents[3] / "fixtures" / "persistence-conformance"


def _file(package: str, children: list) -> InMemoryStringSource:
    return InMemoryStringSource(
        json.dumps({"metadata.root": {"package": package, "children": children}}), f"meta.{package}.json"
    )


def _load(*files: InMemoryStringSource):
    result = MetaDataLoader().load(list(files))
    assert result.errors == [], [e.message for e in result.errors]
    return result.root


def _object(root, name: str) -> MetaObject:
    return next(c for c in root.children() if c.type == TYPE_OBJECT and c.name == name)


#: A minimal entity with one count measure, for the tests that are about the report.
_SALE = {
    "object.entity": {
        "name": "Sale",
        "children": [
            {"source.rdb": {"@table": "sales"}},
            {"field.long": {"name": "id"}},
            {"identity.primary": {"name": "pk", "@fields": ["id"]}},
            {"measure.aggregate": {"name": "sales", "@agg": "count", "@of": "Sale.id"}},
        ],
    }
}


def _root():
    result = load_directory(CORPUS / "canonical")
    assert not result.errors, "\n".join(e.message for e in result.errors)
    return result.root


def _type_source(field: MetaField | None) -> str | None:
    if field is None:
        return None
    owner = field.parent
    assert owner is not None, f"field '{field.name}' has no owning entity"
    return f"{owner.resolution_key()}.{field.name}"


def generate_report_shapes_json(root) -> str:
    reports = []
    # ADR-0039: resolving — the root is never extended, so children() == own_children().
    for report in (c for c in root.children() if c.type == TYPE_OBJECT):
        if report.sub_type != OBJECT_SUBTYPE_REPORT:
            continue
        shape = report_shape(report, root)
        # The source the lowering names and the runtime reads: the report's own read-only
        # source with @role primary, else its first own read-only source.
        source = report_read_source(report)
        reports.append(
            {
                "report": report.resolution_key(),
                "from": shape.from_.resolution_key(),
                "view": None if source is None else source.physical_name(),
                "fields": [
                    {
                        "name": f.name,
                        "role": f.role,
                        "subType": f.sub_type,
                        "required": f.required,
                        "typeSource": _type_source(f.type_source),
                    }
                    for f in shape.fields
                ],
            }
        )
    # json.dumps(indent=2) is JSON.stringify(_, null, 2) for this data: same layout,
    # empty containers aside (none occur), and no non-ASCII to escape.
    return json.dumps({"reports": reports}, indent=2, ensure_ascii=False) + "\n"


def test_derived_shapes_byte_match_the_committed_artifact() -> None:
    expected = (CORPUS / "report-shapes.json").read_text(encoding="utf-8")
    assert generate_report_shapes_json(_root()) == expected
    prove_case("persistence-conformance/report-shapes")


def test_the_canonical_model_has_twenty_seven_reports() -> None:
    reports = [c for c in _root().children() if c.type == TYPE_OBJECT and c.sub_type == OBJECT_SUBTYPE_REPORT]
    assert len(reports) == 27
    assert all(isinstance(r, MetaObject) for r in reports)


def test_the_view_is_the_primary_read_only_source_else_the_first() -> None:
    """The artifact's ``view`` is the source the lowering names and the runtime reads: a
    replica declared BEFORE the primary does not name the view."""
    root = _load(
        _file(
            "shop",
            [
                _SALE,
                {
                    "object.report": {
                        "name": "R",
                        "@from": "Sale",
                        "@measures": ["sales"],
                        "children": [
                            {"source.rdb": {"name": "replica", "@kind": "view", "@view": "v_replica", "@role": "replica"}},
                            {"source.rdb": {"name": "main", "@kind": "view", "@view": "v_primary"}},
                        ],
                    }
                },
            ],
        )
    )
    assert json.loads(generate_report_shapes_json(root))["reports"][0]["view"] == "v_primary"


# ---------------------------------------------------------------------------
# Reference resolution: the shape must agree with the loader's validate_reporting
# about what a reference names, or a model that loads clean fails (or is silently
# mistyped) when it is read. The same cases as the TypeScript report-shape.test.ts.
# ---------------------------------------------------------------------------

#: ``a::Base`` (abstract): members whose bare ``@of`` names ``Base``.
_SHARED_BASE = {
    "object.entity": {
        "name": "Base",
        "abstract": True,
        "children": [
            {"field.long": {"name": "id"}},
            {"field.string": {"name": "kind"}},
            {"identity.primary": {"name": "pk", "@fields": ["id"]}},
            {"dimension.attribute": {"name": "kind", "@of": "Base.kind"}},
            {"measure.aggregate": {"name": "events", "@agg": "count", "@of": "Base.id"}},
            {"measure.aggregate": {"name": "lastKind", "@agg": "max", "@of": "Base.kind"}},
        ],
    }
}

_DECOY = {
    "object.entity": {"name": "Base", "children": [{"field.int": {"name": "id"}}, {"field.int": {"name": "kind"}}]}
}


def _ev(extra: list | None = None) -> dict:
    return {
        "object.entity": {
            "name": "Ev",
            "extends": "a::Base",
            "children": [{"source.rdb": {"@table": "evs"}}, *(extra or [])],
        }
    }


def _ev_report(**attrs) -> dict:
    return {
        "object.report": {
            "name": "R",
            "@from": "Ev",
            "@dimensions": ["kind"],
            "@measures": ["events", "lastKind"],
            **attrs,
            "children": [{"source.rdb": {"@kind": "view", "@view": "v_r"}}],
        }
    }


def _typed(root) -> list[tuple[str, str, str | None]]:
    shape = report_shape(_object(root, "R"), root)
    return [
        (f.name, f.sub_type, None if f.type_source is None else f.type_source.parent.resolution_key())
        for f in shape.fields
    ]


def test_a_bare_of_on_a_member_inherited_from_another_package_resolves_in_the_declaring_package() -> None:
    root = _load(_file("a", [_SHARED_BASE]), _file("b", [_ev(), _ev_report()]))
    assert _typed(root) == [("kind", "string", "a::Base"), ("events", "long", None), ("lastKind", "string", "a::Base")]


def test_a_same_named_decoy_in_the_reports_package_does_not_capture_the_reference() -> None:
    root = _load(_file("a", [_SHARED_BASE]), _file("b", [_DECOY, _ev(), _ev_report()]))
    assert _typed(root) == [("kind", "string", "a::Base"), ("events", "long", None), ("lastKind", "string", "a::Base")]


def test_without_via_the_field_is_read_from_from_so_a_field_from_redeclares_wins() -> None:
    root = _load(_file("a", [_SHARED_BASE]), _file("b", [_ev([{"field.int": {"name": "kind"}}]), _ev_report()]))
    assert _typed(root) == [("kind", "int", "b::Ev"), ("events", "long", None), ("lastKind", "int", "b::Ev")]


def test_a_dotted_measures_item_names_the_measure_by_its_last_segment() -> None:
    root = _load(
        _file("a", [_SHARED_BASE]),
        _file("b", [_ev(), _ev_report(**{"@measures": ["Ev.events", "a::Base.lastKind"]})]),
    )
    assert [f[0] for f in _typed(root)] == ["kind", "events", "lastKind"]


def test_report_measure_item_name_is_the_last_segment() -> None:
    assert report_measure_item_name("total") == "total"
    assert report_measure_item_name("Sale.total") == "total"
    assert report_measure_item_name("acme::shop::Sale.total") == "total"
    assert report_measure_item_owner("total") is None
    assert report_measure_item_owner("acme::shop::Sale.total") == "acme::shop::Sale"


def _stray(package: str, from_: str, attr: str, item: str) -> MetaObject:
    """A report built in code (never added to the root): what the loader would refuse."""
    report = MetaObject(TYPE_OBJECT, OBJECT_SUBTYPE_REPORT, "Stray")
    report.package = package
    report.set_attr(OBJECT_REPORT_ATTR_FROM, from_)
    report.set_attr(attr, [item])
    return report


def test_a_dotted_measures_item_whose_qualifier_is_not_from_or_an_ancestor_does_not_resolve() -> None:
    root = _load(_file("a", [_SHARED_BASE]), _file("b", [_DECOY, _ev(), _ev_report()]))
    # Past the loader, which refuses these as ERR_INVALID_REPORT / ERR_REPORT_FOREIGN_MEASURE.
    with pytest.raises(ValueError) as e:
        report_shape(_stray("b", "Ev", OBJECT_REPORT_ATTR_MEASURES, "Nope.events"), root)
    assert str(e.value) == "report 'Stray': measure 'Nope.events' on 'Ev' does not resolve."
    # The qualifier resolves in the REPORT's package: b::Base is the decoy, not an ancestor of Ev.
    with pytest.raises(ValueError) as e:
        report_shape(_stray("b", "Ev", OBJECT_REPORT_ATTR_MEASURES, "Base.events"), root)
    assert str(e.value) == "report 'Stray': measure 'Base.events' on 'Ev' does not resolve."


def test_a_time_dimension_item_with_no_grain_or_a_grain_outside_the_closed_set_does_not_resolve() -> None:
    root = _root()
    with pytest.raises(ValueError) as e:
        report_shape(_stray("fitness", "Program", OBJECT_REPORT_ATTR_DIMENSIONS, "createdAt"), root)
    assert str(e.value) == "report 'Stray': time dimension 'createdAt' grain '' does not resolve."
    with pytest.raises(ValueError) as e:
        report_shape(_stray("fitness", "Program", OBJECT_REPORT_ATTR_DIMENSIONS, "createdAt:fortnight"), root)
    assert str(e.value) == "report 'Stray': time dimension 'createdAt' grain 'fortnight' does not resolve."


# ---------------------------------------------------------------------------
# Table B rows the canonical model does not contain
# ---------------------------------------------------------------------------

_CUBE = {
    "object.entity": {
        "name": "Sale",
        "extends": "Base",
        "children": [
            {"source.rdb": {"@table": "sales"}},
            {"field.long": {"name": "id"}},
            {"identity.primary": {"name": "pk", "@fields": ["id"]}},
            {"field.decimal": {"name": "weight", "@precision": 10, "@scale": 2}},
            {"field.double": {"name": "score"}},
            {"field.float": {"name": "ratio"}},
            {"field.string": {"name": "region", "@required": True, "@maxLength": 8}},
            {"field.timestamp": {"name": "bookedAt", "@localTime": True}},
            {"dimension.attribute": {"name": "region", "@of": "Sale.region"}},
            {"dimension.time": {"name": "bookedAt", "@of": "Sale.bookedAt", "@grains": ["hour", "day"]}},
            {"measure.aggregate": {"name": "revenue", "@agg": "sum", "@of": "Sale.amountCents"}},
            {"measure.aggregate": {"name": "avgRevenue", "@agg": "avg", "@of": "Sale.amountCents"}},
            {"measure.aggregate": {"name": "totalWeight", "@agg": "sum", "@of": "Sale.weight"}},
            {"measure.aggregate": {"name": "avgWeight", "@agg": "avg", "@of": "Sale.weight"}},
            {"measure.aggregate": {"name": "totalScore", "@agg": "sum", "@of": "Sale.score"}},
            {"measure.aggregate": {"name": "avgScore", "@agg": "avg", "@of": "Sale.score"}},
            {"measure.aggregate": {"name": "totalRatio", "@agg": "sum", "@of": "Sale.ratio"}},
            {"measure.aggregate": {"name": "avgRatio", "@agg": "avg", "@of": "Sale.ratio"}},
            {"measure.aggregate": {"name": "maxRevenue", "@agg": "max", "@of": "Sale.amountCents"}},
            {"measure.aggregate": {"name": "minWeight", "@agg": "min", "@of": "Sale.weight"}},
        ],
    }
}

_CUBE_BASE = {
    "object.entity": {
        "name": "Base",
        "abstract": True,
        "children": [{"field.currency": {"name": "amountCents", "@required": True, "@currency": "USD"}}],
    }
}

_CUBE_REPORT = {
    "object.report": {
        "name": "R",
        "@from": "Sale",
        "@dimensions": ["region", "bookedAt:hour", "bookedAt:day"],
        "@measures": [
            "revenue", "avgRevenue", "totalWeight", "avgWeight", "totalScore", "avgScore",
            "totalRatio", "avgRatio", "maxRevenue", "minWeight",
        ],
    }
}


def test_sum_avg_min_and_max_rows_by_of_subtype() -> None:
    root = _load(_file("shop", [_CUBE_BASE, _CUBE, _CUBE_REPORT]))
    fields = {f.name: f for f in report_shape(_object(root, "R"), root).fields}

    def row(name: str) -> tuple[str, bool, str | None]:
        f = fields[name]
        return (f.sub_type, f.required, _type_source(f.type_source))

    # sum: currency stays currency (and carries its type source); int/long -> long;
    # double/float -> double; anything else -> decimal. No sum is required.
    assert row("revenue") == ("currency", False, "shop::Base.amountCents")
    assert row("totalWeight") == ("decimal", False, None)
    assert row("totalScore") == ("double", False, None)
    assert row("totalRatio") == ("double", False, None)
    # avg: double/float -> double, anything else -> decimal; never a type source.
    assert row("avgRevenue") == ("decimal", False, None)
    assert row("avgWeight") == ("decimal", False, None)
    assert row("avgScore") == ("double", False, None)
    assert row("avgRatio") == ("double", False, None)
    # min / max keep the @of field's subtype and name it as the type source: the entity
    # that DECLARES the field, which for an inherited field is the base.
    assert row("maxRevenue") == ("currency", False, "shop::Base.amountCents")
    assert row("minWeight") == ("decimal", False, "shop::Sale.weight")
    # Dimensions: required only from the @of field's own @required; an hour bucket keeps
    # the field as its type source (for @localTime), a coarser one is a bare date.
    assert row("region") == ("string", True, "shop::Sale.region")
    assert row("bookedAtHour") == ("timestamp", False, "shop::Sale.bookedAt")
    assert row("bookedAtDay") == ("date", False, None)


def test_a_sourceless_report_has_a_shape_and_no_view() -> None:
    root = _load(_file("shop", [_CUBE_BASE, _CUBE, _CUBE_REPORT]))
    assert json.loads(generate_report_shapes_json(root))["reports"][0]["view"] is None


# ---------------------------------------------------------------------------
# Table C of docs/superpowers/plans/2026-10-09-fr-044-zero-rows-and-measure-defaults.md:
# under @spine a column of the spine entity is not nullable when it is @required or a
# primary-key column; a dimension beyond the spine is; a measure with @default is not.
# The same cases as the TypeScript report-shape.test.ts.
# ---------------------------------------------------------------------------

_CATALOG: dict[str, Any] = {
    "object.entity": {
        "name": "Catalog",
        "children": [
            {"source.rdb": {"@table": "catalogs"}},
            {"field.long": {"name": "id"}},
            {"field.string": {"name": "name", "@required": True}},
            {"identity.primary": {"name": "pk", "@fields": ["id"]}},
        ],
    }
}
_PROGRAM: dict[str, Any] = {
    "object.entity": {
        "name": "Program",
        "children": [
            {"source.rdb": {"@table": "programs"}},
            # No @required: a key column is not nullable because it is the key.
            {"field.long": {"name": "id"}},
            {"field.string": {"name": "title", "@required": True}},
            {"field.string": {"name": "subtitle"}},
            {"field.timestamp": {"name": "publishedAt", "@required": True}},
            {"field.long": {"name": "catalogId"}},
            {"identity.primary": {"name": "pk", "@fields": ["id"]}},
            {"identity.reference": {"name": "fkCatalog", "@references": "Catalog", "@fields": ["catalogId"]}},
            {"relationship.association": {"name": "catalog", "@objectRef": "Catalog", "@cardinality": "one"}},
        ],
    }
}
_PURCHASE: dict[str, Any] = {
    "object.entity": {
        "name": "Purchase",
        "children": [
            {"source.rdb": {"@table": "purchases"}},
            {"field.long": {"name": "id"}},
            {"field.long": {"name": "programId"}},
            {"field.int": {"name": "minutes", "@required": True}},
            {"field.currency": {"name": "amountCents", "@currency": "USD"}},
            {"field.double": {"name": "score"}},
            {"field.timestamp": {"name": "purchasedAt"}},
            {"identity.primary": {"name": "pk", "@fields": ["id"]}},
            {"identity.reference": {"name": "fkProgram", "@references": "Program", "@fields": ["programId"]}},
            {"relationship.association": {"name": "program", "@objectRef": "Program", "@cardinality": "one"}},
            {"dimension.attribute": {"name": "programId", "@of": "Program.id", "@via": "Purchase.program"}},
            {"dimension.attribute": {"name": "programTitle", "@of": "Program.title", "@via": "Purchase.program"}},
            {"dimension.attribute": {"name": "programSubtitle", "@of": "Program.subtitle", "@via": "Purchase.program"}},
            {
                "dimension.time": {
                    "name": "publishedAt",
                    "@of": "Program.publishedAt",
                    "@via": "Purchase.program",
                    "@grains": ["hour", "month"],
                }
            },
            {"dimension.attribute": {"name": "catalogId", "@of": "Catalog.id", "@via": "Purchase.program.catalog"}},
            # Catalog.name is @required, but one hop beyond a Purchase.program spine its join is LEFT OUTER.
            {"dimension.attribute": {"name": "catalogName", "@of": "Catalog.name", "@via": "Purchase.program.catalog"}},
            {"dimension.attribute": {"name": "minutes", "@of": "Purchase.minutes"}},
            {"measure.aggregate": {"name": "purchases", "@agg": "count", "@of": "Purchase.id"}},
            {"measure.aggregate": {"name": "revenue", "@agg": "sum", "@of": "Purchase.amountCents", "@default": 0}},
            {"measure.aggregate": {"name": "revenueRaw", "@agg": "sum", "@of": "Purchase.amountCents"}},
            {"measure.aggregate": {"name": "avgMinutes", "@agg": "avg", "@of": "Purchase.minutes", "@default": 0}},
            {"measure.aggregate": {"name": "avgMinutesRaw", "@agg": "avg", "@of": "Purchase.minutes"}},
            {"measure.aggregate": {"name": "minMinutes", "@agg": "min", "@of": "Purchase.minutes", "@default": -1}},
            {"measure.aggregate": {"name": "minMinutesRaw", "@agg": "min", "@of": "Purchase.minutes"}},
            {"measure.aggregate": {"name": "totalScore", "@agg": "sum", "@of": "Purchase.score"}},
            {"measure.aggregate": {"name": "avgScore", "@agg": "avg", "@of": "Purchase.score"}},
            {"measure.aggregate": {"name": "lastAt", "@agg": "max", "@of": "Purchase.purchasedAt"}},
            {"measure.ratio": {"name": "share", "@numerator": "revenue", "@denominator": "purchases", "@default": 0}},
            {"measure.ratio": {"name": "shareRaw", "@numerator": "revenue", "@denominator": "purchases"}},
        ],
    }
}
_ALL_MEASURES = [
    "purchases", "revenue", "revenueRaw", "avgMinutes", "avgMinutesRaw",
    "minMinutes", "minMinutesRaw", "share", "shareRaw",
]
_SPINE_SALES: dict[str, Any] = {
    "object.report": {
        "name": "SpineSales",
        "@from": "Purchase",
        "@spine": "Purchase.program",
        "@dimensions": [
            "programId", "programTitle", "programSubtitle", "publishedAt:hour", "publishedAt:month",
            "catalogId", "catalogName",
        ],
        "@measures": _ALL_MEASURES,
    }
}
_PLAIN_SALES: dict[str, Any] = {
    "object.report": {
        "name": "PlainSales",
        "@from": "Purchase",
        "@dimensions": ["programId", "programTitle", "programSubtitle", "catalogId", "catalogName", "minutes"],
        "@measures": _ALL_MEASURES,
    }
}
_CATALOG_SALES: dict[str, Any] = {
    "object.report": {
        "name": "CatalogSales",
        "@from": "Purchase",
        "@spine": "Purchase.program.catalog",
        "@dimensions": ["catalogId", "catalogName"],
        "@measures": ["purchases", "revenue"],
    }
}


def _sales_model() -> MetaRoot:
    root = _load(_file("acme", [_CATALOG, _PROGRAM, _PURCHASE, _SPINE_SALES, _PLAIN_SALES, _CATALOG_SALES]))
    return cast(MetaRoot, root)


def _required_of(root: MetaRoot, name: str) -> dict[str, bool]:
    return {f.name: f.required for f in report_shape(_object(root, name), root).fields}


def _purchase_member(entity: dict[str, Any], wrapper: str, name: str) -> dict[str, Any]:
    children: list[dict[str, Any]] = entity["object.entity"]["children"]
    member: dict[str, Any] = next(c[wrapper] for c in children if wrapper in c and c[wrapper]["name"] == name)
    return member


def _inherited_spine_root() -> MetaRoot:
    fixture = CORPUS.parent / "conformance" / "reporting-spine-inherited" / "input" / "meta.shop.json"
    result = MetaDataLoader().load([InMemoryStringSource(fixture.read_text(encoding="utf-8"), "meta.shop.json")])
    assert result.errors == [], [e.message for e in result.errors]
    return cast(MetaRoot, result.root)


def test_under_spine_a_column_of_the_spine_entity_is_required_when_it_is_a_key_or_required() -> None:
    required = _required_of(_sales_model(), "SpineSales")
    assert required["programId"] is True  # Program.id: no @required, in identity.primary
    assert required["programTitle"] is True  # Program.title: @required
    assert required["programSubtitle"] is False  # Program.subtitle: optional
    # A time dimension over a @required spine column, at either grain path (timestamp / date).
    assert required["publishedAtHour"] is True
    assert required["publishedAtMonth"] is True


def test_under_spine_a_dimension_one_hop_beyond_the_spine_is_not_required() -> None:
    required = _required_of(_sales_model(), "SpineSales")
    assert required["catalogId"] is False  # Catalog.id: a key, beyond the spine
    assert required["catalogName"] is False  # Catalog.name: @required, beyond the spine


def test_a_two_hop_spine_a_dimension_whose_via_equals_the_whole_spine_is_on_it() -> None:
    required = _required_of(_sales_model(), "CatalogSales")
    assert required["catalogId"] is True
    assert required["catalogName"] is True


def test_the_same_dimensions_without_spine_keep_todays_values() -> None:
    required = _required_of(_sales_model(), "PlainSales")
    assert required["programId"] is False
    assert required["programTitle"] is False
    assert required["programSubtitle"] is False
    assert required["catalogId"] is False
    assert required["catalogName"] is False
    assert required["minutes"] is True  # no @via, @of @required: unchanged


def test_a_sum_avg_min_and_ratio_are_required_with_default_and_not_without_a_count_always_is() -> None:
    root = _sales_model()
    for name in ("SpineSales", "PlainSales"):
        required = _required_of(root, name)
        assert {m: required[m] for m in _ALL_MEASURES} == {
            "purchases": True,
            "revenue": True,
            "revenueRaw": False,
            "avgMinutes": True,
            "avgMinutesRaw": False,
            "minMinutes": True,
            "minMinutesRaw": False,
            "share": True,
            "shareRaw": False,
        }, name


def test_a_count_with_a_default_past_the_loader_is_still_required() -> None:
    with_count_default = copy.deepcopy(_PURCHASE)
    _purchase_member(with_count_default, "measure.aggregate", "purchases")["@default"] = 5
    result = MetaDataLoader().load([_file("acme", [_CATALOG, _PROGRAM, with_count_default, _PLAIN_SALES])])
    assert ["@default cannot apply to @agg: count" in e.message for e in result.errors] == [True]
    assert _required_of(cast(MetaRoot, result.root), "PlainSales")["purchases"] is True


def test_subtypes_and_type_sources_are_untouched_by_default() -> None:
    root = _sales_model()
    shape = report_shape(_object(root, "SpineSales"), root).fields
    assert [(f.name, f.sub_type, None if f.type_source is None else f.type_source.name) for f in shape] == [
        ("programId", "long", "id"),
        ("programTitle", "string", "title"),
        ("programSubtitle", "string", "subtitle"),
        ("publishedAtHour", "timestamp", "publishedAt"),
        ("publishedAtMonth", "date", None),
        ("catalogId", "long", "id"),
        ("catalogName", "string", "name"),
        ("purchases", "long", None),
        ("revenue", "currency", "amountCents"),
        ("revenueRaw", "currency", "amountCents"),
        ("avgMinutes", "decimal", None),
        ("avgMinutesRaw", "decimal", None),
        ("minMinutes", "int", "minutes"),
        ("minMinutesRaw", "int", "minutes"),
        ("share", "decimal", None),
        ("shareRaw", "decimal", None),
    ]


def test_an_identity_primary_inherited_from_an_abstract_base_makes_the_key_column_required() -> None:
    """ADR-0039: the spine entity's key is read resolving."""
    keyed = {
        "object.entity": {
            "name": "Keyed",
            "abstract": True,
            "children": [{"field.long": {"name": "id"}}, {"identity.primary": {"name": "pk", "@fields": ["id"]}}],
        }
    }
    program_children: list[dict[str, Any]] = _PROGRAM["object.entity"]["children"]
    inherited_program = {
        "object.entity": {
            "name": "Program",
            "extends": "Keyed",
            "children": [
                c
                for c in program_children
                if "identity.primary" not in c and not ("field.long" in c and c["field.long"]["name"] == "id")
            ],
        }
    }
    root = cast(MetaRoot, _load(_file("acme", [keyed, _CATALOG, inherited_program, _PURCHASE, _SPINE_SALES])))
    assert _required_of(root, "SpineSales")["programId"] is True


def test_under_spine_a_dimension_whose_via_does_not_resolve_raises_naming_the_report() -> None:
    broken = copy.deepcopy(_PURCHASE)
    # An owner that is not @from (or an entity it extends): the hop split does not resolve it.
    _purchase_member(broken, "dimension.attribute", "programSubtitle")["@via"] = "Program.catalog"
    # Past the loader, which refuses the @via under rule D2.
    result = MetaDataLoader().load([_file("acme", [_CATALOG, _PROGRAM, broken, _SPINE_SALES])])
    assert len(result.errors) == 1
    root = cast(MetaRoot, result.root)
    with pytest.raises(ValueError) as e:
        report_shape(_object(root, "SpineSales"), root)
    assert str(e.value) == "report 'SpineSales': dimension 'programSubtitle' @via 'Program.catalog' does not resolve."


def test_a_spine_written_with_an_abstract_base_as_its_owner_over_a_concrete_from() -> None:
    root = _inherited_spine_root()
    fields = report_shape(_object(root, "ProgramMinutes"), root).fields
    assert [(f.name, f.required) for f in fields] == [
        ("programId", True),
        ("programTitle", True),
        ("totalMinutes", True),
    ]


def test_report_spine_hops_none_without_spine_the_hop_names_with_one() -> None:
    root = _sales_model()
    from_ = _object(root, "Purchase")
    assert report_spine_hops(_object(root, "PlainSales"), from_, root) is None
    assert report_spine_hops(_object(root, "SpineSales"), from_, root) == ["program"]
    assert report_spine_hops(_object(root, "CatalogSales"), from_, root) == ["program", "catalog"]


def test_report_spine_hops_owner_may_be_an_entity_from_extends_resolved_in_the_reports_package() -> None:
    root = _inherited_spine_root()
    hops = report_spine_hops(_object(root, "ProgramMinutes"), _object(root, "WorkoutEvent"), root)
    assert hops == ["program"]


@pytest.mark.parametrize("spine", ["Program.catalog", "Purchase", "Purchase..program"])
def test_a_spine_that_does_not_resolve_raises_naming_the_report(spine: str) -> None:
    """A report built in code (never added to the root): the loader refuses these under R8."""
    root = _sales_model()
    report = MetaObject(TYPE_OBJECT, OBJECT_SUBTYPE_REPORT, "SpineSales")
    report.package = "acme"
    report.set_attr(OBJECT_REPORT_ATTR_FROM, "Purchase")
    report.set_attr(OBJECT_REPORT_ATTR_SPINE, spine)
    report.set_attr(OBJECT_REPORT_ATTR_DIMENSIONS, ["programTitle"])
    report.set_attr(OBJECT_REPORT_ATTR_MEASURES, ["purchases"])
    with pytest.raises(ValueError) as e:
        report_spine_hops(report, _object(root, "Purchase"), root)
    assert str(e.value) == f"report 'SpineSales': @spine '{spine}' does not resolve."
    with pytest.raises(ValueError) as e:
        report_shape(report, root)
    assert str(e.value) == f"report 'SpineSales': @spine '{spine}' does not resolve."


# ---------------------------------------------------------------------------
# Table C, a dimension reached through @via (adopter report D5): the view joins a belongs-to
# hop over a required foreign key INNER, so the column is as required as the field it reads.
# The same model and expectations as the TypeScript and Java report-shape tests.
# ---------------------------------------------------------------------------


def _via_entity(name: str, table: str, children: list) -> dict:
    return {
        "object.entity": {
            "name": name,
            "children": [
                {"source.rdb": {"@table": table}},
                {"field.long": {"name": "id"}},
                {"identity.primary": {"name": "pk", "@fields": ["id"]}},
                *children,
            ],
        }
    }


def _via_report(name: str, **extra: Any) -> dict:
    return {
        "object.report": {
            "name": name,
            "@from": "Snap",
            "@dimensions": ["realmName", "realmMotto", "maybeRealmName", "looseRealmName", "sessionRealmId"],
            "@measures": ["snaps"],
            **extra,
            "children": [{"source.rdb": {"@kind": "view", "@view": f"v_{name.lower()}"}}],
        }
    }


def _via_model(*reports: dict):
    realm = _via_entity(
        "Realm",
        "realms",
        [
            {"field.string": {"name": "name", "@required": True}},
            {"field.string": {"name": "motto"}},
        ],
    )
    session = _via_entity(
        "Session",
        "sessions",
        [
            {"field.long": {"name": "realmId", "@required": True}},
            {"field.long": {"name": "maybeRealmId"}},
            {"identity.reference": {"name": "fkRealm", "@fields": ["realmId"], "@references": "Realm"}},
            {"identity.reference": {"name": "fkMaybeRealm", "@fields": ["maybeRealmId"], "@references": "Realm"}},
            {
                "relationship.association": {
                    "name": "realm",
                    "@objectRef": "Realm",
                    "@cardinality": "one",
                    "@sourceRefField": "realmId",
                }
            },
            {
                "relationship.association": {
                    "name": "maybeRealm",
                    "@objectRef": "Realm",
                    "@cardinality": "one",
                    "@sourceRefField": "maybeRealmId",
                }
            },
        ],
    )
    snap = _via_entity(
        "Snap",
        "snaps",
        [
            {"field.long": {"name": "sessionId", "@required": True}},
            {"field.long": {"name": "unenforcedSessionId", "@required": True}},
            {"identity.reference": {"name": "fkSession", "@fields": ["sessionId"], "@references": "Session"}},
            {
                "identity.reference": {
                    "name": "fkLoose",
                    "@fields": ["unenforcedSessionId"],
                    "@references": "Session",
                    "@enforce": False,
                }
            },
            {"relationship.association": {"name": "session", "@objectRef": "Session", "@cardinality": "one"}},
            {"relationship.association": {"name": "stamp", "@objectRef": "Stamp", "@cardinality": "one"}},
            {"measure.aggregate": {"name": "snaps", "@agg": "count", "@of": "Snap.id"}},
            {"dimension.attribute": {"name": "realmName", "@of": "Realm.name", "@via": "Snap.fkSession.fkRealm"}},
            {"dimension.attribute": {"name": "realmMotto", "@of": "Realm.motto", "@via": "Snap.fkSession.fkRealm"}},
            {
                "dimension.attribute": {
                    "name": "maybeRealmName",
                    "@of": "Realm.name",
                    "@via": "Snap.fkSession.fkMaybeRealm",
                }
            },
            {"dimension.attribute": {"name": "looseRealmName", "@of": "Realm.name", "@via": "Snap.fkLoose.fkRealm"}},
            {"dimension.attribute": {"name": "sessionRealmId", "@of": "Session.realmId", "@via": "Snap.fkSession"}},
            {"dimension.attribute": {"name": "relRealmName", "@of": "Realm.name", "@via": "Snap.session.realm"}},
            {
                "dimension.attribute": {
                    "name": "relMaybeRealmName",
                    "@of": "Realm.name",
                    "@via": "Snap.session.maybeRealm",
                }
            },
            {"dimension.attribute": {"name": "relSessionRealmId", "@of": "Session.realmId", "@via": "Snap.session"}},
            {"dimension.attribute": {"name": "mixedRealmName", "@of": "Realm.name", "@via": "Snap.session.fkRealm"}},
            {"dimension.attribute": {"name": "stampLabel", "@of": "Stamp.label", "@via": "Snap.stamp"}},
        ],
    )
    # The foreign key between Snap and Stamp is held by Stamp, the far side of Snap's `stamp`.
    stamp = _via_entity(
        "Stamp",
        "stamps",
        [
            {"field.long": {"name": "snapId", "@required": True}},
            {"field.string": {"name": "label", "@required": True}},
            {"identity.reference": {"name": "fkSnap", "@fields": ["snapId"], "@references": "Snap"}},
        ],
    )
    return _load(_file("a", [realm, session, snap, stamp, *reports]))


def _via_required_of(root, name: str) -> dict[str, bool]:
    return {f.name: f.required for f in report_shape(_object(root, name), root).fields}


def test_a_via_dimension_is_required_when_every_hop_is_a_required_belongs_to() -> None:
    root = _via_model(_via_report("Plain"))
    req = _via_required_of(root, "Plain")
    assert req["realmName"] is True  # two required hops over a required field
    assert req["sessionRealmId"] is True  # one required hop
    assert req["looseRealmName"] is False  # an @enforce: false hop can name a missing row
    assert req["realmMotto"] is False  # the target field is optional
    assert req["maybeRealmName"] is False  # a hop over a nullable foreign key is a LEFT join


def test_a_via_dimension_under_spine_keeps_the_spine_rule() -> None:
    root = _via_model(_via_report("Spined", **{"@spine": "Snap.fkSession", "@dimensions": ["realmName", "sessionRealmId"]}))
    req = _via_required_of(root, "Spined")
    assert req["realmName"] is False  # every join beyond the spine is LEFT
    assert req["sessionRealmId"] is True  # on the spine, a required field


def test_a_to_one_relationship_hop_follows_the_reference_it_crosses() -> None:
    # The same rule when a hop is a @cardinality: one relationship instead of the reference it
    # crosses: the relationship resolves to that reference (by name pairing for `session`, by
    # @sourceRefField for the two onto Realm), and the foreign key it holds decides the join.
    dims = ["relRealmName", "relMaybeRealmName", "relSessionRealmId", "mixedRealmName", "stampLabel"]
    root = _via_model(_via_report("Related", **{"@dimensions": dims}))
    req = _via_required_of(root, "Related")
    assert req["relRealmName"] is True  # two relationship hops, both over a required foreign key
    assert req["relSessionRealmId"] is True  # one relationship hop
    assert req["mixedRealmName"] is True  # a relationship hop, then a reference hop
    assert req["relMaybeRealmName"] is False  # the second relationship crosses a nullable foreign key
    # The other entity holds the foreign key: a Snap with no Stamp has no match, so the join is
    # LEFT whatever that key and the target field require.
    assert req["stampLabel"] is False


# ---------------------------------------------------------------------------
# R5 — bare owners the path already fixes: a via dimension's @of resolves in the
# TERMINAL's package; a @spine's owner resolves in @from's package. The same models
# and expectations as the TypeScript report-shape.test.ts "R5" describe block.
# ---------------------------------------------------------------------------

_CROSS_PACKAGE_FIXTURE = (
    Path(__file__).parents[3] / "fixtures" / "conformance" / "reporting-cross-package-short-names" / "input"
)


def _load_cross_package_fixture() -> MetaRoot:
    result = MetaDataLoader().load(
        [
            InMemoryStringSource((_CROSS_PACKAGE_FIXTURE / name).read_text(encoding="utf-8"), name)
            for name in ("meta.world.json", "meta.play.json", "meta.reports.json")
        ]
    )
    assert result.errors == [], [e.message for e in result.errors]
    return cast(MetaRoot, result.root)


def test_a_via_dimensions_bare_of_resolves_in_the_terminal_package() -> None:
    """``realmName``'s ``@of`` is the bare ``Realm.name``, declared on ``acme::play::Game``
    (whose own package is NOT ``Realm``'s). The ``@via`` reaches ``acme::world::Realm``
    first, so the bare owner resolves in THAT package, not the declaring entity's — and the
    field is read from the reached entity, deriving its type (a required string)."""
    root = _load_cross_package_fixture()
    report = _object(root, "GamesByRealm")
    shape = report_shape(report, root)
    assert [(f.name, f.role, f.sub_type, f.required) for f in shape.fields] == [
        ("realmName", "dimension", "string", True),
        ("games", "measure", "long", True),
    ]
    # R5b: the report's own package (acme::reports) is not where @spine's bare owner
    # ("Game") resolves — it resolves in @from's package (acme::play) instead.
    assert report_spine_hops(report, shape.from_, root) == ["fkRealm"]


# ---------------------------------------------------------------------------
# R6 — @agg any / all may omit @of to quantify their row condition over the group.
# The same model and expectations as the TypeScript report-shape.test.ts "R6" block.
# ---------------------------------------------------------------------------


def test_agg_any_all_without_of_derive_nullable_boolean_rows_unless_defaulted() -> None:
    fixture = Path(__file__).parents[3] / "fixtures" / "conformance" / "reporting-any-all-predicate" / "input" / "meta.ops.json"
    result = MetaDataLoader().load([InMemoryStringSource(fixture.read_text(encoding="utf-8"), "meta.ops.json")])
    assert result.errors == [], [e.message for e in result.errors]
    root = cast(MetaRoot, result.root)
    shape = report_shape(_object(root, "CallsByGame"), root)
    assert [(f.name, f.sub_type, f.required) for f in shape.fields] == [
        ("game", "long", True),
        ("calls", "long", True),
        ("hasError", "boolean", False),
        ("allSlow", "boolean", True),
        ("anySlowFailure", "boolean", False),
    ]


def test_a_value_object_member_derives_the_members_type() -> None:
    """FR-044 R12: ``Payment.amount.currency`` and ``Payment.amount.amount`` read Money's
    members, so the derived fields take the member's subtype, nullability and type source.
    The same rows as the TypeScript report-shape derivation of this fixture."""
    path = CORPUS.parent / "conformance" / "reporting-value-object-members" / "input" / "meta.billing.json"
    root = _load(InMemoryStringSource(path.read_text(encoding="utf-8"), "meta.billing.json"))
    rows = [
        f"{f.name} {f.sub_type} {f.required} "
        + ("-" if f.type_source is None else f"{f.type_source.parent.name}.{f.type_source.name}")
        for f in report_shape(_object(root, "RevenueByMonth"), root).fields
    ]
    assert rows == [
        "currency string True Money.currency",
        "kind string False Payment.kind",
        "receivedOnMonth date True -",
        "revenue decimal False -",
        "largest decimal True Money.amount",
        "averagePayment decimal False -",
        "payments long True -",
    ]


def test_a_derived_measure_is_a_nullable_decimal() -> None:
    """FR-044 R13: a measure.derived is typed decimal, not required, with no type source,
    whatever its operands. The same rows as the TypeScript derivation of this fixture."""
    path = CORPUS.parent / "conformance" / "reporting-derived-measures" / "input" / "meta.studio.json"
    root = _load(InMemoryStringSource(path.read_text(encoding="utf-8"), "meta.studio.json"))

    def rows(name: str) -> list[str]:
        return [
            f"{f.name} {f.sub_type} {f.required} "
            + ("-" if f.type_source is None else f"{f.type_source.parent.name}.{f.type_source.name}")
            for f in report_shape(_object(root, name), root).fields
        ]

    assert rows("MemberUtilization") == [
        "memberId long False Member.id",
        "memberName string True Member.firstName",
        "weeklyCapacityHours decimal True Member.weeklyCapacityHours",
        "workedOnMonth date True -",
        "totalHours decimal True -",
        "billableHours decimal True -",
        "capacityHours decimal False -",
        "utilization decimal False -",
        "nonBillableHours decimal False -",
        "billableSharePct decimal False -",
    ]
    assert rows("ProjectBurn") == [
        "projectId long False Project.id",
        "projectBudget decimal False Project.budget",
        "cost decimal False -",
        "budgetBurn decimal False -",
    ]


# A joined dimension's required comes from the model, never from the join type the view lowering
# picks: a required, enforced belongs-to path onto a target that hides no rows. The shared table is the
# fixture's expected-report-required.json, which every port reads.
def test_a_dimensions_required_is_the_shared_tables() -> None:
    fixture = CORPUS.parent / "conformance" / "report-dimension-required-by-model"
    doc = json.loads((fixture / "expected-report-required.json").read_text())
    result = load_directory(fixture / "input")
    assert not result.errors, "\n".join(e.message for e in result.errors)
    report = next(
        c for c in result.root.children() if c.type == TYPE_OBJECT and c.resolution_key() == doc["report"]
    )
    shape = report_shape(cast(MetaObject, report), result.root)
    assert {f.name: f.required for f in shape.fields} == doc["required"]


def test_a_two_part_reference_hop_is_required_only_when_every_fk_column_is_effectively_required() -> None:
    slot = {
        "object.entity": {
            "name": "Slot",
            "children": [
                {"field.string": {"name": "zoneCode", "@required": True}},
                {"field.int": {"name": "slotNo", "@required": True}},
                {"field.string": {"name": "label", "@required": True}},
                {"identity.primary": {"name": "pk", "@fields": ["zoneCode", "slotNo"], "@generation": "assigned"}},
            ],
        }
    }
    booking = {
        "object.entity": {
            "name": "Booking",
            "children": [
                {"field.long": {"name": "id"}},
                {"field.string": {"name": "zoneCode", "@required": True}},
                {"field.int": {"name": "slotNo", "@required": True}},
                {"field.string": {"name": "valZoneCode", "@required": True}},
                {"field.int": {"name": "valSlotNo", "children": [{"validator.required": {}}]}},
                {"field.string": {"name": "optSecondZoneCode", "@required": True}},
                {"field.int": {"name": "optSecondSlotNo"}},
                {"field.string": {"name": "optFirstZoneCode"}},
                {"field.int": {"name": "optFirstSlotNo", "@required": True}},
                {"identity.primary": {"name": "pk", "@fields": ["id"]}},
                {"identity.reference": {"name": "fkSlot", "@fields": ["zoneCode", "slotNo"], "@references": "Slot"}},
                {
                    "identity.reference": {
                        "name": "fkValSlot",
                        "@fields": ["valZoneCode", "valSlotNo"],
                        "@references": "Slot",
                    }
                },
                {
                    "identity.reference": {
                        "name": "fkOptSecond",
                        "@fields": ["optSecondZoneCode", "optSecondSlotNo"],
                        "@references": "Slot",
                    }
                },
                {
                    "identity.reference": {
                        "name": "fkOptFirst",
                        "@fields": ["optFirstZoneCode", "optFirstSlotNo"],
                        "@references": "Slot",
                    }
                },
                {
                    "relationship.association": {
                        "name": "slot",
                        "@objectRef": "Slot",
                        "@cardinality": "one",
                        "@sourceRefField": "zoneCode",
                    }
                },
                {
                    "relationship.association": {
                        "name": "optSecondSlot",
                        "@objectRef": "Slot",
                        "@cardinality": "one",
                        "@sourceRefField": "optSecondZoneCode",
                    }
                },
                {"measure.aggregate": {"name": "bookings", "@agg": "count", "@of": "Booking.id"}},
                {"dimension.attribute": {"name": "bothReq", "@of": "Slot.label", "@via": "Booking.fkSlot"}},
                {"dimension.attribute": {"name": "validatorReq", "@of": "Slot.label", "@via": "Booking.fkValSlot"}},
                {"dimension.attribute": {"name": "optSecond", "@of": "Slot.label", "@via": "Booking.fkOptSecond"}},
                {"dimension.attribute": {"name": "optFirst", "@of": "Slot.label", "@via": "Booking.fkOptFirst"}},
                {"dimension.attribute": {"name": "relBothReq", "@of": "Slot.label", "@via": "Booking.slot"}},
                {"dimension.attribute": {"name": "relOptSecond", "@of": "Slot.label", "@via": "Booking.optSecondSlot"}},
            ],
        }
    }
    report = {
        "object.report": {
            "name": "BookingSlots",
            "@from": "Booking",
            "@dimensions": ["bothReq", "validatorReq", "optSecond", "optFirst", "relBothReq", "relOptSecond"],
            "@measures": ["bookings"],
        }
    }
    root = cast(MetaRoot, _load(_file("acme", [slot, booking, report])))
    req = _required_of(root, "BookingSlots")
    assert req["bothReq"] is True
    assert req["validatorReq"] is True
    assert req["optSecond"] is False
    assert req["optFirst"] is False
    assert req["relBothReq"] is True
    assert req["relOptSecond"] is False
