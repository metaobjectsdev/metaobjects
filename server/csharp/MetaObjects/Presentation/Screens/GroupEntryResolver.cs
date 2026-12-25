// Resolution helpers for relationship, relationship.group, nested section group, and
// action entries in `group.views @views` (ADR-0075 build 5).
// Mirrors TypeScript `presentation/screens/group-entry-resolver.ts`.
//
// Kept in its own class/methods so sibling entry kinds (such as `place`) merge cleanly.

using MetaObjects.Core.Transition;
using MetaObjects.Meta;
using static MetaObjects.Core.Api.ApiConstants;
using static MetaObjects.Core.Object.ObjectConstants;
using static MetaObjects.Core.Relationship.RelationshipConstants;
using static MetaObjects.Presentation.Screens.ScreensConstants;
using static MetaObjects.Shared.BaseTypes;

namespace MetaObjects.Presentation.Screens;

/// <summary>What kind of element a flattened entry of <see cref="MetaGroups.GroupViews"/> resolved to.</summary>
public enum GroupViewEntryKind
{
    Field,
    Relationship,
    RelationshipGroup,
    Action,
    Unresolved,
}

/// <summary>Which kind of action a <see cref="GroupViewEntryKind.Action"/> entry resolved to.</summary>
public enum GroupViewActionKind
{
    Builtin,
    Transition,
    Command,
}

internal sealed class ObjectGroupEntryScope(
    MetaData obj,
    Dictionary<string, MetaData> relationships,
    Dictionary<string, MetaData> sectionGroups,
    Dictionary<string, MetaData> transitions,
    Dictionary<string, List<MetaData>> commands,
    bool hasBuiltInActions)
{
    public MetaData Object { get; } = obj;
    public Dictionary<string, MetaData> Relationships { get; } = relationships;
    public Dictionary<string, MetaData> SectionGroups { get; } = sectionGroups;
    public Dictionary<string, MetaData> Transitions { get; } = transitions;
    public Dictionary<string, List<MetaData>> Commands { get; } = commands;
    public bool HasBuiltInActions { get; } = hasBuiltInActions;
}

internal sealed record ResolvedExtendedEntry(
    GroupViewEntryKind Kind,
    MetaData? Relationship = null,
    MetaData? TargetGroup = null,
    MetaData? SectionGroup = null,
    MetaData? Action = null,
    GroupViewActionKind? ActionKind = null);

internal static class GroupEntryResolver
{
    private static readonly HashSet<string> BuiltInActionSet =
        new(BUILT_IN_GROUP_ACTIONS, StringComparer.Ordinal);

    private static readonly HashSet<string> ReservedActionGroupNames =
        new([GROUP_NAME_CREATE, GROUP_NAME_UPDATE], StringComparer.Ordinal);

    internal static bool IsViewsGroup(MetaData node) =>
        node.Type == TYPE_GROUP && node.SubType == GROUP_SUBTYPE_VIEWS;

    internal static MetaData? ResolveRelationshipTargetGroup(MetaData rel, string groupName)
    {
        if (rel.Attr(RELATIONSHIP_ATTR_OBJECT_REF) is not string objRef || objRef.Length == 0)
            return null;
        MetaData? target = Lifecycles.ResolveObjectOn(rel, objRef);
        if (target is null || target.Type != TYPE_OBJECT) return null;
        return target.Children().FirstOrDefault(c => IsViewsGroup(c) && c.Name == groupName);
    }

