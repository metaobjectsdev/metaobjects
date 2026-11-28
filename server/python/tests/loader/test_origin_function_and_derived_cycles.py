"""rc.21 part B: ``origin.function`` signature rules and derived-field cycles.

The conformance corpus gates the identifier rule and the happy path
(``error-origin-function-free-sql``, ``projection-view-vocabulary-rc21``,
``error-origin-computed-cycle``); this file pins the rest of what the TypeScript loader refuses.
"""
from __future__ import annotations

import json
import tempfile
from pathlib import Path

from metaobjects import MetaDataLoader
from metaobjects.errors import ErrorCode

from ..conformance.conformance_adapter import _resolve_providers

_PROVIDERS = _resolve_providers(["metaobjects-core-types", "metaobjects-db", "metaobjects-view-expressions"])


def _customer(extra: list[object]) -> dict[str, object]:
    return {"object.entity": {"name": "Customer", "children": [
        {"source.rdb": {"@table": "customers", "@role": "primary"}},
        {"source.rdb": {"@kind": "view", "@view": "v_customers", "@role": "replica"}},
        {"field.long": {"name": "id"}},
        {"field.string": {"name": "zip"}},
        {"identity.primary": {"name": "id", "@fields": "id"}},
        *extra,
    ]}}


def _load(extra: list[object]):
    doc = {"metadata.root": {"package": "t::fn", "children": [_customer(extra)]}}
    with tempfile.TemporaryDirectory() as tmp:
        (Path(tmp) / "meta.fn.json").write_text(json.dumps(doc))
        return MetaDataLoader.from_directory(tmp, providers=_PROVIDERS, strict=True)


def _fn(name: str, **attrs: object) -> dict[str, object]:
    return {"field.string": {"name": name, "children": [{"origin.function": {
        "@function": "tier_of", "@args": ["id", "zip"], "@params": ["long", "string"],
        "@returns": "string", **attrs}}]}}


def _messages(result) -> list[str]:
    return [e.message for e in result.errors if e.code == ErrorCode.ERR_INVALID_ORIGIN]


def test_a_well_formed_function_loads_clean() -> None:
    assert _load([_fn("tier")]).errors == []


def test_args_naming_no_field_is_refused() -> None:
    msgs = _messages(_load([_fn("tier", **{"@args": ["id", "nope"]})]))
    assert any('@args names "nope", which is not a field of "Customer"' in m for m in msgs)


def test_params_must_match_args_in_count_and_type() -> None:
    assert any("declares 1 parameter type(s) for 2 argument(s)" in m
               for m in _messages(_load([_fn("tier", **{"@params": ["long"]})])))
    assert any('argument 2 "zip" is a field.string, but parameter 2 is declared long' in m
               for m in _messages(_load([_fn("tier", **{"@params": ["long", "long"]})])))


def test_returns_must_be_the_fields_type() -> None:
    assert any("@returns long, but the field is field.string" in m
               for m in _messages(_load([_fn("tier", **{"@returns": "long"})])))


def test_a_function_and_a_computed_field_that_feed_each_other_are_a_cycle() -> None:
    computed = {"field.string": {"name": "b", "children": [
        {"origin.computed": {"@expr": {"field": "a"}}}]}}
    fn = {"field.string": {"name": "a", "children": [{"origin.function": {
        "@function": "f", "@args": ["b"], "@params": ["string"], "@returns": "string"}}]}}
    msgs = _messages(_load([fn, computed]))
    assert any("a derived field depends on itself through a → b → a" in m for m in msgs), msgs
