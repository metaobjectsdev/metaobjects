// ListMarker — opaque keyset paging marker (`withNext=1`, `after=<marker>`) and additive list
// page envelope (`{ rows, total?, more?, next? }`) for generated ASP.NET Core list routes.
//
// The marker encodes the effective sort signature and the last row's sort-key + identity values
// as paddingless base64url UTF-8 JSON. Decoding verifies the exact sort signature and rejects
// null values on non-nullable / identity columns, answering 400 pagination.invalid_value (param:
// "after") on any mismatch or corruption.

#nullable enable
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace MetaObjects.AspNetCore;

/// <summary>Opaque keyset marker encoding/decoding and additive list-page envelope builder.</summary>
public static class ListMarker
{
    /// <summary>Encode the last row's effective sort-key values into an opaque base64url marker.</summary>
    public static string Encode<T>(
        T row,
        IReadOnlyList<ListSort> effectiveSort,
        IReadOnlyDictionary<string, string>? propertyByField = null)
    {
        var sortSig = new string[effectiveSort.Count][];
        var values = new object?[effectiveSort.Count];
        for (int i = 0; i < effectiveSort.Count; i++)
        {
            var key = effectiveSort[i];
            sortSig[i] = key.TextCase is not null
                ? new[] { key.Field, key.Order, key.TextCase }
                : new[] { key.Field, key.Order };
            var raw = EfCoreFilterDispatch.GetPropertyValue(row, key.Field, propertyByField);
            var norm = NormalizeForMarker(raw);
            values[i] = key.TextCase == "insensitive" && norm is string s ? s.ToLowerInvariant() : norm;
        }
        var payload = new Dictionary<string, object?>(2, StringComparer.Ordinal)
        {
            ["s"] = sortSig,
            ["v"] = values,
        };
        var json = JsonSerializer.SerializeToUtf8Bytes(payload);
        return Base64UrlEncode(json);
    }

    /// <summary>
    /// Decode <paramref name="token"/> and verify its sort signature matches
    /// <paramref name="effectiveSort"/> and no non-nullable column carries <c>null</c>.
    /// </summary>
    public static bool TryDecode(
        string token,
        IReadOnlyList<ListSort> effectiveSort,
        IReadOnlySet<string> nonNullFields,
        out IReadOnlyList<object?> values,
        out ListQueryError? error)
    {
        values = Array.Empty<object?>();
        error = null;
        if (!TryBase64UrlDecode(token, out var bytes))
        {
            error = ListQueryParser.BrokenMarkerError(token);
            return false;
        }
        try
        {
            using var doc = JsonDocument.Parse(bytes);
            if (doc.RootElement.ValueKind != JsonValueKind.Object)
            {
                error = ListQueryParser.BrokenMarkerError(token);
                return false;
            }
            if (!doc.RootElement.TryGetProperty("s", out var sEl) || sEl.ValueKind != JsonValueKind.Array
                || !doc.RootElement.TryGetProperty("v", out var vEl) || vEl.ValueKind != JsonValueKind.Array)
            {
                error = ListQueryParser.BrokenMarkerError(token);
                return false;
            }
            if (sEl.GetArrayLength() != effectiveSort.Count || vEl.GetArrayLength() != effectiveSort.Count)
            {
                error = ListQueryParser.BrokenMarkerError(token);
                return false;
            }
            int idx = 0;
            foreach (var pair in sEl.EnumerateArray())
            {
                var key = effectiveSort[idx];
                int expectedLen = key.TextCase is not null ? 3 : 2;
                if (pair.ValueKind != JsonValueKind.Array || pair.GetArrayLength() != expectedLen
                    || pair[0].ValueKind != JsonValueKind.String || pair[1].ValueKind != JsonValueKind.String
                    || !string.Equals(pair[0].GetString(), key.Field, StringComparison.Ordinal)
                    || !string.Equals(pair[1].GetString(), key.Order, StringComparison.Ordinal)
                    || (key.TextCase is not null && (pair[2].ValueKind != JsonValueKind.String
                        || !string.Equals(pair[2].GetString(), key.TextCase, StringComparison.Ordinal))))
                {
                    error = ListQueryParser.BrokenMarkerError(token);
                    return false;
                }
                idx++;
            }
            var parsed = new object?[effectiveSort.Count];
            idx = 0;
            foreach (var item in vEl.EnumerateArray())
            {
                object? val;
                switch (item.ValueKind)
                {
                    case JsonValueKind.Null:
                        if (nonNullFields.Contains(effectiveSort[idx].Field))
                        {
                            error = ListQueryParser.BrokenMarkerError(token);
                            return false;
                        }
                        val = null;
                        break;
                    case JsonValueKind.String:
                        val = item.GetString();
                        break;
                    case JsonValueKind.Number:
                        val = item.TryGetInt64(out var l) ? (object)l : item.GetDouble();
                        break;
                    case JsonValueKind.True:
                        val = true;
                        break;
                    case JsonValueKind.False:
                        val = false;
                        break;
                    default:
                        error = ListQueryParser.BrokenMarkerError(token);
                        return false;
                }
                parsed[idx++] = val;
            }
            values = parsed;
            return true;
        }
        catch (JsonException)
        {
            error = ListQueryParser.BrokenMarkerError(token);
            return false;
        }
    }

