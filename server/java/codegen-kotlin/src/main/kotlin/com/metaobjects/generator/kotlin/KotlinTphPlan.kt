package com.metaobjects.generator.kotlin

import com.metaobjects.field.MapField
import com.metaobjects.field.MetaField
import com.metaobjects.field.ObjectField
import com.metaobjects.identity.MetaIdentity
import com.metaobjects.generator.util.RestSurfaceGate
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.`object`.MetaObject
import com.metaobjects.source.SharedTable
import java.util.Locale

/**
 * FR-017 Tier 4 — codegen-side descriptor for a table-per-hierarchy (TPH) base, for the Kotlin
 * generators. Mirrors the Java `TphPlan` / C# `TphPlanBuilder` / Python `tph_plan.py`.
 *
 * An `object.entity` carrying `@discriminator` is the TPH base; concrete entities that `extends`
 * it and declare `@discriminatorValue` are its subtypes, all sharing ONE physical table
 * (single-table inheritance). This plan is the single source of truth the TPH-aware Kotlin
 * generators (Exposed table / entity / controller) read, so the route-segment rule + subtype set
 * never drift. The per-subtype REST route segment is the `@discriminatorValue` lowercased — derived
 * in exactly one place ([routeSegment]).
 */
object KotlinTphPlan {

    /** One concrete subtype bound to a TPH base. */
    data class Subtype(val entity: MetaObject, val value: String, val routeSegment: String)

    /** The polymorphic shape of a TPH base: discriminator field + name-sorted subtypes. */
    data class Plan(val base: MetaObject, val discriminatorField: String, val subtypes: List<Subtype>)

    /** The per-subtype REST route segment for a discriminator value — the value lowercased. */
    fun routeSegment(discriminatorValue: String): String = discriminatorValue.lowercase(Locale.ROOT)

