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
package com.metaobjects.loader;

import com.metaobjects.ErrorCode;
import com.metaobjects.MetaData;
import com.metaobjects.MetaDataException;
import com.metaobjects.MetaRoot;
import com.metaobjects.field.MetaField;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.ReportMetaObject;
import com.metaobjects.reporting.ReportShape;
import com.metaobjects.screens.MetaGroup;
import com.metaobjects.screens.MetaGroups;
import com.metaobjects.screens.ScreenMaps;
import com.metaobjects.view.MetaView;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Load-time validation for {@code group.views} (ADR-0075).
 * Mirrors TypeScript {@code presentation/screens/validate-groups.ts}.
 */
final class GroupsValidation {

    private GroupsValidation() {}

    private static boolean isViewsGroup(MetaData node) {
        return MetaGroup.TYPE_GROUP.equals(node.getType())
                && MetaGroup.SUBTYPE_VIEWS.equals(node.getSubType());
    }

    private static String ownerName(MetaData node) {
        MetaData p = node.getParent();
        return p != null && p.getShortName() != null ? p.getShortName() : "";
    }

    private static Map<String, MetaData> effectiveFieldMap(MetaData obj, MetaRoot root) {
        if (ReportMetaObject.SUBTYPE_REPORT.equals(obj.getSubType())) {
            if (root == null || !(obj instanceof MetaObject mo)) return null;
            try {
                ReportShape shape = ReportShape.of(mo, root);
                Map<String, MetaData> out = new HashMap<>();
                for (ReportShape.Field f : shape.fields()) {
                    out.put(f.name(), null);
                }
                return out;
            } catch (RuntimeException e) {
                return null;
            }
        }
        Map<String, MetaData> map = new HashMap<>();
        // ADR-0039: resolving — inherited fields belong to the object.
        for (MetaData child : MetaGroups.effectiveChildrenInOrder(obj)) {
            if (MetaField.TYPE_FIELD.equals(child.getType())) {
                map.put(child.getShortName(), child);
            }
        }
        return map;
    }

    private static List<String> resolveEntryCandidates(
            Map<String, MetaData> fieldMap, String entry) {
        List<String> candidates = new ArrayList<>();
        if (entry == null || entry.isEmpty()) return candidates;
        int dotIdx = entry.indexOf('.');
        if (dotIdx == -1) {
            if (fieldMap.containsKey(entry)) {
                candidates.add("field \"" + entry + "\"");
            }
        } else {
            String fieldName = entry.substring(0, dotIdx);
            String viewName = entry.substring(dotIdx + 1);
            if (!fieldName.isEmpty() && !viewName.isEmpty() && viewName.indexOf('.') < 0) {
                MetaData field = fieldMap.get(fieldName);
                if (field != null) {
                    // ADR-0039: resolving — views inherited via object or field `extends` belong to the field.
                    for (MetaData child : MetaGroups.effectiveChildrenInOrder(field)) {
                        if (MetaView.TYPE_VIEW.equals(child.getType())
                                && viewName.equals(child.getShortName())) {
                            candidates.add("view \"" + fieldName + "." + viewName + "\"");
                        }
                    }
                }
            }
        }
        return candidates;
    }

    private record CycleCheck(List<MetaData> cycle, boolean badTarget) {}

    private static CycleCheck findSuperCycle(MetaData group) {
        List<MetaData> path = new ArrayList<>();
        path.add(group);
        IdentityHashMap<MetaData, Integer> indexByNode = new IdentityHashMap<>();
        indexByNode.put(group, 0);
        MetaData cur = group.hasSuperData() ? group.getSuperData() : null;
        while (cur != null) {
            if (!MetaGroup.TYPE_GROUP.equals(cur.getType())) {
                return new CycleCheck(Collections.emptyList(), true);
            }
            Integer existing = indexByNode.get(cur);
            if (existing != null) {
                List<MetaData> cycle = new ArrayList<>(path.subList(existing, path.size()));
                cycle.add(cur);
                return new CycleCheck(cycle, false);
            }
            indexByNode.put(cur, path.size());
            path.add(cur);
            cur = cur.hasSuperData() ? cur.getSuperData() : null;
        }
        return new CycleCheck(Collections.emptyList(), false);
    }

