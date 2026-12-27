// The docs view's `storage` section: the tables and views the model declares, named by this
// port's own naming helpers. MODEL-ONLY: the physical facts (SQL type, default, indexes, checks,
// constraint names, referential actions) stay null / false / "" here; only the TypeScript run
// fills them from the expected schema. Ported from the TypeScript reference
// (@metaobjectsdev/metadata, src/docs-view/storage.ts) and held to the same bytes by
// fixtures/explorer-conformance/.

using MetaObjects.Meta;

namespace MetaObjects;

public static partial class DocsView
{
    private sealed record RawColumn(string Name, bool Nullable, string Identity, string Description);

    /// <summary>An insertion-ordered column -> declaring field map; the first writer wins.</summary>
    private sealed class FieldMap
    {
        public readonly List<(string Column, MetaObject Owner, MetaField Field)> Entries = [];
        private readonly HashSet<string> _seen = new(StringComparer.Ordinal);
        public void TryAdd(string column, MetaObject owner, MetaField field)
        {
            if (_seen.Add(column)) Entries.Add((column, owner, field));
        }
        public (string Column, MetaObject Owner, MetaField Field)? Get(string column) =>
            _seen.Contains(column) ? Entries.First(e => e.Column == column) : null;
    }

    private static string Description(MetaData node) => node.Attr(DOC_ATTR_DESCRIPTION) as string ?? "";

    private static bool IsRequiredField(MetaData field) =>
        field.Attr(FIELD_ATTR_REQUIRED) is true ||
        field.Children().Any(c => c.Type == TYPE_VALIDATOR && c.SubType == VALIDATOR_SUBTYPE_REQUIRED);

    // ADR-0039 own (category 4): origin.* never inherits (ADR-0029).
    private static bool IsDerivedField(MetaData field) => field.OwnChildren().Any(c => c.Type == TYPE_ORIGIN);

    private static MetaData? DiscriminatorBase(MetaData entity)
    {
        for (var a = entity.SuperData; a is not null; a = a.SuperData)
        {
            // ADR-0039 sanctioned own: an explicit super-resolution walk reads each ancestor's own attr.
            if (a.OwnAttr(OBJECT_ATTR_DISCRIMINATOR) is not null) return a;
        }
        return null;
    }

    private static bool IsTphSubtypeOf(MetaData entity) =>
        entity.Attr(OBJECT_ATTR_DISCRIMINATOR_VALUE) is not null && DiscriminatorBase(entity) is not null;

    private static List<MetaObject> TphConcreteSubtypes(MetaObject baseObj, IReadOnlyList<MetaObject> objects) =>
        baseObj.Attr(OBJECT_ATTR_DISCRIMINATOR) is null
            ? []
            : objects.Where(o => !o.IsAbstract && o.Attr(OBJECT_ATTR_DISCRIMINATOR_VALUE) is not null
                && ReferenceEquals(DiscriminatorBase(o), baseObj)).ToList();

    private static List<string> IdentityFieldNames(MetaData identity) => identity.Attr(IDENTITY_ATTR_FIELDS) switch
    {
        string s => s.Split(',').Select(x => x.Trim()).Where(x => x.Length > 0).ToList(),
        System.Collections.IEnumerable list => list.Cast<object?>().Select(x => x?.ToString() ?? "").ToList(),
        _ => [],
    };

    private static string ColumnOf(MetaObject obj, string name) =>
        obj.FindField(name) is { } f
            ? PhysicalNaming.ResolveColumnName(f)
            : PhysicalNaming.Of(obj).Columns.Apply(name);

    private static bool IsFlattened(MetaField field) =>
        field.SubType == FIELD_SUBTYPE_OBJECT && field.Attr(FIELD_ATTR_STORAGE) as string == STORAGE_FLATTENED;

    private static RawColumn MakeColumn(MetaData field, bool isPk, string generation, string name) =>
        new(name, !isPk && !IsRequiredField(field),
            isPk && (generation == GENERATION_INCREMENT || generation == GENERATION_UUID) ? generation : "",
            Description(field));

    private static List<RawColumn> FieldColumns(MetaField field, bool isPk, string generation)
    {
        if (IsFlattened(field))
        {
            if (NamingRefs.RefTarget(field, FIELD_ATTR_OBJECT_REF) is not MetaObject target) return [];
            return target.Fields().Select(nested =>
                MakeColumn(nested, false, "", PhysicalNaming.ResolveFlattenedColumnName(field, nested))).ToList();
        }
        return [MakeColumn(field, isPk, generation, PhysicalNaming.ResolveColumnName(field))];
    }

