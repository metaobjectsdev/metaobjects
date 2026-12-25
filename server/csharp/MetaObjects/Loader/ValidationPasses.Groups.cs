// Load-time validation for `group.views` (ADR-0075).
// Mirrors TypeScript `presentation/screens/validate-groups.ts`.

using MetaObjects.Core.Reporting;
using MetaObjects.Meta;
using MetaObjects.Presentation.Screens;
using static MetaObjects.Core.Object.ObjectConstants;
using static MetaObjects.Presentation.Screens.ScreensConstants;
using static MetaObjects.Shared.BaseTypes;

namespace MetaObjects.Loader;

public static partial class ValidationPasses
{
    private static bool IsViewsGroup(MetaData node) =>
        node.Type == TYPE_GROUP && node.SubType == GROUP_SUBTYPE_VIEWS;

    private static string GroupOwnerName(MetaData node) => node.Parent?.Name ?? "";

    private static List<string> EffectiveGroupViews(MetaData group)
    {
        var raw = group.Attr(GROUP_ATTR_VIEWS);
        if (raw is IEnumerable<string> sl) return sl.ToList();
        if (raw is IEnumerable<object?> ol) return ol.OfType<string>().ToList();
        return [];
    }

    private static Dictionary<string, MetaData?>? EffectiveFieldMapForGroups(MetaData obj, MetaRoot? root)
    {
        if (obj.SubType == OBJECT_SUBTYPE_REPORT)
        {
            if (root is null || obj is not MetaObject reportObj) return null;
            try
            {
                var shape = ReportShapes.Of(reportObj, root);
                var reportFields = new Dictionary<string, MetaData?>(StringComparer.Ordinal);
                foreach (var f in shape.Fields) reportFields[f.Name] = null;
                return reportFields;
            }
            catch
            {
                return null;
            }
        }
        var map = new Dictionary<string, MetaData?>(StringComparer.Ordinal);
        // ADR-0039: resolving — inherited fields belong to the object.
        foreach (var child in obj.Children())
        {
            if (child.Type == TYPE_FIELD) map[child.Name] = child;
        }
        return map;
    }

    private static List<string> ResolveGroupEntryCandidates(
        Dictionary<string, MetaData?> fieldMap,
        string entry)
    {
        var candidates = new List<string>();
        if (entry.Length == 0) return candidates;
        int dotIdx = entry.IndexOf('.');
        if (dotIdx == -1)
        {
            if (fieldMap.ContainsKey(entry)) candidates.Add($"field \"{entry}\"");
        }
        else
        {
            string fieldName = entry[..dotIdx];
            string viewName = entry[(dotIdx + 1)..];
            if (fieldName.Length > 0 && viewName.Length > 0 && !viewName.Contains('.')
                && fieldMap.TryGetValue(fieldName, out MetaData? field) && field is not null)
            {
                // ADR-0039: resolving — views inherited via object or field `extends` belong to the field.
                foreach (var child in field.Children())
                {
                    if (child.Type == TYPE_VIEW && child.Name == viewName)
                    {
                        candidates.Add($"view \"{fieldName}.{viewName}\"");
                    }
                }
            }
        }
        return candidates;
    }

    private static (List<MetaData> Cycle, bool BadTarget) FindGroupSuperCycle(MetaData group)
    {
        var path = new List<MetaData> { group };
        var indexByNode = new Dictionary<MetaData, int>(ReferenceEqualityComparer.Instance) { [group] = 0 };
        MetaData? cur = group.SuperData;
        while (cur is not null)
        {
            if (cur.Type != TYPE_GROUP) return ([], true);
            if (indexByNode.TryGetValue(cur, out int existing))
            {
                var cycle = path.GetRange(existing, path.Count - existing);
                cycle.Add(cur);
                return (cycle, false);
            }
            indexByNode[cur] = path.Count;
            path.Add(cur);
            cur = cur.SuperData;
        }
        return ([], false);
    }

