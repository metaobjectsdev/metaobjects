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
import com.metaobjects.attr.MetaAttribute;
import com.metaobjects.field.CredentialFields;
import com.metaobjects.field.MetaField;
import com.metaobjects.identity.MetaIdentity;
import com.metaobjects.layout.DataGridLayout;
import com.metaobjects.layout.MetaLayout;
import com.metaobjects.origin.MetaOrigin;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * {@link #groupMembers(MetaData, String)} — returns the ordered field names of a named group
 * on an object, with the ADR-0075 section 3 defaults when the group is not explicitly declared.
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
    private static final String ATTR_AUTO_SET = "autoSet";
    private static final String ATTR_DEFAULT = "default";
    private static final String ATTR_GENERATION = "generation";
    private static final String GENERATION_ASSIGNED = "assigned";
    private static final String ATTR_FIELDS = "fields";
    private static final String ATTR_COLUMNS = "columns";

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

    /** Effective {@code group.members} children of {@code object}, in effective order. */
    public static List<MetaGroup> groups(MetaData object) {
        List<MetaGroup> out = new ArrayList<>();
        for (MetaData c : effectiveChildrenInOrder(object)) {
            if (MetaGroup.TYPE_GROUP.equals(c.getType())
                    && MetaGroup.SUBTYPE_MEMBERS.equals(c.getSubType())
                    && c instanceof MetaGroup g) {
                out.add(g);
            }
        }
        return out;
    }

    /** Find an effective {@code group.members} child by name, or {@code null}. */
    public static MetaGroup group(MetaData object, String name) {
        for (MetaGroup g : groups(object)) {
            if (name.equals(g.getShortName())) {
                return g;
            }
        }
        return null;
    }

    /**
     * Return the ordered field names of group {@code name} on {@code object}, applying the
     * ADR-0075 defaults when the group is not explicitly declared.
     */
    public static List<String> groupMembers(MetaData object, String name) {
        MetaData g = effectiveGroupNode(object, name);
        if (g != null) {
            List<String> out = new ArrayList<>();
            for (MetaData c : effectiveChildrenInOrder(g)) {
                if (MetaMember.TYPE_MEMBER.equals(c.getType())
                        && MetaMember.SUBTYPE_FIELD.equals(c.getSubType())) {
                    out.add(c.getShortName());
                }
            }
            return out;
        }
        if (MetaGroup.NAME_UPDATE.equals(name)) {
            return groupMembers(object, MetaGroup.NAME_CREATE);
        }
        if (MetaGroup.NAME_CREATE.equals(name)) {
            Set<String> generatedPks = generatedPrimaryKeyFields(object);
            List<String> out = new ArrayList<>();
            for (MetaData f : effectiveFields(object)) {
                if (!isServerSetForCreate(f, generatedPks)) {
                    out.add(f.getShortName());
                }
            }
            return out;
        }
        if (MetaGroup.NAME_VIEW.equals(name)) {
            return fieldNames(object);
        }
        if (MetaGroup.NAME_LIST.equals(name)) {
            List<String> cols = dataGridColumns(object);
            return cols != null ? cols : fieldNames(object);
        }
        return Collections.emptyList();
    }

    private static MetaData effectiveGroupNode(MetaData object, String name) {
        for (MetaData c : effectiveChildrenInOrder(object)) {
            if (MetaGroup.TYPE_GROUP.equals(c.getType())
                    && MetaGroup.SUBTYPE_MEMBERS.equals(c.getSubType())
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

    private static List<String> fieldNames(MetaData object) {
        List<String> out = new ArrayList<>();
        for (MetaData f : effectiveFields(object)) {
            out.add(f.getShortName());
        }
        return out;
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

    private static boolean isServerSetForCreate(MetaData field, Set<String> generatedPks) {
        if (hasBoolTrueAttr(field, ATTR_FORM_EXCLUDE)) return true;
        if (CredentialFields.isCredential(field)) return true;
        if (MUTABILITY_READ_ONLY.equals(stringAttr(field, ATTR_MUTABILITY))) return true;
        String autoSet = stringAttr(field, ATTR_AUTO_SET);
        if (autoSet != null && !autoSet.isEmpty()) return true;
        for (MetaData c : effectiveChildrenInOrder(field)) {
            if (MetaOrigin.TYPE_ORIGIN.equals(c.getType())) return true;
        }
        if (generatedPks.contains(field.getShortName())) return true;
        if (isDbAutoDefault(field)) return true;
        return false;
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
