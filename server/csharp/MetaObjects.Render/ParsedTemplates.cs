using Stubble.Core.Classes;
using Stubble.Core.Parser;
using Stubble.Core.Parser.Interfaces;
using Stubble.Core.Tokens;

namespace MetaObjects.Render;

/// <summary>
/// The parser of one engine, which keeps the templates it parsed. Stubble's own cached parser checks
/// its size without a lock, so renders that overlap can leave it above its limit for good.
/// </summary>
internal sealed class ParsedTemplates : IMustacheParser
{
    private readonly record struct Key(string Text, string? Open, string? Close, int LineIndent);

    private readonly BoundedCache<Key, MustacheTemplate> _parsed = new();

    internal int Count => _parsed.Count;

    public MustacheTemplate Parse(string text, Tags? startingTags = null, int lineIndent = 0, ParserPipeline? pipeline = null) =>
        _parsed.Get(new Key(text, startingTags?.StartTag, startingTags?.EndTag, lineIndent),
            _ => MustacheParser.Parse(text, startingTags, lineIndent, pipeline));
}
