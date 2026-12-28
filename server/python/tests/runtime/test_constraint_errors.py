"""``constraint_errors`` — the Python half of the cross-port constraint mapping.

Ported from ``runtime-ts``'s ``constraint-errors.ts``, C#'s ``ConstraintErrors`` and Java's
``ConstraintErrors``, so these cases mirror theirs arm for arm rather than testing a fourth
design.
"""

from __future__ import annotations

import sqlite3
import traceback
from types import SimpleNamespace

from metaobjects.codegen.runtime.constraint_errors import (
    RedactedDatabaseError,
    classify_constraint_error,
    redacted_database_error,
)


class DatabaseError(Exception):
    """PEP 249 DB-API ``DatabaseError`` base for driver-shaped test doubles."""


class _DriverError(DatabaseError):
    """A DBAPI-shaped error: message plus the SQLSTATE attribute drivers populate."""

    def __init__(self, message: str, sqlstate: str | None = None) -> None:
        super().__init__(message)
        self.sqlstate = sqlstate


def test_foreign_key_violation_is_409() -> None:
    failure = classify_constraint_error(
        _DriverError('insert on table "leg" violates foreign key constraint', "23503")
    )
    assert failure is not None
    assert failure.constraint == "foreign_key"
    # A dangling reference conflicts with EXISTING state.
    assert failure.status == 409
    assert failure.error == "constraint_violation"
    assert failure.body() == {"error": "constraint_violation", "constraint": "foreign_key"}


def test_unique_violation_is_409() -> None:
    failure = classify_constraint_error(
        _DriverError("duplicate key value violates unique constraint", "23505")
    )
    assert failure is not None
    assert failure.constraint == "unique"
    assert failure.status == 409


def test_check_and_not_null_are_400() -> None:
    """A value the request itself got wrong, not a conflict with existing state."""
    check = classify_constraint_error(_DriverError("violates check constraint", "23514"))
    assert check is not None and check.constraint == "check" and check.status == 400

    not_null = classify_constraint_error(
        _DriverError("null value in column violates not-null constraint", "23502")
    )
    assert not_null is not None and not_null.constraint == "not_null" and not_null.status == 400


def test_reads_through_a_wrapper_rather_than_the_top_level() -> None:
    """The defect the chain walk exists for.

    A persistence layer's wrapper names no constraint in its own text, so a top-level-only
    read classifies NOTHING and every violation falls to a bare 500 — exactly how the
    TypeScript version first behaved under Drizzle's wrapper.
    """
    driver = _DriverError("violates foreign key constraint", "23503")
    try:
        raise driver
    except _DriverError as exc:
        wrapper = RuntimeError("statement failed")
        wrapper.__cause__ = exc

    assert classify_constraint_error(RuntimeError("statement failed")) is None
    assert classify_constraint_error(wrapper) is not None


def test_reads_the_sqlalchemy_orig_attribute() -> None:
    """SQLAlchemy hands the DBAPI exception on ``.orig`` rather than ``__cause__``."""

    class IntegrityError(Exception):
        def __init__(self, orig: Exception) -> None:
            super().__init__("(psycopg.errors.UniqueViolation) …")
            self.orig = orig

    failure = classify_constraint_error(
        IntegrityError(_DriverError("duplicate key value", "23505"))
    )
    assert failure is not None
    assert failure.constraint == "unique"


def test_falls_back_to_message_text_when_the_driver_gives_no_code() -> None:
    failure = classify_constraint_error(
        _DriverError("UNIQUE constraint failed: shipment.reference")
    )
    assert failure is not None
    assert failure.constraint == "unique"


def test_returns_none_for_anything_that_is_not_a_constraint_violation() -> None:
    """``None`` means RE-RAISE: the operator keeps the diagnostic, the client gets none of it."""
    assert classify_constraint_error(RuntimeError("connection refused")) is None
    assert classify_constraint_error(ValueError("pool exhausted")) is None
    assert classify_constraint_error(None) is None


def test_tolerates_a_self_referential_chain() -> None:
    """A cause cycle is legal and must not spin."""
    a = RuntimeError("a")
    b = RuntimeError("b")
    a.__cause__ = b
    b.__cause__ = a
    assert classify_constraint_error(a) is None


class _DiagError(sqlite3.DatabaseError):
    """psycopg-shaped: ``pgerror`` is the whole message, and ``diag`` names the schema object."""

    def __init__(self) -> None:
        super().__init__("value too long\nDETAIL:  Failing row contains (1, HUNTER2).")
        self.sqlstate = None
        self.pgcode = "22001"
        self.pgerror = str(self)
        self.diag = SimpleNamespace(constraint_name=None, table_name="accounts", column_name="pin_hash")


def _wrapped(inner: Exception) -> RuntimeError:
    try:
        try:
            raise inner
        except Exception as cause:
            raise RuntimeError("could not write ('HUNTER2',)") from cause
    except RuntimeError as exc:
        return exc


