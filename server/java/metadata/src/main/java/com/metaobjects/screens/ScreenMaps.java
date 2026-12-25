/*
 * Copyright 2003 Doug Mealing LLC dba Meta Objects
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
package com.metaobjects.screens;

import com.metaobjects.MetaData;
import com.metaobjects.MetaRoot;
import com.metaobjects.api.ApiConstants;
import com.metaobjects.api.Lifecycles;
import com.metaobjects.attr.MetaAttribute;
import com.metaobjects.field.MetaField;
import com.metaobjects.identity.MetaIdentity;
import com.metaobjects.loader.References;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.ReportMetaObject;
import com.metaobjects.origin.MetaOrigin;
import com.metaobjects.relationship.MetaRelationship;
import com.metaobjects.reporting.ReportShape;
import com.metaobjects.source.MetaSource;
import com.metaobjects.view.MetaView;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Screen map accessor ({@link #screenMap(MetaData)}), group {@code @views} place-entry resolution
 * ({@link #resolveGroupPlaceEntry(MetaData, MetaData, String)}), and shared place resolution
 * helpers. Mirrors TypeScript {@code presentation/screens/places.ts}.
 */
public final class ScreenMaps {

    private static final String DOC_ATTR_TITLE = "title";
    private static final String VIEW_SUBTYPE_HOTLINK = "hotlink";
    private static final String ORIGIN_SUBTYPE_PASSTHROUGH = "passthrough";
    private static final String ATTR_FROM = "from";
    private static final String ATTR_VIA = "via";
    private static final String ATTR_FIELDS = "fields";
    private static final String ATTR_REFERENCES = "references";
    private static final String ATTR_OBJECT_REF = "objectRef";
    private static final String ATTR_CARDINALITY = "cardinality";
    private static final String CARDINALITY_ONE = "one";

    private static final List<String> ENTITY_SCREEN_GROUP_NAMES = List.of(
            MetaGroup.NAME_LIST, MetaGroup.NAME_VIEW, MetaGroup.NAME_CREATE, MetaGroup.NAME_UPDATE);
    private static final List<String> PROJECTION_SCREEN_GROUP_NAMES = List.of(
            MetaGroup.NAME_LIST, MetaGroup.NAME_VIEW);
    private static final Set<String> STANDARD_GROUP_SET = Set.of(
            MetaGroup.NAME_LIST, MetaGroup.NAME_VIEW, MetaGroup.NAME_CREATE, MetaGroup.NAME_UPDATE, MetaGroup.NAME_CHOICE);
    private static final Set<String> BUILTIN_OBJECT_ACTIONS = Set.of("create", "update", "delete");

    private ScreenMaps() {}

    public static boolean isViewsGroup(MetaData node) {
        return MetaGroup.TYPE_GROUP.equals(node.getType())
                && MetaGroup.SUBTYPE_VIEWS.equals(node.getSubType());
    }

    public static boolean isPlacePage(MetaData node) {
        return MetaPlace.TYPE_PLACE.equals(node.getType())
                && MetaPlace.SUBTYPE_PAGE.equals(node.getSubType());
    }

    static String shortName(MetaData node) {
        String s = node.getShortName();
        return s == null ? "" : s;
    }

    static String resolutionKey(MetaData node) {
        String s = node.getName();
        return s == null ? "" : s;
    }

    public static String stringAttr(MetaData node, String attr) {
        if (!node.hasMetaAttr(attr)) return null;
        Object v = node.getMetaAttr(attr).getValue();
        if (v instanceof String s && !s.isEmpty()) return s;
        return null;
    }

    public static String rawStringAttr(MetaData node, String attr) {
        if (!node.hasMetaAttr(attr)) return null;
        Object v = node.getMetaAttr(attr).getValue();
        return v instanceof String s ? s : null;
    }

    public static List<String> stringArrayAttr(MetaData node, String attr) {
        if (!node.hasMetaAttr(attr)) return List.of();
        Object v = node.getMetaAttr(attr).getValue();
        List<String> out = new ArrayList<>();
        if (v instanceof List<?> list) {
            for (Object item : list) {
                if (item instanceof String s) out.add(s);
            }
        } else if (v instanceof String[] arr) {
            for (String s : arr) {
                if (s != null) out.add(s);
            }
        } else if (v instanceof String s) {
            out.add(s);
        }
        return out;
    }

