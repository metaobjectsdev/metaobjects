// ADR-0075 — reserved `create` and `update` view groups and view-level validators for server
// codegen (ContractTypesGenerator and RoutesGenerator). Lives in the root MetaObjects.Codegen
// engine namespace so both packaged and ejected generators share the exact same resolution and
// validation rules.

using MetaObjects.Codegen.Generators;
using MetaObjects.Meta;
using MetaObjects.Persistence.Db;
using MetaObjects.Presentation.Screens;
using static MetaObjects.Core.Field.FieldConstants;
using static MetaObjects.Core.Identity.IdentityConstants;
using static MetaObjects.Core.Validator.ValidatorConstants;
using static MetaObjects.Presentation.Screens.ScreensConstants;
using static MetaObjects.Shared.BaseTypes;

namespace MetaObjects.Codegen;

/// <summary>Resolved reserved <c>create</c> or <c>update</c> view group for an entity (ADR-0075).</summary>
public sealed record WriteGroupResolution(
    bool Explicit,
    IReadOnlySet<string>? AllowedFields,
    IReadOnlyDictionary<string, IReadOnlyList<MetaValidator>> ViewValidatorsByField)
{
    public static readonly WriteGroupResolution Empty =
        new(false, null, new Dictionary<string, IReadOnlyList<MetaValidator>>(StringComparer.Ordinal));
}

/// <summary>Resolves reserved <c>create</c>/<c>update</c> view groups and enforces §5.2 required-field coverage.</summary>
public static class WriteGroups
{
    public static bool HasExplicitGroup(MetaObject entity, string verb) =>
        entity.Children().Any(c =>
            c.Type == TYPE_GROUP && c.SubType == GROUP_SUBTYPE_VIEWS && c.Name == verb);

    public static WriteGroupResolution Resolve(MetaObject entity, string verb)
    {
        if (!entity.IsEntity() || entity.IsReadOnlyProjection())
            return WriteGroupResolution.Empty;

        var isExplicit = HasExplicitGroup(entity, verb);
        var entries = MetaGroups.GroupViews(entity, verb);
        var allowed = isExplicit ? new HashSet<string>(StringComparer.Ordinal) : null;
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var viewValidators = new Dictionary<string, IReadOnlyList<MetaValidator>>(StringComparer.Ordinal);

        foreach (var entry in entries)
        {
            if (entry.Field is null) continue;
            var name = entry.Field.Name;
            allowed?.Add(name);
            if (!seen.Add(name)) continue; // First occurrence takes input and supplies its view validators (§3.3).
            if (entry.View is not null)
            {
                var vals = entry.View.Children().OfType<MetaValidator>().ToList();
                if (vals.Count > 0)
                    viewValidators[name] = vals;
            }
        }

        return new WriteGroupResolution(isExplicit, allowed, viewValidators);
    }

    public static bool HasRequiredValidator(IReadOnlyList<MetaValidator>? validators) =>
        validators is not null && validators.Any(v => v.SubType == VALIDATOR_SUBTYPE_REQUIRED);

    /// <summary>
    /// Refuses an explicit <c>create</c> group on a concrete entity that omits a required caller-supplied
    /// field with no default or generated value (ADR-0075 §5.2).
    /// </summary>
    public static void CheckCreateGroupRequiredFields(
        MetaObject entity, WriteGroupResolution createGroup, MetaRoot root)
    {
        if (!createGroup.Explicit || createGroup.AllowedFields is null) return;
        if (!entity.IsEntity() || entity.IsAbstract || entity.IsReadOnlyProjection()) return;

        var pk = entity.PrimaryIdentity() as MetaPrimaryIdentity;
        var autoGenPk = pk is { Generation: GENERATION_INCREMENT or GENERATION_UUID }
            ? pk.Fields.ToHashSet(StringComparer.Ordinal)
            : new HashSet<string>(StringComparer.Ordinal);
        var assignedPk = (entity.PrimaryIdentity()?.Fields ?? [])
            .Where(n => !autoGenPk.Contains(n))
            .ToHashSet(StringComparer.Ordinal);
        var discField = TphPlanBuilder.DiscriminatorRoot(entity) is { } discRoot
            ? TphPlanBuilder.For(discRoot, root)?.DiscriminatorField
            : null;

        foreach (var f in entity.Fields())
        {
            if (createGroup.AllowedFields.Contains(f.Name)) continue;
            if (autoGenPk.Contains(f.Name)) continue;
            if (f.IsReadOnlyMutability || f.IsDerived()) continue;
            if (discField is not null && f.Name == discField) continue;
            if (f.AutoSet is not null) continue;
            if (f.Attr(FIELD_ATTR_FORM_EXCLUDE) is true || InstanceArtifacts.IsCredentialField(f)) continue;
            if (DatabaseDefault.HasStartingValue(f)) continue;
            if (f.IsRequired || assignedPk.Contains(f.Name))
            {
                throw new InvalidOperationException(
                    $"Entity \"{entity.Name}\" omits required field \"{f.Name}\" from its \"create\" group with no default or generated value.");
            }
        }
    }
}
