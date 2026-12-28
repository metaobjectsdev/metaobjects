package com.metaobjects.generator.spring.runtime;

import org.junit.Test;

import java.sql.SQLException;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

/**
 * {@link ConstraintErrors} — the Java half of the cross-port constraint mapping.
 *
 * <p>Ported from runtime-ts's {@code constraint-errors.ts} and C#'s {@code ConstraintErrors},
 * so these cases mirror theirs arm for arm rather than testing a third design.</p>
 */
public class ConstraintErrorsTest {

    /** Spring's real shape: the driver's SQLException sits UNDER a DataAccessException. */
    private static RuntimeException wrapped(SQLException driver) {
        return new RuntimeException("could not execute statement", driver);
    }

    @Test
    public void classifiesAForeignKeyViolationAs409() {
        ConstraintErrors.Failure f = ConstraintErrors.classify(
            wrapped(new SQLException("insert or update on table \"leg\" violates foreign key constraint",
                "23503")));
        assertNotNull("SQLSTATE 23503 must classify", f);
        assertEquals(ConstraintErrors.Kind.FOREIGN_KEY, f.kind());
        assertEquals("a dangling reference conflicts with EXISTING state", 409, f.status());
        assertEquals("foreign_key", f.constraint());
        assertEquals("constraint_violation", f.error());
    }

    @Test
    public void classifiesAUniqueViolationAs409() {
        ConstraintErrors.Failure f = ConstraintErrors.classify(
            wrapped(new SQLException("duplicate key value violates unique constraint", "23505")));
        assertNotNull(f);
        assertEquals(ConstraintErrors.Kind.UNIQUE, f.kind());
        assertEquals(409, f.status());
        assertEquals("unique", f.constraint());
    }

    /**
     * 400, not 409: a CHECK or NOT NULL failure is a value the request itself got wrong, not a
     * conflict with state that already exists. Same split as TypeScript and C#.
     */
    @Test
    public void classifiesCheckAndNotNullAs400() {
        ConstraintErrors.Failure check = ConstraintErrors.classify(
            wrapped(new SQLException("new row violates check constraint", "23514")));
        assertNotNull(check);
        assertEquals(ConstraintErrors.Kind.CHECK, check.kind());
        assertEquals(400, check.status());

        ConstraintErrors.Failure notNull = ConstraintErrors.classify(
            wrapped(new SQLException("null value in column violates not-null constraint", "23502")));
        assertNotNull(notNull);
        assertEquals(ConstraintErrors.Kind.NOT_NULL, notNull.kind());
        assertEquals(400, notNull.status());
    }

    /**
     * The defect the chain walk exists for. A wrapper's OWN message names no constraint, so a
     * top-level-only read classifies NOTHING and every violation falls to a bare 500 — which is
     * exactly how the first cut of the TypeScript version behaved against a real server.
     */
    @Test
    public void readsThroughTheWrapperRatherThanTheTopLevelMessage() {
        RuntimeException outer = new RuntimeException(
            "PreparedStatementCallback; SQL [insert into leg ...]",
            wrapped(new SQLException("violates foreign key constraint", "23503")));

        assertNull("the outer message alone carries no constraint",
            ConstraintErrors.classify(new RuntimeException(outer.getMessage())));
        assertNotNull("but the chain does", ConstraintErrors.classify(outer));
    }

    /** A batch failure puts the useful exception on getNextException(), not getCause(). */
    @Test
    public void readsTheSqlExceptionNextChainToo() {
        SQLException head = new SQLException("batch entry failed", (String) null);
        head.setNextException(new SQLException("duplicate key value", "23505"));

        ConstraintErrors.Failure f = ConstraintErrors.classify(wrapped(head));
        assertNotNull("the next-exception chain must be read", f);
        assertEquals(ConstraintErrors.Kind.UNIQUE, f.kind());
    }

    /** Drivers with no SQLSTATE are recognised by the constraint-name vocabulary. */
    @Test
    public void fallsBackToMessageTextWhenTheDriverGivesNoCode() {
        ConstraintErrors.Failure f = ConstraintErrors.classify(
            wrapped(new SQLException("UNIQUE constraint failed: shipment.reference")));
        assertNotNull(f);
        assertEquals(ConstraintErrors.Kind.UNIQUE, f.kind());
    }

    /**
     * Anything else must return null so the caller RETHROWS: the operator keeps the diagnostic
     * and the client gets a plain 500 carrying none of it. Classifying an unknown failure as a
     * constraint violation would tell the caller a falsehood.
     */
    @Test
    public void returnsNullForAnythingThatIsNotAConstraintViolation() {
        assertNull(ConstraintErrors.classify(new RuntimeException("connection refused")));
        assertNull(ConstraintErrors.classify(new IllegalStateException("pool exhausted")));
        assertNull(ConstraintErrors.classify(null));
    }