    private static List<MetaData> ownStructuralChildren(MetaData node) {
        List<MetaData> out = new ArrayList<>();
        for (MetaData c : node.getChildren(MetaData.class, false)) {
            if (!(c instanceof MetaAttribute)) out.add(c);
        }
        return out;
    }

    /** Whether {@code obj} is a drawn object (concrete entity or projection with an effective store). */
    public static boolean isDrawnObject(MetaData obj) {
        if (!MetaObject.TYPE_OBJECT.equals(obj.getType())) return false;
        String sub = obj.getSubType();
        if (!MetaObject.SUBTYPE_ENTITY.equals(sub) && !MetaObject.SUBTYPE_PROJECTION.equals(sub)) {
            return false;
        }
        if (Lifecycles.isAbstract(obj)) return false;
        for (MetaData child : MetaGroups.effectiveChildrenInOrder(obj)) {
            if (MetaSource.TYPE_SOURCE.equals(child.getType())) return true;
        }
        return false;
    }

    private static List<String> allowedBaseScreenKinds(String subType) {
        if (MetaObject.SUBTYPE_ENTITY.equals(subType)) return ENTITY_SCREEN_GROUP_NAMES;
        if (MetaObject.SUBTYPE_PROJECTION.equals(subType)) return PROJECTION_SCREEN_GROUP_NAMES;
        return List.of();
    }

    private static String extraScreenGroupKind(MetaData group, Set<String> allowed) {
        if (STANDARD_GROUP_SET.contains(shortName(group))) return null;
        IdentityHashMap<MetaData, Boolean> visited = new IdentityHashMap<>();
        visited.put(group, Boolean.TRUE);
        MetaData cur = group.hasSuperData() ? group.getSuperData() : null;
        while (cur != null && !visited.containsKey(cur)) {
            visited.put(cur, Boolean.TRUE);
            if (!MetaGroup.TYPE_GROUP.equals(cur.getType())) return null;
            if (allowed.contains(shortName(cur))) return shortName(cur);
            cur = cur.hasSuperData() ? cur.getSuperData() : null;
        }
        return null;
    }

    public record DerivedPlaceInfo(String groupName, String screenKind, String placeName, MetaData groupNode) {}

    public record WrittenPlaceInfo(MetaData node, String name, String parentName, MetaData topLevel, String pkg) {}

    public static final class PlaceIndex {
        public final MetaData root;
        public final List<MetaData> drawnObjects;
        public final IdentityHashMap<MetaData, String> objectQualifier;
        public final IdentityHashMap<MetaData, List<DerivedPlaceInfo>> derivedByObject;
        public final List<WrittenPlaceInfo> writtenPlaces;
        public final IdentityHashMap<MetaData, WrittenPlaceInfo> writtenByNode;
        public final Map<String, WrittenPlaceInfo> topLevelWrittenByKey;
        public final List<MetaData> commands;

        PlaceIndex(
                MetaData root,
                List<MetaData> drawnObjects,
                IdentityHashMap<MetaData, String> objectQualifier,
                IdentityHashMap<MetaData, List<DerivedPlaceInfo>> derivedByObject,
                List<WrittenPlaceInfo> writtenPlaces,
                IdentityHashMap<MetaData, WrittenPlaceInfo> writtenByNode,
                Map<String, WrittenPlaceInfo> topLevelWrittenByKey,
                List<MetaData> commands) {
            this.root = root;
            this.drawnObjects = drawnObjects;
            this.objectQualifier = objectQualifier;
            this.derivedByObject = derivedByObject;
            this.writtenPlaces = writtenPlaces;
            this.writtenByNode = writtenByNode;
            this.topLevelWrittenByKey = topLevelWrittenByKey;
            this.commands = commands;
        }
    }

