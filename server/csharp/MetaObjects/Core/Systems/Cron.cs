// `app.job @schedule`, a five-field cron expression in UTC, read into the values each field
// matches. The core rule ERR_SCHEDULE_BREAKS_PROMISE (SystemsRules.cs) judges a job's schedule
// with it. Mirrors server/typescript/packages/metadata/src/core/systems/cron.ts.
//
// What cron implementations disagree on is refused, not guessed: a day field that starts with `*`
// but is not `*` beside a restricted other day field (`0 0 */2 * 1`), a range that wraps
// (`22-2`), and a step on a single value (`5/15`).

using System.Globalization;
using System.Text.RegularExpressions;

namespace MetaObjects.Core.Systems;

/// <summary>
/// Each field's matching values, sorted; null for <c>*</c>, every value. A job runs when EITHER day
/// field matches if both are restricted. <see cref="Weekday"/> counts 1 (Monday) to 7 (Sunday).
/// </summary>
public sealed record Cron(
    IReadOnlyList<int>? Minute,
    IReadOnlyList<int>? Hour,
    IReadOnlyList<int>? Day,
    IReadOnlyList<int>? Month,
    IReadOnlyList<int>? Weekday);

/// <summary>A cron line read: the <see cref="Cron"/>, or why it has no one meaning.</summary>
public sealed record CronReading(Cron? Cron, string? Why);

public static partial class CronReader
{
    private sealed record Field(string Name, int Min, int Max, string[]? Names = null);

    private static readonly string[] Weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
    private static readonly string[] Months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

    private static readonly Field[] Fields =
    [
        new("minute", 0, 59),
        new("hour", 0, 23),
        new("day of month", 1, 31),
        new("month", 1, 12, Months),
        new("day of week", 0, 7, Weekdays),
    ];

    private sealed class NotCron(string message) : Exception(message);

    [GeneratedRegex(@"^[0-9]+\z", RegexOptions.CultureInvariant)]
    private static partial Regex Digits();

    [GeneratedRegex(@"^([^/-]+)(?:-([^/-]+))?(?:/([0-9]+))?\z", RegexOptions.CultureInvariant)]
    private static partial Regex Part();

    [GeneratedRegex(@"\s+", RegexOptions.CultureInvariant)]
    private static partial Regex Whitespace();

    private static long Value(string text, Field f)
    {
        var named = f.Names is null ? -1 : Array.IndexOf(f.Names, text.ToLowerInvariant());
        if (named >= 0) return named + f.Min;
        if (!Digits().IsMatch(text)) throw new NotCron($"\"{text}\" is not a {f.Name}");
        var n = Number(text);
        if (n < f.Min || n > f.Max) throw new NotCron($"{f.Name} {JsNumber(n)} is outside {f.Min} to {f.Max}");
        return (long)n;
    }

    /// <summary>
    /// A digit string read as TypeScript's <c>Number()</c> reads it: a double, so a field of any
    /// length is a value (out of range when too big), never an overflow that throws past the reader.
    /// </summary>
    private static double Number(string digits) => double.Parse(digits, NumberStyles.None, CultureInfo.InvariantCulture);

    /// <summary>
    /// A non-negative whole double written as JavaScript writes it, so a message names the value
    /// exactly as the TypeScript reader's does: plain digits below 1e21 (the shortest round-trip
    /// digits padded with zeros), exponent form (<c>1e+29</c>) from 1e21 up.
    /// </summary>
    private static string JsNumber(double n)
    {
        var r = n.ToString("R", CultureInfo.InvariantCulture);
        var e = r.IndexOf('E');
        if (e == -1) return r;
        var mantissa = r[..e];
        var exponent = int.Parse(r[(e + 1)..], NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture);
        if (exponent >= 21) return $"{mantissa}e+{exponent}";
        var digits = mantissa.Replace(".", "", StringComparison.Ordinal);
        return digits.PadRight(exponent + 1, '0');
    }

    /// <summary>The values one field matches, sorted, Sunday as 7; null for <c>*</c>, every value.</summary>
    private static List<int>? Matches(string text, Field f)
    {
        if (text == "*") return null;
        var output = new SortedSet<int>();
        foreach (var part in text.Split(','))
        {
            var m = Part().Match(part);
            if (!m.Success) throw new NotCron($"\"{part}\" is not a {f.Name}");
            var from = m.Groups[1].Value;
            string? to = m.Groups[2].Success ? m.Groups[2].Value : null;
            string? step = m.Groups[3].Success ? m.Groups[3].Value : null;
            var stepBy = step is null ? 1d : Number(step);
            if (step is not null && stepBy == 0) throw new NotCron($"\"{part}\" steps by 0");
            if (from == "*" && to is not null) throw new NotCron($"\"{part}\" is not a {f.Name}");
            if (step is not null && from != "*" && to is null)
                throw new NotCron($"cron implementations read \"{part}\", a step on a single value, differently: write the range ({from}-{f.Max}/{step})");
            // Day of week counts to 7 so that a range may end on Sunday (5-7); `*` stops at Saturday.
            var last = f.Max == 7 ? 6 : f.Max;
            long lo = from == "*" ? f.Min : Value(from, f);
            long hi = from == "*" ? last : to is null ? lo : Value(to, f);
            if (hi < lo) throw new NotCron($"\"{part}\" ends before it starts");
            for (double v = lo; v <= hi; v += stepBy)
            {
                var iv = (int)v;
                output.Add(f.Max == 7 ? (iv % 7 == 0 ? 7 : iv % 7) : iv);
            }
        }
        return [.. output];
    }

    /// <summary>A cron expression's five fields, or why it has no one meaning.</summary>
    public static CronReading Read(string text)
    {
        var trimmed = text.Trim();
        var fields = trimmed.Length == 0 ? [""] : Whitespace().Split(trimmed);
        if (fields.Length != Fields.Length)
            return new CronReading(null, $"it has {fields.Length} field{(fields.Length == 1 ? "" : "s")}, and a schedule is a five-field cron expression");
        try
        {
            var values = Fields.Select((f, i) => Matches(fields[i], f)).ToArray();
            var (minute, hour, day, month, weekday) = (values[0], values[1], values[2], values[3], values[4]);
            if (day is not null && weekday is not null && (fields[2].StartsWith('*') || fields[4].StartsWith('*')))
            {
                return new CronReading(null,
                    $"cron implementations disagree on whether \"{fields[2]}\" and \"{fields[4]}\" must both match or either may: list the days instead of stepping over \"*\"");
            }
            return new CronReading(new Cron(minute, hour, day, month, weekday), null);
        }
        catch (NotCron e)
        {
            return new CronReading(null, e.Message);
        }
    }
}
