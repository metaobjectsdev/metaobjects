"""Answering code for ``metaobjects::timers`` (``GET /timers``).

Constant-time ``timers.read`` key guard (reads the secret by environment variable name only,
never logs it), five validated query filters, non-resetting queries, compact text (default)
and JSON formatting matching TypeScript and Java, plus a FastAPI ``APIRouter`` mount whose
unauthenticated requests fall through to FastAPI's own unknown-address 404 handler.
"""
from __future__ import annotations

import datetime as _dt
import hashlib
import hmac
import json
import math
import os
import re
import secrets
import time
import weakref
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal
from urllib.parse import parse_qsl

from metaobjects.timers import TimerRegistry, TimerSnapshotRow, default_timers

TIMERS_ROUTE_PATH = "/timers"
TIMERS_READ_PERMISSION = "timers.read"
TIMERS_TEXT_CONTENT_TYPE = "text/plain; charset=utf-8"
TIMERS_JSON_CONTENT_TYPE = "application/json; charset=utf-8"
TIMERS_ENVELOPE_CONTENT_TYPE = "application/vnd.metaobjects.timers+json; charset=utf-8"
DEFAULT_TIMERS_TOP = 50

_TIMERS_ENVELOPE_MEDIA_TYPE = "application/vnd.metaobjects.timers+json"

_MAX_INT32 = 2_147_483_647
_MAX_SAFE_INT = 9_007_199_254_740_991
_KNOWN_FIELDS = frozenset({"includeZero", "slowerThanMs", "minCalls", "changedSince", "top"})
_NUMBER_RE = re.compile(r"-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?", re.ASCII)
_UINT_RE = re.compile(r"\d{1,16}", re.ASCII)
_POS_INT_RE = re.compile(r"[1-9]\d{0,15}", re.ASCII)
_CLOCK_RE = re.compile(r"([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?", re.ASCII)
_BEARER_RE = re.compile(r"Bearer[ \t]+(.+)", re.IGNORECASE)
_Q_RE = re.compile(r"q=([01](?:\.\d+)?)", re.IGNORECASE | re.ASCII)
_TIMESTAMP_RE = re.compile(
    r"(\d{4})-(\d{2})-(\d{2})(?:[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,9}))?)?"
    r"(?:([Zz])|([+-])([01]\d|2[0-3]):?([0-5]\d))?)?",
    re.IGNORECASE | re.ASCII,
)
_COPY_IDS: "weakref.WeakKeyDictionary[TimerRegistry, str]" = weakref.WeakKeyDictionary()


@dataclass(frozen=True)
class KnownTimer:
    name: str
    kind: str


@dataclass(frozen=True)
class TimerRow:
    name: str
    kind: str
    calls: int
    failed: int
    total_ms: float
    p50_ms: float
    p95_ms: float
    max_ms: float


@dataclass(frozen=True)
class TimersQueryError:
    error: str
    field: str
    expected: str | None = None

    def to_dict(self) -> dict[str, str]:
        out: dict[str, str] = {"error": self.error, "field": self.field}
        if self.expected is not None:
            out["expected"] = self.expected
        return out

    def to_json(self) -> str:
        return json.dumps(self.to_dict(), separators=(",", ":"))


@dataclass(frozen=True)
class ParsedTimerQuestion:
    include_zero: bool = False
    slower_than_ms: float | None = None
    min_calls: int | None = None
    changed_since_ms: int | None = None
    top: int = DEFAULT_TIMERS_TOP


@dataclass(frozen=True)
class TimerQuestionParseResult:
    question: ParsedTimerQuestion | None = None
    error: TimersQueryError | None = None

    @property
    def ok(self) -> bool:
        return self.error is None


@dataclass(frozen=True)
class TimerQueryResult:
    rows: tuple[TimerRow, ...]
    shares: tuple[int, ...]
    total_with_calls: int
    total_matching: int
    total_rows: int
    started_at: int
    copy_id: str
    question: ParsedTimerQuestion


@dataclass(frozen=True)
class TimersQueryOptions:
    registry: TimerRegistry | None = None
    known: Sequence[KnownTimer] = ()
    copy_id: str | None = None
    now: Callable[[], int] | None = None


@dataclass(frozen=True)
class TimersHttpOutcome:
    status: int
    content_type: str | None = None
    body: str | None = None

    @property
    def is_not_found(self) -> bool:
        return self.status == 404


