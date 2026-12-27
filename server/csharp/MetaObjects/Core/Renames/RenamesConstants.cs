// The rename record (ADR-0076): `@renamedFrom`, the names an item had before.
// Mirrors TypeScript `core/renames/renames-constants.ts`.

namespace MetaObjects.Core.Renames;

public static class RenamesConstants
{
    /// <summary>Registry provider id.</summary>
    public const string RENAMES_PROVIDER_ID = "metaobjects-renames";

    /// <summary>A map from a kind of name to its old value or values. Legal on every node.</summary>
    public const string ATTR_RENAMED_FROM = "renamedFrom";

    /// <summary>The key for the item's own name. Every other key is an attribute whose definition declares <c>names</c>.</summary>
    public const string RENAMED_FROM_KEY_NAME = "name";

    /// <summary>The schema an old table or column name is written with when the model declares none.</summary>
    public const string RENAMED_FROM_DEFAULT_SCHEMA = "public";
}
