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
package com.metaobjects.loader;

import com.metaobjects.MetaData;
import com.metaobjects.MetaRoot;
import com.metaobjects.field.CredentialFields;
import com.metaobjects.field.CurrencyField;
import com.metaobjects.field.FlattenedMember;
import com.metaobjects.field.MapField;
import com.metaobjects.field.MetaField;
import com.metaobjects.field.ObjectField;
import com.metaobjects.object.MetaObject;
import com.metaobjects.origin.AggregateOrigin;
import com.metaobjects.origin.FirstOrigin;
import com.metaobjects.origin.MetaOrigin;
import com.metaobjects.origin.PassthroughOrigin;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * {@code ERR_PROMPT_PAYLOAD_CREDENTIAL}: a {@code template.prompt}'s payload may not reach a
 * credential field. A port of the TypeScript reference {@code loader/prompt-payload-credential.ts}.
 *
 * <p>A prompt sends its payload to an LLM, so a credential anywhere in the payload is a credential
 * sent out. The reach is typed links only, never a name or the prompt text:</p>
 * <ul>
 *   <li>the payload's effective fields (inherited ones too);</li>
 *   <li>the objects a {@code field.object} / {@code field.map} holds, at any depth;</li>
 *   <li>the field a value is COPIED from: {@code origin.passthrough @from}, {@code origin.first @of},
 *       and {@code origin.aggregate} {@code min} / {@code max} / {@code collect} (and {@code sum} of a
 *       currency). A whole object is copied member by member, by name.</li>
 * </ul>
 * <p>{@code origin.computed} and {@code origin.function} are not followed:
 * {@code isNotNull(passwordHash)} is a fact about a secret, not the secret. Nor is an {@code avg}, a
 * {@code count} or another {@code sum}.</p>
 */
final class PromptPayloadCredentials {

    /** A field as one object has it; {@code embedding} when it is a member of a flattened value object. */
    private record FieldOn(MetaObject owner, MetaField<?> field, MetaField<?> embedding) {
        boolean isSameField(FieldOn other) { return field == other.field && owner == other.owner; }
    }

    private record Visit(MetaObject owner, MetaObject copied) {}

    private final MetaRoot root;
    private final Map<String, String> reached = new LinkedHashMap<>();
    private final List<Visit> seen = new ArrayList<>();

    private PromptPayloadCredentials(MetaRoot root) {
        this.root = root;
    }

    /**
     * The credentials {@code payload} reaches, in declaration order: each payload path that carries
     * one, mapped to the {@code Object.field} it is.
     */
    static Map<String, String> reachedBy(MetaObject payload, MetaRoot root) {
        PromptPayloadCredentials walk = new PromptPayloadCredentials(root);
        walk.walk(payload, null, "");
        return walk.reached;
    }

    /** Walk {@code owner}'s fields; {@code copied} is the object its members are copied from by name, or null. */
    private void walk(MetaObject owner, MetaObject copied, String prefix) {
        // Identity, not equals: MetaData.equals compares content.
        if (seen.stream().anyMatch(v -> v.owner == owner && v.copied == copied)) return;
        seen.add(new Visit(owner, copied));
        for (MetaField<?> field : fieldsOf(owner)) {
            String path = prefix + field.getShortName();
            List<FieldOn> sources = new ArrayList<>();
            sources.add(new FieldOn(owner, field, null));
            MetaField<?> from = copied == null ? null : fieldNamed(copied, field.getShortName());
            if (from != null) sources.add(new FieldOn(copied, from, null));
            addValueSources(sources);
            String credential = firstCredential(sources);
            if (credential != null) {
                reached.putIfAbsent(path, credential);
                continue;
            }
            MetaObject nested = heldObject(field);
            if (nested == null) continue;
            walk(nested, null, path + ".");
            for (FieldOn source : sources) {
                List<MetaObject> objects = new ArrayList<>(collectedObjects(source.field));
                objects.add(0, heldObject(source.field));
                for (MetaObject object : objects) {
                    if (object != null && object != nested) walk(nested, object, path + ".");
                }
            }
        }
    }

    private static String firstCredential(List<FieldOn> sources) {
        for (FieldOn source : sources) {
            String name = credentialName(source);
            if (name != null) return name;
        }
        return null;
    }

    /** {@code Object.field} when the field is a credential where it sits, else null. */
    private static String credentialName(FieldOn at) {
        String owner = at.owner.getShortName() + ".";
        // A flattened value object's members are columns of the owning row, so its mark covers them.
        if (at.embedding != null && CredentialFields.isCredential(at.embedding)) {
            return owner + at.embedding.getShortName();
        }
        boolean marked = MetaObject.SUBTYPE_VALUE.equals(at.owner.getSubType())
            ? isValueMemberCredential(at.field)
            : CredentialFields.isCredential(at.field);
        return marked ? owner + at.field.getShortName() : null;
    }

