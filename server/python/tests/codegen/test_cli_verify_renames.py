"""``metaobjects verify`` — the ``@renamedFrom`` advisories (ADR-0076), end to end.

Codes, paths and message text are gated cross-port by
``tests/conformance/test_renamed_from_check_conformance.py``; this pins the wiring.
"""

from __future__ import annotations

import shutil
from pathlib import Path

import pytest

from metaobjects.cli import main
from tests.codegen.config_helpers import as_config
from tests.codegen.gen_suite import GEN_SUITE

CASE = Path(__file__).parents[4] / "fixtures" / "renamed-from-check-conformance" / "stored-json-key"


def test_verify_prints_the_advisory_and_succeeds(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    meta = tmp_path / "meta"
    shutil.copytree(CASE / "input", meta)
    run = [str(meta), "--out", str(tmp_path / "out")]
    assert main(as_config(["gen", "--generators", GEN_SUITE, *run])) == 0
    capsys.readouterr()

    code = main(as_config(["verify", "--codegen", "--generators", GEN_SUITE, *run]))
    err = capsys.readouterr().err

    assert "metaobjects verify — renames: " in err
    assert "  WARN_RENAMED_FROM_STORED_JSON [" in err
    assert code == 0
