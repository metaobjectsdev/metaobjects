// MetaIdentity — concrete node class for type=identity nodes.
// MetaPrimaryIdentity and MetaSecondaryIdentity are co-located subtype classes.
//
// Ported 1:1 from typescript/packages/metadata/src/meta/meta-identity.ts.

namespace MetaObjects.Meta;

/// <summary>
/// Concrete base node class for <c>identity.*</c> nodes.
/// Extends <see cref="MetaData"/> directly: no model wrapper, no metaOf() indirection.
/// </summary>
// ADR-0039: identity attr getters use the RESOLVING Attr() accessor — an identity
// attr (@fields, @generation, @references, @enforce, ...) may be inherited from an
// abstract base via extends. This is the resolving reference the other node classes
// (MetaSource / MetaRelationship) were reconciled to.
public class MetaIdentity(TypeId typeId, string name) : MetaData(typeId, name)
{
    /// <summary>
    /// The field names that form this identity key. A projection's identity passes the base
    /// entity's key through, and an <c>@fields</c> it omits is DERIVED: the local fields that
    /// extend the base key's fields, computed by the loader's own pass-through resolution and
    /// never written back into the tree. Reading the inherited <c>@fields</c> there would give
    /// the BASE field names, so a key renamed on the projection (<c>regNo</c> extending
    /// <c>Invoice.id</c>) would name a field the projection does not have. An explicit
    /// <c>@fields</c> must equal the computed key (the loader rejects one that disagrees), so
    /// that form is unchanged.
    /// </summary>
    public IReadOnlyList<string> Fields
    {
        get
        {
            if (Parent is { SubType: OBJECT_SUBTYPE_PROJECTION } &&
                MetaObjects.Loader.ValidationPasses.ResolveIdentityPassthrough(this) is { Missing.Count: 0 } resolved)
                return resolved.ComputedFields;
            var f = Attr(IDENTITY_ATTR_FIELDS);
            return f is IReadOnlyList<string> list ? list : [];
        }
    }

    /// <summary>True when this identity's subtype is <c>primary</c>.</summary>
    public bool IsPrimary() => SubType == IDENTITY_SUBTYPE_PRIMARY;

    /// <summary>True when this identity's subtype is <c>secondary</c>.</summary>
    public bool IsSecondary() => SubType == IDENTITY_SUBTYPE_SECONDARY;

    /// <summary>True when this identity's subtype is <c>reference</c> (a foreign key).</summary>
    public bool IsReference() => SubType == IDENTITY_SUBTYPE_REFERENCE;

    /// <summary>True when this identity is composite (more than one field).</summary>
    public bool IsComposite() => Fields.Count > 1;
}

/// <summary>
/// Primary identity (the entity's PK). Always unique by definition.
/// Carries <c>@generation</c> (increment / uuid / assigned).
/// </summary>
public class MetaPrimaryIdentity(TypeId typeId, string name) : MetaIdentity(typeId, name)
{
    /// <summary>The PK generation strategy (<c>"increment"</c>, <c>"uuid"</c>, or <c>"assigned"</c>).</summary>
    public string? Generation
    {
        get
        {
            var v = Attr(IDENTITY_ATTR_GENERATION);
            return v is string s ? s : null;
        }
    }
}

/// <summary>
/// Secondary identity — a unique or non-unique index on one or more fields.
/// <c>@generation</c> does not apply here.
/// </summary>
public class MetaSecondaryIdentity(TypeId typeId, string name) : MetaIdentity(typeId, name) { }

/// <summary>One column of a reference: the field on the holder and the field on the referenced entity.</summary>
public readonly record struct ReferenceKeyPair(string Field, string TargetField);