    internal static ObjectGroupEntryScope BuildScope(MetaData obj, MetaData? root = null)
    {
        bool isEntity = obj.SubType == OBJECT_SUBTYPE_ENTITY;
        var relationships = new Dictionary<string, MetaData>(StringComparer.Ordinal);
        var sectionGroups = new Dictionary<string, MetaData>(StringComparer.Ordinal);

        // ADR-0039: resolving — inherited relationships and groups belong to the object.
        foreach (var child in obj.Children())
        {
            if (child.Type == TYPE_RELATIONSHIP)
            {
                relationships[child.Name] = child;
            }
            else if (IsViewsGroup(child))
            {
                if (isEntity && ReservedActionGroupNames.Contains(child.Name)) continue;
                sectionGroups[child.Name] = child;
            }
        }

        var transitions = new Dictionary<string, MetaData>(StringComparer.Ordinal);
        var commands = new Dictionary<string, List<MetaData>>(StringComparer.Ordinal);

        if (isEntity)
        {
            var lineage = Lifecycles.EntityLineage(obj);
            var claimedSameNameTransitions = new HashSet<string>(StringComparer.Ordinal);
            var treeRoot = root ?? obj.Root();
            var seenPkgCmd = new HashSet<string>(StringComparer.Ordinal);

            foreach (var top in treeRoot.OwnChildren())
            {
                if (top.Type != TYPE_API || top.SubType != API_SUBTYPE_OPERATIONAL) continue;
                string apiPkg = NamingRefs.EffectivePackageOf(top);
                foreach (var op in top.Children())
                {
                    if (op.Type != TYPE_OPERATION || op.SubType != OPERATION_SUBTYPE_COMMAND) continue;
                    MetaData? target = Lifecycles.OperationTarget(op);
                    if (target is null || !lineage.Any(e => ReferenceEquals(e, target))) continue;
                    string dedupeKey = $"{apiPkg}\0{op.Name}";
                    if (!seenPkgCmd.Add(dedupeKey)) continue;
                    if (!commands.TryGetValue(op.Name, out var list))
                    {
                        list = [];
                        commands[op.Name] = list;
                    }
                    list.Add(op);
                    foreach (var tName in Lifecycles.StringList(op, OPERATION_ATTR_TRANSITIONS))
                    {
                        if (tName == op.Name) claimedSameNameTransitions.Add(tName);
                    }
                }
            }

            foreach (var t in Lifecycles.EntityTransitions(obj))
            {
                if (claimedSameNameTransitions.Contains(t.Name)) continue;
                transitions[t.Name] = t;
            }
        }

        return new ObjectGroupEntryScope(obj, relationships, sectionGroups, transitions, commands, isEntity);
    }

    internal static List<string> ResolveRelationSectionActionCandidates(
        ObjectGroupEntryScope scope,
        string entry)
    {
        var candidates = new List<string>();
        if (entry.Length == 0) return candidates;

        int dotIdx = entry.IndexOf('.');
        if (dotIdx == -1)
        {
            if (scope.Relationships.ContainsKey(entry))
                candidates.Add($"relationship \"{entry}\"");
            if (scope.SectionGroups.ContainsKey(entry))
                candidates.Add($"group \"{entry}\"");
            if (scope.HasBuiltInActions && BuiltInActionSet.Contains(entry))
                candidates.Add($"action \"{entry}\"");
            if (scope.Transitions.ContainsKey(entry))
                candidates.Add($"transition \"{entry}\"");
            if (scope.Commands.TryGetValue(entry, out var cmds))
            {
                for (int i = 0; i < cmds.Count; i++)
                    candidates.Add($"command \"{entry}\"");
            }
        }
        else
        {
            string relName = entry[..dotIdx];
            string groupName = entry[(dotIdx + 1)..];
            if (relName.Length > 0 && groupName.Length > 0 && !groupName.Contains('.')
                && scope.Relationships.TryGetValue(relName, out var rel)
                && ResolveRelationshipTargetGroup(rel, groupName) is not null)
            {
                candidates.Add($"relationship group \"{relName}.{groupName}\"");
            }
        }
        return candidates;
    }

    internal static ResolvedExtendedEntry? ResolveRelationSectionActionTarget(
        ObjectGroupEntryScope scope,
        string entry)
    {
        if (entry.Length == 0) return null;

        int dotIdx = entry.IndexOf('.');
        if (dotIdx == -1)
        {
            if (scope.Relationships.TryGetValue(entry, out var rel))
                return new ResolvedExtendedEntry(GroupViewEntryKind.Relationship, Relationship: rel);
            if (scope.SectionGroups.TryGetValue(entry, out var section))
                return new ResolvedExtendedEntry(GroupViewEntryKind.Field, SectionGroup: section);
            if (scope.HasBuiltInActions && BuiltInActionSet.Contains(entry))
                return new ResolvedExtendedEntry(GroupViewEntryKind.Action, Action: null, ActionKind: GroupViewActionKind.Builtin);
            if (scope.Transitions.TryGetValue(entry, out var transition))
                return new ResolvedExtendedEntry(GroupViewEntryKind.Action, Action: transition, ActionKind: GroupViewActionKind.Transition);
            if (scope.Commands.TryGetValue(entry, out var cmds) && cmds.Count > 0)
                return new ResolvedExtendedEntry(GroupViewEntryKind.Action, Action: cmds[0], ActionKind: GroupViewActionKind.Command);
            return null;
        }

        string relName = entry[..dotIdx];
        string groupName = entry[(dotIdx + 1)..];
        if (relName.Length == 0 || groupName.Length == 0 || groupName.Contains('.')) return null;
        if (!scope.Relationships.TryGetValue(relName, out var relationship)) return null;
        MetaData? targetGroup = ResolveRelationshipTargetGroup(relationship, groupName);
        if (targetGroup is null) return null;
        return new ResolvedExtendedEntry(
            GroupViewEntryKind.RelationshipGroup,
            Relationship: relationship,
            TargetGroup: targetGroup);
    }
}
