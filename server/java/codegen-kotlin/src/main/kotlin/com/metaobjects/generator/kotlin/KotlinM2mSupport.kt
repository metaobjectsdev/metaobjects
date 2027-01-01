package com.metaobjects.generator.kotlin

import com.metaobjects.generator.util.CrudPermissions
import com.metaobjects.identity.ReferenceIdentity
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.`object`.MetaObject
import com.metaobjects.relationship.M2MFields
import com.metaobjects.relationship.MetaRelationship
import org.slf4j.LoggerFactory

/**
 * FR-018 Unit 13 M:N codegen support — resolves the many-to-many relationships
 * declared on an entity into the data the Kotlin generators need to emit
 * navigation (the Exposed junction-join query helper + the controller traversal
 * endpoint).
 *
 * A M:N relationship is a `relationship.*` child with `@cardinality: "many"` that
 * declares `@through` (the junction entity). The junction FK columns are NOT
 * restated on the relationship — they are DERIVED from the junction entity's two
 * `identity.reference` children via the cross-port SSOT [M2MFields.derive]. This
 * helper is the Kotlin mirror of the Java codegen-spring `SpringM2mSupport`: it
 * surfaces the same derived `(sourceField, targetField, symmetric)` so the emitted
 * Exposed join + controller route traverse the junction with identical semantics
 * to the runtime resolver and the cross-port REST contract.
 *
 * Cross-port REST contract (see `fixtures/api-contract-conformance/m2m/README.md`):
 * ```
 *   GET {prefix}/<source-plural>/:id/<relationName>  ->  the related target rows
 * ```
 * The source URL segment is the source entity name pluralized
 * ([com.metaobjects.object.MetaObject.getShortName] → lowercase + "s", e.g.
 * `Person` → `persons`); the relation segment is the relationship `name`;
 * related-row order is not contractual.
 */
object KotlinM2mSupport {

    private val LOG = LoggerFactory.getLogger(KotlinM2mSupport::class.java)

    /**
     * FW-3 — the target of an M:N is a TPH subtype: its rows live in the discriminator base's
     * shared table, so a stage-2 select against that table must be narrowed back to just this
     * subtype's rows, or a sibling subtype's row (e.g. a Coupon reached through `Auth`'s shared
     * table) comes back tagged as this one.
     *
     * @property column   the discriminator field's physical column name (on the STORAGE object)
     * @property valueExpr the ready-to-splice Kotlin expression for the subtype's discriminator
     *                     value (e.g. `"AuthType.Bridge"` when the discriminator is a materialized
     *                     enum) — computed once here so neither call site (the Exposed join query
     *                     nor the controller) needs to re-resolve the enum type itself.
     */
    data class TargetDiscriminator(val column: String, val valueExpr: String)

    /**
     * One resolved M:N navigation on a source entity.
     *
     * @property relationName     the relationship `name` (URL relation segment + helper stem)
     * @property targetShortName  the target's short name — the DECLARED target's own name (e.g.
     *                            `BridgeAuth`) is preserved here for diagnostics/naming even when
     *                            [targetTableObj] is redirected to the storage object
     * @property targetTableObj   the STORAGE object's Exposed `Table` object name (e.g. `TagTable`,
     *                            or `AuthTable` when the declared target is the `BridgeAuth` TPH
     *                            subtype — see [KotlinTphPlan.storageObjectOf])
     * @property junctionTableObj the junction (through) Exposed `Table` object name (e.g. `PostTagTable`)
     * @property junctionShortName the junction (through) entity short name (e.g. `PostTag`)
     * @property sourceField      the junction FK field holding the source key (derived)
     * @property targetField      the junction FK field holding the target key (derived)
     * @property targetPkField    the STORAGE object's single primary-key field name
     * @property targetPackage    the STORAGE object's Kotlin package (for cross-package data-class qualification)
     * @property targetType       the Kotlin data-class type name rows are mapped into — the STORAGE
     *                            object's short name (e.g. `Auth`, the union type, when the declared
     *                            target is a TPH subtype; otherwise same as [targetShortName])
     * @property targetScalarFields the STORAGE object's scalar (non-object) field names, in
     *                            declaration order (the union's full column set when redirected —
     *                            exactly what `rowTo<Base>` maps, so the mapping here matches)
     * @property targetDiscriminator non-null when the declared target is a TPH subtype: the
     *                            column + value the stage-2 select must additionally filter on
     * @property symmetric        `true` for an undirected self-join (union-on-read)
     */
    data class M2mNav(
        val relationName: String,
        val targetShortName: String,
        val targetTableObj: String,
        val junctionTableObj: String,
        val junctionShortName: String,
        val sourceField: String,
        val targetField: String,
        val targetPkField: String,
        val targetPackage: String,
        val targetType: String,
        val targetScalarFields: List<String>,
        val targetDiscriminator: TargetDiscriminator?,
        val symmetric: Boolean,
        val junctionPackage: String = "",
        /** #484: target fields that are credentials, never returned (their keys are omitted from the serialized row). */
        val targetCredentialFields: Set<String> = emptySet(),
        /** The object that turns a target row into the JSON type of its own subtype; null for most targets. */
        val targetWireObj: String? = null,
        /** ADR-0066 Amendment 1: derived permission asked by traversal routes (`<targetPkg>.<Target>.list`). */
        val targetListPermission: String = "",
        /** The object the query helper extends when it is not `<Source>Table`: an extended object's own view. */
        val sourceObj: String? = null,
        /** Every column pair of a composite source/target reference; null for a one-column key. */
        val sourceKeyPairs: List<ReferenceIdentity.KeyPair>? = null,
        val targetKeyPairs: List<ReferenceIdentity.KeyPair>? = null,
    )

