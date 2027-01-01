"""The rules arms of the Quillhaven systems corpus (``fixtures/systems-conformance/quillhaven/``,
ADR-0070 Amendment 5): arm 4 (each repository, loaded from its own root, raises no model-rule
finding and no business-rules-gate finding, the gate run under that repository's own ``rules``
and ``verify`` settings read from its ``.metaobjects/config.json``) and the ``"stage": "verify"``
and ``"stage": "rules"`` cases of arm 5 (one change to a scratch copy of one repository; the load
is clean and the model rules, or the rules gate under the repository's settings, report exactly
``expectFindings``, as ``(severity, code, path)``).

The publish, reader and packages arms and the ``"load"`` cases are the corpus's own runner's,
which this port does not have yet (F1-py); they are not run here. Mirrors the TypeScript
reference (``systems-conformance.test.ts``); the corpus README is the contract.
"""
from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import Any

import pytest
import yaml  # type: ignore[import-untyped]  # PyYAML ships no type stubs

from metaobjects.cli import _load_collection_result
from metaobjects.config.source_resolver import resolve_collection_full
from metaobjects.meta.meta_data import MetaData
from metaobjects.config.neutral_config import read_neutral_config
from metaobjects.model_rules import check_model_rules
from metaobjects.rules_check import check_rules
from metaobjects.rules_settings import RulesSettings
from tests.proof import prove_case

STAGE_LOAD = "load"
STAGE_VERIFY = "verify"
STAGE_RULES = "rules"


def _corpus() -> Path:
    here = Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent / "fixtures" / "systems-conformance" / "quillhaven"
        if candidate.is_dir():
            return candidate
    raise RuntimeError("could not locate fixtures/systems-conformance/quillhaven from " + str(here))


CORPUS = _corpus()
REPOS = CORPUS / "repos"
CASES: list[dict[str, Any]] = json.loads((CORPUS / "cases.json").read_text(encoding="utf-8"))["cases"]
BASE_FINDINGS: dict[str, list[dict[str, Any]]] = json.loads(
    (CORPUS / "expected" / "base-findings.json").read_text(encoding="utf-8")
)
REPO_NAMES = sorted(p.name for p in REPOS.iterdir() if p.is_dir())
VERIFY_CASES = [c for c in CASES if c["stage"] == STAGE_VERIFY and "knownGap" not in c]
RULES_CASES = [c for c in CASES if c["stage"] == STAGE_RULES and "knownGap" not in c]


def _load(repo_dir: Path) -> MetaData:
    """Load a repository from its own root: its config, lock and dependency snapshots, as a project loads."""
    result = _load_collection_result(resolve_collection_full(repo_dir), strict=True)
    assert [f"{e.code_name}: {e.message}" for e in result.errors] == []
    return result.root


def _findings(root: MetaData) -> list[tuple[str, str, str]]:
    return [(d.severity, d.code, d.path or "") for d in check_model_rules(root).diagnostics]


def _rules_findings(root: MetaData, repo_dir: Path) -> list[tuple[str, str, str]]:
    """The business-rules gate's findings under the repository's own ``rules`` and ``verify`` settings."""
    config = read_neutral_config(repo_dir)
    settings = config.rules if config is not None else RulesSettings()
    return [(d.severity, d.code, d.path or "") for d in check_rules(root, settings).diagnostics]


# ---- case application ---------------------------------------------------------------------


def _step_matches(key: str, body: Any, step: str, index: dict[str, int]) -> bool:
    if "#" in step:
        fused, n = step.split("#", 1)
        if key != fused:
            return False
        seen = index.get(fused, 0)
        index[fused] = seen + 1
        return seen == int(n)
    type_key, name = step.split(":", 1)
    return key == type_key and isinstance(body, dict) and body.get("name") == name


def _children_of(body: dict[str, Any], create: bool = False) -> list[Any]:
    children = body.get("children")
    if children is None:
        children = []
        if create:
            body["children"] = children
    return children  # type: ignore[no-any-return]


