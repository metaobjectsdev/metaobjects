"""The REST list query (docs/features/api-contract.md, "The list query") as one parser.

``parse_list_query`` reads a raw query string against the rules a generated router carries and
answers a neutral :class:`ListQuery` (filter tree, search, sort, page), or raises
:class:`ListQueryRefusal` with the contract's 400 body. ``repository_rows`` /
``repository_count`` hand that query to the repository behind a route.

Values in a leaf are JSON-neutral: ``int`` / ``float`` for numbers, ``bool``, and canonical
text for decimals, temporals, durations, ids and strings.
"""
from __future__ import annotations

import base64
import calendar
import datetime as _dt
from decimal import Decimal
import json
import math
import re
import uuid as _uuid
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass, field as dc_field, replace
from typing import Any, Literal
from urllib.parse import unquote

from .wire_names import WireBody, WireRows

MAX_NESTING = 5
MAX_IN_LIST = 100
MAX_SORT_KEYS = 3
MAX_SAFE_INTEGER = 9007199254740991

KIND_STRING = "string"
KIND_NUMBER = "number"
KIND_BOOLEAN = "boolean"
KIND_DATETIME = "datetime"

FORMAT_DATE = "date"
FORMAT_TIME = "time"
FORMAT_TIMESTAMP = "timestamp"
FORMAT_UUID = "uuid"
FORMAT_DECIMAL = "decimal"
FORMAT_DURATION = "duration"

ORDER_ASC = "asc"
ORDER_DESC = "desc"
TEXT_SORT_CASE_INSENSITIVE = "insensitive"
TEXT_SORT_CASE_SENSITIVE = "sensitive"
TEXT_SORT_CASE_VALUES: tuple[str, ...] = (TEXT_SORT_CASE_INSENSITIVE, TEXT_SORT_CASE_SENSITIVE)

#: Canonical operator order: the order ``allowed`` lists them in.
OPERATORS: tuple[str, ...] = ("eq", "ne", "gt", "gte", "lt", "lte", "in", "like", "isNull")

PARAM_FILTER = "filter"
PARAM_SORT = "sort"
PARAM_LIMIT = "limit"
PARAM_OFFSET = "offset"
PARAM_SEARCH = "search"
PARAM_WITH_COUNT = "withCount"
PARAM_WITH_MORE = "withMore"
PARAM_WITH_NEXT = "withNext"
PARAM_AFTER = "after"
PARAM_FORMAT = "format"
RESERVED_PARAMS = frozenset(
    {
        PARAM_FILTER,
        PARAM_SORT,
        PARAM_LIMIT,
        PARAM_OFFSET,
        PARAM_SEARCH,
        PARAM_WITH_COUNT,
        PARAM_WITH_MORE,
        PARAM_WITH_NEXT,
        PARAM_AFTER,
    }
)

SORT_EXPECTED = "sort=<field>:asc|desc"
SORT_REPEATED_EXPECTED = "each field at most once"
PAGINATION_EXPECTED = "a non-negative integer (0 or more)"
AFTER_EXPECTED = "a marker from this list's `next`, sent with the same sort"
MARKER_LIMIT_EXPECTED = "an integer of 1 or more when paging with withNext or after"

ERROR_FILTER_FIELD = "invalid_filter_field"
ERROR_FILTER_OP = "invalid_filter_op"
ERROR_FILTER_VALUE = "invalid_filter_value"
ERROR_SORT = "invalid_sort"
ERROR_SORT_TOO_MANY = "sort.too_many_keys"
ERROR_BARE_FIELD = "filter.bare_field"
ERROR_NESTING = "filter.nesting_too_deep"
ERROR_IN_TOO_LARGE = "filter.in_too_large"
ERROR_LEADING_WILDCARD = "filter.leading_wildcard_disallowed"
ERROR_PAGINATION = "pagination.invalid_value"
ERROR_AFTER_WITH_OFFSET = "pagination.after_with_offset"
ERROR_NO_IDENTITY = "pagination.no_identity"
ERROR_MARKER_UNSUPPORTED = "pagination.marker_unsupported"
ERROR_INVALID_ID = "invalid_id"


@dataclass(frozen=True)
class FilterRule:
    """What one filterable field accepts."""

    kind: str = KIND_STRING
    ops: tuple[str, ...] = ()
    format: str | None = None
    #: A timestamp that names an instant (not ``@localTime``): sent on as UTC.
    instant: bool = False
    integer: bool = False
    enum_values: tuple[str, ...] | None = None
    leading_wildcard: bool = False
    #: An int-backed enum's stored number by member symbol.
    stored: Mapping[str, int] | None = None


