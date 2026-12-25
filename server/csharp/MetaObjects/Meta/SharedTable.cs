// Which entity's table an extending entity stores its rows in.
//
// Ported from typescript/packages/metadata/src/persistence/source/shared-table.ts.

namespace MetaObjects.Meta;

/// <summary>
/// An entity that extends a stored entity and adds only a read-only source has no table of its
/// own: its rows are the base's rows, read through one more view. Repeating the base's
/// <c>source.rdb</c> says the same thing. Both spellings are one table with two objects on it.
/// </summary>
public static class SharedTable
{
    /// <summary>
    /// The entity whose table <paramref name="obj"/> shares through <c>extends</c>, or null when
    /// it owns its table, has none, or is part of a TPH hierarchy (whose base owns the single
    /// table by its own rules). For a chain of extensions it is the entity at the top.
    ///
    /// <para>An extension that declares something the base's table would have to store (a field
    /// that is not derived, a key, an index, an enforced reference, a validator), new or
    /// redeclared, does not share it.</para>
    /// </summary>
    public static MetaObject? BaseOf(MetaObject obj)
    {
        if (!IsStoredEntityCandidate(obj)) return null;
        // Only an entity extending a concrete entity can share; check before reading any source.
        var bases = new List<MetaObject>();
        for (var a = obj.SuperData; a is not null; a = a.SuperData)
        {
            if (a is MetaObject o && IsStoredEntityCandidate(o)) bases.Add(o);
        }
        if (bases.Count == 0 || obj.Attr(OBJECT_ATTR_DISCRIMINATOR) is not null) return null;
        if (TableAddress(obj) is not { } address) return null;
        var owner = bases.LastOrDefault(b => TableAddress(b) == address);
        return owner is not null && AddsNothingStored(obj, owner) ? owner : null;
    }

    private static bool IsStoredEntityCandidate(MetaObject obj) => obj.IsEntity() && !obj.IsAbstract;

    private static string? TableAddress(MetaObject obj)
    {
        // ADR-0039: resolving — the table may be the inherited one.
        if (!obj.Sources().Any(s => s.Role == SOURCE_ROLE_PRIMARY && s.IsWritable())) return null;
        return SourceResolution.PrimaryRdbSource(obj) is { } source ? SourceResolution.AddressKey(source) : null;
    }

    private static bool AddsNothingStored(MetaObject obj, MetaObject baseObj)
    {
        // Only the inherited node itself is already stored: a redeclaration may shape the column
        // or constraint differently.
        var inherited = new HashSet<MetaData>(baseObj.Children(), ReferenceEqualityComparer.Instance);
        return obj.Fields().Where(f => !f.IsDerived()).Cast<MetaData>()
            .Concat(obj.Children().Where(IsConstraint))
            .All(inherited.Contains);
    }

    /// <summary>A node the table carries as a key, an index, a foreign key or a check.</summary>
    private static bool IsConstraint(MetaData node) =>
        node.Type == TYPE_INDEX
        || node.Type == TYPE_VALIDATOR
        || (node.Type == TYPE_IDENTITY
            && !(node.SubType == IDENTITY_SUBTYPE_REFERENCE
                && node.Attr(IDENTITY_REFERENCE_ATTR_ENFORCE) is false));
}
