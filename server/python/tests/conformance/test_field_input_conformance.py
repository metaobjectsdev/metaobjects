"""Cross-port corpus ``fixtures/field-input-conformance/``: which fields take caller input
on create and on update."""
from __future__ import annotations

import json
from pathlib import Path

from metaobjects import MetaDataLoader, takes_input
from tests.proof import prove_case

CORPUS = next(
    p / "fixtures" / "field-input-conformance"
    for p in Path(__file__).resolve().parents
    if (p / "fixtures" / "field-input-conformance").is_dir()
)
EXPECTED = json.loads((CORPUS / "expected.json").read_text())


def test_every_field_matches_expected() -> None:
    result = MetaDataLoader.from_string((CORPUS / "model.json").read_text())
    assert not result.errors
    objects = {o.name: o for o in result.root.own_children() if o.type == "object"}

    for row in EXPECTED["cases"]:
        obj = objects[row["object"]]
        field = next((c for c in obj.children() if c.type == "field" and c.name == row["field"]), None)
        assert field is not None, f"missing {row['object']}.{row['field']}"
        label = f"{row['object']}.{row['field']}"
        assert takes_input(field, "create") is row["create"], f"{label} create"
        assert takes_input(field, "update") is row["update"], f"{label} update"
        assert takes_input(field, "create", obj) is row["create"], f"{label} create (owner)"
        assert takes_input(field, "update", obj) is row["update"], f"{label} update (owner)"
    prove_case("field-input-conformance/expected")