@dataclass(frozen=True)
class SortRule:
    default_order: str = ORDER_ASC
    text_sort_cases: tuple[str, ...] = ()


@dataclass(frozen=True)
class ListRules:
    """A route's allowlist. ``filters`` and ``sort`` are in field declaration order."""

    filters: Mapping[str, FilterRule] = dc_field(default_factory=dict)
    sort: Mapping[str, SortRule] = dc_field(default_factory=dict)
    #: Every field a bare ``?name=`` is refused for, filterable or not. No credential is in it.
    field_names: frozenset[str] = frozenset()
    #: The primary key fields a marker ends with.
    identity: tuple[str, ...] = ()
    #: The value rule of every field, filterable or not; a field without one is a string.
    values: Mapping[str, FilterRule] = dc_field(default_factory=dict)
    #: The route answers ``?format=``, so it is never a bare field.
    reserves_format: bool = False
    #: Model name per word the client names a renamed field by (``@jsonName``). The query handed
    #: to the repository names every field by its model name; *identity* is already in them.
    models: Mapping[str, str] = dc_field(default_factory=dict)
    #: Per word that names a different field in each subtype of a table, where to use it.
    elsewhere: Mapping[str, str] = dc_field(default_factory=dict)


def filter_rules(
    ops_by_field: Mapping[str, frozenset[str]], rules: Mapping[str, FilterRule]
) -> dict[str, FilterRule]:
    """The rules of the fields in *ops_by_field* (the generated allowlist), in its order,
    each with that allowlist's operators."""
    out: dict[str, FilterRule] = {}
    for name, ops in ops_by_field.items():
        ordered = tuple(op for op in OPERATORS if op in ops)
        ordered += tuple(sorted(ops.difference(OPERATORS)))
        out[name] = replace(rules.get(name, FilterRule()), ops=ordered)
    return out


@dataclass(frozen=True)
class FilterLeaf:
    field: str
    op: str
    value: Any
    #: The operand as sent (a list for ``in``): what a ``FilterPredicate`` carries.
    raw: Any = dc_field(default=None, compare=False)


@dataclass(frozen=True)
class FilterAnd:
    nodes: tuple[FilterNode, ...]


@dataclass(frozen=True)
class FilterOr:
    nodes: tuple[FilterNode, ...]


FilterNode = FilterLeaf | FilterAnd | FilterOr


@dataclass(frozen=True)
class ListSearch:
    term: str
    fields: tuple[str, ...]


@dataclass(frozen=True)
class ListSort:
    field: str
    order: Literal["asc", "desc"]
    text_case: Literal["insensitive", "sensitive"] | None = None


@dataclass(frozen=True)
class ListQuery:
    filter: FilterNode | None = None
    search: ListSearch | None = None
    #: The sort keys, most significant first.
    sort: tuple[ListSort, ...] = ()
    limit: int | None = None
    offset: int | None = None
    with_more: bool = False
    with_next: bool = False
    after: str | None = None
    #: Per int-backed enum field, the number the column stores for each member symbol.
    stored: Mapping[str, Mapping[str, int]] = dc_field(default_factory=dict)
    #: The client's word for each renamed field this query names, by model name.
    words: Mapping[str, str] = dc_field(default_factory=dict)


class ListQueryRefusal(ValueError):
    """A request the contract refuses; ``body`` is the 400 response."""

    def __init__(self, error: str, **details: Any) -> None:
        self.body: dict[str, Any] = {"error": error, **details}
        super().__init__(str(self.body))


class UnsupportedListQuery(ListQueryRefusal):
    """The query needs ``list_query`` / ``count_query`` on the repository."""

    def __init__(self, param: str) -> None:
        super().__init__(
            "filter.unsupported",
            param=param,
            message=f"This repository does not support {param}: give it list_query() and count_query() methods.",
        )


# ---------------------------------------------------------------------------
# Query-string grammar: bracket nesting as the `qs` library reads it.

_Value = str | list[str] | dict[str, Any]


def _is_index(key: str) -> bool:
    return (
        len(key) <= 10
        and key.isascii()
        and key.isdigit()
        and (key == "0" or key[0] != "0")
        and int(key) < 4294967295
    )


def _entries(node: dict[str, Any]) -> list[tuple[str, Any]]:
    """Array-index keys first, in numeric order; the rest in the order sent."""
    indexes = sorted((k for k in node if _is_index(k)), key=int)
    return [(k, node[k]) for k in (*indexes, *(k for k in node if not _is_index(k)))]


def _text(value: _Value) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return ",".join(value)
    return "[object Object]"


