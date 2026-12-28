// In-process call timers: fixed-size per-(name, kind) records with logarithmic histogram buckets,
// single-layer deduplication via AsyncLocal, one-line hand-written helpers, and an ASP.NET Core
// endpoint filter for generated routes. Zero external dependencies, no background thread, no
// growing sample list, thread- and async-safe, trimming/AOT-safe (no reflection), never resets
// on read, and never makes a timed call fail.

using System.Collections.Concurrent;
using System.Diagnostics;
using Microsoft.AspNetCore.Http;

namespace MetaObjects.AspNetCore;

/// <summary>Immutable cumulative snapshot of one timer record. Reading never resets counters.</summary>
public sealed record TimerSnapshotRow(
    string Name, string Kind, long Calls, long Failed, double TotalMs,
    double MinMs, double MaxMs, double P50Ms, double P95Ms, double P99Ms,
    IReadOnlyList<long> Buckets, long LastChangedAt);

/// <summary>Fixed-memory, thread-safe, monotonic-counter timer registry matching TypeScript's <c>TimerRegistry</c>.</summary>
public sealed class TimerRegistry
{
    public const int MaxTimerNames = 10_000;
    public const string OverflowTimerName = "__other__";
    public const string OverflowTimerKind = "overflow";
    public const int TimerBucketCount = 100;

    private const double BucketMinMs = 0.01;
    private const double BucketRatio = 1.185;
    private const int LastBucket = TimerBucketCount - 1;
    private static readonly double LogBucketMin = Math.Log(BucketMinMs);
    private static readonly double InvLogRatio = 1.0 / Math.Log(BucketRatio);
    private static readonly double[] BucketMidpoints = BuildMidpoints();

    private readonly Func<long> _clock;
    private readonly ConcurrentDictionary<string, Entry> _records = new(StringComparer.Ordinal);
    private readonly object _capLock = new();
    private volatile Entry? _overflow;

    public long StartedAt { get; }
    public int MaxNames { get; }
    public int Size => _records.Count;

