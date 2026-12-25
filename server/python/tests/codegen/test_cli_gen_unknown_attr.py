"""`metaobjects gen` loads leniently, `verify` strictly (ADR-0023).

An unknown attribute — `isAbstrakt: true` meant as `abstract`, a misspelt `required` —
used to pass `gen` without a word while `verify` rejected the same file with
ERR_UNKNOWN_ATTR, and the typo changed the output (the "abstract" base got a model
file). `gen` now names each finding (attribute, node, file) as a warning on stderr and
keeps its exit code.
"""
from __future__ import annotations

from pathlib import Path

from metaobjects.cli import main
from tests.codegen.config_helpers import as_config

TYPO_YAML = """
metadata:
  package: app
  children:
    - object.entity:
        name: BaseThing
        isAbstrakt: true
        children:
          - field.long: { name: id }
    - object.entity:
        name: Talk
        extends: BaseThing
        children:
          - source.rdb: { table: talks }
          - field.string: { name: title, requird: true }
          - identity.primary: { name: pk, fields: [id] }
"""

CLEAN_YAML = TYPO_YAML.replace("isAbstrakt: true", "abstract: true").replace("requird", "required")


def _meta(tmp_path: Path, text: str) -> str:
    d = tmp_path / "metaobjects"
    d.mkdir()
    (d / "meta.app.yaml").write_text(text)
    return str(d)


def test_gen_warns_on_each_unknown_attribute_and_keeps_exit_code(tmp_path: Path, capsys) -> None:
    meta_dir = _meta(tmp_path, TYPO_YAML)
    rc = main(as_config(["gen", "--generators", "entity", meta_dir, "--out", str(tmp_path / "out")]))
    assert rc == 0
    err = capsys.readouterr().err
    assert "ERR_UNKNOWN_ATTR" in err
    assert "isAbstrakt" in err and "BaseThing" in err
    assert "requird" in err and "title" in err
    assert "meta.app.yaml" in err
    assert "metaobjects verify" in err


def test_gen_config_mode_warns_too(tmp_path: Path, capsys) -> None:
    _meta(tmp_path, TYPO_YAML)
    cfg = tmp_path / "metaobjects.config.yaml"
    cfg.write_text("targets:\n  models:\n    outDir: gen/models\n    generators: [entity]\n")
    rc = main(["gen", "--config", str(cfg)])
    assert rc == 0
    err = capsys.readouterr().err
    assert "ERR_UNKNOWN_ATTR" in err
    assert "requird" in err


def test_gen_clean_model_prints_no_unknown_attr_warning(tmp_path: Path, capsys) -> None:
    meta_dir = _meta(tmp_path, CLEAN_YAML)
    rc = main(as_config(["gen", "--generators", "entity", meta_dir, "--out", str(tmp_path / "out")]))
    assert rc == 0
    assert "ERR_UNKNOWN_ATTR" not in capsys.readouterr().err


def test_gen_strict_refuses_an_unknown_attribute_and_writes_nothing(tmp_path: Path, capsys) -> None:
    _meta(tmp_path, TYPO_YAML)
    cfg = tmp_path / "metaobjects.config.yaml"
    cfg.write_text("targets:\n  models:\n    outDir: gen/models\n    generators: [entity]\n")
    rc = main(["gen", "--strict", "--config", str(cfg)])
    assert rc != 0
    err = capsys.readouterr().err
    assert "ERR_UNKNOWN_ATTR" in err and "requird" in err
    assert "gen --strict is strict (ADR-0023)" in err
    assert not (tmp_path / "gen").exists()


def test_gen_strict_passes_a_clean_model(tmp_path: Path) -> None:
    _meta(tmp_path, CLEAN_YAML)
    cfg = tmp_path / "metaobjects.config.yaml"
    cfg.write_text("targets:\n  models:\n    outDir: gen/models\n    generators: [entity]\n")
    assert main(["gen", "--strict", "--config", str(cfg)]) == 0


def test_lenient_advice_names_the_strict_flag(tmp_path: Path, capsys) -> None:
    _meta(tmp_path, TYPO_YAML)
    cfg = tmp_path / "metaobjects.config.yaml"
    cfg.write_text("targets:\n  models:\n    outDir: gen/models\n    generators: [entity]\n")
    assert main(["gen", "--config", str(cfg)]) == 0
    assert "--strict" in capsys.readouterr().err


# ---------------------------------------------------------------------------
# ONE load, not two (the TS `loadMemoryWithFindings` derivation, mirrored): the
# unknown-attr findings come from Check 0 re-run IN MEMORY over the lenient tree,
# so a lenient `gen` parses the model exactly once — clean model or not.
# ---------------------------------------------------------------------------


def _count_loader_loads(monkeypatch) -> list:
    """Wrap ``MetaDataLoader.load`` with a counter; returns the (shared) count list."""
    from metaobjects import MetaDataLoader

    counts = [0]
    original = MetaDataLoader.load

    def counting_load(self, sources):
        counts[0] += 1
        return original(self, sources)

    monkeypatch.setattr(MetaDataLoader, "load", counting_load)
    return counts


def test_lenient_gen_loads_the_model_once_on_a_clean_model(tmp_path: Path, monkeypatch) -> None:
    _meta(tmp_path, CLEAN_YAML)
    cfg = tmp_path / "metaobjects.config.yaml"
    cfg.write_text("targets:\n  models:\n    outDir: gen/models\n    generators: [entity]\n")
    counts = _count_loader_loads(monkeypatch)
    assert main(["gen", "--config", str(cfg)]) == 0
    assert counts[0] == 1


def test_lenient_gen_loads_the_model_once_with_an_unknown_attr(tmp_path: Path, capsys, monkeypatch) -> None:
    # The findings a second strict load used to supply are derived from the one lenient
    # tree — the warning still names attribute, node and file, and the model still parses once.
    _meta(tmp_path, TYPO_YAML)
    cfg = tmp_path / "metaobjects.config.yaml"
    cfg.write_text("targets:\n  models:\n    outDir: gen/models\n    generators: [entity]\n")
    counts = _count_loader_loads(monkeypatch)
    assert main(["gen", "--config", str(cfg)]) == 0
    assert counts[0] == 1
    err = capsys.readouterr().err
    assert "ERR_UNKNOWN_ATTR" in err and "requird" in err and "meta.app.yaml" in err


def test_strict_gen_loads_the_model_once(tmp_path: Path, monkeypatch) -> None:
    _meta(tmp_path, CLEAN_YAML)
    cfg = tmp_path / "metaobjects.config.yaml"
    cfg.write_text("targets:\n  models:\n    outDir: gen/models\n    generators: [entity]\n")
    counts = _count_loader_loads(monkeypatch)
    assert main(["gen", "--strict", "--config", str(cfg)]) == 0
    assert counts[0] == 1
