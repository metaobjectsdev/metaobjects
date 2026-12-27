// What a `@renamedFrom` entry (ADR-0076) means for the things MetaObjects cannot rename.
//
// `meta migrate` renames schemas, tables, views and columns. Everything else an old name reaches
// keeps it: a topic, a key inside stored JSON, a permission somebody was granted. This check says
// so from the model alone, and never fails a build. Mirrors TypeScript `cli/src/lib/renames-check.ts`;
// fixtures/renamed-from-check-conformance/ is the contract.
//
//   WARN_RENAMED_FROM_NOT_APPLIED   an entry for a marked attribute no tool here renames
//   WARN_RENAMED_FROM_STORED_JSON   a renamed field whose old name is a key in stored data
//   WARN_RENAMED_FROM_PERMISSION    a rename that changes a permission name the model derives

using MetaObjects.Config;
using MetaObjects.Core.Requirement;
using MetaObjects.Core.Transition;
using MetaObjects.Meta;
using static MetaObjects.Core.Field.FieldConstants;
using static MetaObjects.Core.Renames.RenamesConstants;
using static MetaObjects.Persistence.Db.DbConstants;
using static MetaObjects.Persistence.Source.SourceConstants;
using static MetaObjects.Shared.BaseTypes;
using static MetaObjects.Shared.Structural;

namespace MetaObjects.Core.Renames;

/// <summary>The renames advisories <c>dotnet meta verify</c> prints. Always warnings.</summary>
public static class RenamesCheck
{
    public const string WARN_RENAMED_FROM_NOT_APPLIED = "WARN_RENAMED_FROM_NOT_APPLIED";
    public const string WARN_RENAMED_FROM_STORED_JSON = "WARN_RENAMED_FROM_STORED_JSON";
    public const string WARN_RENAMED_FROM_PERMISSION = "WARN_RENAMED_FROM_PERMISSION";

    /// <summary>Stands for each of list, get, create, update and delete: one message for the five names.</summary>
    private const string EveryVerb = "<verb>";

    /// <summary>The keys <c>meta migrate</c> renames, as <c>&lt;type&gt;.&lt;attribute&gt;</c>.</summary>
    private static readonly IReadOnlySet<string> MigratedKeys = new HashSet<string>(StringComparer.Ordinal)
    {
        $"{TYPE_FIELD}.{FIELD_ATTR_COLUMN}",
        $"{TYPE_SOURCE}.{SOURCE_ATTR_TABLE}",
        $"{TYPE_SOURCE}.{SOURCE_ATTR_VIEW}",
    };

    /// <summary>Every advisory for the model's <c>@renamedFrom</c> entries, in model order within each code.</summary>
    public static IReadOnlyList<RequirementDiagnostic> Check(MetaData root, RulesSettings settings) =>
        [.. NotApplied(root), .. StoredJson(root), .. MovedPermissions(root, settings)];

    private static RequirementDiagnostic Warn(string code, string path, string message) =>
        new(RulesCheck.SeverityWarn, code, path, message);

    /// <summary><c>"a"</c>, or <c>"a" or "b"</c>: the old names of one entry, each written once.</summary>
    private static string EitherOf(IEnumerable<string> names) =>
        string.Join(" or ", names.Distinct(StringComparer.Ordinal).Select(n => $"\"{n}\""));

    /// <summary>A node's address: its own when it has a name, else its owner's (a source is often unnamed).</summary>
    private static string AddressOf(MetaData node) =>
        string.Join('.', RenamedFrom.PresentNamePath(node.Name == "" && node.Parent is not null ? node.Parent : node));

    private static List<string> FormerSimpleNames(MetaData node) =>
        // An entry that differs only in its owner leaves the item's own name as it was.
        RenamedFrom.OldNamesOf(node, RENAMED_FROM_KEY_NAME).Select(n => n[^1]).Where(n => n != node.Name).ToList();

    // -- A marked attribute whose store no tool here changes. -----------------------------

