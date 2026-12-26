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
import com.metaobjects.attr.MetaAttribute;
import com.metaobjects.field.CredentialFields;
import com.metaobjects.field.InputMode;
import com.metaobjects.field.MetaField;
import com.metaobjects.identity.MetaIdentity;
import com.metaobjects.layout.DataGridLayout;
import com.metaobjects.layout.MetaLayout;
import com.metaobjects.loader.References;
import com.metaobjects.object.MetaObject;
import com.metaobjects.object.ReportMetaObject;
import com.metaobjects.origin.MetaOrigin;
import com.metaobjects.reporting.ReportShape;
import com.metaobjects.validator.MetaValidator;
import com.metaobjects.view.MetaView;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * {@link #groupViews(MetaData, String)} — returns the ordered view entries of a named group
 * on an object, with the ADR-0075 section 3.3 defaults when the group is not explicitly declared.
 *
 * <p>ADR-0039: resolving throughout. Effective children follow the cross-port inherited-first,
 * in-place-override order (super's children first, own children replacing by (type, name) in
 * place or appending at the end), matching TS / C# / Python / Rust and
 * {@code CanonicalJsonSerializer.effectiveChildrenMerged}.</p>
 */
public final class MetaGroups {

    private static final String ATTR_FORM_EXCLUDE = "formExclude";
    private static final String ATTR_MUTABILITY = "mutability";
    private static final String MUTABILITY_READ_ONLY = "readOnly";
    private static final String MUTABILITY_WRITE_ONCE = "writeOnce";
    private static final String ATTR_AUTO_SET = "autoSet";
    private static final String ATTR_DEFAULT = "default";
    private static final String ATTR_REQUIRED = "required";
    private static final String ATTR_GENERATION = "generation";
    private static final String GENERATION_ASSIGNED = "assigned";
    private static final String ATTR_FIELDS = "fields";
    private static final String ATTR_COLUMNS = "columns";
    private static final String FIELD_SUBTYPE_STRING = "string";
    private static final String VALIDATOR_SUBTYPE_REQUIRED = "required";

    private MetaGroups() {}

    /**
     * Effective structural children in inherited-first, in-place-override order with cycle guard.
     * Matches TS/C#/Python/Rust {@code children()} ordering.
     */
    public static List<MetaData> effectiveChildrenInOrder(MetaData node) {
        IdentityHashMap<MetaData, Boolean> visited = new IdentityHashMap<>();
        visited.put(node, Boolean.TRUE);
        return effectiveChildrenInner(node, visited);
    }

    private static List<MetaData> effectiveChildrenInner(
            MetaData node, IdentityHashMap<MetaData, Boolean> visited) {
        List<MetaData> own = ownStructuralChildren(node);
        MetaData sup = node.hasSuperData() ? node.getSuperData() : null;
        if (sup == null || visited.containsKey(sup)) {
            return own;
        }
        visited.put(sup, Boolean.TRUE);
        List<MetaData> result = new ArrayList<>(effectiveChildrenInner(sup, visited));
        List<MetaData> append = new ArrayList<>();
        for (MetaData child : own) {
            int idx = -1;
            for (int i = 0; i < result.size(); i++) {
                MetaData sc = result.get(i);
                if (sc.getType().equals(child.getType())
                        && safeName(sc).equals(safeName(child))) {
                    idx = i;
                    break;
                }
            }
            if (idx >= 0) {
                result.set(idx, child);
            } else {
                append.add(child);
            }
        }
        result.addAll(append);
        return result;
    }

    private static List<MetaData> ownStructuralChildren(MetaData node) {
        List<MetaData> out = new ArrayList<>();
        for (MetaData c : node.getChildren(MetaData.class, false)) {
            if (!(c instanceof MetaAttribute)) {
                out.add(c);
            }
        }
        return out;
    }

    private static String safeName(MetaData node) {
        String s = node.getShortName();
        return s == null ? "" : s;
    }

    /** Effective {@code @views} entry strings on {@code group}, in display order (ADR-0039). */
    public static List<String> effectiveViews(MetaData group) {
        return stringArrayAttr(group, MetaGroup.ATTR_VIEWS);
    }

    /** Effective {@code group.views} children of {@code object}, in effective order. */
    public static List<MetaGroup> groups(MetaData object) {
        List<MetaGroup> out = new ArrayList<>();
        for (MetaData c : effectiveChildrenInOrder(object)) {
            if (MetaGroup.TYPE_GROUP.equals(c.getType())
                    && MetaGroup.SUBTYPE_VIEWS.equals(c.getSubType())
                    && c instanceof MetaGroup g) {
                out.add(g);
            }
        }
        return out;
    }

    /** Find an effective {@code group.views} child by name, or {@code null}. */
    public static MetaGroup group(MetaData object, String name) {
        for (MetaGroup g : groups(object)) {
            if (name.equals(g.getShortName())) {
                return g;
            }
        }
        return null;
    }

    /**
     * Return the flat ordered view entries of group {@code name} on {@code object}, opening
     * nested sections in place and applying the ADR-0075 section 3.3 defaults when the group
     * is not explicitly declared.
     */
    public static List<GroupViewEntry> groupViews(MetaData object, String name) {
        List<MetaData> fields = effectiveFields(object);
        Map<String, MetaData> fieldMap = new HashMap<>();
        for (MetaData f : fields) {
            fieldMap.put(f.getShortName(), f);
        }
        Set<String> reportFields = reportFieldNames(object);

        MetaData g = effectiveGroupNode(object, name);
        if (g != null) {
            GroupEntryResolver.ObjectGroupEntryScope scope = GroupEntryResolver.buildScope(object, null);
            List<GroupViewEntry> out = new ArrayList<>();
            Set<MetaData> visiting = Collections.newSetFromMap(new IdentityHashMap<>());
            visiting.add(g);
            expandGroupEntries(g, fieldMap, reportFields, scope, null, visiting, out);
            return out;
        }
        if (MetaGroup.NAME_LIST.equals(name)) {
            List<String> cols = dataGridColumns(object);
            if (cols != null) {
                List<GroupViewEntry> out = new ArrayList<>(cols.size());
                for (String col : cols) {
                    GroupViewEntry e = resolveFieldEntry(fieldMap, reportFields, col, null);
                    out.add(e != null ? e : unresolvedEntry(col, null));
                }
                return out;
            }
            return fieldDefaultEntries(fields);
        }
        if (MetaGroup.NAME_VIEW.equals(name)) {
            return fieldDefaultEntries(fields);
        }
        if (MetaGroup.NAME_CREATE.equals(name)) {
            Set<String> generatedPks = generatedPrimaryKeyFields(object);
            List<GroupViewEntry> out = new ArrayList<>();
            for (MetaData f : fields) {
                if (isSettable(f, generatedPks, false)) {
                    out.add(fieldDefaultEntry(f));
                }
            }
            return out;
        }
        if (MetaGroup.NAME_UPDATE.equals(name)) {
            Set<String> generatedPks = generatedPrimaryKeyFields(object);
            List<GroupViewEntry> out = new ArrayList<>();
            for (MetaData f : fields) {
                if (isSettable(f, generatedPks, true)) {
                    out.add(fieldDefaultEntry(f));
                }
            }
            return out;
        }
        if (MetaGroup.NAME_CHOICE.equals(name)) {
            for (MetaData f : fields) {
                if (isTextFieldForChoice(f) && isFieldRequired(f)) {
                    return List.of(fieldDefaultEntry(f));
                }
            }
            for (MetaData f : fields) {
                if (isTextFieldForChoice(f)) {
                    return List.of(fieldDefaultEntry(f));
                }
            }
            List<GroupViewEntry> pkEntries = new ArrayList<>();
            for (String pkName : primaryKeyFieldNames(object)) {
                MetaData f = fieldMap.get(pkName);
                if (f != null) {
                    pkEntries.add(fieldDefaultEntry(f));
                }
            }
            return pkEntries;
        }
        return Collections.emptyList();
    }

    /**
     * Return the distinct settable fields of {@code object}'s {@code create} or {@code update}
     * group, counting fields inside nested sections and excluding non-field and non-settable
     * entries (ADR-0075 §3.3).
     */
    public static List<MetaData> groupSettableFields(MetaData object, InputMode mode) {
        if (MetaObject.SUBTYPE_PROJECTION.equals(object.getSubType())
                || ReportMetaObject.SUBTYPE_REPORT.equals(object.getSubType())) {
            return Collections.emptyList();
        }
        boolean isUpdate = mode == InputMode.UPDATE;
        String groupName = isUpdate ? MetaGroup.NAME_UPDATE : MetaGroup.NAME_CREATE;
        Set<String> generatedPks = generatedPrimaryKeyFields(object);
        Set<String> seen = new HashSet<>();
        List<MetaData> out = new ArrayList<>();
        for (GroupViewEntry entry : groupViews(object, groupName)) {
            if (entry.kind() != GroupViewEntryKind.FIELD || entry.field() == null) continue;
            String fieldName = entry.field().getShortName();
            if (!seen.add(fieldName)) continue;
            if (!isSettable(entry.field(), generatedPks, isUpdate)) continue;
            out.add(entry.field());
        }
        return out;
    }

    private static Set<String> reportFieldNames(MetaData object) {
        if (!ReportMetaObject.SUBTYPE_REPORT.equals(object.getSubType())
                || !(object instanceof MetaObject mo)) {
            return null;
        }
        MetaData root = References.topLevelRoot(object);
        if (!(root instanceof MetaRoot metaRoot)) return null;
        try {
            ReportShape shape = ReportShape.of(mo, metaRoot);
            Set<String> out = new HashSet<>();
            for (ReportShape.Field f : shape.fields()) {
                out.add(f.name());
            }
            return out;
        } catch (RuntimeException e) {
            return null;
        }
    }

    private static GroupViewEntry unresolvedEntry(String text, MetaData section) {
        return new GroupViewEntry(
                text, null, null, GroupViewEntryKind.UNRESOLVED, null, null, null, null, section);
    }

    private static void expandGroupEntries(
            MetaData group,
            Map<String, MetaData> fieldMap,
            Set<String> reportFields,
            GroupEntryResolver.ObjectGroupEntryScope scope,
            MetaData section,
            Set<MetaData> visiting,
            List<GroupViewEntry> out) {
        for (String text : effectiveViews(group)) {
            GroupViewEntry fieldEntry = resolveFieldEntry(fieldMap, reportFields, text, section);
            if (fieldEntry != null) {
                out.add(fieldEntry);
                continue;
            }
            GroupEntryResolver.ResolvedExtendedEntry extended =
                    GroupEntryResolver.resolveRelationSectionActionTarget(scope, text);
            if (extended != null) {
                if (extended.sectionGroup() != null) {
                    if (visiting.add(extended.sectionGroup())) {
                        expandGroupEntries(
                                extended.sectionGroup(),
                                fieldMap,
                                reportFields,
                                scope,
                                extended.sectionGroup(),
                                visiting,
                                out);
                        visiting.remove(extended.sectionGroup());
                    }
                    continue;
                }
                out.add(new GroupViewEntry(
                        text,
                        null,
                        null,
                        extended.kind(),
                        extended.relationship(),
                        extended.targetGroup(),
                        extended.action(),
                        extended.actionKind(),
                        section));
                continue;
            }
            out.add(unresolvedEntry(text, section));
        }
    }

    private static MetaData effectiveGroupNode(MetaData object, String name) {
        for (MetaData c : effectiveChildrenInOrder(object)) {
            if (MetaGroup.TYPE_GROUP.equals(c.getType())
                    && MetaGroup.SUBTYPE_VIEWS.equals(c.getSubType())
                    && name.equals(c.getShortName())) {
                return c;
            }
        }
        return null;
    }

    private static List<MetaData> effectiveFields(MetaData object) {
        List<MetaData> out = new ArrayList<>();
        for (MetaData c : effectiveChildrenInOrder(object)) {
            if (MetaField.TYPE_FIELD.equals(c.getType())) {
                out.add(c);
            }
        }
        return out;
    }

    private static MetaData defaultViewForField(MetaData field) {
        for (MetaData c : effectiveChildrenInOrder(field)) {
            if (MetaView.TYPE_VIEW.equals(c.getType())) {
                return c;
            }
        }
        return null;
    }

    private static GroupViewEntry fieldDefaultEntry(MetaData field) {
        return new GroupViewEntry(field.getShortName(), field, defaultViewForField(field));
    }

    private static List<GroupViewEntry> fieldDefaultEntries(List<MetaData> fields) {
        List<GroupViewEntry> out = new ArrayList<>(fields.size());
        for (MetaData f : fields) {
            out.add(fieldDefaultEntry(f));
        }
        return out;
    }

    private static GroupViewEntry resolveFieldEntry(
            Map<String, MetaData> fieldMap,
            Set<String> reportFields,
            String text,
            MetaData section) {
        int dotIdx = text.indexOf('.');
        if (dotIdx == -1) {
            MetaData field = fieldMap.get(text);
            if (field != null) {
                return new GroupViewEntry(
                        text, field, defaultViewForField(field), GroupViewEntryKind.FIELD, null, null, null, null, section);
            }
            if (reportFields != null && reportFields.contains(text)) {
                return new GroupViewEntry(
                        text, null, null, GroupViewEntryKind.FIELD, null, null, null, null, section);
            }
            return null;
        }
        String fieldName = text.substring(0, dotIdx);
        String viewName = text.substring(dotIdx + 1);
        if (fieldName.isEmpty() || viewName.isEmpty() || viewName.indexOf('.') >= 0) {
            return null;
        }
        MetaData field = fieldMap.get(fieldName);
        if (field == null) {
            return null;
        }
        MetaData view = null;
        for (MetaData c : effectiveChildrenInOrder(field)) {
            if (MetaView.TYPE_VIEW.equals(c.getType()) && viewName.equals(c.getShortName())) {
                view = c;
                break;
            }
        }
        if (view == null) return null;
        return new GroupViewEntry(
                text, field, view, GroupViewEntryKind.FIELD, null, null, null, null, section);
    }

    private static boolean hasBoolTrueAttr(MetaData node, String attr) {
        if (!node.hasMetaAttr(attr, true)) return false;
        MetaAttribute a = node.getMetaAttr(attr, true);
        Object v = a.getValue();
        if (v instanceof Boolean b) return b;
        return "true".equalsIgnoreCase(a.getValueAsString());
    }

    private static String stringAttr(MetaData node, String attr) {
        if (!node.hasMetaAttr(attr, true)) return null;
        return node.getMetaAttr(attr, true).getValueAsString();
    }

    private static List<String> stringArrayAttr(MetaData node, String attr) {
        if (!node.hasMetaAttr(attr, true)) return Collections.emptyList();
        Object raw = node.getMetaAttr(attr, true).getValue();
        List<String> out = new ArrayList<>();
        if (raw instanceof List<?> list) {
            for (Object item : list) {
                if (item != null) out.add(item.toString());
            }
        } else if (raw instanceof String[] arr) {
            Collections.addAll(out, arr);
        } else if (raw instanceof String s && !s.isEmpty()) {
            for (String part : s.split(",")) {
                String trimmed = part.trim();
                if (!trimmed.isEmpty()) out.add(trimmed);
            }
        }
        return out;
    }

    private static List<String> primaryKeyFieldNames(MetaData object) {
        List<String> out = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (MetaData c : effectiveChildrenInOrder(object)) {
            if (!MetaIdentity.TYPE_IDENTITY.equals(c.getType())
                    || !MetaIdentity.SUBTYPE_PRIMARY.equals(c.getSubType())) {
                continue;
            }
            for (String f : stringArrayAttr(c, ATTR_FIELDS)) {
                if (seen.add(f)) out.add(f);
            }
        }
        return out;
    }

    private static Set<String> generatedPrimaryKeyFields(MetaData object) {
        Set<String> out = new HashSet<>();
        for (MetaData c : effectiveChildrenInOrder(object)) {
            if (!MetaIdentity.TYPE_IDENTITY.equals(c.getType())
                    || !MetaIdentity.SUBTYPE_PRIMARY.equals(c.getSubType())) {
                continue;
            }
            String gen = stringAttr(c, ATTR_GENERATION);
            if (gen == null || gen.isEmpty() || GENERATION_ASSIGNED.equals(gen)) continue;
            out.addAll(stringArrayAttr(c, ATTR_FIELDS));
        }
        return out;
    }

    private static boolean isDbAutoDefault(MetaData field) {
        String dbDef = stringAttr(field, "dbDefault");
        if (dbDef != null) {
            String upper = dbDef.toUpperCase(Locale.ROOT);
            return "CURRENT_TIMESTAMP".equals(upper) || "NOW".equals(upper) || "NOW()".equals(upper);
        }
        if ("enum".equals(field.getSubType())) return false;
        String def = stringAttr(field, ATTR_DEFAULT);
        if (def == null) return false;
        String upper = def.toUpperCase(Locale.ROOT);
        return "CURRENT_TIMESTAMP".equals(upper) || "NOW".equals(upper) || "NOW()".equals(upper);
    }

    private static boolean isSettable(MetaData field, Set<String> generatedPks, boolean isUpdate) {
        if (hasBoolTrueAttr(field, ATTR_FORM_EXCLUDE)) return false;
        if (CredentialFields.isCredential(field)) return false;
        String mut = stringAttr(field, ATTR_MUTABILITY);
        if (MUTABILITY_READ_ONLY.equals(mut)) return false;
        if (isUpdate && MUTABILITY_WRITE_ONCE.equals(mut)) return false;
        String autoSet = stringAttr(field, ATTR_AUTO_SET);
        if (autoSet != null && !autoSet.isEmpty()) return false;
        for (MetaData c : effectiveChildrenInOrder(field)) {
            if (MetaOrigin.TYPE_ORIGIN.equals(c.getType())) return false;
        }
        if (generatedPks.contains(field.getShortName())) return false;
        return !isDbAutoDefault(field);
    }

    private static boolean isFieldRequired(MetaData field) {
        if (hasBoolTrueAttr(field, ATTR_REQUIRED)) return true;
        for (MetaData c : effectiveChildrenInOrder(field)) {
            if (MetaValidator.TYPE_VALIDATOR.equals(c.getType())
                    && VALIDATOR_SUBTYPE_REQUIRED.equals(c.getSubType())) {
                return true;
            }
        }
        return false;
    }

    private static boolean isTextFieldForChoice(MetaData field) {
        if (!FIELD_SUBTYPE_STRING.equals(field.getSubType())) return false;
        if (field instanceof MetaField<?> mf && mf.isArrayType()) return false;
        return !CredentialFields.isCredential(field);
    }

    private static List<String> dataGridColumns(MetaData object) {
        List<MetaData> grids = new ArrayList<>();
        for (MetaData c : effectiveChildrenInOrder(object)) {
            if (MetaLayout.TYPE_LAYOUT.equals(c.getType())
                    && DataGridLayout.SUBTYPE_DATA_GRID.equals(c.getSubType())) {
                grids.add(c);
            }
        }
        List<MetaData> ordered = new ArrayList<>();
        for (MetaData g : grids) {
            if (MetaGroup.NAME_LIST.equals(g.getShortName())) ordered.add(g);
        }
        for (MetaData g : grids) {
            if (!MetaGroup.NAME_LIST.equals(g.getShortName())) ordered.add(g);
        }
        for (MetaData g : ordered) {
            List<String> cols = stringArrayAttr(g, ATTR_COLUMNS);
            if (!cols.isEmpty()) return cols;
        }
        return null;
    }
}
