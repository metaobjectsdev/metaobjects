"""ADR-0074: @appendOnly on object.entity in Python codegen, runtime ObjectManager, and model rules.

Drives fixtures/codegen-noop/append-only/ (`without/` vs `with/`), plus TPH shared-table,
inherited @appendOnly, runtime ObjectManager refusal, and the append-only-cascade-delete rule.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from metaobjects import MetaDataLoader
from metaobjects.codegen.generator import GenConfig, GenContext
from metaobjects.codegen.generators.entity_model import EntityModelGenerator
from metaobjects.codegen.generators.filter_allowlist_generator import filter_allowlist_generator
from metaobjects.codegen.generators.router_generator import router_generator
from metaobjects.meta.core.object.append_only import (
    APPEND_ONLY_CASCADE_DELETE_RULE,
    WARN_APPEND_ONLY_CASCADE_DELETE,
    is_append_only,
)
from metaobjects.meta.core.object.meta_object import MetaObject
from metaobjects.model_rules import MODEL_RULE_SEVERITY_WARN, ModelRuleContext
from metaobjects.runtime.object_manager import ObjectManager
from metaobjects.shared.base_types import TYPE_OBJECT
from tests.proof import prove_case

_FIXTURE_DIR = Path(__file__).parents[4] / "fixtures" / "codegen-noop" / "append-only"


def _run_all(root: Any) -> dict[str, str]:
    entities = [c for c in root.children() if c.type == TYPE_OBJECT and isinstance(c, MetaObject)]
    ctx = GenContext(
        entities=entities,
        config=GenConfig(out_dir="/unused"),
        matches=lambda _o: True,
        warn=lambda _m: None,
        loaded_root=root,
    )
    out: dict[str, str] = {}
    for g in (EntityModelGenerator(), filter_allowlist_generator(), router_generator()):
        for f in g.generate(ctx):
            out[f.path] = f.content
    return out


def test_codegen_noop_fixture_keeps_note_byte_identical_and_drops_entry_update_and_delete() -> None:
    without = MetaDataLoader.from_directory(str(_FIXTURE_DIR / "without"), strict=True)
    with_word = MetaDataLoader.from_directory(str(_FIXTURE_DIR / "with"), strict=True)
    assert not without.errors
    assert not with_word.errors

    off = _run_all(without.root)
    on = _run_all(with_word.root)

    # Every file for Note (without @appendOnly) is byte-identical.
    for path, content in off.items():
        if "note" in path.lower():
            assert on[path] == content, path

    # Entry omits EntryPatch, drops repo update/delete, and answers 405 on PATCH/PUT/DELETE.
    entry_model = next(v for k, v in on.items() if k.endswith("Entry.py"))
    assert "class EntryCreate(" in entry_model
    assert "class EntryPatch(" not in entry_model

    entry_router = next(v for k, v in on.items() if k.endswith("entry_router.py"))
    assert '@router.post(' in entry_router
    assert '"error": "method_not_allowed"' in entry_router
    assert "status_code=405" in entry_router
    assert "def update(self," not in entry_router
    assert "def delete(self," not in entry_router
    prove_case("codegen-noop/append-only")


def test_shared_table_tph_and_inherited_append_only_drop_updates_and_deletes(tmp_path: Path) -> None:
    model = {
        "metadata.root": {
            "package": "acme",
            "children": [
                {
                    "object.entity": {
                        "name": "BaseEvent",
                        "@discriminator": "kind",
                        "children": [
                            {"source.rdb": {"@table": "events"}},
                            {"field.long": {"name": "id"}},
                            {"field.enum": {"name": "kind", "@required": True, "@values": ["LOGIN", "LOGOUT"]}},
                            {"identity.primary": {"name": "pk", "@fields": ["id"], "@generation": "increment"}},
                        ],
                    }
                },
                {
                    "object.entity": {
                        "name": "Login",
                        "extends": "BaseEvent",
                        "@discriminatorValue": "LOGIN",
                        "@appendOnly": True,
                        "children": [{"field.string": {"name": "actor", "@required": True}}],
                    }
                },
                {
                    "object.entity": {
                        "name": "Logout",
                        "extends": "BaseEvent",
                        "@discriminatorValue": "LOGOUT",
                        "children": [{"field.string": {"name": "reason"}}],
                    }
                },
            ],
        }
    }
    (tmp_path / "meta.events.json").write_text(json.dumps(model), encoding="utf-8")
    loaded = MetaDataLoader.from_directory(str(tmp_path), strict=True)
    assert not loaded.errors
    by_name = {c.name: c for c in loaded.root.children() if isinstance(c, MetaObject)}
    assert is_append_only(by_name["BaseEvent"], loaded.root)
    assert is_append_only(by_name["Login"], loaded.root)
    assert is_append_only(by_name["Logout"], loaded.root)

    files = _run_all(loaded.root)
    router = next(v for k, v in files.items() if k.endswith("base_event_router.py"))
    assert '"error": "method_not_allowed"' in router
    assert "def update(self, subtype:" not in router
    assert "def delete(self, subtype:" not in router


def test_runtime_object_manager_refuses_update_and_delete(tmp_path: Path) -> None:
    model = {
        "metadata.root": {
            "package": "acme",
            "children": [
                {
                    "object.entity": {
                        "name": "AuditEntry",
                        "@appendOnly": True,
                        "children": [
                            {"source.rdb": {"@table": "audit_entries"}},
                            {"field.long": {"name": "id"}},
                            {"field.string": {"name": "message", "@required": True}},
                            {"identity.primary": {"name": "pk", "@fields": ["id"], "@generation": "increment"}},
                        ],
                    }
                }
            ],
        }
    }
    (tmp_path / "meta.audit.json").write_text(json.dumps(model), encoding="utf-8")
    loaded = MetaDataLoader.from_directory(str(tmp_path), strict=True)

    class _DummyManager(ObjectManager):
        def find_by_id(self, entity_name: str, id_value: Any) -> dict[str, Any] | None:
            return None

        def find_many(self, entity_name: str, *args: Any, **kwargs: Any) -> list[dict[str, Any]]:
            return []

        def count(self, entity_name: str, *args: Any, **kwargs: Any) -> int:
            return 0

        def find_related(self, *args: Any, **kwargs: Any) -> list[dict[str, Any]]:
            return []

        def relate(self, *args: Any, **kwargs: Any) -> None:
            return None

        def transaction(self) -> Any:
            return None

        def _insert_row(self, entity: MetaObject, entity_name: str, data: dict[str, Any]) -> dict[str, Any]:
            return {"id": 1, **data}

        def _update_row(self, *args: Any, **kwargs: Any) -> dict[str, Any] | None:
            raise AssertionError("should never reach _update_row")

        def _update_rows(self, *args: Any, **kwargs: Any) -> int:
            raise AssertionError("should never reach _update_rows")

        def _delete_row(self, *args: Any, **kwargs: Any) -> bool:
            raise AssertionError("should never reach _delete_row")

    om = _DummyManager(loaded.root)
    assert om.create("AuditEntry", {"message": "ok"})["id"] == 1
    with pytest.raises(ValueError, match="@appendOnly"):
        om.update("AuditEntry", 1, {"message": "nope"})
    with pytest.raises(ValueError, match="@appendOnly"):
        om.delete("AuditEntry", 1)
    with pytest.raises(ValueError, match="@appendOnly"):
        om.update_many("AuditEntry", {"id": 1}, {"message": "nope"})


def test_cascade_delete_rule_advises_without_error(tmp_path: Path) -> None:
    model = {
        "metadata.root": {
            "package": "acme",
            "children": [
                {
                    "object.entity": {
                        "name": "Account",
                        "children": [
                            {"field.long": {"name": "id"}},
                            {"identity.primary": {"name": "pk", "@fields": ["id"]}},
                            {
                                "relationship.composition": {
                                    "name": "entries",
                                    "@objectRef": "AuditEntry",
                                    "@cardinality": "many",
                                }
                            },
                        ],
                    }
                },
                {
                    "object.entity": {
                        "name": "AuditEntry",
                        "@appendOnly": True,
                        "children": [
                            {"field.long": {"name": "id"}},
                            {"field.long": {"name": "accountId", "@required": True}},
                            {"identity.primary": {"name": "pk", "@fields": ["id"]}},
                            {
                                "identity.reference": {
                                    "name": "accountRef",
                                    "@fields": ["accountId"],
                                    "@references": "Account",
                                }
                            },
                        ],
                    }
                },
            ],
        }
    }
    (tmp_path / "meta.audit.json").write_text(json.dumps(model), encoding="utf-8")
    loaded = MetaDataLoader.from_directory(str(tmp_path), strict=True)
    assert not loaded.errors
    findings = APPEND_ONLY_CASCADE_DELETE_RULE.check(loaded.root, ModelRuleContext())
    assert len(findings) == 1
    assert findings[0].severity == MODEL_RULE_SEVERITY_WARN
    assert findings[0].code == WARN_APPEND_ONLY_CASCADE_DELETE


@pytest.mark.parametrize("table", [{"@table": "orders"}, {}])
@pytest.mark.parametrize("mark_on", ["Order", "OrderListing"])
def test_an_extension_with_only_a_replica_view_shares_its_bases_table(
    tmp_path: Path, mark_on: str, table: dict[str, str]
) -> None:
    def marked(name: str) -> dict[str, bool]:
        return {"@appendOnly": True} if name == mark_on else {}

    replica = {"name": "listing", "@role": "replica", "@kind": "view", "@view": "v_order_listing"}
    order = {
        "name": "Order",
        **marked("Order"),
        "children": [
            {"source.rdb": {"name": "store", **table}},
            {"field.long": {"name": "id"}},
            {"field.string": {"name": "code", "@required": True}},
            {"identity.primary": {"name": "pk", "@fields": ["id"], "@generation": "increment"}},
        ],
    }
    listing = {
        "name": "OrderListing",
        "extends": "Order",
        **marked("OrderListing"),
        "children": [{"source.rdb": replica}],
    }
    model = {
        "metadata.root": {
            "package": "acme",
            "children": [{"object.entity": order}, {"object.entity": listing}],
        }
    }
    (tmp_path / "meta.orders.json").write_text(json.dumps(model), encoding="utf-8")
    loaded = MetaDataLoader.from_directory(str(tmp_path), strict=True)
    assert not loaded.errors
    by_name = {c.name: c for c in loaded.root.children() if isinstance(c, MetaObject)}
    assert is_append_only(by_name["Order"], loaded.root)
    assert is_append_only(by_name["OrderListing"], loaded.root)
    router = next(v for k, v in _run_all(loaded.root).items() if k.endswith("/order_router.py") or k == "order_router.py")
    assert '"error": "method_not_allowed"' in router
