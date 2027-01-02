// Deterministic, logic-less render: (template + payload + provider) -> string.
//
// Ported from typescript/packages/render/src/render.ts. Partials are inlined by
// tag scan BEFORE the Mustache pass (deterministic whitespace + path-based cycle/
// depth detection, independent of any lib partial loader); escaping is engine-
// owned (the format escaper is installed as Stubble's encoding function, the
// equivalent of overriding mustache.js's Mustache.escape). `{{{x}}}` bypasses it.
//
// The render-time `verify` guard (FR-004 Plan #3) is wired: a request carrying the payload field
// tree verifies the resolved body before it renders, and a mismatch throws RenderException.

using System.Collections;
using System.Collections.Concurrent;
using System.Diagnostics.CodeAnalysis;
using System.Text.Json;
using Stubble.Core;
using Stubble.Core.Builders;
using Stubble.Core.Contexts;
using Stubble.Core.Renderers.StringRenderer;
using Stubble.Core.Renderers.StringRenderer.TokenRenderers;
using Stubble.Core.Settings;
using Stubble.Core.Tokens;

namespace MetaObjects.Render;

/// <summary>Thrown when a render fails (unresolved ref/partial, partial cycle, depth limit).</summary>
public sealed class RenderException(string message) : Exception(message);

/// <summary>A single render request: (template | ref) + payload + provider + format.</summary>
public sealed record RenderRequest
{
    /// <summary>Inline template text. Mutually exclusive with <see cref="Ref"/>.</summary>
    public string? Template { get; init; }
    /// <summary>A <c>group/source</c> reference resolved via <see cref="Provider"/>.</summary>
    public string? Ref { get; init; }
    /// <summary>The render payload (a plain object/array graph; pre-format primitives).</summary>
    public required object? Payload { get; init; }
    public required IProvider Provider { get; init; }
    /// <summary>Output format; drives escaping. Defaults to "text" (raw).</summary>
    public string Format { get; init; } = Escapers.FORMAT_TEXT;
    /// <summary>
    /// Fail-closed guard for dynamic/generated text: when given a payload field
    /// tree, the RESOLVED template is verified before rendering and a drifted
    /// variant throws — instead of silently rendering nothing.
    /// </summary>
    public IReadOnlyList<PayloadField>? Verify { get; init; }
    /// <summary>
    /// Output budget in characters. Rendered length is data-dependent (only knowable
    /// after rendering), so this is a render-time guard: a result longer than
    /// <see cref="MaxChars"/> throws. Null = no guard. (Token budgets are out of
    /// scope — model-specific tokenizer.) Mirrors TS <c>RenderOptions.maxChars</c>.
    /// </summary>
    public int? MaxChars { get; init; }
}

/// <summary>The logic-less, deterministic MetaObjects render engine.</summary>
public static class Renderer
{
    private const int MaxDepth = 32;

    // A template's tags and its engine text depend on its text alone.
    private static readonly BoundedCache<string, List<MustacheTag>> Tags = new();
    private static readonly BoundedCache<string, string> EngineText = new();

    // One engine per format: a format's escaper is all that differs. An engine holds no payload and
    // no provider, only the templates it parsed, whose partials are already part of the text.
    private static readonly ConcurrentDictionary<string, (StubbleVisitorRenderer Engine, ParsedTemplates Parsed)> Engines =
        new(StringComparer.Ordinal);

    internal static int ParsedTemplateCount(string format) =>
        Engines.TryGetValue(format, out var made) ? made.Parsed.Count : 0;

    private static (StubbleVisitorRenderer Engine, ParsedTemplates Parsed) BuildEngine(string format)
    {
        var escaper = Escapers.For(format);
        var parsed = new ParsedTemplates();
        var engine = new StubbleBuilder()
            .Configure(settings =>
            {
                settings
                    .SetMustacheParser(parsed)
                    .SetEncodingFunction(v => escaper(v))
                    .AddValueGetter(PayloadAccessors.ViewType, PayloadAccessors.ViewLookup)
                    .AddValueGetter(typeof(Dictionary<string, object?>), DictionaryGetter)
                    .AddValueGetter(typeof(IDictionary<string, object>), DictionaryGetter)
                    .AddValueGetter(typeof(IDictionary), DictionaryGetter)
                    .AddValueGetter(typeof(List<object?>), ListGetter)
                    .AddValueGetter(typeof(IList), ListGetter)
                    .AddValueGetter(typeof(object), WholePathGetter)
                    .AddTruthyCheck<ResolvedNull>(_ => false);
                settings.TokenRenderers.Replace<InterpolationTokenRenderer>(new BooleanInterpolationRenderer());
            })
            .Build();
        return (engine, parsed);
    }

