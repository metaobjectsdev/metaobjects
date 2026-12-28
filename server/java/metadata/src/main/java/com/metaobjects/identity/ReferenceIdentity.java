package com.metaobjects.identity;

import com.metaobjects.MetaData;
import com.metaobjects.attr.BooleanAttribute;
import com.metaobjects.attr.MetaAttribute;
import com.metaobjects.attr.StringAttribute;
import com.metaobjects.loader.References;
import com.metaobjects.object.MetaObject;
import com.metaobjects.registry.MetaDataRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Reference identity — declares that this entity has fields whose value(s)
 * identify an instance of another entity.
 *
 * Paradigm-neutral: maps to SQL foreign key, document linked reference,
 * graph edge target, or OO pointer/reference. The metamodel itself does
 * not commit to a backend implementation.
 *
 * Attributes:
 * - {@code @fields} — column(s) on THIS entity that hold the reference value(s).
 * - {@code @references} — target entity. Bare name (e.g. "Program") resolves to
 *   the target's primary identity. Dotted forms ("Program.id" or
 *   "Program.fieldA,fieldB") target an explicit field set on that entity.
 * - {@code @enforce} — optional boolean (default true). When true the backend
 *   physically enforces the reference (SQL FK constraint, document validation
 *   rule, graph edge guarantee). Set false for navigation/typing/codegen-only
 *   references that may dangle at the backend level.
 *
 * Parallel to TypeScript's {@code MetaReferenceIdentity} in
 * {@code @metaobjectsdev/metadata}.
 */
public class ReferenceIdentity extends MetaIdentity {

    private static final Logger log = LoggerFactory.getLogger(ReferenceIdentity.class);

    /**
     * Create a reference identity with the specified name.
     * The subType is automatically set to "reference".
     */
    public ReferenceIdentity(String name) {
        super(SUBTYPE_REFERENCE, name);
    }

    /**
     * Register ReferenceIdentity type with the MetaDataRegistry.
     * Called by IdentityTypesMetaDataProvider during service discovery.
     */
    public static void registerTypes(MetaDataRegistry registry) {
        registry.registerType(ReferenceIdentity.class, def -> {
            def.type(TYPE_IDENTITY).subType(SUBTYPE_REFERENCE)
               .description("Reference identity — fields on this entity that identify an instance of another entity")
               .inheritsFrom(MetaData.TYPE_METADATA, MetaData.SUBTYPE_BASE);

            // @fields + @references are REQUIRED on identity.reference (cross-port canonical).
            def.requiredAttributeWithConstraints(ATTR_FIELDS).ofType(StringAttribute.SUBTYPE_STRING).asArray();
            def.requiredAttributeWithConstraints(ATTR_REFERENCES).ofType(StringAttribute.SUBTYPE_STRING).asSingle();
            // @references's reference facet (fieldPath, ERR_INVALID_REFERENCE) is declared in
            // spec/metamodel/identity.json and applied by the spec reader.
            def.optionalAttributeWithConstraints(ATTR_ENFORCE).ofType(BooleanAttribute.SUBTYPE_BOOLEAN).asSingle();
            // RDB-physical FK constraint-name override contributed by the db provider
            // (db.json extends identity.reference). Description sourced from the embedded
            // spec/metamodel/db.json by applySpecDescriptions.
            def.optionalAttributeWithConstraints(ATTR_CONSTRAINT_NAME).ofType(StringAttribute.SUBTYPE_STRING).asSingle();

            // ADR-0047 — @onDelete / @onUpdate: referential actions declared directly on
            // the FK-defining reference (the explicit per-FK override; precedence over a
            // correlated relationship's action / subtype default). RDB-physical, contributed
            // by the db provider (db.json extends identity.reference); descriptions +
            // allowedValues sourced from spec/metamodel/db.json by applySpecDescriptions.
            // Value-set enforcement (ERR_BAD_ATTR_VALUE) is ValidationPhase's generic
            // closed-set pass over those allowedValues. (These were removed in SP-G Unit 6a to match the
            // then-canonical; ADR-0047 registers them cross-port.)
            def.optionalAttributeWithConstraints(ATTR_ON_DELETE).ofType(StringAttribute.SUBTYPE_STRING).asSingle();
            def.optionalAttributeWithConstraints(ATTR_ON_UPDATE).ofType(StringAttribute.SUBTYPE_STRING).asSingle();

            // ACCEPTS ANY ATTRIBUTES (for extensibility from service providers)
            // ADR-0051: NO any-attr wildcard. An undeclared attribute is ERR_UNKNOWN_ATTR in
            // every port; extension is REGISTRATION -- a downstream provider declares its
            // attrs. A wildcard would also swallow a TYPO'd core attr, silently.
        });
    }

    /**
     * Raw {@code @references} attr value, unparsed. Null when the attr is absent.
     */
    public String getReferencesRaw() {
        return hasMetaAttr(ATTR_REFERENCES) ?
               getMetaAttr(ATTR_REFERENCES).getValueAsString() : null;
    }

