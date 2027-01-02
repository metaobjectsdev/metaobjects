"""A ``view.*`` child directly under ``group.views`` is refused with ``ERR_CHILD_NOT_ALLOWED``
in both default (non-strict) and strict loads, naming the view, group and object and telling
the author to declare the view under its field and name it in ``@views``. A view declared
under its field keeps working in both modes.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from metaobjects import load_directory
from metaobjects.core_types import core_provider  # noqa: F401  — side-effect registration
from metaobjects.loader.meta_data_loader import MetaDataFormat, MetaDataLoader

_FIXTURE = (
    Path(__file__).resolve().parents[4]
    / "fixtures"
    / "conformance"
    / "error-group-view-child-not-allowed"
)

_VALID_VIEW_UNDER_FIELD = json.dumps(
    {
        "metadata.root": {
            "package": "demo",
            "children": [
                {
                    "object.entity": {
                        "name": "Order",
                        "children": [
                            {"field.long": {"name": "id"}},
                            {
                                "identity.primary": {
                                    "name": "pk",
                                    "@fields": ["id"],
                                    "@generation": "increment",
                                }
                            },
                            {
                                "field.string": {
                                    "name": "code",
                                    "children": [{"view.text": {"name": "summary"}}],
                                }
                            },
                            {
                                "group.views": {
                                    "name": "list",
                                    "@views": ["code.summary"],
                                }
                            },
                        ],
                    }
                }
            ],
        }
    }
)


def _expected_doc() -> dict:
    return json.loads((_FIXTURE / "expected-errors.json").read_text())


@pytest.mark.parametrize("strict", [False, True])
def test_view_under_group_views_is_refused_once(strict: bool) -> None:
    doc = _expected_doc()
    expected = [(e["code"], e["source"]["jsonPath"]) for e in doc["errors"]]
    result = load_directory(_FIXTURE / "input", strict=strict)
    actual = [(e.code.name, getattr(e.envelope, "json_path", None)) for e in result.errors]
    assert actual == expected
    msg = result.errors[0].message
    for needle in doc["errors"][0]["messageIncludes"]:
        assert needle in msg, f"expected {needle!r} in {msg!r}"


@pytest.mark.parametrize("strict", [False, True])
def test_view_under_field_still_loads(strict: bool) -> None:
    result = MetaDataLoader.from_string(
        _VALID_VIEW_UNDER_FIELD, format=MetaDataFormat.JSON, strict=strict
    )
    assert result.errors == []
