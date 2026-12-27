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
import com.metaobjects.api.ApiConstants;
import com.metaobjects.api.Lifecycles;
import com.metaobjects.loader.References;
import com.metaobjects.object.MetaObject;
import com.metaobjects.relationship.MetaRelationship;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Resolution helpers for relationship, {@code relationship.group}, nested section group, and
 * action entries in {@code group.views @views} (ADR-0075 build 5).
 * Mirrors TypeScript {@code presentation/screens/group-entry-resolver.ts}.
 *
 * <p>Kept in its own class/methods so sibling entry kinds (such as {@code place}) merge cleanly.</p>
 */
public final class GroupEntryResolver {

    private static final Set<String> BUILT_IN_ACTION_SET = Set.copyOf(MetaGroup.BUILT_IN_ACTIONS);
    private static final Set<String> RESERVED_ACTION_GROUP_NAMES =
            Set.of(MetaGroup.NAME_CREATE, MetaGroup.NAME_UPDATE);

    private GroupEntryResolver() {}

    /** Effective relationships, section groups, and actions available on one object. */
    public record ObjectGroupEntryScope(
            MetaData object,
            Map<String, MetaData> relationships,
            Map<String, MetaData> sectionGroups,
            Map<String, MetaData> transitions,
            Map<String, List<MetaData>> commands,
            boolean hasBuiltInActions) {}

    /** Concrete resolution result for a relationship, {@code relationship.group}, section, or action entry. */
    public record ResolvedExtendedEntry(
            GroupViewEntryKind kind,
            MetaData relationship,
            MetaData targetGroup,
            MetaData sectionGroup,
            MetaData action,
            GroupViewActionKind actionKind) {}

    public static boolean isViewsGroup(MetaData node) {
        return MetaGroup.TYPE_GROUP.equals(node.getType())
                && MetaGroup.SUBTYPE_VIEWS.equals(node.getSubType());
    }

    public static MetaData resolveRelationshipTargetGroup(MetaData rel, String groupName) {
        String objRef = Lifecycles.stringValue(rel, MetaRelationship.ATTR_OBJECT_REF);
        if (objRef == null || objRef.isEmpty()) return null;
        MetaData target = Lifecycles.resolveObjectOn(rel, objRef);
        if (target == null || !MetaObject.TYPE_OBJECT.equals(target.getType())) return null;
        for (MetaData c : MetaGroups.effectiveChildrenInOrder(target)) {
            if (isViewsGroup(c) && groupName.equals(c.getShortName())) {
                return c;
            }
        }
        return null;
    }

    public static ObjectGroupEntryScope buildScope(MetaData obj, MetaData root) {
        boolean isEntity = MetaObject.SUBTYPE_ENTITY.equals(obj.getSubType());
        Map<String, MetaData> relationships = new HashMap<>();
        Map<String, MetaData> sectionGroups = new HashMap<>();

        // ADR-0039: resolving — inherited relationships and groups belong to the object.
        for (MetaData child : MetaGroups.effectiveChildrenInOrder(obj)) {
            if (MetaRelationship.TYPE_RELATIONSHIP.equals(child.getType())) {
                relationships.put(child.getShortName(), child);
            } else if (isViewsGroup(child)) {
                if (isEntity && RESERVED_ACTION_GROUP_NAMES.contains(child.getShortName())) {
                    continue;
                }
                sectionGroups.put(child.getShortName(), child);
            }
        }

        Map<String, MetaData> transitions = new HashMap<>();
        Map<String, List<MetaData>> commands = new HashMap<>();

        if (isEntity) {
            List<MetaData> lineage = Lifecycles.entityLineage(obj);
            Set<String> claimedSameNameTransitions = new HashSet<>();
            MetaData treeRoot = root != null ? root : References.topLevelRoot(obj);
            Set<String> seenPkgCmd = new HashSet<>();

            if (treeRoot != null) {
                for (MetaData top : treeRoot.getChildren(MetaData.class, false)) {
                    if (!ApiConstants.TYPE_API.equals(top.getType())
                            || !ApiConstants.API_SUBTYPE_OPERATIONAL.equals(top.getSubType())) {
                        continue;
                    }
                    String apiPkg = References.effectivePackageOf(top);
                    for (MetaData op : MetaGroups.effectiveChildrenInOrder(top)) {
                        if (!ApiConstants.TYPE_OPERATION.equals(op.getType())
                                || !ApiConstants.OPERATION_SUBTYPE_COMMAND.equals(op.getSubType())) {
                            continue;
                        }
                        MetaData target = Lifecycles.operationTarget(op);
                        if (target == null || !Lifecycles.containsIdentity(lineage, target)) {
                            continue;
                        }
                        String opName = op.getShortName();
                        String dedupeKey = apiPkg + "\u0000" + opName;
                        if (!seenPkgCmd.add(dedupeKey)) continue;
                        commands.computeIfAbsent(opName, k -> new ArrayList<>()).add(op);
                        for (String tName : Lifecycles.stringList(op, ApiConstants.ATTR_TRANSITIONS)) {
                            if (tName.equals(opName)) {
                                claimedSameNameTransitions.add(tName);
                            }
                        }
                    }
                }
            }

            for (MetaData t : Lifecycles.entityTransitions(obj)) {
                if (claimedSameNameTransitions.contains(t.getShortName())) continue;
                transitions.put(t.getShortName(), t);
            }
        }

        return new ObjectGroupEntryScope(obj, relationships, sectionGroups, transitions, commands, isEntity);
    }

