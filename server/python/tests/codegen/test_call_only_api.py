"""Shared conformance gate for call-only API skipping in Python service & service-routes
codegen (fixtures/call-only-api-conformance/cases.json)."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from metaobjects import FileSource, MetaDataLoader
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generators.entity_model import entity_model
from metaobjects.codegen.generators.service_generator import service_generator
from metaobjects.codegen.generators.service_routes_generator import service_routes_generator
from metaobjects.codegen.operation_walk import call_only_apis_of, packages_of
from metaobjects.codegen.runner import run_gen
from tests.proof import prove_together

_CORPUS = Path(__file__).resolve().parents[4] / "fixtures" / "call-only-api-conformance"
_CASES = json.loads((_CORPUS / "cases.json").read_text(encoding="utf-8"))["cases"]
_PROVED = prove_together("call-only-api-conformance", len(_CASES))


def _load_case(case: dict) -> object:
    loader = MetaDataLoader(strict=True)
    sources = [FileSource(_CORPUS / rel) for rel in case["files"]]
    result = loader.load(sources)
    assert not result.errors, [e.message for e in result.errors]
    result.root.imported_packages = frozenset(case["importedPackages"])
    return result.root


@pytest.mark.parametrize("case", _CASES, ids=[c["name"] for c in _CASES])
def test_call_only_api_conformance(case: dict, tmp_path: Path) -> None:
    root = _load_case(case)
    skipped = sorted(api.resolution_key() for api in call_only_apis_of(root))
    assert skipped == sorted(case["expectedSkippedApis"])

    warnings: list[str] = []
    pkgs = packages_of(root, warn=warnings.append)
    op_names = sorted(op.name for p in pkgs for op in p.operations)
    assert op_names == sorted(case["expectedOperations"])

    if case["expectedSkippedApis"]:
        assert len(warnings) == len(case["expectedSkippedApis"])
        for api_key in case["expectedSkippedApis"]:
            assert any(api_key in w and "grant.api" in w for w in warnings), warnings
    else:
        assert warnings == []

    # Full run_gen check with service + service-routes generators.
    out_dir = tmp_path / "gen"
    res = run_gen(
        GenConfig(out_dir=str(out_dir)),
        root,
        generators=[entity_model(), service_generator(), service_routes_generator()],
    )
    service_files = [
        str(p.relative_to(out_dir))
        for p in out_dir.rglob("*.py")
        if p.name.endswith("_service.py") or p.name.endswith("_service_routes.py")
    ]
    if not case["expectedOperations"]:
        assert service_files == []
    else:
        assert any(p.endswith("_service.py") for p in service_files)
        assert any(p.endswith("_service_routes.py") for p in service_files)
    for api_key in case["expectedSkippedApis"]:
        assert any(api_key in w for w in res.warnings), res.warnings
    _PROVED()


def test_library_package_api_is_skipped_when_call_only(tmp_path: Path) -> None:
    doc = {
        "metadata.root": {
            "package": "metaobjects::ai",
            "children": [
                {
                    "object.value": {
                        "name": "PromptIn",
                        "children": [{"field.string": {"name": "prompt", "@required": True}}],
                    }
                },
                {
                    "api.operational": {
                        "name": "VendorAiApi",
                        "children": [
                            {
                                "operation.command": {
                                    "name": "complete",
                                    "@inputRef": "PromptIn",
                                    "@public": True,
                                    "children": [
                                        {
                                            "binding.rest": {
                                                "name": "http",
                                                "@method": "POST",
                                                "@path": "/complete",
                                            }
                                        }
                                    ],
                                }
                            }
                        ],
                    }
                },
            ],
        }
    }
    app = {
        "metadata.root": {
            "package": "acme::app",
            "children": [
                {
                    "system.software": {
                        "name": "App",
                        "children": [
                            {
                                "role.service": {
                                    "name": "caller",
                                    "children": [
                                        {
                                            "grant.api": {
                                                "name": "useAi",
                                                "@api": "metaobjects::ai::VendorAiApi",
                                            }
                                        }
                                    ],
                                }
                            },
                            {"app.service": {"name": "web", "@runsAs": "caller"}},
                        ],
                    }
                }
            ],
        }
    }
    d = tmp_path / "meta"
    d.mkdir()
    (d / "lib.json").write_text(json.dumps(doc), encoding="utf-8")
    (d / "app.json").write_text(json.dumps(app), encoding="utf-8")
    result = MetaDataLoader.from_directory(str(d))
    assert not result.errors, [e.message for e in result.errors]
    warnings: list[str] = []
    pkgs = packages_of(result.root, warn=warnings.append)
    assert pkgs == []
    assert len(warnings) == 1
    assert "metaobjects::ai::VendorAiApi" in warnings[0]
