"""Cross-port requirement-check conformance corpus — fixtures/requirement-check-conformance/.

See that directory's README.md for the fixture format. Every case is LOADED strict
first, so "this model loads today" is proven by the fixture, and only then checked.
Mirrors the TS reference (requirement-check-conformance.test.ts); a mismatch here is
a bug in THIS port's gate, never in the fixture, and a committed ``expected.json`` is
never edited to make this port pass.
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest

from metaobjects import MetaDataLoader
from metaobjects.config.neutral_config import read_neutral_config
from metaobjects.meta.core.attr.attr_constants import ATTR_SUBTYPE_INT, ATTR_SUBTYPE_STRING
from metaobjects.meta.core.requirement.requirement_constants import (
    REQUIREMENT_SUBTYPE_ARCHITECTURAL,
    REQUIREMENT_SUBTYPE_FUNCTIONAL,
)
from metaobjects.meta.meta_data import MetaData
from metaobjects.provider import Provider, compose_registry
from metaobjects.core_types import core_providers
from metaobjects.registry import AttrSchema, ChildRule, ReferenceFacet, TypeDefinition, TypeRegistry
from metaobjects.requirement_check import (
    RequirementSummary,
    check_requirements,
    scan_requirements,
    scan_settings_of,
    summarise_requirements,
)
from metaobjects.requirement_results import read_junit_results
from metaobjects.rules_settings import RulesSettings
from metaobjects.shared.base_types import TYPE_METADATA, TYPE_REQUIREMENT
from metaobjects.shared.separators import PACKAGE_SEP
from tests.proof import prove_case


class _EstateLinksProvider(Provider):
    """Canonical named test provider `estate-links` for requirement-check-conformance."""

    def __init__(self) -> None:
        super().__init__("estate-links")

    def register_types(self, registry: TypeRegistry) -> None:
        registry.register(
            TypeDefinition(
                type="constant",
                sub_type="int",
                factory=lambda t, s, n: MetaData(t, s, n),
                attrs=[AttrSchema("literal", ATTR_SUBTYPE_INT, required=True, description="Integer value.")],
                child_rules=[],
                description="Test-only integer constant node.",
            )
        )
        registry.register(
            TypeDefinition(
                type="tool",
                sub_type="command",
                factory=lambda t, s, n: MetaData(t, s, n),
                attrs=[
                    AttrSchema(
                        "claims",
                        ATTR_SUBTYPE_STRING,
                        is_array=True,
                        required=False,
                        ref=ReferenceFacet(target_type=TYPE_REQUIREMENT),
                        description="Requirements this tool links to.",
                    )
                ],
                child_rules=[],
                description="Test-only tool node that links onto requirements.",
            )
        )
        registry.extend(
            TYPE_METADATA,
            "root",
            child_rules=[
                ChildRule("constant", "*", "*"),
                ChildRule("tool", "*", "*"),
            ],
        )
        registry.extend(
            TYPE_REQUIREMENT,
            REQUIREMENT_SUBTYPE_FUNCTIONAL,
            attributes=[
                AttrSchema(
                    "dependsOnValue",
                    ATTR_SUBTYPE_STRING,
                    is_array=True,
                    required=False,
                    ref=ReferenceFacet(target_type="constant"),
                    description="Constants this requirement depends on.",
                ),
                AttrSchema(
                    "relatesTo",
                    ATTR_SUBTYPE_STRING,
                    required=False,
                    ref=ReferenceFacet(target_type=TYPE_REQUIREMENT),
                    description="Requirement-to-requirement link (must not count as an estate link).",
                ),
            ],
        )
        registry.extend(
            TYPE_REQUIREMENT,
            REQUIREMENT_SUBTYPE_ARCHITECTURAL,
            attributes=[
                AttrSchema(
                    "dependsOnValue",
                    ATTR_SUBTYPE_STRING,
                    is_array=True,
                    required=False,
                    ref=ReferenceFacet(target_type="constant"),
                    description="Constants this architectural requirement depends on.",
                ),
            ],
        )


NAMED_PROVIDERS: dict[str, Provider] = {"estate-links": _EstateLinksProvider()}


def _corpus_root() -> Path:
    here = Path(__file__).resolve()
    for parent in [here, *here.parents]:
        candidate = parent / "fixtures" / "requirement-check-conformance"
        if candidate.is_dir():
            return candidate
    raise RuntimeError("could not locate fixtures/requirement-check-conformance from " + str(here))


CORPUS = _corpus_root()
FIXTURES = sorted(p.name for p in CORPUS.iterdir() if p.is_dir())

#: The whole of ``options.json``. A key outside this list, or a value of the wrong
#: type, is refused rather than ignored: a misspelt ``requireImplementers``, or one
#: written as the string "true", would otherwise run the case without the strict
#: switch and pin the wrong severity.
OPTION_KEYS = {"libraries", "providers", "results", "imported", "requireImplementers", "requireVerified", "verify"}

#: A case whose ``input/`` must be, file for file and byte for byte, another case's.
SAME_INPUT_AS = {
    "require-implementers": "nothing-implements-subtree",
    "ledger-empty-off": "ledger-empty-writable-entities",
    "level-one-exact": "level-one-too-many",
    "results-require-verified": "results-failed-skipped-missing",
    "results-verified-config-required": "results-failed-skipped-missing",
}


def _read_options(case_dir: Path) -> dict[str, Any]:
    file = case_dir / "options.json"
    if not file.exists():
        return {}
    options: dict[str, Any] = json.loads(file.read_text(encoding="utf-8"))
    unknown = sorted(set(options) - OPTION_KEYS)
    if unknown:
        raise AssertionError(f"{file}: unknown option(s) {', '.join(unknown)}")
    for key in ("libraries", "providers", "results", "imported"):
        val = options.get(key)
        if val is not None and not (isinstance(val, list) and all(isinstance(x, str) for x in val)):
            raise AssertionError(f"{file}: '{key}' must be an array of strings")
    for key in ("requireImplementers", "requireVerified"):
        val = options.get(key)
        if val is not None and not isinstance(val, bool):
            raise AssertionError(f"{file}: '{key}' must be a boolean")
    verify = options.get("verify")
    if verify is not None and not isinstance(verify, dict):
        raise AssertionError(f"{file}: 'verify' must be an object")
    return options


def _rules_settings(options: dict[str, Any], scratch: Path) -> RulesSettings:
    """``verify.requirements`` read through the port's own config reader."""
    verify = options.get("verify")
    if verify is None:
        return RulesSettings()
    (scratch / ".metaobjects").mkdir()
    (scratch / ".metaobjects" / "config.json").write_text(
        json.dumps({"schema_version": 1, "verify": verify}), encoding="utf-8"
    )
    cfg = read_neutral_config(scratch)
    assert cfg is not None
    return cfg.rules


