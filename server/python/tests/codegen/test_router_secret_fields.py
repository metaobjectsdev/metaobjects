"""#484 — a generated router ignores ``@formExclude`` / credential fields on write and never
returns a credential. Pins the generated shape; the HTTP behaviour is the api-contract
``secret-fields`` corpus (``tests/integration/test_api_contract_secret_fields.py``)."""
from __future__ import annotations

import json
import shutil
import tempfile
from pathlib import Path

from metaobjects import MetaDataLoader
from metaobjects.codegen.generators.router_generator import render_router
from metaobjects.codegen.runtime.decimal_wire import WireOutput, render_wire
from metaobjects.codegen.runtime.m2m_codegen import build_object_index
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.shared.base_types import TYPE_OBJECT


def _load(meta: dict) -> dict[str, MetaObject]:
    tmp = Path(tempfile.mkdtemp(prefix="router-secret-"))
    try:
        (tmp / "meta.json").write_text(json.dumps(meta))
        result = MetaDataLoader.from_directory(str(tmp))
        assert not result.errors, "; ".join(f"{e.code}: {e.message}" for e in result.errors)
        return {
            c.name: c for c in result.root.children()
            if c.type == TYPE_OBJECT and isinstance(c, MetaObject)
        }
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def _id() -> list[dict]:
    return [
        {"source.rdb": {"@table": "t"}},
        {"field.long": {"name": "id"}},
        {"identity.primary": {"name": "id", "@fields": "id", "@generation": "increment"}},
    ]


_META = {"metadata.root": {"package": "acme::secrets", "children": [
    {"object.entity": {"name": "Account", "children": [
        *_id(),
        {"field.string": {"name": "name", "@maxLength": 100}},
        {"field.string": {"name": "tokenHash", "@maxLength": 100, "@formExclude": True}},
        {"field.string": {"name": "pinHash", "@maxLength": 100, "children": [{"view.password": {}}]}},
    ]}},
    # The credential is inherited from the abstract base: the resolving read must see it.
    {"object.entity": {"name": "Base", "abstract": True, "children": [
        {"field.string": {"name": "secret", "@maxLength": 100, "children": [{"view.password": {}}]}},
    ]}},
    {"object.entity": {"name": "Child", "extends": "Base", "children": [
        *_id(),
        {"field.string": {"name": "label", "@maxLength": 100}},
    ]}},
    {"object.entity": {"name": "Plain", "children": [
        *_id(),
        {"field.string": {"name": "title", "@maxLength": 100}},
    ]}},
]}}

_E = _load(_META)
_INDEX = build_object_index(list(_E.values()))


def _router(name: str) -> str:
    out = render_router(_E[name], _INDEX)
    assert out is not None
    return out


def test_create_and_update_name_both_denied_fields() -> None:
    out = _router("Account")
    assert '_DENIED_FIELDS: frozenset[str] = frozenset({"tokenHash", "pinHash"})' in out
    # The strip sits in create AND update (PATCH + PUT share one handler), before validation.
    assert out.count("for _denied in _DENIED_FIELDS:") == 2
    create = out[out.index("def create_account("):out.index("def update_account(")]
    assert create.index("_DENIED_FIELDS") < create.index("AccountCreate(**dto)")
    update = out[out.index("def update_account("):out.index("def delete_account(")]
    assert update.index("_DENIED_FIELDS") < update.index("_REQUIRED_FIELDS")


def test_only_the_credential_is_hidden_on_read() -> None:
    out = _router("Account")
    assert 'hidden=("pinHash",)' in out
    assert '"tokenHash"' not in out.split("WireOutput(")[1].split(")")[0]


def test_inherited_credential_counts() -> None:
    out = _router("Child")
    assert '_DENIED_FIELDS: frozenset[str] = frozenset({"secret"})' in out
    assert 'hidden=("secret",)' in out


def test_model_with_neither_mark_is_unchanged() -> None:
    out = _router("Plain")
    assert "_DENIED_FIELDS" not in out
    assert "hidden=" not in out


def test_render_wire_drops_hidden_key_not_nulls_it() -> None:
    wire = WireOutput(hidden=("pinHash",))
    assert render_wire({"id": 1, "pinHash": None}, wire) == {"id": 1}
    assert render_wire([{"id": 1, "pinHash": "x"}], wire) == [{"id": 1}]


