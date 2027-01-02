"""Assertion engine for api-contract-conformance scenarios.

The vocabulary (``equals`` / ``length`` / ``ids`` / ``names`` / ``row`` /
``unset`` / ``hasId`` / ``envelope`` / ``error`` / ``field`` / ``empty``) is the cross-port contract —
every per-port runner must implement these keys identically. See
``fixtures/api-contract-conformance/README.md``.

``body`` here is the parsed JSON response (dict / list / scalar / None).
Mirrors ``ApiContractAssertions.java`` and ``ApiContractAssertions.kt``.
"""
from __future__ import annotations

import json
from collections.abc import Mapping
from decimal import Decimal
from typing import Any


def assert_response(
    scenario_name: str,
    request_id: str,
    expect_status: int,
    expect_body: dict[str, Any] | None,
    status: int,
    body: Any,
    *,
    raw_text: str | None = None,
    headers: Mapping[str, str] | None = None,
    expect_headers: Mapping[str, str | None] | None = None,
) -> None:
    """Walk the expect-body vocabulary against an actual response."""
    if status != expect_status:
        raise AssertionError(
            f"{scenario_name} / {request_id}: expected status {expect_status}, "
            f"got {status}; body: {body!r}"
        )
    if expect_headers:
        actual_headers = {k.lower(): v for k, v in (headers or {}).items()}
        for name, want_val in expect_headers.items():
            got_val = actual_headers.get(name.lower())
            if got_val != want_val:
                raise AssertionError(
                    f"{scenario_name} / {request_id}: expected header {name}={want_val!r}, got {got_val!r}"
                )
    if expect_body is None:
        return

    if "text" in expect_body:
        want_text = expect_body["text"]
        actual_text = raw_text if raw_text is not None else (body if isinstance(body, str) else None)
        if actual_text != want_text:
            raise AssertionError(
                f"{scenario_name} / {request_id}: text mismatch\n"
                f"  expected: {want_text!r}\n"
                f"  actual:   {actual_text!r}"
            )
        return

    if expect_body.get("empty") is True:
        if not _is_empty(body):
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected empty body, got: {body!r}"
            )
        return

    if "equals" in expect_body:
        want = expect_body["equals"]
        if not _structural_equals(body, want):
            raise AssertionError(
                f"{scenario_name} / {request_id}: body mismatch\n"
                f"  expected: {want!r}\n"
                f"  actual:   {body!r}"
            )
        return

    if expect_body.get("envelope") is True:
        if not isinstance(body, dict):
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected envelope {{rows, ...}}, got: {body!r}"
            )
        rows = body.get("rows")
        if not isinstance(rows, list):
            raise AssertionError(
                f"{scenario_name} / {request_id}: envelope.rows missing or not a list; got: {body!r}"
            )
        want_len = expect_body.get("rowsLength")
        if isinstance(want_len, int) and len(rows) != want_len:
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected rows.length={want_len}, got {len(rows)}"
            )
        if "rowsIds" in expect_body:
            want_ids = expect_body["rowsIds"]
            actual_ids = [r.get("id") if isinstance(r, dict) else None for r in rows]
            if actual_ids != want_ids:
                raise AssertionError(
                    f"{scenario_name} / {request_id}: expected rowsIds={want_ids}, got {actual_ids}"
                )
        if "total" in expect_body:
            total = body.get("total")
            if not isinstance(total, (int, float)) or isinstance(total, bool):
                raise AssertionError(
                    f"{scenario_name} / {request_id}: envelope.total missing or not a number; got: {body!r}"
                )
            want_total = expect_body["total"]
            if int(total) != want_total:
                raise AssertionError(
                    f"{scenario_name} / {request_id}: expected total={want_total}, got {int(total)}"
                )
        if "more" in expect_body:
            more = body.get("more")
            if not isinstance(more, bool) or more != expect_body["more"]:
                raise AssertionError(
                    f"{scenario_name} / {request_id}: expected more={expect_body['more']!r}, got {more!r}"
                )
        if expect_body.get("nextIsString") is True:
            nxt = body.get("next")
            if not isinstance(nxt, str) or not nxt:
                raise AssertionError(
                    f"{scenario_name} / {request_id}: expected non-empty string next, got {nxt!r}"
                )
        if expect_body.get("nextIsNull") is True:
            if "next" not in body or body["next"] is not None:
                raise AssertionError(
                    f"{scenario_name} / {request_id}: expected next=null, got {body!r}"
                )
        if "absent" in expect_body:
            present = [k for k in expect_body["absent"] if k in body]
            if present:
                raise AssertionError(
                    f"{scenario_name} / {request_id}: expected no {present!r} in envelope, got: {body!r}"
                )
        if "rowsAbsent" in expect_body:
            keys = expect_body["rowsAbsent"]
            for i, row in enumerate(rows):
                if not isinstance(row, dict):
                    raise AssertionError(
                        f"{scenario_name} / {request_id}: expected object at rows[{i}] for rowsAbsent, got: {row!r}"
                    )
                present = [k for k in keys if k in row]
                if present:
                    raise AssertionError(
                        f"{scenario_name} / {request_id}: expected no {present!r} in rows[{i}], got: {row!r}"
                    )
        return

    if "error" in expect_body:
        want_err = expect_body["error"]
        actual_err = body.get("error") if isinstance(body, dict) else None
        if actual_err != want_err:
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected error=\"{want_err}\", got: {body!r}"
            )
        # `field` rides INSIDE this branch, not beside it: the branch returns, so a
        # scenario declaring both would have its `field` silently skipped — the same
        # un-gateable shape F20 closed one layer down.
        if "field" in expect_body:
            want_field = expect_body["field"]
            actual_field = body.get("field") if isinstance(body, dict) else None
            if actual_field != want_field:
                raise AssertionError(
                    f"{scenario_name} / {request_id}: expected field=\"{want_field}\", got: {body!r}"
                )
        if "limit" in expect_body:
            want_lim = expect_body["limit"]
            actual_lim = body.get("limit") if isinstance(body, dict) else None
            if actual_lim != want_lim:
                raise AssertionError(
                    f"{scenario_name} / {request_id}: expected limit={want_lim!r}, got: {body!r}"
                )
        if "param" in expect_body:
            want_param = expect_body["param"]
            actual_param = body.get("param") if isinstance(body, dict) else None
            if actual_param != want_param:
                raise AssertionError(
                    f"{scenario_name} / {request_id}: expected param={want_param!r}, got: {body!r}"
                )
        # `issues` rides INSIDE this branch too, for the same reason as `field`.
        if "issues" in expect_body:
            _assert_issues(scenario_name, request_id, body, expect_body["issues"])
        return

    if "length" in expect_body:
        want_len = expect_body["length"]
        if not isinstance(body, list):
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected array, got: {body!r}"
            )
        if len(body) != want_len:
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected length={want_len}, got {len(body)}"
            )

    if "ids" in expect_body:
        want_ids = expect_body["ids"]
        if not isinstance(body, list):
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected array, got: {body!r}"
            )
        actual_ids = [row.get("id") if isinstance(row, dict) else None for row in body]
        if actual_ids != want_ids:
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected ids {want_ids}, got {actual_ids}"
            )

    if "names" in expect_body:
        want_names = expect_body["names"]
        if not isinstance(body, list):
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected array, got: {body!r}"
            )
        actual_names = [row.get("name") if isinstance(row, dict) else None for row in body]
        if actual_names != want_names:
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected names {want_names}, got {actual_names}"
            )

    if "namesUnordered" in expect_body:
        # FR-018 M:N: related-row order through a junction is not contractual;
        # compare the multiset of `name` fields (order-insensitive).
        want_names = expect_body["namesUnordered"]
        if not isinstance(body, list):
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected array, got: {body!r}"
            )
        actual_names = [row.get("name") if isinstance(row, dict) else None for row in body]
        if sorted(actual_names, key=lambda v: (v is None, v)) != sorted(
            want_names, key=lambda v: (v is None, v)
        ):
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected names (unordered) "
                f"{want_names}, got {actual_names}"
            )

    if "row" in expect_body:
        want_row = expect_body["row"]
        if not isinstance(body, dict):
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected object, got: {body!r}"
            )
        for k, v in want_row.items():
            actual = body.get(k)
            if not _structural_equals(actual, v):
                raise AssertionError(
                    f"{scenario_name} / {request_id}: expected row.{k}={v!r}, got {actual!r}"
                )

    if "fieldsEqual" in expect_body:
        # #203 / ADR-0045: all listed RESPONSE fields must equal EACH OTHER
        # (never a literal) — e.g. a freshly-created row's @autoSet onCreate ==
        # onUpdate (both stamped from one instant). Format-agnostic.
        want_fields = expect_body["fieldsEqual"]
        if not isinstance(body, dict):
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected object, got: {body!r}"
            )
        values = [(f, body.get(f)) for f in want_fields]
        if values:
            _first_name, first_value = values[0]
            for name, value in values[1:]:
                if not _structural_equals(first_value, value):
                    raise AssertionError(
                        f"{scenario_name} / {request_id}: expected fields "
                        f"{want_fields} to be equal, but {values[0][0]}={first_value!r} "
                        f"!= {name}={value!r}"
                    )

    if "fieldsNotEqual" in expect_body:
        # #203 / ADR-0045: the two listed RESPONSE fields must DIFFER from each
        # other (never a literal) — e.g. after a PATCH, @autoSet onUpdate has been
        # bumped to now() while onCreate is preserved, so they diverge.
        want_fields = expect_body["fieldsNotEqual"]
        if not isinstance(body, dict):
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected object, got: {body!r}"
            )
        if len(want_fields) != 2:
            raise AssertionError(
                f"{scenario_name} / {request_id}: fieldsNotEqual expects exactly "
                f"two field names, got {want_fields!r}"
            )
        a_name, b_name = want_fields[0], want_fields[1]
        a_value, b_value = body.get(a_name), body.get(b_name)
        if _structural_equals(a_value, b_value):
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected {a_name} != {b_name}, "
                f"but both = {a_value!r}"
            )

    if "absent" in expect_body:
        # The listed keys must not be on the object (or any object in a list) at all (not even as
        # null): a key the client may not set or read never comes back.
        keys = expect_body["absent"]
        if isinstance(body, list):
            for i, row in enumerate(body):
                if not isinstance(row, dict):
                    raise AssertionError(
                        f"{scenario_name} / {request_id}: expected object at [{i}] for absent, got: {row!r}"
                    )
                present = [k for k in keys if k in row]
                if present:
                    raise AssertionError(
                        f"{scenario_name} / {request_id}: expected no {present!r} in row [{i}], got: {row!r}"
                    )
        elif isinstance(body, dict):
            present = [k for k in keys if k in body]
            if present:
                raise AssertionError(
                    f"{scenario_name} / {request_id}: expected no {present!r} in body, got: {body!r}"
                )
        else:
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected object or array for absent, got: {body!r}"
            )

    if "unset" in expect_body:
        # Each listed key is missing or null: a value the client may not set never reached
        # storage. (Missing-or-null: ports differ on echoing an unset column as null.)
        if not isinstance(body, dict):
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected object for unset, got: {body!r}"
            )
        stored = [k for k in expect_body["unset"] if body.get(k) is not None]
        if stored:
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected {stored!r} unset, got: {body!r}"
            )

    if expect_body.get("hasId") is True:
        if not isinstance(body, dict):
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected object, got: {body!r}"
            )
        ident = body.get("id")
        if not isinstance(ident, (int, float)) or isinstance(ident, bool):
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected numeric id in body, got: {body!r}"
            )


