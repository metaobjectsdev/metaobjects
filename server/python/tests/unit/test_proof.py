from __future__ import annotations

from pathlib import Path

import pytest

from tests.proof import PROOF_DIR_VARIABLE, prove_case, prove_file, prove_together


def _lines(directory: Path) -> str:
    return (directory / "python.tsv").read_text(encoding="utf-8")


def test_a_passing_case_leaves_one_line(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    out = tmp_path / "proof"
    monkeypatch.setenv(PROOF_DIR_VARIABLE, str(out))
    prove_case("render-conformance/loop")
    assert _lines(out) == "python\trender-conformance/loop\n"


def test_a_file_on_disk_is_named_from_fixtures(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(PROOF_DIR_VARIABLE, str(tmp_path))
    prove_file(tmp_path / "fixtures" / "persistence-conformance" / "queries" / "one.yaml")
    assert _lines(tmp_path) == "python\tpersistence-conformance/queries/one\n"


def test_together_writes_once_all_have_passed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(PROOF_DIR_VARIABLE, str(tmp_path))
    passed = prove_together("object-model-conformance/meta", 2)
    passed()
    assert not (tmp_path / "python.tsv").exists()
    passed()
    assert _lines(tmp_path) == "python\tobject-model-conformance/meta\n"


def test_nothing_is_written_when_unset(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv(PROOF_DIR_VARIABLE, raising=False)
    prove_case("render-conformance/loop")
    prove_together("render-conformance/loop", 1)()
    assert list(tmp_path.iterdir()) == []
