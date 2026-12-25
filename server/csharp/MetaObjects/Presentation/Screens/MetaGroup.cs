// Concrete node class for `group.views` (ADR-0075).

using MetaObjects.Meta;
using static MetaObjects.Presentation.Screens.ScreensConstants;

namespace MetaObjects.Presentation.Screens;

/// <summary>A named, ordered view group (<c>group.views</c>) on an <c>object.*</c>.</summary>
public class MetaGroup(TypeId typeId, string name) : MetaData(typeId, name)
{
    /// <summary>Effective <c>@views</c> entries in display order (ADR-0039: resolving).</summary>
    public IReadOnlyList<string> Views()
    {
        var raw = Attr(GROUP_ATTR_VIEWS);
        if (raw is IEnumerable<string> sl) return sl.ToList();
        if (raw is IEnumerable<object?> ol) return ol.OfType<string>().ToList();
        return [];
    }
}
