"""Cross-port model-rules conformance corpus -- ``fixtures/model-rules-conformance/`` (round 2
call 16(a)): the ``verify`` hook that runs the whole-model rules a provider registers.

The cases ship no code: they name rules from the README's probe catalogue, which this runner
implements. Each case is loaded strict, with one provider per probe id composed after the
bundled providers, and only the rules the case names are run (the README, "The bundled
providers": the systems provider's rules are set aside). A mismatch here is a bug in THIS
port's hook, never in the fixture, and a committed ``expected.json`` is never edited to make
this port pass.
"""
from __future__ import annotations

import json
import re
import warnings
from pathlib import Path
from typing import Any, Callable, Iterable

import pytest

from metaobjects import MetaDataLoader
from metaobjects.core_types import core_providers
from metaobjects.meta.core.object.append_only import APPEND_ONLY_CASCADE_DELETE_RULE
from metaobjects.meta.meta_data import MetaData
from metaobjects.model_rules import (
    MODEL_RULE_SEVERITY_ERROR,
    MODEL_RULE_SEVERITY_WARN,
    ModelRuleContext,
    ModelRuleFinding,
    check_model_rules,
    model_rules_of,
)
from metaobjects.provider import Provider
from metaobjects.registry import TypeRegistry
from metaobjects.shared.base_types import TYPE_FIELD, TYPE_OBJECT
from tests.proof import prove_case


def _corpus_root() -> Path:
    here = Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent / "fixtures" / "model-rules-conformance"
        if candidate.is_dir():
            return candidate
    raise RuntimeError("could not locate fixtures/model-rules-conformance from " + str(here))


CORPUS = _corpus_root()
FIXTURES = sorted(p.name for p in CORPUS.iterdir() if p.is_dir())


# ---- the README's probe catalogue ----------------------------------------------------------

_Check = Callable[[MetaData], Iterable[ModelRuleFinding]]


class _Probe:
    def __init__(self, id_: str, check: _Check) -> None:
        self.id = id_
        self._check = check

    def check(self, root: MetaData, context: ModelRuleContext) -> Iterable[ModelRuleFinding]:
        return self._check(root)


def _objects(root: MetaData) -> list[MetaData]:
    # ADR-0039 sanctioned own: the metadata root has no super chain.
    return [n for n in root.own_children() if n.type == TYPE_OBJECT]


def _lower_case(root: MetaData, severity: str) -> list[ModelRuleFinding]:
    return [
        ModelRuleFinding(
            severity,
            "WARN_PROBE_OBJECT_NAME_CASE",
            f'object "{o.name}" starts with a lower-case letter',
            node=o,
        )
        for o in _objects(root)
        if o.name and "a" <= o.name[0] <= "z"
    ]


def _throws(_root: MetaData) -> list[ModelRuleFinding]:
    raise RuntimeError("probe failure")


def _probe_check(rule: str) -> _Check:
    if rule == "none":
        return lambda _root: []
    if rule == "objects-without-fields":
        return lambda root: [
            ModelRuleFinding(
                MODEL_RULE_SEVERITY_ERROR,
                "ERR_PROBE_OBJECT_NO_FIELDS",
                f'object "{o.name}" declares no field',
                node=o,
            )
            for o in _objects(root)
            # ADR-0039: resolving, so inherited fields count.
            if not any(c.type == TYPE_FIELD for c in o.children())
        ]
    if rule == "lower-case-objects":
        return lambda root: _lower_case(root, MODEL_RULE_SEVERITY_WARN)
    if rule == "lower-case-objects-promoted":
        return lambda root: _lower_case(root, MODEL_RULE_SEVERITY_ERROR)
    if rule == "settings-path":
        return lambda _root: [
            ModelRuleFinding(MODEL_RULE_SEVERITY_WARN, "WARN_PROBE_SETTING", "the probe setting is read", path="settings.probe")
        ]
    if rule == "throws":
        return _throws
    raise AssertionError(f'options.json names an unknown probe rule "{rule}"')


def _providers_for(options: dict[str, Any]) -> list[Provider]:
    by_provider: dict[str, list[_Probe]] = {}
    for r in options["rules"]:
        by_provider.setdefault(r["provider"], []).append(_Probe(r["rule"], _probe_check(r["rule"])))
    providers: list[Provider] = []
    for provider_id, rules in by_provider.items():
        p = Provider(provider_id, dependencies=("metaobjects-core-types",))

        def register(registry: TypeRegistry, _rules: list[_Probe] = rules) -> None:
            for rule in _rules:
                registry.register_model_rule(rule)

        p.on_register(register)
        providers.append(p)
    return providers


