"""``field_names_of`` keeps a field's model, JSON, column and code names apart (ADR-0079)."""
from __future__ import annotations

from pathlib import Path


def test_field_names_of_separates_all_four_namespaces() -> None:
    from metaobjects import load_uris
    from metaobjects.codegen.field_names import FieldNames, field_names_of
    from metaobjects.meta.core.object.meta_object import MetaObject
    from metaobjects.shared.base_types import TYPE_OBJECT

    model_path = Path(__file__).parents[4] / "fixtures" / "json-name-conformance" / "full-surface" / "model" / "meta.json-name-full.json"
    loaded = load_uris([model_path.as_uri()])
    assert not loaded.errors, [e.message for e in loaded.errors]
    record = next(c for c in loaded.root.children() if c.type == TYPE_OBJECT and isinstance(c, MetaObject) and c.name == "Record")
    by_name = {f.name: f for f in record.fields()}

    ct = field_names_of(by_name["contentType"])
    assert ct == FieldNames(
        model="contentType",
        json="content-type",
        json_lit='"content-type"',
        column="content_type",
        code="contentType",
    )

    cls_field = field_names_of(by_name["class"])
    assert cls_field == FieldNames(
        model="class",
        json="secret_key",
        json_lit='"secret_key"',
        column="class",
        code="class_",
    )