    /**
     * {@code view.password} on a value object's member only masks a form input
     * (WARN_CREDENTIAL_BY_VIEW says so); {@code @secret} marks it, and so does a credential it
     * extends from outside a value object.
     */
    private static boolean isValueMemberCredential(MetaField<?> field) {
        if (CredentialFields.isSecret(field)) return true;
        for (MetaField<?> at = field; at != null; at = at.getSuperData()) {
            MetaData parent = at.getParent();
            if ((parent == null || !MetaObject.SUBTYPE_VALUE.equals(parent.getSubType()))
                    && CredentialFields.isCredential(at)) return true;
        }
        return false;
    }

    /** Append every field the values of {@code sources} are copied from, however many origins away. */
    private static void addValueSources(List<FieldOn> sources) {
        // The list grows while it is walked; a field already in it is not added again, so a cycle ends.
        for (int i = 0; i < sources.size(); i++) {
            for (MetaOrigin origin : originsOf(sources.get(i).field)) {
                FieldOn source = copiedField(origin);
                if (source != null && sources.stream().noneMatch(source::isSameField)) sources.add(source);
            }
        }
    }

    /** The field an origin copies its value from, or null when it derives a new value. */
    private static FieldOn copiedField(MetaOrigin origin) {
        switch (origin.getSubType()) {
            case PassthroughOrigin.SUBTYPE_PASSTHROUGH:
                return fieldAt(origin, MetaOrigin.ATTR_FROM, origin.getFrom());
            case FirstOrigin.SUBTYPE_FIRST:
                return fieldAt(origin, MetaOrigin.ATTR_OF, origin.getOf());
            case AggregateOrigin.SUBTYPE_AGGREGATE:
                FieldOn source = fieldAt(origin, MetaOrigin.ATTR_OF, origin.getOf());
                String agg = origin.getAgg();
                if (MetaOrigin.AGG_MIN.equals(agg) || MetaOrigin.AGG_MAX.equals(agg)
                        || MetaOrigin.AGG_COLLECT.equals(agg)) return source;
                return MetaOrigin.AGG_SUM.equals(agg) && source != null
                    && CurrencyField.SUBTYPE_CURRENCY.equals(source.field.getSubType()) ? source : null;
            default:
                return null;
        }
    }

    /** The {@code Entity.field} an origin attribute names, or null when it does not resolve (the origin pass reports that). */
    private static FieldOn fieldAt(MetaOrigin origin, String attrName, String ref) {
        MetaObject owner = ref == null ? null : References.refTarget(origin, attrName);
        if (owner == null) return null;
        String tail = References.splitChildTail(ref).tail();
        if (tail.isEmpty()) return null;
        String path = tail.substring(1);
        MetaField<?> field = fieldNamed(owner, path);
        if (field != null) return new FieldOn(owner, field, null);
        FlattenedMember flattened = FlattenedMember.resolve(owner, path);
        return flattened == null ? null : new FieldOn(owner, flattened.member(), flattened.embedding());
    }

    /** The entity whose rows a whole-object {@code collect} (no {@code @of}) copies into the field's value object. */
    private List<MetaObject> collectedObjects(MetaField<?> field) {
        List<MetaObject> out = new ArrayList<>();
        for (MetaOrigin origin : originsOf(field)) {
            if (!AggregateOrigin.SUBTYPE_AGGREGATE.equals(origin.getSubType())
                    || !MetaOrigin.AGG_COLLECT.equals(origin.getAgg()) || origin.getOf() != null) continue;
            MetaObject rows = ValidationPhase.originFilterEntity(origin, root);
            if (rows != null) out.add(rows);
        }
        return out;
    }

    /** The object a {@code field.object} / {@code field.map} holds. */
    private static MetaObject heldObject(MetaField<?> field) {
        return field instanceof ObjectField || field instanceof MapField
            ? References.refTarget(field, MetaField.ATTR_OBJECT_REF) : null;
    }

    // ADR-0039: resolving throughout. A payload field that extends a derived field takes its origin.
    private static List<MetaOrigin> originsOf(MetaField<?> field) {
        return field.getChildren(MetaOrigin.class, true);
    }

    private static List<MetaField<?>> fieldsOf(MetaObject object) {
        List<MetaField<?>> out = new ArrayList<>();
        for (MetaData child : object.getChildren(MetaData.class, true)) {
            if (child instanceof MetaField<?> field) out.add(field);
        }
        return out;
    }

    private static MetaField<?> fieldNamed(MetaObject object, String name) {
        for (MetaField<?> field : fieldsOf(object)) {
            if (name.equals(field.getShortName())) return field;
        }
        return null;
    }
}