class TimersGuard:
    """Constant-time guard for ``timers.read``; reads the secret by env var name only and never logs it."""

    permission: str = TIMERS_READ_PERMISSION

    def __init__(self, secret: str | None) -> None:
        self._enabled = isinstance(secret, str) and len(secret) > 0
        self._salt = secrets.token_bytes(16)
        self._expected_digest: bytes | None = (
            hashlib.sha256(self._salt + secret.encode("utf-8")).digest()
            if self._enabled and secret is not None
            else None
        )

    @property
    def enabled(self) -> bool:
        return self._enabled

    def verify_key(self, presented: str | None) -> bool:
        if not self._enabled or self._expected_digest is None:
            return False
        candidate = presented if isinstance(presented, str) else ""
        actual = hashlib.sha256(self._salt + candidate.encode("utf-8")).digest()
        matched = hmac.compare_digest(self._expected_digest, actual)
        return len(candidate) > 0 and matched

    def verify_header(self, authorization: str | None) -> bool:
        if not isinstance(authorization, str):
            return self.verify_key(None)
        m = _BEARER_RE.fullmatch(authorization)
        return self.verify_key(m.group(1) if m is not None else None)

    def verify_headers(self, authorizations: Sequence[str] | None) -> bool:
        return authorizations is not None and len(authorizations) == 1 and self.verify_header(authorizations[0])

    def allows(self, permission: str, actor: Any) -> bool:
        if not self._enabled or permission != TIMERS_READ_PERMISSION:
            return False
        if isinstance(actor, str):
            return self.verify_key(actor)
        if isinstance(actor, Mapping):
            if isinstance(actor.get("authorization"), str):
                return self.verify_header(actor["authorization"])
            if isinstance(actor.get("token"), str):
                return self.verify_key(actor["token"])
        return False

    def __repr__(self) -> str:
        return f"TimersGuard(enabled={self._enabled})"


def create_timers_guard(key_env: str, env: Mapping[str, str] | None = None) -> TimersGuard:
    """Create a constant-time :class:`TimersGuard` from the env var named by *key_env*."""
    if not isinstance(key_env, str) or not key_env.strip():
        return TimersGuard(None)
    raw = (os.environ if env is None else env).get(key_env)
    return TimersGuard(raw if isinstance(raw, str) and len(raw) > 0 else None)


def _now_ms() -> int:
    return int(time.time() * 1000)


def _js_round(value: float) -> int:
    return math.floor(value + 0.5)


def _parse_changed_since(raw: Any, now_ms: int) -> int | None:
    if isinstance(raw, _dt.datetime):
        dt = raw if raw.tzinfo is not None else raw.replace(tzinfo=_dt.timezone.utc)
        return int(dt.timestamp() * 1000)
    if not isinstance(raw, str) or not raw:
        return None
    clock = _CLOCK_RE.fullmatch(raw)
    if clock is not None:
        d = _dt.datetime.fromtimestamp(now_ms / 1000.0, tz=_dt.timezone.utc)
        sec = int(clock.group(3)) if clock.group(3) is not None else 0
        ms = int(_dt.datetime(d.year, d.month, d.day, int(clock.group(1)), int(clock.group(2)), sec, tzinfo=_dt.timezone.utc).timestamp() * 1000)
        return ms - 86_400_000 if ms > now_ms else ms
    m = _TIMESTAMP_RE.fullmatch(raw)
    if m is None:
        return None
    try:
        date = _dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        hr = int(m.group(4)) if m.group(4) is not None else 0
        mi = int(m.group(5)) if m.group(5) is not None else 0
        sc = int(m.group(6)) if m.group(6) is not None else 0
        millis = int(((m.group(7) or "") + "000")[:3])
        dt = _dt.datetime(date.year, date.month, date.day, hr, mi, sc, tzinfo=_dt.timezone.utc)
        epoch_ms = int(dt.timestamp()) * 1000 + millis
        if m.group(9) is not None:
            sign = -1 if m.group(9) == "-" else 1
            epoch_ms -= sign * (int(m.group(10)) * 60 + int(m.group(11))) * 60_000
        return epoch_ms
    except ValueError:
        return None


def _bad(field: str, expected: str) -> TimerQuestionParseResult:
    return TimerQuestionParseResult(error=TimersQueryError("invalid_filter_value", field, expected))


