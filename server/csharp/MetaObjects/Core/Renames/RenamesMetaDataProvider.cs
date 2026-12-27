// The metaobjects-renames provider (ADR-0076): the universal @renamedFrom attribute. Its
// documentation comes from the embedded renames.json (ApplySpecDescriptions).

using static MetaObjects.Core.Attr.AttrConstants;
using static MetaObjects.Core.Renames.RenamesConstants;

namespace MetaObjects.Core.Renames;

/// <summary>The rename record provider (<c>metaobjects-renames</c>).</summary>
public sealed class RenamesMetaDataProvider : IMetaDataTypeProvider
{
    public static readonly IMetaDataTypeProvider Instance = new RenamesMetaDataProvider();

    public string Id => RENAMES_PROVIDER_ID;

    public string? Description => "The rename record: the universal @renamedFrom attribute, accepted on every metatype.";

    public IReadOnlyList<string> Dependencies => ["metaobjects-core-types"];

    public void RegisterTypes(TypeRegistry registry) =>
        registry.RegisterCommonAttrs([new AttrSchema(ATTR_RENAMED_FROM, ATTR_SUBTYPE_PROPERTIES, Required: false)]);
}