def parse_body(text: str) -> Any:
    """A response body as JSON, every non-integer number as an exact `Decimal`."""
    return json.loads(text, parse_float=Decimal)


def _is_number(v: Any) -> bool:
    return isinstance(v, (int, float, Decimal)) and not isinstance(v, bool)


def _exact(v: Any) -> Decimal:
    return Decimal(repr(v)) if isinstance(v, float) else Decimal(v)


def _structural_equals(a: Any, b: Any) -> bool:
    """Recursively compare; numbers exactly."""
    if a is b:
        return True
    if a is None or b is None:
        return a is None and b is None
    # Numbers compare EXACTLY (ADR-0019 Amendment 1): a body is parsed with
    # `parse_float=Decimal` (see `parse_body`), and a float from a scenario file is read as
    # the decimal it was written as. Truncating to int would pass `0.4` against `0.9`.
    if _is_number(a) and _is_number(b):
        return _exact(a) == _exact(b)
    if isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            return False
        return all(_structural_equals(x, y) for x, y in zip(a, b))
    if isinstance(a, dict) and isinstance(b, dict):
        if set(a.keys()) != set(b.keys()):
            return False
        return all(_structural_equals(a[k], b[k]) for k in a)
    return a == b


def _is_empty(body: Any) -> bool:
    if body is None:
        return True
    if isinstance(body, (str, list, dict)):
        return len(body) == 0
    return False


def _assert_issues(scenario_name: str, request_id: str, body: Any, expected: list[dict[str, Any]]) -> None:
    """The validation envelope lists its issues: ``issues`` is a list, every issue carries a
    string ``code``, a list ``path`` and a string ``message``, and each expected
    ``{path, code}`` is among them (``path`` deep-equal, ``code`` equal)."""
    issues = body.get("issues") if isinstance(body, dict) else None
    if not isinstance(issues, list):
        raise AssertionError(
            f"{scenario_name} / {request_id}: expected an issues array, got: {body!r}"
        )
    for issue in issues:
        if not (
            isinstance(issue, dict)
            and isinstance(issue.get("code"), str)
            and isinstance(issue.get("path"), list)
            and isinstance(issue.get("message"), str)
        ):
            raise AssertionError(
                f"{scenario_name} / {request_id}: an issue lacks code, path or message: {issue!r}"
            )
    for want in expected:
        if not any(i["code"] == want["code"] and i["path"] == want["path"] for i in issues):
            raise AssertionError(
                f"{scenario_name} / {request_id}: expected an issue {want!r}, got: {issues!r}"
            )
