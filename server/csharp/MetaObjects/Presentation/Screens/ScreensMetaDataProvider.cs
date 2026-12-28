// The metaobjects-screens provider (ADR-0075): view groups (`group.views`, default `group`)
// on any `object.*`, and `validator.*` admitted under any `view.*`, single-sourced from embedded screens.json.

using MetaObjects.Meta;
using MetaObjects.Registry.Spec;
using static MetaObjects.Presentation.Screens.ScreensConstants;
using static MetaObjects.Shared.BaseTypes;

namespace MetaObjects.Presentation.Screens;

/// <summary>The screens pack provider (<c>metaobjects-screens</c>).</summary>
public sealed class ScreensMetaDataProvider : IMetaDataTypeProvider
{
    public static readonly IMetaDataTypeProvider Instance = new ScreensMetaDataProvider();

    public const string ProviderId = SCREENS_PROVIDER_ID;

    private static readonly Lazy<SpecMetamodelReader> Reader = new(SpecMetamodelReader.Load);

    public string Id => ProviderId;

    public string? Description =>
        "Screens (ADR-0075): named view groups (`group.views`) on objects, validators under views, places (`place.page`) at root or nested as steps, `@opens` on places, links and actions, and `@confirm` on actions.";

    public IReadOnlyList<string> Dependencies => ["metaobjects-core-types", "metaobjects-rules"];

    public void RegisterTypes(TypeRegistry registry)
    {
        SpecMetamodelReader reader = Reader.Value;
        foreach ((string type, string subType) in reader.ProviderTypes(ProviderId))
        {
            List<AttrSchema> attrs = reader.ComposedAttrs(type, subType)
                .Select(a => new AttrSchema(
                    Name: a.Name,
                    ValueType: a.SubType,
                    Required: a.Required,
                    Default: a.Default,
                    AllowedValues: a.AllowedValues?.Cast<object>().ToList(),
                    IsArray: a.IsArray,
                    Ref: a.Ref,
                    Names: a.Names))
                .ToList();
            List<ChildRule> rules = reader.StructuralChildren(type, subType)
                .Select(sc => new ChildRule(sc.ChildType, sc.ChildSubType, sc.ChildName, sc.Min, sc.Max, sc.MaxIsNull, sc.Named))
                .ToList();
            rules.Insert(0, new ChildRule(TYPE_ATTR, CHILD_RULE_WILDCARD, CHILD_RULE_WILDCARD));
            IReadOnlyList<string> parents = reader.ParentsOf(type, subType);
            Func<TypeId, string, MetaData> factory = type switch
            {
                TYPE_GROUP => (tid, n) => new MetaGroup(tid, n),
                TYPE_PLACE => (tid, n) => new MetaPlace(tid, n),
                _ => throw new InvalidOperationException($"Unexpected screens type: {type}.{subType}"),
            };
            registry.Register(new TypeDefinition(
                typeId: new TypeId(type, subType),
                description: $"{type}.{subType}",
                childRules: rules,
                factory: factory,
                attributes: attrs,
                parents: parents.Count > 0 ? parents : null));
        }

        registry.ApplyProviderExtends(
            reader,
            ProviderId,
            new Dictionary<string, IReadOnlyList<string>>(StringComparer.Ordinal));

        registry.SetDefaultSubType(TYPE_GROUP, GROUP_SUBTYPE_VIEWS);
        registry.SetDefaultSubType(TYPE_PLACE, PLACE_SUBTYPE_PAGE);
    }
}