    /// <summary>
    /// Formats interpolated booleans as lowercase <c>true</c>/<c>false</c> to match the TypeScript,
    /// Java, Kotlin, Rust, and Python renderers (.NET's <c>bool.ToString()</c> and
    /// <c>JsonElement.ToString()</c> produce <c>True</c>/<c>False</c>). Leaves section truthiness,
    /// numbers, dates, and every other type to Stubble's defaults.
    /// </summary>
    private sealed class BooleanInterpolationRenderer : InterpolationTokenRenderer
    {
        protected override void Write(StringRender renderer, InterpolationToken obj, Context context)
        {
            if (TryFormatBoolean(context.Lookup(obj.Content.ToString()), out string? text))
            {
                if (obj.Indent > 0) renderer.Write(' ', obj.Indent);
                renderer.Write(obj.EscapeResult ? context.RendererSettings.EncodingFuction(text) : text);
                return;
            }
            base.Write(renderer, obj, context);
        }

        protected override Task WriteAsync(StringRender renderer, InterpolationToken obj, Context context)
        {
            if (TryFormatBoolean(context.Lookup(obj.Content.ToString()), out string? text))
            {
                if (obj.Indent > 0) renderer.Write(' ', obj.Indent);
                renderer.Write(obj.EscapeResult ? context.RendererSettings.EncodingFuction(text) : text);
                return Task.CompletedTask;
            }
            return base.WriteAsync(renderer, obj, context);
        }

        private static bool TryFormatBoolean(object? value, [NotNullWhen(true)] out string? text)
        {
            value = PayloadAccessors.Unwrap(value);
            if (value is bool b)
            {
                text = b ? "true" : "false";
                return true;
            }
            if (value is JsonElement el && el.ValueKind is JsonValueKind.True or JsonValueKind.False)
            {
                text = el.ValueKind == JsonValueKind.True ? "true" : "false";
                return true;
            }
            text = null;
            return false;
        }
    }

    // Resolve `{{> group/source }}` partials by inlining their text, recursively,
    // BEFORE Mustache parses — giving deterministic whitespace and true, path-based
    // cycle/depth detection. Partial tags are located by the shared scanner
    // (MustacheTags), so one written inside a comment is not a partial.
    private static string Expand(string text, IProvider provider, IReadOnlyList<string> path, string? inlinedAs = null)
    {
        List<MustacheTag> tags;
        try { tags = Tags.Get(text, MustacheTags.Scan); }
        catch (MustacheSyntaxException e) { throw new RenderException($"template syntax error: {e.Message}"); }
        if (MustacheTags.DelimiterConflict(tags, inlinedAs) is not null)
            throw new RenderException("a template that uses partials cannot also change delimiters ({{=<% %>=}})");
        var partials = tags.Where(t => t.Kind == MustacheTagKind.Partial).ToList();
        if (partials.Count == 0) return text;
        var sb = new System.Text.StringBuilder();
        int pos = 0;
        foreach (var tag in partials)
        {
            string reference = tag.Value;
            if (path.Contains(reference))
                throw new RenderException($"partial cycle: {string.Join(" -> ", path.Append(reference))}");
            if (path.Count >= MaxDepth)
                throw new RenderException($"partial depth exceeded {MaxDepth}: {reference}");
            string? t = provider.Resolve(reference);
            if (t is null)
                throw new RenderException($"unresolved partial: {reference}");
            var next = new List<string>(path) { reference };
            sb.Append(text, pos, tag.Start - pos).Append(Expand(t, provider, next, reference));
            pos = tag.End;
        }
        return sb.Append(text, pos, text.Length - pos).ToString();
    }

    /// <summary>Deterministic, logic-less render of a template against a payload.</summary>
    public static string Render(RenderRequest request)
    {
        string? body = request.Template
            ?? (request.Ref is not null ? request.Provider.Resolve(request.Ref) : null);
        if (body is null)
            throw new RenderException($"unresolved ref: {request.Ref ?? "(none)"}");

        if (request.Verify is not null)
        {
            var drift = MetaObjects.Render.Verify
                .Check(body, request.Verify, new VerifyOptions { Provider = request.Provider })
                .Where(e => e.Code != MetaObjects.Render.Verify.ERR_REQUIRED_SLOT_UNUSED)
                .ToList();
            if (drift.Count > 0)
                throw new RenderException(
                    "render verify failed: " +
                    string.Join(", ", drift.Select(e => $"{e.Code} ({e.Path})")));
        }

        var startPath = request.Ref is not null ? new[] { request.Ref } : [];
        string expanded = Expand(body, request.Provider, startPath);

        var stubble = Engines.GetOrAdd(request.Format, BuildEngine).Engine;

        // Derived `has<Field>` accessors are part of the payload contract, not of the
        // caller's object — see PayloadAccessors. Injected here so a `{{#hasFoo}}` section
        // resolves the same way it does against a generated JVM payload record.
        object? view = PayloadAccessors.WithDerivedAccessors(request.Payload);
        FailOnMissingVariable(expanded, view);
        string result = stubble.Render(EngineText.Get(expanded, JoinDottedNames), view);

        if (request.MaxChars is int cap && result.Length > cap)
            throw new RenderException(
                $"render exceeded maxChars budget: {result.Length} > {cap}");

        return result;
    }