def _key_path(key: str) -> list[str]:
    open_at = key.find("[")
    if open_at <= 0:
        return [key]
    path = [key[:open_at]]
    i = open_at
    while i < len(key) and key[i] == "[":
        close = key.find("]", i + 1)
        if close < 0:
            break
        path.append(key[i + 1 : close])
        i = close + 1
    path[-1] += key[i:]
    return path


def _assign(node: dict[str, Any], path: list[str], value: str) -> None:
    for key in path[:-1]:
        child = node.get(key)
        if not isinstance(child, dict):
            child = node[key] = {}
        node = child
    key = path[-1]
    existing = node.get(key)
    if existing is None:
        node[key] = value
    elif isinstance(existing, str):
        node[key] = [existing, value]
    elif isinstance(existing, list):
        existing.append(value)


def _parse_query(raw: str) -> dict[str, Any]:
    root: dict[str, Any] = {}
    for pair in raw.removeprefix("?").split("&"):
        if not pair:
            continue
        key, _, value = pair.partition("=")
        path = _key_path(unquote(key.replace("+", " ")))
        if not path or not path[0]:
            continue
        _assign(root, path, unquote(value.replace("+", " ")))
    return root


# ---------------------------------------------------------------------------
# Value formats.

_CLOCK = r"(?:[01][0-9]|2[0-3]):[0-5][0-9](?::[0-5][0-9](?:\.[0-9]{1,9})?)?"
_DATE_RE = re.compile(r"([0-9]{4})-([0-9]{2})-([0-9]{2})")
_TIME_RE = re.compile(_CLOCK)
_TIMESTAMP_RE = re.compile(
    r"([0-9]{4}-[0-9]{2}-[0-9]{2})(?:[Tt ](" + _CLOCK + r")([Zz]|[+-](?:[01][0-9]|2[0-3]):?[0-5][0-9])?)?"
)
_UUID_RE = re.compile(r"[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}")
_DECIMAL_RE = re.compile(r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?")
_DURATION_RE = re.compile(
    r"[-+]?P(?!$)(?:([0-9]+)W)?(?:([0-9]+)D)?"
    r"(?:T(?=[0-9])(?:([0-9]+)H)?(?:([0-9]+)M)?(?:([0-9]+(?:\.[0-9]+)?)S)?)?"
)
_SPACE_FOR_PLUS_RE = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}[Tt ][0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]+)?)? [0-9]{2}(?::?[0-9]{2})?"
)
_INTEGER_TEXT_RE = re.compile(r"[+-]?[0-9]+")
_NUMBER_TEXT_RE = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?")

_EXPECTED = {
    FORMAT_DATE: "date (YYYY-MM-DD)",
    FORMAT_TIME: "time (HH:MM[:SS[.fff]])",
    FORMAT_TIMESTAMP: "timestamp (YYYY-MM-DD[THH:MM[:SS[.fff]]][Z|±HH:MM])",
    FORMAT_UUID: "uuid (8-4-4-4-12 hex)",
    FORMAT_DECIMAL: "decimal number (digits, optional fraction, optional exponent)",
    FORMAT_DURATION: "duration (ISO 8601, e.g. PT1H30M; no years or months)",
}
_ANY_TEMPORAL_EXPECTED = "date, time or timestamp (ISO 8601)"
_INTEGER_EXPECTED = "integer (a whole number)"
_PLUS_OFFSET_HINT = (
    'a "+" in a query string decodes to a space: URL-encode the offset\'s "+" as %2B, or use Z for UTC'
)


def _is_date(text: str) -> bool:
    m = _DATE_RE.fullmatch(text)
    if m is None:
        return False
    year, month, day = (int(g) for g in m.groups())
    return year >= 1 and 1 <= month <= 12 and 1 <= day <= calendar.monthrange(year, month)[1]


def _is_timestamp(text: str) -> bool:
    m = _TIMESTAMP_RE.fullmatch(text)
    return m is not None and _is_date(m.group(1))


def _is_duration(text: str) -> bool:
    m = _DURATION_RE.fullmatch(text)
    if m is None:
        return False
    weeks, days, hours, minutes, seconds = (float(g or 0) for g in m.groups())
    total = weeks * 7 + days + hours / 24 + minutes / 1440 + seconds / 86400
    return total <= _dt.timedelta.max.days


_FORMAT_CHECKS: Mapping[str, Callable[[str], bool]] = {
    FORMAT_DATE: _is_date,
    FORMAT_TIME: lambda s: _TIME_RE.fullmatch(s) is not None,
    FORMAT_TIMESTAMP: _is_timestamp,
    FORMAT_UUID: lambda s: _UUID_RE.fullmatch(s) is not None,
    FORMAT_DECIMAL: lambda s: _DECIMAL_RE.fullmatch(s) is not None,
    FORMAT_DURATION: _is_duration,
}


