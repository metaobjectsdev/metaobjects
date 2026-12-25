// Places, `@opens` resolution, group `@views` place-entry fallback, and the screen map accessor
// (`ScreenMaps.ScreenMap(root)`). Mirrors TypeScript `presentation/screens/places.ts`.

using MetaObjects.Core.Reporting;
using MetaObjects.Core.Transition;
using MetaObjects.Meta;
using static MetaObjects.Core.Api.ApiConstants;
using static MetaObjects.Core.Documentation.DocumentationConstants;
using static MetaObjects.Core.Identity.IdentityConstants;
using static MetaObjects.Core.Object.ObjectConstants;
using static MetaObjects.Core.Relationship.RelationshipConstants;
using static MetaObjects.Core.Transition.TransitionConstants;
using static MetaObjects.Persistence.Origin.OriginConstants;
using static MetaObjects.Presentation.Screens.ScreensConstants;
using static MetaObjects.Presentation.View.ViewConstants;
using static MetaObjects.Shared.BaseTypes;
using static MetaObjects.Shared.Structural;

namespace MetaObjects.Presentation.Screens;

/// <summary>One place on the screen map.</summary>
public sealed record ScreenPlace(
    string Name,
    string Kind,
    string? Title,
    string? Parent,
    string? Object,
    string? Group);

/// <summary>One directed move between two places on the screen map.</summary>
public sealed record ScreenArrow(
    string From,
    string To,
    string Kind);

/// <summary>The complete screen map of a loaded model, in canonical fixed order.</summary>
public sealed record ScreenMap(
    IReadOnlyList<ScreenPlace> Places,
    IReadOnlyList<ScreenArrow> Arrows);

/// <summary>Screen map accessor and place resolution helpers.</summary>
public static class ScreenMaps
{
    private static readonly HashSet<string> BuiltinObjectActions = new(StringComparer.Ordinal)
    {
        "create", "update", "delete",
    };

    private static readonly HashSet<string> StandardGroupSet = new(STANDARD_GROUP_NAMES, StringComparer.Ordinal);

    internal static bool IsViewsGroup(MetaData node) =>
        node.Type == TYPE_GROUP && node.SubType == GROUP_SUBTYPE_VIEWS;

    internal static bool IsPlacePage(MetaData node) =>
        node.Type == TYPE_PLACE && node.SubType == PLACE_SUBTYPE_PAGE;

    internal static string? StringAttr(MetaData node, string attr) =>
        node.Attr(attr) is string s && s.Length > 0 ? s : null;

    internal static List<string> StringArrayAttr(MetaData node, string attr)
    {
        var raw = node.Attr(attr);
        if (raw is IEnumerable<string> sl) return sl.ToList();
        if (raw is IEnumerable<object?> ol) return ol.OfType<string>().ToList();
        return [];
    }

    /// <summary>Whether <paramref name="obj"/> is a drawn object (concrete entity or projection with a store).</summary>
    public static bool IsDrawnObject(MetaData obj)
    {
        if (obj.Type != TYPE_OBJECT) return false;
        if (obj.SubType != OBJECT_SUBTYPE_ENTITY && obj.SubType != OBJECT_SUBTYPE_PROJECTION) return false;
        if (obj.IsAbstract) return false;
        return obj.Children().Any(c => c.Type == TYPE_SOURCE);
    }

    private static string[] AllowedBaseScreenKinds(string subType) => subType switch
    {
        OBJECT_SUBTYPE_ENTITY => ENTITY_SCREEN_GROUP_NAMES,
        OBJECT_SUBTYPE_PROJECTION => PROJECTION_SCREEN_GROUP_NAMES,
        _ => [],
    };

    private static string? ExtraScreenGroupKind(MetaData group, HashSet<string> allowed)
    {
        if (StandardGroupSet.Contains(group.Name)) return null;
        var visited = new HashSet<MetaData>(ReferenceEqualityComparer.Instance) { group };
        MetaData? cur = group.SuperData;
        while (cur is not null && visited.Add(cur))
        {
            if (cur.Type != TYPE_GROUP) return null;
            if (allowed.Contains(cur.Name)) return cur.Name;
            cur = cur.SuperData;
        }
        return null;
    }