def test_render_wire_hides_a_credential_of_a_dataclass_or_mapping_row() -> None:
    import dataclasses
    from types import MappingProxyType

    from metaobjects.codegen.runtime.decimal_wire import WireOutput, render_wire

    @dataclasses.dataclass
    class Row:
        id: int
        pinHash: str

    wire = WireOutput(hidden=("pinHash",))
    assert render_wire(Row(1, "x"), wire) == {"id": 1}
    assert render_wire(MappingProxyType({"id": 1, "pinHash": "x"}), wire) == {"id": 1}


def test_credential_is_on_neither_filter_nor_sort_allowlist() -> None:
    """A credential marked @filterable/@sortable is not an allowlist member (it would be an
    eq/like/sort oracle); a normal @filterable field still is. The runtime then refuses an
    explicit request through the existing invalid_filter_field / invalid_sort paths."""
    from metaobjects.codegen.generators.filter_allowlist_generator import render_filter_allowlist

    meta = {"metadata.root": {"package": "acme::oracle", "children": [
        {"object.entity": {"name": "Member", "children": [
            *_id(),
            {"field.string": {"name": "name", "@maxLength": 100, "@filterable": True, "@sortable": True}},
            {"field.string": {"name": "pinHash", "@maxLength": 100, "@filterable": True,
                              "@sortable": True, "children": [{"view.password": {}}]}},
        ]}},
    ]}}
    entities = _load(meta)
    member = entities["Member"]
    index = build_object_index(list(entities.values()))

    allow = render_filter_allowlist(member, index)
    assert '"name"' in allow
    assert "pinHash" not in allow

    router = render_router(member, index)
    assert router is not None
    start = router.index("_SORT_ALLOWLIST: set[str]")
    sort_block = router[start:router.index("}", start)]
    assert '"name"' in sort_block
    assert "pinHash" not in sort_block


def _tph_meta(credential_first: bool) -> dict:
    plain = {"object.entity": {"name": "AThing", "extends": "Thing", "@discriminatorValue": "A", "children": [
        {"field.string": {"name": "token", "@maxLength": 100, "@filterable": True, "@sortable": True}},
        {"field.string": {"name": "label", "@maxLength": 100, "@filterable": True, "@sortable": True}},
    ]}}
    credential = {"object.entity": {"name": "BThing", "extends": "Thing", "@discriminatorValue": "B", "children": [
        {"field.string": {"name": "token", "@maxLength": 100, "children": [{"view.password": {}}]}},
    ]}}
    return {"metadata.root": {"package": "acme::tph", "children": [
        {"object.entity": {"name": "Thing", "@discriminator": "kind", "children": [
            *_id(),
            {"field.enum": {"name": "kind", "@values": ["A", "B"]}},
        ]}},
        *([credential, plain] if credential_first else [plain, credential]),
    ]}}


def test_a_column_any_sibling_subtype_hides_is_on_no_filter_or_sort_allowlist() -> None:
    """One table backs a TPH hierarchy: `token` a sibling subtype marks view.password is no
    filter or sort key on the base, nor on the subtype that declares it plain, whichever
    subtype is declared first."""
    from metaobjects.codegen.generators.filter_allowlist_generator import render_filter_allowlist

    for credential_first in (False, True):
        entities = _load(_tph_meta(credential_first))
        index = build_object_index(list(entities.values()))
        for name in ("Thing", "AThing", "BThing"):
            allow = render_filter_allowlist(entities[name], index)
            assert allow is None or "token" not in allow, (name, credential_first)
        allow = render_filter_allowlist(entities["AThing"], index)
        assert allow is not None and '"label"' in allow

        router = render_router(entities["Thing"], index)
        assert router is not None
        start = router.index("_SORT_ALLOWLIST: set[str]")
        sort_block = router[start:router.index("}", start)]
        assert '"label"' in sort_block
        assert "token" not in sort_block, credential_first