def test_a_database_error_is_redacted_to_what_an_operator_needs() -> None:
    exc = _wrapped(_DiagError())
    redacted = redacted_database_error("Account", exc)
    assert isinstance(redacted, RedactedDatabaseError)
    assert str(redacted) == (
        "Account write failed: RuntimeError; _DiagError (code 22001); table accounts; column pin_hash. "
        "The driver's text is left out: it can carry a secret."
    )
    assert redacted.__traceback__ is exc.__traceback__
    assert redacted.__cause__ is None and redacted.__context__ is None


def test_a_logged_redacted_error_prints_no_value() -> None:
    try:
        try:
            raise _wrapped(_DiagError())
        except Exception as exc:
            redacted = redacted_database_error("Account", exc)
            assert redacted is not None
            raise redacted from None
    except RedactedDatabaseError as logged:
        text, message = "".join(traceback.format_exception(logged)), str(logged)
    assert "Account write failed" in text
    assert "in _wrapped" in text  # the original stack is kept
    # This file's own source lines are in the traceback, so the value is looked for in the message.
    assert "Failing row contains" not in message and "HUNTER2" not in message
    assert "_DiagError: value too long" not in text


def test_an_application_error_is_not_redacted() -> None:
    assert redacted_database_error("Account", ValueError("the plan is full")) is None
    assert redacted_database_error("Account", _wrapped(KeyError("x"))) is None


def test_a_real_sqlite_error_is_recognised() -> None:
    with sqlite3.connect(":memory:") as db:
        try:
            db.execute("insert into missing values ('HUNTER2')")
        except sqlite3.Error as exc:
            redacted = redacted_database_error("Account", exc)
    assert redacted is not None and "OperationalError" in str(redacted)


def test_written_values_carrying_code_and_words_are_not_classified() -> None:
    """A too-long error wrapped with bound values holding 23505 and 'unique constraint' stays None."""

    class _StatementError(Exception):
        def __init__(self, orig: Exception) -> None:
            super().__init__(
                "(psycopg.errors.StringDataRightTruncation) value too long\n"
                "[SQL: INSERT INTO items (id, title) VALUES (%(id)s, %(title)s)]\n"
                "[parameters: {'id': '23505', 'title': 'unique constraint'}]"
            )
            self.orig = orig
            self.statement = "INSERT INTO items (id, title) VALUES (%(id)s, %(title)s)"
            self.params = {"id": "23505", "title": "unique constraint"}

    pg_too_long = _DriverError("value too long for type character varying(10)", "22001")
    assert classify_constraint_error(_StatementError(pg_too_long)) is None

    # psycopg2 puts the DETAIL line (including row values) in pgerror, never a code.
    pg2_too_long = _DriverError("value too long")
    pg2_too_long.pgcode = "22001"  # type: ignore[attr-defined]
    pg2_too_long.pgerror = "ERROR: value too long\nDETAIL: Failing row contains (23505, unique constraint)."  # type: ignore[attr-defined]
    assert classify_constraint_error(pg2_too_long) is None


def test_mysql_codes_and_numbers_classify_without_reading_values() -> None:
    class _PyMySqlError(DatabaseError):
        pass

    class _MysqlConnectorError(DatabaseError):
        def __init__(self, message: str, errno: int, sqlstate: str = "23000") -> None:
            super().__init__(message)
            self.errno = errno
            self.sqlstate = sqlstate

    # Duplicate entry quoting 'FOREIGN KEY' must decide by code -> unique (409), not foreign_key.
    dup = _PyMySqlError(1062, "Duplicate entry 'FOREIGN KEY constraint failed' for key 'items.title'")
    f_dup = classify_constraint_error(dup)
    assert f_dup is not None and f_dup.status == 409 and f_dup.constraint == "unique"

    for errno, expected_status, expected_kind in [
        (1452, 409, "foreign_key"),
        (1451, 409, "foreign_key"),
        (1216, 409, "foreign_key"),
        (1217, 409, "foreign_key"),
        (1062, 409, "unique"),
        (3819, 400, "check"),
        (1048, 400, "not_null"),
    ]:
        f = classify_constraint_error(_MysqlConnectorError("db error", errno, "HY000" if errno == 3819 else "23000"))
        assert f is not None and f.status == expected_status and f.constraint == expected_kind

    # Data too long (1406) whose message/wrapper holds 23505 and 'unique constraint' is NOT a constraint violation.
    too_long = _PyMySqlError(1406, "Data too long for column 'title' with value '23505 unique constraint'")
    assert classify_constraint_error(too_long) is None