    internal sealed record DerivedPlaceInfo(string GroupName, string ScreenKind, string PlaceName, MetaData? GroupNode);

    internal sealed record WrittenPlaceInfo(MetaData Node, string Name, string? ParentName, MetaData TopLevel, string Pkg);

    internal sealed class PlaceIndex
    {
        public required MetaData Root { get; init; }
        public required List<MetaData> DrawnObjects { get; init; }
        public required Dictionary<MetaData, string> ObjectQualifier { get; init; }
        public required Dictionary<MetaData, List<DerivedPlaceInfo>> DerivedByObject { get; init; }
        public required List<WrittenPlaceInfo> WrittenPlaces { get; init; }
        public required Dictionary<MetaData, WrittenPlaceInfo> WrittenByNode { get; init; }
        public required Dictionary<string, WrittenPlaceInfo> TopLevelWrittenByKey { get; init; }
        public required List<MetaData> Commands { get; init; }
    }

    internal static PlaceIndex BuildPlaceIndex(MetaData root)
    {
        var topLevel = root.OwnChildren();
        var objects = topLevel.Where(c => c.Type == TYPE_OBJECT).ToList();
        var drawnObjects = objects.Where(IsDrawnObject).ToList();

        var objNameCounts = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var obj in drawnObjects)
        {
            objNameCounts[obj.Name] = objNameCounts.GetValueOrDefault(obj.Name) + 1;
        }
        var objectQualifier = new Dictionary<MetaData, string>(ReferenceEqualityComparer.Instance);
        foreach (var obj in drawnObjects)
        {
            objectQualifier[obj] = objNameCounts[obj.Name] > 1 ? obj.ResolutionKey() : obj.Name;
        }

        var derivedByObject = new Dictionary<MetaData, List<DerivedPlaceInfo>>(ReferenceEqualityComparer.Instance);
        foreach (var obj in drawnObjects)
        {
            string qualifier = objectQualifier[obj];
            string[] baseKinds = AllowedBaseScreenKinds(obj.SubType);
            var allowedSet = new HashSet<string>(baseKinds, StringComparer.Ordinal);
            var effGroups = obj.Children().Where(IsViewsGroup).ToList();
            var groupByName = new Dictionary<string, MetaData>(StringComparer.Ordinal);
            foreach (var g in effGroups) groupByName[g.Name] = g;

            var list = new List<DerivedPlaceInfo>();
            foreach (var k in baseKinds)
            {
                groupByName.TryGetValue(k, out var gNode);
                list.Add(new DerivedPlaceInfo(k, k, $"{qualifier}.{k}", gNode));
            }
            foreach (var g in effGroups)
            {
                var extraKind = ExtraScreenGroupKind(g, allowedSet);
                if (extraKind is not null)
                {
                    list.Add(new DerivedPlaceInfo(g.Name, extraKind, $"{qualifier}.{g.Name}", g));
                }
            }
            derivedByObject[obj] = list;
        }