def _summary_dict(summary: RequirementSummary | None) -> dict[str, Any] | None:
    """The corpus's JSON shape. ``entities*`` are absent unless coverage was measured."""
    if summary is None:
        return None
    out: dict[str, Any] = {
        "total": summary.total,
        "functional": summary.functional,
        "architectural": summary.architectural,
        "byStatus": dict(summary.by_status),
        "undecided": summary.undecided,
        "deferredUntracked": summary.deferred_untracked,
        "liveLinked": summary.live_linked,
        "verificationMeasured": summary.verification_measured,
        "untouchedStubs": summary.untouched_stubs,
    }
    if summary.verification_measured:
        out["liveVerified"] = summary.live_verified
        out["liveNotVerified"] = summary.live_not_verified
        out["liveFailed"] = summary.live_failed
        out["liveSkipped"] = summary.live_skipped
        out["liveMissing"] = summary.live_missing
    if summary.entities_total is not None:
        out["entitiesClaimed"] = summary.entities_claimed
        out["entitiesTotal"] = summary.entities_total
    return out


def _input_files(name: str) -> dict[str, str]:
    directory = CORPUS / name / "input"
    return {p.name: p.read_text(encoding="utf-8") for p in sorted(directory.iterdir())}


def _documented_cases() -> list[str]:
    readme = (CORPUS / "README.md").read_text(encoding="utf-8")
    section = next((s for s in re.split(r"^## ", readme, flags=re.M) if s.startswith("Cases\n")), None)
    assert section is not None, "README.md has no '## Cases' section"
    return re.findall(r"^\| `([^`]+)` \|", section, flags=re.M)


def test_found_fixtures() -> None:
    assert FIXTURES, "fixtures/requirement-check-conformance/ discovered no fixture directories"


def test_every_case_on_disk_is_documented_in_the_readme_and_nothing_else_is() -> None:
    assert sorted(_documented_cases()) == FIXTURES


@pytest.mark.parametrize("name", FIXTURES)
def test_fixture(name: str, tmp_path: Path) -> None:
    case_dir = CORPUS / name
    expected = json.loads((case_dir / "expected.json").read_text(encoding="utf-8"))
    options = _read_options(case_dir)

    twin = SAME_INPUT_AS.get(name)
    if twin is not None:
        assert _input_files(name) == _input_files(twin)

    provider_names = options.get("providers") or []
    providers = (
        [*core_providers, *[NAMED_PROVIDERS[p] for p in provider_names]]
        if provider_names
        else None
    )
    result = MetaDataLoader.from_directory(
        str(case_dir / "input"),
        strict=True,
        libraries=options.get("libraries"),
        providers=providers,
    )
    assert [str(e) for e in result.errors] == []

    settings = _rules_settings(options, tmp_path)
    result_files = options.get("results")
    imported = options.get("imported") or []
    test_results = read_junit_results(result_files, case_dir) if result_files is not None else None

    # No scope predicate and no forced coverage answer: both are the port's defaults.
    scan = scan_requirements(
        result.root,
        require_implementers=options.get("requireImplementers", False),
        **scan_settings_of(settings),
        imported=(lambda fqn: fqn.rpartition(PACKAGE_SEP)[0] in imported) if imported else None,
        test_results=test_results,
        require_verified=options.get("requireVerified", False) or settings.requirements_verified == "required",
    )

    actual = sorted(
        (d.severity, d.code, d.path or "", d.message) for d in check_requirements(result.root, scan)
    )
    wanted = sorted(
        (d["severity"], d["code"], d.get("path", ""), d["message"]) for d in expected["diagnostics"]
    )
    assert actual == wanted

    assert _summary_dict(summarise_requirements(result.root, scan)) == expected["summary"]
    prove_case(f"requirement-check-conformance/{name}")