def _canonical_decimal(text: str) -> str:
    """Plain notation, no exponent, no trailing fraction zeros."""
    mantissa, _, exponent = text.lower().partition("e")
    sign = "-" if mantissa.startswith("-") else ""
    whole, _, fraction = mantissa.lstrip("-").partition(".")
    digits = whole + fraction
    point = len(whole) + max(-10_000, min(10_000, int(exponent or 0)))
    if point <= 0:
        digits, point = "0" * (1 - point) + digits, 1
    digits = digits.ljust(point, "0")
    head, tail = digits[:point].lstrip("0") or "0", digits[point:].rstrip("0")
    if head == "0" and not tail:
        return "0"
    return sign + head + ("." + tail if tail else "")


def _utc(text: str) -> str:
    """A valid timestamp as ``YYYY-MM-DDTHH:MM:SS[.fff]Z``; no zone means UTC."""
    m = _TIMESTAMP_RE.fullmatch(text)
    assert m is not None
    date, clock, zone = m.groups()
    clock = clock or "00:00"
    hms, _, fraction = clock.partition(".")
    parts = [int(p) for p in hms.split(":")]
    moment = _dt.datetime.combine(
        _dt.date.fromisoformat(date),
        _dt.time(parts[0], parts[1], parts[2] if len(parts) > 2 else 0),
    )
    if zone and zone not in ("Z", "z"):
        digits = zone[1:].replace(":", "")
        offset = _dt.timedelta(hours=int(digits[:2]), minutes=int(digits[2:]))
        try:
            moment = moment - offset if zone[0] == "+" else moment + offset
        except OverflowError:
            return text
    millis = fraction[:3].rstrip("0")
    return moment.isoformat() + (f".{millis}" if millis else "") + "Z"


def _is_zoned(text: str) -> bool:
    m = _TIMESTAMP_RE.fullmatch(text)
    return m is not None and m.group(3) is not None


# ---------------------------------------------------------------------------
# The parser.


def _invalid_value(name: str, op: str, expected: str, **extra: Any) -> ListQueryRefusal:
    return ListQueryRefusal(ERROR_FILTER_VALUE, field=name, op=op, expected=expected, **extra)


def _boolean(text: str, name: str, op: str) -> bool:
    if text in ("true", "1"):
        return True
    if text in ("false", "0"):
        return False
    raise _invalid_value(name, op, KIND_BOOLEAN)


def _number(text: str, rule: FilterRule, name: str, op: str) -> int | float:
    trimmed = text.strip()
    if rule.integer and len(trimmed) <= 40 and _INTEGER_TEXT_RE.fullmatch(trimmed):
        return int(trimmed)
    number = float(trimmed) if _NUMBER_TEXT_RE.fullmatch(trimmed) else math.nan
    if not math.isfinite(number):
        raise _invalid_value(name, op, KIND_NUMBER)
    if rule.integer:
        if not number.is_integer():
            raise _invalid_value(name, op, _INTEGER_EXPECTED)
        return int(number)
    return number


def _operand(text: str, rule: FilterRule, name: str, op: str) -> Any:
    members = rule.enum_values
    if members is not None and text not in members:
        raise _invalid_value(name, op, "one of: " + ", ".join(members), allowed=list(members))
    if rule.format is not None:
        if not _FORMAT_CHECKS[rule.format](text):
            if rule.format == FORMAT_TIMESTAMP and _SPACE_FOR_PLUS_RE.fullmatch(text):
                raise _invalid_value(name, op, _EXPECTED[rule.format], hint=_PLUS_OFFSET_HINT)
            raise _invalid_value(name, op, _EXPECTED[rule.format])
        if rule.format == FORMAT_DECIMAL:
            return _canonical_decimal(text)
        if rule.format == FORMAT_TIMESTAMP:
            return _utc(text) if rule.instant or _is_zoned(text) else text
        return text
    if rule.kind == KIND_DATETIME and not (
        _is_date(text) or _TIME_RE.fullmatch(text) or _is_timestamp(text)
    ):
        raise _invalid_value(name, op, _ANY_TEMPORAL_EXPECTED)
    if rule.kind == KIND_BOOLEAN:
        return _boolean(text, name, op)
    if rule.kind == KIND_NUMBER:
        return _number(text, rule, name, op)
    return text


