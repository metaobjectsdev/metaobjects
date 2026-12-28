// ConstraintErrors — map a database constraint violation to a wire response.
//
// A generated CRUD route had no try/catch around its write, so a driver failure reached
// Spring's default handler and came back to the caller as a bare 500. Two problems, and
// the first is what a client actually sees:
//
//  1. WRONG STATUS. A client-supplied foreign key that does not exist, or a value that
//     duplicates an existing unique one, is a CLIENT error. The `identity.reference` and
//     `identity.secondary` that declare those constraints are the same metadata the route
//     already uses to reject bad enum members and missing required fields — it just never
//     translated the constraints the DATABASE enforces.
//  2. A 500 tells the caller nothing actionable, and Spring's default error body can
//     carry the exception message — which for a JDBC driver names the SQL and sometimes
//     the bound values. On a POST whose columns hold PII that is user data reflected back
//     out of generated code the adopter never wrote.
//
// This is the Java port of runtime-ts's `constraint-errors.ts` and of C#'s
// `MetaObjects.AspNetCore.ConstraintErrors`, and it deliberately keeps their algorithm
// rather than inventing a third: walk the exception chain, inspect each SQLException on
// its own, and decide by exact SQLSTATE or vendor error code first (Postgres SQLSTATE,
// MySQL vendor codes, SQLite extended codes), reading message text ONLY from a leaf
// SQLException whose code does not name the constraint kind (generic SQLite) and anchored
// to SQLite's fixed opening words. `docs/features/api-contract.md` states the `error`
// code vocabulary is not a hard cross-port invariant beyond `not_found` and the
// filter-parser codes, so there is exactly ONE code here — `constraint_violation`, with
// the offending KIND — matching the other ports rather than inventing a taxonomy they
// would then have to follow.
//
// WHY THE CHAIN AND NOT THE TOP LEVEL: Spring wraps every JDBC failure in a
// `DataAccessException` (`DataIntegrityViolationException` for this class of error) whose
// own message may carry SQL or bound values while naming no constraint, and the driver's
// `SQLException` sits underneath it. Each link is inspected on its own so wrapper text is
// never searched.
//
// WHY NO PROVIDER DEPENDENCY: this module must not reference Postgres, MySQL or any other
// driver — a consumer may be on any of them. `java.sql.SQLException#getSQLState()` and
// `getErrorCode()` are JDK API, not provider API, so Postgres SQLSTATEs, MySQL vendor
// numbers and SQLite extended codes are matched by exact equality without referencing any
// provider. Only when a leaf `SQLException` has no SQLSTATE and a generic SQLite error
// code (0 or 19) is its message checked, and only at its fixed opening prefix.

package com.metaobjects.generator.spring.runtime;

import java.sql.SQLException;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Recognises a database constraint violation in an exception chain, for generated CRUD
 * route handlers. Driver-agnostic by construction — see the file header.
 */
public final class ConstraintErrors {

    private ConstraintErrors() {}

    /** The constraint kinds worth telling a client apart. */
    public enum Kind {
        /** A referenced row does not exist (SQLSTATE 23503). */
        FOREIGN_KEY("foreign_key"),
        /** A value duplicates an existing one (SQLSTATE 23505). */
        UNIQUE("unique"),
        /** A CHECK constraint rejected the value (SQLSTATE 23514). */
        CHECK("check"),
        /** A NOT NULL column got null (SQLSTATE 23502). */
        NOT_NULL("not_null");

        private final String wire;

        Kind(String wire) { this.wire = wire; }

        /** The cross-port snake_case spelling carried in the {@code constraint} body field. */
        public String wire() { return wire; }
    }

    /**
     * A recognised constraint violation, as status plus the two body fields. Never carries
     * SQL, parameters or driver text.
     *
     * @param status HTTP status for this failure
     * @param kind   which constraint the database enforced
     */
    public record Failure(int status, Kind kind) {
        /** The single {@code error} code — see the file header for why there is only one. */
        public String error() { return "constraint_violation"; }

        /** The {@code constraint} body field. */
        public String constraint() { return kind.wire(); }
    }

    /**
     * The failure this throwable represents, or {@code null} when it is not a constraint
     * violation — in which case the caller must rethrow, so the operator keeps the
     * diagnostic and the client gets a plain 500 with none of it. A route over a table that
     * holds a credential rethrows {@link #withoutValues} instead.
     *
     * @param error the throwable caught around a write
     * @return the classified failure, or {@code null}
     */
    public static Failure classify(Throwable error) {
        Kind kind = findKind(error);
        if (kind == null) return null;

        // 409 for referential/uniqueness conflicts with EXISTING state; 400 for a value the
        // request itself got wrong. Both are client errors — neither is a 500.
        int status = (kind == Kind.FOREIGN_KEY || kind == Kind.UNIQUE) ? 409 : 400;
        return new Failure(status, kind);
    }

