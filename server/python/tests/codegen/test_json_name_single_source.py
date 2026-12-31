"""Single-source guard for ``@jsonName`` (ADR-0079):

Scans ``server/python/src/metaobjects/`` and asserts that ONLY ``meta/core/field/meta_field.py``
(plus the constant definition in ``meta/core/field/field_constants.py`` and the schema registration
in ``core_types.py``) reads ``FIELD_ATTR_JSON_NAME`` or the literal ``"jsonName"``.

Every other layer — loader validation, codegen, runtime, render — must go through
``MetaField.effective_json_name`` / ``field_names_of(field)`` / ``json_name_of(field)``.
"""
from __future__ import annotations

import re
from pathlib import Path

SRC_ROOT = Path(__file__).parents[2] / "src" / "metaobjects"

ALLOWED_FILES: frozenset[str] = frozenset({
    "core_types.py",
    "meta/core/field/field_constants.py",
    "meta/core/field/meta_field.py",
})

_PATTERN = re.compile(r'\bFIELD_ATTR_JSON_NAME\b|["\']jsonName["\']')


def test_only_meta_field_reads_json_name_attribute() -> None:
    offenders: list[str] = []
    for path in sorted(SRC_ROOT.rglob("*.py")):
        rel = path.relative_to(SRC_ROOT).as_posix()
        if rel in ALLOWED_FILES:
            continue
        text = path.read_text(encoding="utf-8")
        for lineno, line in enumerate(text.splitlines(), start=1):
            stripped = line.lstrip()
            if stripped.startswith("#"):
                continue
            if _PATTERN.search(line):
                offenders.append(f"{rel}:{lineno}: {line.strip()}")
    assert not offenders, (
        "Only meta/core/field/meta_field.py may read FIELD_ATTR_JSON_NAME / 'jsonName'; "
        "route callers through MetaField.effective_json_name or field_names_of(field):\n"
        + "\n".join(offenders)
    )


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