def parse_timer_question(data: Mapping[str, Any] | None, now_ms: int | None = None) -> TimerQuestionParseResult:
    """Validate a structured ``TimerQuestion`` mapping."""
    now = _now_ms() if now_ms is None else now_ms
    rec = data or {}
    for key in rec:
        if key not in _KNOWN_FIELDS:
            return TimerQuestionParseResult(error=TimersQueryError("invalid_filter_field", key))
    inc = rec.get("includeZero")
    if inc is not None and not isinstance(inc, bool):
        return _bad("includeZero", "boolean (true or false)")
    slower = rec.get("slowerThanMs")
    if slower is not None and (isinstance(slower, bool) or not isinstance(slower, (int, float)) or not math.isfinite(slower) or slower < 0):
        return _bad("slowerThanMs", "non-negative number (milliseconds)")
    min_calls = rec.get("minCalls")
    if min_calls is not None and (isinstance(min_calls, bool) or not isinstance(min_calls, int) or min_calls < 0 or min_calls > _MAX_SAFE_INT):
        return _bad("minCalls", "non-negative integer")
    changed_raw = rec.get("changedSince")
    changed_since_ms = None if changed_raw is None else _parse_changed_since(changed_raw, now)
    if changed_raw is not None and changed_since_ms is None:
        return _bad("changedSince", "ISO-8601 timestamp or UTC time (HH:MM)")
    top = rec.get("top")
    if top is not None and (isinstance(top, bool) or not isinstance(top, int) or top < 1 or top > _MAX_INT32):
        return _bad("top", "positive integer")
    return TimerQuestionParseResult(
        question=ParsedTimerQuestion(
            include_zero=bool(inc) if inc is not None else False,
            slower_than_ms=float(slower) if slower is not None else None,
            min_calls=min_calls,
            changed_since_ms=changed_since_ms,
            top=DEFAULT_TIMERS_TOP if top is None else top,
        )
    )


def parse_timer_question_from_query(raw_query: str | None, now_ms: int | None = None) -> TimerQuestionParseResult:
    """Parse and validate ``TimerQuestion`` fields from a URL query string."""
    now = _now_ms() if now_ms is None else now_ms
    grouped: dict[str, list[str]] = {}
    q = (raw_query or "").removeprefix("?")
    if q:
        for k, v in parse_qsl(q, keep_blank_values=True):
            grouped.setdefault(k, []).append(v)
    obj: dict[str, Any] = {}
    for key, vals in grouped.items():
        if key not in _KNOWN_FIELDS:
            return TimerQuestionParseResult(error=TimersQueryError("invalid_filter_field", key))
        if len(vals) > 1:
            return _bad(key, "single value")
        raw = vals[0]
        if key == "includeZero":
            obj[key] = True if raw == "true" else False if raw == "false" else raw
        elif key == "slowerThanMs":
            obj[key] = float(raw) if _NUMBER_RE.fullmatch(raw) else raw
        elif key == "minCalls":
            obj[key] = int(raw) if _UINT_RE.fullmatch(raw) else raw
        elif key == "top":
            obj[key] = int(raw) if _POS_INT_RE.fullmatch(raw) else raw
        else:
            obj[key] = raw
    return parse_timer_question(obj, now)


def _copy_id_of(registry: TimerRegistry, override: str | None) -> str:
    if override:
        return override
    cid = _COPY_IDS.get(registry)
    if cid is None:
        cid = secrets.token_hex(2)
        _COPY_IDS[registry] = cid
    return cid


def query_timers(question: ParsedTimerQuestion, opts: TimersQueryOptions | None = None) -> TimerQueryResult:
    """Query recorded timings according to *question*. Never resets counters."""
    registry = opts.registry if opts is not None and opts.registry is not None else default_timers
    snap = registry.snapshot()
    grand_total_ms = 0.0
    total_with_calls = 0
    seen: set[tuple[str, str]] = set()
    all_rows: list[TimerSnapshotRow] = []
    for r in snap:
        grand_total_ms += r.total_ms
        if r.calls > 0:
            total_with_calls += 1
        seen.add((r.name, r.kind))
        all_rows.append(r)
    for k in opts.known if opts is not None else ():
        if (k.name, k.kind) not in seen:
            seen.add((k.name, k.kind))
            all_rows.append(TimerSnapshotRow(k.name, k.kind, 0, 0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, (), 0))
    filtered = [
        r for r in all_rows
        if (question.include_zero or r.calls > 0)
        and (question.slower_than_ms is None or r.p95_ms > question.slower_than_ms)
        and (question.min_calls is None or r.calls >= question.min_calls)
        and (question.changed_since_ms is None or r.last_changed_at >= question.changed_since_ms)
    ]
    filtered.sort(key=lambda r: (-r.total_ms, -r.calls, r.name, r.kind))
    sliced = filtered[: question.top]
    rows = tuple(TimerRow(r.name, r.kind, r.calls, r.failed, r.total_ms, r.p50_ms, r.p95_ms, r.max_ms) for r in sliced)
    shares = tuple(_js_round((r.total_ms / grand_total_ms) * 100.0) if grand_total_ms > 0.0 else 0 for r in sliced)
    return TimerQueryResult(
        rows=rows, shares=shares, total_with_calls=total_with_calls, total_matching=len(filtered),
        total_rows=len(all_rows), started_at=registry.started_at,
        copy_id=_copy_id_of(registry, opts.copy_id if opts is not None else None), question=question,
    )