    /// <summary>Build the additive list envelope: <c>{ rows, total?, more?, next? }</c>. Returns a typed
    /// object rather than a dictionary so the host's <c>JsonSerializerOptions.PropertyNamingPolicy</c>
    /// applies to the envelope's property names. A member the request asked for is written under any
    /// <c>DefaultIgnoreCondition</c>: <c>next</c> is <c>null</c> on the last page.</summary>
    public static object PageBody<T>(
        IReadOnlyList<T> rows,
        long? total,
        bool? more,
        bool includeNext,
        string? next) => includeNext
            ? new PageWithNext<T>(rows, total, more, next)
            : new Page<T>(rows, total, more);

    private sealed record Page<T>(
        IReadOnlyList<T> rows,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? total,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? more);

    private sealed record PageWithNext<T>(
        IReadOnlyList<T> rows,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? total,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] bool? more,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? next);

    private static object? NormalizeForMarker(object? raw) => raw switch
    {
        null => null,
        string s => s,
        bool b => b,
        int i => (long)i,
        long l => l,
        short s => (long)s,
        byte b => (long)b,
        float f => (double)f,
        double d => d,
        decimal m => DecimalWire.Format(m),
        DateOnly d => d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
        TimeOnly t => t.ToString("HH:mm:ss.FFFFFFF", CultureInfo.InvariantCulture),
        DateTimeOffset dto => dto.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.FFFFFFF'Z'", CultureInfo.InvariantCulture),
        DateTime dt => dt.ToString("yyyy-MM-dd'T'HH:mm:ss.FFFFFFF", CultureInfo.InvariantCulture),
        Guid g => g.ToString("D", CultureInfo.InvariantCulture),
        TimeSpan ts => DurationWire.Format(ts),
        Enum e => e.ToString(),
        _ => raw.ToString(),
    };

    private static string Base64UrlEncode(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private static bool TryBase64UrlDecode(string token, out byte[] bytes)
    {
        bytes = Array.Empty<byte>();
        if (string.IsNullOrEmpty(token)) return false;
        foreach (var ch in token)
        {
            bool ok = (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')
                      || (ch >= '0' && ch <= '9') || ch == '-' || ch == '_';
            if (!ok) return false;
        }
        var padded = token.Replace('-', '+').Replace('_', '/');
        switch (padded.Length % 4)
        {
            case 0: break;
            case 2: padded += "=="; break;
            case 3: padded += "="; break;
            default: return false;
        }
        try
        {
            bytes = Convert.FromBase64String(padded);
            return true;
        }
        catch (FormatException)
        {
            return false;
        }
    }
}
