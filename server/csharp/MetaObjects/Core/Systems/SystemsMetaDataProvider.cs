// The metaobjects-systems-core pack (ADR-0070): organization, system, app, build, resource,
// role and grant, the document and search sources, and @resource on source.rdb. Its own provider, in the default bundle so every port loads it. The whole
// vocabulary is declared in the embedded systems.json (attrs, child cardinality, the
// reference facets on @owner / @runsAs / @memberOf / @heldBy, and the `extends` that admits
// organization.company and system.software under metadata.root); this provider only
// lowers that data. Mirrors the TS systemsCoreProvider.

using MetaObjects.Meta;
using MetaObjects.Registry.Spec;
using static MetaObjects.Shared.BaseTypes;

namespace MetaObjects.Core.Systems;

/// <summary>The systems vocabulary node: no subtype carries behaviour of its own.</summary>
public class MetaSystemsNode(TypeId typeId, string name) : MetaData(typeId, name)
{
}

/// <summary>The systems pack provider (<c>metaobjects-systems-core</c>).</summary>
public sealed class SystemsMetaDataProvider : IMetaDataTypeProvider
{
    /// <summary>The shared singleton — composed into the default registry.</summary>
    public static readonly IMetaDataTypeProvider Instance = new SystemsMetaDataProvider();

    /// <summary>The provider id — matches systems.json's <c>"provider"</c> field.</summary>
    public const string ProviderId = "metaobjects-systems-core";

    private static readonly Lazy<SpecMetamodelReader> Reader = new(SpecMetamodelReader.Load);

    public string Id => ProviderId;

    public string? Description =>
        "Systems (ADR-0070, experimental): organization, system.software, app (service, client, job), build.image, resource, role, grant and credential, and the resource reference on source.rdb, source.document and source.search.";

    public IReadOnlyList<string> Dependencies => ["metaobjects-core-types"];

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
            registry.Register(new TypeDefinition(
                typeId: new TypeId(type, subType),
                description: $"{type}.{subType}",
                childRules: rules,
                // source.document and source.search are sources: MetaSource backs them, as
                // it backs core's source subtypes.
                factory: type == TYPE_SOURCE
                    ? (Func<TypeId, string, MetaData>)((tid, n) => new MetaSource(tid, n))
                    : (tid, n) => new MetaSystemsNode(tid, n),
                attributes: attrs));
        }

        registry.ApplyProviderExtends(
            reader,
            ProviderId,
            new Dictionary<string, IReadOnlyList<string>>(StringComparer.Ordinal));

        // ADR-0070 Amendment 5: the whole-model rules `verify` runs over this vocabulary.
        registry.RegisterModelRule(SystemsRules.ApisRule);
        registry.RegisterModelRule(SystemsRules.ExtractsRule);
        registry.RegisterModelRule(SystemsRules.SchedulesRule);
        registry.RegisterModelRule(SystemsRules.SecurityRule);
        registry.RegisterModelRule(SystemsRules.TriggersRule);
    }
}
