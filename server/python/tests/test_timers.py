"""Unit and concurrency tests for call timers and the ``timers.generate`` project setting."""
from __future__ import annotations

import asyncio
import json
import threading
from pathlib import Path

import pytest

from metaobjects.config.neutral_config import read_neutral_config
from metaobjects.config.source_resolver import resolve_collection_full
from metaobjects.errors import ParseError
from metaobjects.loader.meta_data_loader import MetaDataLoader
from metaobjects.timers import (
    MAX_TIMER_NAMES,
    OVERFLOW_TIMER_KIND,
    OVERFLOW_TIMER_NAME,
    TIMER_BUCKET_COUNT,
    TimerRegistry,
    default_timers,
    get_timer_snapshot,
    open_layer,
    timed,
)
from metaobjects.timers_settings import DEFAULT_TIMERS_SETTINGS, TimersSettings, timers_of
from metaobjects.wire import attach_wire


def _write_config(project: Path, body: dict[str, object]) -> None:
    cfg_dir = project / ".metaobjects"
    cfg_dir.mkdir(parents=True, exist_ok=True)
    (cfg_dir / "config.json").write_text(json.dumps(body), encoding="utf-8")


def _write_minimal_model(project: Path) -> Path:
    meta_dir = project / "metaobjects"
    meta_dir.mkdir(parents=True, exist_ok=True)
    model = {
        "metadata.root": {
            "package": "acme::items",
            "children": [
                {
                    "object.entity": {
                        "name": "Item",
                        "children": [
                            {"source.rdb": {"@table": "items"}},
                            {"field.long": {"name": "id"}},
                            {"field.string": {"name": "title", "@required": True}},
                            {"identity.primary": {"@fields": "id"}},
                        ],
                    }
                }
            ],
        }
    }
    (meta_dir / "meta.items.json").write_text(json.dumps(model), encoding="utf-8")
    return meta_dir


# --- Setting parsing and attachment ------------------------------------------


def test_timers_setting_absent_empty_false_and_true(tmp_path: Path) -> None:
    _write_config(tmp_path, {"schema_version": 1})
    cfg = read_neutral_config(tmp_path)
    assert cfg is not None and cfg.timers == DEFAULT_TIMERS_SETTINGS and not cfg.timers.generate

    _write_config(tmp_path, {"schema_version": 1, "timers": {}})
    cfg = read_neutral_config(tmp_path)
    assert cfg is not None and not cfg.timers.generate

    _write_config(tmp_path, {"schema_version": 1, "timers": {"generate": False}})
    cfg = read_neutral_config(tmp_path)
    assert cfg is not None and not cfg.timers.generate

    _write_config(tmp_path, {"schema_version": 1, "timers": {"generate": True}})
    cfg = read_neutral_config(tmp_path)
    assert cfg is not None and cfg.timers == TimersSettings(generate=True)


@pytest.mark.parametrize(
    "bad_timers",
    [
        True,
        "true",
        [],
        {"unknown": True},
        {"generate": "true"},
        {"generate": 1},
        {"generate": None},
    ],
)
def test_timers_setting_refuses_invalid_shapes(tmp_path: Path, bad_timers: object) -> None:
    _write_config(tmp_path, {"schema_version": 1, "timers": bad_timers})
    with pytest.raises(ParseError):
        read_neutral_config(tmp_path)


def test_timers_setting_attaches_to_loaded_root(tmp_path: Path) -> None:
    meta_dir = _write_minimal_model(tmp_path)
    _write_config(tmp_path, {"schema_version": 1, "timers": {"generate": True}})

    loaded = MetaDataLoader.from_directory(meta_dir)
    assert not loaded.errors
    assert timers_of(loaded.root).generate is True
    entity = loaded.root.own_children()[0]
    assert timers_of(entity).generate is True

    col = resolve_collection_full(tmp_path)
    assert col.timers.generate is True

    # Explicit attach_wire reads the same setting
    raw_loaded = MetaDataLoader.from_directory(meta_dir, discover_naming=False)
    assert timers_of(raw_loaded.root).generate is False
    attach_wire(raw_loaded.root, tmp_path)
    assert timers_of(raw_loaded.root).generate is True


# --- TimerRegistry core ------------------------------------------------------


def test_registry_records_fixed_buckets_percentiles_and_never_resets() -> None:
    now = 1_700_000_000_000
    reg = TimerRegistry(clock=lambda: now)
    assert reg.max_names == MAX_TIMER_NAMES
    assert reg.started_at == now

    for _ in range(9):
        reg.record("acme::blog::Post", "list", 210.0, False)
    reg.record("acme::blog::Post", "list", 1900.0, True)

    snap1 = reg.snapshot()
    assert len(snap1) == 1
    row = snap1[0]
    assert row.name == "acme::blog::Post"
    assert row.kind == "list"
    assert row.calls == 10
    assert row.failed == 1
    assert row.total_ms == pytest.approx(3790.0)
    assert row.min_ms == pytest.approx(210.0)
    assert row.max_ms == pytest.approx(1900.0)
    assert len(row.buckets) == TIMER_BUCKET_COUNT
    assert sum(row.buckets) == 10
    assert abs(row.p50_ms - 210.0) / 210.0 < 0.09
    assert abs(row.p95_ms - 1900.0) / 1900.0 < 0.09
    assert abs(row.p99_ms - 1900.0) / 1900.0 < 0.09
    assert row.last_changed_at == now

    # Second read never resets counters
    snap2 = reg.snapshot()
    assert snap2 == snap1


