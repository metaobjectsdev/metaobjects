"""Unit tests for the `metaobjects` console-script (SP-E Unit 2).

The CLI ships `gen` (run codegen to an out dir) and `verify` (regenerate to a
temp dir + diff against the committed out dir → fail on codegen drift). It is
named `metaobjects`, not `meta` (the Node schema CLI), and has NO `migrate`
subcommand — schema is owned by the Node `meta` per ADR-0015.
"""
from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

from metaobjects.cli import main
from tests.codegen.gen_suite import GEN_SUITE
from tests.codegen.config_helpers import as_config
from tests.codegen.manifest_helpers import has_manifest, read_manifest

FIXTURE = (
    Path(__file__).parents[4]
    / "fixtures"
    / "persistence-conformance"
    / "canonical"
    / "meta.fitness.json"
)


def _meta_dir(tmp_path: Path) -> str:
    """Copy the fitness fixture into a clean metadata directory for the loader."""
    d = tmp_path / "meta"
    d.mkdir()
    (d / "meta.fitness.json").write_text(FIXTURE.read_text())
    return str(d)


def test_gen_writes_files(tmp_path: Path) -> None:
    meta_dir = _meta_dir(tmp_path)
    out = tmp_path / "out"
    rc = main(as_config(["gen", "--generators", GEN_SUITE, meta_dir, "--out", str(out)]))
    assert rc == 0
    written = list(out.rglob("*.py"))
    assert written, "gen wrote no files"
    # The fitness fixture has a Program entity → an entity model file.
    assert (out / "Program.py").exists()


def test_gen_entities_allowlist_emits_only_named(tmp_path: Path) -> None:
    """`gen --entities` emits only the named entities (the whole model is still
    loaded, so references resolve); the others are not written."""
    meta_dir = _meta_dir(tmp_path)
    out = tmp_path / "out"
    rc = main(as_config(["gen", "--generators", GEN_SUITE, meta_dir, "--out", str(out), "--entities", "Program,Week"]))
    assert rc == 0
    assert (out / "Program.py").exists()
    assert (out / "Week.py").exists()
    # Other fixture entities are excluded by the allowlist.
    assert not (out / "Node.py").exists()
    assert not (out / "Measurement.py").exists()
    assert not (out / "Asset.py").exists()


def test_verify_entities_allowlist_in_sync(tmp_path: Path) -> None:
    """verify --codegen with the SAME --entities as the gen reports no drift
    (without the filter it would flag the un-emitted entities as missing)."""
    meta_dir = _meta_dir(tmp_path)
    out = tmp_path / "out"
    assert main(as_config(["gen", "--generators", GEN_SUITE, meta_dir, "--out", str(out), "--entities", "Program,Week"])) == 0
    assert main(as_config(["verify", "--generators", GEN_SUITE, meta_dir, "--out", str(out), "--entities", "Program,Week"])) == 0


def test_verify_in_sync_returns_zero(tmp_path: Path) -> None:
    meta_dir = _meta_dir(tmp_path)
    out = tmp_path / "out"
    assert main(as_config(["gen", "--generators", GEN_SUITE, meta_dir, "--out", str(out)])) == 0
    # Freshly generated → verify must report no drift.
    assert main(as_config(["verify", "--generators", GEN_SUITE, meta_dir, "--out", str(out)])) == 0


def test_verify_detects_drift(tmp_path: Path) -> None:
    meta_dir = _meta_dir(tmp_path)
    out = tmp_path / "out"
    assert main(as_config(["gen", "--generators", GEN_SUITE, meta_dir, "--out", str(out)])) == 0
    # Mutate a generated file → verify must detect codegen drift.
    target = out / "Program.py"
    target.write_text(target.read_text() + "\n# hand-edited drift\n")
    assert main(as_config(["verify", "--generators", GEN_SUITE, meta_dir, "--out", str(out)])) != 0