def test_real_sqlite3_classifies_all_four_kinds_and_ignores_unrelated_values() -> None:
    with sqlite3.connect(":memory:") as db:
        db.execute("PRAGMA foreign_keys = ON")
        db.execute("CREATE TABLE p (id INTEGER PRIMARY KEY)")
        db.execute(
            "CREATE TABLE c ("
            "id INTEGER PRIMARY KEY, "
            "pid INTEGER REFERENCES p(id) ON DELETE RESTRICT, "
            "code TEXT UNIQUE NOT NULL, "
            "age INTEGER CHECK (age > 0))"
        )
        db.execute("INSERT INTO p VALUES (1)")
        db.execute("INSERT INTO c VALUES (1, 1, 'a', 10)")

        for sql, expected_status, expected_kind in [
            ("INSERT INTO c VALUES (2, 999, 'b', 10)", 409, "foreign_key"),
            ("DELETE FROM p WHERE id = 1", 409, "foreign_key"),
            ("INSERT INTO c VALUES (2, 1, 'a', 10)", 409, "unique"),
            ("INSERT INTO c VALUES (1, 1, 'b', 10)", 409, "unique"),
            ("INSERT INTO c VALUES (2, 1, 'b', -1)", 400, "check"),
            ("INSERT INTO c VALUES (2, 1, NULL, 10)", 400, "not_null"),
        ]:
            try:
                db.execute(sql)
                raise AssertionError(f"expected IntegrityError for {sql}")
            except sqlite3.IntegrityError as exc:
                failure = classify_constraint_error(exc)
            assert failure is not None, sql
            assert failure.status == expected_status and failure.constraint == expected_kind, sql

        # A trigger failure carrying 23505 and 'unique constraint' in the message must stay None.
        db.execute(
            "CREATE TRIGGER reject_title BEFORE INSERT ON c "
            "WHEN NEW.code = 'unique constraint' "
            "BEGIN SELECT RAISE(ABORT, 'too long: id=23505 title=unique constraint'); END"
        )
        try:
            db.execute("INSERT INTO c VALUES (23505, 1, 'unique constraint', 10)")
            raise AssertionError("expected trigger abort")
        except sqlite3.IntegrityError as exc:
            assert classify_constraint_error(exc) is None


def test_non_database_exceptions_carrying_numbers_or_sqlite_text_are_not_classified() -> None:
    """KeyError(1062) or ValueError(787) holds an ordinary value, never a database errno."""
    assert classify_constraint_error(KeyError(1062)) is None
    assert classify_constraint_error(ValueError(787)) is None
    assert classify_constraint_error(ValueError("UNIQUE constraint failed: items.title")) is None

    try:
        try:
            raise KeyError(1062)
        except KeyError as cause:
            raise RuntimeError("lookup failed") from cause
    except RuntimeError as wrapped:
        assert classify_constraint_error(wrapped) is None


def test_pg8000_dict_sqlstate_and_postgres_23001_and_sqlite_1811() -> None:
    # pg8000 carries PostgreSQL error fields in args[0] dict, with SQLSTATE at key "C".
    dup = DatabaseError(
        {
            "S": "ERROR",
            "C": "23505",
            "M": "duplicate key value violates unique constraint",
            "D": "Key (title)=(FOREIGN KEY constraint failed) already exists.",
        }
    )
    f_dup = classify_constraint_error(dup)
    assert f_dup is not None and f_dup.status == 409 and f_dup.constraint == "unique"

    # Postgres 23001 (restrict_violation) maps to foreign_key (409), via sqlstate or pg8000 dict.
    for err in [
        _DriverError("update or delete violates restrict constraint", "23001"),
        DatabaseError({"S": "ERROR", "C": "23001", "M": "restrict violation"}),
    ]:
        f_res = classify_constraint_error(err)
        assert f_res is not None and f_res.status == 409 and f_res.constraint == "foreign_key"

    # pg8000 non-constraint error whose M/D carry 23505 and 'unique constraint' stays None.
    too_long = DatabaseError(
        {
            "S": "ERROR",
            "C": "22001",
            "M": "value too long",
            "D": "Failing row contains (23505, unique constraint).",
        }
    )
    assert classify_constraint_error(too_long) is None
    # Non-DB-API exception carrying a dict with "C": "23505" stays None.
    assert classify_constraint_error(ValueError({"C": "23505"})) is None

    # SQLite 1811 (SQLITE_CONSTRAINT_TRIGGER): only exact "FOREIGN KEY constraint failed" is foreign_key.
    class _SqliteTriggerError(DatabaseError):
        def __init__(self, msg: str) -> None:
            super().__init__(msg)
            self.sqlite_errorcode = 1811
            self.sqlite_errorname = "SQLITE_CONSTRAINT_TRIGGER"

    f_restrict = classify_constraint_error(_SqliteTriggerError("FOREIGN KEY constraint failed"))
    assert f_restrict is not None and f_restrict.status == 409 and f_restrict.constraint == "foreign_key"
    assert classify_constraint_error(_SqliteTriggerError("UNIQUE constraint failed: fake")) is None
    assert classify_constraint_error(_SqliteTriggerError("too long: 23505 unique constraint")) is None