    public static List<String> resolveRelationSectionActionCandidates(
            ObjectGroupEntryScope scope, String entry) {
        List<String> candidates = new ArrayList<>();
        if (entry == null || entry.isEmpty()) return candidates;

        int dotIdx = entry.indexOf('.');
        if (dotIdx == -1) {
            if (scope.relationships().containsKey(entry)) {
                candidates.add("relationship \"" + entry + "\"");
            }
            if (scope.sectionGroups().containsKey(entry)) {
                candidates.add("group \"" + entry + "\"");
            }
            if (scope.hasBuiltInActions() && BUILT_IN_ACTION_SET.contains(entry)) {
                candidates.add("action \"" + entry + "\"");
            }
            if (scope.transitions().containsKey(entry)) {
                candidates.add("transition \"" + entry + "\"");
            }
            List<MetaData> cmds = scope.commands().get(entry);
            if (cmds != null) {
                for (int i = 0; i < cmds.size(); i++) {
                    candidates.add("command \"" + entry + "\"");
                }
            }
        } else {
            String relName = entry.substring(0, dotIdx);
            String groupName = entry.substring(dotIdx + 1);
            if (!relName.isEmpty() && !groupName.isEmpty() && groupName.indexOf('.') < 0) {
                MetaData rel = scope.relationships().get(relName);
                if (rel != null && resolveRelationshipTargetGroup(rel, groupName) != null) {
                    candidates.add("relationship group \"" + relName + "." + groupName + "\"");
                }
            }
        }
        return candidates;
    }

    public static ResolvedExtendedEntry resolveRelationSectionActionTarget(
            ObjectGroupEntryScope scope, String entry) {
        if (entry == null || entry.isEmpty()) return null;

        int dotIdx = entry.indexOf('.');
        if (dotIdx == -1) {
            MetaData rel = scope.relationships().get(entry);
            if (rel != null) {
                return new ResolvedExtendedEntry(
                        GroupViewEntryKind.RELATIONSHIP, rel, null, null, null, null);
            }
            MetaData section = scope.sectionGroups().get(entry);
            if (section != null) {
                return new ResolvedExtendedEntry(
                        GroupViewEntryKind.FIELD, null, null, section, null, null);
            }
            if (scope.hasBuiltInActions() && BUILT_IN_ACTION_SET.contains(entry)) {
                return new ResolvedExtendedEntry(
                        GroupViewEntryKind.ACTION, null, null, null, null, GroupViewActionKind.BUILTIN);
            }
            MetaData transition = scope.transitions().get(entry);
            if (transition != null) {
                return new ResolvedExtendedEntry(
                        GroupViewEntryKind.ACTION, null, null, null, transition, GroupViewActionKind.TRANSITION);
            }
            List<MetaData> cmds = scope.commands().get(entry);
            if (cmds != null && !cmds.isEmpty()) {
                return new ResolvedExtendedEntry(
                        GroupViewEntryKind.ACTION, null, null, null, cmds.get(0), GroupViewActionKind.COMMAND);
            }
            return null;
        }

        String relName = entry.substring(0, dotIdx);
        String groupName = entry.substring(dotIdx + 1);
        if (relName.isEmpty() || groupName.isEmpty() || groupName.indexOf('.') >= 0) return null;
        MetaData rel = scope.relationships().get(relName);
        if (rel == null) return null;
        MetaData targetGroup = resolveRelationshipTargetGroup(rel, groupName);
        if (targetGroup == null) return null;
        return new ResolvedExtendedEntry(
                GroupViewEntryKind.RELATIONSHIP_GROUP, rel, targetGroup, null, null, null);
    }
}