def test_verify_detects_missing_file(tmp_path: Path) -> None:
    meta_dir = _meta_dir(tmp_path)
    out = tmp_path / "out"
    assert main(as_config(["gen", "--generators", GEN_SUITE, meta_dir, "--out", str(out)])) == 0
    (out / "Program.py").unlink()
    assert main(as_config(["verify", "--generators", GEN_SUITE, meta_dir, "--out", str(out)])) != 0


def test_gen_load_error_returns_nonzero(tmp_path: Path) -> None:
    bad = tmp_path / "meta"
    bad.mkdir()
    (bad / "broken.json").write_text("{ not valid json")
    out = tmp_path / "out"
    assert main(as_config(["gen", "--generators", GEN_SUITE, str(bad), "--out", str(out)])) != 0


_TEMPLATE_CORPUS = Path(__file__).parents[4] / "fixtures" / "template-codegen-conformance"


def test_template_spec_output_gets_no_package_init(tmp_path: Path) -> None:
    # The format-agnostic --template-spec generators run as a separate pass with
    # emit_package_init=False: no Python __init__.py is injected next to their
    # (possibly non-Python) output, while the default Python suite still gets its
    # own __init__.py.
    out = tmp_path / "out"
    rc = main(
        as_config([
            "gen", "--generators", GEN_SUITE,
            str(_TEMPLATE_CORPUS / "metadata"),
            "--out",
            str(out),
            "--template-spec",
            str(_TEMPLATE_CORPUS / "spec.json"),
            "--templates",
            str(_TEMPLATE_CORPUS / "templates"),
        ])
    )
    assert rc == 0
    # Template output landed (a .txt in a subdir of its own) ...
    assert (out / "shop" / "_package.txt").exists()
    # ... with NO spurious __init__.py scattered through the template subtree.
    assert not (out / "shop" / "__init__.py").exists()
    # The default Python suite still imports as a package.
    assert (out / "__init__.py").exists()


def test_template_spec_bad_ref_clean_error(tmp_path: Path, capsys) -> None:
    # An unresolvable template ref raises RenderError (not OSError/ValueError);
    # the CLI must surface it as a clean `error:` + nonzero exit, not a traceback.
    spec = tmp_path / "spec.json"
    spec.write_text(
        '{"generators": [{"name": "bad", "template": "does-not-exist", '
        '"scope": "perEntity", "outputPattern": "{name}.txt"}]}'
    )
    out = tmp_path / "out"
    rc = main(
        as_config([
            "gen", "--generators", GEN_SUITE,
            str(_TEMPLATE_CORPUS / "metadata"),
            "--out",
            str(out),
            "--template-spec",
            str(spec),
            "--templates",
            str(_TEMPLATE_CORPUS / "templates"),
        ])
    )
    assert rc == 1
    err = capsys.readouterr().err
    assert "error:" in err
    assert "template-spec" in err


# ── auto-discovered template-spec (SP-1 §4) ──────────────────────────────────
#
# SP-1 §4 specified "--template-spec <path>, with a conventional default the port
# auto-discovers and the flag overriding", and that BOTH gen and verify read it.
# Only the flag on `gen` was ever built, so `verify --codegen` regenerated without
# the adopter's template generators and reported their committed output as stale —
# with a remedy that loops. The conventional path is <projectRoot>/template-spec.json,
# where projectRoot is the metadata dir's PARENT (the same anchor gen_state_dir_for
# already uses for .metaobjects/).


def _spec_project(tmp_path: Path, *, spec_name: str | None = "template-spec.json") -> Path:
    """A project laid out the way discovery expects.

        <root>/meta/              metadata dir   (so <root> is the project root)
        <root>/templates/         template refs resolve here
        <root>/template-spec.json the discovered spec

    Returns the project root. Pass spec_name=None to omit the spec file.
    """
    root = tmp_path / "proj"
    (root / "meta").mkdir(parents=True)
    (root / "meta" / "meta.shop.json").write_text(
        (_TEMPLATE_CORPUS / "metadata" / "meta.shop.json").read_text()
    )
    shutil.copytree(_TEMPLATE_CORPUS / "templates", root / "templates")
    if spec_name is not None:
        (root / spec_name).write_text((_TEMPLATE_CORPUS / "spec.json").read_text())
    return root


