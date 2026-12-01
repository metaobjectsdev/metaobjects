// With package namespaces on, a generated file sits in a namespace derived from a metadata package,
// so a package segment can shadow a framework namespace (`acme::app::system` derives `Acme.App.System`,
// and a bare `System.Text.Json` inside `Acme.App` resolves into that namespace: CS0234). Every generator
// therefore spells a framework reference through CSharpNaming.Framework / FrameworkPrefix, so its output
// is right as written (ADR-0063: the writer owns the text; nothing rewrites it afterwards).
//
// This is the check that stays behind: the runner names a file that still writes a BARE framework
// reference where a generated namespace actually shadows it, which is an owned generator written before
// the prefix, or a reference spelled by hand. It finds the references with a small C# lexer, so line and
// block comments, regular, verbatim, interpolated and raw string literals and char literals are not
// code; the holes of a regular or verbatim interpolated string are. A using, global using, namespace
// or preprocessor line is not a reference: it resolves from the global namespace.

using System.Text;
using System.Text.RegularExpressions;

namespace MetaObjects.Codegen;

/// <summary>Finds bare <c>System.</c> / <c>Microsoft.</c> references in generated C#, and the ones a
/// generated namespace shadows.</summary>
public static class FrameworkQualifier
{
    private static readonly Regex NamespaceDecl = new(@"^[ \t]*namespace[ \t]+([A-Za-z_][\w.]*)", RegexOptions.Multiline | RegexOptions.CultureInvariant);

    /// <summary>
    /// One warning per generated C# file that writes a bare framework reference a generated namespace
    /// shadows: a namespace of the run with a <c>System</c> or <c>Microsoft</c> segment whose parent
    /// encloses the file's namespace. Nothing when no namespace of the run has such a segment, so a
    /// bare reference that still compiles is never reported.
    /// </summary>
    public static IReadOnlyList<string> ShadowWarnings(IEnumerable<(string Generator, string Path, string Content)> files)
    {
        var cs = files.Where(f => f.Path.EndsWith(".cs", StringComparison.Ordinal)).ToList();
        // Each shadowing namespace's parent, by the framework root it shadows.
        var shadows = new List<(string Parent, string Root)>();
        foreach (var ns in cs.SelectMany(f => NamespaceDecl.Matches(f.Content).Select(m => m.Groups[1].Value)).Distinct(StringComparer.Ordinal))
        {
            var segs = ns.Split('.');
            for (var k = 1; k < segs.Length; k++)
                if (segs[k] is "System" or "Microsoft")
                    shadows.Add((string.Join('.', segs[..k]), segs[k]));
        }
        if (shadows.Count == 0) return [];
        var warnings = new List<string>();
        foreach (var f in cs)
        {
            var spaces = NamespaceDecl.Matches(f.Content).Select(m => m.Groups[1].Value).ToList();
            var roots = shadows
                .Where(sh => spaces.Any(ns => ns == sh.Parent || ns.StartsWith(sh.Parent + ".", StringComparison.Ordinal)))
                .Select(sh => sh.Root).ToHashSet(StringComparer.Ordinal);
            if (roots.Count == 0) continue;
            var bare = BareReferences(f.Content).Where(r => roots.Contains(r.Root)).ToList();
            if (bare.Count == 0) continue;
            var first = bare[0];
            warnings.Add(
                $"{f.Generator}: {f.Path}:{first.Line} writes a bare framework reference ({first.Root}.…) " +
                $"that a generated namespace shadows{(bare.Count > 1 ? $" ({bare.Count} in the file)" : "")}; " +
                "it will not compile (CS0234). Spell it through CSharpNaming.Framework(config, name) or the " +
                "generator's Fx prefix, or write global::.");
        }
        return warnings;
    }

    /// <summary>Each bare framework reference in code in <paramref name="src"/>: its 1-based line and
    /// its root (<c>System</c> or <c>Microsoft</c>).</summary>
    public static IReadOnlyList<(int Line, string Root)> BareReferences(string src)
    {
        var q = Qualify(src);
        var hits = new List<(int, string)>();
        int i = 0, k = 0, line = 1;
        while (i < src.Length)
        {
            if (k < q.Length && q[k] == src[i]) { if (src[i] == '\n') line++; i++; k++; continue; }
            // Qualify only ever inserts "global::" before a reference.
            hits.Add((line, src[i] == 'S' ? "System" : "Microsoft"));
            k += "global::".Length;
        }
        return hits;
    }

    /// <summary><paramref name="src"/> with every bare framework reference in code <c>global::</c>-qualified:
    /// the lexer <see cref="BareReferences"/> reads with.</summary>
    public static string Qualify(string src)
    {
        var sb = new StringBuilder(src.Length + 256);
        var i = 0;
        Code(src, ref i, sb, inHole: false);
        return sb.ToString();
    }

    private static bool AtLineStart(string s, int i)
    {
        for (var k = i - 1; k >= 0 && s[k] != '\n'; k--)
            if (s[k] != ' ' && s[k] != '\t' && s[k] != '\r') return false;
        return true;
    }

    private static bool Word(char c) => char.IsLetterOrDigit(c) || c == '_';

