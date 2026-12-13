"""A multi-row read looks only at the columns its decode can change (``decoded_fields``), and a
column name is worked out once. Both must answer as the full per-value decode does, for every
field subtype and engine, and neither may outlive a metadata change or hold a model."""

from __future__ import annotations

import gc
import json
import weakref
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from typing import Any
from uuid import UUID

import pytest

from metaobjects.loader.meta_data_loader import MetaDataLoader
from metaobjects.loader.sources import InMemoryStringSource
from metaobjects.meta.core.field import field_constants as fc
from metaobjects.naming import to_snake_case
from metaobjects.runtime.dialect import MYSQL, POSTGRES, SQLITE, Dialect
from metaobjects.runtime.values import column_of, decode_read_row, decoded_fields

VALUE_OBJECTS: list[dict[str, Any]] = [
    {"object.value": {"name": "Plain", "children": [{"field.string": {"name": "label"}}]}},
    {"object.value": {"name": "Timed", "children": [{"field.duration": {"name": "span"}}]}},
    {"object.value": {"name": "Outer", "children": [{"field.object": {"name": "timed", "@objectRef": "Timed"}}]}},
]

#: One or more fields of every subtype: the extra attributes, and a stored value to read.
FIELDS: dict[str, tuple[str, dict[str, Any], Any]] = {
    "s": (fc.FIELD_SUBTYPE_STRING, {}, "x"),
    "sArr": (fc.FIELD_SUBTYPE_STRING, {"isArray": True}, '["x"]'),
    "i": (fc.FIELD_SUBTYPE_INT, {}, 1),
    "l": (fc.FIELD_SUBTYPE_LONG, {}, 1),
    "d": (fc.FIELD_SUBTYPE_DOUBLE, {}, 1.5),
    "f": (fc.FIELD_SUBTYPE_FLOAT, {}, 1.5),
    "b": (fc.FIELD_SUBTYPE_BOOLEAN, {}, 1),
    "dt": (fc.FIELD_SUBTYPE_DATE, {}, date(2026, 1, 2)),
    "ts": (fc.FIELD_SUBTYPE_TIMESTAMP, {}, datetime(2026, 1, 2, tzinfo=timezone.utc)),
    "tm": (fc.FIELD_SUBTYPE_TIME, {}, time(1, 2)),
    "dec": (fc.FIELD_SUBTYPE_DECIMAL, {"@precision": 9, "@scale": 2}, Decimal("3.00")),
    "cur": (fc.FIELD_SUBTYPE_CURRENCY, {"@currency": "USD"}, Decimal("300")),
    "u": (fc.FIELD_SUBTYPE_UUID, {}, UUID("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")),
    "uri": (fc.FIELD_SUBTYPE_URI, {}, "https://example.com/"),
    "ip": (fc.FIELD_SUBTYPE_INET, {}, "10.0.0.1"),
    "dur": (fc.FIELD_SUBTYPE_DURATION, {}, timedelta(minutes=90)),
    "e": (fc.FIELD_SUBTYPE_ENUM, {"@values": ["A", "B"]}, "A"),
    "eInt": (fc.FIELD_SUBTYPE_ENUM, {"@values": ["A", "B"], "@intValueMap": {"A": 1, "B": 2}}, 2),
    "eStr": (fc.FIELD_SUBTYPE_ENUM, {"@values": ["A", "B"], "@stringValueMap": {"A": "a-1", "B": "b-1"}}, "b-1"),
    "plain": (fc.FIELD_SUBTYPE_OBJECT, {"@objectRef": "Plain"}, {"label": "PT90M"}),
    "timed": (fc.FIELD_SUBTYPE_OBJECT, {"@objectRef": "Timed"}, {"span": "PT90M"}),
    "outer": (fc.FIELD_SUBTYPE_OBJECT, {"@objectRef": "Outer"}, {"timed": {"span": "PT90M"}}),
    "m": (fc.FIELD_SUBTYPE_MAP, {"@objectRef": "Timed"}, {"k": {"span": "PT90M"}}),
}


def _entity(fields: dict[str, tuple[str, dict[str, Any], Any]] | None = None) -> Any:
    children: list[dict[str, Any]] = [{"source.rdb": {}}, {"field.long": {"name": "id"}}]
    for name, (sub, attrs, _) in (FIELDS if fields is None else fields).items():
        children.append({f"field.{sub}": {"name": name, **attrs}})
    children.append({"identity.primary": {"name": "pk", "@fields": ["id"]}})
    model = {"metadata.root": {"package": "acme", "children": [
        *VALUE_OBJECTS, {"object.entity": {"name": "Item", "children": children}}]}}
    result = MetaDataLoader().load([InMemoryStringSource(json.dumps(model), "test.json")])
    assert result.errors == []
    return next(c for c in result.root.children() if c.name == "Item")


def test_the_sample_covers_every_subtype() -> None:
    assert {sub for sub, _, _ in FIELDS.values()} == {*fc.FIELD_SUBTYPES, fc.FIELD_SUBTYPE_ENUM} - {"base"}


@pytest.mark.parametrize("dialect", [POSTGRES, SQLITE, MYSQL], ids=lambda d: type(d).__name__)
@pytest.mark.parametrize("name", list(FIELDS))
def test_a_row_reads_as_the_full_decode_reads_it(name: str, dialect: Dialect) -> None:
    fields = _entity().fields()
    row = {"unmapped": 7, name: FIELDS[name][2]}
    try:
        expected: Any = decode_read_row({f.name: f for f in fields}, row, dialect)
    except (TypeError, ValueError) as e:  # a value this engine never stores
        with pytest.raises(type(e)):
            decode_read_row(decoded_fields(fields, dialect), row, dialect)
        return
    out = decode_read_row(decoded_fields(fields, dialect), row, dialect)
    assert out == expected
    assert {k: type(v) for k, v in out.items()} == {k: type(v) for k, v in expected.items()}


def test_only_the_columns_a_decode_can_change_are_kept() -> None:
    assert set(decoded_fields(_entity().fields(), POSTGRES)) == {
        "cur", "dur", "e", "eInt", "eStr", "timed", "outer", "m",
    }


def test_a_reloaded_model_answers_for_itself() -> None:
    first = _entity({"state": (fc.FIELD_SUBTYPE_STRING, {"@column": "st"}, None)})
    second = _entity({"state": FIELDS["eInt"][:2] + (None,)})
    assert [column_of(f) for f in first.fields()] == ["id", "st"]
    assert [column_of(f) for f in second.fields()] == ["id", "state"]
    assert decode_read_row(decoded_fields(first.fields()), {"state": 2}) == {"state": 2}
    assert decode_read_row(decoded_fields(second.fields()), {"state": 2}) == {"state": "B"}


def test_column_names_are_bounded_and_follow_the_strategy() -> None:
    field = next(f for f in _entity().fields() if f.name == "eInt")
    for _ in range(2):
        assert column_of(field, "snake_case") == "e_int"
        assert column_of(field, "literal") == "eInt"
    assert to_snake_case.cache_info().maxsize is not None


def test_a_discarded_model_is_not_kept_alive() -> None:
    entity = _entity()
    for f in entity.fields():
        column_of(f)
    decode_read_row(decoded_fields(entity.fields()), {"eInt": 1})
    ref = weakref.ref(entity)
    del entity, f
    gc.collect()
    assert ref() is None
