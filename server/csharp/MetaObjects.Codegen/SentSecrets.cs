// What a generated answer leaves out, and the answers no C# generator may write: the twin of the
// @secret half of TypeScript's api-surface.ts.

using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using MetaObjects.Meta;
using static MetaObjects.Core.Field.FieldConstants;
using static MetaObjects.Core.Object.ObjectConstants;

namespace MetaObjects.Codegen;

/// <summary>
/// A route strips the credential fields of the ROW it sends. An object inside that row, and an
/// operation's <c>object.value</c> answer, is sent whole, so a <c>@secret</c> member there, at any
/// depth, in a list or a map, would be sent. Only a generator that sends the object asks: the model
/// loads, and every generator that sends nothing still runs. Every read resolves (ADR-0039).
/// </summary>
public static class SentSecrets
{
    /// <summary>Refuse an answer of <paramref name="objects"/>' rows that would carry a <c>@secret</c> member.
    /// A TPH base's rows are its subtypes' too, so those are judged with it.</summary>
    /// <param name="subject">Who answers: <c>"Account"</c>, <c>"Team.accounts"</c> or <c>operation "getGrant"</c>.</param>
    public static void Refuse(string subject, MetaObject answered, MetaRoot root)
    {
        var objects = Rows(answered, root);
        var stripped = HiddenFields(answered, root).Select(f => f.Name).ToHashSet(StringComparer.Ordinal);
        foreach (var obj in objects)
        {
            var whole = obj.SubType == OBJECT_SUBTYPE_VALUE;
            // A row is not marked seen: the same entity held inside it is sent whole, so it is still judged.
            var seen = new HashSet<string>(StringComparer.Ordinal);
            if (whole) seen.Add(obj.ResolutionKey());
            foreach (var field in obj.Fields())
                if (whole || !stripped.Contains(field.Name))
                    RefuseMember(subject, obj, field, obj.Name, whole, seen);
        }
    }

    /// <summary>The credential fields an answer of <paramref name="answered"/> leaves out: its own, its TPH
    /// subtypes', and any a sibling in its hierarchy marks. None for a value object, which is sent whole.</summary>
    public static IReadOnlyList<MetaField> HiddenFields(MetaObject answered, MetaRoot root)
    {
        if (answered.SubType == OBJECT_SUBTYPE_VALUE) return [];
        var hierarchy = TphPlanBuilder.HierarchyCredentialNames(answered, root);
        return Rows(answered, root).SelectMany(o => o.Fields())
            .Where(f => InstanceArtifacts.IsCredentialField(f) || hierarchy.Contains(f.Name))
            .DistinctBy(f => f.Name, StringComparer.Ordinal).ToList();
    }

    private static List<MetaObject> Rows(MetaObject answered, MetaRoot root) =>
        (TphPlanBuilder.For(answered, root)?.Subtypes.Select(st => st.Entity) ?? []).Prepend(answered).ToList();

    private static void RefuseMember(string subject, MetaObject owner, MetaField field, string path, bool whole, HashSet<string> seen)
    {
        var at = $"{path}.{field.Name}";
        if (whole && field.Attr(FIELD_ATTR_SECRET) is true)
            throw new InvalidOperationException(
                $"{subject} would send the @secret member \"{field.Name}\" of \"{owner.Name}\" ({at}): an object inside " +
                "an answer, or a value object, is sent whole. Move the secret to the entity, as a field of its own, " +
                "where the generated routes leave it out.");
        if (field.SubType is not (FIELD_SUBTYPE_OBJECT or FIELD_SUBTYPE_MAP)) return;
        if (NamingRefs.RefTarget(field, FIELD_ATTR_OBJECT_REF) is not MetaObject target || !seen.Add(target.ResolutionKey())) return;
        foreach (var member in target.Fields()) RefuseMember(subject, target, member, at, true, seen);
    }
}