    public TimerRegistry(int maxNames = MaxTimerNames, Func<long>? clock = null)
    {
        MaxNames = Math.Max(0, maxNames);
        _clock = clock ?? (() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        try { StartedAt = _clock(); }
        catch { StartedAt = 0L; }
    }

    /// <summary>Record one completed call duration in milliseconds. Never throws.</summary>
    public void Record(string? name, string? kind, double durationMs, bool failed = false)
    {
        try { RecordAt(name, kind, durationMs, failed, _clock()); }
        catch { /* A timer error must never surface to application code. */ }
    }

    /// <summary>Record one completed call with an explicit UTC epoch-ms timestamp. Never throws.</summary>
    public void RecordAt(string? name, string? kind, double durationMs, bool failed, long nowMs)
    {
        try
        {
            var n = string.IsNullOrEmpty(name) ? "unknown" : name;
            var k = kind ?? "unknown";
            var ms = double.IsFinite(durationMs) && durationMs > 0.0 ? durationMs : 0.0;
            var key = n + "\0" + k;
            if (!_records.TryGetValue(key, out var rec))
            {
                lock (_capLock)
                {
                    if (!_records.TryGetValue(key, out rec))
                    {
                        if (_records.Count < MaxNames)
                        {
                            rec = new Entry(n, k);
                            _records[key] = rec;
                        }
                        else
                        {
                            rec = _overflow ??= new Entry(OverflowTimerName, OverflowTimerKind);
                        }
                    }
                }
            }
            rec.Add(ms, failed, nowMs);
        }
        catch { /* A timer error must never surface to application code. */ }
    }

    /// <summary>Time one synchronous call, counting failures and rethrowing any exception unchanged.</summary>
    public T Timed<T>(string name, string kind, Func<T> fn)
    {
        var start = Stopwatch.GetTimestamp();
        var failed = false;
        try { return fn(); }
        catch { failed = true; throw; }
        finally { Record(name, kind, ElapsedMs(start), failed); }
    }

    /// <summary>Time one synchronous void call, counting failures and rethrowing any exception unchanged.</summary>
    public void Timed(string name, string kind, Action fn) =>
        Timed<object?>(name, kind, () => { fn(); return null; });

    /// <summary>Time one async call, counting exceptions and cancellations, rethrowing unchanged.</summary>
    public async Task<T> TimedAsync<T>(string name, string kind, Func<Task<T>> fn)
    {
        var start = Stopwatch.GetTimestamp();
        var failed = false;
        try { return await fn().ConfigureAwait(false); }
        catch { failed = true; throw; }
        finally { Record(name, kind, ElapsedMs(start), failed); }
    }

    /// <summary>Time one async void call, counting exceptions and cancellations, rethrowing unchanged.</summary>
    public async Task TimedAsync(string name, string kind, Func<Task> fn)
    {
        var start = Stopwatch.GetTimestamp();
        var failed = false;
        try { await fn().ConfigureAwait(false); }
        catch { failed = true; throw; }
        finally { Record(name, kind, ElapsedMs(start), failed); }
    }

    /// <summary>Read cumulative stats for every record with calls. Never resets counters.</summary>
    public IReadOnlyList<TimerSnapshotRow> Snapshot()
    {
        var rows = new List<TimerSnapshotRow>(_records.Count + 1);
        foreach (var rec in _records.Values)
        {
            var row = rec.ToSnapshot();
            if (row.Calls > 0) rows.Add(row);
        }
        if (_overflow is { } ov)
        {
            var row = ov.ToSnapshot();
            if (row.Calls > 0) rows.Add(row);
        }
        return rows;
    }

    internal static double ElapsedMs(long startTimestamp)
    {
        var ms = Stopwatch.GetElapsedTime(startTimestamp).TotalMilliseconds;
        return ms > 0.0 ? ms : 0.0;
    }

    private static double[] BuildMidpoints()
    {
        var m = new double[TimerBucketCount];
        m[0] = BucketMinMs * 0.5;
        for (var i = 1; i < LastBucket; i++) m[i] = BucketMinMs * Math.Pow(BucketRatio, i - 0.5);
        m[LastBucket] = BucketMinMs * Math.Pow(BucketRatio, LastBucket - 1);
        return m;
    }

    private static int BucketIndex(double ms)
    {
        if (ms < BucketMinMs) return 0;
        var idx = 1 + (int)((Math.Log(ms) - LogBucketMin) * InvLogRatio);
        return idx < 1 ? 1 : idx >= LastBucket ? LastBucket : idx;
    }

    private static double Percentile(long[] buckets, long total, double q, double minMs, double maxMs)
    {
        if (total <= 0) return 0.0;
        var target = Math.Clamp((long)Math.Ceiling(total * q), 1L, total);
        long seen = 0;
        for (var i = 0; i < buckets.Length; i++)
        {
            seen += buckets[i];
            if (seen >= target)
            {
                var est = i < LastBucket ? BucketMidpoints[i] : maxMs;
                return minMs <= maxMs ? Math.Clamp(est, minMs, maxMs) : est;
            }
        }
        return maxMs;
    }

    private sealed class Entry(string name, string kind)
    {
        private readonly object _lock = new();
        private readonly long[] _buckets = new long[TimerBucketCount];
        private long _calls, _failed, _lastChangedAt;
        private double _totalMs, _maxMs;
        private double _minMs = double.PositiveInfinity;

        public void Add(double ms, bool isFailed, long nowMs)
        {
            lock (_lock)
            {
                _calls++;
                if (isFailed) _failed++;
                _totalMs += ms;
                if (ms < _minMs) _minMs = ms;
                if (ms > _maxMs) _maxMs = ms;
                _buckets[BucketIndex(ms)]++;
                _lastChangedAt = nowMs;
            }
        }

        public TimerSnapshotRow ToSnapshot()
        {
            lock (_lock)
            {
                var min = _calls > 0 ? _minMs : 0.0;
                return new TimerSnapshotRow(
                    name, kind, _calls, _failed, _totalMs, min, _maxMs,
                    Percentile(_buckets, _calls, 0.5, min, _maxMs),
                    Percentile(_buckets, _calls, 0.95, min, _maxMs),
                    Percentile(_buckets, _calls, 0.99, min, _maxMs),
                    (long[])_buckets.Clone(), _lastChangedAt);
            }
        }
    }
}

/// <summary>
/// Process-wide call timers entry point: one-line <see cref="Timed{T}"/> / <see cref="TimedAsync{T}"/>
/// helpers for hand-written code (active whether <c>timers.generate</c> is on or off) and single-layer
/// <see cref="OpenLayer"/> scopes so a call crossing generated routes and services is timed once.
/// </summary>
public static class CallTimers
{
    public static TimerRegistry Default { get; } = new();
    private static readonly AsyncLocal<bool> InLayer = new();