    public static PlaceIndex buildPlaceIndex(MetaData root) {
        List<MetaData> topLevel = ownStructuralChildren(root);
        List<MetaData> objects = new ArrayList<>();
        List<MetaData> drawnObjects = new ArrayList<>();
        for (MetaData c : topLevel) {
            if (MetaObject.TYPE_OBJECT.equals(c.getType())) {
                objects.add(c);
                if (isDrawnObject(c)) drawnObjects.add(c);
            }
        }

        Map<String, Integer> objNameCounts = new HashMap<>();
        for (MetaData obj : drawnObjects) {
            objNameCounts.merge(shortName(obj), 1, Integer::sum);
        }
        IdentityHashMap<MetaData, String> objectQualifier = new IdentityHashMap<>();
        for (MetaData obj : drawnObjects) {
            String sn = shortName(obj);
            objectQualifier.put(obj, objNameCounts.getOrDefault(sn, 0) > 1 ? resolutionKey(obj) : sn);
        }

        IdentityHashMap<MetaData, List<DerivedPlaceInfo>> derivedByObject = new IdentityHashMap<>();
        for (MetaData obj : drawnObjects) {
            String qualifier = objectQualifier.get(obj);
            List<String> baseKinds = allowedBaseScreenKinds(obj.getSubType());
            Set<String> allowedSet = new HashSet<>(baseKinds);
            List<MetaData> effGroups = new ArrayList<>();
            Map<String, MetaData> groupByName = new HashMap<>();
            for (MetaData child : MetaGroups.effectiveChildrenInOrder(obj)) {
                if (isViewsGroup(child)) {
                    effGroups.add(child);
                    groupByName.put(shortName(child), child);
                }
            }
            List<DerivedPlaceInfo> list = new ArrayList<>();
            for (String k : baseKinds) {
                list.add(new DerivedPlaceInfo(k, k, qualifier + "." + k, groupByName.get(k)));
            }
            for (MetaData g : effGroups) {
                String extraKind = extraScreenGroupKind(g, allowedSet);
                if (extraKind != null) {
                    list.add(new DerivedPlaceInfo(shortName(g), extraKind, qualifier + "." + shortName(g), g));
                }
            }
            derivedByObject.put(obj, list);
        }

        List<MetaData> topPlaces = new ArrayList<>();
        Map<String, Integer> topPlaceNameCounts = new HashMap<>();
        for (MetaData c : topLevel) {
            if (isPlacePage(c)) {
                topPlaces.add(c);
                topPlaceNameCounts.merge(shortName(c), 1, Integer::sum);
            }
        }

        List<WrittenPlaceInfo> writtenPlaces = new ArrayList<>();
        IdentityHashMap<MetaData, WrittenPlaceInfo> writtenByNode = new IdentityHashMap<>();
        Map<String, WrittenPlaceInfo> topLevelWrittenByKey = new HashMap<>();

        for (MetaData p : topPlaces) {
            collectPlace(p, null, p, References.effectivePackageOf(p), topPlaceNameCounts,
                    writtenPlaces, writtenByNode, topLevelWrittenByKey);
        }

        List<MetaData> commands = new ArrayList<>();
        for (MetaData child : topLevel) {
            if (!ApiConstants.TYPE_API.equals(child.getType())) continue;
            for (MetaData op : ownStructuralChildren(child)) {
                if (ApiConstants.TYPE_OPERATION.equals(op.getType())
                        && ApiConstants.OPERATION_SUBTYPE_COMMAND.equals(op.getSubType())) {
                    commands.add(op);
                }
            }
        }

        return new PlaceIndex(
                root, drawnObjects, objectQualifier, derivedByObject,
                writtenPlaces, writtenByNode, topLevelWrittenByKey, commands);
    }

    private static void collectPlace(
            MetaData node,
            String parentName,
            MetaData topNode,
            String pkg,
            Map<String, Integer> topPlaceNameCounts,
            List<WrittenPlaceInfo> writtenPlaces,
            IdentityHashMap<MetaData, WrittenPlaceInfo> writtenByNode,
            Map<String, WrittenPlaceInfo> topLevelWrittenByKey) {
        String sn = shortName(node);
        String name = (parentName == null && topPlaceNameCounts.getOrDefault(sn, 0) > 1)
                ? resolutionKey(node) : sn;
        WrittenPlaceInfo info = new WrittenPlaceInfo(node, name, parentName, topNode, pkg == null ? "" : pkg);
        writtenPlaces.add(info);
        writtenByNode.put(node, info);
        if (parentName == null) topLevelWrittenByKey.put(resolutionKey(node), info);
        for (MetaData child : ownStructuralChildren(node)) {
            if (isPlacePage(child)) {
                collectPlace(child, name, topNode, pkg, topPlaceNameCounts,
                        writtenPlaces, writtenByNode, topLevelWrittenByKey);
            }
        }
    }

