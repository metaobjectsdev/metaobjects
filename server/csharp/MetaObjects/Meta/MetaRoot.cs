// MetaRoot — concrete node class for the type=metadata root node.
//
// Ported 1:1 from typescript/packages/metadata/src/meta/meta-root.ts.

namespace MetaObjects.Meta;

/// <summary>
/// Concrete node class for the <c>metadata.root</c> node.
/// Extends <see cref="MetaData"/> directly: no model wrapper, no metaOf() indirection.
/// </summary>
public class MetaRoot(TypeId typeId, string name) : MetaData(typeId, name)
{
    /// <summary>
    /// The project's physical-naming rules (<c>naming</c> in <c>.metaobjects/config.json</c>,
    /// ADR-0058). Set by the project-aware load (<see cref="MetaObjects.Config.MetadataLocation"/>),
    /// read by every name resolver through <see cref="PhysicalNaming.Of"/>. A tree loaded with
    /// no project — or built via <c>MetaDataLoader.FromUris</c> with no project-aware
    /// wrapper — keeps the default. <c>FromDirectory</c> reads the project's config itself.
    /// </summary>
    public PhysicalNaming PhysicalNaming { get; set; } = PhysicalNaming.Default;

    /// <summary>
    /// The project's wire-format setting (<c>wire</c> in <c>.metaobjects/config.json</c>,
    /// ADR-0019 Amendment 2), set by the same project-aware load as <see cref="PhysicalNaming"/>
    /// and read by codegen through <see cref="MetaObjects.Meta.WireFormat.Of"/>. A tree loaded with
    /// no project keeps the native default.
    /// </summary>
    public WireFormat WireFormat { get; set; } = WireFormat.Default;

    /// <summary>The project's <c>api</c> block (<c>api.pagination</c>, <c>api.unknownFields</c>), set by the same
    /// project-aware load as <see cref="WireFormat"/> and read by codegen through <see cref="ApiSettings.Of"/>.</summary>
    public ApiSettings Api { get; set; } = ApiSettings.Default;

    /// <summary>The project's <c>timers</c> block (<c>timers.generate</c>), set by the same project-aware load
    /// as <see cref="Api"/> and read by codegen through <see cref="TimersSettings.Of"/>.</summary>
    public TimersSettings Timers { get; set; } = TimersSettings.Default;

    /// <summary>ADR-0072 — whether the project sets <c>tenancy</c>, set by the same project-aware load as
    /// <see cref="Api"/>. Codegen then refuses the generators that read and write rows.</summary>
    public bool TenancySet { get; set; }

    /// <summary>ADR-0066 — the project's business-rules settings (<c>rules</c> and <c>verify</c> in
    /// <c>.metaobjects/config.json</c>), set by the same project-aware load as <see cref="WireFormat"/>.
    /// Codegen reads <c>rules.lifecycle.commands</c> from here to know which transitions derive a
    /// command. A tree loaded with no project keeps every default.</summary>
    public MetaObjects.Config.RulesSettings Rules { get; set; } = MetaObjects.Config.RulesSettings.Default;

    /// <summary>
    /// The project's enum storage defaults (<c>enums</c> in <c>.metaobjects/config.json</c>), set by
    /// the same project-aware load as <see cref="PhysicalNaming"/> and read through
    /// <see cref="MetaObjects.Meta.EnumDefaults.Of"/>. A tree loaded with no project has none.
    /// </summary>
    public EnumDefaults EnumDefaults { get; set; } = EnumDefaults.Default;

    /// <summary>
    /// FR-023 — what the project imports from metadata dependencies, set by the same project-aware load
    /// as <see cref="PhysicalNaming"/>. Null for a tree loaded with no project (nothing is imported).
    /// Imported objects load so the project's own model resolves against them, but
    /// <see cref="InScope"/> drops them from every action surface unless the project names their package.
    /// </summary>
    public MetaObjects.Config.ImportScope? ImportScope { get; set; }

    /// <summary>
    /// Does <paramref name="obj"/> belong to this project's own action surface (codegen, the requirement
    /// ledger's denominator)? False for an object a dependency owns, unless the project's
    /// <c>scope.include</c> names its package. Always true when nothing is imported.
    /// </summary>
    public bool InScope(MetaData obj) => !IsReference(obj) && (ImportScope?.InScope(obj.ResolutionKey()) ?? true);

    /// <summary>
    /// The resolution keys of the top-level nodes only REFERENCE sources declare
    /// (<c>{ "path": ..., "reference": true }</c> in <c>.metaobjects/config.json</c>). They load and resolve
    /// like any node, and no generator emits them: another run owns them. Set by the project-aware load;
    /// empty for a tree loaded with no reference source.
    /// </summary>
    public IReadOnlySet<string> ReferenceNodes { get; set; } = new HashSet<string>(StringComparer.Ordinal);

    /// <summary>
    /// The whole-model rules the load that built this tree registered, in registration order
    /// (<see cref="TypeRegistry.RegisterModelRule"/>). <c>verify</c>'s model-rules gate runs them.
    /// </summary>
    public IReadOnlyList<RegisteredModelRule> ModelRules { get; set; } = [];

    /// <summary>Is <paramref name="obj"/> a reference node (<see cref="ReferenceNodes"/>)?</summary>
    public bool IsReference(MetaData obj) => ReferenceNodes.Count > 0 && ReferenceNodes.Contains(obj.ResolutionKey());

    /// <summary>Object entities defined at this root level.</summary>
    public IReadOnlyList<MetaObject> Objects()
    {
        return Cached("objects", () =>
            (IReadOnlyList<MetaObject>)OwnChildren()
                .Where(c => c is MetaObject)
                .Cast<MetaObject>()
                .ToArray());
    }

    /// <summary>Abstract / package-level fields defined at root (rare; e.g. shared id fields).</summary>
    public IReadOnlyList<MetaField> Fields()
    {
        return Cached("fields", () =>
            (IReadOnlyList<MetaField>)OwnChildren()
                .Where(c => c is MetaField)
                .Cast<MetaField>()
                .ToArray());
    }

    /// <summary>Templates (<c>template.*</c>) defined at this root level (own children only).</summary>
    public IReadOnlyList<MetaData> RootTemplates()
    {
        return Cached("templates", () =>
            (IReadOnlyList<MetaData>)OwnChildren()
                .Where(c => c.Type == TYPE_TEMPLATE)
                .ToArray());
    }

    /// <summary>
    /// Find an object by name, or by a canonical reference (ADR-0059): a value with a package
    /// separator (<c>acme::Program</c>, <c>::Program</c>) binds the object whose resolution key
    /// matches exactly. A bare name matches a root-level child by name, as before.
    /// </summary>
    public MetaObject? FindObject(string name)
    {
        return Cached($"findObject:{name}", () =>
        {
            if (name.Contains(PACKAGE_SEPARATOR, StringComparison.Ordinal))
                return NamingRefs.LookupCanonical(this, name, TYPE_OBJECT) as MetaObject;
            var child = OwnChildByTypeAndName(TYPE_OBJECT, name);
            return child as MetaObject;
        });
    }
}