    /** A self-referential cause is legal and must not spin. */
    @Test
    public void toleratesASelfReferentialCause() {
        class Loop extends RuntimeException {
            Loop() { super("loop"); }
            @Override public synchronized Throwable getCause() { return this; }
        }
        assertNull(ConstraintErrors.classify(new Loop()));
    }

    /** The framework logs what a handler throws; a driver's text can carry the row. */
    @Test
    public void withoutValuesKeepsTheKindAndTheStackAndDropsTheText() {
        RuntimeException caught = new RuntimeException("saving HUNTER2",
            new SQLException("Detail: Failing row contains (1, HUNTER2)", "22001", 7));
        RuntimeException redacted = ConstraintErrors.withoutValues("Account", caught);

        java.io.StringWriter logged = new java.io.StringWriter();
        redacted.printStackTrace(new java.io.PrintWriter(logged));
        assertFalse(logged.toString(), logged.toString().contains("HUNTER2"));
        assertTrue(redacted.getMessage(), redacted.getMessage().startsWith("Account write failed: java.lang.RuntimeException; "));
        assertTrue(redacted.getMessage(), redacted.getMessage().contains("java.sql.SQLException (SQLSTATE 22001, code 7)"));
        assertArrayEquals(caught.getStackTrace(), redacted.getStackTrace());
        assertNull(redacted.getCause());
    }

    @Test
    public void withoutValuesLeavesAnApplicationExceptionAlone() {
        RuntimeException own = new IllegalStateException("the app's own words");
        assertSame(own, ConstraintErrors.withoutValues("Account", own));
    }

    @Test
    public void writtenValuesHoldingCodeAndWordsAreNotClassified() {
        SQLException tooLong = new SQLException(
            "ERROR: value too long for type character varying(10)\n"
                + "  Detail: Failing row contains (23505, unique constraint).",
            "22001");
        RuntimeException springWrapped = new RuntimeException(
            "PreparedStatementCallback; SQL [insert into items (id, title) values ('23505', 'unique constraint')]",
            tooLong);

        assertNull("value too long must stay unclassified even when row holds 23505 and 'unique constraint'",
            ConstraintErrors.classify(springWrapped));
    }

    @Test
    public void classifiesMysqlVendorCodesAndIgnoresQuotedValues() {
        // MySQL's duplicate message quotes the value; the vendor code (1062) must decide, not the quoted words.
        ConstraintErrors.Failure dup = ConstraintErrors.classify(wrapped(
            new SQLException("Duplicate entry 'FOREIGN KEY constraint failed' for key 'items.title'", "23000", 1062)));
        assertNotNull(dup);
        assertEquals(409, dup.status());
        assertEquals(ConstraintErrors.Kind.UNIQUE, dup.kind());

        for (int fkCode : new int[] { 1216, 1217, 1451, 1452 }) {
            ConstraintErrors.Failure fk = ConstraintErrors.classify(wrapped(
                new SQLException("Cannot add or update a child row", "23000", fkCode)));
            assertNotNull("vendor code " + fkCode, fk);
            assertEquals(409, fk.status());
            assertEquals(ConstraintErrors.Kind.FOREIGN_KEY, fk.kind());
        }

        ConstraintErrors.Failure chk = ConstraintErrors.classify(wrapped(
            new SQLException("Check constraint 'items_chk_1' is violated.", "HY000", 3819)));
        assertNotNull(chk);
        assertEquals(400, chk.status());
        assertEquals(ConstraintErrors.Kind.CHECK, chk.kind());

        ConstraintErrors.Failure nn = ConstraintErrors.classify(wrapped(
            new SQLException("Column 'title' cannot be null", "23000", 1048)));
        assertNotNull(nn);
        assertEquals(400, nn.status());
        assertEquals(ConstraintErrors.Kind.NOT_NULL, nn.kind());

        // MySQL 1406 (ER_DATA_TOO_LONG) carrying 23505 and 'unique constraint' must stay unclassified.
        assertNull(ConstraintErrors.classify(wrapped(
            new SQLException("Data too long for column 'title': 23505 unique constraint", "22001", 1406))));
    }