    private static List<string> TargetColumns(MetaData reference, MetaObject target)
    {
        var names = new List<string>();
        if (reference.Attr(IDENTITY_REFERENCE_ATTR_REFERENCES) is string raw)
        {
            string tail = NamingRefs.SplitChildTail(raw).Tail;
            if (tail.StartsWith('.')) tail = tail[1..];
            names = tail.Split(',').Select(x => x.Trim()).Where(x => x.Length > 0).ToList();
        }
        if (names.Count == 0)
        {
            var identity = target.PrimaryIdentity();
            var pk = identity is not null ? IdentityFieldNames(identity) : [];
            names = [pk.Count > 0 ? pk[0] : "id"];
        }
        return names.Select(n => ColumnOf(target, n)).ToList();
    }

    private sealed record Fk(List<string> Columns, string RefTable, List<string> RefColumns);

    private static List<J> ForeignKeys(MetaObject entity, IReadOnlyList<MetaObject> objects, Dictionary<MetaData, string> tableOf)
    {
        static bool IsRef(MetaData c) => c.Type == TYPE_IDENTITY && c.SubType == IDENTITY_SUBTYPE_REFERENCE;
        var refs = entity.Children().Where(IsRef).Select(c => (Holder: entity, Ref: c)).ToList();
        if (entity.Attr(OBJECT_ATTR_DISCRIMINATOR) is not null)
        {
            var baseNames = new HashSet<string>(refs.Select(r => r.Ref.Name), StringComparer.Ordinal);
            foreach (var sub in TphConcreteSubtypes(entity, objects))
                foreach (var c in sub.Children())
                    if (IsRef(c) && !baseNames.Contains(c.Name)) refs.Add((sub, c));
        }
        var fks = new List<Fk>();
        foreach (var (holder, reference) in refs)
        {
            if (reference.Attr(IDENTITY_REFERENCE_ATTR_ENFORCE) is false) continue; // logical-only: no constraint
            if (NamingRefs.RefTarget(reference, IDENTITY_REFERENCE_ATTR_REFERENCES) is not MetaObject target) continue;
            if (!tableOf.TryGetValue(target, out var refTable) || refTable.Length == 0) continue;
            var names = IdentityFieldNames(reference);
            if (names.Count == 0) continue;
            var fk = new Fk(names.Select(n => ColumnOf(holder, n)).ToList(), refTable, TargetColumns(reference, target));
            // Two subtypes may declare the same column: one constraint.
            if (!fks.Any(a => a.RefTable == fk.RefTable
                    && a.Columns.SequenceEqual(fk.Columns) && a.RefColumns.SequenceEqual(fk.RefColumns)))
                fks.Add(fk);
        }
        return fks.Select(f => new J()
            .Set("columns", f.Columns).Set("refTable", f.RefTable).Set("refColumns", f.RefColumns)
            .Set("name", null).Set("onDelete", null).Set("onUpdate", null)).ToList();
    }

    private static string StorageKey(string name, string schema) => schema.Length == 0 ? name : $"{schema}.{name}";