    public static WrittenPlaceInfo resolveWrittenPlace(PlaceIndex index, String ref, MetaData referrerNode) {
        if (ref == null || ref.isEmpty()) return null;
        if (!References.splitChildTail(ref).tail().isEmpty()) return null;

        MetaData referrerTop = References.topLevelNodeOf(referrerNode);
        String referrerPkg = References.effectivePackageOf(referrerTop);
        if (referrerPkg == null) referrerPkg = "";

        if (ref.contains(MetaData.PKG_SEPARATOR)) {
            List<String> keys;
            try {
                keys = References.ownerCandidateKeys(ref, referrerPkg);
            } catch (References.OverDropException e) {
                return null;
            }
            for (String k : keys) {
                WrittenPlaceInfo hit = index.topLevelWrittenByKey.get(k);
                if (hit != null) return hit;
            }
            return null;
        }

        if (isPlacePage(referrerTop)) {
            for (WrittenPlaceInfo p : index.writtenPlaces) {
                if (p.parentName() != null && p.topLevel() == referrerTop && shortName(p.node()).equals(ref)) {
                    return p;
                }
            }
        }

        List<String> bareKeys;
        try {
            bareKeys = References.ownerCandidateKeys(ref, referrerPkg);
        } catch (References.OverDropException e) {
            return null;
        }
        for (String k : bareKeys) {
            WrittenPlaceInfo hit = index.topLevelWrittenByKey.get(k);
            if (hit != null) return hit;
        }

        if (!referrerPkg.isEmpty()) {
            for (WrittenPlaceInfo p : index.writtenPlaces) {
                if (p.parentName() != null && referrerPkg.equals(p.pkg()) && shortName(p.node()).equals(ref)) {
                    return p;
                }
            }
        }
        for (WrittenPlaceInfo p : index.writtenPlaces) {
            if (p.parentName() != null && p.pkg().isEmpty() && shortName(p.node()).equals(ref)) {
                return p;
            }
        }
        return null;
    }

    public enum PlaceResolutionStatus { OK, OK_ABSTRACT_TEMPLATE, ABSTRACT, NO_STORE, NO_GROUP, MISSING }

    public record PlaceResolution(
            PlaceResolutionStatus status,
            String placeName,
            String objectName,
            String groupName) {
        static PlaceResolution ok(String placeName) {
            return new PlaceResolution(PlaceResolutionStatus.OK, placeName, null, null);
        }
        static PlaceResolution okAbstract() {
            return new PlaceResolution(PlaceResolutionStatus.OK_ABSTRACT_TEMPLATE, null, null, null);
        }
        static PlaceResolution missing() {
            return new PlaceResolution(PlaceResolutionStatus.MISSING, null, null, null);
        }
    }

    private static PlaceResolution resolveDerivedPlace(PlaceIndex index, String ref, MetaData referrerNode) {
        References.Split sp = References.splitChildTail(ref);
        if (!sp.tail().startsWith(".")) return PlaceResolution.missing();
        String groupName = sp.tail().substring(1);
        if (groupName.isEmpty() || groupName.indexOf('.') >= 0) return PlaceResolution.missing();

        String referrerPkg = References.effectivePackageOf(References.topLevelNodeOf(referrerNode));
        References.Resolution bound = References.resolveObjectRef(index.root, sp.owner(), referrerPkg);
        MetaData obj = bound.node();
        if (obj == null) return PlaceResolution.missing();
        if (Lifecycles.isAbstract(obj)) {
            return new PlaceResolution(PlaceResolutionStatus.ABSTRACT, null, shortName(obj), null);
        }
        if (!isDrawnObject(obj)) {
            return new PlaceResolution(PlaceResolutionStatus.NO_STORE, null, shortName(obj), null);
        }

        List<DerivedPlaceInfo> derived = index.derivedByObject.get(obj);
        if (derived != null) {
            for (DerivedPlaceInfo d : derived) {
                if (d.groupName().equals(groupName)) return PlaceResolution.ok(d.placeName());
            }
        }
        return new PlaceResolution(PlaceResolutionStatus.NO_GROUP, null, shortName(obj), groupName);
    }