    @Test
    public void classifiesSqliteExtendedCodesAndOpeningPrefixesOnly() {
        // Extended result codes via vendor errorCode.
        assertEquals(ConstraintErrors.Kind.FOREIGN_KEY, ConstraintErrors.classify(wrapped(new SQLException("x", null, 787))).kind());
        assertEquals(ConstraintErrors.Kind.UNIQUE, ConstraintErrors.classify(wrapped(new SQLException("x", null, 2067))).kind());
        assertEquals(ConstraintErrors.Kind.UNIQUE, ConstraintErrors.classify(wrapped(new SQLException("x", null, 1555))).kind());
        assertEquals(ConstraintErrors.Kind.CHECK, ConstraintErrors.classify(wrapped(new SQLException("x", null, 275))).kind());
        assertEquals(ConstraintErrors.Kind.NOT_NULL, ConstraintErrors.classify(wrapped(new SQLException("x", null, 1299))).kind());

        // sqlite-jdbc generic errorCode 19 with its fixed opening prefix.
        assertEquals(ConstraintErrors.Kind.FOREIGN_KEY, ConstraintErrors.classify(wrapped(
            new SQLException("[SQLITE_CONSTRAINT_FOREIGNKEY] A foreign key constraint failed (FOREIGN KEY constraint failed)", null, 19))).kind());
        assertEquals(ConstraintErrors.Kind.UNIQUE, ConstraintErrors.classify(wrapped(
            new SQLException("[SQLITE_CONSTRAINT_UNIQUE] A UNIQUE constraint failed (UNIQUE constraint failed: t.c)", null, 19))).kind());
        assertEquals(ConstraintErrors.Kind.UNIQUE, ConstraintErrors.classify(wrapped(
            new SQLException("[SQLITE_CONSTRAINT_PRIMARYKEY] A PRIMARY KEY constraint failed (UNIQUE constraint failed: t.id)", null, 19))).kind());
        assertEquals(ConstraintErrors.Kind.CHECK, ConstraintErrors.classify(wrapped(
            new SQLException("[SQLITE_CONSTRAINT_CHECK] A CHECK constraint failed (CHECK constraint failed: age > 0)", null, 19))).kind());
        assertEquals(ConstraintErrors.Kind.NOT_NULL, ConstraintErrors.classify(wrapped(
            new SQLException("[SQLITE_CONSTRAINT_NOTNULL] A NOT NULL constraint failed (NOT NULL constraint failed: t.c)", null, 19))).kind());
        assertEquals(ConstraintErrors.Kind.FOREIGN_KEY, ConstraintErrors.classify(wrapped(
            new SQLException("[SQLITE_CONSTRAINT] Abort due to constraint violation (FOREIGN KEY constraint failed)", null, 19))).kind());

        // sqlite-jdbc ON DELETE RESTRICT reports SQLITE_CONSTRAINT_TRIGGER (1811 or 19) with exact FOREIGN KEY constraint failed.
        assertEquals(ConstraintErrors.Kind.FOREIGN_KEY, ConstraintErrors.classify(wrapped(
            new SQLException("[SQLITE_CONSTRAINT_TRIGGER] A RAISE function within a trigger fired, causing the SQL statement to abort (FOREIGN KEY constraint failed)", null, 19))).kind());
        assertEquals(ConstraintErrors.Kind.FOREIGN_KEY, ConstraintErrors.classify(wrapped(
            new SQLException("FOREIGN KEY constraint failed", null, 1811))).kind());

        // A trigger or unrelated SQLite error holding 'UNIQUE constraint failed' later in the text must stay null.
        assertNull(ConstraintErrors.classify(wrapped(
            new SQLException("[SQLITE_CONSTRAINT_TRIGGER] trigger refused: 23505 UNIQUE constraint failed", null, 19))));
        assertNull(ConstraintErrors.classify(wrapped(
            new SQLException("[SQLITE_CONSTRAINT_TRIGGER] A RAISE function within a trigger fired, causing the SQL statement to abort (UNIQUE constraint failed: fake)", null, 1811))));
    }

    @Test
    public void classifiesH2AndDerbyAndPostgresRestrictSqlStates() {
        ConstraintErrors.Failure pgRestrict = ConstraintErrors.classify(
            wrapped(new SQLException("update or delete violates restrict constraint", "23001")));
        assertNotNull(pgRestrict);
        assertEquals(409, pgRestrict.status());
        assertEquals(ConstraintErrors.Kind.FOREIGN_KEY, pgRestrict.kind());

        ConstraintErrors.Failure fkMissingParent = ConstraintErrors.classify(
            wrapped(new SQLException("Referential integrity constraint violation", "23506", 23506)));
        assertNotNull(fkMissingParent);
        assertEquals(409, fkMissingParent.status());
        assertEquals(ConstraintErrors.Kind.FOREIGN_KEY, fkMissingParent.kind());

        ConstraintErrors.Failure chk = ConstraintErrors.classify(
            wrapped(new SQLException("Check constraint violation", "23513", 23513)));
        assertNotNull(chk);
        assertEquals(400, chk.status());
        assertEquals(ConstraintErrors.Kind.CHECK, chk.kind());
    }
}