    private static List<RequirementDiagnostic> NotApplied(MetaData root)
    {
        var found = new List<RequirementDiagnostic>();
        void Visit(MetaData node)
        {
            foreach (var entry in RenamedFrom.Entries(node))
            {
                if (entry.Key == RENAMED_FROM_KEY_NAME || MigratedKeys.Contains($"{node.Type}.{entry.Key}")) continue;
                var now = RenamedFrom.PresentFullName(node, entry.Key);
                var kind = $"{node.Type}.{node.SubType}";
                var article = "aeiou".Contains(kind[0]) ? "an" : "a";
                var address = AddressOf(node);
                found.Add(Warn(WARN_RENAMED_FROM_NOT_APPLIED, address,
                    $"{address} @{entry.Key} was renamed from {EitherOf(entry.OldNames.Select(n => string.Join('.', n)))}" +
                    $"{(now is null ? "" : $" to \"{string.Join('.', now)}\"")}. " +
                    $"MetaObjects has no tool that renames {article} {kind} @{entry.Key}. Nothing was changed."));
            }
            // ADR-0039: own — an entry belongs to the node that declares it, and each is visited once.
            foreach (var child in node.OwnChildren()) Visit(child);
        }
        Visit(root);
        return found;
    }

    // -- Stored JSON and documents, keyed by field name. ----------------------------------

    /// <summary>The value object a field holds, or null for a field that holds a plain value.</summary>
    private static MetaData? HeldObject(MetaData field)
    {
        var target = NamingRefs.RefTarget(field, FIELD_ATTR_OBJECT_REF);
        return target?.Type == TYPE_OBJECT ? target : null;
    }

    // ADR-0039: resolving — @storage may be inherited through `extends`.
    private static bool IsFlattened(MetaData field) => field.Attr(FIELD_ATTR_STORAGE) as string == STORAGE_FLATTENED;

    // ADR-0039: resolving — an inherited field is stored under its name too.
    private static IEnumerable<MetaField> FieldsOf(MetaData obj) => obj.Children().OfType<MetaField>();

    /// <summary>A field an <c>origin</c> fills is read, never stored.</summary>
    private static bool IsDerivedField(MetaData field) => field.Children().Any(c => c.Type == TYPE_ORIGIN);

    /// <summary><c>schema.table</c> of the one table an object is written to, or null when it has none.</summary>
    private static string? TableOf(IEnumerable<MetaSource> sources)
    {
        var source = sources.FirstOrDefault(s => s.IsWritable() && s.Role == SOURCE_ROLE_PRIMARY);
        if (source is null) return null;
        var name = RenamedFrom.PresentFullName(source, SOURCE_ATTR_TABLE);
        return name is null ? null : string.Join('.', name);
    }

    private static IEnumerable<RequirementDiagnostic> StoredJson(MetaData root)
    {
        // The renamed fields in the order they are met, each with every place that stores its name.
        var fields = new List<MetaData>();
        var places = new Dictionary<MetaData, List<string>>(ReferenceEqualityComparer.Instance);
        void KeysIn(MetaData obj, string place, HashSet<MetaData> seen)
        {
            if (!seen.Add(obj)) return;
            foreach (var field in FieldsOf(obj))
            {
                if (FormerSimpleNames(field).Count > 0)
                {
                    if (!places.TryGetValue(field, out var at))
                    {
                        places[field] = at = [];
                        fields.Add(field);
                    }
                    if (!at.Contains(place)) at.Add(place);
                }
                if (HeldObject(field) is { } held) KeysIn(held, place, seen);
            }
        }
        HashSet<MetaData> Unseen() => new(ReferenceEqualityComparer.Instance);

        foreach (var obj in root.Children())
        {
            if (obj.Type != TYPE_OBJECT || obj.IsAbstract) continue;
            var sources = obj.Children().OfType<MetaSource>().ToList();
            foreach (var s in sources)
            {
                if (s.SubType is SOURCE_SUBTYPE_DOCUMENT or SOURCE_SUBTYPE_SEARCH)
                    KeysIn(obj, $"{obj.ResolutionKey()} (source.{s.SubType})", Unseen());
            }
            if (TableOf(sources) is not { } table) continue;
            foreach (var field in FieldsOf(obj))
            {
                if (HeldObject(field) is not { } held || IsDerivedField(field)) continue;
                if (!IsFlattened(field))
                {
                    KeysIn(held, $"{table}.{PhysicalNaming.ResolveColumnName(field)}", Unseen());
                    continue;
                }
                // Each member of a flattened object is a column of its own, which `meta migrate`
                // renames; only a member that itself holds an object is stored as JSON.
                foreach (var member in FieldsOf(held))
                {
                    if (HeldObject(member) is { } inner)
                        KeysIn(inner, $"{table}.{PhysicalNaming.ResolveFlattenedColumnName(field, member)}", Unseen());
                }
            }
        }

        return fields.Select(field =>
        {
            var address = AddressOf(field);
            return Warn(WARN_RENAMED_FROM_STORED_JSON, address,
                $"{address} was renamed from {EitherOf(FormerSimpleNames(field))} to \"{field.Name}\". What is already stored " +
                $"keeps the old key, in: {string.Join(", ", places[field])}. MetaObjects does not rewrite stored data; rewrite those keys yourself.");
        });
    }

    // -- Permission names built from the names in the model. ------------------------------

    /// <summary>The names an item was known by before its rename, or its present one when it was not renamed.</summary>
    private static IReadOnlyList<string> Before(IReadOnlyList<string> former, string present) =>
        former.Count > 0 ? former : [present];

    /// <summary>The permission names <paramref name="owner"/> (a root-level item) gave before, for the paths under it.</summary>
    private static List<string> FormerPermissions(MetaData owner, Func<string, IEnumerable<string>> paths, string now)
    {
        var owners = RenamedFrom.OldNamesOf(owner, RENAMED_FROM_KEY_NAME).Select(n => n[0]).ToList();
        return Before(owners, RenamedFrom.PresentNamePath(owner)[0]).SelectMany(fqn =>
        {
            var pkg = DependencyResolver.PackageOf(fqn);
            var bare = pkg.Length == 0 ? fqn : fqn[(pkg.Length + PACKAGE_SEPARATOR.Length)..];
            return paths(bare).Select(path => pkg.Length == 0 ? path : $"{pkg}.{path}");
        }).Distinct(StringComparer.Ordinal).Where(n => n != now).ToList();
    }

    private static List<RequirementDiagnostic> MovedPermissions(MetaData root, RulesSettings settings)
    {
        var found = new List<RequirementDiagnostic>();
        void Report(string path, string? now, IReadOnlyList<string> former, string keep)
        {
            if (now is null || former.Count == 0) return;
            found.Add(Warn(WARN_RENAMED_FROM_PERMISSION, path,
                $"{path} now asks for permission \"{now}\", which was {EitherOf(former)} before the rename. " +
                $"Grant the new name to everybody who holds the old one{keep}."));
        }
        const string orDeclare = ", or keep the old one with @permission";

        foreach (var op in RulesCheck.Operations(root))
        {
            var now = RulesCheck.NeedsPermissionName(op) ? RulesCheck.OperationPermission(op) : null;
            if (now is null || op.Parent is null) continue;
            Report(AddressOf(op), now, FormerPermissions(op.Parent, _ => Before(FormerSimpleNames(op), op.Name), now), orDeclare);
        }

        foreach (var entity in RulesCheck.CommandEntities(root))
        {
            foreach (var t in RulesCheck.CommandTransitions(root, settings, entity))
            {
                var now = RulesCheck.NeedsPermissionName(t) ? RulesCheck.TransitionCommandPermission(entity, t) : null;
                if (now is null) continue;
                IEnumerable<string> Paths(string name) => Before(FormerSimpleNames(t), t.Name).Select(n => $"{name}.{n}");
                // Named by the concrete entity: a transition on a shared base gives each of them its own.
                var path = string.Join('.', RenamedFrom.PresentNamePath(t).Skip(1).Prepend(entity.ResolutionKey()));
                Report(path, now, FormerPermissions(entity, Paths, now), orDeclare);
            }
        }

        if (!ApiSettings.Of(root).IsGuarded) return found;
        foreach (var obj in root.Children())
        {
            if (obj.Type != TYPE_OBJECT || obj.IsAbstract || !obj.Children().OfType<MetaSource>().Any(s => s.IsRdb)) continue;
            IEnumerable<string> Verbs(string name) => [$"{name}.{EveryVerb}"];
            var now = RulesCheck.DerivedPermissionName(obj, $"{obj.Name}.{EveryVerb}");
            Report(obj.ResolutionKey(), now, FormerPermissions(obj, Verbs, now), "");
        }
        return found;
    }
}
