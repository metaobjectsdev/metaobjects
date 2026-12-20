"""Guarded routes codegen gates: service dependency refusal, import + ruff F821 + mypy --strict,
ejected guarded routes, and module docstrings (ADR-0066 Amendment 1)."""
from __future__ import annotations

import importlib
import json
import subprocess
import sys
import uuid
from pathlib import Path

import pytest

from metaobjects import load_uris
from metaobjects.api_settings import GUARD_REQUIRED, ApiSettings
from metaobjects.cli import main
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generators.entity_model import entity_model
from metaobjects.codegen.generators.filter_allowlist_generator import filter_allowlist_generator
from metaobjects.codegen.generators.names_generator import names_generator
from metaobjects.codegen.generators.router_generator import router_generator
from metaobjects.codegen.generators.service_generator import service_generator
from metaobjects.codegen.runner import run_gen

REPO = Path(__file__).parents[4]
GUARDED_META = REPO / "fixtures" / "api-contract-conformance" / "guarded" / "meta.json"
FITNESS_META = REPO / "fixtures" / "persistence-conformance" / "canonical" / "meta.fitness.json"


def _load_guarded(meta_path: Path):
    result = load_uris([meta_path.as_uri()])
    assert not result.errors, [e.message for e in result.errors]
    result.root.api = ApiSettings(guard=GUARD_REQUIRED)
    return result.root


def test_routes_refuses_generation_without_service_under_api_guard_required(tmp_path: Path) -> None:
    root = _load_guarded(GUARDED_META)
    with pytest.raises(ValueError, match=r'requires the "service" generator'):
        run_gen(
            GenConfig(out_dir=str(tmp_path / "gen")),
            root,
            generators=[entity_model(), filter_allowlist_generator(), router_generator()],
        )


