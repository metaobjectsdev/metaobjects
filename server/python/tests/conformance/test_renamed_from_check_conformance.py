"""Cross-port renames advisory corpus — fixtures/renamed-from-check-conformance/ (ADR-0076).

The advisories are part of ``verify`` in every port; this corpus holds the other ports to the
TypeScript reference, message text included. Every case is LOADED strict first and then
checked. A mismatch here is a bug in THIS port's check, never in the fixture.
"""
from __future__ import annotations

import json
import re
import warnings
from pathlib import Path
from typing import Any

import pytest

from metaobjects import MetaDataLoader
from metaobjects.config.neutral_config import read_neutral_config
from metaobjects.core_types import core_providers
from metaobjects.renames_check import check_renames
from metaobjects.rules_settings import rules_settings_of
from metaobjects.wire import attach_wire
from tests.conformance.conformance_adapter import _PROVIDER_MAP
from tests.proof import prove_case

#: The one named test provider the corpus may ask for.
_TEST_PROVIDER = "example-marked-name"


def _corpus_root() -> Path:
    here = Path(__file__).resolve()
    for parent in [here, *here.parents]:
        candidate = parent / "fixtures" / "renamed-from-check-conformance"
        if candidate.is_dir():
            return candidate
    raise RuntimeError("could not locate fixtures/renamed-from-check-conformance from " + str(here))


CORPUS = _corpus_root()
FIXTURES = sorted(p.name for p in CORPUS.iterdir() if p.is_dir())


def _documented_cases() -> list[str]:
    readme = (CORPUS / "README.md").read_text(encoding="utf-8")
    section = next((s for s in re.split(r"^## ", readme, flags=re.M) if s.startswith("Cases\n")), None)
    assert section is not None, "README.md has no '## Cases' section"
    return re.findall(r"^\| `([^`]+)` \|", section, flags=re.M)


def test_found_fixtures() -> None:
    assert FIXTURES, "fixtures/renamed-from-check-conformance/ discovered no fixture directories"


def test_every_case_on_disk_is_documented_in_the_readme_and_nothing_else_is() -> None:
    assert sorted(_documented_cases()) == FIXTURES


@pytest.mark.parametrize("name", FIXTURES)
def test_fixture(name: str, tmp_path: Path) -> None:
    case_dir = CORPUS / name
    expected = json.loads((case_dir / "expected.json").read_text(encoding="utf-8"))
    file = case_dir / "options.json"
    options: dict[str, Any] = json.loads(file.read_text(encoding="utf-8")) if file.exists() else {}
    unknown = sorted(set(options) - {"rules", "api", "providers"})
    assert not unknown, f"{file}: unknown block(s) {unknown}"
    named = options.pop("providers", [])
    assert set(named) <= {_TEST_PROVIDER}, f"{file}: unknown provider(s) {named}"

    # The blocks go through this port's own config reader, from a scratch project.
    config_dir = tmp_path / ".metaobjects"
    config_dir.mkdir()
    (config_dir / "config.json").write_text(json.dumps({"schema_version": 1, **options}), encoding="utf-8")
    cfg = read_neutral_config(tmp_path)
    assert cfg is not None

    with warnings.catch_warnings():
        warnings.simplefilter("ignore", UserWarning)  # no project config next to the fixture input
        result = MetaDataLoader.from_directory(
            str(case_dir / "input"),
            strict=True,
            providers=[*core_providers, *(_PROVIDER_MAP[p] for p in named)],
        )
    assert [str(e) for e in result.errors] == []
    attach_wire(result.root, tmp_path)  # the project's rules and api settings, as `verify` has them

    found = check_renames(result.root, rules_settings_of(result.root))
    actual = sorted((d.severity, d.code, d.path or "", d.message) for d in found)
    wanted = sorted(
        (d["severity"], d["code"], d.get("path", ""), d["message"]) for d in expected["diagnostics"]
    )
    assert actual == wanted
    prove_case(f"renamed-from-check-conformance/{name}")
