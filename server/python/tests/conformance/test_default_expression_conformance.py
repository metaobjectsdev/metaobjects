"""Cross-port corpus ``fixtures/default-expression-conformance/``: which ``@default`` spellings
are read as SQL, what ``@dbDefault`` answers, and the advisory ``verify`` prints."""
from __future__ import annotations

import json
from pathlib import Path

from metaobjects import MetaDataLoader
from metaobjects.codegen.generators.entity_model import render_entity_model
from metaobjects.meta.meta_data import MetaData
from metaobjects.meta.persistence.db.default_expression import (
    DATABASE_DEFAULT_SPELLINGS,
    database_default_expression,
    default_is_expression_rule,
    has_starting_value,
    plain_default,
)
from metaobjects.model_rules import EMPTY_MODEL_RULE_CONTEXT, check_model_rules
from tests.proof import prove_together

CORPUS = next(
    p / "fixtures" / "default-expression-conformance"
    for p in Path(__file__).resolve().parents
    if (p / "fixtures" / "default-expression-conformance").is_dir()
)
EXPECTED = json.loads((CORPUS / "expected.json").read_text())


def _load() -> MetaData:
    result = MetaDataLoader.from_string((CORPUS / "model.json").read_text())
    assert not result.errors
    return result.root


_passed = prove_together("default-expression-conformance/expected", 4)


def test_the_spellings_are_the_shared_list() -> None:
    assert list(DATABASE_DEFAULT_SPELLINGS) == EXPECTED["spellings"]
    _passed()


def test_every_field_answers_as_the_corpus_says() -> None:
    sample = next(o for o in _load().own_children() if o.name == "Sample")
    fields = {f.name: f for f in sample.children()}
    for want in EXPECTED["fields"]:
        f = fields[want["field"]]
        assert {
            "field": f.name,
            "expression": database_default_expression(f),
            "plain": plain_default(f),
            "startingValue": has_starting_value(f),
        } == want
    _passed()


def test_verify_advises_on_each_old_spelling_once() -> None:
    root = _load()
    found = list(default_is_expression_rule.check(root, EMPTY_MODEL_RULE_CONTEXT))
    assert [f.message for f in found] == [a["message"] for a in EXPECTED["advisories"]]
    reported = [d for d in check_model_rules(root).diagnostics if d.code == EXPECTED["advisoryCode"]]
    assert [d.message for d in reported] == [f.message for f in found]
    _passed()


def test_the_generated_model_keeps_plain_text_and_leaves_expressions_to_the_database() -> None:
    sample = next(o for o in _load().own_children() if o.name == "Sample")
    out = render_entity_model(sample)
    assert '"Untitled()"' in out
    lines = [line for line in out.splitlines() if "CURRENT_TIMESTAMP" in line]
    # @default on withPrecision is plain text; the @dbDefault with the same text is not written.
    assert lines and all("withPrecision" in line and '"CURRENT_TIMESTAMP(3)"' in line for line in lines)
    assert "gen_random_uuid" not in out
    _passed()
