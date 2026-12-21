"""Cross-port API contract conformance for GUARDED DERIVED CRUD ROUTES (ADR-0066 Amendment 1).

Drives ``fixtures/api-contract-conformance/guarded/`` against the GENERATED ``service`` and
``routes`` output, in both output layouts (``flat`` and ``package``), with the README's actor,
policy and in-memory repositories behind the generated seams.

Generated lane only, by design (see the corpus README): what is under test is whether Python's
generators emit guarded CRUD routes when ``api.guard`` is ``required``.

Run on-demand:

    cd server/python
    uv run --extra dev --extra integration pytest tests/integration/test_api_contract_guarded.py -v
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
import yaml
from fastapi import FastAPI
from fastapi.testclient import TestClient

from . import api_contract_assertions
from .generated_guarded_app import RecordingPolicy, build_generated_guarded_app, read_actor


def _find_corpus_root(start: Path | None = None) -> Path:
    cur = (start or Path(__file__)).resolve()
    while cur != cur.parent:
        candidate = cur / "fixtures" / "api-contract-conformance" / "guarded"
        if candidate.is_dir():
            return candidate
        cur = cur.parent
    raise RuntimeError("Could not find fixtures/api-contract-conformance/guarded")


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
_LANES = {layout: build_generated_guarded_app(_CORPUS, layout) for layout in ("flat", "package")}


@pytest.mark.parametrize("layout", sorted(_LANES))
@pytest.mark.parametrize("scenario_name,scenario", _SCENARIOS, ids=[name for name, _ in _SCENARIOS])
def test_guarded_scenario(layout: str, scenario_name: str, scenario: dict[str, Any]) -> None:
    """Run one guarded CRUD scenario against the generated routers."""
    lane = _LANES[layout]
    lane.store.reset()
    lane.policy.requests.clear()
    client = TestClient(lane.app)
    for req in scenario.get("requests", []):
        kwargs: dict[str, Any] = {}
        if req.get("body") is not None:
            kwargs["json"] = req["body"]
        if req.get("headers"):
            kwargs["headers"] = {str(k): str(v) for k, v in req["headers"].items()}
        response = client.request(str(req["method"]).upper(), str(req["path"]), **kwargs)
        expect = req["expect"]
        api_contract_assertions.assert_response(
            scenario_name=f"{scenario_name} ({layout})",
            request_id=str(req.get("id", "?")),
            expect_status=int(expect["status"]),
            expect_body=expect.get("body"),
            status=response.status_code,
            body=_parse_response_body(response.text),
        )
    # ADR-0066 Amendment 1 §2: a derived CRUD point passes only permission and actor, never a row.
    for perm_req in lane.policy.requests:
        assert perm_req.key is None and perm_req.input is None, perm_req


@pytest.mark.parametrize("layout", sorted(_LANES))
def test_guarded_include_requires_policy_and_get_actor(layout: str) -> None:
    """Leaving out ``policy`` or ``get_actor`` (or passing ``None``) raises ``TypeError``."""
    item_router = _LANES[layout].routers["item_router"]
    app = FastAPI()
    policy = RecordingPolicy()
    with pytest.raises(TypeError):
        item_router.include(app)
    with pytest.raises(TypeError):
        item_router.include(app, policy=policy)
    with pytest.raises(TypeError):
        item_router.include(app, get_actor=read_actor)
    with pytest.raises(TypeError):
        item_router.include(app, policy=None, get_actor=read_actor)
    with pytest.raises(TypeError):
        item_router.include(app, policy=policy, get_actor=None)


@pytest.mark.parametrize("layout", sorted(_LANES))
def test_service_emits_policy_and_crud_permissions_with_no_operations(layout: str) -> None:
    """``guarded/meta.json`` declares no operations; ``service`` still emits ``CatalogPolicy``
    and ``CATALOG_PERMISSIONS`` covering every derived CRUD permission."""
    svc = _LANES[layout].service_mod
    assert hasattr(svc, "CatalogPolicy")
    assert not hasattr(svc, "CatalogBodies")
    assert not hasattr(svc, "CatalogService")
    expected = {
        "acme::catalog.Item.list",
        "acme::catalog.Item.get",
        "acme::catalog.Item.create",
        "acme::catalog.Item.update",
        "acme::catalog.Item.delete",
        "acme::catalog.Tag.list",
        "acme::catalog.Tag.get",
        "acme::catalog.Tag.create",
        "acme::catalog.Tag.update",
        "acme::catalog.Tag.delete",
        "acme::catalog.ItemTag.list",
        "acme::catalog.ItemTag.get",
        "acme::catalog.ItemTag.create",
        "acme::catalog.ItemTag.update",
        "acme::catalog.ItemTag.delete",
        "acme::catalog.ItemSummary.list",
        "acme::catalog.ItemSummary.get",
        "acme::catalog.CategoryTotals.list",
        "acme::catalog.Asset.list",
        "acme::catalog.Asset.get",
        "acme::catalog.BookAsset.list",
        "acme::catalog.BookAsset.get",
        "acme::catalog.BookAsset.create",
        "acme::catalog.BookAsset.update",
        "acme::catalog.BookAsset.delete",
        "acme::catalog.VideoAsset.list",
        "acme::catalog.VideoAsset.get",
        "acme::catalog.VideoAsset.create",
        "acme::catalog.VideoAsset.update",
        "acme::catalog.VideoAsset.delete",
    }
    assert svc.CATALOG_PERMISSIONS == expected


def _parse_response_body(text: str | None) -> Any:
    if not text:
        return None
    try:
        return api_contract_assertions.parse_body(text)
    except json.JSONDecodeError:
        return text
