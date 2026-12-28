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
package com.metaobjects.manager.db;

import com.metaobjects.MetaRoot;
import com.metaobjects.identity.PrimaryIdentity;
import com.metaobjects.identity.ReferenceIdentity;
import com.metaobjects.manager.ObjectConnection;
import com.metaobjects.manager.QueryOptions;
import com.metaobjects.manager.exp.Expression;
import com.metaobjects.object.MetaObject;
import com.metaobjects.relationship.M2MFields;
import com.metaobjects.relationship.MetaRelationship;

import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Generic, metadata-driven M:N query resolver for {@link ObjectManagerDB}.
 *
 * <p>Java port of the TS reference {@code runtime-ts/src/n2m-resolver.ts}. Given a
 * source object and an M:N relationship ({@code @cardinality: "many"} +
 * {@code @objectRef: <target>} + {@code @through: <junction>}), resolve the related
 * target entities by traversing the junction. The junction FK columns are NOT
 * restated on the relationship — they are DERIVED from the junction entity's two
 * {@code identity.reference} children via the shared {@link M2MFields#derive}
 * helper (the cross-port SSOT for FK direction).</p>
 *
 * <p>Three modes (mirroring TS):</p>
 * <ol>
 *   <li><b>Hetero</b> (source != target): query the junction
 *       {@code WHERE sourceFK = source.pk}, collect {@code targetFK}, load the
 *       targets by PK.</li>
 *   <li><b>Directed self-join</b> ({@code @sourceRefField}): identical traversal;
 *       {@link M2MFields#derive} has already picked which junction FK is the source
 *       side, so direction is honored.</li>
 *   <li><b>Symmetric self-join</b> ({@code @symmetric: true}): single-row storage,
 *       union on read — query {@code WHERE sourceFK = id OR targetFK = id}; for each
 *       junction row the related id is whichever FK column is NOT the source id (a
 *       self-pair row {@code (a,a)} yields the source id itself).</li>
 * </ol>
 */
public final class M2MResolver {

    private final ObjectManagerDB omdb;

    public M2MResolver(ObjectManagerDB omdb) {
        this.omdb = omdb;
    }

    /**
     * Resolve the related target entities for an M:N relationship.
     *
     * @param conn        an open connection
     * @param source      the loaded source object (a row instance, e.g. a ValueObject)
     * @param sourceMeta  the source object's metadata
     * @param rel         the M:N relationship declared on {@code sourceMeta}
     * @param root        the loaded model root (to find junction + target entities)
     * @return the related target entity instances (empty when none)
     */
    public Collection<?> resolve(ObjectConnection conn, Object source, MetaObject sourceMeta,
                                 MetaRelationship rel, MetaRoot root) throws Exception {

        M2MFields.M2MReferences refs = M2MFields.deriveReferences(rel, sourceMeta, root);

        MetaObject junction = mustGetEntity(rel, MetaRelationship.ATTR_THROUGH, rel.getThrough());
        MetaObject target = mustGetEntity(rel, MetaRelationship.ATTR_OBJECT_REF, rel.getObjectRef());

        List<ReferenceIdentity.KeyPair> sourcePairs = keyPairs(junction, refs.source(), primaryKeyField(sourceMeta));
        List<ReferenceIdentity.KeyPair> targetPairs = keyPairs(junction, refs.target(), primaryKeyField(target));

        List<Object> sourceValues = readFields(sourceMeta, source, sourcePairs, false);
        if (sourceValues == null) return List.of();
        List<Object> symSourceValues = rel.isSymmetric() ? readFields(sourceMeta, source, targetPairs, false) : null;
        if (rel.isSymmetric() && symSourceValues == null) return List.of();

        // 1. Query the junction for matching rows on every column of the key.
        Expression junctionFilter = andEquals(sourcePairs, sourceValues, true);
        if (rel.isSymmetric()) {
            junctionFilter = junctionFilter.or(andEquals(targetPairs, symSourceValues, true));
        }
        QueryOptions junctionOpts = new QueryOptions();
        junctionOpts.setExpression(junctionFilter);
        Collection<?> junctionRows = omdb.getObjects(conn, junction, junctionOpts);

        // 2. Collect the distinct related target keys (every column paired with its target field).
        String srcKey = keyText(sourceValues);
        String symSrcKey = rel.isSymmetric() ? keyText(symSourceValues) : null;
        record TargetKey(List<ReferenceIdentity.KeyPair> pairs, List<Object> values) {}
        Map<Map<String, String>, TargetKey> targetKeys = new LinkedHashMap<>();
        for (Object jr : junctionRows) {
            List<Object> b = readFields(junction, jr, targetPairs, true);
            if (rel.isSymmetric()) {
                List<Object> a = readFields(junction, jr, sourcePairs, true);
                if (a != null && keyText(a).equals(srcKey) && b != null) targetKeys.putIfAbsent(namedKey(targetPairs, b), new TargetKey(targetPairs, b));
                if (b != null && keyText(b).equals(symSrcKey) && a != null) targetKeys.putIfAbsent(namedKey(sourcePairs, a), new TargetKey(sourcePairs, a));
            } else if (b != null) {
                targetKeys.putIfAbsent(namedKey(targetPairs, b), new TargetKey(targetPairs, b));
            }
        }
        if (targetKeys.isEmpty()) return List.of();

        // 3. Load the targets matching every column of each collected key.
        Expression targetFilter = null;
        for (TargetKey tk : targetKeys.values()) {
            Expression match = andEquals(tk.pairs(), tk.values(), false);
            targetFilter = targetFilter == null ? match : targetFilter.or(match);
        }
        QueryOptions targetOpts = new QueryOptions();
        targetOpts.setExpression(targetFilter);
        return new ArrayList<>(omdb.getObjects(conn, target, targetOpts));
    }

    // --- helpers -----------------------------------------------------------

    private static List<ReferenceIdentity.KeyPair> keyPairs(MetaObject junction, ReferenceIdentity ref, String fallbackPk) {
        List<ReferenceIdentity.KeyPair> composite = ReferenceIdentity.compositeKeyPairs(junction, ref);
        return composite != null ? composite : List.of(new ReferenceIdentity.KeyPair(ref.getFields().get(0), fallbackPk));
    }

    private static List<Object> readFields(MetaObject mc, Object instance, List<ReferenceIdentity.KeyPair> pairs, boolean junctionSide) {
        List<Object> out = new ArrayList<>(pairs.size());
        for (ReferenceIdentity.KeyPair p : pairs) {
            Object v = readField(mc, instance, junctionSide ? p.field() : p.targetField());
            if (v == null) return null;
            out.add(v);
        }
        return out;
    }

    private static Expression andEquals(List<ReferenceIdentity.KeyPair> pairs, List<Object> values, boolean junctionSide) {
        Expression e = null;
        for (int i = 0; i < pairs.size(); i++) {
            Expression eq = new Expression(junctionSide ? pairs.get(i).field() : pairs.get(i).targetField(), values.get(i), Expression.EQUAL);
            e = e == null ? eq : e.and(eq);
        }
        return e;
    }

    private static Map<String, String> namedKey(List<ReferenceIdentity.KeyPair> pairs, List<Object> values) {
        Map<String, String> key = new LinkedHashMap<>();
        for (int i = 0; i < pairs.size(); i++) key.put(pairs.get(i).targetField(), String.valueOf(values.get(i)));
        return key;
    }

    private static String keyText(List<Object> values) {
        return values.stream().map(String::valueOf).collect(java.util.stream.Collectors.joining("\0"));
    }

    /** The single primary-key field name of an entity. */
    private static String primaryKeyField(MetaObject mc) {
        PrimaryIdentity pk = mc.getPrimaryIdentity();
        if (pk == null) {
            throw new IllegalStateException("Entity '" + mc.getShortName() + "' has no identity.primary");
        }
        List<String> pkFields = pk.getFields();
        if (pkFields == null || pkFields.isEmpty()) {
            throw new IllegalStateException("identity.primary on '" + mc.getShortName() + "' declares no @fields");
        }
        return pkFields.get(0);
    }

    /** Read a field value off a loaded instance via its MetaField. */
    private static Object readField(MetaObject mc, Object instance, String fieldName) {
        return mc.getMetaField(fieldName).getObject(instance);
    }

    private static MetaObject mustGetEntity(MetaRelationship rel, String attr, String name) {
        MetaObject found = com.metaobjects.loader.References.refTarget(rel, attr);
        if (found == null) throw new IllegalStateException("Entity '" + name + "' not found in model root");
        return found;
    }
}