    /**
     * The import lines a file in [sourcePkg] needs to name what each of [navs] reaches in ANOTHER
     * package: the target's Exposed table (and the junction's, with [junction]) and, with
     * [dataClass], the target data class when it is root-level (a packaged target is qualified
     * inline). A root-level name is imported explicitly so it wins over a same-named declaration
     * in [sourcePkg].
     */
    fun importLines(navs: Collection<M2mNav>, sourcePkg: String, junction: Boolean, dataClass: Boolean): Set<String> {
        val out = sortedSetOf<String>()
        fun add(pkg: String, name: String) {
            if (pkg == sourcePkg) return
            out.add(if (pkg.isEmpty()) name else "$pkg.$name")
        }
        for (nav in navs) {
            add(nav.targetPackage, nav.targetTableObj)
            if (junction) add(nav.junctionPackage, nav.junctionTableObj)
            if (dataClass && nav.targetPackage.isEmpty()) add(nav.targetPackage, nav.targetType)
            if (dataClass && nav.targetPackage.isEmpty() && nav.targetWireObj != null) add(nav.targetPackage, nav.targetWireObj)
        }
        return out
    }

    /**
     * Resolve every M:N relationship declared on [entity]. Returns an empty list
     * when the entity declares none. Each entry's junction FK fields are derived
     * from the junction's `identity.reference` children.
     *
     * @param entity the source entity
     * @param loader the loader (for the model root, to find junction + target entities)
     * @return the resolved M:N navigations, in declaration order
     */
    fun resolve(entity: MetaObject, loader: MetaDataLoader, provided: Fr019SharedEnum.ProvidedEnumConfig): List<M2mNav> {
        val root = loader.root
        val out = ArrayList<M2mNav>()
        val sourceStorage = KotlinTphPlan.storageObjectOf(entity)
        val sourcePkFields = sourceStorage.getIdentities(true).firstOrNull { it.isPrimary }?.let { KotlinGenUtil.keyFields(sourceStorage, it) } ?: emptyList()
        val extendedView = KotlinTphPlan.extendedTableOwner(entity)?.let { KotlinNaming.viewObjectName(PackageMapping.splitFqn(entity.name).second) }
        for (rel in entity.relationships) {
            if (rel.cardinality != MetaRelationship.CARDINALITY_MANY) continue
            val through = rel.through
            if (through.isNullOrEmpty()) continue

            if (sourcePkFields.size > 1) {
                LOG.warn("M:N relationship \"{}.{}\" gets no single-id traversal route or query helper: \"{}\" has a composite primary key ({}), so a single id cannot name the source record.", entity.shortName, rel.shortName ?: rel.name, entity.shortName, sourcePkFields.joinToString(", "))
                continue
            }

            val refs = M2MFields.deriveReferences(rel, entity, root)
            val declaredTarget = com.metaobjects.loader.References.refTarget(rel, MetaRelationship.ATTR_OBJECT_REF) ?: continue
            val junction = com.metaobjects.loader.References.refTarget(rel, MetaRelationship.ATTR_THROUGH) ?: continue
            val sourceKeyPairs: List<ReferenceIdentity.KeyPair>?
            val targetKeyPairs: List<ReferenceIdentity.KeyPair>?
            try {
                sourceKeyPairs = ReferenceIdentity.compositeKeyPairs(junction, refs.source)
                targetKeyPairs = ReferenceIdentity.compositeKeyPairs(junction, refs.target)
            } catch (e: IllegalArgumentException) {
                LOG.warn("M:N relationship \"{}.{}\" gets no traversal route: {}", entity.shortName, rel.shortName ?: rel.name, e.message)
                continue
            }

            // FW-3: a TPH subtype (e.g. `BridgeAuth`) has no Exposed Table object and no data
            // class of its own — its rows live in, and are shaped like, the discriminator base's
            // (`AuthTable` / `Auth`). Redirect the target's PHYSICAL identity to that storage
            // object; `targetShortName` above keeps naming the DECLARED target for diagnostics.
            val target = KotlinTphPlan.storageObjectOf(declaredTarget)
            val wireObj = KotlinTphPlan.wireObjectName(target, loader)
            val junctionShort = PackageMapping.splitFqn(junction.name).second
            val (junctionPkg, junctionTable) = KotlinNaming.writeTableObject(junction)
            val (targetPkg, targetShort) = PackageMapping.splitFqn(target.name)
            val declaredShort = PackageMapping.splitFqn(declaredTarget.name).second
            // The STORAGE object's full column set — base + folded subtype columns when it is a
            // TPH base (empty fold for a plain entity) — because that is what a row selected from
            // its table actually carries, and what `rowTo<Base>` maps it into elsewhere.
            val targetScalars = (target.metaFields + KotlinTphPlan.collectSubtypeFields(target, loader))
                .filterNot { it is com.metaobjects.field.ObjectField || it is com.metaobjects.field.MapField }
                .map { it.name }
                .distinct()

            // `target !== declaredTarget` means the declared target's rows live in ANOTHER
            // object's table (KotlinTphPlan.storageObjectOf above). An extended object has every row
            // of its base's table and no `@discriminatorValue`, so it narrows nothing. A TPH target
            // is a CONCRETE subtype, or an ABSTRACT mid-level `@objectRef`
            // with no own `@discriminatorValue`. The two are different shapes, not the same
            // failure: an abstract mid-level legitimately has no single discriminator value —
            // it is never instantiated, and rows of every concrete subtype beneath it are valid
            // targets — so the loader accepts that model and traversal stays intentionally
            // unfiltered (docs/features/abstracts-and-inheritance.md). A CONCRETE subtype (one
            // that DOES declare its own `@discriminatorValue`) whose narrowing nevertheless can't
            // be derived is a genuine defect — that case fails loud with M2MDerivationException,
            // matching this port's (and the Java/Python ports') stance on an underivable M:N.
            val declaredDiscValue = KotlinTphPlan.discriminatorValueOf(declaredTarget)
            val targetDiscriminator = if (target !== declaredTarget && declaredDiscValue != null) {
                val relLabel = "${entity.shortName}.${rel.shortName ?: rel.name}"
                val discField = KotlinTphPlan.discriminatorFieldOf(target)
                    ?: throw M2MFields.M2MDerivationException(
                        "M:N relationship \"$relLabel\": target \"${declaredTarget.name}\" is a TPH " +
                            "subtype folded into storage object \"${target.name}\", but no " +
                            "@discriminator field could be resolved on it — target narrowing cannot " +
                            "be derived."
                    )
                val discValue = declaredDiscValue
                val discMetaField = target.metaFields.firstOrNull { it.name == discField }
                    ?: throw M2MFields.M2MDerivationException(
                        "M:N relationship \"$relLabel\": discriminator field \"$discField\" does not " +
                            "resolve to a field on storage object \"${target.name}\" — target narrowing " +
                            "cannot be derived."
                    )
                val enumSimple = KotlinTypeMapper.enumTypeName(discMetaField, target, provided)?.simpleName
                    ?: throw M2MFields.M2MDerivationException(
                        "M:N relationship \"$relLabel\": discriminator field \"$discField\" on " +
                            "\"${target.name}\" is not a materialized enum — target narrowing cannot " +
                            "be derived."
                    )
                TargetDiscriminator(discField, "$enumSimple.$discValue")
            } else null

            out.add(
                M2mNav(
                    relationName = rel.shortName ?: rel.name,
                    targetShortName = declaredShort,
                    targetTableObj = targetShort + "Table",
                    junctionTableObj = junctionTable,
                    junctionShortName = junctionShort,
                    sourceField = refs.source.fields[0],
                    targetField = refs.target.fields[0],
                    targetPkField = KotlinGenUtil.primaryKeyField(target),
                    targetPackage = targetPkg,
                    targetType = targetShort,
                    targetScalarFields = targetScalars,
                    targetDiscriminator = targetDiscriminator,
                    symmetric = rel.isSymmetric,
                    junctionPackage = junctionPkg,
                    // The JSON type of a subtype has no credential to remove.
                    targetCredentialFields = if (wireObj != null) emptySet() else
                        (target.metaFields + KotlinTphPlan.everySubtypeField(target, loader))
                            .filter { KotlinGenUtil.isCredentialField(it) }.map { it.name }.toSet(),
                    targetWireObj = wireObj,
                    targetListPermission = CrudPermissions.permission(declaredTarget, CrudPermissions.VERB_LIST),
                    sourceObj = extendedView,
                    sourceKeyPairs = sourceKeyPairs,
                    targetKeyPairs = targetKeyPairs,
                )
            )
        }
        return out
    }