/// <summary>
/// Reference identity (FR-003) — a foreign key. The local <c>@fields</c> hold the
/// FK; <c>@references</c> names the target (bare entity → its primary identity, or
/// dotted <c>Entity.field[,field]</c>). <c>@enforce</c> (default true) toggles a hard
/// FK constraint vs. a logical-only reference.
/// </summary>
public class MetaReferenceIdentity(TypeId typeId, string name) : MetaIdentity(typeId, name)
{
    /// <summary>
    /// Every <c>@fields</c> entry paired by position with the referenced field (explicit
    /// <c>@references: "Entity.a,b"</c>, else the target's primary identity). Null when empty or arity mismatches.
    /// </summary>
    public IReadOnlyList<ReferenceKeyPair>? KeyPairs()
    {
        var fields = Fields;
        var key = TargetFields;
        if (key.Count == 0 && global::MetaObjects.NamingRefs.RefTarget(this, IDENTITY_REFERENCE_ATTR_REFERENCES) is MetaObject bound)
            key = bound.PrimaryIdentity()?.Fields ?? [];
        if (fields.Count == 0 || fields.Count != key.Count) return null;
        return fields.Zip(key, (f, t) => new ReferenceKeyPair(f, t)).ToArray();
    }

    /// <summary>
    /// Every column pair of a composite reference, or null for a one-column reference.
    /// Throws <see cref="InvalidOperationException"/> when the two sides differ in number.
    /// </summary>
    public static IReadOnlyList<ReferenceKeyPair>? CompositeKeyPairs(MetaObject holder, MetaReferenceIdentity reference)
    {
        var fields = reference.Fields;
        if (fields.Count < 2) return null;
        return reference.KeyPairs() ?? throw new InvalidOperationException(
            $"identity.reference \"{reference.Name}\" on \"{holder.Name}\" has {fields.Count} @fields " +
            $"({string.Join(", ", fields)}), which do not match the key of \"{reference.ReferencesRaw}\" one for one. " +
            "Name the referenced fields: @references: \"<Entity>.<field>,<field>\".");
    }
    /// <summary>Raw <c>@references</c> value, unparsed.</summary>
    public string? ReferencesRaw =>
        Attr(IDENTITY_REFERENCE_ATTR_REFERENCES) is string s ? s : null;

    /// <summary>Target entity name (the part before the dot, or the whole bare value).</summary>
    public string? TargetEntity
    {
        get
        {
            var raw = ReferencesRaw;
            if (raw is null) return null;
            int dot = raw.IndexOf('.');
            return dot < 0 ? raw : raw[..dot];
        }
    }

    /// <summary>
    /// Target field names. Empty = "use the target's primary identity" (bare form);
    /// otherwise the comma-split, trimmed field(s) after the dot.
    /// </summary>
    public IReadOnlyList<string> TargetFields
    {
        get
        {
            var raw = ReferencesRaw;
            if (raw is null) return [];
            int dot = raw.IndexOf('.');
            if (dot < 0) return [];
            return raw[(dot + 1)..].Split(',').Select(s => s.Trim()).Where(s => s.Length > 0).ToArray();
        }
    }

    /// <summary>Whether the reference is physically enforced (default true; <c>@enforce: false</c> = logical-only).</summary>
    public bool Enforce => Attr(IDENTITY_REFERENCE_ATTR_ENFORCE) is not false;

    /// <summary>
    /// Referential action on parent delete, declared directly on the FK-defining
    /// reference (cascade / set-null / restrict / no-action). Null when not set —
    /// callers fall back to a correlated relationship's <c>@onDelete</c>, then the
    /// relationship-subtype default (ADR-0047). The FK is declared here, so the
    /// action may be declared here too rather than only on a sibling relationship.
    /// </summary>
    // ADR-0039: resolving Attr() — @onDelete may be inherited via extends.
    public string? OnDelete =>
        Attr(IDENTITY_ATTR_ON_DELETE) is string s && s.Length > 0 ? s : null;

    /// <summary>Referential action on key update, declared directly on the reference. Null when not set.</summary>
    // ADR-0039: resolving Attr() — @onUpdate may be inherited via extends.
    public string? OnUpdate =>
        Attr(IDENTITY_ATTR_ON_UPDATE) is string s && s.Length > 0 ? s : null;
}