    private static boolean shortFormMatchesAbstractObject(MetaData obj, String groupName) {
        List<String> baseKinds = allowedBaseScreenKinds(obj.getSubType());
        if (baseKinds.isEmpty()) return false;
        Set<String> allowedSet = new HashSet<>(baseKinds);
        if (allowedSet.contains(groupName)) return true;
        for (MetaData child : MetaGroups.effectiveChildrenInOrder(obj)) {
            if (isViewsGroup(child) && shortName(child).equals(groupName)
                    && extraScreenGroupKind(child, allowedSet) != null) {
                return true;
            }
        }
        return false;
    }

    public static PlaceResolution resolveOpensTarget(
            PlaceIndex index, String ref, MetaData referrerNode, MetaData shortFormOwner) {
        if (ref == null || ref.isEmpty()) return PlaceResolution.missing();
        if (!References.splitChildTail(ref).tail().isEmpty()) {
            return resolveDerivedPlace(index, ref, referrerNode);
        }

        if (shortFormOwner != null && !ref.contains(MetaData.PKG_SEPARATOR)) {
            if (isDrawnObject(shortFormOwner)) {
                List<DerivedPlaceInfo> derived = index.derivedByObject.get(shortFormOwner);
                if (derived != null) {
                    for (DerivedPlaceInfo d : derived) {
                        if (d.groupName().equals(ref)) return PlaceResolution.ok(d.placeName());
                    }
                }
            } else if (Lifecycles.isAbstract(shortFormOwner)
                    && shortFormMatchesAbstractObject(shortFormOwner, ref)) {
                return PlaceResolution.okAbstract();
            }
        }

        WrittenPlaceInfo written = resolveWrittenPlace(index, ref, referrerNode);
        if (written != null) return PlaceResolution.ok(written.name());
        return PlaceResolution.missing();
    }

    public static String formatUnresolvedMessage(String carrier, String target, PlaceResolution res) {
        return switch (res.status()) {
            case ABSTRACT -> carrier + " opens \"" + target + "\", which does not resolve — \""
                    + res.objectName() + "\" is abstract and has no places";
            case NO_STORE -> carrier + " opens \"" + target + "\", which does not resolve — \""
                    + res.objectName() + "\" has no store and has no places";
            case NO_GROUP -> carrier + " opens \"" + target + "\", which does not resolve — \""
                    + res.objectName() + "\" has no place \"" + res.groupName() + "\"";
            default -> carrier + " opens \"" + target + "\", which does not resolve to any place";
        };
    }

    private static boolean objectHasOwnNamedMember(PlaceIndex index, MetaData obj, String entry) {
        if (BUILTIN_OBJECT_ACTIONS.contains(entry)) return true;

        if (ReportMetaObject.SUBTYPE_REPORT.equals(obj.getSubType())
                && index.root instanceof MetaRoot metaRoot && obj instanceof MetaObject reportObj) {
            try {
                ReportShape shape = ReportShape.of(reportObj, metaRoot);
                for (ReportShape.Field f : shape.fields()) {
                    if (entry.equals(f.name())) return true;
                }
            } catch (RuntimeException ignored) {
                // Malformed report is diagnosed by reporting validation.
            }
        }

        for (MetaData child : MetaGroups.effectiveChildrenInOrder(obj)) {
            String t = child.getType();
            if ((MetaField.TYPE_FIELD.equals(t) || MetaRelationship.TYPE_RELATIONSHIP.equals(t)
                    || MetaGroup.TYPE_GROUP.equals(t))
                    && entry.equals(shortName(child))) {
                return true;
            }
        }

        if (MetaObject.SUBTYPE_ENTITY.equals(obj.getSubType())) {
            for (MetaData tr : Lifecycles.entityTransitions(obj)) {
                if (entry.equals(shortName(tr))) return true;
            }
            List<MetaData> lineage = Lifecycles.entityLineage(obj);
            for (MetaData op : index.commands) {
                if (!entry.equals(shortName(op))) continue;
                MetaData target = Lifecycles.operationTarget(op);
                if (target != null && containsIdentity(lineage, target)) return true;
            }
        }

        return false;
    }