    public static IReadOnlyList<MetaError> ValidateGroups(MetaData root)
    {
        var errors = new List<MetaError>();
        MetaRoot? metaRoot = root as MetaRoot;
        var reportedCycleGroups = new HashSet<MetaData>(ReferenceEqualityComparer.Instance);
        var brokenGroups = new HashSet<MetaData>(ReferenceEqualityComparer.Instance);

        // ADR-0039 sanctioned own: root has no super chain.
        var objects = root.OwnChildren().Where(c => c.Type == TYPE_OBJECT).ToList();

        // Pass 1: Checks on declared (`OwnChildren`) group `extends` before reading effective `@views`.
        foreach (var obj in objects)
        {
            foreach (var child in obj.OwnChildren())
            {
                if (!IsViewsGroup(child)) continue;
                MetaData? sup = child.SuperData;
                if (sup is not null && sup.Type != TYPE_GROUP)
                {
                    brokenGroups.Add(child);
                    errors.Add(new MetaError(
                        $"group \"{child.Name}\" on \"{obj.Name}\" extends {sup.Type}.{sup.SubType} \"{sup.Name}\", " +
                        "which is not a group — a group may only extend another group.",
                        ErrorCode.ERR_GROUP_EXTENDS_NOT_GROUP,
                        Envelope: child.Source));
                    continue;
                }
                var (cycle, badTarget) = FindGroupSuperCycle(child);
                if (badTarget)
                {
                    brokenGroups.Add(child);
                    continue;
                }
                if (cycle.Count > 0)
                {
                    brokenGroups.Add(child);
                    MetaData start = cycle[0];
                    if (!reportedCycleGroups.Contains(start))
                    {
                        foreach (var node in cycle) reportedCycleGroups.Add(node);
                        string chain = string.Join(" -> ", cycle.Select(n => $"{GroupOwnerName(n)}.{n.Name}"));
                        errors.Add(new MetaError(
                            $"group \"{start.Name}\" on \"{GroupOwnerName(start)}\" has an extends cycle: {chain}",
                            ErrorCode.ERR_GROUP_EXTENDS_CYCLE,
                            Envelope: start.Source));
                    }
                }
            }
        }

        // Pass 2: Entry resolution on effective `group.views` and effective `@views` (ADR-0039).
        foreach (var obj in objects)
        {
            var fieldMap = EffectiveFieldMapForGroups(obj, metaRoot);
            if (fieldMap is null) continue;

            foreach (var group in obj.Children())
            {
                if (!IsViewsGroup(group) || brokenGroups.Contains(group)) continue;
                var entries = EffectiveGroupViews(group);
                if (entries.Count == 0) continue;

                bool isInherited = !ReferenceEquals(group.Parent, obj);
                var baseFieldMap = isInherited && group.Parent is not null
                    ? EffectiveFieldMapForGroups(group.Parent, metaRoot)
                    : null;
                var errSource = isInherited ? obj.Source : group.Source;

                foreach (var entry in entries)
                {
                    var candidates = ResolveGroupEntryCandidates(fieldMap, entry);
                    if (candidates.Count == 0)
                    {
                        if (ScreenMaps.ResolveGroupPlaceEntry(root, obj, entry) is not null)
                        {
                            continue;
                        }
                        if (isInherited && baseFieldMap is not null
                            && ResolveGroupEntryCandidates(baseFieldMap, entry).Count == 0
                            && ScreenMaps.ResolveGroupPlaceEntry(root, group.Parent!, entry) is null)
                        {
                            continue;
                        }
                        errors.Add(new MetaError(
                            $"group \"{group.Name}\" on \"{obj.Name}\" names view entry \"{entry}\", " +
                            $"which does not resolve — an entry must name a field of \"{obj.Name}\" " +
                            "or a \"<field>.<view>\" declared on one of its fields",
                            ErrorCode.ERR_GROUP_VIEW_UNRESOLVED,
                            Envelope: errSource));
                    }
                    else if (candidates.Count > 1)
                    {
                        if (isInherited && baseFieldMap is not null
                            && ResolveGroupEntryCandidates(baseFieldMap, entry).Count > 1)
                        {
                            continue;
                        }
                        errors.Add(new MetaError(
                            $"group \"{group.Name}\" on \"{obj.Name}\" names view entry \"{entry}\", " +
                            $"which is ambiguous ({string.Join(", ", candidates)})",
                            ErrorCode.ERR_GROUP_VIEW_AMBIGUOUS,
                            Envelope: errSource));
                    }
                }
            }
        }

        return errors;
    }
}
