"""``app.job @schedule``, a five-field cron expression in UTC, read into the values each field
matches. The core rule ``ERR_SCHEDULE_BREAKS_PROMISE`` (``systems_rules.py``) judges a job's
schedule with it. Mirrors ``server/typescript/packages/metadata/src/core/systems/cron.ts``.

What cron implementations disagree on is refused, not guessed: a day field that starts with
``*`` but is not ``*`` beside a restricted other day field (``0 0 */2 * 1``), a range that wraps
(``22-2``), and a step on a single value (``5/15``).

Numbers are read as TypeScript's ``Number()`` reads them, as floats, so a field of any length is
a value (out of range when too big, ``Infinity`` past the largest float), never an exception
past the reader; and a message writes a number as JavaScript writes it.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import Optional


@dataclass(frozen=True)
class Cron:
    """Each field's matching values, sorted; ``None`` for ``*``, every value. A job runs when
    EITHER day field matches if both are restricted. ``weekday`` counts 1 (Monday) to 7 (Sunday)."""

    minute: Optional[tuple[int, ...]]
    hour: Optional[tuple[int, ...]]
    day: Optional[tuple[int, ...]]
    month: Optional[tuple[int, ...]]
    weekday: Optional[tuple[int, ...]]


@dataclass(frozen=True)
class CronReading:
    """A cron line read: the :class:`Cron`, or why it has no one meaning."""

    cron: Optional[Cron] = None
    why: Optional[str] = None


@dataclass(frozen=True)
class _Field:
    name: str
    min: int
    max: int
    names: Optional[tuple[str, ...]] = None


_WEEKDAYS = ("sun", "mon", "tue", "wed", "thu", "fri", "sat")
_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")

_FIELDS = (
    _Field("minute", 0, 59),
    _Field("hour", 0, 23),
    _Field("day of month", 1, 31),
    _Field("month", 1, 12, _MONTHS),
    _Field("day of week", 0, 7, _WEEKDAYS),
)

_DIGITS = re.compile(r"[0-9]+")
_PART = re.compile(r"([^/-]+)(?:-([^/-]+))?(?:/([0-9]+))?")
_WHITESPACE = re.compile(r"\s+")


class _NotCron(Exception):
    pass


def _number(digits: str) -> float:
    """A digit string read as TypeScript's ``Number()`` reads it: a float (``inf`` when too big)."""
    return float(digits)


def js_number(n: float) -> str:
    """A non-negative whole float written as JavaScript writes it: plain digits below 1e21 (the
    shortest round-trip digits padded with zeros), exponent form (``1e+29``) from 1e21 up, and
    ``Infinity`` past the largest float."""
    if math.isinf(n):
        return "Infinity"
    r = repr(n)
    if "e" not in r:
        return r[:-2] if r.endswith(".0") else r
    mantissa, exp_text = r.split("e")
    exponent = int(exp_text)
    if mantissa.endswith(".0"):
        mantissa = mantissa[:-2]
    if exponent >= 21:
        return f"{mantissa}e+{exponent}"
    digits = mantissa.replace(".", "")
    return digits.ljust(exponent + 1, "0")


def _value(text: str, f: _Field) -> float:
    if f.names is not None and text.lower() in f.names:
        return f.names.index(text.lower()) + f.min
    if _DIGITS.fullmatch(text) is None:
        raise _NotCron(f'"{text}" is not a {f.name}')
    n = _number(text)
    if n < f.min or n > f.max:
        raise _NotCron(f"{f.name} {js_number(n)} is outside {f.min} to {f.max}")
    return n


def _matches(text: str, f: _Field) -> Optional[tuple[int, ...]]:
    """The values one field matches, sorted, Sunday as 7; ``None`` for ``*``, every value."""
    if text == "*":
        return None
    out: set[int] = set()
    for part in text.split(","):
        m = _PART.fullmatch(part)
        if m is None:
            raise _NotCron(f'"{part}" is not a {f.name}')
        from_, to, step = m.group(1), m.group(2), m.group(3)
        step_by = 1.0 if step is None else _number(step)
        if step is not None and step_by == 0:
            raise _NotCron(f'"{part}" steps by 0')
        if from_ == "*" and to is not None:
            raise _NotCron(f'"{part}" is not a {f.name}')
        if step is not None and from_ != "*" and to is None:
            raise _NotCron(
                f'cron implementations read "{part}", a step on a single value, differently: '
                f"write the range ({from_}-{f.max}/{step})"
            )
        # Day of week counts to 7 so that a range may end on Sunday (5-7); `*` stops at Saturday.
        last = 6 if f.max == 7 else f.max
        lo = float(f.min) if from_ == "*" else _value(from_, f)
        hi = float(last) if from_ == "*" else (lo if to is None else _value(to, f))
        if hi < lo:
            raise _NotCron(f'"{part}" ends before it starts')
        v = lo
        while v <= hi:
            iv = int(v)
            out.add((iv % 7 or 7) if f.max == 7 else iv)
            v += step_by
    return tuple(sorted(out))


def read_cron(text: str) -> CronReading:
    """A cron expression's five fields, or why it has no one meaning."""
    trimmed = text.strip()
    fields = _WHITESPACE.split(trimmed) if trimmed else [""]
    if len(fields) != len(_FIELDS):
        plural = "" if len(fields) == 1 else "s"
        return CronReading(
            why=f"it has {len(fields)} field{plural}, and a schedule is a five-field cron expression"
        )
    try:
        minute, hour, day, month, weekday = (_matches(fields[i], f) for i, f in enumerate(_FIELDS))
    except _NotCron as e:
        return CronReading(why=str(e))
    if day is not None and weekday is not None and (fields[2].startswith("*") or fields[4].startswith("*")):
        return CronReading(
            why=f'cron implementations disagree on whether "{fields[2]}" and "{fields[4]}" must both '
            'match or either may: list the days instead of stepping over "*"'
        )
    return CronReading(cron=Cron(minute, hour, day, month, weekday))