def test_gen_auto_discovers_template_spec(tmp_path: Path) -> None:
    """`gen` with NO --template-spec picks up <projectRoot>/template-spec.json."""
    root = _spec_project(tmp_path)
    out = root / "out"
    rc = main(as_config(["gen", "--generators", GEN_SUITE, str(root / "meta"), "--out", str(out), "--templates", str(root / "templates")]))
    assert rc == 0
    assert (out / "Product.txt").exists(), "discovered spec's perEntity output missing"
    assert (out / "shop" / "_package.txt").exists()
    assert (out / "_model.txt").exists()


def test_gen_with_only_a_template_spec_is_not_refused(tmp_path: Path) -> None:
    """A template spec is a selection. A project that generates only from one used to be
    refused with "no generators selected", while verify already honoured it."""
    root = _spec_project(tmp_path)
    out = root / "out"
    rc = main(as_config(["gen", str(root / "meta"), "--out", str(out), "--templates", str(root / "templates")]))
    assert rc == 0
    assert (out / "Product.txt").exists()
    assert not (out / "__init__.py").exists(), "no Python suite ran, so no package init"


def test_gen_with_neither_generators_nor_spec_writes_nothing_and_says_so(tmp_path: Path, capsys) -> None:
    """1.1.0 (ADR-0034 Amendment 9): a list that is present and empty is not an error. It
    writes nothing and says so. (Through 1.0 an empty --generators selection was refused.)"""
    root = _spec_project(tmp_path, spec_name=None)
    rc = main(as_config(["gen", str(root / "meta"), "--out", str(root / "out")]))
    assert rc == 0
    assert "target 'main' declares no generators; nothing written" in capsys.readouterr().out
    assert not (root / "out").exists() or not any((root / "out").rglob("*"))


def test_gen_without_spec_file_emits_no_template_output(tmp_path: Path) -> None:
    """No spec file ⇒ today's behaviour exactly: the default suite only."""
    root = _spec_project(tmp_path, spec_name=None)
    out = root / "out"
    rc = main(as_config(["gen", "--generators", GEN_SUITE, str(root / "meta"), "--out", str(out), "--templates", str(root / "templates")]))
    assert rc == 0
    assert not (out / "Product.txt").exists()
    assert not (out / "_model.txt").exists()


def test_verify_codegen_sees_the_discovered_template_spec(tmp_path: Path) -> None:
    """THE BUG. gen writes the spec's output; verify --codegen must regenerate WITH
    the same spec and report clean. Before the fix verify built its own generator
    list, never saw the spec, and convicted every spec-emitted file as `extra:`."""
    root = _spec_project(tmp_path)
    out = root / "out"
    assert main(as_config(["gen", "--generators", GEN_SUITE, str(root / "meta"), "--out", str(out),
                 "--templates", str(root / "templates")])) == 0
    # Non-vacuous: without discovery `gen` emits none of these, so a verify that
    # "passes" would only be agreeing that nothing exists.
    assert (out / "Product.txt").exists()
    assert (out / "_model.txt").exists()
    rc = main(as_config(["verify", "--codegen", "--generators", GEN_SUITE, str(root / "meta"), "--out", str(out),
               "--templates-root", str(root / "templates")]))
    assert rc == 0, "verify --codegen convicted output that `gen` had just written"


