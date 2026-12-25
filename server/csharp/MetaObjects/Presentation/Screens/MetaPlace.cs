// Concrete node class for `place.page` (screens flows).

using MetaObjects.Meta;
using static MetaObjects.Presentation.Screens.ScreensConstants;
using static MetaObjects.Shared.BaseTypes;

namespace MetaObjects.Presentation.Screens;

/// <summary>A hand-written screen (<c>place.page</c>, written <c>place</c>) or a step inside another place.</summary>
public sealed class MetaPlace : MetaData
{
    public MetaPlace(TypeId typeId, string name) : base(typeId, name) { }

    /// <summary>Effective <c>@opens</c> place names of this place, in declaration order (ADR-0039: resolving).</summary>
    public IReadOnlyList<string> Opens()
    {
        var raw = Attr(PLACE_ATTR_OPENS);
        if (raw is IEnumerable<string> sl) return sl.ToList();
        if (raw is IEnumerable<object?> ol) return ol.OfType<string>().ToList();
        return [];
    }

    /// <summary>Effective nested step <c>place.page</c> children of this place, in declaration order.</summary>
    public IReadOnlyList<MetaPlace> Steps() =>
        Children().Where(c => c.Type == TYPE_PLACE && c.SubType == PLACE_SUBTYPE_PAGE).OfType<MetaPlace>().ToList();
}