    /// <summary>Time one synchronous hand-written call on <see cref="Default"/>; suppresses automatic inner layers.</summary>
    public static T Timed<T>(string name, string kind, Func<T> fn)
    {
        var prev = InLayer.Value;
        InLayer.Value = true;
        try { return Default.Timed(name, kind, fn); }
        finally { InLayer.Value = prev; }
    }

    /// <summary>Void overload of <see cref="Timed{T}"/>.</summary>
    public static void Timed(string name, string kind, Action fn) =>
        Timed<object?>(name, kind, () => { fn(); return null; });

    /// <summary>Time one async hand-written call on <see cref="Default"/>; suppresses automatic inner layers.</summary>
    public static async Task<T> TimedAsync<T>(string name, string kind, Func<Task<T>> fn)
    {
        var prev = InLayer.Value;
        InLayer.Value = true;
        try { return await Default.TimedAsync(name, kind, fn).ConfigureAwait(false); }
        finally { InLayer.Value = prev; }
    }

    /// <summary>Void overload of <see cref="TimedAsync{T}"/>.</summary>
    public static async Task TimedAsync(string name, string kind, Func<Task> fn)
    {
        var prev = InLayer.Value;
        InLayer.Value = true;
        try { await Default.TimedAsync(name, kind, fn).ConfigureAwait(false); }
        finally { InLayer.Value = prev; }
    }

    /// <summary>Open an automatic layer scope; returns <see cref="Scope.Noop"/> when an outer layer is already active.</summary>
    public static Scope OpenLayer(string name, string kind)
    {
        if (InLayer.Value) return Scope.Noop;
        InLayer.Value = true;
        return new Scope(name, kind, Stopwatch.GetTimestamp());
    }

    /// <summary>Read a cumulative snapshot from <see cref="Default"/> without resetting counters.</summary>
    public static IReadOnlyList<TimerSnapshotRow> Snapshot() => Default.Snapshot();

    /// <summary>Active timing scope returned by <see cref="OpenLayer"/>. Never throws.</summary>
    public sealed class Scope : IDisposable
    {
        public static readonly Scope Noop = new(null, null, 0L);

        private readonly string? _name;
        private readonly string? _kind;
        private readonly long _start;
        private bool _failed;
        private bool _closed;

        internal Scope(string? name, string? kind, long start)
        {
            _name = name;
            _kind = kind;
            _start = start;
        }

        public void Fail() => _failed = true;

        public void Dispose()
        {
            if (ReferenceEquals(this, Noop) || _closed) return;
            _closed = true;
            try
            {
                InLayer.Value = false;
                Default.Record(_name, _kind, TimerRegistry.ElapsedMs(_start), _failed);
            }
            catch { /* Never make a call fail. */ }
        }
    }
}

/// <summary>ASP.NET Core endpoint filter emitted on generated routes when <c>timers.generate</c> is true.</summary>
public sealed class CallTimerEndpointFilter(string name, string kind) : IEndpointFilter
{
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        using var scope = CallTimers.OpenLayer(name, kind);
        try { return await next(context).ConfigureAwait(false); }
        catch (Exception ex)
        {
            if (ex is not (ServiceRefusal { Status: < 500 } or BadHttpRequestException { StatusCode: < 500 }))
                scope.Fail();
            throw;
        }
    }
}