def test_verify_codegen_still_catches_a_missing_template_file(tmp_path: Path) -> None:
    """The DISCRIMINATING test. The lazy fix is to make verify ignore files it does
    not recognise, which fixes the symptom by blinding the gate. Deleting one
    spec-generated file must still be reported as drift."""
    root = _spec_project(tmp_path)
    out = root / "out"
    assert main(as_config(["gen", "--generators", GEN_SUITE, str(root / "meta"), "--out", str(out),
                 "--templates", str(root / "templates")])) == 0
    (out / "Product.txt").unlink()
    rc = main(as_config(["verify", "--codegen", "--generators", GEN_SUITE, str(root / "meta"), "--out", str(out),
               "--templates-root", str(root / "templates")]))
    assert rc == 1, "verify went blind — a deleted template-spec file is still drift"


def test_verify_codegen_catches_a_stale_template_file(tmp_path: Path) -> None:
    """Same guard, the other direction: edited content is drift, not just absence."""
    root = _spec_project(tmp_path)
    out = root / "out"
    assert main(as_config(["gen", "--generators", GEN_SUITE, str(root / "meta"), "--out", str(out),
                 "--templates", str(root / "templates")])) == 0
    (out / "Product.txt").write_text("stale\n")
    rc = main(as_config(["verify", "--codegen", "--generators", GEN_SUITE, str(root / "meta"), "--out", str(out),
               "--templates-root", str(root / "templates")]))
    assert rc == 1


def test_verify_codegen_clean_for_a_py_emitting_spec(tmp_path: Path) -> None:
    """The reported symptom, reproduced exactly. A spec whose outputPattern ends in
    .py was visible to the old *.py-scoped comparison, so `gen` wrote it and the very
    next `verify --codegen` reported:

        error: generated code is out of sync with metadata.
          extra:   OrderService.py
          extra:   ProductService.py
        regenerate (metaobjects gen) and commit the result.

    — a remedy that loops, since regenerating cannot produce files the regen does not
    know about. (A spec emitting any OTHER extension hit the opposite failure: it was
    not compared at all. Both are covered here.)"""
    root = _spec_project(tmp_path, spec_name=None)
    # A .py output is held to compiling (gen refuses one that does not), so the template
    # renders Python.
    (root / "templates" / "service.mustache").write_text("class {{name}}Service:\n    pass\n")
    (root / "template-spec.json").write_text(
        '{"generators": [{"name": "svc", "template": "service", '
        '"scope": "perEntity", "outputPattern": "{name}Service.py"}]}'
    )
    out = root / "out"
    assert main(as_config(["gen", "--generators", GEN_SUITE, str(root / "meta"), "--out", str(out),
                 "--templates", str(root / "templates")])) == 0
    assert (out / "ProductService.py").exists()
    rc = main(as_config(["verify", "--codegen", "--generators", GEN_SUITE, str(root / "meta"), "--out", str(out),
               "--templates-root", str(root / "templates")]))
    assert rc == 0, "the reported `extra:` false-conviction is back"


def test_gen_refuses_a_py_emitting_spec_whose_output_does_not_compile(
    tmp_path: Path, capsys
) -> None:
    """A template-spec output named .py is Python, so it is compiled like every other
    emitted module: one that does not compile fails the run and is not written."""
    root = _spec_project(tmp_path, spec_name=None)
    (root / "template-spec.json").write_text(
        '{"generators": [{"name": "svc", "template": "entity", '
        '"scope": "perEntity", "outputPattern": "{name}Service.py"}]}'
    )
    out = root / "out"
    rc = main(as_config(["gen", "--generators", GEN_SUITE, str(root / "meta"), "--out", str(out),
               "--templates", str(root / "templates")]))
    assert rc == 1
    assert "generated Python does not compile" in capsys.readouterr().err
    assert not (out / "ProductService.py").exists()


