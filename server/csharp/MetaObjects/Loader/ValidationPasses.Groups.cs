// Load-time validation for `group.members` and `member.field` (ADR-0075).
// Mirrors TypeScript `presentation/screens/validate-groups.ts`.

using MetaObjects.Core.Reporting;
using MetaObjects.Meta;
using static MetaObjects.Core.Field.FieldConstants;
using static MetaObjects.Core.Object.ObjectConstants;
using static MetaObjects.Presentation.Screens.ScreensConstants;
using static MetaObjects.Shared.BaseTypes;

namespace MetaObjects.Loader;

public static partial class ValidationPasses
{
    private static bool IsMembersGroup(MetaData node) =>
        node.Type == TYPE_GROUP && node.SubType == GROUP_SUBTYPE_MEMBERS;

    private static bool IsFieldMember(MetaData node) =>
        node.Type == TYPE_MEMBER && node.SubType == MEMBER_SUBTYPE_FIELD;

    private static string GroupOwnerName(MetaData node) => node.Parent?.Name ?? "";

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

        // Pass 1: Checks 2 & 3 on declared (`OwnChildren`) groups before reading effective members.
        foreach (var obj in objects)
        {
            foreach (var child in obj.OwnChildren())
            {
                if (!IsMembersGroup(child)) continue;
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

        // Pass 2: Checks 1 & 4 on effective members of valid groups.
        foreach (var obj in objects)
        {
            var fieldMap = EffectiveFieldMapForGroups(obj, metaRoot);
            if (fieldMap is null) continue;

            foreach (var group in obj.OwnChildren())
            {
                if (!IsMembersGroup(group) || brokenGroups.Contains(group)) continue;
                bool checkFormExclude = group.Name is GROUP_NAME_CREATE or GROUP_NAME_UPDATE;
                // ADR-0039: resolving — inspect effective members.
                foreach (var member in group.Children())
                {
                    if (!IsFieldMember(member)) continue;
                    var memberSource = ReferenceEquals(member.Parent, group) ? member.Source : group.Source;
                    if (!fieldMap.TryGetValue(member.Name, out MetaData? field))
                    {
                        errors.Add(new MetaError(
                            $"group \"{group.Name}\" on \"{obj.Name}\" names member \"{member.Name}\", " +
                            $"which is not a field of \"{obj.Name}\"",
                            ErrorCode.ERR_GROUP_MEMBER_UNRESOLVED,
                            Envelope: memberSource));
                        continue;
                    }
                    if (checkFormExclude && field is not null && field.Attr(FIELD_ATTR_FORM_EXCLUDE) is true)
                    {
                        errors.Add(new MetaError(
                            $"group \"{group.Name}\" on \"{obj.Name}\" includes field \"{member.Name}\", " +
                            "which has @formExclude: true — remove the member from the group or drop @formExclude",
                            ErrorCode.ERR_GROUP_MEMBER_FORM_EXCLUDED,
                            Envelope: memberSource));
                    }
                }
            }

            // Check 4 edge case: inherited create/update group where this child newly sets @formExclude.
            foreach (var group in obj.Children())
            {
                if (!IsMembersGroup(group) || ReferenceEquals(group.Parent, obj) || brokenGroups.Contains(group)) continue;
                if (group.Name is not (GROUP_NAME_CREATE or GROUP_NAME_UPDATE)) continue;
                var baseFields = group.Parent is not null ? EffectiveFieldMapForGroups(group.Parent, metaRoot) : null;
                foreach (var member in group.Children())
                {
                    if (!IsFieldMember(member)) continue;
                    if (!fieldMap.TryGetValue(member.Name, out MetaData? field) || field is null) continue;
                    if (field.Attr(FIELD_ATTR_FORM_EXCLUDE) is not true) continue;
                    if (baseFields is not null && baseFields.TryGetValue(member.Name, out MetaData? baseField)
                        && baseField is not null && baseField.Attr(FIELD_ATTR_FORM_EXCLUDE) is true)
                    {
                        continue;
                    }
                    errors.Add(new MetaError(
                        $"group \"{group.Name}\" on \"{obj.Name}\" includes field \"{member.Name}\", " +
                        "which has @formExclude: true — remove the member from the group or drop @formExclude",
                        ErrorCode.ERR_GROUP_MEMBER_FORM_EXCLUDED,
                        Envelope: field.Source));
                }
            }
        }

        return errors;
    }
}
