"""A wired ``report-export`` that writes modules for some objects only: every other list still
imports, serves ``format=json`` and refuses ``csv``. Also what the generated list rules make
of a marker, an int-backed enum and a repository without ``list_query``."""
from __future__ import annotations

import base64
import importlib
import json
import sys
import tempfile
import uuid
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from metaobjects import MetaDataLoader
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generator import SelectedGenerator
from metaobjects.codegen.generator_registry import GeneratorBuildContext, list_generators
from metaobjects.codegen.runner import run_gen


def _entity(name: str, extra_fields: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    return {
        "object.entity": {
            "name": name,
            "children": [
                {"source.rdb": {"@table": name.lower()}},
                {"field.long": {"name": "id", "@filterable": True, "@sortable": True}},
                {"field.string": {"name": "name", "@filterable": True, "@sortable": True}},
                {
                    "field.enum": {
                        "name": "category",
                        "@values": ["tool", "part", "kit"],
                        "@intValueMap": {"tool": 1, "part": 2, "kit": 3},
                        "@filterable": True,
                        "@sortable": True,
                    }
                },
                *(extra_fields or []),
                {"identity.primary": {"name": "pk", "@fields": "id"}},
            ],
        }
    }


@pytest.fixture(scope="module")
def generated() -> tuple[str, Path]:
    tmp = Path(tempfile.mkdtemp(prefix="export-coverage-"))
    asset = _entity("Asset", [{"field.string": {"name": "format", "@filterable": True, "@sortable": True}}])
    model = {"metadata.root": {"package": "acme::shop", "children": [_entity("Alpha"), _entity("Beta"), asset]}}
    (tmp / "meta.json").write_text(json.dumps(model), encoding="utf-8")
    result = MetaDataLoader.from_directory(str(tmp))
    assert not result.errors
    wanted = {"entity", "filter-allowlist", "routes", "report-export"}
    gens = []
    for entry in list_generators():
        if entry.name in wanted:
            gen = entry.factory(GeneratorBuildContext(template_root=str(tmp)))
            if entry.name == "report-export":
                gen = SelectedGenerator(gen, None, frozenset({"Alpha", "Asset"}))
            gens.append(gen)
    package = f"covered_{uuid.uuid4().hex[:8]}"
    run_gen(GenConfig(out_dir=str(tmp / package)), result.root, generators=gens)
    sys.path.insert(0, str(tmp))
    return package, tmp / package


class _ListOnly:
    """The repository seam from before ``list_query``."""

    def list(self, limit: int, offset: int, sort: Any, filters: list[Any]) -> list[Any]:
        rows = [{"id": i, "name": f"n{i}", "category": "kit"} for i in range(1, 4)]
        return rows[offset : offset + limit]

    def count(self, filters: list[Any]) -> int:
        return 3


def _client(generated: tuple[str, Path], module: str) -> TestClient:
    router = importlib.import_module(f"{generated[0]}.{module}")
    app = FastAPI()
    app.include_router(router.router)
    app.dependency_overrides[router.get_repository] = _ListOnly
    return TestClient(app)


def test_a_list_outside_the_export_refuses_csv_and_serves_json(generated: tuple[str, Path]) -> None:
    out = generated[1]
    assert (out / "alpha_export.py").is_file() and not (out / "beta_export.py").exists()
    beta = _client(generated, "beta_router")
    refused = beta.get("/api/betas?format=csv")
    assert refused.status_code == 400
    assert refused.json() == {"error": "invalid_format", "expected": ["json"]}
    assert beta.get("/api/betas?format=json").json() == beta.get("/api/betas").json()

    alpha = _client(generated, "alpha_router")
    exported = alpha.get("/api/alphas?format=csv")
    assert exported.status_code == 200
    assert exported.text.splitlines()[0] == "id,name,category"
    assert alpha.get("/api/alphas?format=csv&limit=0").text.splitlines() == ["id,name,category"]
    assert alpha.get("/api/alphas?format=xml").json() == {
        "error": "invalid_format",
        "expected": ["csv", "json"],
    }
    listed = alpha.get("/api/alphas?format=json")
    assert listed.json() == alpha.get("/api/alphas").json()
    assert "content-disposition" not in listed.headers


@pytest.mark.parametrize("query", ["", "&format=csv"])
def test_a_repository_without_list_query_refuses_what_it_cannot_serve(
    generated: tuple[str, Path], query: str
) -> None:
    alpha = _client(generated, "alpha_router")
    sorts = alpha.get(f"/api/alphas?sort=name:asc,id:asc{query}")
    assert (sorts.status_code, sorts.json()) == (400, {"error": "invalid_sort", "field": "name"})
    if not query:
        marker = alpha.get("/api/alphas?withNext=1&limit=1")
        assert marker.status_code == 400
        body = marker.json()
        assert body["error"] == "pagination.marker_unsupported"
        assert body["param"] == "withNext" and "list_query" in body["message"]


def _marker(keys: list[list[str]], values: list[Any]) -> str:
    raw = json.dumps({"s": keys, "v": values}).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


@pytest.mark.parametrize(
    "keys, values",
    [
        ([["id", "asc"]], ["one"]),
        ([["name", "asc"], ["id", "asc"]], [7, 1]),
        ([["category", "asc"], ["id", "asc"]], ["spanner", 1]),
    ],
)
def test_a_marker_with_a_wrong_value_type_is_refused(
    generated: tuple[str, Path], keys: list[list[str]], values: list[Any]
) -> None:
    alpha = _client(generated, "alpha_router")
    token = _marker(keys, values)
    sort = "".join(f"&sort={k}:{d}" for k, d in keys[:-1])
    answer = alpha.get(f"/api/alphas?after={token}{sort}")
    assert answer.status_code == 400
    assert answer.json()["error"] == "pagination.invalid_value"
    assert answer.json()["param"] == "after"


def test_an_int_backed_enum_binds_the_stored_number(generated: tuple[str, Path]) -> None:
    router = importlib.import_module(f"{generated[0]}.alpha_router")
    sql_runtime = importlib.import_module("metaobjects.codegen.runtime.list_query_sql")
    token = _marker([["category", "asc"], ["id", "asc"]], ["part", 2])
    query = router.parse_list_query(
        f"filter[category][in]=kit,part&sort=category:asc&after={token}", router._LIST_RULES
    )
    sql = sql_runtime.render_list_sql(
        query, {"id": "id", "category": "category"}, identity=("id",)
    )
    assert sql.params == [3, 2, 2, 2, 2]


def test_entity_with_format_field_serves_csv_and_bracket_filter(generated: tuple[str, Path]) -> None:
    """F15: a declared `@filterable` field named `format` does not collide with `?format=csv`."""
    asset = _client(generated, "asset_router")
    csv = asset.get("/api/assets?format=csv")
    assert csv.status_code == 200
    assert csv.text.splitlines()[0] == "id,name,category,format"
    filtered = asset.get("/api/assets?filter[format]=pdf")
    assert filtered.status_code == 200