    private static boolean containsIdentity(List<MetaData> list, MetaData needle) {
        for (MetaData m : list) {
            if (m == needle) return true;
        }
        return false;
    }

    /**
     * Dedicated resolver for a place name written as an entry of a group's {@code @views}.
     * Looked up only when the owning object has no field, relationship, group or action of that name.
     */
    public static MetaData resolveGroupPlaceEntry(MetaData root, MetaData obj, String entry) {
        if (entry == null || entry.isEmpty() || entry.indexOf('.') >= 0) return null;
        PlaceIndex index = buildPlaceIndex(root);
        if (objectHasOwnNamedMember(index, obj, entry)) return null;
        WrittenPlaceInfo hit = resolveWrittenPlace(index, entry, obj);
        return hit == null ? null : hit.node();
    }

    private static String derivedHotlinkTarget(PlaceIndex index, MetaData obj, MetaData field, String selfViewPlace) {
        String fieldName = shortName(field);
        if (Lifecycles.primaryKeyFields(obj).contains(fieldName)) {
            return selfViewPlace;
        }

        for (MetaData child : MetaGroups.effectiveChildrenInOrder(obj)) {
            if (!MetaIdentity.TYPE_IDENTITY.equals(child.getType())
                    || !MetaIdentity.SUBTYPE_REFERENCE.equals(child.getSubType())) continue;
            if (!stringArrayAttr(child, ATTR_FIELDS).contains(fieldName)) continue;
            String refStr = stringAttr(child, ATTR_REFERENCES);
            if (refStr == null) continue;
            MetaData targetObj = Lifecycles.resolveObjectOn(child, refStr);
            if (targetObj != null && isDrawnObject(targetObj)) {
                return index.objectQualifier.get(targetObj) + "." + MetaGroup.NAME_VIEW;
            }
        }

        for (MetaData child : MetaGroups.effectiveChildrenInOrder(field)) {
            if (!MetaOrigin.TYPE_ORIGIN.equals(child.getType())
                    || !ORIGIN_SUBTYPE_PASSTHROUGH.equals(child.getSubType())) continue;
            String fromRef = stringAttr(child, ATTR_FROM);
            if (fromRef == null) continue;
            MetaData targetObj = Lifecycles.resolveObjectOn(child, fromRef);
            if (targetObj == null || !isDrawnObject(targetObj)) continue;
            boolean hasVia = stringAttr(child, ATTR_VIA) != null;
            if (hasVia) {
                return index.objectQualifier.get(targetObj) + "." + MetaGroup.NAME_VIEW;
            }
            MetaData baseOfProjection = MetaObject.SUBTYPE_PROJECTION.equals(obj.getSubType())
                    ? Lifecycles.projectionBaseEntity(obj) : null;
            if (targetObj != obj && targetObj != baseOfProjection) {
                return index.objectQualifier.get(targetObj) + "." + MetaGroup.NAME_VIEW;
            }
        }

        return null;
    }

