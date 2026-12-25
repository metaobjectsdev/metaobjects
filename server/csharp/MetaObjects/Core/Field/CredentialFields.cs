// The one definition of a credential field, shared by the loader and every generator. Mirrors the
// TypeScript reference core/field/credential.ts.

using MetaObjects.Meta;
using static MetaObjects.Core.Field.FieldConstants;
using static MetaObjects.Presentation.View.ViewConstants;
using static MetaObjects.Shared.BaseTypes;

namespace MetaObjects.Core.Field;

/// <summary>Which fields hold a credential. ADR-0039: every read resolves, so an inherited mark counts.</summary>
public static class CredentialFields
{
    /// <summary>True when the field carries an effective <c>@secret: true</c>.</summary>
    public static bool IsSecret(MetaData field) => field.Attr(FIELD_ATTR_SECRET) is true;

    /// <summary>
    /// #484 — true when the field carries <c>@secret: true</c> or declares (or inherits) a
    /// <c>view.password</c> child.
    /// </summary>
    public static bool IsCredential(MetaData field) =>
        IsSecret(field) || field.Children().Any(c => c.Type == TYPE_VIEW && c.SubType == VIEW_SUBTYPE_PASSWORD);
}
