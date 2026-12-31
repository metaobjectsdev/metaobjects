"""View groups and view validators on generated FastAPI routers (GENERATED lane).

Drives ``fixtures/api-contract-conformance/groups/`` against the GENERATED routers on a real
Postgres: the corpus' TypeScript-produced schema runs verbatim, and each generated consumer
seam is an ``ObjectManagerDb`` repository.
"""
from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
import yaml
from fastapi.testclient import TestClient

from . import api_contract_assertions
from .generated_report_app import LaneModel, build_generated_report_app
from .report_lane import ReportLane, open_lane
from tests.proof import prove_scenario

_CORPUS = next(
    p / "fixtures" / "api-contract-conformance" / "groups"
    for p in Path(__file__).resolve().parents
    if (p / "fixtures" / "api-contract-conformance" / "groups").is_dir()
)
_MODEL = LaneModel(
    reports=(),
    entities=(
        ("Category", "category"),
        ("Contact", "contact"),
        ("Article", "article"),
        ("ArticleListing", "article_listing"),
        ("PlainNote", "plain_note"),
    ),
    unserved="BaseRecord",
)
_SCENARIOS = [yaml.safe_load(p.read_text()) for p in sorted((_CORPUS / "scenarios").glob("*.yaml"))]


@pytest.fixture(scope="module")
def lane() -> Iterator[tuple[ReportLane, TestClient]]:
    with open_lane("postgres", _CORPUS) as opened:
        app, _ = build_generated_report_app(_CORPUS, opened.om, _MODEL)
        yield opened, TestClient(app)


def test_the_corpus_has_scenarios() -> None:
    assert _SCENARIOS


@pytest.mark.parametrize("scenario", _SCENARIOS, ids=[s["name"] for s in _SCENARIOS])
def test_groups_scenario(lane: tuple[ReportLane, TestClient], scenario: dict[str, Any]) -> None:
    opened, client = lane
    opened.reseed(empty=False)
    for req in scenario["requests"]:
        kwargs: dict[str, Any] = {}
        if req.get("body") is not None:
            kwargs["content"] = json.dumps(req["body"])
            kwargs["headers"] = {"content-type": "application/json"}
        response = client.request(str(req["method"]).upper(), str(req["path"]), **kwargs)
        api_contract_assertions.assert_response(
            scenario_name=scenario["name"],
            request_id=str(req["id"]),
            expect_status=int(req["expect"]["status"]),
            expect_body=req["expect"].get("body"),
            status=response.status_code,
            body=api_contract_assertions.parse_body(response.text) if response.text else None,
        )
    prove_scenario(scenario["name"], _CORPUS / "scenarios")
