package com.metaobjects.generator.spring;

import com.metaobjects.MetaRoot;
import com.metaobjects.generator.util.RestSurfaceGate;
import com.metaobjects.identity.ReferenceIdentity;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.References;
import com.metaobjects.object.MetaObject;
import com.metaobjects.relationship.M2MFields;
import com.metaobjects.relationship.MetaRelationship;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.ArrayList;
import java.util.List;

/**
 * FR-018 M:N codegen support — resolves the many-to-many relationships declared
 * on an entity into the data the Spring generators need to emit navigation
 * (controller traversal endpoint + repository finder).
 *
 * <p>A M:N relationship is a {@code relationship.*} child with
 * {@code @cardinality: "many"} that declares {@code @through} (the junction
 * entity). The junction FK columns are NOT restated on the relationship — they
 * are DERIVED from the junction entity's two {@code identity.reference}
 * children via the cross-port SSOT {@link M2MFields#derive}. This helper is the
 * codegen-side mirror of the OMDB runtime {@code M2MResolver}: it surfaces the
 * same derived {@code (sourceField, targetField, symmetric)} so the emitted
 * route + repository finder traverse the junction with identical semantics to
 * the runtime resolver and the cross-port REST contract.</p>
 *
 * <p>The cross-port REST contract (see
 * {@code fixtures/api-contract-conformance/m2m/README.md}):</p>
 * <pre>
 *   GET {prefix}/&lt;source-plural&gt;/:id/&lt;relationName&gt;  -&gt;  the related target rows
 * </pre>
 * The source URL segment is the source entity name pluralized
 * ({@code Person} → {@code persons}); the relation segment is the relationship
 * {@code name}; related-row order is not contractual.
 */
public final class SpringM2mSupport {

    private static final Logger LOG = LoggerFactory.getLogger(SpringM2mSupport.class);

    private SpringM2mSupport() { /* no instances */ }

    /**
     * One resolved M:N navigation on a source entity.
     *
     * @param relationName     the relationship {@code name} (the URL relation segment + finder stem)
     * @param targetShortName  the target entity short name (e.g. {@code Tag})
     * @param targetDtoType    the target DTO type name, package-qualified when the
     *                         target lives in a different package than the source
     * @param junctionShortName the junction (through) entity short name (e.g. {@code PostTag})
     * @param sourceField      the junction FK field holding the source key (derived)
     * @param targetField      the junction FK field holding the target key (derived)
     * @param symmetric        {@code true} for an undirected self-join (union-on-read)
     * @param targetDiscriminatorValue the target's OWN {@code @discriminatorValue} when
     *        {@code @objectRef} resolves to a concrete TPH subtype (FW-8 follow-up; mirrors
     *        the TS reference's {@code targetDiscriminator} and the Python port's
     *        {@code target_discriminator}), {@code null} for the overwhelming common case
     *        (a vanilla, non-TPH target). The target's rows physically live in its
     *        discriminator base's shared table, so a non-null value here is threaded by the
     *        repository/controller generators as an extra build-time-literal
     *        {@code targetSubtype} finder argument — Java's repository interface is
     *        consumer-implemented and cannot itself AND a discriminator into a join it does
     *        not write, so widening the seam (rather than enforcing in generated code, as
     *        the SOURCE-side gate does) is the only remedy available to this port.
     */
    public record M2mNav(
        String relationName,
        String targetShortName,
        String targetDtoType,
        String junctionShortName,
        String sourceField,
        String targetField,
        boolean symmetric,
        String targetDiscriminatorValue) {}

    /**
     * Resolve every M:N relationship declared on {@code entity}. Returns an empty
     * list when the entity declares none, or when the entity (or its TPH storage
     * base) has a composite primary key (a single path id cannot name the source
     * record). Each entry's junction FK fields are derived from the junction's
     * {@code identity.reference} children.
     *
     * @param entity the source entity
     * @param loader the loader (for the model root, to find junction + target entities)
     * @return the resolved M:N navigations, in declaration order
     */
    public static List<M2mNav> resolve(MetaObject entity, MetaDataLoader loader) {
        MetaObject storage = tphStorageObject(entity);
        if (RestSurfaceGate.hasCompositeKey(storage)) {
            return List.of();
        }
        MetaRoot root = loader.getRoot();
        String sourcePkg = SpringNaming.splitFqn(entity.getName())[0];
        List<M2mNav> out = new ArrayList<>();
        for (MetaRelationship rel : entity.getRelationships()) {
            if (!MetaRelationship.CARDINALITY_MANY.equals(rel.getCardinality())) continue;
            String through = rel.getThrough();
            if (through == null || through.isEmpty()) continue;

            M2MFields.M2MReferences refs = M2MFields.deriveReferences(rel, entity, root);

            MetaObject target = References.refTarget(rel, MetaRelationship.ATTR_OBJECT_REF);
            MetaObject junction = References.refTarget(rel, MetaRelationship.ATTR_THROUGH);
            if (target == null || junction == null) continue;
            try {
                ReferenceIdentity.compositeKeyPairs(junction, refs.source());
                ReferenceIdentity.compositeKeyPairs(junction, refs.target());
            } catch (IllegalArgumentException e) {
                LOG.warn("M:N relationship \"{}.{}\" gets no traversal route: {}",
                    entity.getShortName(), rel.getShortName(), e.getMessage());
                continue;
            }

            String[] targetSplit = SpringNaming.splitFqn(target.getName());
            String targetPkg = targetSplit[0];
            String targetShort = targetSplit[1];
            // Qualify the DTO type only when the target lives in a different package
            // than the source controller/repository (avoids an unqualified cross-package
            // reference that would not compile).
            String targetDto = targetPkg.equals(sourcePkg) || targetPkg.isEmpty()
                ? targetShort + "Dto"
                : targetPkg + "." + targetShort + "Dto";

            String junctionShort = SpringNaming.splitFqn(junction.getName())[1];

            // FW-8 follow-up: the target's rows live in its discriminator base's shared
            // table when @objectRef resolves to a concrete TPH subtype. @discriminatorValue
            // is a declaration-layer TPH marker that is never inherited (ADR-0039) — reading
            // it own-only here is the SANCTIONED case: it is the TARGET SUBTYPE's OWN value,
            // exactly mirroring TphPlan's own-only reads and the Python reference's
            // `target.attr(OBJECT_ATTR_DISCRIMINATOR_VALUE)`.
            String targetDiscriminatorValue = TphPlan.isTphSubtype(target)
                ? target.getMetaAttr(MetaObject.ATTR_DISCRIMINATOR_VALUE, false).getValueAsString()
                : null;

            out.add(new M2mNav(
                rel.getShortName(),
                targetShort,
                targetDto,
                junctionShort,
                refs.source().getFields().get(0),
                refs.target().getFields().get(0),
                rel.isSymmetric(),
                targetDiscriminatorValue));
        }
        return out;
    }

    private static MetaObject tphStorageObject(MetaObject entity) {
        if (TphPlan.isTphSubtype(entity)) {
            for (MetaObject cur = entity.getSuperObject(); cur != null; cur = cur.getSuperObject()) {
                if (cur.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false)) return cur;
            }
        }
        return entity;
    }
}