    /**
     * The exception a write route over a table that holds a credential throws in place of a
     * database error it does not recognise. The framework logs what a handler throws, and a
     * driver's text can carry the row (Postgres adds a {@code Detail:} line with it), so the
     * replacement names the entity, each exception's class, its SQLSTATE and its vendor code,
     * and keeps the original stack trace, with no driver text and no cause.
     *
     * @param subject the entity whose table was written
     * @param error   the exception caught around the write
     * @return {@code error} itself when no {@link SQLException} is in its cause chain (the
     *         application's own exception is its own to word), else the replacement
     */
    public static RuntimeException withoutValues(String subject, RuntimeException error) {
        StringBuilder kinds = new StringBuilder();
        boolean database = false;
        Throwable cur = error;
        for (int depth = 0; depth < 8 && cur != null; depth++) {
            if (depth > 0) kinds.append("; ");
            kinds.append(cur.getClass().getName());
            if (cur instanceof SQLException sql) {
                database = true;
                kinds.append(" (SQLSTATE ").append(sql.getSQLState())
                    .append(", code ").append(sql.getErrorCode()).append(')');
            }
            Throwable cause = cur.getCause();
            if (cause == cur) break;
            cur = cause;
        }
        if (!database) return error;
        RuntimeException redacted = new IllegalStateException(subject + " write failed: " + kinds
            + ". The driver's text is left out: it can carry a secret.");
        redacted.setStackTrace(error.getStackTrace());
        return redacted;
    }

    /**
     * Fixed opening words written by SQLite / {@code sqlite-jdbc} when a generic error code
     * (0 or 19) is reported without a SQLSTATE. Anchored to the start so written values quoted
     * later can never match.
     */
    private static final Pattern SQLITE_MESSAGE_PREFIX = Pattern.compile(
        "^(?:\\[SQLITE_CONSTRAINT_(FOREIGNKEY|UNIQUE|PRIMARYKEY|CHECK|NOTNULL)]|"
            + "(?:\\[SQLITE_CONSTRAINT] [^\\n(]*\\()?(FOREIGN KEY|UNIQUE|PRIMARY KEY|CHECK|NOT NULL) constraint failed(?::|\\)|$))");

    /**
     * Exact message SQLite / {@code sqlite-jdbc} writes for an {@code ON DELETE/UPDATE RESTRICT}
     * foreign-key refusal, reported under code 1811 ({@code SQLITE_CONSTRAINT_TRIGGER}). User
     * triggers also report 1811 with custom text and must stay unclassified.
     */
    private static final Pattern SQLITE_TRIGGER_FK_MESSAGE = Pattern.compile(
        "^(?:\\[SQLITE_CONSTRAINT_TRIGGER] [^\\n(]*\\(FOREIGN KEY constraint failed\\)|FOREIGN KEY constraint failed)$");

    /**
     * Walk the cause chain (and each {@link SQLException}'s {@code getNextException()} chain for
     * batch failures), classifying each {@link SQLException} on its own. Depth-bounded and
     * self-reference-guarded.
     */
    private static Kind findKind(Throwable error) {
        Throwable cur = error;
        for (int depth = 0; depth < 8 && cur != null; depth++) {
            if (cur instanceof SQLException sql) {
                SQLException next = sql;
                for (int nextDepth = 0; nextDepth < 8 && next != null; nextDepth++) {
                    Kind kind = kindOfSqlException(next);
                    if (kind != null) return kind;
                    SQLException after = next.getNextException();
                    if (after == next) break;
                    next = after;
                }
            }
            Throwable cause = cur.getCause();
            if (cause == cur) break;
            cur = cause;
        }
        return null;
    }

    private static Kind kindOfSqlException(SQLException sql) {
        String state = sql.getSQLState();
        if (state != null) {
            switch (state) {
                case "23001": // Postgres restrict_violation (ON DELETE/UPDATE RESTRICT)
                case "23503":
                case "23506": // H2 referential integrity (missing parent)
                    return Kind.FOREIGN_KEY;
                case "23505": return Kind.UNIQUE;
                case "23513": // H2 / Derby check constraint
                case "23514":
                    return Kind.CHECK;
                case "23502": return Kind.NOT_NULL;
                default: break;
            }
        }
        int code = sql.getErrorCode();
        switch (code) {
            case 787:
            case 1216:
            case 1217:
            case 1451:
            case 1452:
                return Kind.FOREIGN_KEY;
            case 2067:
            case 1555:
            case 1062:
                return Kind.UNIQUE;
            case 275:
            case 3819:
                return Kind.CHECK;
            case 1299:
            case 1048:
                return Kind.NOT_NULL;
            default:
                break;
        }
        // Only a leaf SQLException with no SQLSTATE and a generic SQLite code (0 or 19) or
        // SQLITE_CONSTRAINT_TRIGGER (1811) falls back to SQLite's fixed message patterns.
        if ((state == null || state.isEmpty()) && !(sql.getCause() instanceof SQLException)) {
            String message = sql.getMessage();
            if (message != null) {
                if ((code == 0 || code == 19 || code == 1811)
                        && SQLITE_TRIGGER_FK_MESSAGE.matcher(message).matches()) {
                    return Kind.FOREIGN_KEY;
                }
                if (code == 0 || code == 19) {
                    Matcher m = SQLITE_MESSAGE_PREFIX.matcher(message);
                    if (m.find()) {
                        String token = m.group(1) != null ? m.group(1) : m.group(2);
                        return switch (token) {
                            case "FOREIGNKEY", "FOREIGN KEY" -> Kind.FOREIGN_KEY;
                            case "UNIQUE", "PRIMARYKEY", "PRIMARY KEY" -> Kind.UNIQUE;
                            case "CHECK" -> Kind.CHECK;
                            case "NOTNULL", "NOT NULL" -> Kind.NOT_NULL;
                            default -> null;
                        };
                    }
                }
            }
        }
        return null;
    }
}
