using System.Net;
using MetaObjects.AspNetCore;
using MetaObjects.Config;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class TimersSettingsAndCoreTests
{
    private static string WriteTempProject(string configJson)
    {
        var dir = Path.Combine(Path.GetTempPath(), "mo-timers-cfg-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path.Combine(dir, ".metaobjects"));
        Directory.CreateDirectory(Path.Combine(dir, "metaobjects"));
        File.WriteAllText(Path.Combine(dir, ".metaobjects", "config.json"), configJson);
        File.WriteAllText(Path.Combine(dir, "metaobjects", "model.yaml"), """
            metadata:
              package: acme::demo
              children:
                - object.entity:
                    name: Widget
                    children:
                      - source.rdb: { table: widgets }
                      - field.long: { name: id }
                      - field.string: { name: name, required: true }
                      - identity.primary: { fields: id }
            """);
        return dir;
    }

    [Fact]
    public void Config_absent_or_false_is_off_and_true_is_on()
    {
        var absent = WriteTempProject("""{ "schema_version": 1 }""");
        var explicitFalse = WriteTempProject("""{ "schema_version": 1, "timers": { "generate": false } }""");
        var emptyBlock = WriteTempProject("""{ "schema_version": 1, "timers": {} }""");
        var explicitTrue = WriteTempProject("""{ "schema_version": 1, "timers": { "generate": true } }""");
        try
        {
            var warnings = new List<string>();
            var prev = NeutralConfig.WarningSink;
            NeutralConfig.WarningSink = warnings.Add;
            try
            {
                Assert.False(NeutralConfig.Read(absent)!.Timers.Generate);
                Assert.False(NeutralConfig.Read(explicitFalse)!.Timers.Generate);
                Assert.False(NeutralConfig.Read(emptyBlock)!.Timers.Generate);
                Assert.True(NeutralConfig.Read(explicitTrue)!.Timers.Generate);
                Assert.Empty(warnings);
            }
            finally
            {
                NeutralConfig.WarningSink = prev;
            }

            Assert.False(TimersSettings.Of(MetadataLocation.Resolve(null, absent).Load().Root).Generate);
            Assert.False(TimersSettings.Of(MetadataLocation.Resolve(null, explicitFalse).Load().Root).Generate);
            Assert.True(TimersSettings.Of(MetadataLocation.Resolve(null, explicitTrue).Load().Root).Generate);
            Assert.True(TimersSettings.Of(MetaDataLoader.FromDirectory(Path.Combine(explicitTrue, "metaobjects")).Root).Generate);
        }
        finally
        {
            foreach (var d in new[] { absent, explicitFalse, emptyBlock, explicitTrue })
                if (Directory.Exists(d)) Directory.Delete(d, true);
        }
    }

    [Theory]
    [InlineData("""{ "schema_version": 1, "timers": true }""", "\"timers\" must be an object")]
    [InlineData("""{ "schema_version": 1, "timers": null }""", "\"timers\" must be an object")]
    [InlineData("""{ "schema_version": 1, "timers": { "generate": "yes" } }""", "\"timers.generate\" must be a boolean")]
    [InlineData("""{ "schema_version": 1, "timers": { "enabled": true } }""", "unknown key \"enabled\"")]
    public void Config_refuses_malformed_timers_block(string json, string expectedMessage)
    {
        var dir = WriteTempProject(json);
        try
        {
            var ex = Assert.Throws<MetaModelException>(() => NeutralConfig.Read(dir));
            Assert.Contains(expectedMessage, ex.Message);
        }
        finally
        {
            if (Directory.Exists(dir)) Directory.Delete(dir, true);
        }
    }

    [Fact]
    public void Registry_tracks_buckets_percentiles_and_never_resets_on_snapshot()
    {
        long now = 1_700_000_000_000L;
        var reg = new TimerRegistry(clock: () => now);
        for (var i = 0; i < 9; i++) reg.Record("acme::parcels::Shipment", "list", 210.0, failed: i == 0);
        reg.Record("acme::parcels::Shipment", "list", 1900.0, failed: false);

        var snap1 = reg.Snapshot();
        var snap2 = reg.Snapshot();
        var row = Assert.Single(snap1);
        Assert.Equal("acme::parcels::Shipment", row.Name);
        Assert.Equal("list", row.Kind);
        Assert.Equal(10, row.Calls);
        Assert.Equal(1, row.Failed);
        Assert.Equal(3790.0, row.TotalMs);
        Assert.Equal(210.0, row.MinMs);
        Assert.Equal(1900.0, row.MaxMs);
        Assert.Equal(TimerRegistry.TimerBucketCount, row.Buckets.Count);
        Assert.Equal(10, row.Buckets.Sum());
        Assert.True(Math.Abs(row.P50Ms - 210.0) / 210.0 < 0.09);
        Assert.True(Math.Abs(row.P95Ms - 1900.0) / 1900.0 < 0.09);
        Assert.Equal(row.Calls, Assert.Single(snap2).Calls);
        Assert.Equal(row.TotalMs, Assert.Single(snap2).TotalMs);
    }

    [Fact]
    public void Registry_routes_names_past_cap_to_single_overflow_row()
    {
        var reg = new TimerRegistry(maxNames: 3);
        reg.Record("acme::A", "get", 10, false);
        reg.Record("acme::B", "get", 20, false);
        reg.Record("acme::C", "get", 30, false);
        reg.Record("acme::D", "get", 40, false);
        reg.Record("acme::E", "list", 50, true);

        Assert.Equal(3, reg.Size);
        var snap = reg.Snapshot();
        Assert.Equal(4, snap.Count);
        var overflow = Assert.Single(snap, r => r.Name == TimerRegistry.OverflowTimerName);
        Assert.Equal(TimerRegistry.OverflowTimerKind, overflow.Kind);
        Assert.Equal(2, overflow.Calls);
        Assert.Equal(1, overflow.Failed);
        Assert.Equal(90.0, overflow.TotalMs);
        Assert.Equal(40.0, overflow.MinMs);
        Assert.Equal(50.0, overflow.MaxMs);
    }

    [Fact]
    public async Task Registry_is_thread_safe_with_zero_lost_calls()
    {
        var reg = new TimerRegistry();
        const int threads = 16;
        const int perThread = 1_000;
        var tasks = Enumerable.Range(0, threads).Select(t => Task.Run(() =>
        {
            for (var i = 0; i < perThread; i++)
                reg.Record("acme::perf::Order", "create", 1.5, failed: (i & 3) == 0);
        })).ToArray();
        await Task.WhenAll(tasks);

        var row = Assert.Single(reg.Snapshot());
        Assert.Equal(threads * perThread, row.Calls);
        Assert.Equal(threads * (perThread / 4), row.Failed);
        Assert.Equal(threads * perThread, row.Buckets.Sum());
    }

    [Fact]
    public async Task Timed_counts_throwing_and_cancelled_calls_and_rethrows_unchanged()
    {
        var reg = new TimerRegistry();
        var boom = new InvalidOperationException("boom-sync");
        var caughtSync = Assert.Throws<InvalidOperationException>(() =>
            reg.Timed<int>("acme::sync::Svc", "op", () => throw boom));
        Assert.Same(boom, caughtSync);

        var asyncBoom = new ArgumentException("boom-async");
        var caughtAsync = await Assert.ThrowsAsync<ArgumentException>(() =>
            reg.TimedAsync<int>("acme::async::Svc", "op", async () =>
            {
                await Task.Yield();
                throw asyncBoom;
            }));
        Assert.Same(asyncBoom, caughtAsync);

        using var cts = new CancellationTokenSource();
        cts.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            reg.TimedAsync("acme::async::Svc", "cancel", async () =>
            {
                await Task.Delay(TimeSpan.FromSeconds(5), cts.Token);
            }));

        var snap = reg.Snapshot();
        var syncRow = Assert.Single(snap, r => r.Name == "acme::sync::Svc");
        Assert.Equal(1, syncRow.Calls);
        Assert.Equal(1, syncRow.Failed);
        var asyncRow = Assert.Single(snap, r => r.Name == "acme::async::Svc" && r.Kind == "op");
        Assert.Equal(1, asyncRow.Calls);
        Assert.Equal(1, asyncRow.Failed);
        var cancelRow = Assert.Single(snap, r => r.Name == "acme::async::Svc" && r.Kind == "cancel");
        Assert.Equal(1, cancelRow.Calls);
        Assert.Equal(1, cancelRow.Failed);
    }

    [Fact]
    public void Timer_internals_never_make_a_timed_call_fail()
    {
        var reg = new TimerRegistry(clock: () => throw new InvalidOperationException("broken clock"));
        var answer = reg.Timed("acme::safe::Op", "run", () => 42);
        Assert.Equal(42, answer);
        reg.Record(null, null, double.NaN, false);
        reg.Record("acme::safe::Op", "neg", -5.0, false);
    }

    [Fact]
    public async Task Hand_written_timed_works_without_codegen_and_suppresses_inner_layers()
    {
        var unique = "acme::hand::" + Guid.NewGuid().ToString("N");
        var innerName = "acme::inner::" + Guid.NewGuid().ToString("N");

        var syncVal = CallTimers.Timed(unique, "syncStep", () =>
        {
            using var inner = CallTimers.OpenLayer(innerName, "list");
            return 7;
        });
        Assert.Equal(7, syncVal);

        var asyncVal = await CallTimers.TimedAsync(unique, "asyncStep", async () =>
        {
            await Task.Yield();
            using var inner = CallTimers.OpenLayer(innerName, "get");
            await Task.Yield();
            return 9;
        });
        Assert.Equal(9, asyncVal);

        var snap = CallTimers.Snapshot();
        Assert.Equal(1, Assert.Single(snap, r => r.Name == unique && r.Kind == "syncStep").Calls);
        Assert.Equal(1, Assert.Single(snap, r => r.Name == unique && r.Kind == "asyncStep").Calls);
        Assert.DoesNotContain(snap, r => r.Name == innerName);
    }
}
