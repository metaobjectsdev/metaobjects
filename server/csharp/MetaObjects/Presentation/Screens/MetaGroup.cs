// Concrete node classes for `group.members` and `member.field` (ADR-0075).

using MetaObjects.Meta;
using static MetaObjects.Presentation.Screens.ScreensConstants;
using static MetaObjects.Shared.BaseTypes;

namespace MetaObjects.Presentation.Screens;

/// <summary>A named, ordered group of an object's members (<c>group.members</c>).</summary>
public class MetaGroup(TypeId typeId, string name) : MetaData(typeId, name)
{
    /// <summary>Effective <c>member.field</c> children in display order (ADR-0039: resolving).</summary>
    public IReadOnlyList<MetaMember> Members() =>
        Children()
            .Where(c => c.Type == TYPE_MEMBER && c.SubType == MEMBER_SUBTYPE_FIELD)
            .OfType<MetaMember>()
            .ToList();

    /// <summary>Effective member names in display order (ADR-0039: resolving).</summary>
    public IReadOnlyList<string> MemberNames() =>
        Children()
            .Where(c => c.Type == TYPE_MEMBER && c.SubType == MEMBER_SUBTYPE_FIELD)
            .Select(c => c.Name)
            .ToList();
}

/// <summary>One field entry inside a <c>group.members</c> (<c>member.field</c>).</summary>
public class MetaMember(TypeId typeId, string name) : MetaData(typeId, name)
{
}