def negotiate_timers_format(accept: str | None) -> Literal["text", "json", "envelope"]:
    """Pick the response format from ``Accept``: compact text (default), bare JSON array, or envelope."""
    if not accept or not accept.strip():
        return "text"
    envelope_q, json_q, text_q = -1.0, -1.0, -1.0
    for part in accept.split(","):
        pieces = part.strip().split(";")
        media = pieces[0].strip().lower() if pieces else ""
        q = 1.0
        for piece in pieces[1:]:
            if (m := _Q_RE.fullmatch(piece.strip())) is not None:
                q = float(m.group(1))
        if media == _TIMERS_ENVELOPE_MEDIA_TYPE and q > envelope_q:
            envelope_q = q
        elif media == "application/json" and q > json_q:
            json_q = q
        elif media == "text/plain" and q > text_q:
            text_q = q
    if envelope_q > 0.0 and envelope_q >= json_q and envelope_q >= text_q:
        return "envelope"
    if json_q > 0.0 and json_q >= text_q:
        return "json"
    return "text"


def wants_timers_json(accept: str | None) -> bool:
    """True when ``Accept`` explicitly prefers ``application/json`` over ``text/plain``."""
    if not accept or not accept.strip():
        return False
    json_q, text_q = -1.0, -1.0
    for part in accept.split(","):
        pieces = part.strip().split(";")
        media = pieces[0].strip().lower() if pieces else ""
        q = 1.0
        for piece in pieces[1:]:
            if (m := _Q_RE.fullmatch(piece.strip())) is not None:
                q = float(m.group(1))
        if media == "application/json" and q > json_q:
            json_q = q
        elif media == "text/plain" and q > text_q:
            text_q = q
    return json_q > 0.0 and json_q >= text_q


