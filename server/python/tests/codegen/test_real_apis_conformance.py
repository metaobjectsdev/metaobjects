"""Python lane of ``fixtures/real-apis-conformance``: loads the seven published
vendor API models, generates (entity models, names, rules names, service, service
routes), checks every emitted file
with ruff (F821 / syntax) and imports every generated module, and checks that
adding ``calls-with-path-key.json`` refuses exactly those calls by name with
``ERR_BINDING_PATH_MISMATCH``."""
from __future__ import annotations

import importlib
import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from metaobjects import load_uris
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generators.entity_model import entity_model
from metaobjects.codegen.generators.names_generator import names_generator
from metaobjects.codegen.generators.rules_names_generator import rules_names_generator
from metaobjects.codegen.generators.service_generator import service_generator
from metaobjects.codegen.generators.service_routes_generator import service_routes_generator
from metaobjects.codegen.runner import run_gen

CORPUS = Path(__file__).parents[4] / "fixtures" / "real-apis-conformance"
APIS = ("gmail", "calendar", "resend", "openai", "slack", "github", "stripe")


def _load_known_faults(api: str) -> list[dict[str, str]]:
    data = json.loads((CORPUS / "known-faults.json").read_text(encoding="utf-8"))
    return [
        f
        for f in data["faults"]
        if f["language"] == "python" and f["api"] == api
    ]


def _keyed_operations(api: str) -> list[str]:
    doc: dict[str, Any] = json.loads(
        (CORPUS / api / "calls-with-path-key.json").read_text(encoding="utf-8")
    )
    out: list[str] = []
    for child in doc["metadata.root"]["children"]:
        for kind, node in child.items():
            if not kind.startswith("api."):
                continue
            api_name = node.get("name", "")
            for call in node.get("children", []):
                for ck, cv in call.items():
                    if ck.startswith("operation."):
                        out.append(f"{api_name}.{cv.get('name', '')}")
    return sorted(out)


def _named_operation(message: str) -> str | None:
    m = re.search(r'; "([^"]+)" addresses no row by key', message)
    if m:
        return m.group(1)
    m = re.search(r'on "([^"]+)"', message)
    return m.group(1) if m else None


def _module_name(out: Path, py_file: Path) -> str:
    rel = py_file.relative_to(out).with_suffix("")
    parts = list(rel.parts)
    if parts and parts[-1] == "__init__":
        parts = parts[:-1]
    return ".".join(parts)


def _normalize_error(text: str, out: Path) -> str:
    cleaned = text.replace(str(out), "<out>")
    return re.sub(r" \(<out>/[^()]*\.py\)$", "", cleaned)


@pytest.mark.parametrize("api", APIS)
def test_vendor_model_loads_generates_and_compiles(api: str, tmp_path: Path) -> None:
    vendor_path = CORPUS / api / "meta.vendor.json"
    loaded = load_uris([vendor_path.as_uri()])
    assert not loaded.errors, [f"{e.code} {e.message}" for e in loaded.errors]

    out = tmp_path / "gen"
    found: list[str] = []
    try:
        run_gen(
            GenConfig(out_dir=str(out), output_layout="package"),
            loaded.root,
            generators=[
                entity_model(),
                names_generator(),
                rules_names_generator(),
                service_generator(),
                service_routes_generator(),
            ],
        )
    except Exception as exc:
        found.append(_normalize_error(f"{type(exc).__name__}: {exc}", out))

    if not found:
        py_files = sorted(out.rglob("*.py"))
        assert py_files, f"expected generated .py files for {api}"

        ruff = subprocess.run(
            [sys.executable, "-m", "ruff", "check", "--select", "F821", str(out)],
            capture_output=True,
            text=True,
            check=False,
        )
        if ruff.returncode != 0:
            found.append(_normalize_error(f"ruff: {ruff.stdout.strip() or ruff.stderr.strip()}", out))

        top_pkgs = sorted({p.relative_to(out).parts[0] for p in py_files})
        sys.path.insert(0, str(out))
        try:
            for py_file in py_files:
                mod = _module_name(out, py_file)
                if not mod:
                    continue
                try:
                    importlib.import_module(mod)
                except Exception as exc:
                    found.append(_normalize_error(f"import {mod}: {type(exc).__name__}: {exc}", out))
        finally:
            sys.path.remove(str(out))
            for mod_name in list(sys.modules):
                if any(mod_name == pkg or mod_name.startswith(f"{pkg}.") for pkg in top_pkgs):
                    del sys.modules[mod_name]

    expected = sorted(f["error"] for f in _load_known_faults(api))
    assert sorted(found) == expected, f"{api}: got {found!r}, expected {expected!r}"


@pytest.mark.parametrize("api", APIS)
def test_calls_with_path_key_are_refused_by_name(api: str) -> None:
    vendor_path = CORPUS / api / "meta.vendor.json"
    keyed_path = CORPUS / api / "calls-with-path-key.json"
    loaded = load_uris([vendor_path.as_uri(), keyed_path.as_uri()])

    want = _keyed_operations(api)
    assert [e.code.value for e in loaded.errors] == ["ERR_BINDING_PATH_MISMATCH"] * len(want)
    assert sorted(_named_operation(e.message) for e in loaded.errors) == want
