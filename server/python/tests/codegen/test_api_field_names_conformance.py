"""Python lane of ``fixtures/api-field-names-conformance``: loads, generates (entity models,
names, routers), imports & lints with ruff, checks database column names, round-trips JSON
preserving original wire names, and refuses post-escape attribute collisions naming both fields."""
from __future__ import annotations

import importlib
import json
import runpy
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from metaobjects import load_uris
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generators.entity_model import entity_model
from metaobjects.codegen.generators.filter_allowlist_generator import filter_allowlist_generator
from metaobjects.codegen.generators.names_generator import names_generator
from metaobjects.codegen.generators.router_generator import router_generator
from metaobjects.codegen.runner import run_gen
from tests.proof import prove_case

CORPUS = Path(__file__).parents[4] / "fixtures" / "api-field-names-conformance"
PAYLOAD: dict[str, Any] = json.loads((CORPUS / "payload.json").read_text(encoding="utf-8"))


def test_loads_generates_compiles_and_round_trips_original_wire_names(tmp_path: Path) -> None:
    model_path = CORPUS / "model" / "meta.api-fields.json"
    loaded = load_uris([model_path.as_uri()])
    assert not loaded.errors, [e.message for e in loaded.errors]

    out = tmp_path / "gen"
    run_gen(
        GenConfig(out_dir=str(out), output_layout="package"),
        loaded.root,
        generators=[entity_model(), names_generator(), filter_allowlist_generator(), router_generator()],
    )

    # Check every generated file compiles cleanly and has no undefined names via ruff.
    py_files = sorted(out.rglob("*.py"))
    assert py_files
    ruff = subprocess.run(
        [sys.executable, "-m", "ruff", "check", "--select", "F821", str(out)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert ruff.returncode == 0, f"ruff failed:\n{ruff.stdout}\n{ruff.stderr}"

    sys.path.insert(0, str(out))
    try:
        item_mod = importlib.import_module("acme.api.Item")
        record_mod = importlib.import_module("acme.api.Record")
        importlib.import_module("acme.api.record_router")

        item_cls = item_mod.Item
        item = item_cls.model_validate_json(json.dumps(PAYLOAD["Item"]))
        assert json.loads(item.model_dump_json()) == PAYLOAD["Item"]
        assert json.loads(item.model_dump_json(by_alias=True)) == PAYLOAD["Item"]
        # Create wire shape also accepts original wire names and round-trips them.
        item_create = item_mod.ItemCreate.model_validate_json(json.dumps(PAYLOAD["Item"]))
        assert json.loads(item_create.model_dump_json()) == PAYLOAD["Item"]

        record_cls = record_mod.Record
        record = record_cls.model_validate_json(json.dumps(PAYLOAD["Record"]))
        assert json.loads(record.model_dump_json()) == PAYLOAD["Record"]
        assert json.loads(record.model_dump_json(by_alias=True)) == PAYLOAD["Record"]

        # Database columns stay as written.
        names_file = out / "acme" / "api" / "record_names.py"
        consts = runpy.run_path(str(names_file))
        cols_by_field = consts["RECORD_COLUMNS_BY_FIELD"]
        for field_name, expected_col in PAYLOAD["expectedColumns"].items():
            assert cols_by_field[field_name] == expected_col
    finally:
        sys.path.remove(str(out))
        for mod_name in list(sys.modules):
            if mod_name == "acme" or mod_name.startswith("acme."):
                del sys.modules[mod_name]
    prove_case("api-field-names-conformance/payload")


def test_router_keeps_wire_names_of_aliased_members_only_a_nested_value_object_has(tmp_path: Path) -> None:
    fastapi = pytest.importorskip("fastapi")
    testclient = pytest.importorskip("fastapi.testclient")
    model = {"metadata.root": {"package": "acme::nested", "children": [
        {"object.value": {"name": "Envelope", "children": [
            {"field.string": {"name": "from", "@required": True}},
        ]}},
        {"object.entity": {"name": "Mail", "children": [
            {"source.rdb": {"@table": "mails"}},
            {"field.long": {"name": "id"}},
            {"field.object": {"name": "envelope", "@objectRef": "Envelope", "@storage": "jsonb"}},
            {"identity.primary": {"name": "id", "@fields": ["id"], "@generation": "increment"}},
        ]}},
    ]}}
    model_path = tmp_path / "meta.nested.json"
    model_path.write_text(json.dumps(model), encoding="utf-8")
    loaded = load_uris([model_path.as_uri()])
    assert not loaded.errors, [e.message for e in loaded.errors]
    out = tmp_path / "gen"
    run_gen(
        GenConfig(out_dir=str(out), output_layout="package"),
        loaded.root,
        generators=[entity_model(), filter_allowlist_generator(), router_generator()],
    )

    received: list[dict[str, Any]] = []

    class Repo:
        def create(self, dto: dict[str, Any]) -> dict[str, Any]:
            received.append(dto)
            return {"id": 1, **dto}

    sys.path.insert(0, str(out))
    try:
        router_mod = importlib.import_module("acme.nested.mail_router")
        app = fastapi.FastAPI()
        app.include_router(router_mod.router)
        app.dependency_overrides[router_mod.get_repository] = Repo
        response = testclient.TestClient(app).post(router_mod.router.prefix, json={"envelope": {"from": "a@b.c"}})
        assert response.status_code == 201, response.text
        assert received == [{"envelope": {"from": "a@b.c"}}]
    finally:
        sys.path.remove(str(out))
        for mod_name in list(sys.modules):
            if mod_name == "acme" or mod_name.startswith("acme."):
                del sys.modules[mod_name]


@pytest.mark.parametrize(
    ("fixture", "first", "second", "target"),
    [
        ("class-escape-collision.json", "class", "class_", "class_"),
        ("from-escape-collision.json", "from", "from_", "from_"),
        ("underscore-escape-collision.json", "_links", "links_", "links_"),
    ],
)
def test_refuses_post_escape_member_collision_naming_both_fields(
    tmp_path: Path, fixture: str, first: str, second: str, target: str
) -> None:
    loaded = load_uris([(CORPUS / "collisions" / fixture).as_uri()])
    assert not loaded.errors, [e.message for e in loaded.errors]

    with pytest.raises(ValueError) as exc:
        run_gen(
            GenConfig(out_dir=str(tmp_path / "gen"), output_layout="package"),
            loaded.root,
            generators=[entity_model()],
        )
    msg = str(exc.value)
    assert f'"{first}"' in msg, msg
    assert f'"{second}"' in msg, msg
    assert f'attribute "{target}"' in msg, msg
    assert (
        "Rename one if the names are yours. "
        "If they come from an outside API, rename one field in the model and set @jsonName on it to keep its JSON name."
    ) in msg, msg


def test_provided_vo_validator_reads_escaped_attributes_and_falls_back_to_raw(tmp_path: Path) -> None:
    """Hand-written @provided value object using escaped Python attributes (``from_``, ``links_``)
    passes validation, rejects invalid values, and still accepts a legacy class with the raw name
    set via ``setattr``."""
    from pydantic import ValidationError

    model = {"metadata.root": {"package": "acme::prov", "children": [
        {"object.value": {"name": "Envelope", "@provided": True, "children": [
            {"field.string": {"name": "from", "@required": True, "@maxLength": 20}},
            {"field.string": {"name": "_links", "@required": True}},
        ]}},
        {"object.entity": {"name": "Dispatch", "children": [
            {"source.rdb": {"@table": "dispatches"}},
            {"field.long": {"name": "id"}},
            {"field.object": {"name": "envelope", "@objectRef": "Envelope", "@required": True, "@storage": "jsonb"}},
            {"identity.primary": {"name": "id", "@fields": ["id"], "@generation": "increment"}},
        ]}},
    ]}}
    model_path = tmp_path / "meta.prov.json"
    model_path.write_text(json.dumps(model), encoding="utf-8")
    loaded = load_uris([model_path.as_uri()])
    assert not loaded.errors, [e.message for e in loaded.errors]

    out = tmp_path / "gen"
    # Hand-written @provided class with escaped attributes from_ and links_.
    hand_dir = out / "hand_vo"
    hand_dir.mkdir(parents=True)
    (hand_dir / "__init__.py").write_text("", encoding="utf-8")
    (hand_dir / "envelope.py").write_text(
        "from dataclasses import dataclass\n\n"
        "@dataclass\n"
        "class Envelope:\n"
        "    from_: str | None = None\n"
        "    links_: str | None = None\n",
        encoding="utf-8",
    )

    run_gen(
        GenConfig(
            out_dir=str(out),
            output_layout="package",
            provided_enum_packages={"acme::prov": "hand_vo.envelope"},
        ),
        loaded.root,
        generators=[entity_model()],
    )

    sys.path.insert(0, str(out))
    try:
        hand_mod = importlib.import_module("hand_vo.envelope")
        dispatch_mod = importlib.import_module("acme.prov.Dispatch")
        Envelope = hand_mod.Envelope
        DispatchCreate = dispatch_mod.DispatchCreate

        # Valid hand-written instance with escaped attributes passes.
        ok = DispatchCreate(envelope=Envelope(from_="alice@example.com", links_="/self"))
        assert ok.envelope.from_ == "alice@example.com"

        # Missing required escaped attribute fails.
        with pytest.raises(ValidationError):
            DispatchCreate(envelope=Envelope(from_=None, links_="/self"))

        # Empty string on required string (wire Pin 1) fails.
        with pytest.raises(ValidationError):
            DispatchCreate(envelope=Envelope(from_="", links_="/self"))

        # Exceeding @maxLength fails.
        with pytest.raises(ValidationError):
            DispatchCreate(envelope=Envelope(from_="x" * 25, links_="/self"))

        # Existing class with raw name set by hand (no from_ attribute) still works.
        class LegacyRaw:
            pass

        legacy = LegacyRaw()
        setattr(legacy, "from", "bob@example.com")
        setattr(legacy, "_links", "/legacy")
        assert dispatch_mod._validate_envelope(legacy) is legacy
    finally:
        sys.path.remove(str(out))
        for mod_name in list(sys.modules):
            if mod_name in ("acme", "hand_vo") or mod_name.startswith(("acme.", "hand_vo.")):
                del sys.modules[mod_name]