def _leaf(name: str, rule: FilterRule, op: str, operand: str) -> FilterLeaf:
    if op not in rule.ops:
        raise ListQueryRefusal(ERROR_FILTER_OP, field=name, op=op, allowed=list(rule.ops))
    if op == "in":
        raw = [p.strip() for p in operand.split(",")]
        values = [_operand(p, rule, name, op) for p in raw]
        if len(values) > MAX_IN_LIST:
            raise ListQueryRefusal(ERROR_IN_TOO_LARGE, field=name, limit=MAX_IN_LIST)
        return FilterLeaf(name, op, values, raw)
    if op == "like":
        # Index 0 cannot be escaped, so startswith("%") refuses only an unescaped leading wildcard;
        # an escaped leading `\%` starts with `\` and passes through.
        if operand.startswith("%") and not rule.leading_wildcard:
            raise ListQueryRefusal(ERROR_LEADING_WILDCARD, field=name)
        return FilterLeaf(name, op, operand, operand)
    if op == "isNull":
        flag = _boolean(operand, name, op)
        return FilterLeaf(name, op, flag, flag)
    return FilterLeaf(name, op, _operand(operand, rule, name, op), operand)


def _unclear(word: str, rules: ListRules) -> dict[str, str]:
    """The ``message`` a refusal of *word* carries when it is a word of a subtype route."""
    return {"message": rules.elsewhere[word]} if word in rules.elsewhere else {}


def _to_models(node: FilterNode, models: Mapping[str, str]) -> FilterNode:
    """*node* with every field under its model name."""
    if isinstance(node, FilterLeaf):
        return replace(node, field=models.get(node.field, node.field))
    return replace(node, nodes=tuple(_to_models(c, models) for c in node.nodes))


def _node(node: dict[str, Any], rules: ListRules, depth: int) -> FilterNode | None:
    if depth > MAX_NESTING:
        raise ListQueryRefusal(ERROR_NESTING, limit=MAX_NESTING)
    parts: list[FilterNode] = []
    for key, value in _entries(node):
        if key in ("or", "and"):
            if not isinstance(value, dict):
                raise ListQueryRefusal(ERROR_FILTER_VALUE, field=key)
            subs: list[FilterNode] = []
            for _, branch in _entries(value):
                if not isinstance(branch, dict):
                    raise ListQueryRefusal(ERROR_FILTER_VALUE, field=key)
                sub = _node(branch, rules, depth + 1)
                if sub is not None:
                    subs.append(sub)
            if len(subs) == 1:
                parts.append(subs[0])
            elif subs:
                parts.append((FilterOr if key == "or" else FilterAnd)(tuple(subs)))
            continue
        rule = rules.filters.get(key)
        if rule is None:
            raise ListQueryRefusal(
                ERROR_FILTER_FIELD, field=key, allowed=list(rules.filters), **_unclear(key, rules)
            )
        if isinstance(value, dict):
            parts.extend(_leaf(key, rule, op, _text(operand)) for op, operand in _entries(value))
        else:
            parts.append(_leaf(key, rule, "eq", _text(value)))
    if len(parts) > 1:
        return FilterAnd(tuple(parts))
    return parts[0] if parts else None


def _reject_bare_fields(query: dict[str, Any], rules: ListRules) -> None:
    for key, value in _entries(query):
        if key in RESERVED_PARAMS or (key == PARAM_FORMAT and rules.reserves_format):
            continue
        if key in rules.filters:
            shown = value if isinstance(value, str) else "<value>"
            raise ListQueryRefusal(ERROR_BARE_FIELD, field=key, expected=f"filter[{key}][eq]={shown}")
        if key in rules.field_names:
            raise ListQueryRefusal(
                ERROR_BARE_FIELD,
                field=key,
                filterable=False,
                expected=f'a filterable field — "{key}" is not @filterable',
                allowed=list(rules.filters),
            )


def _page_bound(query: dict[str, Any], param: str) -> int | None:
    if param not in query:
        return None
    text = _text(query[param])
    if text.isascii() and text.isdigit() and len(text) <= 40 and int(text) <= MAX_SAFE_INTEGER:
        return int(text)
    raise ListQueryRefusal(ERROR_PAGINATION, param=param, value=text, expected=PAGINATION_EXPECTED)


def _sort_key(spec: str, rules: ListRules) -> ListSort:
    parts = spec.split(":")
    name = parts[0]
    refusal = ListQueryRefusal(
        ERROR_SORT, field=name, expected=SORT_EXPECTED, allowed=list(rules.sort), **_unclear(name, rules)
    )
    rule = rules.sort.get(name)
    if rule is None or len(parts) > 3:
        raise refusal
    order = (rule.default_order if len(parts) == 1 else parts[1]).lower()
    if order not in (ORDER_ASC, ORDER_DESC):
        raise refusal
    text_case: Literal["insensitive", "sensitive"] | None = None
    if len(parts) == 3:
        case_raw = parts[2]
        if case_raw not in TEXT_SORT_CASE_VALUES or case_raw not in rule.text_sort_cases:
            raise refusal
        text_case = "insensitive" if case_raw == TEXT_SORT_CASE_INSENSITIVE else "sensitive"
    return ListSort(name, "asc" if order == ORDER_ASC else "desc", text_case)