@pytest.mark.parametrize("layout", ["flat", "package"])
@pytest.mark.parametrize("corpus", [GUARDED_META, FITNESS_META], ids=["guarded", "fitness"])
def test_guarded_generated_tree_imports_and_passes_ruff_f821(
    tmp_path: Path, layout: str, corpus: Path
) -> None:
    pytest.importorskip("fastapi")
    pkg = f"gengate_{uuid.uuid4().hex[:8]}"
    out_dir = tmp_path / pkg
    run_gen(
        GenConfig(out_dir=str(out_dir), emit_package_init=True, output_layout=layout),
        _load_guarded(corpus),
        generators=[
            entity_model(),
            names_generator(),
            filter_allowlist_generator(),
            service_generator(),
            router_generator(),
        ],
    )
    written = sorted(out_dir.rglob("*.py"))
    assert any(p.name.endswith("_router.py") for p in written)
    assert any(p.name.endswith("_service.py") for p in written)

    # 1. Import every emitted module (resolves cross-module imports between routers and services).
    sys.path.insert(0, str(tmp_path))
    try:
        failures: list[str] = []
        for path in written:
            dotted = ".".join(path.relative_to(tmp_path).with_suffix("").parts)
            if dotted.endswith(".__init__"):
                dotted = dotted[: -len(".__init__")]
            try:
                importlib.import_module(dotted)
            except Exception as exc:  # noqa: BLE001
                failures.append(f"{path.relative_to(out_dir)}: {type(exc).__name__}: {exc}")
        assert not failures, "\n".join(failures)
    finally:
        sys.path.remove(str(tmp_path))
        for name in [m for m in sys.modules if m.split(".")[0] == pkg]:
            del sys.modules[name]

    # 2. ruff F821 catches undefined names inside function bodies that import alone never runs.
    proc = subprocess.run(
        [
            sys.executable, "-m", "ruff", "check",
            "--no-cache", "--isolated",
            "--select", "F821,F822,F811,E9",
            "--output-format", "concise",
            str(out_dir),
        ],
        capture_output=True,
        text=True,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr


@pytest.mark.parametrize("layout", ["flat", "package"])
def test_guarded_routers_and_service_pass_mypy_strict(tmp_path: Path, layout: str) -> None:
    pytest.importorskip("mypy")
    pytest.importorskip("fastapi")
    out_dir = tmp_path / "generated"
    run_gen(
        GenConfig(out_dir=str(out_dir), emit_package_init=True, output_layout=layout),
        _load_guarded(GUARDED_META),
        generators=[
            entity_model(),
            filter_allowlist_generator(),
            service_generator(),
            router_generator(),
        ],
    )
    config = tmp_path / "mypy.ini"
    config.write_text("[mypy]\n")
    proc = subprocess.run(
        [
            sys.executable, "-m", "mypy",
            "--strict",
            "--config-file", str(config),
            "--cache-dir", str(tmp_path / ".mypy_cache"),
            "--no-error-summary",
            str(out_dir),
        ],
        capture_output=True,
        text=True,
        cwd=tmp_path,
    )
    assert proc.returncode in (0, 1), proc.stdout + proc.stderr
    relevant = [
        line
        for line in proc.stdout.splitlines()
        if any(s in line.split(":", 1)[0] for s in ("_router.py", "_service.py"))
        and ": error:" in line
    ]
    assert not relevant, "\n".join(relevant)


def test_ejected_routes_and_service_work_under_api_guard_required(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    pytest.importorskip("fastapi")
    (tmp_path / ".metaobjects").mkdir()
    (tmp_path / ".metaobjects" / "config.json").write_text(
        json.dumps({"schema_version": 1, "api": {"guard": "required"}})
    )
    (tmp_path / "metaobjects").mkdir()
    (tmp_path / "metaobjects" / "meta.json").write_text(GUARDED_META.read_text(encoding="utf-8"))
    pkg = f"genej_{uuid.uuid4().hex[:8]}"
    (tmp_path / "metaobjects.config.yaml").write_text(
        f"targets:\n  api:\n    outDir: {pkg}\n    generators: [\n"
        "      entity, filter-allowlist,\n"
        "      codegen.generators.service:service_generator,\n"
        "      codegen.generators.routes:router_generator\n"
        "    ]\n"
    )
    monkeypatch.chdir(tmp_path)
    assert main(["eject", "routes", "service"]) == 0
    assert main(["gen"]) == 0
    runtime_files = sorted(p.name for p in (tmp_path / pkg / "_runtime").glob("*.py"))
    assert "service_runtime.py" in runtime_files

    # Block installed runtime so only the generated package's owned copy can satisfy imports.
    for mod in (
        "metaobjects.codegen.runtime",
        "metaobjects.codegen.runtime.constraint_errors",
        "metaobjects.codegen.runtime.decimal_wire",
        "metaobjects.codegen.runtime.filter_parser",
        "metaobjects.codegen.runtime.service_runtime",
    ):
        monkeypatch.setitem(sys.modules, mod, None)
    sys.path.insert(0, str(tmp_path))
    try:
        for path in sorted((tmp_path / pkg).rglob("*.py")):
            dotted = ".".join(path.relative_to(tmp_path).with_suffix("").parts)
            if dotted.endswith(".__init__"):
                dotted = dotted[: -len(".__init__")]
            importlib.import_module(dotted)
    finally:
        sys.path.remove(str(tmp_path))
        for name in [m for m in sys.modules if m.split(".")[0] == pkg]:
            del sys.modules[name]


def test_router_module_docstring_reflects_guard_mode(tmp_path: Path) -> None:
    guarded_out = tmp_path / "guarded"
    run_gen(
        GenConfig(out_dir=str(guarded_out)),
        _load_guarded(GUARDED_META),
        generators=[entity_model(), filter_allowlist_generator(), service_generator(), router_generator()],
    )
    guarded_text = (guarded_out / "item_router.py").read_text()
    assert "api.guard: required" in guarded_text
    assert "include(app, policy=..., get_actor=...)" in guarded_text

    open_root = load_uris([GUARDED_META.as_uri()]).root
    open_root.api = ApiSettings()
    open_out = tmp_path / "open"
    run_gen(
        GenConfig(out_dir=str(open_out)),
        open_root,
        generators=[entity_model(), filter_allowlist_generator(), router_generator()],
    )
    open_text = (open_out / "item_router.py").read_text()
    assert '`"api": {"guard": "required"}`' in open_text
    assert "def include(" not in open_text
