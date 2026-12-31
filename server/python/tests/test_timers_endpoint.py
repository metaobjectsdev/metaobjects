"""Shared conformance and HTTP tests for Python's ``GET /timers`` endpoint.

Runs every case in ``fixtures/timers-endpoint-conformance/cases.json`` (shared with TypeScript
and Java) against both the framework-neutral evaluator and the FastAPI ``timers_router`` mount,
plus key-missing/empty/wrong 404 parity, default top-50 cap, midnight wraparound, non-resetting
reads, and secret non-exposure.
"""
from __future__ import annotations

import datetime as _dt
import json
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from starlette.exceptions import HTTPException as StarletteHTTPException

from metaobjects.timers import MAX_TIMER_NAMES, TimerRegistry
from metaobjects.timers_endpoint import (
    DEFAULT_TIMERS_TOP,
    KnownTimer,
    TimersQueryOptions,
    create_timers_guard,
    evaluate_timers_request,
    format_timers_envelope,
    mount_timers_route,
    negotiate_timers_format,
    parse_timer_question_from_query,
    query_timers,
    timers_router,
)
from tests.proof import prove_case

REPO_ROOT = Path(__file__).resolve().parents[3]
FIXTURE_PATH = REPO_ROOT / "fixtures" / "timers-endpoint-conformance" / "cases.json"


def _epoch_ms(iso: str) -> int:
    return int(_dt.datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() * 1000)


def _load_fixture() -> tuple[dict[str, Any], TimerRegistry, TimersQueryOptions]:
    fixture = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
    started_at = _epoch_ms(fixture["startedAt"])
    now_ms = _epoch_ms(fixture["now"])
    reg = TimerRegistry(MAX_TIMER_NAMES, clock=lambda: started_at)
    for rec in fixture["recorded"]:
        reg.record_at(
            rec["name"],
            rec["kind"],
            float(rec["durationMs"]),
            bool(rec["failed"]),
            _epoch_ms(rec["at"]),
        )
    known = [KnownTimer(k["name"], k["kind"]) for k in fixture["known"]]
    opts = TimersQueryOptions(
        registry=reg, known=known, copy_id=fixture["copyId"], now=lambda: now_ms
    )
    return fixture, reg, opts


def _assert_json_rows(name: str, expected_rows: list[dict[str, Any]], actual_rows: list[dict[str, Any]]) -> None:
    assert len(actual_rows) == len(expected_rows), f"{name}: row count mismatch"
    for i, (e, a) in enumerate(zip(expected_rows, actual_rows)):
        assert a["name"] == e["name"], f"{name}[{i}].name"
        assert a["kind"] == e["kind"], f"{name}[{i}].kind"
        assert a["calls"] == e["calls"], f"{name}[{i}].calls"
        assert a["failed"] == e["failed"], f"{name}[{i}].failed"
        assert abs(a["totalMs"] - e["totalMs"]) < 1e-6, f"{name}[{i}].totalMs"
        assert abs(a["maxMs"] - e["maxMs"]) < 1e-6, f"{name}[{i}].maxMs"
        assert abs(a["p50Ms"] - e["p50Ms"]) / max(1.0, e["p50Ms"]) < 0.09, f"{name}[{i}].p50Ms"
        assert abs(a["p95Ms"] - e["p95Ms"]) / max(1.0, e["p95Ms"]) < 0.09, f"{name}[{i}].p95Ms"


def test_evaluator_matches_every_shared_conformance_case() -> None:
    fixture, reg, opts = _load_fixture()
    key_env = fixture["keyEnv"]
    guard = create_timers_guard(key_env, env={key_env: fixture["key"]})
    unset_guard = create_timers_guard(key_env, env={})

    for case in fixture["cases"]:
        name = case["name"]
        query = case["query"]
        accept = case["accept"]
        auths = [] if case["authorization"] is None else [case["authorization"]]
        unset = bool(case.get("unsetKey", False))
        expect = case["expect"]

        out = evaluate_timers_request(unset_guard if unset else guard, auths, query, accept, opts)
        assert out.status == expect["status"], f"{name} status"
        if "contentType" in expect:
            assert out.content_type == expect["contentType"], f"{name} contentType"
        if "text" in expect:
            assert out.body == expect["text"], f"{name} text"
        if "json" in expect:
            assert out.body is not None
            _assert_json_rows(name, expect["json"], json.loads(out.body))
        if "envelope" in expect:
            assert out.body is not None
            actual_env = json.loads(out.body)
            assert set(actual_env.keys()) == {"startedAt", "copyId", "rows"}, f"{name} keys"
            assert actual_env["startedAt"] == expect["envelope"]["startedAt"], f"{name}.startedAt"
            assert actual_env["copyId"] == expect["envelope"]["copyId"], f"{name}.copyId"
            _assert_json_rows(name, expect["envelope"]["rows"], actual_env["rows"])
        if "error" in expect:
            assert out.body is not None
            assert json.loads(out.body) == expect["error"], f"{name} error"

    # Reading never resets counters
    shipment_row = next(r for r in reg.snapshot() if r.name == "acme::parcels::ShipmentView")
    assert shipment_row.calls == 10


