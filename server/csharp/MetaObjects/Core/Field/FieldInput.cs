// Which fields take caller input on create and on update?
//
// One rule across all six languages (`fixtures/field-input-conformance/`): a field takes input
// only when the request accepts it. Mirrors TypeScript's core/field/takes-input.ts.

using MetaObjects.Meta;
using static MetaObjects.Core.Field.FieldConstants;
using static MetaObjects.Core.Identity.IdentityConstants;
using static MetaObjects.Core.Object.ObjectConstants;
using static MetaObjects.Shared.BaseTypes;

namespace MetaObjects.Core.Field;

/// <summary>Which write request a caller is building input for.</summary>
public enum InputMode
{
    Create,
    Update,
}

/// <summary>Answers whether a field accepts caller input on create or update.</summary>
public static class FieldInput
{
    /// <summary>
    /// True when <paramref name="field"/> takes caller input in <paramref name="mode"/>.
    /// Pass <paramref name="owner"/> when checking an inherited field in the context of a subtype
    /// that may declare its own <c>identity.primary</c> or projection kind; omitted,
    /// <c>field.Parent</c> is used.
    /// </summary>
    public static bool TakesInput(MetaData field, InputMode mode, MetaData? owner = null)
    {
        var host = owner ?? field.Parent;
        if (host is not null && host.Type == TYPE_OBJECT && host.SubType == OBJECT_SUBTYPE_PROJECTION)
            return false;

        // ADR-0039 own (category 4): origin.* never inherits (ADR-0029).
        if (field.OwnChildren().Any(c => c.Type == TYPE_ORIGIN))
            return false;

        // ADR-0039: resolving — @autoSet and @mutability inherit through extends.
        if (field.Attr(FIELD_ATTR_AUTO_SET) is string autoSet
            && (autoSet == AUTO_SET_ON_CREATE || autoSet == AUTO_SET_ON_UPDATE))
            return false;

        var mutability = field.Attr(FIELD_ATTR_MUTABILITY) as string;
        if (mutability == MUTABILITY_READ_ONLY)
            return false;
        if (mode == InputMode.Update && mutability == MUTABILITY_WRITE_ONCE)
            return false;

        if (host is not null && host.Type == TYPE_OBJECT)
        {
            var primary = host.Children().FirstOrDefault(c => c.Type == TYPE_IDENTITY && c.SubType == IDENTITY_SUBTYPE_PRIMARY);
            if (primary is not null && PrimaryFieldNames(primary).Contains(field.Name))
            {
                var generation = primary.Attr(IDENTITY_ATTR_GENERATION) as string;
                if (generation == GENERATION_INCREMENT || generation == GENERATION_UUID)
                    return false;
                // An assigned primary key is supplied on create only; the URL names the row on update.
                if (mode == InputMode.Update)
                    return false;
            }
        }
        return true;
    }

    private static IEnumerable<string> PrimaryFieldNames(MetaData identity)
    {
        var raw = identity.Attr(IDENTITY_ATTR_FIELDS);
        if (raw is string single) return [single];
        if (raw is IEnumerable<object?> list) return list.OfType<string>();
        return [];
    }
}