def _find_node(doc: dict[str, Any], path: list[str]) -> tuple[dict[str, Any], list[Any], int]:
    children = _children_of(doc["metadata"])
    found: tuple[dict[str, Any], list[Any], int] | None = None
    for step in path:
        index: dict[str, int] = {}
        at = -1
        for i, entry in enumerate(children):
            ((key, body),) = entry.items()
            if _step_matches(key, body, step, index):
                at = i
                break
        if at == -1:
            raise AssertionError(f'no node at step "{step}" of {path}')
        ((_, body),) = children[at].items()
        found = (body, children, at)
        children = _children_of(body)
    assert found is not None, "a node path names at least one step"
    return found


def _edit_file(repo_dir: Path, file: str, edit: Any) -> None:
    path = repo_dir / file
    doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    edit(doc)
    # Written back as JSON text, which every YAML reader accepts (the corpus README).
    path.write_text(json.dumps(doc, indent=2), encoding="utf-8")


def _apply(repo_dir: Path, change: dict[str, Any]) -> None:
    op = change["op"]
    file = change.get("file", "")
    if op == "set":
        _edit_file(repo_dir, file, lambda d: _find_node(d, change["node"])[0].__setitem__(change["attr"], change["value"]))
    elif op == "unset":

        def unset(d: dict[str, Any]) -> None:
            body = _find_node(d, change["node"])[0]
            assert change["attr"] in body, f'no "{change["attr"]}" to unset'
            del body[change["attr"]]

        _edit_file(repo_dir, file, unset)
    elif op == "addChild":
        _edit_file(repo_dir, file, lambda d: _children_of(_find_node(d, change["node"])[0], create=True).append(change["child"]))
    elif op == "removeNode":

        def remove(d: dict[str, Any]) -> None:
            _, parent, at = _find_node(d, change["node"])
            del parent[at]

        _edit_file(repo_dir, file, remove)
    elif op == "deleteFile":
        (repo_dir / file).unlink()
    else:
        # addDependency is a load-stage change (it needs the publish arm's lock entry); no verify case uses it.
        raise AssertionError(f'a verify case uses change op "{op}", which this runner does not apply')


# ---- the arms -------------------------------------------------------------------------------


def test_the_corpus_has_repositories_and_verify_cases_and_every_stage_is_known() -> None:
    assert len(REPO_NAMES) == 6
    assert VERIFY_CASES
    assert RULES_CASES
    for c in CASES:
        assert c["stage"] in (STAGE_LOAD, STAGE_VERIFY, STAGE_RULES), c["name"]


@pytest.mark.parametrize("repo", REPO_NAMES)
def test_rules_each_repository_raises_no_error_and_matches_expected_base_findings(repo: str) -> None:
    root = _load(REPOS / repo)
    got = _findings(root)
    assert [f for f in got if f[0] == "error"] == []
    wanted = [(e["severity"], e["code"], e.get("path", "")) for e in BASE_FINDINGS[repo]]
    assert got == wanted
    assert _rules_findings(root, REPOS / repo) == []
    prove_case(f"systems-conformance/quillhaven/repos/{repo}")


@pytest.mark.parametrize(
    "case", [*VERIFY_CASES, *RULES_CASES], ids=[c["name"] for c in [*VERIFY_CASES, *RULES_CASES]]
)
def test_verify_or_rules_case(case: dict[str, Any], tmp_path: Path) -> None:
    copy = tmp_path / "repos"
    shutil.copytree(REPOS, copy)
    repo_dir = copy / case["repo"]
    for change in case["changes"]:
        _apply(repo_dir, change)

    root = _load(repo_dir)
    got = _rules_findings(root, repo_dir) if case["stage"] == STAGE_RULES else _findings(root)
    if "expectError" in case:
        assert case["expectError"] in [g[1] for g in got]
    wanted = [(e["severity"], e["code"], e.get("path", "")) for e in case["expectFindings"]]
    assert got == wanted
    prove_case(f"systems-conformance/quillhaven/cases#{case['name']}")
