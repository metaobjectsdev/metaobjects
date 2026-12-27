// Append-only objects (ADR-0074): an `object.entity` carrying `@appendOnly: true`.
//
// Inherited via `extends` like any attribute (ADR-0039 resolving accessor), and objects that
// share one table (a TPH hierarchy or two entities mapping to the same primary `source.rdb`
// table) are append-only together. Mirrors TS metadata/src/append-only.ts.

using System.Runtime.CompilerServices;
using MetaObjects.Meta;
using static MetaObjects.Core.Object.ObjectConstants;
using static MetaObjects.Persistence.Source.SourceConstants;
using static MetaObjects.Shared.BaseTypes;

namespace MetaObjects.Core.Object;

/// <summary>Resolving + shared-table predicate for <c>@appendOnly: true</c> on <c>object.entity</c>.</summary>
public static class AppendOnly
{
    private sealed class Index
    {
        public HashSet<MetaObject> TphLevels { get; } = new(ReferenceEqualityComparer.Instance);
        public HashSet<string> Tables { get; } = new(StringComparer.Ordinal);
    }

    private static readonly ConditionalWeakTable<MetaRoot, Index> Cache = new();

    private static MetaObject StorageLevel(MetaObject obj)
    {
        // ADR-0039 sanctioned own: @discriminator identifies the hierarchy level owning the table.
        if (obj.OwnAttr(OBJECT_ATTR_DISCRIMINATOR) is string d && d.Length > 0) return obj;
        for (var cur = obj.SuperData as MetaObject; cur is not null; cur = cur.SuperData as MetaObject)
        {
            if (cur.OwnAttr(OBJECT_ATTR_DISCRIMINATOR) is string pd && pd.Length > 0) return cur;
        }
        return obj;
    }

    private static bool IsTphLevel(MetaObject obj) =>
        StorageLevel(obj).OwnAttr(OBJECT_ATTR_DISCRIMINATOR) is string d && d.Length > 0;

    private static string? PrimaryTableKey(MetaObject obj)
    {
        // ADR-0039: resolving — Children() walks the extends chain.
        var rdb = obj.Children().OfType<MetaSource>().FirstOrDefault(s =>
            s.IsRdb && s.Role == SOURCE_ROLE_PRIMARY && s.IsWritable());
        if (rdb is null) return null;
        var resource = rdb.Attr(SOURCE_ATTR_RESOURCE) as string ?? "";
        var schema = rdb.Schema ?? "";
        var table = rdb.PhysicalName;
        if (table.Length == 0) return null;
        return $"{resource}\0{schema}\0{table}";
    }

    private static Index BuildIndex(MetaRoot root) =>
        Cache.GetValue(root, static r =>
        {
            var idx = new Index();
            foreach (var obj in r.Objects())
            {
                if (obj.SubType != OBJECT_SUBTYPE_ENTITY) continue;
                // ADR-0039: resolving — inherited @appendOnly: true counts.
                if (obj.Attr(OBJECT_ATTR_APPEND_ONLY) is not true) continue;
                if (IsTphLevel(obj)) idx.TphLevels.Add(StorageLevel(obj));
                if (!obj.IsAbstract && PrimaryTableKey(obj) is { } key) idx.Tables.Add(key);
            }
            return idx;
        });

    /// <summary>
    /// True for an <c>object.entity</c> carrying <c>@appendOnly: true</c> (directly or via
    /// <c>extends</c>), or sharing a table with one (TPH hierarchy or same primary <c>source.rdb</c> table).
    /// </summary>
    public static bool IsAppendOnly(MetaObject obj, MetaRoot? root = null)
    {
        if (obj.SubType != OBJECT_SUBTYPE_ENTITY) return false;
        // ADR-0039: resolving — inherited @appendOnly: true counts.
        if (obj.Attr(OBJECT_ATTR_APPEND_ONLY) is true) return true;
        var resolvedRoot = root ?? obj.Root() as MetaRoot;
        if (resolvedRoot is null) return false;
        var idx = BuildIndex(resolvedRoot);
        if (idx.TphLevels.Count > 0 && IsTphLevel(obj) && idx.TphLevels.Contains(StorageLevel(obj)))
            return true;
        if (idx.Tables.Count > 0 && !obj.IsAbstract && PrimaryTableKey(obj) is { } key && idx.Tables.Contains(key))
            return true;
        return false;
    }
}
