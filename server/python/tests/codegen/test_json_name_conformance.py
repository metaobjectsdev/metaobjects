"""Python lane of ``fixtures/json-name-conformance`` (ADR-0077): loads, generates (entity models,
names, filter allowlists, routers), lints with ruff, reads and writes JSON using ``@jsonName``
keys (``content-type``, ``@type``, resolved clashes, inherited ``created_at``), verifies database
columns stay derived from model field names, and verifies duplicate JSON names fail at load with
``ERR_JSON_NAME_COLLISION`` naming both fields."""
from __future__ import annotations

import importlib
import json
import runpy
import subprocess
import sys
from pathlib import Path
from typing import Any

from metaobjects import load_uris
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generators.entity_model import entity_model
from metaobjects.codegen.generators.filter_allowlist_generator import filter_allowlist_generator
from metaobjects.codegen.generators.names_generator import names_generator
from metaobjects.codegen.generators.router_generator import router_generator
from metaobjects.codegen.runner import run_gen
from metaobjects.errors import ErrorCode

CORPUS = Path(__file__).parents[4] / "fixtures" / "json-name-conformance"
PAYLOAD: dict[str, Any] = json.loads((CORPUS / "payload.json").read_text(encoding="utf-8"))


def test_loads_generates_compiles_and_round_trips_json_names(tmp_path: Path) -> None:
    model_path = CORPUS / "model" / "meta.json-name.json"
    loaded = load_uris([model_path.as_uri()])
    assert not loaded.errors, [e.message for e in loaded.errors]

    out = tmp_path / "gen"
    run_gen(
        GenConfig(out_dir=str(out), output_layout="package"),
        loaded.root,
        generators=[entity_model(), names_generator(), filter_allowlist_generator(), router_generator()],
    )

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
        env_mod = importlib.import_module("acme.jsonname.ApiEnvelope")
        rec_mod = importlib.import_module("acme.jsonname.ApiRecord")
        importlib.import_module("acme.jsonname.api_record_router")

        # Read and write JSON on ApiEnvelope.
        env = env_mod.ApiEnvelope.model_validate_json(json.dumps(PAYLOAD["ApiEnvelope"]))
        assert json.loads(env.model_dump_json()) == PAYLOAD["ApiEnvelope"]
        assert json.loads(env.model_dump_json(by_alias=True)) == PAYLOAD["ApiEnvelope"]
        env_create = env_mod.ApiEnvelopeCreate.model_validate_json(json.dumps(PAYLOAD["ApiEnvelope"]))
        assert json.loads(env_create.model_dump_json()) == PAYLOAD["ApiEnvelope"]

        # Read and write JSON on ApiRecord (including inherited created_at).
        rec = rec_mod.ApiRecord.model_validate_json(json.dumps(PAYLOAD["ApiRecord"]))
        assert json.loads(rec.model_dump_json()) == PAYLOAD["ApiRecord"]
        assert json.loads(rec.model_dump_json(by_alias=True)) == PAYLOAD["ApiRecord"]

        # Database columns stay derived from model field names (or @column), never @jsonName.
        names_mod = importlib.import_module("acme.jsonname.api_record_names")
        cols_by_field = names_mod.APIRECORD_COLUMNS_BY_FIELD
        for field_name, expected_col in PAYLOAD["expectedColumns"].items():
            assert cols_by_field[field_name] == expected_col

        # Filter allowlist uses @jsonName.
        filter_mod = importlib.import_module("acme.jsonname.api_record_filter_allowlist")
        for field_wire in PAYLOAD["expectedFilterFields"]:
            assert field_wire in filter_mod.APIRECORD_FILTER_FIELDS
    finally:
        sys.path.remove(str(out))
        for mod_name in list(sys.modules):
            if mod_name == "acme" or mod_name.startswith("acme."):
                del sys.modules[mod_name]


def test_rejects_duplicate_json_names_at_load_naming_both_fields() -> None:
    collision_path = CORPUS / "collisions" / "duplicate-json-name.json"
    loaded = load_uris([collision_path.as_uri()])
    errs = [e for e in loaded.errors if e.code == ErrorCode.ERR_JSON_NAME_COLLISION]
    assert errs, f"expected {ErrorCode.ERR_JSON_NAME_COLLISION}, got: {loaded.errors}"
    msg = errs[0].message
    assert "code" in msg and "statusCode" in msg, msg
