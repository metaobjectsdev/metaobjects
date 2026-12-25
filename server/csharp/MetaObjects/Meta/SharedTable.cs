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
    /// The attributes that shape a column, a key, an index, a foreign key or a check. A redeclared
    /// node may differ from the base's in any other attribute and still be the base's column.
    /// Every port holds the same list (<c>fixtures/shared-table-conformance/</c>).
    /// </summary>
    private static readonly string[] StorageAttrs =
    [
        FIELD_ATTR_COLUMN, FIELD_ATTR_DB_COLUMN_TYPE, FIELD_ATTR_DB_DEFAULT, FIELD_ATTR_DB_INDEXED,
        FIELD_ATTR_FLATTENED_COLUMN_PREFIX, FIELD_ATTR_DEFAULT, FIELD_ATTR_REQUIRED, FIELD_ATTR_MAX_LENGTH,
        FIELD_ATTR_PRECISION, FIELD_ATTR_SCALE, FIELD_ATTR_STORAGE, FIELD_ATTR_OBJECT_REF, FIELD_ATTR_VALUE_TYPE,
        FIELD_ATTR_VALUES, FIELD_ATTR_INT_VALUE_MAP, FIELD_ATTR_STRING_VALUE_MAP, FIELD_ATTR_LOCAL_TIME,
        FIELD_ATTR_LENIENT, FIELD_ATTR_UNIQUE, FIELD_ATTR_AUTO_SET,
        // `fields` and `constraintName` are one name on identities, indexes and validators.
        IDENTITY_ATTR_FIELDS, IDENTITY_ATTR_CONSTRAINT_NAME, IDENTITY_ATTR_EXPR, IDENTITY_ATTR_WHERE,
        IDENTITY_ATTR_ORDERS, IDENTITY_ATTR_USING, IDENTITY_ATTR_GENERATION, IDENTITY_ATTR_SEQUENCE_NAME,
        IDENTITY_ATTR_SEQUENCE_START, IDENTITY_REFERENCE_ATTR_REFERENCES, IDENTITY_REFERENCE_ATTR_ENFORCE,
        IDENTITY_ATTR_ON_DELETE, IDENTITY_ATTR_ON_UPDATE,
        VALIDATOR_ATTR_DB_CHECK, VALIDATOR_ATTR_MIN, VALIDATOR_ATTR_MAX, VALIDATOR_ATTR_PATTERN,
        VALIDATOR_ATTR_LEFT, VALIDATOR_ATTR_OP, VALIDATOR_ATTR_RIGHT, VALIDATOR_ATTR_FIELD, VALIDATOR_ATTR_WHEN,
        VALIDATOR_ATTR_EQUALS, VALIDATOR_ATTR_CONDITION,
    ];

    /// <summary>
    /// The entity whose table <paramref name="obj"/> shares through <c>extends</c>, or null when
    /// it owns its table, has none, or is part of a TPH hierarchy (whose base owns the single
    /// table by its own rules). For a chain of extensions it is the entity at the top.
    ///
    /// <para>The extension must declare a read-only source of its own, and must store nothing the
    /// base's table does not. It may redeclare an inherited field or constraint whose column or
    /// constraint stays the base's, for example to give it a view.</para>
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
        // ADR-0039 own read: the question is whether THIS entity declares a view. An inherited one
        // reads the base's rows as the base, so the two would be one object under two names.
        if (!obj.OwnSources().Any(s => s.IsReadOnly())) return null;
        if (TableAddress(obj) is not { } address) return null;
        var owner = bases.LastOrDefault(b => TableAddress(b) == address);
        return owner is not null && StoresNothingElse(obj, owner) ? owner : null;
    }

    private static bool IsStoredEntityCandidate(MetaObject obj) => obj.IsEntity() && !obj.IsAbstract;

    private static string? TableAddress(MetaObject obj)
    {
        // ADR-0039: resolving — the table may be the inherited one.
        if (!obj.Sources().Any(s => s.Role == SOURCE_ROLE_PRIMARY && s.IsWritable())) return null;
        return SourceResolution.PrimaryRdbSource(obj) is { } source ? SourceResolution.AddressKey(source) : null;
    }

    private static bool StoresNothingElse(MetaObject obj, MetaObject baseObj)
    {
        // ADR-0039: resolving — an inherited node is the base's own and differs in nothing.
        var baseNodes = baseObj.Children();
        var inherited = new HashSet<MetaData>(baseNodes, ReferenceEqualityComparer.Instance);
        return obj.Children().Where(n => !inherited.Contains(n)).All(node =>
        {
            var same = baseNodes.Where(b => b.Type == node.Type);
            // A validator may be unnamed, so it is matched by what it checks.
            if (node.Type == TYPE_VALIDATOR) return same.Any(b => StoresTheSame(node, b));
            var counterpart = same.FirstOrDefault(b => b.Name == node.Name);
            if (counterpart is null) return !IsStored(node);
            // A redeclared relationship always counts: its subtype alone decides a default delete action.
            return (node.Type != TYPE_RELATIONSHIP && !IsStored(node) && !IsStored(counterpart))
                || (StoresTheSame(node, counterpart)
                    && node.ResolvedIsArray() == counterpart.ResolvedIsArray()
                    && IsDerived(node) == IsDerived(counterpart)
                    && SameValidators(node, counterpart));
        });
    }

    /// <summary>A node the table carries as a column, a key, an index, a foreign key or a check.</summary>
    private static bool IsStored(MetaData node) => node.Type switch
    {
        TYPE_FIELD => !IsDerived(node),
        TYPE_INDEX or TYPE_VALIDATOR => true,
        TYPE_IDENTITY => !(node.SubType == IDENTITY_SUBTYPE_REFERENCE
            && node.Attr(IDENTITY_REFERENCE_ATTR_ENFORCE) is false),
        // Navigation only, unless it sets the foreign key's action.
        TYPE_RELATIONSHIP => node.Attr(RELATIONSHIP_ATTR_ON_DELETE) is not null
            || node.Attr(RELATIONSHIP_ATTR_ON_UPDATE) is not null,
        _ => false,
    };

    private static bool IsDerived(MetaData node) => node is MetaField f && f.IsDerived();

    private static bool StoresTheSame(MetaData a, MetaData b) =>
        a.SubType == b.SubType && StorageAttrs.All(name => Parser.AttrValuesEqual(a.Attr(name), b.Attr(name)));

    private static bool SameValidators(MetaData a, MetaData b)
    {
        var (x, y) = (Validators(a), Validators(b));
        return x.All(v => y.Any(w => StoresTheSame(v, w))) && y.All(w => x.Any(v => StoresTheSame(v, w)));
    }

    private static List<MetaData> Validators(MetaData node) =>
        node.Children().Where(c => c.Type == TYPE_VALIDATOR).ToList();
}