def test_secret_attr_without_view_password_hides_strips_and_excludes_from_allowlists() -> None:
    """P1: `@secret: true` on `field.*` (direct or inherited via `extends`) is a credential
    without needing `view.password`."""
    from metaobjects.codegen.generators.filter_allowlist_generator import render_filter_allowlist
    from metaobjects.meta.core.field.credential import is_credential_field

    meta = {
        "metadata.root": {
            "package": "acme::secrets",
            "children": [
                {"field.string": {"name": "SecretToken", "abstract": True, "@secret": True}},
                {
                    "object.entity": {
                        "name": "Account",
                        "children": [
                            {"source.rdb": {"@table": "accounts"}},
                            {"field.long": {"name": "id", "@filterable": True, "@sortable": True}},
                            {"field.string": {"name": "name", "@filterable": True, "@sortable": True}},
                            {"field.string": {"name": "apiKey", "@secret": True, "@filterable": True, "@sortable": True}},
                            {"field.string": {"name": "recoveryToken", "extends": "SecretToken", "@filterable": True, "@sortable": True}},
                            {"identity.primary": {"name": "id", "@fields": ["id"]}},
                        ],
                    }
                },
            ],
        }
    }
    entities = _load(meta)
    account = entities["Account"]
    assert is_credential_field(account.find_field("apiKey"))
    assert is_credential_field(account.find_field("recoveryToken"))
    assert not is_credential_field(account.find_field("name"))

    index = build_object_index(list(entities.values()))
    allow = render_filter_allowlist(account, index)
    assert allow is not None and '"name"' in allow
    assert "apiKey" not in allow and "recoveryToken" not in allow

    router = render_router(account, index)
    assert router is not None
    assert "apiKey" in router and "recoveryToken" in router
    start = router.index("_SORT_ALLOWLIST: set[str]")
    sort_block = router[start:router.index("}", start)]
    assert '"name"' in sort_block
    assert "apiKey" not in sort_block and "recoveryToken" not in sort_block


_REDACTED = "raise redacted from None"


def test_only_a_table_with_a_credential_redacts_database_errors() -> None:
    """The framework logs what a handler raises, and a driver's text can carry the row."""
    out = _router("Account")
    assert out.count('redacted_database_error("Account", exc)') == 3  # create, update, delete
    assert out.count(_REDACTED) == 3
    assert _router("Child").count(_REDACTED) == 3  # inherited credential
    assert "redacted" not in _router("Plain")


def test_a_credential_on_one_subtype_redacts_every_write_of_the_shared_table() -> None:
    def thing(name: str, value: str, field: dict) -> dict:
        return {"object.entity": {"name": name, "extends": "Thing", "@discriminatorValue": value, "children": [field]}}

    entities = _load({"metadata.root": {"package": "acme::secrets", "children": [
        {"object.entity": {"name": "Thing", "@discriminator": "kind", "children": [
            *_id(), {"field.enum": {"name": "kind", "@values": ["A", "B"]}},
        ]}},
        thing("AThing", "A", {"field.string": {"name": "memo", "@maxLength": 100}}),
        thing("BThing", "B", {"field.string": {"name": "token", "@maxLength": 100, "@secret": True}}),
    ]}})
    out = render_router(entities["Thing"], build_object_index(list(entities.values())))
    assert out is not None
    assert out.count(_REDACTED) == 6


def test_a_generated_handler_raises_the_database_error_without_its_text(tmp_path, monkeypatch) -> None:
    import importlib
    import sqlite3
    import sys

    import pytest

    from metaobjects.cli import main

    pytest.importorskip("fastapi")
    (tmp_path / "metaobjects").mkdir()
    (tmp_path / "metaobjects" / "meta.json").write_text(json.dumps(_META))
    (tmp_path / "metaobjects.config.yaml").write_text(
        "targets:\n  api:\n    outDir: gen_redact\n    generators: [entity, filter-allowlist, routes]\n"
    )
    monkeypatch.chdir(tmp_path)
    assert main(["gen"]) == 0
    monkeypatch.syspath_prepend(str(tmp_path))

    class Repo:
        def __init__(self, error: Exception) -> None:
            self.error = error

        def delete(self, _id: int) -> bool:
            raise self.error

    path = next((tmp_path / "gen_redact").rglob("account_router.py"))
    dotted = ".".join(path.relative_to(tmp_path).with_suffix("").parts)
    try:
        router = importlib.import_module(dotted)
        with pytest.raises(RuntimeError) as caught:
            router.delete_account(1, Repo(sqlite3.DatabaseError("Failing row contains (1, HUNTER2)")))
        assert str(caught.value).startswith("Account write failed: DatabaseError.")
        assert "HUNTER2" not in str(caught.value) and caught.value.__suppress_context__
        with pytest.raises(LookupError, match="the application's own"):
            router.delete_account(1, Repo(LookupError("the application's own")))
    finally:
        for name in [m for m in sys.modules if m.split(".")[0] == "gen_redact"]:
            del sys.modules[name]