def test_verify_codegen_ignores_a_file_it_never_wrote(tmp_path: Path) -> None:
    """JURISDICTION. Broadening the comparison past *.py means the gate now sees every
    stranger's file in outDir. `out_dir` is a directory, not a namespace this tool owns
    (the TS gate's 0.24.3 ruling), so a file with no write record must NOT be convicted
    — otherwise the broadened glob turns a clean project red."""
    root = _spec_project(tmp_path)
    out = root / "out"
    assert main(as_config(["gen", "--generators", GEN_SUITE, str(root / "meta"), "--out", str(out),
                 "--templates", str(root / "templates")])) == 0
    (out / "NOTES.md").write_text("hand-written, not ours\n")
    (out / "sub").mkdir()
    (out / "sub" / "stray.txt").write_text("also not ours\n")
    rc = main(as_config(["verify", "--codegen", "--generators", GEN_SUITE, str(root / "meta"), "--out", str(out),
               "--templates-root", str(root / "templates")]))
    assert rc == 0, "the gate convicted a file it never wrote"


def test_verify_codegen_ignores_pycache(tmp_path: Path) -> None:
    """Interpreter droppings are never artifacts, manifest or not."""
    root = _spec_project(tmp_path)
    out = root / "out"
    assert main(as_config(["gen", "--generators", GEN_SUITE, str(root / "meta"), "--out", str(out),
                 "--templates", str(root / "templates")])) == 0
    (out / "__pycache__").mkdir()
    (out / "__pycache__" / "Product.cpython-312.pyc").write_bytes(b"\x00\x01binary")
    rc = main(as_config(["verify", "--codegen", "--generators", GEN_SUITE, str(root / "meta"), "--out", str(out),
               "--templates-root", str(root / "templates")]))
    assert rc == 0


def test_explicit_template_spec_flag_overrides_discovery(tmp_path: Path) -> None:
    """The flag wins over the discovered file (SP-1 §4: 'the flag overriding')."""
    root = _spec_project(tmp_path)
    other = root / "other-spec.json"
    other.write_text(
        '{"generators": [{"name": "only-ent", "template": "entity", '
        '"scope": "perEntity", "outputPattern": "{name}.flagged.txt"}]}'
    )
    out = root / "out"
    rc = main(as_config(["gen", "--generators", GEN_SUITE, str(root / "meta"), "--out", str(out),
               "--templates", str(root / "templates"), "--template-spec", str(other)]))
    assert rc == 0
    assert (out / "Product.flagged.txt").exists(), "the flag's spec did not run"
    # The discovered spec must NOT also have run — the flag replaces it.
    assert not (out / "_model.txt").exists()


def test_malformed_discovered_spec_is_a_clean_error(tmp_path: Path, capsys) -> None:
    """A broken discovered file must fail loudly, not traceback and not be skipped
    silently — silently skipping would put gen and verify back out of agreement."""
    root = _spec_project(tmp_path)
    (root / "template-spec.json").write_text("{ not json")
    out = root / "out"
    rc = main(as_config(["gen", "--generators", GEN_SUITE, str(root / "meta"), "--out", str(out), "--templates", str(root / "templates")]))
    assert rc == 1
    err = capsys.readouterr().err
    assert "error:" in err
    assert "template-spec" in err


