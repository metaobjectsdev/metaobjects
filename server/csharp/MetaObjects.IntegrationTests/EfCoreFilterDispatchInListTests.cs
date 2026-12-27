using System;
using System.Collections.Generic;
using System.Linq;
using MetaObjects.AspNetCore;
using MetaObjects.IntegrationTests.Runner;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.EntityFrameworkCore.Storage.ValueConversion;
using Xunit;
using Xunit.Abstractions;

namespace MetaObjects.IntegrationTests;

public enum DispatchTestPhase
{
    Open,
    Shut,
}

public enum DispatchTestStatus
{
    Draft,
    Live,
    Gone,
}

public sealed class DispatchTestRow
{
    public long Id { get; set; }
    public string Sku { get; set; } = "";
    public int Stock { get; set; }
    public int? Score { get; set; }
    public string? Notes { get; set; }
    public DispatchTestPhase? Phase { get; set; }
    public DispatchTestStatus? Status { get; set; }
}

internal sealed class DispatchTestDbContext : DbContext
{
    public DispatchTestDbContext(DbContextOptions<DispatchTestDbContext> options) : base(options) { }

    public DbSet<DispatchTestRow> Rows => Set<DispatchTestRow>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        var phaseConverter = new ValueConverter<DispatchTestPhase, string>(
            v => v == DispatchTestPhase.Open ? "open_v1" : "shut_v1",
            s => s == "open_v1" ? DispatchTestPhase.Open : DispatchTestPhase.Shut);
        var statusConverter = new ValueConverter<DispatchTestStatus, int>(
            v => v == DispatchTestStatus.Draft ? 0 : v == DispatchTestStatus.Live ? 5 : 9,
            n => n == 0 ? DispatchTestStatus.Draft : n == 5 ? DispatchTestStatus.Live : DispatchTestStatus.Gone);

        modelBuilder.Entity<DispatchTestRow>(e =>
        {
            e.ToTable("dispatch_test_rows");
            e.HasKey(r => r.Id);
            e.Property(r => r.Sku).HasMaxLength(64).IsRequired();
            e.Property(r => r.Notes).HasMaxLength(64);
            e.Property(r => r.Phase).HasMaxLength(16).HasConversion(phaseConverter);
            e.Property(r => r.Status).HasConversion(statusConverter);
        });
    }
}

public sealed class EfCoreFilterDispatchSqliteTests
{
    private readonly ITestOutputHelper _output;

    public EfCoreFilterDispatchSqliteTests(ITestOutputHelper output) => _output = output;

    [Fact]
    public void Sqlite_runs_parameterized_in_and_reuses_compiled_query()
    {
        using var dbFile = new SqliteTempDatabase("mo_filter_in_");
        var cs = $"Data Source={dbFile.FilePath}";
        EfCoreFilterDispatchDbAssertions.VerifyProvider(
            "SQLite",
            b => b.UseSqlite(cs),
            _output);
    }
}

public sealed class EfCoreFilterDispatchPostgresTests
{
    private readonly ITestOutputHelper _output;

    public EfCoreFilterDispatchPostgresTests(ITestOutputHelper output) => _output = output;

    [Fact]
    public async Task Postgres_runs_parameterized_in_and_reuses_compiled_query()
    {
        await using var pg = await PostgresContainer.StartAsync();
        EfCoreFilterDispatchDbAssertions.VerifyProvider(
            "PostgreSQL",
            b => b.UseNpgsql(pg.ConnectionString),
            _output);
    }
}

[Collection(MySqlCollection.Name)]
public sealed class EfCoreFilterDispatchMySqlTests
{
    private readonly MySqlServer _mysql;
    private readonly ITestOutputHelper _output;

    public EfCoreFilterDispatchMySqlTests(MySqlServer mysql, ITestOutputHelper output)
    {
        _mysql = mysql;
        _output = output;
    }

    [Fact]
    public async Task MySql_runs_parameterized_in_and_reuses_compiled_query()
    {
        await using var db = await _mysql.CreateDatabaseAsync();
        EfCoreFilterDispatchDbAssertions.VerifyProvider(
            "MySQL",
            b => b.UseMySql(db.ConnectionString, new MySqlServerVersion(new Version(8, 4, 0))),
            _output);
    }
}

