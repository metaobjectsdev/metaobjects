// Answering code for `metaobjects::timers`: constant-time `timers.read` key guard (secret read by
// env var name only, never logged), five validated filters, non-resetting queries, compact text
// (default) and JSON formatting, and the ASP.NET Core minimal-API route mount. Zero reflection
// (trimming and Native AOT safe) and zero external dependencies.

using System.Globalization;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;

namespace MetaObjects.AspNetCore;

public sealed record KnownTimer(string Name, string Kind);
public sealed record TimerRow(string Name, string Kind, long Calls, long Failed, double TotalMs, double P50Ms, double P95Ms, double MaxMs);
public sealed record ParsedTimerQuestion(bool IncludeZero, double? SlowerThanMs, long? MinCalls, long? ChangedSinceMs, int Top);
public sealed record TimerQuestionParseResult(ParsedTimerQuestion? Question, TimersQueryError? Error) { public bool Ok => Error is null; }
public sealed record TimerQueryResult(
    IReadOnlyList<TimerRow> Rows, IReadOnlyList<long> Shares, long TotalWithCalls,
    long TotalMatching, long TotalRows, long StartedAt, string CopyId, ParsedTimerQuestion Question);
public sealed record TimersQueryOptions(
    TimerRegistry? Registry = null, IReadOnlyList<KnownTimer>? Known = null, string? CopyId = null, Func<long>? Now = null);
public sealed record TimersHttpOutcome(int Status, string? ContentType = null, string? Body = null) { public bool IsNotFound => Status == 404; }
public enum TimersResponseFormat { Text, Json, Envelope }

public sealed record TimersQueryError(string Error, string Field, string? Expected = null)
{
    public string ToJson()
    {
        using var ms = new MemoryStream();
        using (var w = new Utf8JsonWriter(ms))
        {
            w.WriteStartObject();
            w.WriteString("error", Error);
            w.WriteString("field", Field);
            if (Expected is not null) w.WriteString("expected", Expected);
            w.WriteEndObject();
        }
        return Encoding.UTF8.GetString(ms.ToArray());
    }
}

/// <summary>Constant-time guard for <c>timers.read</c>; reads the secret by env var name only and never stores or logs it.</summary>
public sealed class TimersGuard
{
    private static readonly Regex BearerRe = new(@"\ABearer[ \t]+(.+)\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private readonly byte[]? _expectedDigest;
    private readonly byte[] _salt = new byte[16];

    public bool Enabled { get; }

    internal TimersGuard(string? secret)
    {
        Enabled = !string.IsNullOrEmpty(secret);
        RandomNumberGenerator.Fill(_salt);
        _expectedDigest = Enabled ? Hash(_salt, secret!) : null;
    }

    public bool VerifyKey(string? presented)
    {
        if (!Enabled || _expectedDigest is null) return false;
        var candidate = presented ?? "";
        var matched = CryptographicOperations.FixedTimeEquals(_expectedDigest, Hash(_salt, candidate));
        return candidate.Length > 0 && matched;
    }

    public bool VerifyHeader(string? authorization)
    {
        if (authorization is null) return VerifyKey(null);
        var m = BearerRe.Match(authorization);
        return VerifyKey(m.Success ? m.Groups[1].Value : null);
    }

    public bool VerifyHeaders(IReadOnlyList<string>? authorizations) =>
        authorizations is { Count: 1 } && VerifyHeader(authorizations[0]);

    public override string ToString() => $"TimersGuard[enabled={Enabled}]";

    private static byte[] Hash(byte[] salt, string value)
    {
        var bytes = Encoding.UTF8.GetBytes(value);
        var buf = new byte[salt.Length + bytes.Length];
        Buffer.BlockCopy(salt, 0, buf, 0, salt.Length);
        Buffer.BlockCopy(bytes, 0, buf, salt.Length, bytes.Length);
        return SHA256.HashData(buf);
    }
}

/// <summary>Framework-neutral answering logic for <c>GET /timers</c> matching TypeScript's <c>timers-endpoint.ts</c>.</summary>
public static class TimersEndpoint
{
    public const string RoutePath = "/timers";
    public const string ReadPermission = "timers.read";
    public const string TextContentType = "text/plain; charset=utf-8";
    public const string JsonContentType = "application/json; charset=utf-8";
    public const string EnvelopeContentType = "application/vnd.metaobjects.timers+json; charset=utf-8";
    public const int DefaultTop = 50;

