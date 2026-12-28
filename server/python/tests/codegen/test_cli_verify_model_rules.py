"""``metaobjects verify`` — the model-rules gate (round 2 call 16(a)), end to end.

Codes, paths and message text are gated cross-port by
``tests/conformance/test_model_rules_conformance.py`` and
``tests/conformance/test_systems_rules_conformance.py``; these tests pin the wiring: the summary
line on every run, an error finding reaching the exit code, and a model with no system finding
nothing.
"""

from __future__ import annotations

import shutil
from pathlib import Path

import pytest

from metaobjects.cli import main
from tests.codegen.config_helpers import as_config
from tests.codegen.gen_suite import GEN_SUITE

REPOS = Path(__file__).parents[4] / "fixtures" / "systems-conformance" / "quillhaven" / "repos"
TIDEWELL = REPOS / "quillhaven-common" / "metaobjects" / "meta.tidewell.yaml"
NOOP = Path(__file__).parents[4] / "fixtures" / "codegen-noop" / "rules"

SUMMARY = "metaobjects verify — model rules: 8 rule(s) from 3 provider(s)."


def _verify(tmp_path: Path, meta_dir: Path) -> int:
    out = tmp_path / "out"
    args = ["--generators", GEN_SUITE, str(meta_dir), "--out", str(out)]
    assert main(as_config(["gen", *args])) == 0
    return main(as_config(["verify", "--codegen", *args]))


def test_a_model_with_no_system_prints_the_summary_and_nothing_else(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    meta = tmp_path / "meta"
    meta.mkdir()
    shutil.copy(NOOP / "without" / "meta.purchasing.json", meta / "meta.purchasing.json")
    code = _verify(tmp_path, meta)
    err = capsys.readouterr().err
    assert SUMMARY in err
    assert "model rules: " not in err.replace(SUMMARY, "")
    assert code == 0


def test_a_clean_system_passes(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    meta = tmp_path / "meta"
    meta.mkdir()
    shutil.copy(TIDEWELL, meta / "meta.tidewell.yaml")
    code = _verify(tmp_path, meta)
    err = capsys.readouterr().err
    assert SUMMARY in err
    assert "ERR_API_" not in err
    assert code == 0


def test_an_error_finding_exits_1(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    meta = tmp_path / "meta"
    meta.mkdir()
    text = TIDEWELL.read_text(encoding="utf-8")
    broken = text.replace("              provides:\n                - CustomsFilingIntake\n", "")
    assert broken != text
    (meta / "meta.tidewell.yaml").write_text(broken, encoding="utf-8")
    code = _verify(tmp_path, meta)
    err = capsys.readouterr().err
    assert SUMMARY in err
    assert (
        '  ERR_API_NO_PROVIDER [tidewell::CustomsFilingIntake]: api.batch "tidewell::CustomsFilingIntake" '
        "has no provider: no app names it in @provides. Add it to the @provides of the app that serves it."
    ) in err
    assert "metaobjects verify — model rules: 1 error(s)." in err
    assert code == 1


def test_warn_credential_by_view_advises_without_failing(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    meta = tmp_path / "meta"
    meta.mkdir()
    (meta / "meta.auth.yaml").write_text(
        "\n".join(
            [
                "metadata:",
                "  package: acme::auth",
                "  children:",
                "    - object.entity:",
                "        name: Account",
                "        children:",
                "          - field.long: { name: id }",
                "          - field.string:",
                "              name: legacyPin",
                "              children:",
                "                - view.password: {}",
                "          - field.string:",
                "              name: migratedPin",
                "              secret: true",
                "              children:",
                "                - view.password: {}",
                "          - field.string: { name: apiKey, secret: true }",
                "          - identity.primary: { name: id, fields: [id] }",
                "",
            ]
        ),
        encoding="utf-8",
    )
    code = _verify(tmp_path, meta)
    err = capsys.readouterr().err
    assert code == 0
    assert (
        'WARN_CREDENTIAL_BY_VIEW [acme::auth::Account.legacyPin]: field "legacyPin" uses '
        "view.password without @secret: true. Marking a credential through a UI view is deprecated "
        "and will stop hiding the field at the next major; add @secret: true in the model file "
        "and re-run `metaobjects verify`."
    ) in err
    assert "meta upgrade" not in err
    assert "migratedPin" not in err
    assert "apiKey" not in err


def test_view_password_on_a_value_object_member_says_the_value_is_sent(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    meta = tmp_path / "metaobjects"
    meta.mkdir()
    (meta / "meta.auth.yaml").write_text(
        "\n".join(
            [
                "metadata:",
                "  package: acme::auth",
                "  children:",
                "    - object.value:",
                "        name: Login",
                "        children:",
                "          - field.string: { name: pin, children: [ { view.password: {} } ] }",
                "          - field.string: { name: token, secret: true, children: [ { view.password: {} } ] }",
                "",
            ]
        ),
        encoding="utf-8",
    )
    assert _verify(tmp_path, meta) == 0
    err = capsys.readouterr().err
    assert (
        'WARN_CREDENTIAL_BY_VIEW [acme::auth::Login.pin]: field "pin" of value object "Login" uses view.password, '
        "but its value IS sent: a value object goes into an answer whole, and view.password only masks the form "
        "input. Move the secret to the entity, as a field of its own, and mark it @secret: true."
    ) in err
    assert "Login.token" not in err
