"""Cross-port conformance runner for ``fixtures/security-tests-conformance/``."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from metaobjects import MetaDataLoader
from metaobjects.codegen.security_tests_walk import security_tests_plan
from metaobjects.loader.sources import FileSource
from metaobjects.wire import attach_wire
from tests.proof import prove_case

CORPUS_ROOT = Path(__file__).parents[4] / "fixtures" / "security-tests-conformance"
CASES = sorted(p for p in CORPUS_ROOT.iterdir() if p.is_dir())


@pytest.mark.parametrize("case_dir", CASES, ids=lambda p: p.name)
def test_security_tests_conformance(case_dir: Path) -> None:
    meta_json = case_dir / "meta.json"
    loaded = MetaDataLoader(strict=True).load([FileSource(meta_json)])
    assert not loaded.errors, "\n".join(str(e) for e in loaded.errors)

    if (case_dir / ".metaobjects" / "config.json").is_file():
        attach_wire(loaded.root, case_dir)

    api_prefix = ""
    expose = None
    opts_file = case_dir / "options.json"
    if opts_file.is_file():
        opts = json.loads(opts_file.read_text(encoding="utf-8"))
        if "apiPrefix" in opts and opts["apiPrefix"] is not None:
            api_prefix = opts["apiPrefix"]
        if "expose" in opts and opts["expose"] is not None:
            expose = opts["expose"]

    plan = security_tests_plan(
        loaded.root,
        api_prefix=api_prefix,
        expose=expose,
        surface="all",
    )
    expected = json.loads((case_dir / "expected.json").read_text(encoding="utf-8"))
    assert plan.to_conformance_dict() == expected
    prove_case(f"security-tests-conformance/{case_dir.name}")