def _documented_cases() -> list[str]:
    readme = (CORPUS / "README.md").read_text(encoding="utf-8")
    section = next((s for s in re.split(r"^## ", readme, flags=re.M) if s.startswith("Cases\n")), None)
    assert section is not None, "README.md has no '## Cases' section"
    return re.findall(r"^\| `([^`]+)` \|", section, flags=re.M)


def test_found_fixtures() -> None:
    assert FIXTURES, "fixtures/model-rules-conformance/ discovered no fixture directories"


def test_every_case_on_disk_is_documented_in_the_readme_and_nothing_else_is() -> None:
    assert sorted(_documented_cases()) == FIXTURES


@pytest.mark.parametrize("name", FIXTURES)
def test_fixture(name: str) -> None:
    case_dir = CORPUS / name
    expected = json.loads((case_dir / "expected.json").read_text(encoding="utf-8"))
    options = json.loads((case_dir / "options.json").read_text(encoding="utf-8"))
    probes = _providers_for(options)

    with warnings.catch_warnings():
        warnings.simplefilter("ignore", UserWarning)  # no project config next to the fixture input
        result = MetaDataLoader.from_directory(
            str(case_dir / "input"), providers=[*core_providers, *probes], strict=True
        )
    assert [str(e) for e in result.errors] == []

    # The corpus pins the hook over the rules a case names; the bundled providers' rules (the
    # systems provider's, held by fixtures/systems-conformance/) are set aside.
    probe_ids = {p.id for p in probes}
    named = [r for r in model_rules_of(result.root) if r.provider_id in probe_ids]
    check = check_model_rules(result.root, named)

    actual = [(d.severity, d.code, d.path or "", d.message) for d in check.diagnostics]
    wanted = [(d["severity"], d["code"], d.get("path", ""), d["message"]) for d in expected["diagnostics"]]
    assert actual == wanted
    summary = None if check.summary is None else {"rules": check.summary.rules, "providers": check.summary.providers}
    assert summary == expected["summary"]
    prove_case(f"model-rules-conformance/{name}")


def test_the_bundled_providers_register_their_rules_in_order() -> None:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", UserWarning)
        result = MetaDataLoader.from_directory(str(CORPUS / "no-rules" / "input"), strict=True)
    rules = model_rules_of(result.root)
    assert [(r.provider_id, r.rule.id) for r in rules] == [
        ("metaobjects-core-types", "credential-by-view"),
        ("metaobjects-core-types", "append-only-cascade-delete"),
        ("metaobjects-db", "default-is-expression"),
        ("metaobjects-systems-core", "apis"),
        ("metaobjects-systems-core", "extracts"),
        ("metaobjects-systems-core", "schedules"),
        ("metaobjects-systems-core", "security"),
        ("metaobjects-systems-core", "triggers"),
    ]
    # A clean model finds nothing.
    assert check_model_rules(result.root).diagnostics == []


def test_a_finding_with_another_severity_fails_the_rule() -> None:
    root = MetaDataLoader.from_directory(str(CORPUS / "no-rules" / "input"), strict=True, discover_naming=False).root

    class _Bad:
        id = "bad"

        def check(self, _root: MetaData, _ctx: ModelRuleContext) -> list[ModelRuleFinding]:
            return [ModelRuleFinding("info", "WARN_X", "x")]

    from metaobjects.model_rules import RegisteredModelRule

    check = check_model_rules(root, [RegisteredModelRule(_Bad(), None)])
    assert [(d.code, d.path, d.message) for d in check.diagnostics] == [
        (
            "ERR_MODEL_RULE_FAILED",
            None,
            'model rule "bad" returned a finding with severity "info"; a finding\'s severity is "error" or "warn". '
            "Its findings are not reported; fix the rule or leave its provider out.",
        )
    ]
    assert check.summary is not None and (check.summary.rules, check.summary.providers) == (1, 0)


def test_the_append_only_cascade_delete_rule_flags_exactly_the_shared_cases(tmp_path: Path) -> None:
    shared = json.loads((CORPUS / "append-only-cascade-delete.json").read_text(encoding="utf-8"))
    (tmp_path / "meta.append-only.json").write_text(json.dumps(shared["model"]), encoding="utf-8")
    loaded = MetaDataLoader.from_directory(str(tmp_path), strict=True)
    assert not loaded.errors
    findings = APPEND_ONLY_CASCADE_DELETE_RULE.check(loaded.root, ModelRuleContext())
    actual = sorted(
        f"{f.node.parent.name}.{f.node.name}" if f.node is not None else (f.path or "").rsplit("::", 1)[-1]
        for f in findings
    )
    assert actual == shared["findings"]