    private const string EnvelopeMediaType = "application/vnd.metaobjects.timers+json";

    private const long MaxSafeInt = 9_007_199_254_740_991L;
    private static readonly HashSet<string> KnownFields = new(StringComparer.Ordinal) { "includeZero", "slowerThanMs", "minCalls", "changedSince", "top" };
    private static readonly Regex NumberRe = new(@"\A-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?\z", RegexOptions.CultureInvariant);
    private static readonly Regex UintRe = new(@"\A[0-9]+\z", RegexOptions.CultureInvariant);
    private static readonly Regex PosIntRe = new(@"\A[1-9][0-9]*\z", RegexOptions.CultureInvariant);
    private static readonly Regex ClockRe = new(@"\A([01][0-9]|2[0-3]):([0-5][0-9])(?::([0-5][0-9]))?\z", RegexOptions.CultureInvariant);
    private static readonly Regex QRe = new(@"\Aq=([01](?:\.[0-9]+)?)\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private static readonly Regex TimestampRe = new(
        @"\A([0-9]{4})-([0-9]{2})-([0-9]{2})(?:[T ]([01][0-9]|2[0-3]):([0-5][0-9])(?::([0-5][0-9])(?:\.([0-9]{1,9}))?)?(?:([Z])|([+-])([01][0-9]|2[0-3]):?([0-5][0-9]))?)?\z",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private static readonly ConditionalWeakTable<TimerRegistry, string> CopyIds = new();

    public static TimersGuard CreateGuard(string? keyEnv, Func<string, string?>? env = null)
    {
        if (string.IsNullOrWhiteSpace(keyEnv)) return new TimersGuard(null);
        var raw = (env ?? Environment.GetEnvironmentVariable)(keyEnv);
        return new TimersGuard(string.IsNullOrEmpty(raw) ? null : raw);
    }

    public static TimerQuestionParseResult ParseQuery(string? rawQuery, long nowMs)
    {
        var includeZero = false;
        double? slowerThanMs = null;
        long? minCalls = null;
        long? changedSinceMs = null;
        var top = DefaultTop;
        foreach (var (key, vals) in DecodeQuery(rawQuery))
        {
            if (!KnownFields.Contains(key)) return new(null, new("invalid_filter_field", key));
            if (vals.Count > 1) return Bad(key, "single value");
            var raw = vals[0];
            switch (key)
            {
                case "includeZero":
                    if (raw == "true") includeZero = true;
                    else if (raw == "false") includeZero = false;
                    else return Bad(key, "boolean (true or false)");
                    break;
                case "slowerThanMs":
                    if (!NumberRe.IsMatch(raw) || !double.TryParse(raw, NumberStyles.Float, CultureInfo.InvariantCulture, out var d) || !double.IsFinite(d) || d < 0.0)
                        return Bad(key, "non-negative number (milliseconds)");
                    slowerThanMs = d;
                    break;
                case "minCalls":
                    if (!UintRe.IsMatch(raw) || !long.TryParse(raw, NumberStyles.None, CultureInfo.InvariantCulture, out var mc) || mc < 0 || mc > MaxSafeInt)
                        return Bad(key, "non-negative integer");
                    minCalls = mc;
                    break;
                case "changedSince":
                    if (ParseChangedSince(raw, nowMs) is not { } ms)
                        return Bad(key, "ISO-8601 timestamp or UTC time (HH:MM)");
                    changedSinceMs = ms;
                    break;
                case "top":
                    if (!PosIntRe.IsMatch(raw) || !int.TryParse(raw, NumberStyles.None, CultureInfo.InvariantCulture, out var t) || t < 1)
                        return Bad(key, "positive integer");
                    top = t;
                    break;
            }
        }
        return new(new(includeZero, slowerThanMs, minCalls, changedSinceMs, top), null);
    }

    public static TimerQueryResult Query(ParsedTimerQuestion q, TimersQueryOptions? opts = null)
    {
        var reg = opts?.Registry ?? CallTimers.Default;
        var snap = reg.Snapshot();
        var grandTotalMs = 0.0;
        long totalWithCalls = 0;
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var all = new List<TimerSnapshotRow>(snap.Count);
        foreach (var r in snap)
        {
            grandTotalMs += r.TotalMs;
            if (r.Calls > 0) totalWithCalls++;
            seen.Add(r.Name + "\0" + r.Kind);
            all.Add(r);
        }
        if (opts?.Known is { } known)
            foreach (var k in known)
                if (seen.Add(k.Name + "\0" + k.Kind))
                    all.Add(new(k.Name, k.Kind, 0, 0, 0, 0, 0, 0, 0, 0, Array.Empty<long>(), 0));

        var filtered = all.Where(r =>
            (q.IncludeZero || r.Calls > 0)
            && (q.SlowerThanMs is null || r.P95Ms > q.SlowerThanMs.Value)
            && (q.MinCalls is null || r.Calls >= q.MinCalls.Value)
            && (q.ChangedSinceMs is null || r.LastChangedAt >= q.ChangedSinceMs.Value)).ToList();
        filtered.Sort((a, b) =>
        {
            var c = b.TotalMs.CompareTo(a.TotalMs);
            if (c != 0) return c;
            c = b.Calls.CompareTo(a.Calls);
            if (c != 0) return c;
            c = StringComparer.Ordinal.Compare(a.Name, b.Name);
            return c != 0 ? c : StringComparer.Ordinal.Compare(a.Kind, b.Kind);
        });
        var take = Math.Min(q.Top, filtered.Count);
        var rows = new List<TimerRow>(take);
        var shares = new long[take];
        for (var i = 0; i < take; i++)
        {
            var r = filtered[i];
            rows.Add(new(r.Name, r.Kind, r.Calls, r.Failed, r.TotalMs, r.P50Ms, r.P95Ms, r.MaxMs));
            shares[i] = grandTotalMs > 0.0 ? RoundHalfUp((r.TotalMs / grandTotalMs) * 100.0) : 0L;
        }
        return new(rows, shares, totalWithCalls, filtered.Count, all.Count, reg.StartedAt, CopyIdOf(reg, opts?.CopyId), q);
    }

    public static TimersResponseFormat NegotiateFormat(string? accept)
    {
        if (string.IsNullOrWhiteSpace(accept)) return TimersResponseFormat.Text;
        double envelopeQ = -1.0, jsonQ = -1.0, textQ = -1.0;
        foreach (var part in accept.Split(','))
        {
            var pieces = part.Trim().Split(';');
            var media = pieces[0].Trim().ToLowerInvariant();
            var q = 1.0;
            for (var i = 1; i < pieces.Length; i++)
                if (QRe.Match(pieces[i].Trim()) is { Success: true } m)
                    q = double.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
            if (media == EnvelopeMediaType && q > envelopeQ) envelopeQ = q;
            else if (media == "application/json" && q > jsonQ) jsonQ = q;
            else if (media == "text/plain" && q > textQ) textQ = q;
        }
        if (envelopeQ > 0.0 && envelopeQ >= jsonQ && envelopeQ >= textQ) return TimersResponseFormat.Envelope;
        if (jsonQ > 0.0 && jsonQ >= textQ) return TimersResponseFormat.Json;
        return TimersResponseFormat.Text;
    }

    public static bool WantsJson(string? accept)
    {
        if (string.IsNullOrWhiteSpace(accept)) return false;
        double jsonQ = -1.0, textQ = -1.0;
        foreach (var part in accept.Split(','))
        {
            var pieces = part.Trim().Split(';');
            var media = pieces[0].Trim().ToLowerInvariant();
            var q = 1.0;
            for (var i = 1; i < pieces.Length; i++)
                if (QRe.Match(pieces[i].Trim()) is { Success: true } m)
                    q = double.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
            if (media == "application/json" && q > jsonQ) jsonQ = q;
            else if (media == "text/plain" && q > textQ) textQ = q;
        }
        return jsonQ > 0.0 && jsonQ >= textQ;
    }

    public static string FormatText(TimerQueryResult res, long nowMs)
    {
        var totalPart = res.Question.IncludeZero ? FmtCount(res.TotalRows) : FmtCount(res.TotalWithCalls) + " with calls";
        var sb = new StringBuilder();
        sb.Append("timers[").Append(FmtCount(res.Rows.Count)).Append(" of ").Append(totalPart)
          .Append("]{name,kind,calls,failed,p50ms,p95ms,share}:\n");
        for (var i = 0; i < res.Rows.Count; i++)
        {
            var r = res.Rows[i];
            sb.Append("  ").Append(FmtCell(r.Name)).Append(',').Append(FmtCell(r.Kind)).Append(',')
              .Append(r.Calls.ToString(CultureInfo.InvariantCulture)).Append(',')
              .Append(r.Failed.ToString(CultureInfo.InvariantCulture)).Append(',')
              .Append(FmtMs(r.P50Ms)).Append(',').Append(FmtMs(r.P95Ms)).Append(',')
              .Append(res.Shares[i].ToString(CultureInfo.InvariantCulture)).Append("%\n");
        }
        var s = DateTimeOffset.FromUnixTimeMilliseconds(res.StartedAt);
        var nextTop = res.Question.Top < DefaultTop ? DefaultTop : (long)res.Question.Top * 2L;
        var h = DateTimeOffset.FromUnixTimeMilliseconds(Math.Max(res.StartedAt, nowMs - 5 * 60_000L));
        sb.Append(string.Format(CultureInfo.InvariantCulture, "since: {0:yyyy-MM-dd HH:mm} (process start)   copy: {1}\n", s, res.CopyId));
        sb.Append(string.Format(CultureInfo.InvariantCulture, "more: top={0} \u00b7 slowerThanMs=500 \u00b7 changedSince={1:HH:mm}\n", nextTop, h));
        return sb.ToString();
    }

    public static string FormatJson(TimerQueryResult res)
    {
        using var ms = new MemoryStream();
        using (var w = new Utf8JsonWriter(ms))
        {
            WriteRows(w, res.Rows);
        }
        return Encoding.UTF8.GetString(ms.ToArray());
    }

    public static string FormatEnvelope(TimerQueryResult res)
    {
        var startedAt = DateTimeOffset.FromUnixTimeMilliseconds(res.StartedAt)
            .ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture);
        using var ms = new MemoryStream();
        using (var w = new Utf8JsonWriter(ms))
        {
            w.WriteStartObject();
            w.WriteString("startedAt", startedAt);
            w.WriteString("copyId", res.CopyId);
            w.WritePropertyName("rows");
            WriteRows(w, res.Rows);
            w.WriteEndObject();
        }
        return Encoding.UTF8.GetString(ms.ToArray());
    }