    static List<MetaDataException> validate(MetaRoot root) {
        List<MetaDataException> errors = new ArrayList<>();
        MetaRoot metaRoot = root;
        Set<MetaData> reportedCycleGroups = Collections.newSetFromMap(new IdentityHashMap<>());
        Set<MetaData> brokenGroups = Collections.newSetFromMap(new IdentityHashMap<>());

        List<MetaData> objects = new ArrayList<>();
        for (MetaData c : root.getChildren(MetaData.class, false)) {
            if (MetaObject.TYPE_OBJECT.equals(c.getType())) {
                objects.add(c);
            }
        }

        // Pass 1: Checks on declared group `extends` before reading effective `@views`.
        for (MetaData obj : objects) {
            for (MetaData child : obj.getChildren(MetaData.class, false)) {
                if (!isViewsGroup(child)) continue;
                MetaData sup = child.hasSuperData() ? child.getSuperData() : null;
                if (sup != null && !MetaGroup.TYPE_GROUP.equals(sup.getType())) {
                    brokenGroups.add(child);
                    errors.add(new MetaDataException(
                            "group \"" + child.getShortName() + "\" on \"" + obj.getShortName()
                                    + "\" extends " + sup.getType() + "." + sup.getSubType()
                                    + " \"" + sup.getShortName()
                                    + "\", which is not a group — a group may only extend another group.",
                            ErrorCode.ERR_GROUP_EXTENDS_NOT_GROUP,
                            child.getSource()));
                    continue;
                }
                CycleCheck cc = findSuperCycle(child);
                if (cc.badTarget()) {
                    brokenGroups.add(child);
                    continue;
                }
                if (!cc.cycle().isEmpty()) {
                    brokenGroups.add(child);
                    MetaData start = cc.cycle().get(0);
                    if (!reportedCycleGroups.contains(start)) {
                        reportedCycleGroups.addAll(cc.cycle());
                        StringBuilder chain = new StringBuilder();
                        for (int i = 0; i < cc.cycle().size(); i++) {
                            if (i > 0) chain.append(" -> ");
                            MetaData n = cc.cycle().get(i);
                            chain.append(ownerName(n)).append('.').append(n.getShortName());
                        }
                        errors.add(new MetaDataException(
                                "group \"" + start.getShortName() + "\" on \"" + ownerName(start)
                                        + "\" has an extends cycle: " + chain,
                                ErrorCode.ERR_GROUP_EXTENDS_CYCLE,
                                start.getSource()));
                    }
                }
            }
        }

        // Pass 2: Entry resolution on effective `group.views` and effective `@views` (ADR-0039).
        for (MetaData obj : objects) {
            Map<String, MetaData> fieldMap = effectiveFieldMap(obj, metaRoot);
            if (fieldMap == null) continue;

            for (MetaData group : MetaGroups.effectiveChildrenInOrder(obj)) {
                if (!isViewsGroup(group) || brokenGroups.contains(group)) continue;
                List<String> entries = MetaGroups.effectiveViews(group);
                if (entries.isEmpty()) continue;

                boolean isInherited = group.getParent() != obj;
                Map<String, MetaData> baseFieldMap = isInherited && group.getParent() != null
                        ? effectiveFieldMap(group.getParent(), metaRoot)
                        : null;
                MetaData errNode = isInherited ? obj : group;

                for (String entry : entries) {
                    List<String> candidates = resolveEntryCandidates(fieldMap, entry);
                    if (candidates.isEmpty()) {
                        if (ScreenMaps.resolveGroupPlaceEntry(root, obj, entry) != null) {
                            continue;
                        }
                        if (isInherited && baseFieldMap != null
                                && resolveEntryCandidates(baseFieldMap, entry).isEmpty()
                                && ScreenMaps.resolveGroupPlaceEntry(root, group.getParent(), entry) == null) {
                            continue;
                        }
                        errors.add(new MetaDataException(
                                "group \"" + group.getShortName() + "\" on \"" + obj.getShortName()
                                        + "\" names view entry \"" + entry
                                        + "\", which does not resolve — an entry must name a field of \""
                                        + obj.getShortName()
                                        + "\" or a \"<field>.<view>\" declared on one of its fields",
                                ErrorCode.ERR_GROUP_VIEW_UNRESOLVED,
                                errNode.getSource()));
                    } else if (candidates.size() > 1) {
                        if (isInherited && baseFieldMap != null
                                && resolveEntryCandidates(baseFieldMap, entry).size() > 1) {
                            continue;
                        }
                        errors.add(new MetaDataException(
                                "group \"" + group.getShortName() + "\" on \"" + obj.getShortName()
                                        + "\" names view entry \"" + entry
                                        + "\", which is ambiguous (" + String.join(", ", candidates) + ")",
                                ErrorCode.ERR_GROUP_VIEW_AMBIGUOUS,
                                errNode.getSource()));
                    }
                }
            }
        }

        return errors;
    }
}
