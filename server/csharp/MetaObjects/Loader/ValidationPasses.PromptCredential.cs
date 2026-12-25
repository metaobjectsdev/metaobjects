// ERR_PROMPT_PAYLOAD_CREDENTIAL: a `template.prompt`'s payload may not reach a credential field.
// A port of the TypeScript reference loader/prompt-payload-credential.ts.
//
// A prompt sends its payload to an LLM, so a credential anywhere in the payload is a credential
// sent out. The reach is typed links only, never a name or the prompt text:
//   - the payload's effective fields (inherited ones too);
//   - the objects a `field.object` / `field.map` holds, at any depth;
//   - the field a value is COPIED from: `origin.passthrough @from`, `origin.first @of`, and
//     `origin.aggregate` `min` / `max` / `collect` (and `sum` of a currency). A whole object is
//     copied member by member, by name.
// `origin.computed` and `origin.function` are not followed: `isNotNull(passwordHash)` is a fact
// about a secret, not the secret. Nor is an `avg`, a `count` or another `sum`.

using MetaObjects.Core.Field;
using MetaObjects.Core.Reporting;
using MetaObjects.Meta;
using MetaObjects.Persistence.Origin;

namespace MetaObjects.Loader;

public static partial class ValidationPasses
{
    /// <summary>A field as one object has it; <c>Embedding</c> when it is a member of a flattened value object.</summary>
    private sealed record FieldOn(MetaData Owner, MetaData Field, MetaData? Embedding = null);

    /// <summary>
    /// The credentials <paramref name="payload"/> reaches, in declaration order, each payload path
    /// once: the path that carries it, and the <c>Object.field</c> it is.
    /// </summary>
    private static List<(string Path, string Credential)> CredentialsReachedBy(MetaData payload, MetaData root)
    {
        var reached = new List<(string Path, string Credential)>();
        var seen = new List<(MetaData Owner, MetaData? Copied)>();

        // Walk the owner's fields; `copied` is the object its members are copied from by name, when there is one.
        void Walk(MetaData owner, MetaData? copied, string prefix)
        {
            if (seen.Any(s => ReferenceEquals(s.Owner, owner) && ReferenceEquals(s.Copied, copied))) return;
            seen.Add((owner, copied));
            foreach (var field in CredentialFieldsOf(owner))
            {
                var path = prefix + field.Name;
                var starts = new List<FieldOn> { new(owner, field) };
                if (copied is not null && CredentialFieldNamed(copied, field.Name) is { } from) starts.Add(new(copied, from));
                var sources = ValueSources(starts);
                if (sources.Select(CredentialName).FirstOrDefault(n => n is not null) is { } credential)
                {
                    if (!reached.Any(r => r.Path == path)) reached.Add((path, credential));
                    continue;
                }
                if (HeldObject(field) is not { } nested) continue;
                Walk(nested, null, $"{path}.");
                foreach (var held in sources.SelectMany(s => CollectedObjects(s.Field, root).Prepend(HeldObject(s.Field))))
                {
                    if (held is not null && !ReferenceEquals(held, nested)) Walk(nested, held, $"{path}.");
                }
            }
        }

        Walk(payload, null, "");
        return reached;
    }

    /// <summary><c>Object.field</c> when the field is a credential where it sits, else null.</summary>
    private static string? CredentialName(FieldOn at)
    {
        // A flattened value object's members are columns of the owning row, so its mark covers them.
        if (at.Embedding is { } embedding && CredentialFields.IsCredential(embedding)) return $"{at.Owner.Name}.{embedding.Name}";
        var marked = at.Owner.SubType == OBJECT_SUBTYPE_VALUE
            ? IsValueMemberCredential(at.Field)
            : CredentialFields.IsCredential(at.Field);
        return marked ? $"{at.Owner.Name}.{at.Field.Name}" : null;
    }

    /// <summary>
    /// <c>view.password</c> on a value object's member only masks a form input (WARN_CREDENTIAL_BY_VIEW
    /// says so); <c>@secret</c> marks it, and so does a credential it <c>extends</c> from outside a value object.
    /// </summary>
    private static bool IsValueMemberCredential(MetaData field)
    {
        if (CredentialFields.IsSecret(field)) return true;
        var seen = new List<MetaData>();
        for (var at = field; at is not null && !seen.Any(s => ReferenceEquals(s, at)); at = at.SuperData)
        {
            seen.Add(at);
            if (at.Parent?.SubType != OBJECT_SUBTYPE_VALUE && CredentialFields.IsCredential(at)) return true;
        }
        return false;
    }