    private static void WriteRows(Utf8JsonWriter w, IReadOnlyList<TimerRow> rows)
    {
        w.WriteStartArray();
        foreach (var r in rows)
        {
            w.WriteStartObject();
            w.WriteString("name", r.Name);
            w.WriteString("kind", r.Kind);
            w.WriteNumber("calls", r.Calls);
            w.WriteNumber("failed", r.Failed);
            WriteJsonNum(w, "totalMs", r.TotalMs);
            WriteJsonNum(w, "p50Ms", r.P50Ms);
            WriteJsonNum(w, "p95Ms", r.P95Ms);
            WriteJsonNum(w, "maxMs", r.MaxMs);
            w.WriteEndObject();
        }
        w.WriteEndArray();
    }

    public static TimersHttpOutcome Evaluate(
        TimersGuard? guard, IReadOnlyList<string>? authorizations, string? rawQuery, string? accept, TimersQueryOptions? opts = null)
    {
        if (guard is null || !guard.VerifyHeaders(authorizations)) return new(404);
        var nowMs = opts?.Now?.Invoke() ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var parsed = ParseQuery(rawQuery, nowMs);
        if (!parsed.Ok) return new(400, JsonContentType, parsed.Error!.ToJson());
        var result = Query(parsed.Question!, opts);
        return NegotiateFormat(accept) switch
        {
            TimersResponseFormat.Envelope => new(200, EnvelopeContentType, FormatEnvelope(result)),
            TimersResponseFormat.Json => new(200, JsonContentType, FormatJson(result)),
            _ => new(200, TextContentType, FormatText(result, nowMs)),
        };
    }