        var topPlaces = topLevel.Where(IsPlacePage).ToList();
        var topPlaceNameCounts = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var p in topPlaces)
        {
            topPlaceNameCounts[p.Name] = topPlaceNameCounts.GetValueOrDefault(p.Name) + 1;
        }

        var writtenPlaces = new List<WrittenPlaceInfo>();
        var writtenByNode = new Dictionary<MetaData, WrittenPlaceInfo>(ReferenceEqualityComparer.Instance);
        var topLevelWrittenByKey = new Dictionary<string, WrittenPlaceInfo>(StringComparer.Ordinal);

        void CollectPlace(MetaData node, string? parentName, MetaData topNode, string pkg)
        {
            string name = parentName is null && topPlaceNameCounts.GetValueOrDefault(node.Name) > 1
                ? node.ResolutionKey()
                : node.Name;
            var info = new WrittenPlaceInfo(node, name, parentName, topNode, pkg);
            writtenPlaces.Add(info);
            writtenByNode[node] = info;
            if (parentName is null) topLevelWrittenByKey[node.ResolutionKey()] = info;
            foreach (var child in node.OwnChildren())
            {
                if (IsPlacePage(child)) CollectPlace(child, name, topNode, pkg);
            }
        }

        foreach (var p in topPlaces)
        {
            CollectPlace(p, null, p, NamingRefs.EffectivePackageOf(p));
        }

        var commands = new List<MetaData>();
        foreach (var child in topLevel)
        {
            if (child.Type != TYPE_API) continue;
            foreach (var op in child.OwnChildren())
            {
                if (op.Type == TYPE_OPERATION && op.SubType == OPERATION_SUBTYPE_COMMAND)
                {
                    commands.Add(op);
                }
            }
        }

        return new PlaceIndex
        {
            Root = root,
            DrawnObjects = drawnObjects,
            ObjectQualifier = objectQualifier,
            DerivedByObject = derivedByObject,
            WrittenPlaces = writtenPlaces,
            WrittenByNode = writtenByNode,
            TopLevelWrittenByKey = topLevelWrittenByKey,
            Commands = commands,
        };
    }

    internal static WrittenPlaceInfo? ResolveWrittenPlace(PlaceIndex index, string reference, MetaData referrerNode)
    {
        if (reference.Length == 0) return null;
        var (_, tail) = NamingRefs.SplitChildTail(reference);
        if (tail.Length > 0) return null;

        var referrerTop = NamingRefs.TopLevelNodeOf(referrerNode);
        string referrerPkg = NamingRefs.EffectivePackageOf(referrerTop);

        if (reference.Contains(PACKAGE_SEPARATOR, StringComparison.Ordinal))
        {
            IReadOnlyList<string> keys;
            try { keys = NamingRefs.OwnerCandidateKeys(reference, referrerPkg); }
            catch (RefOverDropException) { return null; }
            foreach (var k in keys)
            {
                if (index.TopLevelWrittenByKey.TryGetValue(k, out var hit)) return hit;
            }
            return null;
        }

        if (IsPlacePage(referrerTop))
        {
            var localStep = index.WrittenPlaces.FirstOrDefault(
                p => p.ParentName is not null && ReferenceEquals(p.TopLevel, referrerTop) && p.Node.Name == reference);
            if (localStep is not null) return localStep;
        }

        IReadOnlyList<string> bareKeys;
        try { bareKeys = NamingRefs.OwnerCandidateKeys(reference, referrerPkg); }
        catch (RefOverDropException) { return null; }
        foreach (var k in bareKeys)
        {
            if (index.TopLevelWrittenByKey.TryGetValue(k, out var hit)) return hit;
        }

        if (referrerPkg.Length > 0)
        {
            var samePkgStep = index.WrittenPlaces.FirstOrDefault(
                p => p.ParentName is not null && p.Pkg == referrerPkg && p.Node.Name == reference);
            if (samePkgStep is not null) return samePkgStep;
        }
        return index.WrittenPlaces.FirstOrDefault(
            p => p.ParentName is not null && p.Pkg.Length == 0 && p.Node.Name == reference);
    }

    internal enum PlaceResolutionStatus { Ok, OkAbstractTemplate, Abstract, NoStore, NoGroup, Missing }

    internal readonly record struct PlaceResolution(
        PlaceResolutionStatus Status,
        string? PlaceName = null,
        string? ObjectName = null,
        string? GroupName = null);

    private static PlaceResolution ResolveDerivedPlace(PlaceIndex index, string reference, MetaData referrerNode)
    {
        var (owner, tail) = NamingRefs.SplitChildTail(reference);
        if (!tail.StartsWith('.')) return new(PlaceResolutionStatus.Missing);
        string groupName = tail[1..];
        if (groupName.Length == 0 || groupName.Contains('.')) return new(PlaceResolutionStatus.Missing);

        string referrerPkg = NamingRefs.EffectivePackageOf(NamingRefs.TopLevelNodeOf(referrerNode));
        MetaData? obj;
        try { obj = NamingRefs.ResolveObjectRef(index.Root, owner, referrerPkg); }
        catch (RefOverDropException) { return new(PlaceResolutionStatus.Missing); }
        if (obj is null) return new(PlaceResolutionStatus.Missing);
        if (obj.IsAbstract) return new(PlaceResolutionStatus.Abstract, ObjectName: obj.Name);
        if (!IsDrawnObject(obj)) return new(PlaceResolutionStatus.NoStore, ObjectName: obj.Name);

        if (index.DerivedByObject.TryGetValue(obj, out var derived))
        {
            var hit = derived.FirstOrDefault(d => d.GroupName == groupName);
            if (hit is not null) return new(PlaceResolutionStatus.Ok, PlaceName: hit.PlaceName);
        }
        return new(PlaceResolutionStatus.NoGroup, ObjectName: obj.Name, GroupName: groupName);
    }

    private static bool ShortFormMatchesAbstractObject(MetaData obj, string groupName)
    {
        string[] baseKinds = AllowedBaseScreenKinds(obj.SubType);
        if (baseKinds.Length == 0) return false;
        var allowedSet = new HashSet<string>(baseKinds, StringComparer.Ordinal);
        if (allowedSet.Contains(groupName)) return true;
        foreach (var child in obj.Children())
        {
            if (IsViewsGroup(child) && child.Name == groupName && ExtraScreenGroupKind(child, allowedSet) is not null)
            {
                return true;
            }
        }
        return false;
    }

    internal static PlaceResolution ResolveOpensTarget(
        PlaceIndex index,
        string reference,
        MetaData referrerNode,
        MetaData? shortFormOwner)
    {
        if (reference.Length == 0) return new(PlaceResolutionStatus.Missing);
        var (_, tail) = NamingRefs.SplitChildTail(reference);
        if (tail.Length > 0) return ResolveDerivedPlace(index, reference, referrerNode);

        if (shortFormOwner is not null && !reference.Contains(PACKAGE_SEPARATOR, StringComparison.Ordinal))
        {
            if (IsDrawnObject(shortFormOwner) && index.DerivedByObject.TryGetValue(shortFormOwner, out var derived))
            {
                var hit = derived.FirstOrDefault(d => d.GroupName == reference);
                if (hit is not null) return new(PlaceResolutionStatus.Ok, PlaceName: hit.PlaceName);
            }
            else if (shortFormOwner.IsAbstract && ShortFormMatchesAbstractObject(shortFormOwner, reference))
            {
                return new(PlaceResolutionStatus.OkAbstractTemplate);
            }
        }

        var written = ResolveWrittenPlace(index, reference, referrerNode);
        if (written is not null) return new(PlaceResolutionStatus.Ok, PlaceName: written.Name);
        return new(PlaceResolutionStatus.Missing);
    }

    internal static string FormatUnresolvedMessage(string carrier, string target, PlaceResolution res) => res.Status switch
    {
        PlaceResolutionStatus.Abstract =>
            $"{carrier} opens \"{target}\", which does not resolve — \"{res.ObjectName}\" is abstract and has no places",
        PlaceResolutionStatus.NoStore =>
            $"{carrier} opens \"{target}\", which does not resolve — \"{res.ObjectName}\" has no store and has no places",
        PlaceResolutionStatus.NoGroup =>
            $"{carrier} opens \"{target}\", which does not resolve — \"{res.ObjectName}\" has no place \"{res.GroupName}\"",
        _ =>
            $"{carrier} opens \"{target}\", which does not resolve to any place",
    };

    private static bool ObjectHasOwnNamedMember(PlaceIndex index, MetaData obj, string entry)
    {
        if (BuiltinObjectActions.Contains(entry)) return true;

        if (obj.SubType == OBJECT_SUBTYPE_REPORT && index.Root is MetaRoot metaRoot && obj is MetaObject reportObj)
        {
            try
            {
                var shape = ReportShapes.Of(reportObj, metaRoot);
                if (shape.Fields.Any(f => f.Name == entry)) return true;
            }
            catch
            {
                // Malformed report is diagnosed by ValidateReporting.
            }
        }

        foreach (var child in obj.Children())
        {
            if ((child.Type == TYPE_FIELD || child.Type == TYPE_RELATIONSHIP || child.Type == TYPE_GROUP)
                && child.Name == entry)
            {
                return true;
            }
        }

        if (obj.SubType == OBJECT_SUBTYPE_ENTITY)
        {
            foreach (var tr in Lifecycles.EntityTransitions(obj))
            {
                if (tr.Name == entry) return true;
            }
            var lineage = Lifecycles.EntityLineage(obj);
            foreach (var op in index.Commands)
            {
                if (op.Name != entry) continue;
                var target = Lifecycles.OperationTarget(op);
                if (target is not null && lineage.Any(e => ReferenceEquals(e, target))) return true;
            }
        }

        return false;
    }

    /// <summary>
    /// Dedicated resolver for a place name written as an entry of a group's <c>@views</c>.
    /// Looked up only when the owning object has no field, relationship, group or action of that name.
    /// </summary>
    public static MetaData? ResolveGroupPlaceEntry(MetaData root, MetaData obj, string entry)
    {
        if (entry.Length == 0 || entry.Contains('.')) return null;
        var index = BuildPlaceIndex(root);
        if (ObjectHasOwnNamedMember(index, obj, entry)) return null;
        return ResolveWrittenPlace(index, entry, obj)?.Node;
    }

    private static string? DerivedHotlinkTarget(PlaceIndex index, MetaData obj, MetaData field, string selfViewPlace)
    {
        if (Lifecycles.PrimaryKeyFields(obj).Contains(field.Name, StringComparer.Ordinal))
        {
            return selfViewPlace;
        }

        foreach (var child in obj.Children())
        {
            if (child.Type != TYPE_IDENTITY || child.SubType != IDENTITY_SUBTYPE_REFERENCE) continue;
            if (!StringArrayAttr(child, IDENTITY_ATTR_FIELDS).Contains(field.Name, StringComparer.Ordinal)) continue;
            string? refStr = StringAttr(child, IDENTITY_REFERENCE_ATTR_REFERENCES);
            if (refStr is null) continue;
            var targetObj = Lifecycles.ResolveObjectOn(child, refStr);
            if (targetObj is not null && IsDrawnObject(targetObj))
            {
                return $"{index.ObjectQualifier[targetObj]}.{GROUP_NAME_VIEW}";
            }
        }

        foreach (var child in field.Children())
        {
            if (child.Type != TYPE_ORIGIN || child.SubType != ORIGIN_SUBTYPE_PASSTHROUGH) continue;
            string? fromRef = StringAttr(child, ORIGIN_PASSTHROUGH_ATTR_FROM);
            if (fromRef is null) continue;
            var targetObj = Lifecycles.ResolveObjectOn(child, fromRef);
            if (targetObj is null || !IsDrawnObject(targetObj)) continue;
            bool hasVia = StringAttr(child, ORIGIN_PASSTHROUGH_ATTR_VIA) is not null;
            if (hasVia) return $"{index.ObjectQualifier[targetObj]}.{GROUP_NAME_VIEW}";
            var baseOfProjection = obj.SubType == OBJECT_SUBTYPE_PROJECTION ? Lifecycles.ProjectionBaseEntity(obj) : null;
            if (!ReferenceEquals(targetObj, obj) && !ReferenceEquals(targetObj, baseOfProjection))
            {
                return $"{index.ObjectQualifier[targetObj]}.{GROUP_NAME_VIEW}";
            }
        }

        return null;
    }

    /// <summary>Return the complete screen map (places and arrows, free and written) in canonical fixed order.</summary>
    public static ScreenMap ScreenMap(MetaData root)
    {
        var index = BuildPlaceIndex(root);
        var places = new List<ScreenPlace>();
        var arrowSet = new Dictionary<string, ScreenArrow>(StringComparer.Ordinal);

        void AddArrow(string from, string to, string kind)
        {
            if (from == to) return;
            string key = $"{from}\0{to}\0{kind}";
            arrowSet.TryAdd(key, new ScreenArrow(from, to, kind));
        }

        foreach (var wp in index.WrittenPlaces)
        {
            places.Add(new ScreenPlace(
                Name: wp.Name,
                Kind: wp.ParentName is null ? "page" : "step",
                Title: StringAttr(wp.Node, DOC_ATTR_TITLE),
                Parent: wp.ParentName,
                Object: null,
                Group: null));

            var firstStep = wp.Node.OwnChildren().FirstOrDefault(IsPlacePage);
            if (firstStep is not null && index.WrittenByNode.TryGetValue(firstStep, out var stepInfo))
            {
                AddArrow(wp.Name, stepInfo.Name, "free");
            }

            foreach (var target in StringArrayAttr(wp.Node, PLACE_ATTR_OPENS))
            {
                var res = ResolveOpensTarget(index, target, wp.Node, null);
                if (res.Status == PlaceResolutionStatus.Ok && res.PlaceName is not null)
                {
                    AddArrow(wp.Name, res.PlaceName, "written");
                }
            }
        }

        foreach (var obj in index.DrawnObjects)
        {
            string qualifier = index.ObjectQualifier[obj];
            var derived = index.DerivedByObject[obj];
            string listPlace = $"{qualifier}.{GROUP_NAME_LIST}";
            string viewPlace = $"{qualifier}.{GROUP_NAME_VIEW}";
            string createPlace = $"{qualifier}.{GROUP_NAME_CREATE}";
            string updatePlace = $"{qualifier}.{GROUP_NAME_UPDATE}";
            bool isEntity = obj.SubType == OBJECT_SUBTYPE_ENTITY;

            var effRels = new Dictionary<string, MetaData>(StringComparer.Ordinal);
            var effFields = new HashSet<string>(StringComparer.Ordinal);
            foreach (var child in obj.Children())
            {
                if (child.Type == TYPE_RELATIONSHIP) effRels[child.Name] = child;
                else if (child.Type == TYPE_FIELD) effFields.Add(child.Name);
            }

            foreach (var dp in derived)
            {
                places.Add(new ScreenPlace(
                    Name: dp.PlaceName,
                    Kind: dp.ScreenKind,
                    Title: dp.GroupNode is not null ? StringAttr(dp.GroupNode, DOC_ATTR_TITLE) : null,
                    Parent: null,
                    Object: qualifier,
                    Group: dp.GroupName));

                if (dp.ScreenKind == GROUP_NAME_LIST)
                {
                    AddArrow(dp.PlaceName, viewPlace, "free");
                    if (isEntity) AddArrow(dp.PlaceName, createPlace, "free");
                }
                else if (dp.ScreenKind == GROUP_NAME_VIEW && isEntity)
                {
                    AddArrow(dp.PlaceName, updatePlace, "free");
                    AddArrow(dp.PlaceName, listPlace, "free");
                }
                else if ((dp.ScreenKind == GROUP_NAME_CREATE || dp.ScreenKind == GROUP_NAME_UPDATE) && isEntity)
                {
                    AddArrow(dp.PlaceName, viewPlace, "free");
                }

                if (dp.ScreenKind == GROUP_NAME_LIST || dp.ScreenKind == GROUP_NAME_VIEW)
                {
                    foreach (var entry in MetaGroups.GroupViews(obj, dp.GroupName))
                    {
                        var view = entry.View;
                        if (view is null || view.SubType != VIEW_SUBTYPE_HOTLINK) continue;
                        string? explicitOpens = StringAttr(view, PLACE_ATTR_OPENS);
                        if (explicitOpens is not null)
                        {
                            var res = ResolveOpensTarget(index, explicitOpens, view, obj);
                            if (res.Status == PlaceResolutionStatus.Ok && res.PlaceName is not null)
                            {
                                AddArrow(dp.PlaceName, res.PlaceName, "written");
                            }
                        }
                        else if (entry.Field is not null)
                        {
                            string? derivedTarget = DerivedHotlinkTarget(index, obj, entry.Field, viewPlace);
                            if (derivedTarget is not null)
                            {
                                AddArrow(dp.PlaceName, derivedTarget, "free");
                            }
                        }
                    }
                }

                if (dp.GroupNode is not null)
                {
                    foreach (var rawEntry in StringArrayAttr(dp.GroupNode, GROUP_ATTR_VIEWS))
                    {
                        int dotIdx = rawEntry.IndexOf('.');
                        string head = dotIdx == -1 ? rawEntry : rawEntry[..dotIdx];
                        if (!effFields.Contains(head) && effRels.TryGetValue(head, out var rel))
                        {
                            string? targetRef = StringAttr(rel, RELATIONSHIP_ATTR_OBJECT_REF);
                            if (targetRef is not null)
                            {
                                var targetObj = Lifecycles.ResolveObjectOn(rel, targetRef);
                                if (targetObj is not null && IsDrawnObject(targetObj))
                                {
                                    string targetQual = index.ObjectQualifier[targetObj];
                                    bool isOne = Equals(rel.Attr(RELATIONSHIP_ATTR_CARDINALITY), CARDINALITY_ONE);
                                    if (!isOne)
                                    {
                                        AddArrow(dp.PlaceName, $"{targetQual}.{GROUP_NAME_VIEW}", "free");
                                        AddArrow(dp.PlaceName, $"{targetQual}.{GROUP_NAME_LIST}", "free");
                                    }
                                    else if (dp.ScreenKind != GROUP_NAME_CREATE && dp.ScreenKind != GROUP_NAME_UPDATE)
                                    {
                                        AddArrow(dp.PlaceName, $"{targetQual}.{GROUP_NAME_VIEW}", "free");
                                    }
                                }
                            }
                        }
                        else if (dotIdx == -1 && !ObjectHasOwnNamedMember(index, obj, rawEntry))
                        {
                            var written = ResolveWrittenPlace(index, rawEntry, obj);
                            if (written is not null)
                            {
                                AddArrow(dp.PlaceName, written.Name, "written");
                            }
                        }
                    }
                }
            }

            if (isEntity)
            {
                foreach (var tr in Lifecycles.EntityTransitions(obj))
                {
                    string? opens = StringAttr(tr, PLACE_ATTR_OPENS);
                    if (opens is null) continue;
                    var res = ResolveOpensTarget(index, opens, tr, null);
                    if (res.Status != PlaceResolutionStatus.Ok || res.PlaceName is null) continue;
                    foreach (var dp in derived)
                    {
                        if (dp.ScreenKind == GROUP_NAME_VIEW
                            || (dp.GroupNode is not null && StringArrayAttr(dp.GroupNode, GROUP_ATTR_VIEWS).Contains(tr.Name, StringComparer.Ordinal)))
                        {
                            AddArrow(dp.PlaceName, res.PlaceName, "written");
                        }
                    }
                }

                var lineage = Lifecycles.EntityLineage(obj);
                foreach (var op in index.Commands)
                {
                    string? opens = StringAttr(op, PLACE_ATTR_OPENS);
                    if (opens is null) continue;
                    var target = Lifecycles.OperationTarget(op);
                    if (target is null || !lineage.Any(e => ReferenceEquals(e, target))) continue;
                    var res = ResolveOpensTarget(index, opens, op, null);
                    if (res.Status != PlaceResolutionStatus.Ok || res.PlaceName is null) continue;
                    string defaultKind = Lifecycles.OperationIsKeyed(op) ? GROUP_NAME_VIEW : GROUP_NAME_LIST;
                    foreach (var dp in derived)
                    {
                        if (dp.ScreenKind == defaultKind
                            || (dp.GroupNode is not null && StringArrayAttr(dp.GroupNode, GROUP_ATTR_VIEWS).Contains(op.Name, StringComparer.Ordinal)))
                        {
                            AddArrow(dp.PlaceName, res.PlaceName, "written");
                        }
                    }
                }
            }
        }

        places.Sort((a, b) => string.CompareOrdinal(a.Name, b.Name));
        var arrows = arrowSet.Values.ToList();
        arrows.Sort((a, b) =>
        {
            int c = string.CompareOrdinal(a.From, b.From);
            if (c != 0) return c;
            c = string.CompareOrdinal(a.To, b.To);
            if (c != 0) return c;
            return string.CompareOrdinal(a.Kind, b.Kind);
        });

        return new ScreenMap(places, arrows);
    }
}