def _fmt_ms(ms: float) -> str:
    if ms == 0.0:
        return "0"
    if ms < 1.0:
        c = _js_round(ms * 100.0)
        if c == 0:
            return "0"
        if c % 100 == 0:
            return str(c // 100)
        s = f"{c / 100.0:.2f}"
        return s[:-1] if s.endswith("0") else s
    return str(_js_round(ms))


def _fmt_cell(s: str) -> str:
    return json.dumps(s) if any(ch in s for ch in ('"', ",", "\r", "\n")) else s


def _json_num(v: float) -> int | float:
    return 0 if v == 0.0 else (int(v) if v.is_integer() and abs(v) < 1e15 else v)


def format_timers_text(result: TimerQueryResult, now_ms: int | None = None) -> str:
    """Render *result* in the compact text wire form."""
    now = _now_ms() if now_ms is None else now_ms
    total_part = f"{result.total_rows:,}" if result.question.include_zero else f"{result.total_with_calls:,} with calls"
    lines = [f"timers[{len(result.rows):,} of {total_part}]{{name,kind,calls,failed,p50ms,p95ms,share}}:"]
    for r, share in zip(result.rows, result.shares):
        lines.append(f"  {_fmt_cell(r.name)},{_fmt_cell(r.kind)},{r.calls},{r.failed},{_fmt_ms(r.p50_ms)},{_fmt_ms(r.p95_ms)},{share}%")
    s = _dt.datetime.fromtimestamp(result.started_at / 1000.0, tz=_dt.timezone.utc)
    next_top = DEFAULT_TIMERS_TOP if result.question.top < DEFAULT_TIMERS_TOP else result.question.top * 2
    h = _dt.datetime.fromtimestamp(max(result.started_at, now - 5 * 60_000) / 1000.0, tz=_dt.timezone.utc)
    lines.append(f"since: {s.year:04d}-{s.month:02d}-{s.day:02d} {s.hour:02d}:{s.minute:02d} (process start)   copy: {result.copy_id}")
    lines.append(f"more: top={next_top} \u00b7 slowerThanMs=500 \u00b7 changedSince={h.hour:02d}:{h.minute:02d}")
    return "\n".join(lines) + "\n"


def _json_rows(result: TimerQueryResult) -> list[dict[str, Any]]:
    return [
        {"name": r.name, "kind": r.kind, "calls": r.calls, "failed": r.failed,
         "totalMs": _json_num(r.total_ms), "p50Ms": _json_num(r.p50_ms),
         "p95Ms": _json_num(r.p95_ms), "maxMs": _json_num(r.max_ms)}
        for r in result.rows
    ]


def format_timers_json(result: TimerQueryResult) -> str:
    """Render *result* as a JSON ``TimerRow[]`` array."""
    return json.dumps(_json_rows(result), separators=(",", ":"))


def format_timers_envelope(result: TimerQueryResult) -> str:
    """Render *result* as ``{startedAt, copyId, rows}`` (``application/vnd.metaobjects.timers+json``)."""
    s = _dt.datetime.fromtimestamp(result.started_at // 1000, tz=_dt.timezone.utc)
    started_at = f"{s.year:04d}-{s.month:02d}-{s.day:02d}T{s.hour:02d}:{s.minute:02d}:{s.second:02d}Z"
    payload = {"startedAt": started_at, "copyId": result.copy_id, "rows": _json_rows(result)}
    return json.dumps(payload, separators=(",", ":"))


def evaluate_timers_request(
    guard: TimersGuard | None,
    authorizations: Sequence[str] | None,
    raw_query: str | None,
    accept: str | None,
    opts: TimersQueryOptions | None = None,
) -> TimersHttpOutcome:
    """Framework-neutral HTTP evaluator matching TypeScript's ``evaluateTimersRequest``."""
    if guard is None or not guard.verify_headers(authorizations):
        return TimersHttpOutcome(404)
    now = opts.now() if opts is not None and opts.now is not None else _now_ms()
    parsed = parse_timer_question_from_query(raw_query, now)
    if not parsed.ok or parsed.question is None:
        assert parsed.error is not None
        return TimersHttpOutcome(400, TIMERS_JSON_CONTENT_TYPE, parsed.error.to_json())
    result = query_timers(parsed.question, opts)
    fmt = negotiate_timers_format(accept)
    if fmt == "envelope":
        return TimersHttpOutcome(200, TIMERS_ENVELOPE_CONTENT_TYPE, format_timers_envelope(result))
    if fmt == "json":
        return TimersHttpOutcome(200, TIMERS_JSON_CONTENT_TYPE, format_timers_json(result))
    return TimersHttpOutcome(200, TIMERS_TEXT_CONTENT_TYPE, format_timers_text(result, now))


def timers_router(
    key_env: str,
    *,
    prefix: str = "",
    env: Mapping[str, str] | None = None,
    options: TimersQueryOptions | None = None,
) -> Any:
    """Build a FastAPI ``APIRouter`` serving ``GET {prefix}/timers`` (``metaobjects::timers``).

    Unset or empty *key_env* returns an empty router so the address does not exist. When set,
    validates ``Authorization: Bearer <key>`` in constant time during route matching so a missing
    or wrong key falls through to FastAPI's own 404 handler (identical to any unknown address).
    """
    from fastapi import APIRouter, Request, Response
    from fastapi.routing import APIRoute
    from starlette.routing import Match

    guard = create_timers_guard(key_env, env=env)
    if not guard.enabled:
        return APIRouter()

    class _GuardedTimersRoute(APIRoute):
        def matches(self, scope: Any) -> tuple[Match, Any]:
            match, child_scope = super().matches(scope)
            if match == Match.NONE:
                return match, child_scope
            auths = [v.decode("latin-1") for k, v in (scope.get("headers") or ()) if k.lower() == b"authorization"]
            return (match, child_scope) if guard.verify_headers(auths) else (Match.NONE, {})

    router = APIRouter(prefix=prefix.rstrip("/") if prefix else "", route_class=_GuardedTimersRoute)

    def _read_timers(request: Any) -> Any:
        auths = request.headers.getlist("authorization")
        accept_vals = request.headers.getlist("accept")
        accept = ",".join(accept_vals) if accept_vals else None
        raw_query = request.scope.get("query_string", b"").decode("latin-1")
        out = evaluate_timers_request(guard, auths, raw_query, accept, options)
        return Response(content=out.body or "", status_code=out.status, media_type=out.content_type, headers={"Cache-Control": "no-store"})

    _read_timers.__annotations__ = {"request": Request, "return": Response}
    router.add_api_route(TIMERS_ROUTE_PATH, _read_timers, methods=["GET"], include_in_schema=False)
    return router


def mount_timers_route(
    app: Any,
    *,
    key_env: str,
    prefix: str = "",
    env: Mapping[str, str] | None = None,
    options: TimersQueryOptions | None = None,
) -> bool:
    """Mount ``GET {prefix}/timers`` onto a FastAPI *app*; returns ``False`` when *key_env* is unset/empty."""
    router = timers_router(key_env, prefix=prefix, env=env, options=options)
    if not router.routes:
        return False
    app.include_router(router)
    return True
