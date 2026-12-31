"""Tests for ``metaobjects generator new`` — scaffold a generator of the adopter's OWN.

Mirrors TypeScript's ``meta generator new`` (``cli/src/commands/generator.ts``): kebab-case
name, refused on a reference generator's name, a working commented skeleton whose
``generate()`` follows ``--scope``, ``--force`` to replace, and the ``module:symbol`` config
entry printed (like ``eject``, the command never edits ``metaobjects.config.yaml``).

The last test is the end-to-end proof: scaffold into a sample project, wire the entry, run
``metaobjects gen``, and assert the owned generator emitted — the skeleton is not just
written, it runs.
"""
from __future__ import annotations

from pathlib import Path

import metaobjects.core_types  # noqa: F401  — side-effect: registers attr classes
from metaobjects.cli import main
from tests.proof import prove_case

#: A known-loadable model (the persistence-conformance kitchen sink), reused the way
#: ``test_cli_config_gen`` reuses it, for the end-to-end test only.
FITNESS = (
    Path(__file__).parents[4] / "fixtures" / "persistence-conformance" / "canonical" / "meta.fitness.json"
)


def _new(tmp_path: Path, *argv: str) -> int:
    return main(["generator", "new", *argv, "--root", str(tmp_path)])


def _skeleton(tmp_path: Path, name: str) -> str:
    return (tmp_path / "codegen" / "generators" / f"{name.replace('-', '_')}.py").read_text()


# --- the happy path ---------------------------------------------------------------------


def test_creates_skeleton_and_prints_the_wiring_entry(tmp_path: Path, capsys) -> None:
    assert _new(tmp_path, "json-schema") == 0
    src = _skeleton(tmp_path, "json-schema")
    # A working generator: the factory the config entry names, and the entity-scope helper.
    assert "def json_schema_generator()" in src
    assert "per_entity(_emit)(ctx)" in src
    out = capsys.readouterr().out
    assert "Created codegen/generators/json_schema.py" in out
    assert "codegen.generators.json_schema:json_schema_generator" in out
    prove_case("own/generator-new")


def test_creates_the_package_init_files(tmp_path: Path) -> None:
    # The owned directory is a package, exactly as eject makes it, so the entry resolves.
    assert _new(tmp_path, "json-schema") == 0
    assert (tmp_path / "codegen" / "__init__.py").exists()
    assert (tmp_path / "codegen" / "generators" / "__init__.py").exists()


# --- --scope ----------------------------------------------------------------------------


def test_scope_package_uses_per_package(tmp_path: Path) -> None:
    assert _new(tmp_path, "openapi", "--scope", "package") == 0
    src = _skeleton(tmp_path, "openapi")
    assert "per_package(_emit)(ctx)" in src
    # Exactly the scope's helper is imported — not the others.
    assert "per_entity" not in src
    assert "per_model" not in src


def test_scope_model_uses_per_model(tmp_path: Path) -> None:
    assert _new(tmp_path, "data-dictionary", "--scope", "model") == 0
    src = _skeleton(tmp_path, "data-dictionary")
    assert "per_model(_emit)(ctx)" in src
    assert "per_entity" not in src
    assert "per_package" not in src


def test_scope_defaults_to_entity(tmp_path: Path) -> None:
    assert _new(tmp_path, "json-schema") == 0
    assert "per_entity(_emit)(ctx)" in _skeleton(tmp_path, "json-schema")


# --- the refusals -----------------------------------------------------------------------


def test_refuses_a_reference_generators_name(tmp_path: Path, capsys) -> None:
    # "entity" is a packaged generator's stable name.
    assert _new(tmp_path, "entity") == 2
    err = capsys.readouterr().err
    assert "reference generator" in err
    assert "metaobjects eject entity" in err
    assert not (tmp_path / "codegen" / "generators" / "entity.py").exists()


def test_refuses_a_non_kebab_name(tmp_path: Path, capsys) -> None:
    assert _new(tmp_path, "JsonSchema") == 2
    assert "kebab-case" in capsys.readouterr().err
    assert _new(tmp_path, "json_schema") == 2  # underscores are not kebab-case


def test_refuses_to_clobber_an_existing_copy_without_force(tmp_path: Path, capsys) -> None:
    assert _new(tmp_path, "json-schema") == 0
    assert _new(tmp_path, "json-schema") == 2
    assert "already exists" in capsys.readouterr().err


def test_force_replaces_an_existing_copy(tmp_path: Path) -> None:
    assert _new(tmp_path, "json-schema") == 0
    skel = tmp_path / "codegen" / "generators" / "json_schema.py"
    skel.write_text("# my hand edits\n", encoding="utf-8")
    assert _new(tmp_path, "json-schema", "--force") == 0
    assert "def json_schema_generator()" in skel.read_text()


# --- --no-wire ---------------------------------------------------------------------------


def test_no_wire_suppresses_the_config_hint(tmp_path: Path, capsys) -> None:
    assert _new(tmp_path, "json-schema", "--no-wire") == 0
    out = capsys.readouterr().out
    assert "Created codegen/generators/json_schema.py" in out
    assert "generators: [..." not in out


# --- the end-to-end proof: the skeleton RUNS ---------------------------------------------


def test_skeleton_runs_under_gen(tmp_path: Path) -> None:
    """Scaffold into a sample project, wire the entry, run gen — the owned generator emits."""
    meta = tmp_path / "metaobjects"
    meta.mkdir()
    (meta / "meta.fitness.json").write_text(FITNESS.read_text(), encoding="utf-8")
    cfg = tmp_path / "metaobjects.config.yaml"
    cfg.write_text(
        "metadata: metaobjects\ntargets:\n  app:\n    outDir: generated\n"
        "    generators: [entity]\n",
        encoding="utf-8",
    )
    assert _new(tmp_path, "json-schema") == 0
    # Wire the printed entry (the command never edits the config; the author does).
    cfg.write_text(
        "metadata: metaobjects\ntargets:\n  app:\n    outDir: generated\n"
        "    generators: [entity, codegen.generators.json_schema:json_schema_generator]\n",
        encoding="utf-8",
    )
    assert main(["gen", "--config", str(cfg)]) == 0
    # The owned generator wrote one JSON description per concrete entity.
    assert (tmp_path / "generated" / "Program.json").exists()
    import json

    described = json.loads((tmp_path / "generated" / "Program.json").read_text())
    assert described["name"] == "Program"
    assert isinstance(described["fields"], list) and described["fields"]