def _sorts(spec: str, rules: ListRules) -> tuple[ListSort, ...]:
    parts = spec.split(",")
    if len(parts) > MAX_SORT_KEYS:
        raise ListQueryRefusal(ERROR_SORT_TOO_MANY, limit=MAX_SORT_KEYS)
    keys: list[ListSort] = []
    seen: set[str] = set()
    for part in parts:
        key = _sort_key(part, rules)
        if key.field in seen:
            raise ListQueryRefusal(
                ERROR_SORT,
                field=key.field,
                expected=SORT_REPEATED_EXPECTED,
                allowed=list(rules.sort),
            )
        seen.add(key.field)
        keys.append(key)
    return tuple(keys)


def broken_marker_refusal(after: Any) -> ListQueryRefusal:
    """The refusal of an ``after`` that is not a marker of this list under this sort."""
    value = after if isinstance(after, str) else "<value>"
    return ListQueryRefusal(ERROR_PAGINATION, param="after", value=value, expected=AFTER_EXPECTED)


def no_identity_refusal(param: str) -> ListQueryRefusal:
    """The refusal of ``withNext`` or ``after`` on a list whose rows have no identity."""
    return ListQueryRefusal(ERROR_NO_IDENTITY, param=param)


def search_fields(rules: ListRules) -> tuple[str, ...]:
    """The fields ``?search`` matches: filterable text fields that take ``like``."""
    return tuple(
        name
        for name, rule in rules.filters.items()
        if rule.kind == KIND_STRING and rule.format is None and "like" in rule.ops
    )


def _is_truthy_flag(value: Any) -> bool:
    """``1`` or ``true`` (case-insensitive): the truthy query-param spelling."""
    return isinstance(value, str) and value.lower() in ("1", "true")


def parse_list_query(raw_query: str, rules: ListRules) -> ListQuery:
    """Parse a raw (still percent-encoded) query string. Refusals are raised in the contract's
    order: bare fields, ``limit``, ``offset``, the filter depth-first, ``sort``, ``search``,
    ``after``."""
    query = _parse_query(raw_query)
    _reject_bare_fields(query, rules)
    limit = _page_bound(query, PARAM_LIMIT)
    offset = _page_bound(query, PARAM_OFFSET)
    tree = query.get(PARAM_FILTER)
    node = _node(tree, rules, 0) if isinstance(tree, dict) else None
    spec = query.get(PARAM_SORT)
    sort = _sorts(spec, rules) if isinstance(spec, str) else ()
    search = None
    term = query.get(PARAM_SEARCH)
    if isinstance(term, str) and term:
        fields = search_fields(rules)
        if fields:
            search = ListSearch(term, fields)
    more, following = query.get(PARAM_WITH_MORE), query.get(PARAM_WITH_NEXT)
    with_more = _is_truthy_flag(more)
    with_next = _is_truthy_flag(following)
    has_after = PARAM_AFTER in query
    if (with_next or has_after) and limit == 0:
        raise ListQueryRefusal(
            ERROR_PAGINATION, param="limit", value="0", expected=MARKER_LIMIT_EXPECTED
        )
    after: str | None = None
    if has_after:
        if offset is not None:
            raise ListQueryRefusal(ERROR_AFTER_WITH_OFFSET)
        raw_after = query[PARAM_AFTER]
        if not isinstance(raw_after, str) or raw_after == "":
            raise broken_marker_refusal(raw_after)
        after = raw_after
    models = rules.models
    if models:
        # Refusals above name the client's words; from here on a field has its model name.
        node = None if node is None else _to_models(node, models)
        sort = tuple(replace(k, field=models.get(k.field, k.field)) for k in sort)
        if search is not None:
            search = replace(search, fields=tuple(models.get(f, f) for f in search.fields))
    values_by_field = {models.get(name, name): rule for name, rule in rules.values.items()}
    if after is not None and rules.identity:
        try:
            values = decode_marker(after, sort, rules.identity)
        except ListQueryRefusal:
            values = ()
        for key, value in zip(effective_sort(sort, rules.identity), values):
            if key.text_case is not None:
                if value is not None and not isinstance(value, str):
                    raise broken_marker_refusal(after)
                continue
            if not _marker_value_fits(value, values_by_field.get(key.field)):
                raise broken_marker_refusal(after)
    stored = {name: rule.stored for name, rule in values_by_field.items() if rule.stored}
    words = {model: word for word, model in models.items()}
    return ListQuery(node, search, sort, limit, offset, with_more, with_next, after, stored, words)