def test_fastapi_route_matches_every_shared_case_and_404_parity() -> None:
    fixture, reg, opts = _load_fixture()
    key_env = fixture["keyEnv"]
    key = fixture["key"]

    app = FastAPI()
    assert mount_timers_route(app, key_env=key_env, env={key_env: key}, options=opts) is True
    client = TestClient(app)

    unset_app = FastAPI()
    assert mount_timers_route(unset_app, key_env=key_env, env={}, options=opts) is False
    unset_client = TestClient(unset_app)

    empty_app = FastAPI()
    empty_app.include_router(timers_router(key_env, env={key_env: ""}, options=opts))
    empty_client = TestClient(empty_app)

    # Baseline unknown-address 404
    unknown = client.get("/does-not-exist")
    assert unknown.status_code == 404

    # Empty env var leaves /timers unregistered (exact same 404 as unknown address)
    empty_res = empty_client.get("/timers", headers={"Authorization": f"Bearer {key}"})
    assert empty_res.status_code == unknown.status_code
    assert empty_res.headers.get("content-type") == unknown.headers.get("content-type")
    assert empty_res.content == unknown.content

    # Wrong HTTP verb with wrong key also gets 404, not 405 (never leaks route existence)
    post_res = client.post("/timers", headers={"Authorization": "Bearer wrong-key"})
    assert post_res.status_code == 404
    assert post_res.content == unknown.content

    # Run all shared cases over real FastAPI HTTP
    assert len(fixture["cases"]) == 35
    for case in fixture["cases"]:
        name = case["name"]
        query = case["query"]
        unset = bool(case.get("unsetKey", False))
        expect = case["expect"]
        headers: dict[str, str] = {}
        if case["authorization"] is not None:
            headers["Authorization"] = case["authorization"]
        if case["accept"] is not None:
            headers["Accept"] = case["accept"]

        url = f"/timers?{query}" if query else "/timers"
        res = (unset_client if unset else client).get(url, headers=headers)
        assert res.status_code == expect["status"], f"{name} status"

        if expect["status"] == 404:
            assert res.headers.get("content-type") == unknown.headers.get("content-type"), (
                f"{name} 404 content-type parity"
            )
            assert res.content == unknown.content, f"{name} 404 body parity"
            prove_case(f"timers-endpoint-conformance/cases#{name}")
            continue

        assert res.headers.get("cache-control") == "no-store", f"{name} cache-control"
        if "contentType" in expect:
            assert res.headers.get("content-type") == expect["contentType"], f"{name} contentType"
        if "text" in expect:
            assert res.text == expect["text"], f"{name} text"
        if "json" in expect:
            _assert_json_rows(name, expect["json"], res.json())
        if "envelope" in expect:
            actual_env = res.json()
            assert set(actual_env.keys()) == {"startedAt", "copyId", "rows"}, f"{name} keys"
            assert actual_env["startedAt"] == expect["envelope"]["startedAt"], f"{name}.startedAt"
            assert actual_env["copyId"] == expect["envelope"]["copyId"], f"{name}.copyId"
            _assert_json_rows(name, expect["envelope"]["rows"], actual_env["rows"])
        if "error" in expect:
            assert res.json() == expect["error"], f"{name} error"
        prove_case(f"timers-endpoint-conformance/cases#{name}")

    # Reading over HTTP never resets counters
    shipment_row = next(r for r in reg.snapshot() if r.name == "acme::parcels::ShipmentView")
    assert shipment_row.calls == 10


