"""The ``app.job @schedule`` reader (``metaobjects.meta.core.systems.cron``): what it reads, what
it refuses with a reason, and that a number of any length is a reason, never an exception.
Mirrors the TypeScript ``readCron`` and the C# and Java readers."""
from __future__ import annotations

from metaobjects.meta.core.systems.cron import Cron, js_number, read_cron


def test_reads_each_field() -> None:
    assert read_cron("15 9 * * *").cron == Cron((15,), (9,), None, None, None)
    assert read_cron("0 */6 1,15 jan-mar mon-fri").cron == Cron(
        (0,), (0, 6, 12, 18), (1, 15), (1, 2, 3), (1, 2, 3, 4, 5)
    )


def test_sunday_is_seven_and_a_range_may_end_on_it() -> None:
    assert read_cron("0 0 * * 0").cron == Cron((0,), (0,), None, None, (7,))
    assert read_cron("0 0 * * 5-7").cron == Cron((0,), (0,), None, None, (5, 6, 7))


def test_refuses_what_implementations_disagree_on() -> None:
    assert read_cron("0 0 */2 * 1").why == (
        'cron implementations disagree on whether "*/2" and "1" must both match or either may: '
        'list the days instead of stepping over "*"'
    )
    assert read_cron("0 22-2 * * *").why == '"22-2" ends before it starts'
    assert read_cron("5/15 * * * *").why == (
        'cron implementations read "5/15", a step on a single value, differently: write the range (5-59/15)'
    )
    assert read_cron("*/0 * * * *").why == '"*/0" steps by 0'


def test_the_field_count() -> None:
    assert read_cron("").why == "it has 1 field, and a schedule is a five-field cron expression"
    assert read_cron("0 0 * *").why == "it has 4 fields, and a schedule is a five-field cron expression"


def test_an_over_long_number_is_a_reason_not_an_exception() -> None:
    assert read_cron("0 2 99999999999999999999999999999 * *").why == "day of month 1e+29 is outside 1 to 31"
    assert read_cron("0 2 12345678901234567890 * *").why == "day of month 12345678901234567000 is outside 1 to 31"
    assert read_cron("0 2 " + "9" * 400 + " * *").why == "day of month Infinity is outside 1 to 31"
    assert read_cron("*/" + "9" * 400 + " * * * *").cron == Cron((0,), None, None, None, None)


def test_js_number() -> None:
    assert js_number(59.0) == "59"
    assert js_number(1e21) == "1e+21"
    assert js_number(1.5e29) == "1.5e+29"
    assert js_number(1e20) == "100000000000000000000"