def test_no_migrate_subcommand(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Schema is owned by the Node `meta` CLI (ADR-0015); Python must not ship it.
    out = tmp_path / "out"
    assert main(["migrate", str(tmp_path), "--out", str(out)]) == 2
    err = capsys.readouterr().err
    assert 'the command "migrate" is not available in Python' in err
    assert "npx meta migrate" in err
    assert not out.exists()


# --- F72: the manifest is anchored on the project, so its keys are too ----------------

def test_gen_manifest_keys_are_project_relative(tmp_path: Path) -> None:
    """The manifest lives at the project root; a key relative to ``--out`` means two runs
    with different out dirs share ONE manifest keyed by names that mean different files.

    Asserted through the CLI, not the write helper: the keying is decided in three places
    (the runner builds the key, the CLI supplies the anchor, the verify guard reads it
    back), and a unit test of any one of them passes while the other two disagree."""
    meta_dir = _meta_dir(tmp_path)
    out = tmp_path / "build" / "gen"
    assert main(as_config(["gen", "--generators", GEN_SUITE, meta_dir, "--out", str(out)])) == 0

    manifest = read_manifest(tmp_path / ".metaobjects" / ".gen-state")
    assert manifest, "gen recorded no manifest"
    # Every key carries the out dir's path from the project root — the thing that makes
    # two out dirs distinguishable inside one manifest.
    assert all(k.startswith("build/gen/") for k in manifest), sorted(manifest)[:5]
    assert "Program.py" not in manifest


def test_two_out_dirs_write_disjoint_manifest_entries(tmp_path: Path) -> None:
    """The collision, reproduced end to end. Both runs write ``Program.py``; before the
    re-key they were one entry, and whichever ran last decided whether the OTHER run's
    file still counted as ours."""
    meta_dir = _meta_dir(tmp_path)
    assert main(as_config(["gen", "--generators", GEN_SUITE, meta_dir, "--out", str(tmp_path / "a")])) == 0
    assert main(as_config(["gen", "--generators", GEN_SUITE, meta_dir, "--out", str(tmp_path / "b")])) == 0

    manifest = read_manifest(tmp_path / ".metaobjects" / ".gen-state")
    assert "a/Program.py" in manifest
    assert "b/Program.py" in manifest


def test_verify_codegen_still_convicts_output_it_did_write(tmp_path: Path) -> None:
    """The jurisdiction guard's POSITIVE direction, which nothing covered.

    `test_verify_codegen_ignores_a_file_it_never_wrote` proves a stranger's file is not
    convicted — and would keep passing if the manifest lookup found NOTHING, because then
    every file is "not ours" and `extra` is always empty. So the re-keying could have
    turned the stale-output check off entirely while every existing test stayed green and
    the gate kept printing a clean verdict. This is the assertion that can see it."""
    meta_dir = Path(_meta_dir(tmp_path))
    out = tmp_path / "build" / "gen"
    assert main(as_config(["gen", "--generators", GEN_SUITE, str(meta_dir), "--out", str(out)])) == 0
    assert (out / "Program.py").exists()

    # Remove the metadata: a regen no longer emits Program.py, but it IS committed and it
    # IS in the manifest — the definition of stale output.
    (meta_dir / "meta.fitness.json").write_text(
        '{"metadata.root": {"package": "fitness", "children": []}}'
    )
    assert main(as_config(["verify", "--codegen", "--generators", GEN_SUITE, str(meta_dir), "--out", str(out)])) == 1


def test_gen_baseline_adopt_records_without_writing(tmp_path: Path, capsys) -> None:
    """`--baseline=adopt` reaches the write path — the flag's whole value is threading.

    A pre-manifest project: output on disk that no longer matches fresh output, and no
    `.gen-state`. A plain `gen` refuses it and exits non-zero; `--baseline=adopt` records
    it and writes nothing, so the manifest the refusal asks the adopter to commit finally
    exists. The parser accepting the flag proves nothing on its own — the defect this
    guards against is a flag that parses and is then dropped before `GenConfig`.
    """
    meta_dir = _meta_dir(tmp_path)
    out = tmp_path / "out"
    assert main(as_config(["gen", "--generators", GEN_SUITE, meta_dir, "--out", str(out)])) == 0
    stale = out / "Program.py"
    stale.write_text("# @generated by metaobjects\n# from an older engine\n")
    shutil.rmtree(tmp_path / ".metaobjects", ignore_errors=True)

    assert main(as_config(["gen", "--generators", GEN_SUITE, meta_dir, "--out", str(out), "--baseline=adopt"])) == 0

    assert stale.read_text() == "# @generated by metaobjects\n# from an older engine\n"
    assert has_manifest(tmp_path / ".metaobjects" / ".gen-state")
    assert "as the codegen baseline" in capsys.readouterr().out


def test_gen_exits_non_zero_when_a_file_is_refused(tmp_path: Path) -> None:
    """A refusal is a FAILED gate, exactly as it is on TypeScript.

    Python and C# used to print the warning and exit 0, so an adopter who wired
    `metaobjects gen` into CI as a drift gate was green while codegen was refusing to
    write — the gate silently did not gate. The exit code is the only part of this a CI
    step reads.
    """
    meta_dir = _meta_dir(tmp_path)
    out = tmp_path / "out"
    assert main(as_config(["gen", "--generators", GEN_SUITE, meta_dir, "--out", str(out)])) == 0
    (out / "Program.py").write_text("# @generated by metaobjects\n# from an older engine\n")
    shutil.rmtree(tmp_path / ".metaobjects", ignore_errors=True)

    assert main(as_config(["gen", "--generators", GEN_SUITE, meta_dir, "--out", str(out)])) == 1

    # …and the remedy clears it, which is what makes the failure actionable rather than a wall.
    assert main(as_config(["gen", "--generators", GEN_SUITE, meta_dir, "--out", str(out), "--baseline=adopt"])) == 0


def test_prompts_and_templates_root_are_the_same_flag(tmp_path: Path) -> None:
    """F101 — the prompt directory had three spellings across the ports. `--prompts` is the
    converged one (adopted from the Node reference, which does not overload the subverb's own
    name); `--templates-root` is the deprecated alias and MUST keep working, because the 1.0
    CLI surface is frozen and removing a spelling is a major event, not a patch.

    Asserts they are interchangeable on a run that would FAIL if the directory were not
    resolved, so a parser that silently dropped one would be caught rather than passing on a
    vacuous success."""
    root = _spec_project(tmp_path)
    out = root / "out"
    assert main(as_config(["gen", "--generators", GEN_SUITE, str(root / "meta"), "--out", str(out),
                 "--templates", str(root / "templates")])) == 0

    for spelling in ("--prompts", "--templates-root"):
        rc = main(as_config(["verify", "--codegen", "--generators", GEN_SUITE, str(root / "meta"), "--out", str(out),
                   spelling, str(root / "templates")]))
        assert rc == 0, f"verify rejected output `gen` had just written, via {spelling}"

    # Non-vacuous: --codegen regenerates the template-spec outputs FROM that directory, so
    # pointing it somewhere empty must report drift. Without this, both assertions above would
    # also hold for a parser that accepted the flag and ignored its value. (The --templates
    # gate is the wrong probe here: this fixture declares no template.* nodes, so that gate is
    # vacuously clean whatever the directory says.)
    rc = main(as_config(["verify", "--codegen", "--generators", GEN_SUITE, str(root / "meta"), "--out", str(out),
               "--prompts", str(root / "no-such-dir")]))
    assert rc != 0, "--prompts value was ignored — a missing dir still regenerated the spec files"


# `verify --codegen` with no --generators used to print a note and exit 0. Since 1.0.4
# there is no default suite, so a CI step written before then — naming no generators
# because the default used to be implied — regenerated nothing and passed while the
# committed output went unchecked (found upgrading an adopter: 159 generated files, gate
# green). With committed generated output present and nothing selected, it now fails.
def test_verify_without_generators_fails_when_committed_output_would_go_unchecked(tmp_path: Path) -> None:
    meta_dir = _meta_dir(tmp_path)
    out = tmp_path / "out"
    assert main(as_config(["gen", "--generators", GEN_SUITE, meta_dir, "--out", str(out)])) == 0
    assert main(as_config(["verify", meta_dir, "--out", str(out)])) != 0


def test_verify_without_generators_still_passes_with_no_generated_output(tmp_path: Path) -> None:
    meta_dir = _meta_dir(tmp_path)
    out = tmp_path / "out"
    out.mkdir()
    assert main(as_config(["verify", meta_dir, "--out", str(out)])) == 0
