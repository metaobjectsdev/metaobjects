"""``metaobjects verify`` — the requirement gate, end to end.

It runs on EVERY ``verify`` (no subverb selects it), prints its summary and findings on
stderr, and exits 1 on an error. The codes, paths and message text themselves are gated
cross-port by ``tests/conformance/test_requirement_check_conformance.py``; these tests
pin the wiring: what is printed, what reaches the exit code, and what must NOT change for
a model that declares no ``requirement.*`` node.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path
from typing import Any

import pytest

import contextlib
import io

from metaobjects import cli
from metaobjects.cli import main
from tests.codegen.gen_suite import GEN_SUITE
from tests.codegen.config_helpers import as_config

_PK = {"identity.primary": {"name": "pk", "@fields": ["id"]}}


def _requirement(name: str, status: str, **attrs: Any) -> dict[str, Any]:
    return {
        "requirement.functional": {
            "name": name,
            "@level": 4,
            "@status": status,
            "@statement": f"{name} holds.",
            "@counterexample": f"{name} does not hold.",
            **{f"@{k}": v for k, v in attrs.items()},
        }
    }


def _meta_dir(tmp_path: Path, requirements: list[dict[str, Any]]) -> str:
    doc = {
        "metadata.root": {
            "package": "app",
            "children": [
                {"object.entity": {"name": "Order", "children": [{"field.long": {"name": "id"}}, _PK]}},
                *requirements,
            ],
        }
    }
    d = tmp_path / "meta"
    d.mkdir()
    (d / "meta.app.json").write_text(json.dumps(doc))
    return str(d)


def _verify(tmp_path: Path, meta_dir: str, *extra: str) -> int:
    out = tmp_path / "out"
    # gen's own report is not what this compares: a repeat run reports files as unchanged.
    with contextlib.redirect_stdout(io.StringIO()):
        assert main(as_config(["gen", "--generators", GEN_SUITE, meta_dir, "--out", str(out)])) == 0
    return main(as_config(["verify", "--codegen", "--generators", GEN_SUITE, meta_dir, "--out", str(out), *extra]))


def test_a_model_with_no_requirements_prints_nothing_and_exits_as_before(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    meta_dir = _meta_dir(tmp_path, [])
    capsys.readouterr()

    # AFTER: the gate wired in.
    after_code = _verify(tmp_path, meta_dir)
    after = capsys.readouterr()

    # BEFORE: the same run with the gate unplugged — what verify printed without it.
    monkeypatch.setattr(cli, "_verify_requirements", lambda args, loaded=None: 0)
    # From an empty out dir again, so gen writes (and prints) the same files as above
    # rather than reporting them unchanged.
    shutil.rmtree(tmp_path / "out")
    before_code = _verify(tmp_path, meta_dir)
    before = capsys.readouterr()

    assert (after_code, after.err, after.out) == (before_code, before.err, before.out)
    assert after_code == 0
    assert "requirements" not in after.err


def _writable_meta_dir(tmp_path: Path, config: dict[str, Any] | None = None) -> str:
    doc = {
        "metadata.root": {
            "package": "app",
            "children": [
                {
                    "object.entity": {
                        "name": "Order",
                        "children": [
                            {"field.long": {"name": "id"}},
                            _PK,
                            {"source.rdb": {"name": "src", "@table": "orders"}},
                        ],
                    }
                }
            ],
        }
    }
    d = tmp_path / "meta"
    d.mkdir()
    (d / "meta.app.json").write_text(json.dumps(doc))
    if config is not None:
        (tmp_path / ".metaobjects").mkdir(exist_ok=True)
        (tmp_path / ".metaobjects" / "config.json").write_text(json.dumps({"schema_version": 1, **config}))
    return str(d)


def test_a_writable_entity_and_no_requirement_prints_the_ledger_advisory_and_exits_0(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    meta_dir = _writable_meta_dir(tmp_path)
    capsys.readouterr()
    assert _verify(tmp_path, meta_dir) == 0
    err = capsys.readouterr().err
    assert "  WARN_REQUIREMENT_LEDGER_EMPTY: 1 writable entity and no requirement of the project's own" in err
    assert "error(s)." not in err


def test_the_ledger_advisory_is_silenced_by_verify_requirements_missing_off(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    meta_dir = _writable_meta_dir(tmp_path, {"verify": {"requirements": {"missing": "off"}}})
    capsys.readouterr()
    assert _verify(tmp_path, meta_dir) == 0
    assert "WARN_REQUIREMENT_LEDGER_EMPTY" not in capsys.readouterr().err


def test_a_dangling_live_reference_exits_1_and_prints_the_code_the_path_and_the_summary(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    meta_dir = _meta_dir(tmp_path, [_requirement("Recorded", "live", implementedBy=["Ordr"])])
    capsys.readouterr()
    assert _verify(tmp_path, meta_dir) == 1
    err = capsys.readouterr().err
    assert "metaobjects verify — requirements: 1 entries (1 functional, 0 architectural) — 1 live: 0 linked, verified: not measured; " in err
    assert "0/1 entities claimed, counted over 1 metadata file(s)." in err
    assert "  ERR_REQUIREMENT_DANGLING_REF [Recorded]: 'Ordr' does not resolve in the loaded model" in err
    assert "metaobjects verify — requirements: 1 error(s)." in err


def test_warnings_alone_exit_0(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    meta_dir = _meta_dir(tmp_path, [_requirement("Recorded", "live")])
    capsys.readouterr()
    assert _verify(tmp_path, meta_dir) == 0
    err = capsys.readouterr().err
    assert "  WARN_REQUIREMENT_NOTHING_IMPLEMENTS [Recorded]: is 'live' but neither it" in err
    assert "has a typed link" in err
    assert "  WARN_REQUIREMENT_OBJECT_UNCLAIMED: no requirement claims 'app::Order'." in err
    assert "error(s)." not in err


def test_require_implementers_flag_exits_1_on_a_nothing_implements_warning(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    meta_dir = _meta_dir(tmp_path, [_requirement("Recorded", "live")])
    capsys.readouterr()
    assert _verify(tmp_path, meta_dir, "--require-implementers") == 1
    err = capsys.readouterr().err
    assert "WARN_REQUIREMENT_NOTHING_IMPLEMENTS [Recorded]" in err
    assert "metaobjects verify — requirements: 1 error(s)." in err


def test_require_implementers_env_var_exits_1_on_a_nothing_implements_warning(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("META_REQUIRE_IMPLEMENTERS", "1")
    meta_dir = _meta_dir(tmp_path, [_requirement("Recorded", "live")])
    capsys.readouterr()
    assert _verify(tmp_path, meta_dir) == 1
    assert "metaobjects verify — requirements: 1 error(s)." in capsys.readouterr().err


def test_the_gate_runs_with_templates_alone(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    meta_dir = _meta_dir(tmp_path, [_requirement("Recorded", "live", implementedBy=["Ordr"])])
    prompts = tmp_path / "prompts"
    prompts.mkdir()
    capsys.readouterr()
    assert main(["verify", "--templates", "--prompts", str(prompts), meta_dir]) == 1
    err = capsys.readouterr().err
    assert "ERR_REQUIREMENT_DANGLING_REF [Recorded]" in err


def test_a_metadata_load_failure_prints_no_requirement_line(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    meta_dir = tmp_path / "broken"
    meta_dir.mkdir()
    (meta_dir / "meta.app.json").write_text("{ not json")
    prompts = tmp_path / "prompts"
    prompts.mkdir()
    capsys.readouterr()
    code = main(["verify", "--templates", "--prompts", str(prompts), str(meta_dir)])
    err = capsys.readouterr().err
    assert code != 0
    assert "requirements" not in err


def test_a_failed_load_is_not_retried_by_the_gate(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """``None`` from the loader means "did not load"; the gate must not read it as "not supplied"."""
    meta_dir = tmp_path / "broken"
    meta_dir.mkdir()
    (meta_dir / "meta.app.json").write_text("{ not json")
    prompts = tmp_path / "prompts"
    prompts.mkdir()
    real = cli._load_verify_model
    calls: list[int] = []

    def counting(*args: Any) -> Any:
        calls.append(1)
        return real(*args)

    monkeypatch.setattr(cli, "_load_verify_model", counting)
    capsys.readouterr()
    assert main(["verify", "--templates", "--prompts", str(prompts), str(meta_dir)]) != 0
    assert len(calls) == 1


def _raise_only_for_the_verify_model(monkeypatch: pytest.MonkeyPatch) -> None:
    """Make `_load_root` raise a bug-shaped error, but only for the verify model's own load, so
    every earlier pass of the command runs normally and only the gate's input is affected."""
    real = cli._load_root

    def maybe_boom(*args: Any, **kwargs: Any) -> Any:
        if sys._getframe(1).f_code.co_name == "_load_verify_model":
            raise RuntimeError("loader bug")
        return real(*args, **kwargs)

    monkeypatch.setattr(cli, "_load_root", maybe_boom)