    /// <summary><paramref name="starts"/>, then every field their values are copied from, however many origins away.</summary>
    private static List<FieldOn> ValueSources(List<FieldOn> starts)
    {
        var found = new List<FieldOn>(starts);
        // `found` grows while it is walked; a field already in it is not added again, so a cycle ends.
        for (var i = 0; i < found.Count; i++)
        {
            foreach (var origin in CredentialOriginsOf(found[i].Field))
            {
                if (CopiedField(origin) is { } source
                    && !found.Any(o => ReferenceEquals(o.Field, source.Field) && ReferenceEquals(o.Owner, source.Owner)))
                    found.Add(source);
            }
        }
        return found;
    }

    /// <summary>The field an origin copies its value from, or null when it derives a new value.</summary>
    private static FieldOn? CopiedField(MetaData origin)
    {
        if (origin.SubType == ORIGIN_SUBTYPE_PASSTHROUGH) return FieldAt(origin, ORIGIN_PASSTHROUGH_ATTR_FROM);
        if (origin.SubType == ORIGIN_SUBTYPE_FIRST) return FieldAt(origin, ORIGIN_FIRST_ATTR_OF);
        if (origin.SubType != ORIGIN_SUBTYPE_AGGREGATE) return null;
        var agg = origin.Attr(ORIGIN_AGGREGATE_ATTR_AGG) as string;
        var source = FieldAt(origin, ORIGIN_AGGREGATE_ATTR_OF);
        if (agg is ReportingConstants.AGG_MIN or ReportingConstants.AGG_MAX or OriginConstants.AGG_COLLECT) return source;
        return agg == ReportingConstants.AGG_SUM && source?.Field.SubType == FIELD_SUBTYPE_CURRENCY ? source : null;
    }

    /// <summary>The <c>Entity.field</c> an origin attribute names, or null when it does not resolve (ValidateOriginPaths reports that).</summary>
    private static FieldOn? FieldAt(MetaData origin, string attrName)
    {
        if (origin.Attr(attrName) is not string reference || NamingRefs.RefTarget(origin, attrName) is not { } owner) return null;
        var path = NamingRefs.SplitChildTail(reference).Tail.TrimStart('.');
        if (CredentialFieldNamed(owner, path) is { } field) return new FieldOn(owner, field);
        return FlattenedMembers.Resolve(owner, path) is { } flattened
            ? new FieldOn(owner, flattened.Member, flattened.Embedding)
            : null;
    }

    /// <summary>The entity whose rows a whole-object <c>collect</c> (no <c>@of</c>) copies into the field's value object.</summary>
    private static IEnumerable<MetaData?> CollectedObjects(MetaData field, MetaData root) =>
        CredentialOriginsOf(field)
            .Where(o => o.SubType == ORIGIN_SUBTYPE_AGGREGATE
                && o.Attr(ORIGIN_AGGREGATE_ATTR_AGG) as string == OriginConstants.AGG_COLLECT
                && o.Attr(ORIGIN_AGGREGATE_ATTR_OF) is null)
            .Select(o => OriginFilterEntity(o, root));

    /// <summary>The object a <c>field.object</c> / <c>field.map</c> holds.</summary>
    private static MetaData? HeldObject(MetaData field) =>
        field.SubType is FIELD_SUBTYPE_OBJECT or FIELD_SUBTYPE_MAP
            ? NamingRefs.RefTarget(field, FIELD_ATTR_OBJECT_REF)
            : null;

    // ADR-0039: resolving throughout. A payload field that `extends` a derived field takes its origin.
    private static IEnumerable<MetaData> CredentialOriginsOf(MetaData field) => field.Children().Where(c => c.Type == TYPE_ORIGIN);

    private static IEnumerable<MetaData> CredentialFieldsOf(MetaData obj) => obj.Children().Where(c => c.Type == TYPE_FIELD);

    private static MetaData? CredentialFieldNamed(MetaData obj, string name) => CredentialFieldsOf(obj).FirstOrDefault(f => f.Name == name);
}