    /**
     * The nearest `@discriminator`-bearing ancestor (or self), walking `extends`.
     * ADR-0039: this IS the super-resolution walk — `@discriminator`/`@discriminatorValue`
     * are declaration-layer TPH markers (never inherited into an effective form), so each
     * hop is read own-only while the loop does the resolving.
     */
    private fun discriminatorRoot(obj: MetaObject): MetaObject? {
        var cursor: MetaObject? = obj
        while (cursor != null) {
            if (cursor.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false)) return cursor
            cursor = cursor.superObject
        }
        return null
    }

    /**
     * True when [obj] is a concrete TPH subtype: it declares `@discriminatorValue` (own attr) and
     * (transitively) extends a `@discriminator`-bearing base. Such an entity emits NO standalone
     * table/controller — it is folded into the base's single table.
     */
    fun isTphSubtype(obj: MetaObject): Boolean {
        // ADR-0039: @discriminatorValue is declaration-layer — each subtype declares its
        // own; never inherited. KEPT own-only.
        if (!obj.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR_VALUE, false)) return false
        val root = discriminatorRoot(obj)
        return root != null && root !== obj
    }

    /**
     * The [Plan] for a discriminator base, or null when [base] is not a discriminator base
     * (no `@discriminator`, or no concrete subtypes extending it).
     */
    fun planFor(base: MetaObject, loader: MetaDataLoader): Plan? {
        // ADR-0039: @discriminator/@discriminatorValue are declaration-layer TPH markers,
        // never inherited into an effective form — read own-only. (`base` is already the
        // discriminator-bearing node resolved via discriminatorRoot's super walk.)
        if (!base.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false)) return null
        val discField = base.getMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false).valueAsString
        if (discField.isNullOrEmpty()) return null

        val subtypes = mutableListOf<Subtype>()
        for (obj in loader.metaObjects) {
            if (obj === base) continue
            if (obj.subType != MetaObject.SUBTYPE_ENTITY) continue
            if (KotlinGenUtil.isAbstractEntity(obj)) continue
            // ADR-0039: @discriminatorValue is declaration-layer — each subtype declares
            // its own; never inherited. KEPT own-only.
            if (!obj.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR_VALUE, false)) continue
            val value = obj.getMetaAttr(MetaObject.ATTR_DISCRIMINATOR_VALUE, false).valueAsString
            if (value.isNullOrEmpty()) continue
            // Walk the extends chain looking for `base`.
            var cursor: MetaObject? = obj.superObject
            var found = false
            while (cursor != null) {
                if (cursor === base) { found = true; break }
                cursor = cursor.superObject
            }
            if (!found) continue
            subtypes.add(Subtype(obj, value, routeSegment(value)))
        }
        if (subtypes.isEmpty()) return null
        subtypes.sortBy { it.entity.name }
        return Plan(base, discField, subtypes)
    }

    /** True when [obj] carries `@discriminator` AND has at least one concrete subtype. */
    fun isTphBase(obj: MetaObject, loader: MetaDataLoader): Boolean = planFor(obj, loader) != null

    /**
     * The `@discriminator`-bearing base a concrete TPH subtype folds into, or null when [subtype]
     * is not a TPH subtype. (The nearest `@discriminator` ancestor via the [discriminatorRoot]
     * super-walk, excluding [subtype] itself.)
     */
    fun discriminatorBaseOf(subtype: MetaObject): MetaObject? =
        discriminatorRoot(subtype)?.takeIf { it !== subtype }

    /**
     * FW-3 — the Exposed-table-bearing "storage object" for [obj]: itself, unless [obj] is a TPH
     * subtype OR an abstract intermediate level folded into a discriminator base's single table,
     * in which case it is that base, or an extended object stored in its base's table
     * ([extendedTableOwner]), in which case it is that base. Every FK / M:N-target-table computation in the Kotlin
     * generators MUST resolve through this before naming a `<Foo>Table` object or a `<Foo>` data
     * class — a `BridgeAuth` has neither; its rows live in `AuthTable` and its shape is `Auth`
     * (the union data class). [discriminatorBaseOf] returns null for a non-subtype (right for its
     * own `isTphSubtype`-gated callers, wrong to `?:`-chain ad hoc at every new call site — a
     * forgotten `?:` reintroduces this defect one site at a time). Total, unlike
     * [discriminatorBaseOf]: returns [obj] itself when it is not folded away by a hierarchy.
     */
    fun storageObjectOf(obj: MetaObject): MetaObject = discriminatorBaseOf(obj) ?: extendedTableOwner(obj) ?: obj

    /**
     * The entity whose Exposed table an EXTENDED object writes, or null when [obj] owns its table.
     * An extended object is an entity that extends a stored entity and adds a read-only view: its
     * rows are the base's rows, so it writes the base's `<Base>Table`, reads its own `<Obj>View`,
     * and has no `<Obj>Table`.
     */
    fun extendedTableOwner(obj: MetaObject): MetaObject? =
        if (obj.subType == MetaObject.SUBTYPE_ENTITY && obj.isWriteThrough) SharedTable.baseOf(obj) else null

    /**
     * The `@discriminator` field NAME governing [obj] (the nearest `@discriminator`-bearing
     * ancestor-or-self via the [discriminatorRoot] super-walk), or null when [obj] is not part of
     * a TPH hierarchy at all. Mirrors the Java `TphPlan.discriminatorFieldOf`. Unlike
     * [Plan.discriminatorField] this does not require a resolved [Plan] (a [Plan] only exists for
     * a base with ≥1 concrete subtype) — it answers for any node reachable from a discriminator
     * root, base or subtype alike.
     */
    fun discriminatorFieldOf(obj: MetaObject): String? {
        val root = discriminatorRoot(obj) ?: return null
        return root.getMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false).valueAsString
    }

    /**
     * The OWN `@discriminatorValue` of [obj] (e.g. `"Bridge"`), or null when it declares none.
     * ADR-0039: declaration-layer marker, never inherited — kept own-only, same as
     * [isTphSubtype]'s own read.
     */
    fun discriminatorValueOf(obj: MetaObject): String? {
        if (!obj.hasMetaAttr(MetaObject.ATTR_DISCRIMINATOR_VALUE, false)) return null
        return obj.getMetaAttr(MetaObject.ATTR_DISCRIMINATOR_VALUE, false).valueAsString
    }

    /** The base's primary-key field name; falls back to "id" when no `identity.primary` is declared. */
    private fun primaryKeyFieldName(base: MetaObject): String =
        base.getIdentities(true).filterIsInstance<MetaIdentity>()
            .firstOrNull { it.isPrimary }?.fields?.firstOrNull() ?: DEFAULT_PK_FIELD

    /**
     * FR-036 — the settable scalar fields for a concrete TPH subtype's per-subtype POST/PATCH: the
     * subtype's EFFECTIVE scalar fields (base + own, resolved via `extends`) MINUS the primary key
     * AND the discriminator (both immutable / URL-injected), EXCLUDING `field.object` / `field.map`
     * and the `field.string @dbColumnType=jsonb` open bag (an open bag is a create-only CRUD column,
     * the same rule as the vanilla patch-settable set).
     *
     * This is the ONE source of truth shared by the entity generator (which emits the annotated
     * `<Sub>Validation` shape carrying exactly these fields) and the controller generator (which
     * validates present POST/PATCH values against it), so the validated field set never drifts
     * between the two. Empty when [subtype] is not a TPH subtype (no base resolves).
     */
    fun subtypeSettableFields(subtype: MetaObject): List<MetaField<*>> {
        val base = discriminatorBaseOf(subtype) ?: return emptyList()
        val discField = base.getMetaAttr(MetaObject.ATTR_DISCRIMINATOR, false).valueAsString
        val pk = primaryKeyFieldName(base)
        val denied = hierarchyWriteDeniedNames(base, base.loader)
        return subtype.metaFields.filterNot {
            it is ObjectField || it is MapField || KotlinTypeMapper.isJsonbOpenBag(it)
        }.filter {
            it.name != pk && it.name != discField &&
                !KotlinGenUtil.isAutoSetField(it) &&  // #203/ADR-0045: server-owned; controller stamps it
                // FR-037 R1: both non-readWrite @mutability modes leave the PATCH settable set —
                // readOnly is never written, writeOnce is frozen after create. Stated HERE and not
                // only in the vanilla controller's patchSettableFields because TPH is a SEPARATE
                // code path (the 0.19.4 lesson), and this is its SSOT: the per-subtype patch shape,
                // the <Sub>Validation shape and the settable-name list all read it.
                !KotlinGenUtil.isReadOnlyMutability(it) &&
                !KotlinGenUtil.isWriteOnceMutability(it) &&
                it.name !in denied // #484: @formExclude / credential on any declaration, ignored on every write
        }
    }

    /** Default primary-key field name when a TPH base declares no `identity.primary`. */
    private const val DEFAULT_PK_FIELD = "id"

    /**
     * The subtype-only fields folded into the base's single TPH table, deduplicated by name across
     * subtypes in name-sorted subtype order. Each is emitted by the caller as a NULLABLE (no-
     * validation) column/property — a row of any other subtype stores null there, even when the
     * field is `@required`. Base fields are excluded. Mirrors C# `CollectSubtypeFields`.
     */
    fun collectSubtypeFields(base: MetaObject, loader: MetaDataLoader): List<MetaField<*>> {
        val plan = planFor(base, loader) ?: return emptyList()
        return collectSubtypeFields(base, plan)
    }

    /**
     * #484: every field of every subtype, base columns included and NOT deduplicated by name, so a
     * credential or `@formExclude` on any one declaration of a shared column counts. Empty when
     * [base] is not a TPH base.
     */
    fun everySubtypeField(base: MetaObject, loader: MetaDataLoader): List<MetaField<*>> {
        val plan = planFor(base, loader) ?: return emptyList()
        return everySubtypeField(plan)
    }

    /** [everySubtypeField] from an already-resolved [Plan]. */
    fun everySubtypeField(plan: Plan): List<MetaField<*>> = plan.subtypes.flatMap { it.entity.metaFields }

    /** #484: the names write-denied on ANY declaration in [base]'s hierarchy (the base and every subtype). */
    fun hierarchyWriteDeniedNames(base: MetaObject, loader: MetaDataLoader): Set<String> =
        (base.metaFields + everySubtypeField(base, loader))
            .filter { KotlinGenUtil.isApiWriteDenied(it) }.map { it.name }.toSet()

    /** #484: the names marked credential on ANY declaration in [base]'s hierarchy (the base and every subtype). */
    fun hierarchyCredentialNames(base: MetaObject, loader: MetaDataLoader): Set<String> =
        (base.metaFields + everySubtypeField(base, loader))
            .filter { KotlinGenUtil.isCredentialField(it) }.map { it.name }.toSet()

    /**
     * The object holding the JSON type of each subtype of [base], when a field of the hierarchy has
     * another name in the JSON (`@jsonName`): `AssetWire` for `Asset`. Null for every other object.
     * The union data class then has no JSON names of its own, since two subtypes may give one
     * column two names, so it never meets the serializer.
     */
    fun wireObjectName(base: MetaObject, loader: MetaDataLoader): String? =
        if (RestSurfaceGate.hierarchyRenames(base, loader)) "${PackageMapping.splitFqn(base.name).second}Wire" else null

    /** The JSON type of subtype [st] inside [wireObjectName]. */
    fun wireClassName(st: Subtype): String = st.value + "Json"

    /** [collectSubtypeFields] from an already-resolved [Plan] (the generators that hold one). */
    fun collectSubtypeFields(base: MetaObject, plan: Plan): List<MetaField<*>> {
        val baseNames = base.metaFields.map { it.name }.toHashSet()
        val seen = hashSetOf<String>()
        val out = mutableListOf<MetaField<*>>()
        for (st in plan.subtypes) {
            for (f in st.entity.metaFields) {
                if (f.name in baseNames) continue   // base column — already emitted
                if (!seen.add(f.name)) continue      // shared subtype column — emit once
                out.add(f)
            }
        }
        return out
    }
}