    private static TimerQuestionParseResult Bad(string field, string expected) =>
        new(null, new("invalid_filter_value", field, expected));

    private static Dictionary<string, List<string>> DecodeQuery(string? rawQuery)
    {
        var outMap = new Dictionary<string, List<string>>(StringComparer.Ordinal);
        if (string.IsNullOrEmpty(rawQuery)) return outMap;
        var q = rawQuery[0] == '?' ? rawQuery[1..] : rawQuery;
        foreach (var part in q.Split('&'))
        {
            if (part.Length == 0) continue;
            var eq = part.IndexOf('=');
            var k = UrlDecode(eq >= 0 ? part[..eq] : part);
            var v = UrlDecode(eq >= 0 ? part[(eq + 1)..] : "");
            if (!outMap.TryGetValue(k, out var list)) outMap[k] = list = new();
            list.Add(v);
        }
        return outMap;
    }

    private static string UrlDecode(string s)
    {
        try { return Uri.UnescapeDataString(s.Replace('+', ' ')); }
        catch (UriFormatException) { return s; }
    }

    private static long? ParseChangedSince(string raw, long nowMs)
    {
        if (string.IsNullOrEmpty(raw)) return null;
        var clock = ClockRe.Match(raw);
        if (clock.Success)
        {
            var d = DateTimeOffset.FromUnixTimeMilliseconds(nowMs);
            var sec = clock.Groups[3].Success ? int.Parse(clock.Groups[3].Value, CultureInfo.InvariantCulture) : 0;
            var ms = new DateTimeOffset(d.Year, d.Month, d.Day, int.Parse(clock.Groups[1].Value, CultureInfo.InvariantCulture),
                int.Parse(clock.Groups[2].Value, CultureInfo.InvariantCulture), sec, TimeSpan.Zero).ToUnixTimeMilliseconds();
            return ms > nowMs ? ms - 86_400_000L : ms;
        }
        var m = TimestampRe.Match(raw);
        if (!m.Success) return null;
        try
        {
            int y = int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture), mo = int.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture),
                day = int.Parse(m.Groups[3].Value, CultureInfo.InvariantCulture),
                hr = m.Groups[4].Success ? int.Parse(m.Groups[4].Value, CultureInfo.InvariantCulture) : 0,
                mi = m.Groups[5].Success ? int.Parse(m.Groups[5].Value, CultureInfo.InvariantCulture) : 0,
                sc = m.Groups[6].Success ? int.Parse(m.Groups[6].Value, CultureInfo.InvariantCulture) : 0;
            var frac = m.Groups[7].Success ? m.Groups[7].Value : "";
            var msPart = int.Parse((frac + "000")[..3], CultureInfo.InvariantCulture);
            var epochMs = new DateTimeOffset(y, mo, day, hr, mi, sc, msPart, TimeSpan.Zero).ToUnixTimeMilliseconds();
            if (m.Groups[9].Success)
            {
                var sign = m.Groups[9].Value == "-" ? -1L : 1L;
                var offMin = int.Parse(m.Groups[10].Value, CultureInfo.InvariantCulture) * 60L + int.Parse(m.Groups[11].Value, CultureInfo.InvariantCulture);
                epochMs -= sign * offMin * 60_000L;
            }
            return epochMs;
        }
        catch (ArgumentOutOfRangeException) { return null; }
    }

    private static string CopyIdOf(TimerRegistry reg, string? @override)
    {
        if (!string.IsNullOrEmpty(@override)) return @override;
        return CopyIds.GetValue(reg, static _ =>
        {
            Span<byte> b = stackalloc byte[2];
            RandomNumberGenerator.Fill(b);
            return $"{b[0]:x2}{b[1]:x2}";
        });
    }

    private static long RoundHalfUp(double value) => (long)Math.Floor(value + 0.5);
    private static string FmtCount(long n) => n.ToString("#,##0", CultureInfo.InvariantCulture);

    private static string FmtMs(double ms)
    {
        if (ms == 0.0) return "0";
        if (ms < 1.0)
        {
            var c = RoundHalfUp(ms * 100.0);
            if (c == 0) return "0";
            if (c % 100 == 0) return (c / 100).ToString(CultureInfo.InvariantCulture);
            var s = (c / 100.0).ToString("0.00", CultureInfo.InvariantCulture);
            return s.EndsWith('0') ? s[..^1] : s;
        }
        return RoundHalfUp(ms).ToString(CultureInfo.InvariantCulture);
    }

    private static string FmtCell(string s) =>
        s.IndexOfAny(['"', ',', '\r', '\n']) >= 0 ? JsonString(s) : s;

    private static string JsonString(string s)
    {
        using var ms = new MemoryStream();
        using (var w = new Utf8JsonWriter(ms)) w.WriteStringValue(s);
        return Encoding.UTF8.GetString(ms.ToArray());
    }

    private static void WriteJsonNum(Utf8JsonWriter w, string prop, double d)
    {
        if (d == 0.0) w.WriteNumber(prop, 0);
        else if (d == Math.Truncate(d) && Math.Abs(d) < 1e15) w.WriteNumber(prop, (long)d);
        else w.WriteNumber(prop, d);
    }
}