# ---------------------------------------------------------------------------
# Keyset markers and additive page envelope.


def effective_sort(sort: Sequence[ListSort], identity: Sequence[str]) -> tuple[ListSort, ...]:
    """The sort keys followed by any identity fields not already named, ascending."""
    keys = list(sort)
    if not identity:
        return tuple(keys)
    present = {k.field for k in keys}
    for name in identity:
        if name not in present:
            keys.append(ListSort(name, "asc"))
            present.add(name)
    return tuple(keys)


def _marker_value(value: Any) -> Any:
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, (_dt.datetime, _dt.date, _dt.time)):
        return value.isoformat()
    if isinstance(value, _uuid.UUID):
        return str(value)
    return str(value)


def _row_value(row: Any, name: str) -> Any:
    """The value of the field *name* (a model name) on a row the repository returned."""
    if isinstance(row, Mapping):
        return row.get(name)
    model_fields = getattr(type(row), "model_fields", None)
    # A name Python or Pydantic reserves is declared with a trailing underscore.
    if isinstance(model_fields, Mapping) and name not in model_fields and f"{name}_" in model_fields:
        name = f"{name}_"
    return getattr(row, name, None)


def _sort_sig(keys: Sequence[ListSort]) -> list[list[str]]:
    return [[k.field, k.order, k.text_case] if k.text_case is not None else [k.field, k.order] for k in keys]


def encode_marker(
    row: Any, sort: Sequence[ListSort], identity: Sequence[str]
) -> str:
    """Encode an opaque base64url marker for *row* under ``effective_sort(sort, identity)``."""
    keys = effective_sort(sort, identity)
    values = []
    for k in keys:
        values.append(_marker_value(_row_value(row, k.field)))
    payload = {
        "s": _sort_sig(keys),
        "v": values,
    }
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def decode_marker(
    token: str,
    sort: Sequence[ListSort],
    identity: Sequence[str],
    non_null_fields: frozenset[str] = frozenset(),
) -> tuple[Any, ...]:
    """Decode *token* and check it matches ``effective_sort(sort, identity)``; raises
    :class:`ListQueryRefusal` (``pagination.invalid_value``, ``param="after"``) on any mismatch."""
    keys = effective_sort(sort, identity)
    if not keys or not token:
        raise broken_marker_refusal(token)
    try:
        padded = token + "=" * (-len(token) % 4)
        raw = base64.urlsafe_b64decode(padded.encode("ascii"))
        parsed = json.loads(raw.decode("utf-8"))
    except Exception:
        raise broken_marker_refusal(token) from None
    if not isinstance(parsed, dict):
        raise broken_marker_refusal(token)
    expected_sig = _sort_sig(keys)
    if parsed.get("s") != expected_sig:
        raise broken_marker_refusal(token)
    values = parsed.get("v")
    if not isinstance(values, list) or len(values) != len(keys):
        raise broken_marker_refusal(token)
    id_set = set(identity)
    for k, val in zip(keys, values):
        if val is None and (k.field in id_set or k.field in non_null_fields):
            raise broken_marker_refusal(token)
        if isinstance(val, (list, dict)):
            raise broken_marker_refusal(token)
    return tuple(values)


def _marker_value_fits(value: Any, rule: FilterRule | None) -> bool:
    """Whether the database can compare *value* with the field *rule* describes."""
    if value is None:
        return True
    if rule is None:
        return isinstance(value, str)
    if rule.enum_values is not None:
        return value in rule.enum_values
    if rule.kind == KIND_BOOLEAN:
        return isinstance(value, bool)
    if isinstance(value, bool):
        return False
    try:
        if rule.format == FORMAT_DECIMAL or rule.kind == KIND_NUMBER:
            if rule.integer:
                return -(2**63) <= int(str(value)) < 2**63
            return Decimal(str(value)).is_finite()
        if not isinstance(value, str):
            return False
        if rule.format == FORMAT_UUID:
            _uuid.UUID(value)
        elif rule.format == FORMAT_DATE:
            _dt.date.fromisoformat(value)
        elif rule.format == FORMAT_TIME:
            _dt.time.fromisoformat(value)
        elif rule.format == FORMAT_TIMESTAMP:
            _dt.datetime.fromisoformat(value)
    except (ValueError, ArithmeticError):
        return False
    return True


