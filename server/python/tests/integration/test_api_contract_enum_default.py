"""Cross-port API contract for an enum field carrying ``@default``.

Drives ``fixtures/api-contract-conformance/enum-default/`` against the GENERATED ``Ticket``
router. Generated lane only, by design: a hand-rolled reference server would apply the default
by construction, and what is under test is whether the GENERATOR emits a router that does.

    cd server/python
    uv run --extra dev pytest tests/integration/test_api_contract_enum_default.py -v
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
import yaml
from fastapi.testclient import TestClient

from . import api_contract_assertions
from .generated_enum_default_app import build_enum_default_app
from tests.proof import prove_scenario


def _find_corpus_root() -> Path:
    cur = Path(__file__).resolve()
    while cur != cur.parent:
        candidate = cur / "fixtures" / "api-contract-conformance" / "enum-default"
        if candidate.is_dir():
            return candidate
        cur = cur.parent
    raise RuntimeError("Could not find fixtures/api-contract-conformance/enum-default")


_CORPUS = _find_corpus_root()
# Scenarios this port fails today, with the reason (agent-context/shared/capabilities.yaml). Strict: one that starts
# to pass fails the run, so its entry is removed with the gap.
_KNOWN_GAPS = {
    "create-null-stores-null": "a create refuses an explicit null for a field with a @default",
}
_SCENARIOS = [
    pytest.param(
        raw["name"],
        raw,
        id=raw["name"],
        marks=[pytest.mark.xfail(strict=True, reason=_KNOWN_GAPS[raw["name"]])] if raw["name"] in _KNOWN_GAPS else [],
    )
    for raw in (yaml.safe_load(p.read_text()) for p in sorted((_CORPUS / "scenarios").glob("*.yaml")))
]
_SEED_ROWS = json.loads((_CORPUS / "seed.json").read_text())["rows"]
_APP, _REPO = build_enum_default_app(_CORPUS)
_CLIENT = TestClient(_APP)


def _parse(text: str | None) -> Any:
    if not text:
        return None
    try:
        return api_contract_assertions.parse_body(text)
    except json.JSONDecodeError:
        return text


@pytest.mark.parametrize("scenario_name,scenario", _SCENARIOS)
def test_enum_default_scenario(scenario_name: str, scenario: dict[str, Any]) -> None:
    _REPO.reset()
    _REPO.seed(_SEED_ROWS)
    for req in scenario["requests"]:
        kwargs: dict[str, Any] = {}
        if req.get("body") is not None:
            kwargs["json"] = req["body"]
        response = _CLIENT.request(str(req["method"]).upper(), str(req["path"]), **kwargs)
        expect = req["expect"]
        api_contract_assertions.assert_response(
            scenario_name=scenario_name,
            request_id=str(req.get("id", "?")),
            expect_status=int(expect["status"]),
            expect_body=expect.get("body"),
            status=response.status_code,
            body=_parse(response.text),
        )
    prove_scenario(scenario_name, _CORPUS / "scenarios")