    // A variable tag whose name is ABSENT from the payload (on no frame of the context stack) is a
    // missing variable and raises the message the opt-in verify gate uses, so a typo like
    // `{{nmae}}` fails on every render path. A value that is present but null renders empty.
    // Walks the template the way the engine renders it: a section pushes its value (each element of
    // a list), an inverted section or a falsy section's body is only checked when it renders.
    private static void FailOnMissingVariable(string template, object? payload)
    {
        List<MustacheTag> tags;
        try { tags = Tags.Get(template, MustacheTags.Scan); }
        catch (MustacheSyntaxException) { return; } // the engine reports a malformed template itself
        CheckTags(tags, 0, tags.Count, [payload]);
    }

    private static void CheckTags(List<MustacheTag> tags, int from, int to, List<object?> stack)
    {
        for (int i = from; i < to; i++)
        {
            var tag = tags[i];
            switch (tag.Kind)
            {
                case MustacheTagKind.Name or MustacheTagKind.Triple or MustacheTagKind.Amp:
                    if (!TryResolve(stack, tag.Value, out _))
                        throw new RenderException($"render verify failed: {MetaObjects.Render.Verify.ERR_VAR_NOT_ON_PAYLOAD} ({tag.Value})");
                    break;
                case MustacheTagKind.Section or MustacheTagKind.Inverted:
                    int depth = 1, close = i + 1;
                    for (; close < to; close++)
                    {
                        if (tags[close].Kind is MustacheTagKind.Section or MustacheTagKind.Inverted) depth++;
                        else if (tags[close].Kind == MustacheTagKind.Close && --depth == 0) break;
                    }
                    bool found = TryResolve(stack, tag.Value, out object? value);
                    if (tag.Kind == MustacheTagKind.Inverted)
                    {
                        if (!found || IsFalsy(value)) CheckTags(tags, i + 1, close, stack);
                    }
                    else if (found && !IsFalsy(value) && value is not Delegate)
                    {
                        if (value is System.Collections.IEnumerable seq and not string and not System.Collections.IDictionary)
                        {
                            foreach (var item in seq)
                                CheckTags(tags, i + 1, close, [.. stack, item]);
                        }
                        else CheckTags(tags, i + 1, close, [.. stack, value]);
                    }
                    i = close;
                    break;
            }
        }
    }

    private static bool IsFalsy(object? v) => v switch
    {
        null or ResolvedNull => true,
        bool b => !b,
        string s => s.Length == 0,
        // JavaScript falsiness, as mustache.js reads it: 0 and NaN are falsy.
        int or long or short or sbyte or byte or uint or ulong or ushort => Convert.ToDecimal(v) == 0m,
        double d => d == 0 || double.IsNaN(d),
        float f => f == 0 || float.IsNaN(f),
        decimal m => m == 0m,
        System.Collections.IDictionary => false,
        System.Collections.IEnumerable seq => !seq.GetEnumerator().MoveNext(),
        _ => false,
    };

    /// <summary>Mustache's name lookup, as mustache.js does it: the WHOLE (possibly dotted) name is
    /// tried against each context from the innermost outward, and the first context on which the full
    /// path resolves wins. A context that has the first segment but not the rest is skipped, not a
    /// stop; a path that descends through a null does not resolve there.</summary>
    private static bool TryResolve(List<object?> stack, string name, out object? value)
    {
        value = null;
        if (name == ".") { value = stack[^1]; return true; }
        string[] segs = name.Split('.');
        for (int i = stack.Count - 1; i >= 0; i--)
        {
            if (TryWalk(stack[i], segs, out value)) return true;
        }
        return false;
    }

    private static bool TryWalk(object? ctx, string[] segs, out object? value)
    {
        value = ctx;
        foreach (string seg in segs)
        {
            if (!TryProperty(value, seg, out value)) return false;
        }
        return true;
    }

    // One property read, as JavaScript finds it: a payload member, a list's `length`, or a list's
    // index (a canonical non-negative integer, so `0` and not `01`). A dynamic object cannot say
    // which members it lacks, so every name on it is present, with the value it reads as.
    private static bool TryProperty(object? ctx, string key, out object? value)
    {
        if (ctx is System.Dynamic.IDynamicMetaObjectProvider)
        {
            value = DynamicMember(ctx, key, false)
                ?? (DeclaredMembers.Find(ctx.GetType(), key) is { } own ? DeclaredMembers.Read(own, ctx) : null);
            return true;
        }
        if (PayloadAccessors.TryLookup(ctx, key, out value)) return true;
        if (ctx is IList items and not IDictionary)
        {
            if (key == LengthProperty)
            {
                value = items.Count;
                return true;
            }
            if (TryArrayIndex(key, items.Count, out int index))
            {
                value = items[index];
                return true;
            }
        }
        return false;
    }