internal static class EfCoreFilterDispatchDbAssertions
{
    private static readonly IReadOnlyDictionary<string, FilterFieldRule> Rules =
        new Dictionary<string, FilterFieldRule>(StringComparer.Ordinal)
        {
            ["sku"] = new FilterFieldRule(FilterValueKind.String, "eq", "ne", "in", "like") { LeadingWildcard = true },
            ["stock"] = new FilterFieldRule(FilterValueKind.Number, "eq", "ne", "gt", "gte", "lt", "lte", "in") { Integer = true },
            ["score"] = new FilterFieldRule(FilterValueKind.Number, "eq", "in", "isNull") { Integer = true },
            ["notes"] = new FilterFieldRule(FilterValueKind.String, "eq", "in", "like", "isNull") { LeadingWildcard = true },
            ["phase"] = new FilterFieldRule(FilterValueKind.String, "eq", "in", "isNull") { EnumValues = new[] { "Open", "Shut" } },
            ["status"] = new FilterFieldRule(FilterValueKind.String, "eq", "in", "isNull") { EnumValues = new[] { "Draft", "Live", "Gone" } },
        };

    public static void VerifyProvider(string label, Action<DbContextOptionsBuilder<DispatchTestDbContext>> configure, ITestOutputHelper output)
    {
        var compilations = 0;

        var optsBuilder = new DbContextOptionsBuilder<DispatchTestDbContext>();
        configure(optsBuilder);
        optsBuilder.LogTo(
            msg =>
            {
                if (msg.Contains("Compiling query expression", StringComparison.Ordinal))
                    compilations++;
            },
            new[] { CoreEventId.QueryCompilationStarting });
        var options = optsBuilder.Options;

        using (var setup = new DispatchTestDbContext(options))
        {
            setup.Database.EnsureCreated();
            setup.Rows.AddRange(
                new DispatchTestRow { Id = 1, Sku = "SKU-001", Stock = 10, Score = 100, Notes = "alpha", Phase = DispatchTestPhase.Open, Status = DispatchTestStatus.Draft },
                new DispatchTestRow { Id = 2, Sku = "SKU-002", Stock = 20, Score = 200, Notes = "beta", Phase = DispatchTestPhase.Shut, Status = DispatchTestStatus.Live },
                new DispatchTestRow { Id = 3, Sku = "SKU-003", Stock = 30, Score = null, Notes = null, Phase = null, Status = null },
                new DispatchTestRow { Id = 4, Sku = "SKU-004", Stock = 40, Score = 300, Notes = "", Phase = DispatchTestPhase.Open, Status = DispatchTestStatus.Gone }
            );
            setup.SaveChanges();
        }

        // 1. Verify `in` across non-nullable, nullable, and value-mapped enum columns, capturing SQL.
        long[] RunIn(string field, object?[] values, out string sql)
        {
            using var db = new DispatchTestDbContext(options);
            var q = EfCoreFilterDispatch.Apply(
                db.Rows.AsNoTracking(),
                new ListQuery(new FilterLeaf(field, "in", values), null, null, null, null),
                Rules).OrderBy(r => r.Id);
            sql = q.ToQueryString();
            return q.Select(r => r.Id).ToArray();
        }

        var skuIds = RunIn("sku", new object?[] { "SKU-001", "SKU-003" }, out var skuSql);
        Assert.Equal(new long[] { 1, 3 }, skuIds);
        output.WriteLine($"[{label}] in(sku):\n{skuSql}\n");

        var stockIds = RunIn("stock", new object?[] { 20, 40 }, out var stockSql);
        Assert.Equal(new long[] { 2, 4 }, stockIds);
        output.WriteLine($"[{label}] in(stock):\n{stockSql}\n");

        var scoreIds = RunIn("score", new object?[] { 100, 300 }, out var scoreSql);
        Assert.Equal(new long[] { 1, 4 }, scoreIds);
        output.WriteLine($"[{label}] in(nullable int? score):\n{scoreSql}\n");

        var notesIds = RunIn("notes", new object?[] { "alpha", "beta" }, out var notesSql);
        Assert.Equal(new long[] { 1, 2 }, notesIds);
        output.WriteLine($"[{label}] in(nullable string? notes):\n{notesSql}\n");

        var phaseIds = RunIn("phase", new object?[] { "Open" }, out var phaseSql);
        Assert.Equal(new long[] { 1, 4 }, phaseIds);
        output.WriteLine($"[{label}] in(nullable string-enum? phase):\n{phaseSql}\n");

        var statusIds = RunIn("status", new object?[] { "Live", "Gone" }, out var statusSql);
        Assert.Equal(new long[] { 2, 4 }, statusIds);
        output.WriteLine($"[{label}] in(nullable int-enum? status):\n{statusSql}\n");

        // 2. Verify compiled-query reuse: distinct values for eq, in, like, and search must compile ONCE each.
        int CountCompilationsFor(Action run)
        {
            var before = compilations;
            run();
            return compilations - before;
        }

        // Warm first value -> 1 compilation; 4 rotating values -> 0 additional compilations.
        var eqFirst = CountCompilationsFor(() =>
        {
            using var db = new DispatchTestDbContext(options);
            var ids = EfCoreFilterDispatch.Apply(db.Rows.AsNoTracking(),
                new ListQuery(new FilterLeaf("sku", "eq", "SKU-001"), null, null, null, null), Rules)
                .Select(r => r.Id).ToArray();
            Assert.Equal(new long[] { 1 }, ids);
        });
        Assert.Equal(1, eqFirst);

        var eqRotating = CountCompilationsFor(() =>
        {
            foreach (var (sku, expected) in new[] {
                ("SKU-002", new long[] { 2 }),
                ("SKU-003", new long[] { 3 }),
                ("SKU-004", new long[] { 4 }),
                ("SKU-999", Array.Empty<long>()),
            })
            {
                using var db = new DispatchTestDbContext(options);
                var ids = EfCoreFilterDispatch.Apply(db.Rows.AsNoTracking(),
                    new ListQuery(new FilterLeaf("sku", "eq", sku), null, null, null, null), Rules)
                    .Select(r => r.Id).ToArray();
                Assert.Equal(expected, ids);
            }
        });
        Assert.Equal(0, eqRotating);

        // Rotating `in` lists with different values AND different list lengths -> 0 additional compilations.
        var inRotating = CountCompilationsFor(() =>
        {
            foreach (var (vals, expected) in new[] {
                (new object?[] { 10, 30 }, new long[] { 1, 3 }),
                (new object?[] { 20, 30, 40 }, new long[] { 2, 3, 4 }),
                (new object?[] { 10 }, new long[] { 1 }),
                (new object?[] { 99, 100 }, Array.Empty<long>()),
            })
            {
                using var db = new DispatchTestDbContext(options);
                var ids = EfCoreFilterDispatch.Apply(db.Rows.AsNoTracking(),
                    new ListQuery(new FilterLeaf("stock", "in", vals), null, null, null, null), Rules)
                    .OrderBy(r => r.Id).Select(r => r.Id).ToArray();
                Assert.Equal(expected, ids);
            }
        });
        Assert.Equal(0, inRotating);

        // Rotating `like` patterns -> 1 compilation on first, 0 on subsequent.
        var likeFirst = CountCompilationsFor(() =>
        {
            using var db = new DispatchTestDbContext(options);
            var ids = EfCoreFilterDispatch.Apply(db.Rows.AsNoTracking(),
                new ListQuery(new FilterLeaf("sku", "like", "SKU-001"), null, null, null, null), Rules)
                .Select(r => r.Id).ToArray();
            Assert.Equal(new long[] { 1 }, ids);
        });
        Assert.Equal(1, likeFirst);

        var likeRotating = CountCompilationsFor(() =>
        {
            foreach (var (pat, expected) in new[] {
                ("SKU-002", new long[] { 2 }),
                ("SKU-%", new long[] { 1, 2, 3, 4 }),
                ("%004", new long[] { 4 }),
            })
            {
                using var db = new DispatchTestDbContext(options);
                var ids = EfCoreFilterDispatch.Apply(db.Rows.AsNoTracking(),
                    new ListQuery(new FilterLeaf("sku", "like", pat), null, null, null, null), Rules)
                    .Select(r => r.Id).ToArray();
                Assert.Equal(expected, ids.OrderBy(id => id));
            }
        });
        Assert.Equal(0, likeRotating);

        // Rotating `search` terms on a string field -> 1 compilation on first, 0 on subsequent.
        var searchFirst = CountCompilationsFor(() =>
        {
            using var db = new DispatchTestDbContext(options);
            var ids = EfCoreFilterDispatch.Apply(db.Rows.AsNoTracking(),
                new ListQuery(null, new ListSearch("alpha", new[] { "notes" }), null, null, null), Rules)
                .Select(r => r.Id).ToArray();
            Assert.Equal(new long[] { 1 }, ids);
        });
        Assert.Equal(1, searchFirst);

        var searchRotating = CountCompilationsFor(() =>
        {
            foreach (var (term, expected) in new[] {
                ("beta", new long[] { 2 }),
                ("gamma", Array.Empty<long>()),
                ("a", new long[] { 1, 2 }),
            })
            {
                using var db = new DispatchTestDbContext(options);
                var ids = EfCoreFilterDispatch.Apply(db.Rows.AsNoTracking(),
                    new ListQuery(null, new ListSearch(term, new[] { "notes" }), null, null, null), Rules)
                    .Select(r => r.Id).ToArray();
                Assert.Equal(expected, ids.OrderBy(id => id));
            }
        });
        Assert.Equal(0, searchRotating);

        output.WriteLine($"[{label}] Compilation check passed: eq(1+0), in(cached+0), like(1+0), search(1+0).");

        // Verify backslash escape in `like` across SQLite, Postgres, and MySQL.
        using (var seed = new DispatchTestDbContext(options))
        {
            seed.Rows.AddRange(
                new DispatchTestRow { Id = 101, Sku = "A_10", Stock = 1, Notes = null },
                new DispatchTestRow { Id = 102, Sku = "AX10", Stock = 1, Notes = null },
                new DispatchTestRow { Id = 103, Sku = "100%Pure", Stock = 1, Notes = null },
                new DispatchTestRow { Id = 104, Sku = "1000Pure", Stock = 1, Notes = null },
                new DispatchTestRow { Id = 105, Sku = "%off-deal", Stock = 1, Notes = null },
                new DispatchTestRow { Id = 106, Sku = "xoff-deal", Stock = 1, Notes = null },
                new DispatchTestRow { Id = 107, Sku = @"a\b", Stock = 1, Notes = null },
                new DispatchTestRow { Id = 108, Sku = @"a\_b", Stock = 1, Notes = null },
                new DispatchTestRow { Id = 109, Sku = @"a\xb", Stock = 1, Notes = null },
                new DispatchTestRow { Id = 110, Sku = "axb", Stock = 1, Notes = null },
                new DispatchTestRow { Id = 111, Sku = @"end\", Stock = 1, Notes = null }
            );
            seed.SaveChanges();
        }
        foreach (var (pat, expected) in new (string, long[])[]
        {
            (@"A\_1%", new long[] { 101 }),
            (@"A_1%", new long[] { 101, 102 }),
            (@"100\%%", new long[] { 103 }),
            (@"100%", new long[] { 103, 104 }),
            (@"\%off%", new long[] { 105 }),
            (@"a\\b", new long[] { 107 }),
            (@"a\\_b", new long[] { 108, 109 }),
            (@"a\\\_b", new long[] { 108 }),
            (@"a\xb", new long[] { 109 }),
            (@"end\", new long[] { 111 }),
        })
        {
            using var db = new DispatchTestDbContext(options);
            var ids = EfCoreFilterDispatch.Apply(db.Rows.AsNoTracking(),
                new ListQuery(new FilterLeaf("sku", "like", pat), null, null, null, null), Rules)
                .OrderBy(r => r.Id)
                .Select(r => r.Id)
                .ToArray();
            Assert.Equal(expected, ids);
        }
    }
}