def test_an_unexpected_load_exception_does_not_turn_the_gate_off_with_exit_0(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """A bug in the loader is not "no requirements declared": it must reach the caller, at the
    helper and at the command."""
    meta_dir = _meta_dir(tmp_path, [_requirement("Recorded", "live", implementedBy=["Ordr"])])
    out = tmp_path / "out"
    assert main(as_config(["gen", "--generators", GEN_SUITE, meta_dir, "--out", str(out)])) == 0
    _raise_only_for_the_verify_model(monkeypatch)
    with pytest.raises(RuntimeError, match="loader bug"):
        cli._load_verify_model(argparse.Namespace(metadata_dir=meta_dir, provider=None))

    capsys.readouterr()
    rc = main(as_config(["verify", "--codegen", "--generators", GEN_SUITE, meta_dir, "--out", str(out)]))
    err = capsys.readouterr().err
    assert rc == 1
    assert "loader bug" in err
    assert cli.UNEXPECTED_FAULT_NOTICE in err
    # The gate did not report success on its behalf.
    assert "requirements:" not in err


def test_the_load_errors_the_loader_raises_still_mean_nothing_to_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    meta_dir = _meta_dir(tmp_path, [])
    for exc in (cli.ParseError("bad"), OSError("unreadable"), cli.ConfigError("bad config")):

        def raising(*_a: Any, _exc: Exception = exc, **_k: Any) -> Any:
            raise _exc

        monkeypatch.setattr(cli, "_load_root", raising)
        assert cli._load_verify_model(argparse.Namespace(metadata_dir=meta_dir, provider=None)) is None


_ARTIFACT = (
    Path(__file__).resolve().parents[4]
    / "fixtures"
    / "dependency-conformance"
    / "artifacts"
    / "acme-common-v1.json"
)
_LOCK_V1 = {
    "schema_version": 1,
    "dependencies": {
        "acme-common": {
            "version": "1.0.0",
            "metamodelVersion": "1.0",
            "resolvedFrom": {"path": "../acme-common/metaobjects"},
            "artifact": "acme-common.metaobjects.json",
            "integrity": "sha256-10fbf886e22faceca32c56e5e647c3ff1c82f503e638cba3bd3aa9390f7c409d",
            "packages": ["acme::common"],
            "nodes": ["acme::common::Address", "acme::common::Audited", "acme::common::Customer"],
        }
    },
}


def test_config_mode_counts_only_in_scope_entities_and_says_how_many_files_came_from_dependencies(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """The collection path: ``coverable=collection.in_scope``, the file count, the
    ``, <n> from dependencies.`` suffix and the undecided-gap line."""
    (tmp_path / "metaobjects").mkdir()
    doc = {
        "metadata.root": {
            "package": "app",
            "children": [
                {"object.entity": {"name": "Order", "children": [{"field.long": {"name": "id"}}, _PK]}},
                _requirement("Recorded", "partial"),
            ],
        }
    }
    (tmp_path / "metaobjects" / "meta.app.json").write_text(json.dumps(doc))
    deps = tmp_path / ".metaobjects" / "deps" / "acme-common"
    deps.mkdir(parents=True)
    shutil.copyfile(_ARTIFACT, deps / "acme-common.metaobjects.json")
    (tmp_path / ".metaobjects" / "config.json").write_text(
        json.dumps(
            {
                "schema_version": 1,
                "sources": [],
                "dependencies": [{"name": "acme-common", "path": "../acme-common/metaobjects"}],
            }
        )
    )
    (tmp_path / ".metaobjects" / "deps.lock.json").write_text(json.dumps(_LOCK_V1))
    cfg = tmp_path / "metaobjects.config.yaml"
    cfg.write_text("metadata: metaobjects\ntargets:\n  main:\n    outDir: gen\n    generators: [names]\n")

    assert main(["gen", "--config", str(cfg)]) == 0
    capsys.readouterr()
    code = main(["verify", "--codegen", "--config", str(cfg)])
    err = capsys.readouterr().err

    assert code == 0
    # Order is the only entity in scope: the dependency's three are not the project's to claim.
    assert (
        "requirements: 1 entries (1 functional, 0 architectural) — 1 partial; "
        "0/1 entities claimed, counted over 2 metadata file(s), 1 from dependencies." in err
    )
    assert "requirements: 1 recorded gap(s) with no @disposition." in err


# ---------------------------------------------------------------------------
# A model that does not LOAD is reported by the gate and fails `verify`. It is not "a model
# with no requirement": on `verify <dir> --out <empty dir>` no other gate loads anything
# (`--codegen` with nothing selected returns before the load), so the gate's own load is the
# only one, and what it finds is the only report there will be.
# ---------------------------------------------------------------------------

_MODEL_YAML = """\
metadata.root:
  package: app
  children:
    - object.entity:
        name: Order
        children:
          - field.long: { name: id }
          - identity.primary: { name: pk, fields: [id] }
    - requirement.functional:
        name: Recorded
        level: 4
        status: live
        statement: An order is recorded.
        counterexample: A placed order has no row.
        implementedBy: [Ordr]
"""

#: What ``verify --codegen`` prints for a config whose one target declares nothing (1.1.0: the
#: list is the config, and an empty list is checked, not refused).
_NO_GENERATORS_LINE = "target 'main' declares no generators; nothing written"
_NOTHING_TO_CHECK_OUT = f"{_NO_GENERATORS_LINE}\nmetaobjects verify [main]: in sync (0 file(s)).\n"


def _yaml_dir(tmp_path: Path, text: str) -> str:
    d = tmp_path / "meta"
    d.mkdir()
    (d / "meta.app.yaml").write_text(text)
    return str(d)


def _verify_with_nothing_selected(tmp_path: Path, meta_dir: str, *extra: str) -> int:
    """``metaobjects verify <dir>`` over a config whose target declares no generators: bare, so
    `--codegen` by default, which is the invocation where no other gate loads the model."""
    out = tmp_path / "empty-out"
    out.mkdir(exist_ok=True)
    return main(as_config(["verify", meta_dir, "--out", str(out), *extra]))


def test_with_no_generators_selected_the_gate_is_still_reached(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """The control for the three below: same invocation, a model that loads."""
    meta_dir = _yaml_dir(tmp_path, _MODEL_YAML)
    capsys.readouterr()
    assert _verify_with_nothing_selected(tmp_path, meta_dir) == 1
    captured = capsys.readouterr()
    assert "metaobjects verify — requirements: 1 entries (1 functional, 0 architectural) — 1 live: 0 linked, verified: not measured; " in captured.err
    assert "  ERR_REQUIREMENT_DANGLING_REF [Recorded]: 'Ordr' does not resolve" in captured.err
    assert "metaobjects verify — requirements: 1 error(s)." in captured.err
    assert _NO_GENERATORS_LINE in captured.out


def test_a_status_the_loader_refuses_fails_verify_when_no_other_gate_loaded_the_model(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    meta_dir = _yaml_dir(tmp_path, _MODEL_YAML.replace("status: live", "status: bogus"))
    capsys.readouterr()
    code = _verify_with_nothing_selected(tmp_path, meta_dir)
    err = capsys.readouterr().err
    assert code != 0
    assert "error: failed to load metadata:" in err
    assert "bogus" in err  # the loader's own message, naming the refused value
    assert "requirements:" not in err  # no summary for a model that did not load


def test_a_yaml_syntax_error_fails_verify_when_no_other_gate_loaded_the_model(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    meta_dir = _yaml_dir(tmp_path, "metadata.root:\n  package: app\n  children: [ {\n")
    capsys.readouterr()
    code = _verify_with_nothing_selected(tmp_path, meta_dir)
    err = capsys.readouterr().err
    assert code != 0
    assert "error: failed to load metadata:" in err
    assert "ERR_MALFORMED_YAML" in err
    assert "requirements:" not in err


def test_a_mistyped_attribute_is_refused_by_the_gates_own_load_unless_lax(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """The gate's load is strict, as every other gate of this command is: `implementdBy` is not
    quietly read as "this requirement names no implementer"."""
    # Once `--lax` loads it, the requirement names no implementer: a warning, unless the shell
    # running the tests has the strict switch exported.
    monkeypatch.delenv("META_REQUIRE_IMPLEMENTERS", raising=False)
    meta_dir = _yaml_dir(tmp_path, _MODEL_YAML.replace("implementedBy: [Ordr]", "implementdBy: [Order]"))
    capsys.readouterr()
    code = _verify_with_nothing_selected(tmp_path, meta_dir)
    err = capsys.readouterr().err
    assert code != 0
    assert "error: failed to load metadata:" in err
    assert "ERR_UNKNOWN_ATTR" in err and "implementdBy" in err
    assert "requirements:" not in err

    # `--lax` is the documented way to load it anyway, and then the gate reads what loaded.
    assert _verify_with_nothing_selected(tmp_path, meta_dir, "--lax") == 0
    lax_err = capsys.readouterr().err
    assert "failed to load metadata" not in lax_err
    assert "metaobjects verify — requirements: 1 entries" in lax_err


@pytest.mark.parametrize(
    ("text", "names_the_cause"),
    [
        (_MODEL_YAML.replace("status: live", "status: bogus"), "'bogus'"),
        # A YAML error's message spans several lines, each of which the other gate printed.
        ("metadata.root:\n  package: app\n  children: [ {\n", "ERR_MALFORMED_YAML"),
    ],
    ids=["refused-value", "yaml-syntax-error"],
)
def test_a_load_error_another_gate_already_reported_is_not_printed_twice(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], text: str, names_the_cause: str
) -> None:
    meta_dir = _yaml_dir(tmp_path, text)
    prompts = tmp_path / "prompts"
    prompts.mkdir()
    out = tmp_path / "out"
    out.mkdir()
    for argv in (
        ["verify", "--templates", "--prompts", str(prompts), meta_dir],
        ["verify", "--codegen", "--generators", GEN_SUITE, meta_dir, "--out", str(out)],
    ):
        capsys.readouterr()
        assert main(argv) != 0
        err = capsys.readouterr().err
        assert err.count("error: failed to load metadata:") == 1, argv
        assert err.count(names_the_cause) == 1, argv


def test_a_model_with_no_requirement_and_no_generators_selected_still_exits_0_and_says_nothing_new(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """The other side of the boundary: a model that LOADS and declares no requirement sees no
    new line and no exit-code change, on the same invocation that reports an unloadable one."""
    meta_dir = _meta_dir(tmp_path, [])
    capsys.readouterr()
    assert _verify_with_nothing_selected(tmp_path, meta_dir) == 0
    captured = capsys.readouterr()
    assert captured.out == _NOTHING_TO_CHECK_OUT
    # stderr holds the two lines a bare `verify` over a named <metadata_dir> prints (the default
    # gate-set note, then the template gate's skip note, since no --prompts root is named), and
    # the model-rules gate's summary (the bundled systems provider's rules run on every verify
    # and find nothing in a model with no system): no requirement line.
    note, skipped, model_rules = captured.err.splitlines()
    assert note.startswith("metaobjects verify — running --codegen --templates (default).")
    assert skipped.startswith("metaobjects verify — template gate skipped:")
    assert model_rules == "metaobjects verify — model rules: 8 rule(s) from 3 provider(s)."


# ---------------------------------------------------------------------------
# The printed summary sentence when coverage is not measured: a project whose only
# requirements come from a library it opted into.
# ---------------------------------------------------------------------------

_LIBRARY_ONLY_CASE = (
    Path(__file__).resolve().parents[4]
    / "fixtures"
    / "requirement-check-conformance"
    / "coverage-library-only-not-measured"
)


def test_the_summary_line_of_a_library_only_project_says_coverage_is_not_measured(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """The corpus pins the counts of this case; this pins the sentence they are printed in."""
    shutil.copytree(_LIBRARY_ONLY_CASE / "input", tmp_path / "metaobjects")
    options = json.loads((_LIBRARY_ONLY_CASE / "options.json").read_text())
    (tmp_path / ".metaobjects").mkdir(exist_ok=True)
    (tmp_path / ".metaobjects" / "config.json").write_text(
        json.dumps({"schema_version": 1, "sources": [], "libraries": options["libraries"]})
    )
    summary = json.loads((_LIBRARY_ONLY_CASE / "expected.json").read_text())["summary"]
    assert "entitiesTotal" not in summary  # the case this test is about
    parts = []
    for s in ("planned", "live", "partial", "retired"):
        n = summary["byStatus"].get(s, 0)
        if not n:
            continue
        if s == "live":
            parts.append(f"{n} live: {summary['liveLinked']} linked, verified: not measured")
        else:
            parts.append(f"{n} {s}")
    statuses = ", ".join(parts)

    capsys.readouterr()
    assert _verify_with_nothing_selected(tmp_path, str(tmp_path / "metaobjects")) == 0
    lines = capsys.readouterr().err.splitlines()
    assert (
        f"metaobjects verify — requirements: {summary['total']} entries "
        f"({summary['functional']} functional, {summary['architectural']} architectural) — {statuses}; "
        "coverage: not measured (no project-authored requirements)."
    ) in lines
    assert not any("entities claimed" in line for line in lines)


# ---------------------------------------------------------------------------
# Test-results verification (--requirement-results / --require-verified / real pytest JUnit XML).
# ---------------------------------------------------------------------------


def test_real_pytest_junit_xml_is_read_by_verify_requirement_results(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Generate requirement tests, run REAL pytest --junitxml over them, and feed the resulting
    JUnit XML into ``metaobjects verify --requirement-results``."""
    import subprocess

    meta_dir = tmp_path / "metaobjects"
    meta_dir.mkdir()
    doc = {
        "metadata.root": {
            "package": "acme::shop",
            "children": [
                {"object.entity": {"name": "Order", "children": [{"field.long": {"name": "id"}}, _PK]}},
                _requirement("Passes", "live", implementedBy=["Order"]),
                _requirement("Fails", "live", implementedBy=["Order"]),
                _requirement("Later", "planned"),
            ],
        }
    }
    (meta_dir / "meta.shop.json").write_text(json.dumps(doc))
    config = tmp_path / "metaobjects.config.yaml"
    config.write_text(
        "requirementTests:\n  witnessModule: req_witnesses\n  warnUncovered: false\n"
        "targets:\n  main:\n    outDir: gen\n    generators: [requirement-tests]\n",
        encoding="utf-8",
    )
    (tmp_path / "req_witnesses.py").write_text(
        "def req_acme_shop_Passes__object_entity():\n    return None\n\n"
        "def req_acme_shop_Fails__object_entity():\n    assert False, 'broken'\n",
        encoding="utf-8",
    )
    monkeypatch.chdir(tmp_path)
    assert main(["gen", "--config", str(config)]) == 0

    junit_xml = tmp_path / "junit.xml"
    done = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "-q",
            "-p",
            "no:cacheprovider",
            f"--junitxml={junit_xml}",
            "gen",
        ],
        cwd=tmp_path,
        env={"PYTHONPATH": str(tmp_path), "PATH": "/usr/bin:/bin", "PYTHONDONTWRITEBYTECODE": "1"},
        capture_output=True,
        text=True,
    )
    assert done.returncode == 1
    assert junit_xml.is_file()

    capsys.readouterr()
    code_warn = main(["verify", "--codegen", "--config", str(config), "--requirement-results", str(junit_xml)])
    err_warn = capsys.readouterr().err
    assert code_warn == 0
    assert "2 live: 2 linked, 1 verified, 1 not verified (1 failed)" in err_warn
    assert "WARN_REQUIREMENT_LIVE_NOT_VERIFIED [Fails]:" in err_warn
    assert "failed ('acme::shop::Fails [object.entity]')" in err_warn
    assert "WARN_REQUIREMENT_LIVE_NOT_VERIFIED [Passes]" not in err_warn
    assert "WARN_REQUIREMENT_LIVE_NOT_VERIFIED [Later]" not in err_warn

    capsys.readouterr()
    code_req = main(
        [
            "verify",
            "--codegen",
            "--config",
            str(config),
            "--requirement-results",
            str(junit_xml),
            "--require-verified",
        ]
    )
    err_req = capsys.readouterr().err
    assert code_req == 1
    assert "WARN_REQUIREMENT_LIVE_NOT_VERIFIED [Fails]:" in err_req
    assert "metaobjects verify — requirements: 1 error(s)." in err_req


def test_missing_and_non_junit_requirement_results_files_error_naming_the_file(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    meta_dir = _meta_dir(tmp_path, [_requirement("Recorded", "live", implementedBy=["Order"])])
    missing = tmp_path / "does-not-exist.xml"
    capsys.readouterr()
    assert _verify(tmp_path, meta_dir, "--requirement-results", str(missing)) == 1
    err = capsys.readouterr().err
    assert str(missing) in err

    not_junit = tmp_path / "other.xml"
    not_junit.write_text("<report><item/></report>", encoding="utf-8")
    capsys.readouterr()
    assert _verify(tmp_path, meta_dir, "--requirement-results", str(not_junit)) == 1
    err2 = capsys.readouterr().err
    assert str(not_junit) in err2
    assert "not valid JUnit XML" in err2


def test_require_verified_env_and_config_fail_without_results_file(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    meta_dir = _meta_dir(tmp_path, [_requirement("Recorded", "live", implementedBy=["Order"])])
    monkeypatch.setenv("META_REQUIRE_VERIFIED", "1")
    capsys.readouterr()
    assert _verify(tmp_path, meta_dir) == 1
    err = capsys.readouterr().err
    assert "WARN_REQUIREMENT_LIVE_NOT_VERIFIED [Recorded]" in err
    assert "no test results" in err
    monkeypatch.delenv("META_REQUIRE_VERIFIED")

    (tmp_path / ".metaobjects").mkdir(exist_ok=True)
    (tmp_path / ".metaobjects" / "config.json").write_text(
        json.dumps({"schema_version": 1, "verify": {"requirements": {"verified": "required"}}})
    )
    capsys.readouterr()
    assert _verify(tmp_path, meta_dir) == 1
    err2 = capsys.readouterr().err
    assert "WARN_REQUIREMENT_LIVE_NOT_VERIFIED [Recorded]" in err2