    private static bool TryArrayIndex(string key, int count, out int index) =>
        int.TryParse(key, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out index)
        && index.ToString(System.Globalization.CultureInfo.InvariantCulture) == key
        && index < count;

    private static readonly RendererSettingsDefaults.ValueGetterDelegate DynamicMember =
        RendererSettingsDefaults.DefaultValueGetters()[typeof(System.Dynamic.IDynamicMetaObjectProvider)];

    private const string LengthProperty = "length";

    // Stubble walks a dotted name segment by segment and STOPS at the first context that holds its
    // first segment, where mustache.js tries the whole path against each context from the innermost
    // outward. Stubble's Context is sealed, so the whole-path rule is installed through its value
    // getters instead: every dotted name the engine will look up is handed to it as ONE key, its
    // dots replaced by PathSeparator, so Stubble's own context walk (innermost outward, first hit
    // wins) asks each context for the whole path and WholePathGetter resolves it with TryWalk, the
    // same walk the missing-variable check uses. A private-use character, so no authored name holds it.
    private const char PathSeparator = '\uE000';

    private static string JoinDottedNames(string template)
    {
        List<MustacheTag> tags;
        try { tags = MustacheTags.Scan(template); }
        catch (MustacheSyntaxException) { return template; } // the engine reports a malformed template itself
        var sb = new System.Text.StringBuilder(template);
        foreach (var tag in tags)
        {
            if (tag.Kind is not (MustacheTagKind.Name or MustacheTagKind.Triple or MustacheTagKind.Amp
                or MustacheTagKind.Section or MustacheTagKind.Inverted or MustacheTagKind.Close)) continue;
            string name = tag.Value.Trim('{', '}').Trim();
            if (name.IndexOf('.') <= 0) continue; // "." and ".x" are not dotted paths to the engine either
            int at = template.IndexOf(name, tag.Start, tag.End - tag.Start, StringComparison.Ordinal);
            if (at < 0) continue;
            for (int i = at; i < at + name.Length; i++)
                if (sb[i] == '.') sb[i] = PathSeparator;
        }
        return sb.ToString();
    }

    private static object? DictionaryGetter(object value, string key, bool ignoreCase)
    {
        if (key.IndexOf(PathSeparator) >= 0) return null; // WholePathGetter resolves dotted paths
        if (!ignoreCase && value is IDictionary<string, object?> typed)
            return typed.TryGetValue(key, out object? found) ? found ?? ResolvedNull.Instance : null;
        if (value is IDictionary dict)
        {
            if (!ignoreCase)
                return dict.Contains(key) ? dict[key] ?? ResolvedNull.Instance : null;
            foreach (DictionaryEntry entry in dict)
            {
                if (entry.Key is string k && string.Equals(k, key, StringComparison.OrdinalIgnoreCase))
                    return entry.Value ?? ResolvedNull.Instance;
            }
        }
        return null;
    }

    // Every list the view carries is a List<object?> (see PayloadAccessors.Derive). A list's
    // `length` and canonical element indices are properties to a JavaScript read, and a null
    // element stops the outward context walk.
    private static object? ListGetter(object value, string key, bool ignoreCase)
    {
        if (key.IndexOf(PathSeparator) >= 0) return null; // WholePathGetter resolves dotted paths
        var list = (IList)value;
        if (key == LengthProperty) return list.Count;
        return TryArrayIndex(key, list.Count, out int index) ? list[index] ?? ResolvedNull.Instance : null;
    }

    // The getter the engine asks last, for a context of any type: what no more specific getter
    // answered is read by the same walk, so the engine sees the fields of the data and nothing else.
    private static object? WholePathGetter(object value, string key, bool ignoreCase)
    {
        if (key.IndexOf(PathSeparator) < 0) return TryProperty(value, key, out object? field) ? field : null;
        if (!TryWalk(value, key.Split(PathSeparator), out object? found)) return null; // try the next context out
        return found ?? ResolvedNull.Instance;
    }

    /// <summary>A lookup that resolved to a present null. Stubble reads a null from a getter as
    /// "not here" and moves on to the next context out; mustache.js stops at the context where the
    /// name resolved, so the null is handed over as this marker, which renders empty and is falsy.</summary>
    internal sealed class ResolvedNull
    {
        internal static readonly ResolvedNull Instance = new();
        public override string ToString() => "";
    }
}
