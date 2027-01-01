"""`metaobjects eject` — own a reference generator (ADR-0034 Amendment 3).

An adopter copies a generator into `codegen/generators/`, wires it as `module:symbol`, and
`gen` / `verify --codegen` run the copy instead of the packaged one. The copy is verbatim;
eject never overwrites without --force and never edits the config.
"""
from __future__ import annotations

import importlib
import os
import sys
from pathlib import Path

import pytest

from metaobjects.cli import main
from metaobjects.codegen.generator_registry import GENERATOR_REGISTRY
from tests.proof import prove_case

FITNESS = (
    Path(__file__).parents[4]
    / "fixtures"
    / "persistence-conformance"
    / "canonical"
    / "meta.fitness.json"
)


def _packaged_source(name: str) -> str:
    entry = GENERATOR_REGISTRY[name]
    assert entry.source_module is not None
    module = importlib.import_module(entry.source_module)
    return Path(module.__file__).read_text(encoding="utf-8")


def _project(tmp_path: Path, generators: str) -> Path:
    (tmp_path / "metaobjects").mkdir()
    (tmp_path / "metaobjects" / "meta.fitness.json").write_text(FITNESS.read_text())
    cfg = tmp_path / "metaobjects.config.yaml"
    cfg.write_text(f"targets:\n  models:\n    outDir: gen\n    generators: [{generators}]\n")
    return cfg


def test_every_ejectable_entry_names_its_source(tmp_path: Path) -> None:
    ejectable = [e for e in GENERATOR_REGISTRY.values() if e.source_module is not None]
    # Which generators are ejectable, and why the rest are not, is asserted against the
    # shared file in tests/conformance/test_eject_contract.py.
    assert ejectable
    for e in ejectable:
        module = importlib.import_module(e.source_module)
        assert callable(getattr(module, e.symbol)), e.name


def test_eject_copies_verbatim_and_refuses_to_overwrite(tmp_path: Path, monkeypatch, capsys) -> None:
    monkeypatch.chdir(tmp_path)
    assert main(["eject", "entity"]) == 0
    copy = tmp_path / "codegen" / "generators" / "entity.py"
    assert copy.read_text(encoding="utf-8") == _packaged_source("entity")
    assert (tmp_path / "codegen" / "__init__.py").exists()
    assert (tmp_path / "codegen" / "generators" / "__init__.py").exists()
    out = capsys.readouterr().out
    assert "codegen.generators.entity:entity_model" in out

    copy.write_text("# mine\n", encoding="utf-8")
    assert main(["eject", "entity"]) == 1
    assert copy.read_text(encoding="utf-8") == "# mine\n"
    assert main(["eject", "entity", "--force"]) == 0
    assert copy.read_text(encoding="utf-8") == _packaged_source("entity")