def list_page_body(
    wire_rows: WireRows | WireBody,
    *,
    total: int | None = None,
    more: bool | None = None,
    has_next: bool = False,
    next_marker: str | None = None,
) -> Any:
    """The JSON body of a list response: the bare array when nothing was opted into, else
    ``{"rows": ..., "total"?: ..., "more"?: ..., "next"?: ...}``."""
    if total is None and more is None and not has_next:
        return wire_rows
    out: dict[str, Any] = {"rows": wire_rows}
    if total is not None:
        out["total"] = total
    if more is not None:
        out["more"] = more
    if has_next:
        out["next"] = next_marker
    return out


# ---------------------------------------------------------------------------
# Handing the query to a repository.


def _flat_and(node: FilterNode) -> list[FilterLeaf]:
    if isinstance(node, FilterLeaf):
        return [node]
    if isinstance(node, FilterAnd):
        return [leaf for child in node.nodes for leaf in _flat_and(child)]
    raise UnsupportedListQuery("filter[or]")


def simple_leaves(query: ListQuery) -> Sequence[FilterLeaf]:
    """The leaves of a query ``list()`` / ``count()`` can express (a flat AND, at most one sort
    key, no search); raises :class:`UnsupportedListQuery` for any other, so no condition is
    dropped."""
    if query.search is not None:
        raise UnsupportedListQuery("search")
    if len(query.sort) > 1:
        raise UnsupportedListQuery("sort")
    return [] if query.filter is None else _flat_and(query.filter)


#: The repository's old-style ``(sort, predicates)`` for a query.
LegacyArgs = Callable[[ListQuery], tuple[Any, list[Any]]]


def _filter_fields(node: FilterNode | None) -> Iterator[str]:
    if isinstance(node, FilterLeaf):
        yield node.field
    elif node is not None:
        for child in node.nodes:
            yield from _filter_fields(child)


def _unknown_field_refusal(exc: ValueError, query: ListQuery) -> ListQueryRefusal | None:
    """The contract's 400 refusal for an unknown filter/sort field ``ValueError`` from the
    runtime, when the client sent that name; ``None`` for a name only the server used."""
    kind = getattr(exc, "query_field_kind", None)
    field = getattr(exc, "query_field_name", None)
    if kind == "filter" and field in _filter_fields(query.filter):
        return ListQueryRefusal(ERROR_FILTER_FIELD, field=query.words.get(field, field))
    if kind == "sort" and any(s.field == field for s in query.sort):
        return ListQueryRefusal(ERROR_SORT, field=query.words.get(field, field))
    return None


def repository_rows(
    repo: object, query: ListQuery, limit: int, offset: int, legacy: LegacyArgs, *scope: Any
) -> Any:
    """``repo.list_query(*scope, query)`` when the repository has it, else the old
    ``repo.list(*scope, limit, offset, sort, predicates)``."""
    method = getattr(repo, "list_query", None)
    try:
        if method is not None:
            return method(*scope, replace(query, limit=limit, offset=offset))
        if query.with_next or query.after is not None:
            raise ListQueryRefusal(
                ERROR_MARKER_UNSUPPORTED,
                param="after" if query.after is not None else "withNext",
                message="This repository does not support paging from a marker: give it a list_query() method.",
            )
        if len(query.sort) > 1:
            raise ListQueryRefusal(ERROR_SORT, field=query.sort[0].field)
        sort, predicates = legacy(query)
        return getattr(repo, "list")(*scope, limit, offset, sort, predicates)
    except ValueError as exc:
        refusal = _unknown_field_refusal(exc, query)
        if refusal is not None:
            raise refusal from exc
        raise


def repository_count(repo: object, query: ListQuery, legacy: LegacyArgs, *scope: Any) -> Any:
    """``repo.count_query(*scope, query)`` when the repository has it, else
    ``repo.count(*scope, predicates)``."""
    method = getattr(repo, "count_query", None)
    try:
        if method is not None:
            return method(*scope, replace(query, after=None))
        # The sort does not change a count.
        _, predicates = legacy(replace(query, sort=(), after=None))
        return getattr(repo, "count")(*scope, predicates)
    except ValueError as exc:
        refusal = _unknown_field_refusal(exc, query)
        if refusal is not None:
            raise refusal from exc
        raise


# ---------------------------------------------------------------------------
# Path ids.

_CANONICAL_INTEGER_RE = re.compile(r"0|-?[1-9][0-9]{0,18}")


def parse_integer_id(text: str, bits: int = 64) -> int | None:
    """A path id an integer key of *bits* can hold, in its canonical spelling; else ``None``."""
    if _CANONICAL_INTEGER_RE.fullmatch(text) is None:
        return None
    value = int(text)
    return value if -(2 ** (bits - 1)) <= value < 2 ** (bits - 1) else None


def is_uuid_text(text: str) -> bool:
    return _UUID_RE.fullmatch(text) is not None
