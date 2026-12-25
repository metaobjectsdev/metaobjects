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
                String sent = sentMember(obj, field, obj.getShortName(), whole, seen);
                if (sent != null) {
                    throw new GeneratorException(subject + " would send the @secret member " + sent + ": an object "
                        + "inside an answer, or a value object, is sent whole. Move the secret to the entity, as a "
                        + "field of its own, where the generated routes leave it out.");
                }
            }
        }
    }

    /**
     * Whether a stored row of {@code entity} holds a secret: a credential field, or a {@code @secret}
     * member at any depth inside an object it stores. A database error's text can quote the whole row.
     */
    public static boolean storedIn(MetaObject entity) {
        for (MetaField<?> field : entity.getMetaFields()) {
            if (CredentialFields.isCredential(field)) return true;
            if (sentMember(entity, field, entity.getShortName(), false, new HashSet<>()) != null) return true;
        }
        return false;
    }

    /** The first {@code @secret} member sent whole with {@code field}, as {@code "m" of "Obj" (path)}, or null. */
    private static String sentMember(MetaObject owner, MetaField<?> field, String path,
                                     boolean whole, Set<String> seen) {
        String at = path + "." + field.getName();
        if (whole && CredentialFields.isSecret(field)) {
            return "\"" + field.getName() + "\" of \"" + owner.getShortName() + "\" (" + at + ")";
        }
        if (!(field instanceof ObjectField) && !(field instanceof MapField)) return null;
        MetaObject target = References.refTarget(field, ObjectField.ATTR_OBJECTREF);
        if (target == null || !seen.add(target.getName())) return null;
        for (MetaField<?> member : target.getMetaFields()) {
            String sent = sentMember(target, member, at, true, seen);
            if (sent != null) return sent;
        }
        return null;
    }
}