def test_eject_force_over_the_reference_writes_nothing(
    tmp_path: Path, monkeypatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.chdir(tmp_path)
    assert main(["eject", "routes"]) == 0
    copy = tmp_path / "codegen" / "generators" / "routes.py"
    # A sentinel mtime: a rewrite of the same bytes would move it.
    os.utime(copy, ns=(1_000_000_000, 1_000_000_000))
    capsys.readouterr()
    assert main(["eject", "routes", "--force"]) == 0
    assert copy.stat().st_mtime_ns == 1_000_000_000
    assert "unchanged routes -> codegen/generators/routes.py" in capsys.readouterr().out


def test_eject_unknown_name_writes_nothing(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.chdir(tmp_path)
    assert main(["eject", "entity", "nope"]) == 2
    assert not (tmp_path / "codegen").exists()


def test_owned_copy_unchanged_generates_identical_output(tmp_path: Path, monkeypatch) -> None:
    packaged = tmp_path / "packaged"
    packaged.mkdir()
    _project(packaged, "entity")
    monkeypatch.chdir(packaged)
    assert main(["gen"]) == 0

    owned = tmp_path / "owned"
    owned.mkdir()
    _project(owned, "codegen.generators.entity:entity_model")
    monkeypatch.chdir(owned)
    assert main(["eject", "entity"]) == 0
    assert main(["gen"]) == 0

    a = {p.relative_to(packaged / "gen"): p.read_bytes() for p in (packaged / "gen").rglob("*.py")}
    b = {p.relative_to(owned / "gen"): p.read_bytes() for p in (owned / "gen").rglob("*.py")}
    assert a and a == b


def test_an_ejected_metamodel_docs_copy_honours_its_sub_dir_option(tmp_path: Path, monkeypatch) -> None:
    """The documented `subDir` option moves the pages for the owned copy exactly as it does
    for the packaged generator; an owned copy that ignored it would still write `metamodel/`."""
    packaged = tmp_path / "packaged"
    packaged.mkdir()
    _project(packaged, '{name: metamodel-docs, options: {subDir: ref}}')
    monkeypatch.chdir(packaged)
    assert main(["gen"]) == 0

    owned = tmp_path / "owned"
    owned.mkdir()
    _project(owned, '{name: "codegen.generators.metamodel_docs:metamodel_docs_generator", options: {subDir: ref}}')
    monkeypatch.chdir(owned)
    assert main(["eject", "metamodel-docs"]) == 0
    assert main(["gen"]) == 0

    a = {p.relative_to(packaged / "gen"): p.read_bytes() for p in (packaged / "gen").rglob("*.md")}
    b = {p.relative_to(owned / "gen"): p.read_bytes() for p in (owned / "gen").rglob("*.md")}
    assert Path("ref/INDEX.md") in b and not (owned / "gen" / "metamodel").exists()
    assert a == b


def test_edited_owned_copy_drives_gen_and_verify(tmp_path: Path, monkeypatch) -> None:
    _project(tmp_path, "codegen.generators.entity:entity_model")
    monkeypatch.chdir(tmp_path)
    assert main(["eject", "entity"]) == 0
    copy = tmp_path / "codegen" / "generators" / "entity.py"
    source = copy.read_text(encoding="utf-8")
    marker = "OWNED-BY-THE-ADOPTER"
    # Edit the emit logic: prefix every generated module with a marker line.
    edited = source.replace(
        "class EntityModelGenerator",
        f"_MARKER = '# {marker}\\n'\n\n\nclass EntityModelGenerator",
        1,
    )
    assert edited != source
    edited += (
        "\n\n_orig_generate = EntityModelGenerator.generate\n\n\n"
        "def _marked(self, ctx):\n"
        "    files = _orig_generate(self, ctx)\n"
        "    for f in files:\n"
        "        f.content = _MARKER + f.content\n"
        "    return files\n\n\n"
        "EntityModelGenerator.generate = _marked\n"
    )
    copy.write_text(edited, encoding="utf-8")

    assert main(["gen"]) == 0
    program = (tmp_path / "gen" / "Program.py").read_text(encoding="utf-8")
    assert marker in program
    assert main(["verify", "--codegen"]) == 0
    prove_case("own/eject")


def test_list_marks_owned_copies(tmp_path: Path, monkeypatch, capsys) -> None:
    monkeypatch.chdir(tmp_path)
    assert main(["eject", "names"]) == 0
    capsys.readouterr()
    assert main(["gen", "--list"]) == 0
    out = capsys.readouterr().out
    line = next(ln for ln in out.splitlines() if ln.startswith("names — "))
    assert "[owned — identical]" in line

    copy = tmp_path / "codegen" / "generators" / "names.py"
    copy.write_text(copy.read_text(encoding="utf-8") + "\n# my change\n", encoding="utf-8")
    assert main(["gen", "--list"]) == 0
    out = capsys.readouterr().out
    line = next(ln for ln in out.splitlines() if ln.startswith("names — "))
    assert "[owned — DIFFERS: 0 behind, 1 of your own]" in line


@pytest.mark.parametrize("token", ["codegen.generators.missing:x", "nocolon.module"])
def test_bad_owned_token_is_a_clear_error(tmp_path: Path, monkeypatch, capsys, token: str) -> None:
    _project(tmp_path, token)
    monkeypatch.chdir(tmp_path)
    assert main(["gen"]) != 0
    assert token.split(":")[0] in capsys.readouterr().err


WORKED_EXAMPLE = Path(__file__).parents[4] / "fixtures" / "requirement-test-identity-conformance" / "worked-example"
_REQUIREMENT_BLOCK = (
    "requirementTests:\n  witnessModule: app.witnesses\n  grain: member\n"
    "  renderer: codegen.requirement_renderer:render\n  warnUncovered: false\n"
)
#: A project renderer. It imports the hook types from the PACKAGE, as every adopter's does, so
#: the generator that receives its result may be the packaged one or an ejected copy of it.
_RENDERER = (
    "from metaobjects.codegen.requirement_hooks import RenderedTest\n\n\n"
    "def render(args):\n"
    "    if args.identity.skip is not None:\n"
    "        return None\n"
    "    return RenderedTest(\n"
    "        imports=('import json',),\n"
    "        source='def test_mine():\\n    json.dumps(1)\\n',\n"
    "    )\n"
)


def _requirement_project(root: Path, generators: str) -> Path:
    (root / "metaobjects").mkdir()
    for doc in sorted((WORKED_EXAMPLE / "input").iterdir()):
        (root / "metaobjects" / doc.name).write_text(doc.read_text(encoding="utf-8"), encoding="utf-8")
    (root / "codegen").mkdir(exist_ok=True)
    (root / "codegen" / "__init__.py").write_text("", encoding="utf-8")
    (root / "codegen" / "requirement_renderer.py").write_text(_RENDERER, encoding="utf-8")
    cfg = root / "metaobjects.config.yaml"
    cfg.write_text(
        f"{_REQUIREMENT_BLOCK}targets:\n  main:\n    outDir: gen\n    generators: [{generators}]\n",
        encoding="utf-8",
    )
    return cfg


def test_an_unchanged_ejected_requirement_tests_copy_generates_identical_output(
    tmp_path: Path, monkeypatch
) -> None:
    packaged = tmp_path / "packaged"
    packaged.mkdir()
    _requirement_project(packaged, "requirement-tests")
    monkeypatch.chdir(packaged)
    assert main(["gen"]) == 0

    owned = tmp_path / "owned"
    owned.mkdir()
    _requirement_project(owned, "codegen.generators.requirement_tests:requirement_tests_generator")
    monkeypatch.chdir(owned)
    assert main(["eject", "requirement-tests"]) == 0
    assert (owned / "codegen" / "generators" / "requirement_tests.py").read_text(encoding="utf-8") == (
        _packaged_source("requirement-tests")
    )
    assert main(["gen"]) == 0

    a = {p.relative_to(packaged / "gen"): p.read_bytes() for p in (packaged / "gen").rglob("*.py")}
    b = {p.relative_to(owned / "gen"): p.read_bytes() for p in (owned / "gen").rglob("*.py")}
    assert a and a == b
    # The NON-default block is what proves the owned copy still reads its options.
    text = a[Path("requirements/test_acme_shop_requirements.py")].decode("utf-8")
    assert '_WITNESS_MODULE = "app.witnesses"' in text
    assert "def req_acme_shop_Orders_Recorded__Order():" not in text  # the renderer replaced it
    assert "def test_mine():" in text and "import json" in text  # the project renderer ran
    assert "def req_acme_shop_Orders_Refunded():" in text  # None kept the default (planned)
    assert main(["verify", "--codegen"]) == 0


def test_an_edited_ejected_requirement_tests_copy_drives_gen(tmp_path: Path, monkeypatch) -> None:
    _requirement_project(tmp_path, "codegen.generators.requirement_tests:requirement_tests_generator")
    monkeypatch.chdir(tmp_path)
    assert main(["eject", "requirement-tests"]) == 0
    copy = tmp_path / "codegen" / "generators" / "requirement_tests.py"
    source = copy.read_text(encoding="utf-8")
    assert source.count('"unimplemented requirement: "') == 1
    copy.write_text(
        source.replace('"unimplemented requirement: "', '"NOT YET WITNESSED: "'), encoding="utf-8"
    )
    assert main(["gen"]) == 0
    text = (tmp_path / "gen" / "requirements" / "test_acme_shop_requirements.py").read_text(encoding="utf-8")
    assert "NOT YET WITNESSED: " in text and "unimplemented requirement" not in text


def test_an_owned_copy_is_imported_from_its_own_project_after_another_projects_config_provider_ran(
    tmp_path: Path, monkeypatch
) -> None:
    """Project A's config provider is imported with the config directory on `sys.path` and no
    help from the owned-generator resolver, so `codegen` is cached from A. Project B, in the
    same process, must still generate from B's own ejected `entity`."""
    # A fresh process would hold no `codegen` yet; config providers are imported with plain
    # importlib, so earlier tests' copies would otherwise answer for project A.
    for name in [k for k in sys.modules if k == "codegen" or k.startswith("codegen.")]:
        monkeypatch.delitem(sys.modules, name)
    a = tmp_path / "a"
    a.mkdir()
    cfg_a = _project(a, "names")
    cfg_a.write_text(f"providers: ['codegen.providers:p']\n{cfg_a.read_text()}", encoding="utf-8")
    (a / "codegen").mkdir()
    (a / "codegen" / "__init__.py").write_text("")
    (a / "codegen" / "providers.py").write_text(
        "from metaobjects.provider import Provider\n\np = Provider('a-provider', ('metaobjects-core-types',))\n"
    )
    monkeypatch.chdir(a)
    assert main(["gen"]) == 0

    b = tmp_path / "b"
    b.mkdir()
    _project(b, "codegen.generators.entity:entity_model")
    monkeypatch.chdir(b)
    assert main(["eject", "entity"]) == 0
    assert main(["gen"]) == 0
    assert any((b / "gen").rglob("*.py"))
    assert main(["verify", "--codegen"]) == 0
