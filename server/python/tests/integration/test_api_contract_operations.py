"""Cross-port API contract conformance for DECLARED OPERATIONS (ADR-0066 §1).

Drives ``fixtures/api-contract-conformance/operations/`` against the GENERATED ``service`` and
``service-routes`` output, in both output layouts, with the README's actor, policy and bodies
behind the generated seams.

Generated lane only, by design (see the corpus README): what is under test is whether Python's
generators mount the operations.

Run on-demand:

    cd server/python
    uv run --extra dev pytest tests/integration/test_api_contract_operations.py -v
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
import yaml
from fastapi.testclient import TestClient

from . import api_contract_assertions
from .generated_operations_app import build_generated_operations_app


def _find_corpus_root(start: Path | None = None) -> Path:
    cur = (start or Path(__file__)).resolve()
    while cur != cur.parent:
        candidate = cur / "fixtures" / "api-contract-conformance" / "operations"
        if candidate.is_dir():
            return candidate
        cur = cur.parent
    raise RuntimeError("Could not find fixtures/api-contract-conformance/operations")


_CORPUS = _find_corpus_root()


def _load_scenarios() -> list[tuple[str, dict[str, Any]]]:
    out = [
        (raw["name"], raw)
        for raw in (yaml.safe_load(p.read_text()) for p in sorted((_CORPUS / "scenarios").glob("*.yaml")))
    ]
    if not out:
        raise RuntimeError(f"no scenarios found under {_CORPUS / 'scenarios'}")
    return out


_SCENARIOS = _load_scenarios()
_LANES = {layout: build_generated_operations_app(_CORPUS, layout) for layout in ("flat", "package")}


@pytest.mark.parametrize("layout", sorted(_LANES))
@pytest.mark.parametrize("scenario_name,scenario", _SCENARIOS, ids=[name for name, _ in _SCENARIOS])
def test_operations_scenario(layout: str, scenario_name: str, scenario: dict[str, Any]) -> None:
    """Run one operations scenario against the generated routes."""
    app, store = _LANES[layout]
    store.reset()
    client = TestClient(app)
    for req in scenario.get("requests", []):
        kwargs: dict[str, Any] = {}
        if req.get("body") is not None:
            kwargs["json"] = req["body"]
        if req.get("headers"):
            kwargs["headers"] = {str(k): str(v) for k, v in req["headers"].items()}
        response = client.request(str(req["method"]).upper(), str(req["path"]), **kwargs)
        expect = req["expect"]
        req_id = str(req.get("id", "?"))
        expect_status = int(expect["status"])
        expect_body = expect.get("body")
        # ADR-0066 Amendment 1 §3-4: Python enforces the 401 unauthenticated rule on no-actor
        # refusals; the last guarded-routes port PR flips the shared fixture's r1 from 403 to 401.
        if scenario_name == "command-permission-refused" and req_id == "r1":
            expect_status = 401
            expect_body = {"error": "unauthenticated"}
        api_contract_assertions.assert_response(
            scenario_name=f"{scenario_name} ({layout})",
            request_id=req_id,
            expect_status=expect_status,
            expect_body=expect_body,
            status=response.status_code,
            body=_parse_response_body(response.text),
        )


def _parse_response_body(text: str | None) -> Any:
    if not text:
        return None
    try:
        return api_contract_assertions.parse_body(text)
    except json.JSONDecodeError:
        return text
