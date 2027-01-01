"""Shared conformance gate for AI LLM-call cost recording (costMicros + costMinor)
(fixtures/ai-cost-conformance/cases.json)."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from metaobjects.runtime import LlmCallInput, build_llm_call_row, cost_micros_to_minor
from tests.proof import prove_together

_CORPUS = Path(__file__).resolve().parents[4] / "fixtures" / "ai-cost-conformance"
_CASES = json.loads((_CORPUS / "cases.json").read_text(encoding="utf-8"))["cases"]
_PROVED = prove_together("ai-cost-conformance", len(_CASES))


def _base_input(cost_micros: int | None, cost_minor: int | None) -> LlmCallInput:
    return LlmCallInput(
        span_id="11111111-1111-4111-8111-111111111111",
        trace_id="22222222-2222-4222-8222-222222222222",
        call_type="greeting",
        started_at="2026-06-06T00:00:00Z",
        llm_request={"prompt": "hi"},
        llm_response_text='{"ok": true}',
        status="ok",
        error_detail=None,
        cost_micros=cost_micros,
        cost_minor=cost_minor,
    )


@pytest.mark.parametrize("case", _CASES, ids=[c["name"] for c in _CASES])
def test_ai_cost_conformance(case: dict) -> None:
    inp_cfg = case["input"]
    inp = _base_input(inp_cfg["costMicros"], inp_cfg["costMinor"])
    if case.get("expectError"):
        with pytest.raises(ValueError):
            build_llm_call_row(inp)
        _PROVED()
        return
    row = build_llm_call_row(inp)
    expected = case["expect"]
    assert row["costMicros"] == expected["costMicros"]
    assert row["costMinor"] == expected["costMinor"]
    if inp_cfg["costMicros"] is not None:
        assert cost_micros_to_minor(inp_cfg["costMicros"]) == expected["costMinor"]
    _PROVED()
