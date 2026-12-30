"""Unit tests for `metaobjects gen --list` and `--generators` (stable-name selection).

ADR-0021 D3. ``gen --list`` prints the registered generators (stable name +
description) and exits 0 without running codegen. ``--generators a,b`` selects a
subset by stable name via the registry; an unknown name is a clear error (exit
non-zero). Omitting ``--generators`` keeps the existing default suite behavior.
"""
from __future__ import annotations

from pathlib import Path

from metaobjects.cli import main
from metaobjects.codegen.generator_registry import GENERATOR_REGISTRY, list_generators
from tests.codegen.gen_suite import GEN_SUITE
from tests.codegen.config_helpers import as_config

FIXTURE = (
    Path(__file__).parents[4]
    / "fixtures"
    / "persistence-conformance"
    / "canonical"
    / "meta.fitness.json"
)


def _meta_dir(tmp_path: Path) -> str:
    d = tmp_path / "meta"
    d.mkdir()
    (d / "meta.fitness.json").write_text(FIXTURE.read_text())
    return str(d)


def test_gen_list_prints_all_and_exits_zero(capsys, tmp_path: Path) -> None:
    rc = main(["gen", "--generators", GEN_SUITE, "--list"])
    assert rc == 0
    out = capsys.readouterr().out
    # ADR-0034 Amendment 3: the listing says these are reference helpers you own by eject.
    assert out.startswith("Reference generators — each is a helper, not a guarantee")
    assert "metaobjects eject <name>" in out
    # Every registered stable name appears in the listing.
    for name in GENERATOR_REGISTRY:
        assert name in out, f"--list omitted {name!r}"
    # Exactly the 22 registered names (`docs-site` joined in MO-130; `metamodel-docs` joined in MO-130; `requirements` and `agent-docs` joined in G-PY-1; ADR-0056 removed `payload`; FR-023 added `shared-model`; AS-py added `service` and `service-routes`; the security-tests generator added `security-tests`; `rules-names` came with the generated names of operations)
    assert len(GENERATOR_REGISTRY) == 22
    assert "payload" not in GENERATOR_REGISTRY
    # A template-tier generator says it needs the entity generator's models.
    assert "output-parser — " in out
    assert [ln for ln in out.splitlines() if ln.startswith("output-parser — ")][0].endswith(
        "(requires: entity)"
    )
    # One line per generator, "<name> — <description>".
    listed = [e.name for e in list_generators()]
    assert sorted(listed) == sorted(GENERATOR_REGISTRY.keys())


def test_gen_list_does_not_run_codegen(capsys, tmp_path: Path, monkeypatch) -> None:
    monkeypatch.chdir(tmp_path)
    out = tmp_path / "out"
    rc = main(as_config(["gen", "--generators", GEN_SUITE, "--list", "--out", str(out)]))
    assert rc == 0
    # --list must NOT write any generated files even when --out is given.
    assert not out.exists() or not list(out.rglob("*.py"))


def test_generators_selects_subset_by_stable_name(tmp_path: Path) -> None:
    meta_dir = _meta_dir(tmp_path)
    out = tmp_path / "out"
    rc = main(as_config(["gen", meta_dir, "--out", str(out), "--generators", "entity"]))
    assert rc == 0
    files = {p.name for p in out.rglob("*.py")}
    # entity-only selection emits the Program entity model...
    assert "Program.py" in files


def test_template_generator_reachable_via_generators(tmp_path: Path) -> None:
    # `template` is NOT in the default suite, but the registry makes it reachable.
    assert "template" in GENERATOR_REGISTRY
    meta_dir = _meta_dir(tmp_path)
    out = tmp_path / "out"
    # The registry's `template` primitive walks to zero outputs (no-op default),
    # so selecting it alone is a valid, non-throwing run that writes nothing.
    rc = main(as_config(["gen", meta_dir, "--out", str(out), "--generators", "template"]))
    assert rc == 0


def test_unknown_generator_name_is_clear_error(capsys, tmp_path: Path) -> None:
    meta_dir = _meta_dir(tmp_path)
    out = tmp_path / "out"
    rc = main(as_config(["gen", meta_dir, "--out", str(out), "--generators", "entity,bogus"]))
    assert rc != 0
    err = capsys.readouterr().err
    assert "bogus" in err


def test_template_tier_without_entity_warns(capsys, tmp_path: Path) -> None:
    """ADR-0056 rule 6 — the template tier imports the value objects' models from the
    entity generator's modules, so selecting it without ``entity`` warns (advisory: an
    adopter may keep hand-written models at those paths)."""
    meta_dir = _meta_dir(tmp_path)
    rc = main(as_config(["gen", meta_dir, "--out", str(tmp_path / "out"), "--generators", "extractor"]))
    assert rc == 0
    err = capsys.readouterr().err
    assert 'warning: "extractor" is selected but "entity" is not.' in err


def test_routes_without_filter_allowlist_warns(capsys, tmp_path: Path) -> None:
    """The router imports ``<entity>_filter_allowlist``; selecting ``routes`` without it
    generated a package that failed at import with ModuleNotFoundError and no warning."""
    meta_dir = _meta_dir(tmp_path)
    rc = main(
        as_config(["gen", meta_dir, "--out", str(tmp_path / "out"), "--generators", "entity,names,routes"])
    )
    assert rc == 0
    err = capsys.readouterr().err
    assert 'warning: "routes" is selected but "filter-allowlist" is not.' in err


def test_routes_with_its_requires_does_not_warn(capsys, tmp_path: Path) -> None:
    meta_dir = _meta_dir(tmp_path)
    rc = main(
        as_config(["gen", meta_dir, "--out", str(tmp_path / "out"),
         "--generators", "entity,names,filter-allowlist,routes"])
    )
    assert rc == 0
    assert "is selected but" not in capsys.readouterr().err


def test_template_tier_with_entity_does_not_warn(capsys, tmp_path: Path) -> None:
    meta_dir = _meta_dir(tmp_path)
    rc = main(
        as_config(["gen", meta_dir, "--out", str(tmp_path / "out"), "--generators", "entity,extractor"])
    )
    assert rc == 0
    assert "is selected but" not in capsys.readouterr().err
