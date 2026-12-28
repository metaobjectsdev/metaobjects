"""In-process call timers: fixed-size per-(name, kind) records with logarithmic histograms.

Zero third-party dependencies, no background thread, no growing sample list, capped distinct
name count with one overflow row, thread- and async-safe, never resets on read, and never
makes a timed call fail. Mirrors TypeScript's ``timers.ts`` and Java's ``com.metaobjects.timers``.
"""
from __future__ import annotations

import contextvars
import inspect
import math
import threading
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Literal, TypeVar, overload

MAX_TIMER_NAMES = 10_000
OVERFLOW_TIMER_NAME = "__other__"
OVERFLOW_TIMER_KIND = "overflow"
TIMER_BUCKET_COUNT = 100

_BUCKET_MIN_MS = 0.01
_BUCKET_RATIO = 1.185
_LOG_BUCKET_MIN = math.log(_BUCKET_MIN_MS)
_INV_LOG_RATIO = 1.0 / math.log(_BUCKET_RATIO)
_LAST_BUCKET = TIMER_BUCKET_COUNT - 1
_BUCKET_MIDPOINTS: tuple[float, ...] = (
    _BUCKET_MIN_MS * 0.5,
    *(_BUCKET_MIN_MS * (_BUCKET_RATIO ** (i - 0.5)) for i in range(1, _LAST_BUCKET)),
    _BUCKET_MIN_MS * (_BUCKET_RATIO ** (_LAST_BUCKET - 1)),
)

_T = TypeVar("_T")
_IN_LAYER: contextvars.ContextVar[bool] = contextvars.ContextVar("_metaobjects_in_timer_layer", default=False)


def _now_epoch_ms() -> int:
    return int(time.time() * 1000)


def _elapsed_ms(start: float) -> float:
    diff = time.perf_counter() - start
    return diff * 1000.0 if diff > 0.0 else 0.0


def _bucket_index(ms: float) -> int:
    if ms < _BUCKET_MIN_MS:
        return 0
    idx = 1 + int((math.log(ms) - _LOG_BUCKET_MIN) * _INV_LOG_RATIO)
    return 1 if idx < 1 else (_LAST_BUCKET if idx >= _LAST_BUCKET else idx)


def _percentile(buckets: list[int], total: int, q: float, min_ms: float, max_ms: float) -> float:
    if total <= 0:
        return 0.0
    target = max(1, min(total, math.ceil(total * q)))
    seen = 0
    for i, count in enumerate(buckets):
        seen += count
        if seen >= target:
            est = _BUCKET_MIDPOINTS[i] if i < _LAST_BUCKET else max_ms
            return min(max_ms, max(min_ms, est)) if min_ms <= max_ms else est
    return max_ms


@dataclass(frozen=True)
class TimerSnapshotRow:
    """Immutable cumulative snapshot of one timer record. Reading never resets counters."""

    name: str
    kind: str
    calls: int
    failed: int
    total_ms: float
    min_ms: float
    max_ms: float
    p50_ms: float
    p95_ms: float
    p99_ms: float
    buckets: tuple[int, ...]
    last_changed_at: int


class _TimerRecord:
    __slots__ = ("name", "kind", "calls", "failed", "total_ms", "min_ms", "max_ms", "buckets", "last_changed_at", "_lock")

    def __init__(self, name: str, kind: str) -> None:
        self.name, self.kind = name, kind
        self.calls = self.failed = self.last_changed_at = 0
        self.total_ms, self.min_ms, self.max_ms = 0.0, math.inf, 0.0
        self.buckets: list[int] = [0] * TIMER_BUCKET_COUNT
        self._lock = threading.Lock()

    def add(self, ms: float, is_failed: bool, now_ms: int) -> None:
        with self._lock:
            self.calls += 1
            if is_failed:
                self.failed += 1
            self.total_ms += ms
            if ms < self.min_ms:
                self.min_ms = ms
            if ms > self.max_ms:
                self.max_ms = ms
            self.buckets[_bucket_index(ms)] += 1
            self.last_changed_at = now_ms

    def to_snapshot(self) -> TimerSnapshotRow:
        with self._lock:
            min_ms = self.min_ms if self.calls > 0 else 0.0
            return TimerSnapshotRow(
                self.name, self.kind, self.calls, self.failed, self.total_ms, min_ms, self.max_ms,
                _percentile(self.buckets, self.calls, 0.5, min_ms, self.max_ms),
                _percentile(self.buckets, self.calls, 0.95, min_ms, self.max_ms),
                _percentile(self.buckets, self.calls, 0.99, min_ms, self.max_ms),
                tuple(self.buckets), self.last_changed_at,
            )