/// <summary>ASP.NET Core minimal-API route mount for the <c>metaobjects::timers</c> read surface.</summary>
public static class TimersRouteExtensions
{
    /// <summary>
    /// Mount <c>GET {prefix}/timers</c>. When the environment variable named by <paramref name="keyEnv"/> is
    /// unset or empty, nothing is registered so the address does not exist. A missing or wrong key answers
    /// the same empty 404 as any unknown address.
    /// </summary>
    public static IEndpointRouteBuilder MapTimersRoute(
        this IEndpointRouteBuilder app, string keyEnv, string prefix = "",
        TimersQueryOptions? options = null, Func<string, string?>? env = null)
    {
        var guard = TimersEndpoint.CreateGuard(keyEnv, env);
        if (!guard.Enabled) return app;
        var path = (prefix ?? "").TrimEnd('/') + TimersEndpoint.RoutePath;
        app.Map(path, async (HttpContext http) =>
        {
            if (!HttpMethods.IsGet(http.Request.Method)) { http.Response.StatusCode = StatusCodes.Status404NotFound; return; }
            var accept = http.Request.Headers.Accept.Count > 0 ? http.Request.Headers.Accept.ToString() : null;
            var outcome = TimersEndpoint.Evaluate(guard, http.Request.Headers.Authorization, http.Request.QueryString.Value, accept, options);
            if (outcome.IsNotFound) { http.Response.StatusCode = StatusCodes.Status404NotFound; return; }
            http.Response.StatusCode = outcome.Status;
            http.Response.ContentType = outcome.ContentType;
            http.Response.Headers.CacheControl = "no-store";
            await http.Response.WriteAsync(outcome.Body!, Encoding.UTF8, http.RequestAborted).ConfigureAwait(false);
        }).ExcludeFromDescription();
        return app;
    }
}