    /// <summary>The storage section for the top-level nodes of <paramref name="root"/>, in declaration order.</summary>
    private static J BuildStorage(MetaData root, Func<MetaData, J> node, Func<MetaData, MetaData, J?> member)
    {
        var objects = root.Children().OfType<MetaObject>().ToList();

        // Pass 1: which objects own a table, and which are only a foreign-key target.
        var entities = new List<(MetaObject Obj, MetaSource Source)>();
        var targetOnly = new List<(MetaObject Obj, MetaSource Source)>();
        // Objects whose rows live in another object's table: TPH members and table-sharing extensions.
        var sharers = new List<(MetaObject Member, MetaData Base)>();
        foreach (var obj in objects)
        {
            var baseObj = DiscriminatorBase(obj);
            if (baseObj is not null && (obj.IsAbstract || IsTphSubtypeOf(obj)))
            {
                sharers.Add((obj, baseObj));
                continue;
            }
            if (obj.IsAbstract) continue;
            if (!obj.Sources().Any(s => s.IsWritable())) continue;
            if (SharedTable.BaseOf(obj) is { } tableOwner)
            {
                sharers.Add((obj, tableOwner));
                continue;
            }
            var source = SourceResolution.PrimaryRdbSource(obj);
            if (source is null) continue;
            // ADR-0039 sanctioned own: @unmanaged is read off the object's OWN writable source.
            var own = obj.OwnSources().FirstOrDefault(s => s.IsWritable());
            if (own is not null && own.IsUnmanaged)
            {
                targetOnly.Add((obj, source));
                continue;
            }
            entities.Add((obj, source));
        }
        var tableOf = new Dictionary<MetaData, string>(ReferenceEqualityComparer.Instance);
        foreach (var (o, s) in entities.Concat(targetOnly)) tableOf[o] = s.PhysicalName;
        foreach (var (member2, baseObj) in sharers)
            if (tableOf.TryGetValue(baseObj, out var name) && !tableOf.ContainsKey(member2)) tableOf[member2] = name;

        // Every object at each storage key, in declaration order.
        var atKey = new Dictionary<string, List<MetaObject>>(StringComparer.Ordinal);
        foreach (var obj in objects)
        {
            var source = SourceResolution.PrimaryRdbSource(obj);
            if (source is null) continue;
            string k = StorageKey(source.PhysicalName, source.Schema ?? "");
            if (!atKey.TryGetValue(k, out var list)) atKey[k] = list = [];
            list.Add(obj);
        }
        FieldMap FieldOf(string k)
        {
            var map = new FieldMap();
            if (atKey.TryGetValue(k, out var list))
                foreach (var obj in list)
                    foreach (var field in obj.Fields())
                        map.TryAdd(PhysicalNaming.ResolveColumnName(field), obj, field);
            return map;
        }
        List<J> ObjectsAt(string k) =>
            (atKey.TryGetValue(k, out var l) ? l : []).Where(o => !o.IsAbstract).Select(node).ToList();

        var tables = new List<(string Name, J Row)>();
        var keys = new HashSet<string>(StringComparer.Ordinal);
        foreach (var (entity, source) in entities)
        {
            var identity = entity.PrimaryIdentity();
            var pkNames = identity is not null ? IdentityFieldNames(identity) : [];
            string generation = identity?.Attr(IDENTITY_ATTR_GENERATION) as string ?? "";
            var raw = new List<RawColumn>();
            foreach (var field in entity.Fields())
            {
                if (IsDerivedField(field)) continue;
                bool isPk = pkNames.Contains(field.Name);
                raw.AddRange(FieldColumns(field, isPk, isPk ? generation : ""));
            }
            if (entity.Attr(OBJECT_ATTR_DISCRIMINATOR) is not null)
            {
                var existing = new HashSet<string>(raw.Select(c => c.Name), StringComparer.Ordinal);
                var baseFields = new HashSet<string>(entity.Fields().Select(f => f.Name), StringComparer.Ordinal);
                foreach (var sub in TphConcreteSubtypes(entity, objects))
                {
                    foreach (var field in sub.Fields())
                    {
                        if (baseFields.Contains(field.Name) || IsDerivedField(field)) continue;
                        var col = MakeColumn(field, false, "", PhysicalNaming.ResolveColumnName(field));
                        if (existing.Contains(col.Name)) continue;
                        raw.Add(col with { Nullable = true }); // a row of any other subtype stores NULL here
                        existing.Add(col.Name);
                    }
                }
            }
            string schema = source.Schema ?? "";
            string k = StorageKey(source.PhysicalName, schema);
            var mapping = FieldOf(k);
            var columns = raw.Select(c =>
            {
                var m = mapping.Get(c.Name);
                return new J()
                    .Set("name", c.Name)
                    .Set("field", m is { } mm ? member(mm.Owner, mm.Field) : null)
                    .Set("nullable", c.Nullable)
                    .Set("identity", c.Identity)
                    .Set("description", c.Description)
                    .Set("sqlType", null)
                    .Set("default", null);
            }).ToList();
            tables.Add((source.PhysicalName, new J()
                .Set("name", source.PhysicalName)
                .Set("schema", schema)
                .Set("declaredBy", node(entity))
                .Set("objects", ObjectsAt(k))
                .Set("description", Description(entity))
                .Set("primaryKey", pkNames.Select(n => ColumnOf(entity, n)).ToList())
                .Set("columns", columns)
                .Set("foreignKeys", ForeignKeys(entity, objects, tableOf))
                .Set("indexes", null)
                .Set("checks", null)));
            keys.Add(k);
        }

        var views = new List<(string Name, J Row)>();
        foreach (var obj in objects)
        {
            if (obj.IsAbstract) continue;
            var source = SourceResolution.PrimaryRdbSource(obj);
            if (source is null || source.EffectiveKind != SOURCE_KIND_VIEW) continue;
            string schema = source.Schema ?? "";
            string k = StorageKey(source.PhysicalName, schema);
            if (!keys.Add(k)) continue;
            var columns = FieldOf(k).Entries.Select(e => new J()
                .Set("name", e.Column).Set("field", member(e.Owner, e.Field))).ToList();
            views.Add((source.PhysicalName, new J()
                .Set("name", source.PhysicalName)
                .Set("schema", schema)
                .Set("declaredBy", node(obj))
                .Set("objects", ObjectsAt(k))
                .Set("columns", columns)));
        }

        return new J()
            .Set("physical", false)
            .Set("dialect", "")
            .Set("tables", tables.OrderBy(t => t.Name, StringComparer.Ordinal).Select(t => t.Row).ToList())
            .Set("views", views.OrderBy(t => t.Name, StringComparer.Ordinal).Select(t => t.Row).ToList());
    }
}
