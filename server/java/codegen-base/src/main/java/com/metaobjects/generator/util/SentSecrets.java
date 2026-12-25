package com.metaobjects.generator.util;

import com.metaobjects.field.CredentialFields;
import com.metaobjects.field.MapField;
import com.metaobjects.field.MetaField;
import com.metaobjects.field.ObjectField;
import com.metaobjects.generator.GeneratorException;
import com.metaobjects.loader.References;
import com.metaobjects.object.MetaObject;

import java.util.Collection;
import java.util.HashSet;
import java.util.Set;
import java.util.function.Predicate;

/**
 * What a generated answer leaves out, and the answers no Java or Kotlin generator may write: the
 * JVM twin of the {@code @secret} half of TypeScript's {@code api-surface.ts}.
 *
 * <p>A route strips the credential fields of the ROW it sends. An object inside that row, and an
 * operation's {@code object.value} answer, is sent whole, so a {@code @secret} member there, at any
 * depth, in a list or a map, would be sent. Only a generator that sends the object asks: the model
 * loads, and every generator that sends nothing still runs.</p>
 *
 * <p>ADR-0039: every read here resolves, so an inherited mark counts.</p>
 */
public final class SentSecrets {

    private SentSecrets() {}

    /**
     * Refuse an answer that would carry a {@code @secret} member the route sends.
     *
     * @param subject  who answers: {@code "Account"}, {@code "Team.accounts"} or {@code operation "getGrant"}
     * @param objects  the objects whose rows the answer carries (a TPH base's subtypes included)
     * @param stripped the row fields the route leaves out
     * @param carried  whether the port's row type carries a field at all
     */
    public static void refuse(String subject, Collection<? extends MetaObject> objects,
                              Collection<String> stripped, Predicate<MetaField<?>> carried) {
        for (MetaObject obj : objects) {
            boolean whole = MetaObject.SUBTYPE_VALUE.equals(obj.getSubType());
            // A row is not marked seen: the same entity held inside it is sent whole, so it is still judged.
            Set<String> seen = new HashSet<>();
            if (whole) seen.add(obj.getName());
            for (MetaField<?> field : obj.getMetaFields()) {
                if (!whole && (stripped.contains(field.getName()) || !carried.test(field))) continue;
                refuseMember(subject, obj, field, obj.getShortName(), whole, seen);
            }
        }
    }

    private static void refuseMember(String subject, MetaObject owner, MetaField<?> field, String path,
                                     boolean whole, Set<String> seen) {
        String at = path + "." + field.getName();
        if (whole && CredentialFields.isSecret(field)) {
            throw new GeneratorException(subject + " would send the @secret member \"" + field.getName() + "\" of \""
                + owner.getShortName() + "\" (" + at + "): an object inside an answer, or a value object, is sent "
                + "whole. Move the secret to the entity, as a field of its own, where the generated routes leave it out.");
        }
        if (!(field instanceof ObjectField) && !(field instanceof MapField)) return;
        MetaObject target = References.refTarget(field, ObjectField.ATTR_OBJECTREF);
        if (target == null || !seen.add(target.getName())) return;
        for (MetaField<?> member : target.getMetaFields()) refuseMember(subject, target, member, at, true, seen);
    }
}