def test_registry_overflow_row_when_cap_reached() -> None:
    reg = TimerRegistry(max_names=3)
    for i in range(6):
        reg.record(f"acme::mod::Op{i}", "run", 10.0 + i, i % 2 == 1)

    assert reg.size == 3
    rows = {(r.name, r.kind): r for r in reg.snapshot()}
    assert len(rows) == 4
    assert ("acme::mod::Op0", "run") in rows
    assert ("acme::mod::Op1", "run") in rows
    assert ("acme::mod::Op2", "run") in rows
    ov = rows[(OVERFLOW_TIMER_NAME, OVERFLOW_TIMER_KIND)]
    assert ov.calls == 3
    assert ov.failed == 2  # Op3 (failed=True), Op4 (False), Op5 (True)
    assert ov.total_ms == pytest.approx(13.0 + 14.0 + 15.0)


def test_registry_many_threads_no_lost_calls() -> None:
    reg = TimerRegistry()
    threads_count = 8
    per_thread = 500
    barrier = threading.Barrier(threads_count)

    def worker(idx: int) -> None:
        barrier.wait()
        for j in range(per_thread):
            reg.record("acme::conc::Shared", "work", 1.5, failed=(j % 10 == 0))
            reg.record(f"acme::conc::Worker{idx}", "work", 2.0, failed=False)

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(threads_count)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    by_key = {(r.name, r.kind): r for r in reg.snapshot()}
    shared = by_key[("acme::conc::Shared", "work")]
    assert shared.calls == threads_count * per_thread
    assert shared.failed == threads_count * (per_thread // 10)
    assert sum(shared.buckets) == threads_count * per_thread
    for i in range(threads_count):
        assert by_key[(f"acme::conc::Worker{i}", "work")].calls == per_thread


def test_timed_sync_failure_and_single_layer() -> None:
    reg = TimerRegistry()

    # Success + suppresses inner open_layer
    def outer() -> str:
        with open_layer("acme::inner::Db", "list", registry=reg):
            return "ok"

    assert reg.timed("acme::outer::Step", "compute", outer) == "ok"
    rows = {(r.name, r.kind): r for r in reg.snapshot()}
    assert ("acme::outer::Step", "compute") in rows
    assert ("acme::inner::Db", "list") not in rows
    assert rows[("acme::outer::Step", "compute")].calls == 1
    assert rows[("acme::outer::Step", "compute")].failed == 0

    # Throwing call counts failure and passes exception through unchanged
    class CustomBoom(RuntimeError):
        pass

    boom = CustomBoom("exact failure")
    with pytest.raises(CustomBoom) as exc_info:
        reg.timed("acme::outer::Step", "compute", lambda: (_ for _ in ()).throw(boom))
    assert exc_info.value is boom

    row = {(r.name, r.kind): r for r in reg.snapshot()}[("acme::outer::Step", "compute")]
    assert row.calls == 2
    assert row.failed == 1


def test_timed_async_success_failure_cancellation_and_concurrency() -> None:
    reg = TimerRegistry()

    async def scenario() -> None:
        async def work(val: int) -> int:
            await asyncio.sleep(0.002)
            with open_layer("acme::inner::Db", "list", registry=reg):
                return val * 2

        results = await asyncio.gather(
            *(reg.timed("acme::async::Task", "run", lambda v=i: work(v)) for i in range(6))
        )
        assert results == [0, 2, 4, 6, 8, 10]

        # Direct coroutine passing also works
        assert await reg.timed("acme::async::Direct", "run", work(21)) == 42

        # Failing async call propagates unchanged and counts as failed
        class AsyncBoom(ValueError):
            pass

        async def fail() -> None:
            await asyncio.sleep(0.001)
            raise AsyncBoom("async fail")

        with pytest.raises(AsyncBoom, match="async fail"):
            await reg.timed("acme::async::Task", "run", fail)

        # Cancelled async call counts as failed and propagates CancelledError unchanged
        started = asyncio.Event()

        async def wait_forever() -> None:
            started.set()
            await asyncio.sleep(60)

        task = asyncio.create_task(reg.timed("acme::async::Cancel", "wait", wait_forever))
        await started.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(scenario())

    by_key = {(r.name, r.kind): r for r in reg.snapshot()}
    assert ("acme::inner::Db", "list") not in by_key
    assert by_key[("acme::async::Task", "run")].calls == 7
    assert by_key[("acme::async::Task", "run")].failed == 1
    assert by_key[("acme::async::Direct", "run")].calls == 1
    assert by_key[("acme::async::Cancel", "wait")].calls == 1
    assert by_key[("acme::async::Cancel", "wait")].failed == 1


def test_timer_internal_error_never_fails_call_and_default_timed_works() -> None:
    def broken_clock() -> int:
        raise RuntimeError("clock broke")

    # Even with a throwing clock in record(), timed() never fails the call
    reg = TimerRegistry()
    reg._clock = broken_clock  # type: ignore[assignment]
    assert reg.timed("acme::safe::Op", "run", lambda: 123) == 123

    # Module-level timed() works on default_timers without any config
    tag = "acme::handwritten::Quote"
    before = sum(r.calls for r in get_timer_snapshot() if r.name == tag and r.kind == "priceCheck")
    assert timed(tag, "priceCheck", lambda: "USD 12.00") == "USD 12.00"
    after = sum(r.calls for r in default_timers.snapshot() if r.name == tag and r.kind == "priceCheck")
    assert after == before + 1