    /** Return the complete screen map (places and arrows, free and written) in canonical fixed order. */
    public static ScreenMap screenMap(MetaData root) {
        PlaceIndex index = buildPlaceIndex(root);
        List<ScreenPlace> places = new ArrayList<>();
        Map<String, ScreenArrow> arrowSet = new LinkedHashMap<>();

        for (WrittenPlaceInfo wp : index.writtenPlaces) {
            places.add(new ScreenPlace(
                    wp.name(),
                    wp.parentName() == null ? "page" : "step",
                    stringAttr(wp.node(), DOC_ATTR_TITLE),
                    wp.parentName(),
                    null,
                    null));

            for (MetaData child : ownStructuralChildren(wp.node())) {
                if (isPlacePage(child)) {
                    WrittenPlaceInfo stepInfo = index.writtenByNode.get(child);
                    if (stepInfo != null) {
                        addArrow(arrowSet, wp.name(), stepInfo.name(), "free");
                    }
                    break;
                }
            }

            for (String target : stringArrayAttr(wp.node(), MetaPlace.ATTR_OPENS)) {
                PlaceResolution res = resolveOpensTarget(index, target, wp.node(), null);
                if (res.status() == PlaceResolutionStatus.OK && res.placeName() != null) {
                    addArrow(arrowSet, wp.name(), res.placeName(), "written");
                }
            }
        }

        for (MetaData obj : index.drawnObjects) {
            String qualifier = index.objectQualifier.get(obj);
            List<DerivedPlaceInfo> derived = index.derivedByObject.get(obj);
            String listPlace = qualifier + "." + MetaGroup.NAME_LIST;
            String viewPlace = qualifier + "." + MetaGroup.NAME_VIEW;
            String createPlace = qualifier + "." + MetaGroup.NAME_CREATE;
            String updatePlace = qualifier + "." + MetaGroup.NAME_UPDATE;
            boolean isEntity = MetaObject.SUBTYPE_ENTITY.equals(obj.getSubType());

            Map<String, MetaData> effRels = new HashMap<>();
            Set<String> effFields = new HashSet<>();
            for (MetaData child : MetaGroups.effectiveChildrenInOrder(obj)) {
                if (MetaRelationship.TYPE_RELATIONSHIP.equals(child.getType())) {
                    effRels.put(shortName(child), child);
                } else if (MetaField.TYPE_FIELD.equals(child.getType())) {
                    effFields.add(shortName(child));
                }
            }

            for (DerivedPlaceInfo dp : derived) {
                places.add(new ScreenPlace(
                        dp.placeName(),
                        dp.screenKind(),
                        dp.groupNode() != null ? stringAttr(dp.groupNode(), DOC_ATTR_TITLE) : null,
                        null,
                        qualifier,
                        dp.groupName()));

                if (MetaGroup.NAME_LIST.equals(dp.screenKind())) {
                    addArrow(arrowSet, dp.placeName(), viewPlace, "free");
                    if (isEntity) addArrow(arrowSet, dp.placeName(), createPlace, "free");
                } else if (MetaGroup.NAME_VIEW.equals(dp.screenKind()) && isEntity) {
                    addArrow(arrowSet, dp.placeName(), updatePlace, "free");
                    addArrow(arrowSet, dp.placeName(), listPlace, "free");
                } else if ((MetaGroup.NAME_CREATE.equals(dp.screenKind())
                        || MetaGroup.NAME_UPDATE.equals(dp.screenKind())) && isEntity) {
                    addArrow(arrowSet, dp.placeName(), viewPlace, "free");
                }

                if (MetaGroup.NAME_LIST.equals(dp.screenKind()) || MetaGroup.NAME_VIEW.equals(dp.screenKind())) {
                    for (GroupViewEntry entry : MetaGroups.groupViews(obj, dp.groupName())) {
                        MetaData view = entry.view();
                        if (view == null || !VIEW_SUBTYPE_HOTLINK.equals(view.getSubType())) continue;
                        String explicitOpens = stringAttr(view, MetaPlace.ATTR_OPENS);
                        if (explicitOpens != null) {
                            PlaceResolution res = resolveOpensTarget(index, explicitOpens, view, obj);
                            if (res.status() == PlaceResolutionStatus.OK && res.placeName() != null) {
                                addArrow(arrowSet, dp.placeName(), res.placeName(), "written");
                            }
                        } else if (entry.field() != null) {
                            String derivedTarget = derivedHotlinkTarget(index, obj, entry.field(), viewPlace);
                            if (derivedTarget != null) {
                                addArrow(arrowSet, dp.placeName(), derivedTarget, "free");
                            }
                        }
                    }
                }

                if (dp.groupNode() != null) {
                    for (String rawEntry : stringArrayAttr(dp.groupNode(), MetaGroup.ATTR_VIEWS)) {
                        int dotIdx = rawEntry.indexOf('.');
                        String head = dotIdx == -1 ? rawEntry : rawEntry.substring(0, dotIdx);
                        if (!effFields.contains(head) && effRels.containsKey(head)) {
                            MetaData rel = effRels.get(head);
                            String targetRef = stringAttr(rel, ATTR_OBJECT_REF);
                            if (targetRef != null) {
                                MetaData targetObj = Lifecycles.resolveObjectOn(rel, targetRef);
                                if (targetObj != null && isDrawnObject(targetObj)) {
                                    String targetQual = index.objectQualifier.get(targetObj);
                                    boolean isOne = CARDINALITY_ONE.equals(stringAttr(rel, ATTR_CARDINALITY));
                                    if (!isOne) {
                                        addArrow(arrowSet, dp.placeName(), targetQual + "." + MetaGroup.NAME_VIEW, "free");
                                        addArrow(arrowSet, dp.placeName(), targetQual + "." + MetaGroup.NAME_LIST, "free");
                                    } else if (!MetaGroup.NAME_CREATE.equals(dp.screenKind())
                                            && !MetaGroup.NAME_UPDATE.equals(dp.screenKind())) {
                                        addArrow(arrowSet, dp.placeName(), targetQual + "." + MetaGroup.NAME_VIEW, "free");
                                    }
                                }
                            }
                        } else if (dotIdx == -1 && !objectHasOwnNamedMember(index, obj, rawEntry)) {
                            WrittenPlaceInfo written = resolveWrittenPlace(index, rawEntry, obj);
                            if (written != null) {
                                addArrow(arrowSet, dp.placeName(), written.name(), "written");
                            }
                        }
                    }
                }
            }

            if (isEntity) {
                for (MetaData tr : Lifecycles.entityTransitions(obj)) {
                    String opens = stringAttr(tr, MetaPlace.ATTR_OPENS);
                    if (opens == null) continue;
                    PlaceResolution res = resolveOpensTarget(index, opens, tr, null);
                    if (res.status() != PlaceResolutionStatus.OK || res.placeName() == null) continue;
                    String trName = shortName(tr);
                    for (DerivedPlaceInfo dp : derived) {
                        if (MetaGroup.NAME_VIEW.equals(dp.screenKind())
                                || (dp.groupNode() != null
                                        && stringArrayAttr(dp.groupNode(), MetaGroup.ATTR_VIEWS).contains(trName))) {
                            addArrow(arrowSet, dp.placeName(), res.placeName(), "written");
                        }
                    }
                }

                List<MetaData> lineage = Lifecycles.entityLineage(obj);
                for (MetaData op : index.commands) {
                    String opens = stringAttr(op, MetaPlace.ATTR_OPENS);
                    if (opens == null) continue;
                    MetaData target = Lifecycles.operationTarget(op);
                    if (target == null || !containsIdentity(lineage, target)) continue;
                    PlaceResolution res = resolveOpensTarget(index, opens, op, null);
                    if (res.status() != PlaceResolutionStatus.OK || res.placeName() == null) continue;
                    String defaultKind = Lifecycles.operationIsKeyed(op) ? MetaGroup.NAME_VIEW : MetaGroup.NAME_LIST;
                    String opName = shortName(op);
                    for (DerivedPlaceInfo dp : derived) {
                        if (defaultKind.equals(dp.screenKind())
                                || (dp.groupNode() != null
                                        && stringArrayAttr(dp.groupNode(), MetaGroup.ATTR_VIEWS).contains(opName))) {
                            addArrow(arrowSet, dp.placeName(), res.placeName(), "written");
                        }
                    }
                }
            }
        }

        places.sort(Comparator.comparing(ScreenPlace::name));
        List<ScreenArrow> arrows = new ArrayList<>(arrowSet.values());
        arrows.sort(Comparator.comparing(ScreenArrow::from)
                .thenComparing(ScreenArrow::to)
                .thenComparing(ScreenArrow::kind));

        return new ScreenMap(List.copyOf(places), List.copyOf(arrows));
    }

    private static void addArrow(Map<String, ScreenArrow> arrowSet, String from, String to, String kind) {
        if (from.equals(to)) return;
        String key = from + "\0" + to + "\0" + kind;
        arrowSet.putIfAbsent(key, new ScreenArrow(from, to, kind));
    }
}