    // Copies code from i; in a hole, returns at the closing brace that matches the hole's opening one.
    private static void Code(string s, ref int i, StringBuilder sb, bool inHole)
    {
        var depth = 0;
        while (i < s.Length)
        {
            var c = s[i];
            if (AtLineStart(s, i) && (UsingDirective(s, i) || Starts(s, i, "global using ") || Starts(s, i, "namespace ") || s[i] == '#') && !inHole)
            {
                var eol = s.IndexOf('\n', i);
                if (eol < 0) eol = s.Length;
                sb.Append(s, i, eol - i);
                i = eol;
                continue;
            }
            if (c == '/' && i + 1 < s.Length && s[i + 1] == '/')
            {
                var eol = s.IndexOf('\n', i);
                if (eol < 0) eol = s.Length;
                sb.Append(s, i, eol - i);
                i = eol;
                continue;
            }
            if (c == '/' && i + 1 < s.Length && s[i + 1] == '*')
            {
                var end = s.IndexOf("*/", i + 2, StringComparison.Ordinal);
                end = end < 0 ? s.Length : end + 2;
                sb.Append(s, i, end - i);
                i = end;
                continue;
            }
            if (c == '\'')
            {
                var j = i + 1;
                while (j < s.Length && s[j] != '\'' && s[j] != '\n') j += s[j] == '\\' ? 2 : 1;
                j = Math.Min(j + 1, s.Length);
                sb.Append(s, i, j - i);
                i = j;
                continue;
            }
            if (c is '"' or '$' or '@' && StringStart(s, i, out var dollars, out var verbatim, out var quotes))
            {
                String(s, ref i, sb, dollars, verbatim, quotes);
                continue;
            }
            if (inHole)
            {
                if (c == '{') depth++;
                else if (c == '}')
                {
                    if (depth == 0) return;
                    depth--;
                }
            }
            if ((c == 'S' || c == 'M') && (i == 0 || !(Word(s[i - 1]) || s[i - 1] is '.' or ':' or '@'))
                && (Starts(s, i, "System.") || Starts(s, i, "Microsoft."))
                && i + (c == 'S' ? 7 : 10) < s.Length && char.IsUpper(s[i + (c == 'S' ? 7 : 10)]))
                sb.Append("global::");
            sb.Append(c);
            i++;
        }
    }

    private static bool Starts(string s, int i, string t) => string.CompareOrdinal(s, i, t, 0, t.Length) == 0;

    // True when a `using` at i is a directive; `using var x = ..`, `using (..)` and the
    // explicit-type `using System.IO.StringReader r = ..` are statements. A directive
    // (`using Foo;`, `using Foo = ..`, `using static ..`) carries at most one token between
    // `using` and its terminator (`=` or `;`), a statement's declaration two or more.
    private static bool UsingDirective(string s, int i)
    {
        if (!Starts(s, i, "using ")) return false;
        var j = i + 6;
        while (j < s.Length && (s[j] == ' ' || s[j] == '\t')) j++;
        if (j >= s.Length) return true;
        if (s[j] == '(') return false;
        if (Starts(s, j, "static") && (j + 6 >= s.Length || !Word(s[j + 6]))) return true;
        var tokens = 0;
        while (j < s.Length && s[j] != '=' && s[j] != ';' && s[j] != '\n')
        {
            if (s[j] == ' ' || s[j] == '\t') { j++; continue; }
            tokens++;
            while (j < s.Length && s[j] != ' ' && s[j] != '\t' && s[j] != '=' && s[j] != ';' && s[j] != '\n') j++;
        }
        if (j >= s.Length || s[j] == '\n') return true;
        return tokens <= 1;
    }

    // A string literal opens here: a run of $ and @ then quotes, or a bare quote.
    private static bool StringStart(string s, int i, out int dollars, out bool verbatim, out int quotes)
    {
        dollars = 0; verbatim = false; quotes = 0;
        var j = i;
        while (j < s.Length && (s[j] == '$' || s[j] == '@'))
        {
            if (s[j] == '$') dollars++; else verbatim = true;
            j++;
        }
        if (j >= s.Length || s[j] != '"') return false;
        while (j + quotes < s.Length && s[j + quotes] == '"') quotes++;
        // `""` is an empty regular string, not the start of a raw one.
        if (quotes == 2) quotes = 1;
        return true;
    }

    private static void String(string s, ref int i, StringBuilder sb, int dollars, bool verbatim, int quotes)
    {
        while (s[i] != '"') sb.Append(s[i++]);
        if (quotes >= 3)
        {
            // Raw: ends at the same number of quotes; copied through whole (holes included).
            var close = new string('"', quotes);
            var end = s.IndexOf(close, i + quotes, StringComparison.Ordinal);
            end = end < 0 ? s.Length : end + quotes;
            sb.Append(s, i, end - i);
            i = end;
            return;
        }
        sb.Append('"');
        i++;
        while (i < s.Length)
        {
            var c = s[i];
            if (c == '"')
            {
                if (verbatim && i + 1 < s.Length && s[i + 1] == '"') { sb.Append("\"\""); i += 2; continue; }
                sb.Append('"');
                i++;
                return;
            }
            if (c == '\\' && !verbatim) { sb.Append(c); if (i + 1 < s.Length) sb.Append(s[i + 1]); i += 2; continue; }
            if (dollars > 0 && c == '{')
            {
                if (i + 1 < s.Length && s[i + 1] == '{') { sb.Append("{{"); i += 2; continue; }
                sb.Append('{');
                i++;
                Code(s, ref i, sb, inHole: true);
                if (i < s.Length) { sb.Append('}'); i++; }
                continue;
            }
            sb.Append(c);
            i++;
        }
    }
}
