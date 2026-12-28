// ConstraintErrors — map a database constraint violation to a wire response.
//
// A generated CRUD route had no try/catch around its write, so a driver failure reached
// ASP.NET Core's default handler and came back as a bare 500. Two problems, and the first
// is what a client actually sees:
//
//  1. WRONG STATUS. A client-supplied foreign key that does not exist, or a reference
//     that duplicates an existing unique value, is a CLIENT error. The
//     `identity.reference` and `index.unique` that declare those constraints are the same
//     metadata the route already uses to reject bad enum members and missing required
//     fields — it just never translated the constraints the database enforces.
//  2. The 500 says nothing an operator or a caller can act on.
//
// This is the C# port of runtime-ts's `constraint-errors.ts`, and it deliberately keeps
// that module's algorithm rather than inventing a second one: walk the exception chain,
// inspect each exception on its own, and decide by exact structured driver CODE first
// (Postgres SQLSTATE on DbException.SqlState, SQLite extended result codes on
// SqliteExtendedErrorCode, MySQL error numbers on Number). Message text is consulted ONLY
// on a leaf exception that carries no specific code (generic SQLite error 19 or a
// code-less SQLite exception) and ONLY at SQLite's fixed opening words — never on a
// wrapper or on an exception whose code is known (such as SQLSTATE 22001 or 40001), whose
// text can carry written values. `docs/features/api-contract.md` states the `error` code
// vocabulary is not a hard cross-port invariant beyond `not_found` and the filter-parser
// codes, so there is exactly ONE code here — `constraint_violation`, with the offending
// KIND — matching TypeScript byte for byte rather than inventing a taxonomy the other
// ports would then have to follow.
//
// WHY NOT A TYPED DRIVER CHECK: this assembly must not take a dependency on any
// specific ADO.NET provider — a consumer may be on Npgsql, MySqlConnector, SQLite or an
// in-memory double, and binding to one of them here would make the generated routes
// unusable on the others. DbException.SqlState is BCL API, and provider-specific numeric
// codes (`SqliteExtendedErrorCode`, MySQL `Number`) are read by property name so no
// provider package is referenced.

using System.Text.RegularExpressions;

namespace MetaObjects.AspNetCore;

/// <summary>The constraint kinds worth telling a client apart.</summary>
public enum ConstraintKind
{
    /// <summary>A referenced row does not exist (SQLSTATE 23503).</summary>
    ForeignKey,
    /// <summary>A value duplicates an existing one (SQLSTATE 23505).</summary>
    Unique,
    /// <summary>A CHECK constraint rejected the value (SQLSTATE 23514).</summary>
    Check,
    /// <summary>A NOT NULL column got null (SQLSTATE 23502).</summary>
    NotNull,
}

/// <summary>
/// A recognised constraint violation, as status + the two body fields. Never carries SQL,
/// parameters or driver text.
/// </summary>
/// <param name="Status">HTTP status for this failure.</param>
/// <param name="Kind">Which constraint the database enforced.</param>
public sealed record ConstraintFailure(int Status, ConstraintKind Kind)
{
    /// <summary>The single `error` code — one per ADR-free api-contract note, see the file header.</summary>
    public string Error => "constraint_violation";

    /// <summary>The `constraint` body field: the kind in the cross-port snake_case spelling.</summary>
    public string Constraint => Kind switch
    {
        ConstraintKind.ForeignKey => "foreign_key",
        ConstraintKind.Unique => "unique",
        ConstraintKind.Check => "check",
        _ => "not_null",
    };
}

/// <summary>
/// Recognises a database constraint violation in an exception chain, for generated CRUD
/// route handlers. Driver-agnostic by construction — see the file header.
/// </summary>
public static class ConstraintErrors
{
    /// <summary>
    /// The failure this exception represents, or <see langword="null"/> when it is not a
    /// constraint violation — in which case the caller must rethrow, so the operator keeps
    /// the diagnostic and the client gets a plain 500. A route over a table that holds a
    /// credential throws <see cref="WithoutValues"/> instead.
    /// </summary>
    public static ConstraintFailure? Classify(Exception? error)
    {
        var kind = FindKind(error);
        if (kind is null) return null;

        // 409 for referential/uniqueness conflicts with EXISTING state; 400 for a value
        // the request itself got wrong. Both are client errors — neither is a 500.
        return Failure(kind.Value);
    }

    /// <summary>
    /// The exception a write route over a table that holds a credential throws in place of a
    /// database error it does not recognise, or <see langword="null"/> when no
    /// <see cref="System.Data.Common.DbException"/> is in the chain: the application's own
    /// exception is its own to word, and the caller rethrows it.
    /// <para>
    /// ASP.NET Core logs what a handler throws, and a driver's text can carry the row (Postgres
    /// adds a detail line with it). The replacement names <paramref name="subject"/>, each
    /// exception's type and SQLSTATE, and the original stack, with no driver text and no inner
    /// exception.
    /// </para>
    /// </summary>
    public static Exception? WithoutValues(string subject, Exception error)
    {
        var kinds = new List<string>(MaxDepth);
        var database = false;
        for (var e = error; e is not null && kinds.Count < MaxDepth; e = e.InnerException)
        {
            var kind = e.GetType().FullName ?? e.GetType().Name;
            if (e is System.Data.Common.DbException db)
            {
                database = true;
                if (!string.IsNullOrEmpty(db.SqlState)) kind += $" (SQLSTATE {db.SqlState})";
                else kind += $" (code {db.ErrorCode})";
            }
            kinds.Add(kind);
        }
        if (!database) return null;
        var redacted = new InvalidOperationException(
            $"{subject} write failed: {string.Join("; ", kinds)}. The driver's text is left out: it can carry a secret.");
        return error.StackTrace is { } stack
            ? System.Runtime.ExceptionServices.ExceptionDispatchInfo.SetRemoteStackTrace(redacted, stack)
            : redacted;
    }

