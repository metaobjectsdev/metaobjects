using System.Globalization;
using System.Text.RegularExpressions;

namespace MetaObjects.Render.Extract;

/// <summary>The patterns that find markup in a reply, each built once.</summary>
internal sealed class TagPatterns
{
    // tag name + everything up to the closing '>' (attributes and/or a trailing '/' for a
    // self-closing tag). Non-greedy so the first '>' closes the open tag.
    private const string OpenTagPattern = @"<([A-Za-z_][A-Za-z0-9_]*)([^>]*?)>";
    // a closing tag. Used to spot a STRAY close (of an element whose open never appeared in
    // the body) — LLMs commonly end a block with the wrong tag.
    private const string CloseTagPattern = @"</([A-Za-z_][A-Za-z0-9_]*)\s*>";

    private static readonly TagPatterns Exact = new(RegexOptions.None);

    // A pattern that ignores case takes its case rules from the culture it is BUILT under, so one
    // built for a caller in one culture must not answer a caller in another.
    private static readonly BoundedCache<string, TagPatterns> AnyCase = new();

    private readonly RegexOptions _options;
    private readonly BoundedCache<string, Regex> _open = new(), _close = new(), _openStart = new();

    private TagPatterns(RegexOptions options)
    {
        _options = options;
        AnyOpen = new Regex(OpenTagPattern, options);
        AnyClose = new Regex(CloseTagPattern, options);
    }

    internal static TagPatterns For(bool caseInsensitive) => caseInsensitive
        ? AnyCase.Get(CultureInfo.CurrentCulture.Name, _ => new TagPatterns(RegexOptions.IgnoreCase))
        : Exact;

    /// <summary>The open tag of any element: its name, then the rest of the tag.</summary>
    internal Regex AnyOpen { get; }

    /// <summary>The close tag of any element.</summary>
    internal Regex AnyClose { get; }

    /// <summary>The whole open tag of <paramref name="name"/>.</summary>
    internal Regex Open(string name) =>
        _open.Get(name, n => new Regex($"<{Regex.Escape(n)}(\\s[^>]*)?>", _options));

    /// <summary>The close tag of <paramref name="name"/>.</summary>
    internal Regex Close(string name) =>
        _close.Get(name, n => new Regex($"</{Regex.Escape(n)}\\s*>", _options));

    /// <summary>The start of an open tag of <paramref name="name"/>, up to the end of the name.</summary>
    internal Regex OpenStart(string name) =>
        _openStart.Get(name, n => new Regex($"<{Regex.Escape(n)}(?=[\\s/>])", _options));

    /// <summary>The most patterns any one of this set's caches holds.</summary>
    internal int Held => Math.Max(_open.Count, Math.Max(_close.Count, _openStart.Count));
}
