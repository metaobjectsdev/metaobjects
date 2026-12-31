"""fixtures/codegen-conformance/xpkg-value-object-refs/ (Python lane).

One generated module meets two same-named types from two packages: ``acme::app::Host`` holds
``acme::alpha::Note`` and ``acme::beta::Note``, and the projection ``acme::app::Summary`` sits
beside the value object ``acme::alpha::Summary``. Nothing is renamed. Under the package layout
(each package its own subpackage) every module that meets a pair binds it unambiguously: a
module-qualified reference or an ``as`` alias, never a bare name that one import shadows.

Python's compile check is the one the codegen-compile gate uses: import the generated package,
then ruff for undefined and redefined names. Under the flat layout the pairs share one module
directory and the generator refuses the model with ``ERR_NAME_COLLISION``.
"""
from __future__ import annotations

import ast
import importlib
import subprocess
import sys
from pathlib import Path

import pytest

from metaobjects import load_uris
from metaobjects.codegen.config import GenConfig
from metaobjects.codegen.generators.entity_model import entity_model
from metaobjects.codegen.generators.filter_allowlist_generator import filter_allowlist_generator
from metaobjects.codegen.generators.names_generator import names_generator
from metaobjects.codegen.generators.router_generator import router_generator
from metaobjects.codegen.runner import run_gen
from tests.proof import prove_together

CORPUS = Path(__file__).parents[4] / "fixtures" / "codegen-conformance" / "xpkg-value-object-refs" / "input"


def _load():
    result = load_uris([p.as_uri() for p in sorted(CORPUS.glob("*.json"))])
    assert not result.errors, [f"{e.code}: {e.message}" for e in result.errors]
    return result.root


def _generate(out_dir: Path, layout: str) -> list[Path]:
    config = GenConfig(out_dir=str(out_dir), emit_package_init=True, output_layout=layout)
    run_gen(config, _load(), generators=[entity_model(), names_generator(), filter_allowlist_generator(), router_generator()])
    return sorted(out_dir.rglob("*.py"))


_passed = prove_together("codegen-conformance/xpkg-value-object-refs", 2)


def test_flat_layout_refuses_the_pairs(tmp_path: Path) -> None:
    with pytest.raises(Exception, match=r"ERR_NAME_COLLISION"):
        _generate(tmp_path / "generated", "flat")
    _passed()


def test_package_layout_imports_checks_and_binds_every_pair(tmp_path: Path) -> None:
    out_dir = tmp_path / "generated"
    written = _generate(out_dir, "package")
    names = {p.relative_to(out_dir).as_posix() for p in written}
    for expected in ("acme/app/Host.py", "acme/alpha/Note.py", "acme/beta/Note.py",
                     "acme/alpha/Summary.py", "acme/app/Summary.py"):
        assert expected in names, f"expected {expected}; saw {sorted(names)}"

    sys.path.insert(0, str(tmp_path))
    try:
        failures: list[str] = []
        for path in written:
            dotted = ".".join(path.relative_to(tmp_path).with_suffix("").parts)
            if dotted.endswith(".__init__"):
                dotted = dotted[: -len(".__init__")]
            if path.name.endswith("_router.py"):
                continue  # the framework tier imports FastAPI: ruff below, the api-contract lane boots it
            try:
                importlib.import_module(dotted)
            except Exception as exc:  # noqa: BLE001 - every failure mode is a finding
                failures.append(f"{path.relative_to(out_dir)}: {type(exc).__name__}: {exc}")
        assert not failures, "\n".join(failures)
    finally:
        sys.path.remove(str(tmp_path))
        for name in [m for m in sys.modules if m.split(".")[0] == "generated"]:
            del sys.modules[name]

    proc = subprocess.run(
        [sys.executable, "-m", "ruff", "check", "--no-cache", "--isolated",
         "--select", "F821,F822,F811,E9", "--output-format", "concise", str(out_dir)],
        capture_output=True, text=True,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr

    # Every module that imports a same-named pair binds each under a distinct local name.
    for path in written:
        tree = ast.parse(path.read_text())
        bound: dict[str, list[str]] = {}
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom):
                for alias in node.names:
                    bound.setdefault(alias.asname or alias.name, []).append(f"{node.module}.{alias.name}")
            elif isinstance(node, ast.Import):
                for alias in node.names:
                    bound.setdefault(alias.asname or alias.name, []).append(alias.name)
        clashes = {k: v for k, v in bound.items() if len(set(v)) > 1}
        assert not clashes, f"{path.relative_to(out_dir)} binds one local name to two types: {clashes}"

    host = (out_dir / "acme/app/Host.py").read_text()
    # Both Notes are reachable from Host under different names.
    assert "from ..alpha.Note import Note as AcmeAlphaNote" in host
    assert "from ..beta.Note import Note as AcmeBetaNote" in host
    assert "fromAlpha: AcmeAlphaNote | None" in host
    assert "fromBeta: list[AcmeBetaNote] | None" in host
    assert "byKey: dict[str, AcmeBetaNote] | None" in host
    _passed()
