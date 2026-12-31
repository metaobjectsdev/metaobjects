"""FR-017 Tier 4/5 — TPH polymorphic CRUD api-contract conformance, GENERATED lane.

Runs the REAL ``router_generator`` output for the TPH discriminator base (Auth)
over HTTP via FastAPI ``TestClient``, with the subtype-keyed repository seam
filled by an in-memory single-table store (``generated_tph_app.build_generated_tph_app``).
Drives the shared ``fixtures/api-contract-conformance/tph/`` scenarios + the same
``expect.body.*`` vocabulary as the other ports' lanes.

No Testcontainers — the generated router is the artifact; its repo seam is filled
in-memory (real DB TPH behavior is owned by persistence-conformance). Mirrors the
M:N generated lane (``test_api_contract_m2m_generated.py``) and the TS
``api-contract-tph.test.ts`` GENERATED lane.

Run on-demand:

    cd server/python
    uv run --extra dev pytest tests/integration/test_api_contract_tph_generated.py -v
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any
from urllib.parse import quote

import pytest
import yaml
from fastapi.testclient import TestClient

from . import api_contract_assertions
from .generated_tph_app import build_generated_tph_app
from tests.proof import prove_scenario


def _find_tph_dir(start: Path | None = None) -> Path:
    cur = (start or Path.cwd()).resolve()
    while cur != cur.parent:
        candidate = cur / "fixtures" / "api-contract-conformance" / "tph"
        if candidate.is_dir():
            return candidate
        cur = cur.parent
    raise RuntimeError(
        f"Could not find fixtures/api-contract-conformance/tph from {Path.cwd().resolve()}"
    )


_TPH_DIR = _find_tph_dir()
_SEED: dict[str, list[dict[str, Any]]] = json.loads((_TPH_DIR / "seed.json").read_text())


def _load_scenarios() -> list[tuple[str, dict[str, Any]]]:
    out: list[tuple[str, dict[str, Any]]] = []
    for folder in (_TPH_DIR / "scenarios", _TPH_DIR / "list-query"):
        if not folder.is_dir():
            continue
        for path in sorted(folder.glob("*.yaml")):
            raw = yaml.safe_load(path.read_text())
            out.append((raw["name"], raw))
    return out


_SCENARIOS = _load_scenarios()

# Scenarios this port's generated routes answer differently, each with its reason. None: a
# body discriminator naming another subtype is dropped, as in every port.
_PORT_SKIPS: dict[str, str] = {}
_APP, _REPO = build_generated_tph_app(_TPH_DIR)
_CLIENT = TestClient(_APP)


@pytest.mark.parametrize(
    "scenario_name,scenario",
    _SCENARIOS,
    ids=[name for name, _ in _SCENARIOS],
)
def test_api_contract_tph_generated_scenario(scenario_name: str, scenario: dict[str, Any]) -> None:
    if scenario_name in _PORT_SKIPS:
        pytest.skip(_PORT_SKIPS[scenario_name])
    _REPO.reset()
    _REPO.seed(_SEED["auths"])
    captured: dict[str, str] = {}
    for req in scenario.get("requests", []):
        _run_request(scenario_name, req, captured)
    prove_scenario(scenario_name, _TPH_DIR / "scenarios", _TPH_DIR / "list-query")


def _run_request(scenario_name: str, req: dict[str, Any], captured: dict[str, str]) -> None:
    method = str(req["method"]).upper()
    path = re.sub(
        r"\{\{([^}]+)\}\}",
        lambda m: quote(captured[m.group(1)], safe=""),
        str(req["path"]),
    )
    expect = req["expect"]
    body = req.get("body")
    if body is not None:
        response = _CLIENT.request(method, path, json=body)
    else:
        response = _CLIENT.request(method, path)
    parsed = _parse_response_body(response.text)
    api_contract_assertions.assert_response(
        scenario_name=scenario_name,
        request_id=str(req.get("id", "?")),
        expect_status=int(expect["status"]),
        expect_body=expect.get("body"),
        status=response.status_code,
        body=parsed,
        raw_text=response.text,
        headers=dict(response.headers),
        expect_headers=expect.get("headers"),
    )
    for field_name, var_name in (req.get("capture") or {}).items():
        if isinstance(parsed, dict) and isinstance(parsed.get(field_name), str):
            captured[var_name] = parsed[field_name]


def _parse_response_body(text: str | None) -> Any:
    if text is None or text == "":
        return None
    try:
        return api_contract_assertions.parse_body(text)
    except json.JSONDecodeError:
        return text