def test_fastapi_custom_404_handler_and_prefix_parity() -> None:
    app = FastAPI()

    @app.exception_handler(StarletteHTTPException)
    async def custom_http_error(request: Any, exc: StarletteHTTPException) -> JSONResponse:
        return JSONResponse(status_code=exc.status_code, content={"custom": "gone"})

    reg = TimerRegistry()
    reg.record("acme::shop::Order", "create", 12.0, False)
    app.include_router(
        timers_router(
            "TIMERS_KEY",
            prefix="/api",
            env={"TIMERS_KEY": "secret-123"},
            options=TimersQueryOptions(registry=reg, copy_id="abcd"),
        )
    )
    client = TestClient(app)

    unknown = client.get("/api/no-such-route")
    wrong = client.get("/api/timers", headers={"Authorization": "Bearer wrong"})
    missing = client.get("/api/timers")
    ok = client.get("/api/timers", headers={"Authorization": "Bearer secret-123"})

    assert unknown.status_code == 404
    assert wrong.status_code == 404 and wrong.content == unknown.content
    assert missing.status_code == 404 and missing.content == unknown.content
    assert ok.status_code == 200 and "acme::shop::Order,create,1,0" in ok.text


def test_query_parsing_accepts_and_rejects_what_typescript_does() -> None:
    lowercase = parse_timer_question_from_query("changedSince=2026-12-27t13:55:00z")
    assert lowercase.ok and lowercase.question is not None
    assert lowercase.question.changed_since_ms == _epoch_ms("2026-12-27T13:55:00Z")

    doubled = parse_timer_question_from_query("??top=5")
    assert doubled.error is not None
    assert doubled.error.to_dict() == {"error": "invalid_filter_field", "field": "?top"}

    arabic_five = "%D9%A5"
    for field, raw in (
        ("top", arabic_five),
        ("minCalls", arabic_five),
        ("slowerThanMs", arabic_five),
        ("top", "1" * 5000),
        ("minCalls", "1" * 5000),
    ):
        refused = parse_timer_question_from_query(f"{field}={raw}")
        assert refused.error is not None, field
        assert (refused.error.error, refused.error.field) == ("invalid_filter_value", field)


def test_default_top_50_midnight_wraparound_and_guard_safety() -> None:
    reg = TimerRegistry()
    for i in range(1, 61):
        reg.record(f"acme::mod::Op{i:02d}", "run", i * 10.0, False)

    parsed = parse_timer_question_from_query("")
    assert parsed.ok and parsed.question is not None
    qr = query_timers(
        parsed.question,
        TimersQueryOptions(registry=reg, known=[KnownTimer("acme::mod::Unused", "list")], copy_id="7c1e"),
    )
    assert len(qr.rows) == DEFAULT_TIMERS_TOP
    assert qr.rows[0].name == "acme::mod::Op60"
    assert qr.rows[-1].name == "acme::mod::Op11"
    assert all(r.calls > 0 for r in qr.rows)

    # Midnight wraparound for HH:MM
    fixed_now = _epoch_ms("2026-12-27T00:05:00Z")
    clock = parse_timer_question_from_query("changedSince=23:55", fixed_now)
    assert clock.ok and clock.question is not None
    assert clock.question.changed_since_ms == _epoch_ms("2026-12-26T23:55:00Z")

    # Guard safety: unset/empty disabled, rejects multiple headers, never exposes secret
    secret = "super-secret-value-99"
    assert not create_timers_guard("TIMERS_KEY", env={}).enabled
    assert not create_timers_guard("TIMERS_KEY", env={"TIMERS_KEY": ""}).enabled
    guard = create_timers_guard("TIMERS_KEY", env={"TIMERS_KEY": secret})
    assert guard.enabled
    assert guard.verify_key(secret)
    assert not guard.verify_key("wrong")
    assert not guard.verify_key(secret + "x")
    assert not guard.verify_key(secret + "\n")
    assert not guard.verify_headers([f"Bearer {secret}", f"Bearer {secret}"])
    assert secret not in repr(guard)
    assert secret not in str(guard)

    # Envelope formats startedAt to the second (floors ms) and negotiates ties
    start_with_ms = _epoch_ms("2026-12-27T12:04:37.987Z")
    ms_reg = TimerRegistry(MAX_TIMER_NAMES, clock=lambda: start_with_ms)
    ms_qr = query_timers(parsed.question, TimersQueryOptions(registry=ms_reg, copy_id="7c1e"))
    assert json.loads(format_timers_envelope(ms_qr)) == {
        "startedAt": "2026-12-27T12:04:37Z",
        "copyId": "7c1e",
        "rows": [],
    }
    assert negotiate_timers_format("application/vnd.metaobjects.timers+json, application/json") == "envelope"
    assert negotiate_timers_format("application/vnd.metaobjects.timers+json, text/plain") == "envelope"
    assert negotiate_timers_format("application/vnd.metaobjects.timers+json;q=0, application/json;q=0.5") == "json"
