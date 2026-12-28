// Call-timers setting: `timers` in `.metaobjects/config.json`, carried on the loaded root
// beside `api` and read through `TimersSettings.Of`. Nothing about timers is metadata: absent
// or `{ "generate": false }` means off, and off leaves generated code byte-identical.

namespace MetaObjects.Meta;

/// <summary>The project's <c>timers</c> block (<c>timers.generate</c>). Absent or false is off.</summary>
public sealed record TimersSettings(bool Generate = false)
{
    /// <summary>Default when <c>timers</c> is absent from <c>.metaobjects/config.json</c>: off.</summary>
    public static readonly TimersSettings Default = new(false);

    /// <summary>The setting the tree <paramref name="node"/> belongs to carries, else <see cref="Default"/>.</summary>
    public static TimersSettings Of(MetaData node) =>
        node.Root() is MetaRoot root ? root.Timers : Default;
}