    /**
     * A resolved [M2mNav] paired with the Exposed query-helper function name it must be
     * emitted/called under — see [tphQueryFnNames]. [defaultQueryFnName] in the common case
     * (no TPH shadow); disambiguated when one is present.
     */
    data class NamedM2mNav(val nav: M2mNav, val queryFnName: String)

    /** The DEFAULT Exposed query-helper function name for a relation name: `<name>Query`. */
    fun defaultQueryFnName(relationName: String): String = "${relationName}Query"

    /**
     * FW-8 follow-up — TPH-group-wide M:N query-helper NAME assignment, keyed by the resolved
     * [M2mNav] VALUE (structural/data-class equality) so [KotlinRelationsGenerator] (which
     * computes this once per discriminator base, to decide both WHICH distinct navs need a
     * helper and what to NAME each) and [KotlinSpringControllerGenerator] (which independently
     * re-resolves each subtype's own navs for its return type + row mapping, and needs to call
     * the SAME helper by name) land on the IDENTICAL name for the identical nav, with no shared
     * mutable state between the two generators.
     *
     * Per relation NAME, the FIRST [M2mNav] shape encountered — walking [base]'s own navs, then
     * each subtype's own navs in [plan]'s (already name-sorted) subtype order — wins the plain
     * [defaultQueryFnName]. That is EXACTLY the pre-existing dedup-by-name behaviour for the
     * overwhelming common case where every mount of a name resolves to the identical nav (an
     * inherited relationship resolves unchanged through every subtype it folds into), so that
     * case stays byte-identical to pre-existing generated output.
     *
     * A subtype may legally SHADOW a name with a genuinely different [M2mNav] — own children
     * shadow super on `(type, name)` (ADR-0039's resolving-accessor contract), so the loader
     * accepts a subtype redeclaring a relationship name onto a different `@objectRef`/`@through`.
     * That shadowing shape is a DISTINCT mount and must not collapse into the first shape's
     * helper (doing so silently reused a wrong-target/wrong-junction query — see
     * `KotlinTphM2mShadowedCodegenTest`). It gets its OWN helper, suffixed by the
     * `@discriminatorValue` of the subtype that first introduces it (mirrors the Java port's
     * per-subtype finder shape, `SpringGeneratorSupport.m2mFinderNameForSubtype` /
     * `findTagsForBridge`): `<name><Suffix>Query`. A LATER mount whose nav resolves to that SAME
     * shape (structural equality) reuses that same helper rather than minting another — so two
     * subtypes shadowing a name identically still share one helper, matching the plain-name case.
     */
    fun tphQueryFnNames(
        base: MetaObject,
        plan: KotlinTphPlan.Plan,
        loader: MetaDataLoader,
        provided: Fr019SharedEnum.ProvidedEnumConfig,
    ): Map<M2mNav, String> {
        val names = LinkedHashMap<M2mNav, String>()
        val firstShapePerName = HashMap<String, M2mNav>()
        fun visit(navs: List<M2mNav>, suffixSource: String?) {
            for (nav in navs) {
                if (nav in names) continue
                val firstShape = firstShapePerName[nav.relationName]
                if (firstShape == null) {
                    firstShapePerName[nav.relationName] = nav
                    names[nav] = defaultQueryFnName(nav.relationName)
                } else {
                    val suffix = suffixSource?.let { KotlinNaming.capitalizeFirst(it) }.orEmpty()
                    names[nav] = "${nav.relationName}${suffix}Query"
                }
            }
        }
        visit(resolve(base, loader, provided), null)
        for (st in plan.subtypes) visit(resolve(st.entity, loader, provided), st.value)
        return names
    }

    @Deprecated(
        "Pass the generator's Fr019SharedEnum.ProvidedEnumConfig.fromArgs(args) as a third argument, so a " +
            "@provided discriminator enum is typed by its configured class. Without it a @provided enum is " +
            "named by the class in its declaration's own package.",
    )
    fun resolve(entity: MetaObject, loader: MetaDataLoader): List<M2mNav> =
        resolve(entity, loader, Fr019SharedEnum.ProvidedEnumConfig.DECLARATION_PACKAGE)

    @Deprecated(
        "Pass the generator's Fr019SharedEnum.ProvidedEnumConfig.fromArgs(args) as a fourth argument, so a " +
            "@provided discriminator enum is typed by its configured class. Without it a @provided enum is " +
            "named by the class in its declaration's own package.",
    )
    fun tphQueryFnNames(base: MetaObject, plan: KotlinTphPlan.Plan, loader: MetaDataLoader): Map<M2mNav, String> =
        tphQueryFnNames(base, plan, loader, Fr019SharedEnum.ProvidedEnumConfig.DECLARATION_PACKAGE)
}