class TimerRegistry:
    """Fixed-memory, thread- and async-safe monotonic-counter timer registry."""

    def __init__(self, max_names: int = MAX_TIMER_NAMES, clock: Callable[[], int] | None = None) -> None:
        self.max_names: int = max(0, int(max_names))
        self._clock: Callable[[], int] = clock if clock is not None else _now_epoch_ms
        self.started_at: int = int(self._clock())
        self._records: dict[tuple[str, str], _TimerRecord] = {}
        self._overflow: _TimerRecord | None = None
        self._cap_lock = threading.Lock()

    @property
    def size(self) -> int:
        return len(self._records)

    def record(self, name: str, kind: str, duration_ms: float, failed: bool = False) -> None:
        """Record one completed call duration in milliseconds. Never raises."""
        try:
            self.record_at(name, kind, duration_ms, failed, int(self._clock()))
        except Exception:
            pass

    def record_at(self, name: str, kind: str, duration_ms: float, failed: bool, now_ms: int) -> None:
        """Record one completed call with an explicit epoch-ms timestamp. Never raises."""
        try:
            n = name if isinstance(name, str) and name else "unknown"
            k = kind if isinstance(kind, str) else "unknown"
            valid_ms = isinstance(duration_ms, (int, float)) and not isinstance(duration_ms, bool) and math.isfinite(duration_ms)
            ms = float(duration_ms) if valid_ms and duration_ms > 0.0 else 0.0
            rec = self._get_or_create(n, k)
            rec.add(ms, bool(failed), int(now_ms))
        except Exception:
            pass

    def _get_or_create(self, name: str, kind: str) -> _TimerRecord:
        key = (name, kind)
        rec = self._records.get(key)
        if rec is not None:
            return rec
        with self._cap_lock:
            rec = self._records.get(key)
            if rec is not None:
                return rec
            if len(self._records) < self.max_names:
                rec = _TimerRecord(name, kind)
                self._records[key] = rec
                return rec
            if self._overflow is None:
                self._overflow = _TimerRecord(OVERFLOW_TIMER_NAME, OVERFLOW_TIMER_KIND)
            return self._overflow

    def timed(self, name: str, kind: str, fn: Any) -> Any:
        """Time a sync or async call, counting failures and suppressing inner layers."""
        start = time.perf_counter()
        if inspect.isawaitable(fn):
            return self._await_timed(name, kind, start, fn)
        token = _IN_LAYER.set(True)
        try:
            result = fn()
        except BaseException:
            _IN_LAYER.reset(token)
            self.record(name, kind, _elapsed_ms(start), True)
            raise
        if inspect.isawaitable(result):
            _IN_LAYER.reset(token)
            return self._await_timed(name, kind, start, result)
        _IN_LAYER.reset(token)
        self.record(name, kind, _elapsed_ms(start), False)
        return result

    async def _await_timed(self, name: str, kind: str, start: float, awaitable: Awaitable[_T]) -> _T:
        token = _IN_LAYER.set(True)
        failed = False
        try:
            return await awaitable
        except BaseException:
            failed = True
            raise
        finally:
            _IN_LAYER.reset(token)
            self.record(name, kind, _elapsed_ms(start), failed)

    def snapshot(self) -> list[TimerSnapshotRow]:
        """Read cumulative stats for every record with calls. Never resets counters."""
        with self._cap_lock:
            recs = list(self._records.values())
            ov = self._overflow
        rows = [row for r in recs if (row := r.to_snapshot()).calls > 0]
        if ov is not None and (ov_row := ov.to_snapshot()).calls > 0:
            rows.append(ov_row)
        return rows


class _NoopScope:
    __slots__ = ()

    def __enter__(self) -> "_NoopScope":
        return self

    def __exit__(self, *_: Any) -> Literal[False]:
        return False

    async def __aenter__(self) -> "_NoopScope":
        return self

    async def __aexit__(self, *_: Any) -> Literal[False]:
        return False


NOOP_SCOPE = _NoopScope()


class _LayerScope:
    __slots__ = ("_registry", "_name", "_kind", "_is_failure", "_start", "_token")

    def __init__(self, registry: TimerRegistry, name: str, kind: str, is_failure: Callable[[BaseException], bool] | None) -> None:
        self._registry, self._name, self._kind, self._is_failure = registry, name, kind, is_failure
        self._start = 0.0
        self._token: contextvars.Token[bool] | None = None

    def __enter__(self) -> "_LayerScope":
        self._token = _IN_LAYER.set(True)
        self._start = time.perf_counter()
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> Literal[False]:
        if self._token is not None:
            _IN_LAYER.reset(self._token)
            self._token = None
        try:
            failed = False if exc_val is None else (True if self._is_failure is None else bool(self._is_failure(exc_val)))
            self._registry.record(self._name, self._kind, _elapsed_ms(self._start), failed)
        except Exception:
            pass
        return False

    async def __aenter__(self) -> "_LayerScope":
        return self.__enter__()

    async def __aexit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> Literal[False]:
        return self.__exit__(exc_type, exc_val, exc_tb)


default_timers = TimerRegistry()


@overload
def timed(name: str, kind: str, fn: Callable[[], Awaitable[_T]]) -> Awaitable[_T]: ...
@overload
def timed(name: str, kind: str, fn: Callable[[], _T]) -> _T: ...
@overload
def timed(name: str, kind: str, fn: Awaitable[_T]) -> Awaitable[_T]: ...


def timed(name: str, kind: str, fn: Any) -> Any:
    """Time one sync or async call on :data:`default_timers`, whether ``timers.generate`` is on or off."""
    return default_timers.timed(name, kind, fn)


def open_layer(
    name: str,
    kind: str,
    *,
    is_failure: Callable[[BaseException], bool] | None = None,
    registry: TimerRegistry | None = None,
) -> _LayerScope | _NoopScope:
    """Open an automatic layer scope; returns :data:`NOOP_SCOPE` when an outer call is already timed."""
    if _IN_LAYER.get():
        return NOOP_SCOPE
    return _LayerScope(registry if registry is not None else default_timers, name, kind, is_failure)


def get_timer_snapshot() -> list[TimerSnapshotRow]:
    """Read a cumulative snapshot from :data:`default_timers` without resetting counters."""
    return default_timers.snapshot()
