/*
 * Copyright 2026 Doug Mealing LLC dba Meta Objects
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
package com.metaobjects.object;

import com.metaobjects.MetaData;
import com.metaobjects.MetaRoot;
import com.metaobjects.source.MetaSource;

import java.util.Collections;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.Map;
import java.util.Set;
import java.util.WeakHashMap;

/**
 * Append-only objects (ADR-0074): an {@code object.entity} carrying {@code @appendOnly: true}.
 *
 * <p>Inherited via {@code extends} like any attribute (ADR-0039 resolving accessor), and objects
 * that share one table (a TPH hierarchy or two entities mapping to the same primary
 * {@code source.rdb} table) are append-only together. Mirrors TypeScript's
 * {@code metadata/src/append-only.ts}.</p>
 */
public final class AppendOnly {

    private static final class Index {
        final Set<MetaObject> tphLevels = Collections.newSetFromMap(new IdentityHashMap<>());
        final Set<String> tables = new HashSet<>();
    }

    private static final Map<MetaRoot, Index> CACHE = Collections.synchronizedMap(new WeakHashMap<>());

    private AppendOnly() {}

    /** True when {@code obj} is an {@code object.entity} that is append-only (directly, inherited, or shared table). */
    public static boolean isAppendOnly(MetaObject obj) {
        return isAppendOnly(obj, rootOf(obj));
    }

    /** True when {@code obj} is an {@code object.entity} that is append-only in {@code root}. */
    public static boolean isAppendOnly(MetaObject obj, MetaRoot root) {
        if (obj == null || !MetaObject.SUBTYPE_ENTITY.equals(obj.getSubType())) return false;
        // ADR-0039: resolving — inherited @appendOnly: true counts.
        if (hasAppendOnlyAttr(obj)) return true;
        MetaRoot resolvedRoot = root != null ? root : rootOf(obj);
        if (resolvedRoot == null) return false;
        Index idx = indexOf(resolvedRoot);
        if (!idx.tphLevels.isEmpty() && isTphLevel(obj) && idx.tphLevels.contains(storageLevel(obj))) {
            return true;
        }
        if (!idx.tables.isEmpty() && !isAbstractObject(obj)) {
            String key = primaryTableKey(obj);
            if (key != null && idx.tables.contains(key)) return true;
        }
        return false;
    }

    private static MetaRoot rootOf(MetaData node) {
        if (node == null) return null;
        MetaData cur = node;
        while (cur.getParent() != null) cur = cur.getParent();
        return cur instanceof MetaRoot r ? r : null;
    }

    private static boolean isAbstractObject(MetaObject obj) {
        return obj.hasMetaAttr(MetaData.ATTR_IS_ABSTRACT, false)
            && Boolean.TRUE.equals(obj.getMetaAttr(MetaData.ATTR_IS_ABSTRACT, false).getValue());
    }

    private static boolean hasAppendOnlyAttr(MetaObject obj) {
        return obj.hasMetaAttr(MetaObject.ATTR_APPEND_ONLY, true)
            && Boolean.TRUE.equals(obj.getMetaAttr(MetaObject.ATTR_APPEND_ONLY, true).getValue());
    }

    private static MetaObject storageLevel(MetaObject obj) {
        // ADR-0039 sanctioned own: @discriminator identifies the hierarchy level owning the table.
        for (MetaObject cur = obj; cur != null; cur = cur.getSuperObject()) {
            if (cur.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false)) {
                String d = cur.getMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false).getValueAsString();
                if (d != null && !d.isEmpty()) return cur;
            }
        }
        return obj;
    }

    private static boolean isTphLevel(MetaObject obj) {
        MetaObject level = storageLevel(obj);
        if (!level.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false)) return false;
        String d = level.getMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false).getValueAsString();
        return d != null && !d.isEmpty();
    }

    private static String primaryTableKey(MetaObject obj) {
        // ADR-0039: resolving — getChildren(MetaSource.class, true) walks the extends chain.
        for (MetaSource s : obj.getChildren(MetaSource.class, true)) {
            if (!s.isRdb()) continue;
            if (!MetaSource.ROLE_PRIMARY.equals(s.getRole())) continue;
            if (!s.isWritable()) continue;
            String resource = s.hasMetaAttr("resource", true)
                ? s.getMetaAttr("resource", true).getValueAsString() : "";
            if (resource == null) resource = "";
            String schema = s.getSchema();
            if (schema == null) schema = "";
            String table = s.getPhysicalName();
            if (table == null || table.isEmpty()) return null;
            return resource + "\u0000" + schema + "\u0000" + table;
        }
        return null;
    }

    private static Index indexOf(MetaRoot root) {
        synchronized (CACHE) {
            return CACHE.computeIfAbsent(root, AppendOnly::buildIndex);
        }
    }

    private static Index buildIndex(MetaRoot root) {
        Index idx = new Index();
        for (MetaData child : root.getChildren(MetaData.class, false)) {
            if (!(child instanceof MetaObject obj)) continue;
            if (!MetaObject.SUBTYPE_ENTITY.equals(obj.getSubType())) continue;
            if (!hasAppendOnlyAttr(obj)) continue;
            if (isTphLevel(obj)) idx.tphLevels.add(storageLevel(obj));
            if (!isAbstractObject(obj)) {
                String key = primaryTableKey(obj);
                if (key != null) idx.tables.add(key);
            }
        }
        return idx;
    }
}