    /**
     * Target entity name — the segment before the first dot in {@code @references},
     * or the whole value when bare. Null if the attr is absent.
     */
    public String getTargetEntity() {
        String raw = getReferencesRaw();
        if (raw == null) return null;
        int dot = raw.indexOf('.');
        return dot == -1 ? raw : raw.substring(0, dot);
    }

    /**
     * Target field names parsed from the dotted form. Empty list when {@code @references}
     * is bare (meaning "use the target entity's primary identity"). Multi-element when
     * the dotted form lists comma-separated fields (compound FK).
     */
    public List<String> getTargetFields() {
        String raw = getReferencesRaw();
        if (raw == null) return Collections.emptyList();
        int dot = raw.indexOf('.');
        if (dot == -1) return Collections.emptyList();
        String suffix = raw.substring(dot + 1);
        List<String> out = new ArrayList<>();
        for (String part : suffix.split(",")) {
            String trimmed = part.trim();
            if (!trimmed.isEmpty()) out.add(trimmed);
        }
        return out;
    }

    /** One column of a reference: the field on the holder, and the field of the referenced object it holds. */
    public record KeyPair(String field, String targetField) {}

    /**
     * Every {@code @fields} entry paired by position with the field it holds — the explicit
     * {@code @references: "Entity.a,b"} fields, else the referenced entity's primary identity.
     * Null when the two sides differ in number or are empty.
     */
    public List<KeyPair> getKeyPairs() {
        List<String> fields = getFields();
        List<String> key = getTargetFields();
        if (key.isEmpty()) {
            MetaObject bound = References.refTarget(this, ATTR_REFERENCES);
            PrimaryIdentity pk = bound != null ? bound.getPrimaryIdentity() : null;
            key = pk != null ? pk.getFields() : Collections.emptyList();
        }
        if (fields.isEmpty() || fields.size() != key.size()) return null;
        List<KeyPair> pairs = new ArrayList<>(fields.size());
        for (int i = 0; i < fields.size(); i++) {
            pairs.add(new KeyPair(fields.get(i), key.get(i)));
        }
        return Collections.unmodifiableList(pairs);
    }

    /**
     * Every column pair of a reference over more than one column, or null for a one-column reference.
     * Throws {@link IllegalArgumentException} when the two sides differ in number.
     */
    public static List<KeyPair> compositeKeyPairs(MetaObject holder, ReferenceIdentity ref) {
        List<String> fields = ref.getFields();
        if (fields.size() < 2) return null;
        List<KeyPair> pairs = ref.getKeyPairs();
        if (pairs == null) {
            throw new IllegalArgumentException(
                "identity.reference \"" + ref.getShortName() + "\" on \"" + holder.getShortName()
                    + "\" has " + fields.size() + " @fields (" + String.join(", ", fields)
                    + "), which do not match the key of \"" + ref.getReferencesRaw()
                    + "\" one for one. Name the referenced fields: @references: \"<Entity>.<field>,<field>\".");
        }
        return pairs;
    }

    /**
     * Whether the reference is physically enforced by the backend.
     * Default true (hard FK constraint emitted). Explicit {@code @enforce: false}
     * marks the reference as logical-only — codegen skips physical constraints.
     *
     * The attr is registered as {@link BooleanAttribute#SUBTYPE_BOOLEAN}; the loader
     * coerces values to a {@link Boolean} so the attr's raw value is either {@code null}
     * (absent) or a {@link Boolean}. Default-true semantics: absent → true; only
     * explicit {@code Boolean.TRUE} keeps the reference enforced.
     */
    public boolean isEnforced() {
        if (!hasMetaAttr(ATTR_ENFORCE)) return true;
        return Boolean.TRUE.equals(getMetaAttr(ATTR_ENFORCE).getValue());
    }

    /**
     * Raw {@code @onDelete} attr value — the explicit per-FK referential-action
     * override declared directly on the FK-defining reference (ADR-0047). Null when
     * absent. Consumers apply the cross-port precedence: this value → a correlated
     * relationship's {@code @onDelete} (declared on either side of the FK) → the
     * relationship's subtype default. Default-derivation lives in consumer code
     * (the TS migrate engine is the reference resolver).
     */
    public String getOnDeleteRaw() {
        return hasMetaAttr(ATTR_ON_DELETE) ?
               getMetaAttr(ATTR_ON_DELETE).getValueAsString() : null;
    }

    /**
     * Raw {@code @onUpdate} attr value — the explicit per-FK referential-action
     * override declared directly on the FK-defining reference (ADR-0047). Null when
     * absent. Same precedence contract as {@link #getOnDeleteRaw()}.
     */
    public String getOnUpdateRaw() {
        return hasMetaAttr(ATTR_ON_UPDATE) ?
               getMetaAttr(ATTR_ON_UPDATE).getValueAsString() : null;
    }

    @Override
    public String toString() {
        return String.format("%s[%s:%s]{%s -> %s}%s",
            getClass().getSimpleName(),
            getType(),
            getSubType(),
            getName(),
            getReferencesRaw(),
            isEnforced() ? "" : " [SOFT]");
    }
}