    private static ConstraintFailure Failure(ConstraintKind kind)
    {
        var status = kind is ConstraintKind.ForeignKey or ConstraintKind.Unique ? 409 : 400;
        return new ConstraintFailure(status, kind);
    }

    private const int MaxDepth = 8;

    // SQLite primary and extended result codes (https://www.sqlite.org/rescode.html).
    private const int SqliteConstraintGeneric = 19;
    private const int SqliteConstraintCheck = 275;
    private const int SqliteConstraintForeignKey = 787;
    private const int SqliteConstraintNotNull = 1299;
    private const int SqliteConstraintPrimaryKey = 1555;
    private const int SqliteConstraintTrigger = 1811;
    private const int SqliteConstraintUnique = 2067;

    // Fixed opening words Microsoft.Data.Sqlite / SQLite writes when no extended code
    // identifies the constraint kind. Anchored so written values quoted later never match.
    private static readonly Regex SqliteMessagePrefix = new(
        @"^(?:SQLite Error 19: ')?(FOREIGN KEY|UNIQUE|PRIMARY KEY|CHECK|NOT NULL) constraint failed(?::|'|$)",
        RegexOptions.CultureInvariant);

    // Exact message SQLite writes for ON DELETE/UPDATE RESTRICT under code 1811
    // (SQLITE_CONSTRAINT_TRIGGER). User-defined triggers also report 1811 with custom text.
    private static readonly Regex SqliteTriggerFkMessage = new(
        @"^(?:SQLite Error 19: ')?FOREIGN KEY constraint failed(?:'\.?|)$",
        RegexOptions.CultureInvariant);

    /// <summary>
    /// Walks <c>InnerException</c> (and <see cref="AggregateException.InnerExceptions"/>) up to
    /// <see cref="MaxDepth"/> links and classifies each exception on its own.
    /// </summary>
    // Provider-specific numeric properties (`SqliteExtendedErrorCode`, MySQL `Number`) are read
    // by name on purpose (no provider reference). The properties are public on the provider's
    // exception types, which the application roots by using them.
    [System.Diagnostics.CodeAnalysis.UnconditionalSuppressMessage(
        "Trimming", "IL2075", Justification = "Optional provider properties; BCL SqlState and anchored SQLite prefix cover their absence.")]
    private static ConstraintKind? FindKind(Exception? error)
    {
        var seen = 0;
        for (var e = error; e is not null && seen < MaxDepth; e = e.InnerException, seen++)
        {
            foreach (var candidate in e is AggregateException agg ? agg.InnerExceptions.Prepend(e) : new[] { e })
            {
                var kind = KindOfException(candidate);
                if (kind is not null) return kind;
            }
        }
        return null;
    }

    [System.Diagnostics.CodeAnalysis.UnconditionalSuppressMessage(
        "Trimming", "IL2075", Justification = "Optional provider properties; BCL SqlState and anchored SQLite prefix cover their absence.")]
    private static ConstraintKind? KindOfException(Exception candidate)
    {
        if (candidate is not System.Data.Common.DbException db) return null;

        var hasSpecificCode = false;

        if (db.SqlState is { Length: > 0 } state)
        {
            var byState = state switch
            {
                "23001" or "23503" => ConstraintKind.ForeignKey,
                "23505" => ConstraintKind.Unique,
                "23514" => ConstraintKind.Check,
                "23502" => ConstraintKind.NotNull,
                _ => (ConstraintKind?)null,
            };
            if (byState is not null) return byState;
            hasSpecificCode = true;
        }

        var type = db.GetType();
        var extended = type.GetProperty("SqliteExtendedErrorCode")?.GetValue(db);
        if (extended is int sqliteCode)
        {
            var bySqlite = sqliteCode switch
            {
                SqliteConstraintForeignKey => ConstraintKind.ForeignKey,
                SqliteConstraintUnique or SqliteConstraintPrimaryKey => ConstraintKind.Unique,
                SqliteConstraintCheck => ConstraintKind.Check,
                SqliteConstraintNotNull => ConstraintKind.NotNull,
                _ => (ConstraintKind?)null,
            };
            if (bySqlite is not null) return bySqlite;
            if (sqliteCode == SqliteConstraintTrigger)
            {
                return db.InnerException is null && !string.IsNullOrEmpty(db.Message) && SqliteTriggerFkMessage.IsMatch(db.Message)
                    ? ConstraintKind.ForeignKey
                    : null;
            }
            if (sqliteCode != SqliteConstraintGeneric) hasSpecificCode = true;
        }

        var mysqlNumber = type.GetProperty("Number")?.GetValue(db);
        if (mysqlNumber is int number)
        {
            var byMysql = number switch
            {
                1216 or 1217 or 1451 or 1452 => ConstraintKind.ForeignKey,
                1062 => ConstraintKind.Unique,
                3819 => ConstraintKind.Check,
                1048 => ConstraintKind.NotNull,
                _ => (ConstraintKind?)null,
            };
            if (byMysql is not null) return byMysql;
            hasSpecificCode = true;
        }

        if (hasSpecificCode || db.InnerException is not null || string.IsNullOrEmpty(db.Message))
            return null;

        var match = SqliteMessagePrefix.Match(db.Message);
        if (!match.Success) return null;
        return match.Groups[1].Value switch
        {
            "FOREIGN KEY" => ConstraintKind.ForeignKey,
            "UNIQUE" or "PRIMARY KEY" => ConstraintKind.Unique,
            "CHECK" => ConstraintKind.Check,
            "NOT NULL" => ConstraintKind.NotNull,
            _ => null,
        };
    }
}
