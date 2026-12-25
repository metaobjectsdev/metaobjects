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
import com.metaobjects.attr.MetaAttribute;
import com.metaobjects.field.MetaField;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.ReportMetaObject;
import com.metaobjects.reporting.ReportShape;
import com.metaobjects.screens.MetaGroup;
import com.metaobjects.screens.MetaGroups;
import com.metaobjects.screens.MetaMember;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Load-time validation for {@code group.members} and {@code member.field} (ADR-0075).
 * Mirrors TypeScript {@code presentation/screens/validate-groups.ts}.
 */
final class GroupsValidation {

    private static final String ATTR_FORM_EXCLUDE = "formExclude";

    private GroupsValidation() {}

    private static boolean isMembersGroup(MetaData node) {
        return MetaGroup.TYPE_GROUP.equals(node.getType())
                && MetaGroup.SUBTYPE_MEMBERS.equals(node.getSubType());
    }

    private static boolean isFieldMember(MetaData node) {
        return MetaMember.TYPE_MEMBER.equals(node.getType())
                && MetaMember.SUBTYPE_FIELD.equals(node.getSubType());
    }

    private static String ownerName(MetaData node) {
        MetaData p = node.getParent();
        return p != null && p.getShortName() != null ? p.getShortName() : "";
    }

    private static boolean isFormExcluded(MetaData field) {
        if (field == null || !field.hasMetaAttr(ATTR_FORM_EXCLUDE, true)) return false;
        MetaAttribute a = field.getMetaAttr(ATTR_FORM_EXCLUDE, true);
        Object v = a.getValue();
        if (v instanceof Boolean b) return b;
        return "true".equalsIgnoreCase(a.getValueAsString());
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
        Set<MetaData> reportedCycleGroups = Collections.newSetFromMap(new IdentityHashMap<>());
        Set<MetaData> brokenGroups = Collections.newSetFromMap(new IdentityHashMap<>());

        // ADR-0039 sanctioned own: root has no super chain.
        List<MetaData> objects = new ArrayList<>();
        for (MetaData child : root.getChildren(MetaData.class, false)) {
            if (MetaObject.TYPE_OBJECT.equals(child.getType())) {
                objects.add(child);
            }
        }

        // Pass 1: Checks 2 & 3 on declared (`own`) groups before reading effective members.
        for (MetaData obj : objects) {
            for (MetaData child : obj.getChildren(MetaData.class, false)) {
                if (!isMembersGroup(child)) continue;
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
                CycleCheck check = findSuperCycle(child);
                if (check.badTarget()) {
                    brokenGroups.add(child);
                    continue;
                }
                if (!check.cycle().isEmpty()) {
                    brokenGroups.add(child);
                    MetaData start = check.cycle().get(0);
                    if (!reportedCycleGroups.contains(start)) {
                        reportedCycleGroups.addAll(check.cycle());
                        StringBuilder sb = new StringBuilder();
                        for (int i = 0; i < check.cycle().size(); i++) {
                            if (i > 0) sb.append(" -> ");
                            MetaData n = check.cycle().get(i);
                            sb.append(ownerName(n)).append('.').append(n.getShortName());
                        }
                        errors.add(new MetaDataException(
                            "group \"" + start.getShortName() + "\" on \"" + ownerName(start)
                                + "\" has an extends cycle: " + sb,
                            ErrorCode.ERR_GROUP_EXTENDS_CYCLE,
                            start.getSource()));
                    }
                }
            }
        }

        // Pass 2: Checks 1 & 4 on effective members of valid groups.
        for (MetaData obj : objects) {
            Map<String, MetaData> fieldMap = effectiveFieldMap(obj, root);
            if (fieldMap == null) continue;

            for (MetaData group : obj.getChildren(MetaData.class, false)) {
                if (!isMembersGroup(group) || brokenGroups.contains(group)) continue;
                boolean checkFormExclude = MetaGroup.NAME_CREATE.equals(group.getShortName())
                        || MetaGroup.NAME_UPDATE.equals(group.getShortName());
                for (MetaData member : MetaGroups.effectiveChildrenInOrder(group)) {
                    if (!isFieldMember(member)) continue;
                    var memberSource = member.getParent() == group ? member.getSource() : group.getSource();
                    if (!fieldMap.containsKey(member.getShortName())) {
                        errors.add(new MetaDataException(
                            "group \"" + group.getShortName() + "\" on \"" + obj.getShortName()
                                + "\" names member \"" + member.getShortName()
                                + "\", which is not a field of \"" + obj.getShortName() + "\"",
                            ErrorCode.ERR_GROUP_MEMBER_UNRESOLVED,
                            memberSource));
                        continue;
                    }
                    if (checkFormExclude) {
                        MetaData field = fieldMap.get(member.getShortName());
                        if (isFormExcluded(field)) {
                            errors.add(new MetaDataException(
                                "group \"" + group.getShortName() + "\" on \"" + obj.getShortName()
                                    + "\" includes field \"" + member.getShortName()
                                    + "\", which has @formExclude: true — remove the member from the group or drop @formExclude",
                                ErrorCode.ERR_GROUP_MEMBER_FORM_EXCLUDED,
                                memberSource));
                        }
                    }
                }
            }

            // Check 4 edge case: inherited create/update group where this child newly sets @formExclude.
            for (MetaData group : MetaGroups.effectiveChildrenInOrder(obj)) {
                if (!isMembersGroup(group) || group.getParent() == obj || brokenGroups.contains(group)) continue;
                if (!MetaGroup.NAME_CREATE.equals(group.getShortName())
                        && !MetaGroup.NAME_UPDATE.equals(group.getShortName())) {
                    continue;
                }
                Map<String, MetaData> baseFields = group.getParent() != null
                        ? effectiveFieldMap(group.getParent(), root)
                        : null;
                for (MetaData member : MetaGroups.effectiveChildrenInOrder(group)) {
                    if (!isFieldMember(member)) continue;
                    MetaData field = fieldMap.get(member.getShortName());
                    if (!isFormExcluded(field)) continue;
                    MetaData baseField = baseFields != null ? baseFields.get(member.getShortName()) : null;
                    if (isFormExcluded(baseField)) continue;
                    errors.add(new MetaDataException(
                        "group \"" + group.getShortName() + "\" on \"" + obj.getShortName()
                            + "\" includes field \"" + member.getShortName()
                            + "\", which has @formExclude: true — remove the member from the group or drop @formExclude",
                        ErrorCode.ERR_GROUP_MEMBER_FORM_EXCLUDED,
                        field.getSource()));
                }
            }
        }

        return errors;
    }
}
