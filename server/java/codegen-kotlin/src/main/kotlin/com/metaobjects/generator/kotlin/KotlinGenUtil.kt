package com.metaobjects.generator.kotlin

import com.metaobjects.generator.EmitsPhysicalNameConstants
import com.metaobjects.generator.kotlin.writer.KotlinWriter
import com.metaobjects.generator.util.RestSurfaceGate
import com.metaobjects.MetaData
import com.metaobjects.field.DateField
import com.metaobjects.field.MetaField
import com.metaobjects.field.ObjectField
import com.metaobjects.field.TimeField
import com.metaobjects.field.TimestampField
import com.metaobjects.database.ColumnNaming
import com.metaobjects.database.DatabaseDefault
import com.metaobjects.database.IndexNaming
import com.metaobjects.database.PhysicalNaming
import com.metaobjects.identity.MetaIdentity
import com.metaobjects.index.Index
import com.metaobjects.index.LookupIndex
import com.metaobjects.generator.GeneratorException
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.loader.ValidationPhase
import com.metaobjects.`object`.MetaObject
import com.metaobjects.origin.AggregateOrigin
import com.metaobjects.origin.MetaOrigin
import com.metaobjects.reporting.ReportReadModel
import com.metaobjects.reporting.ReportShape
import com.metaobjects.source.MetaSource
import com.metaobjects.source.RdbSource
import com.metaobjects.source.SourceResolution

/**
 * Helpers shared by the codegen-kotlin generators. Extracted to keep
 * the three generators (entity / exposed-table / payload) from carrying near-identical
 * private copies of the same lookups.
 *
 * `public` (was `internal`) so that adopters subclassing a generator — e.g. overriding
 * [KotlinExposedTableGenerator.buildObjectColumns] in another module — can reuse these
 * lookups instead of re-implementing them (the sibling `KotlinNaming` / `KotlinTypeMapper` /
 * `PackageMapping` helper objects are already public for the same reason).
 */
public object KotlinGenUtil {

    /**
     * `@autoSet` policy values — mirror the TS `AUTO_SET_ON_CREATE` / `AUTO_SET_ON_UPDATE`
     * (`field-constants.ts`). The Java `metadata` module registers the attr name
     * ([MetaField.ATTR_AUTO_SET]) but carries no value constants, so codegen-kotlin declares
     * them here (issue #203). A `field.timestamp @autoSet: onCreate` is stamped by the CRUD
     * layer at insert; `onUpdate` is stamped at every write.
     */
    const val AUTO_SET_ON_CREATE = "onCreate"
    const val AUTO_SET_ON_UPDATE = "onUpdate"

    /**
     * Escape [s] for embedding inside a Kotlin double-quoted string literal (the caller adds
     * the quotes). Handles `\`, `"`, `$` (Kotlin string templates), newline, tab and carriage
     * return; `\` goes first so its own replacement is not re-escaped. Lives here because this
     * object is on the eject engine surface: an ejected generator copy must compile without
     * KotlinExtractSchemaEmitter, which delegates to this single definition.
     */
    fun kotlinStringLiteral(s: String): String =
        s.replace("\\", "\\\\")
            .replace("\"", "\\\"")
            .replace("$", "\\$")
            .replace("\n", "\\n")
            .replace("\t", "\\t")
            .replace("\r", "\\r")

    /**
     * Resolve a MetaObject (entity OR value) from a CANONICAL reference value (ADR-0059 R7):
     * an exact resolution-key match (`pkg::Name`, `::Name`, or a root-level `Name`), with any
     * dotted child tail ignored. Never matches on a short name. Returns null when nothing matches.
     */
    fun lookupCanonicalObject(loader: MetaDataLoader, ref: String): MetaObject? =
        com.metaobjects.loader.References.lookupCanonical(loader.root, ref)

    /**
     * The earlier name of [lookupCanonicalObject], kept so a generator ejected before 1.1.0
     * still compiles unchanged. It now does the same exact canonical lookup; it no longer
     * matches a short name, whatever its name says.
     */
    @Deprecated("Use lookupCanonicalObject", ReplaceWith("lookupCanonicalObject(loader, ref)"))
    fun resolveObjectByShortOrFqn(loader: MetaDataLoader, ref: String): MetaObject? =
        lookupCanonicalObject(loader, ref)

    /**
     * Resolve a CANONICAL object reference exactly (ADR-0059 R7), or null: `pkg::Name` binds
     * that package's object, `::Name` and a bare `Name` bind the root-level object. The same
     * lookup as [lookupCanonicalObject]; no short-name match and no package applied. Prefer
     * [payloadTarget] on the node that carries the reference.
     *
     * [referrerPkg] is ignored: a canonical value is absolute. It is kept so existing callers
     * and owned generator copies compile unchanged.
     */
    @Suppress("UNUSED_PARAMETER")
    fun resolveObjectRef(loader: MetaDataLoader, ref: String?, referrerPkg: String?): MetaObject? =
        if (ref.isNullOrEmpty()) null else lookupCanonicalObject(loader, ref)

    /**
     * The payload-shape target a reference attribute on [node] (`payloadRef` or `responseRef`) is
     * bound to, as the loader recorded it, or null when it does not resolve or is not a legal
     * payload target.
     */
    fun payloadTarget(node: com.metaobjects.MetaData, attr: String): MetaObject? =
        com.metaobjects.loader.References.refTarget(node, attr)?.takeIf { isLegalPayloadTarget(it) }

    /**
     * Resolve the canonical [ref] to its payload-shape target exactly, as [resolveObjectRef]
     * does ([referrerPkg] is ignored). Prefer [payloadTarget] on the template node. #210 — a template-level payload target is an
     * `object.value` OR a SOURCELESS `object.projection` (rejects entities and sourced
     * projections; the loader enforces the same set). Nested `field.object @objectRef`
     * targets stay value-only ([KotlinExtractSchemaEmitter.objectRefValueObject]).
     */
    fun resolveValueObjectRef(loader: MetaDataLoader, ref: String?, referrerPkg: String?): MetaObject? =
        resolveObjectRef(loader, ref, referrerPkg)?.takeIf { isLegalPayloadTarget(it) }

    /**
     * #210 — a template-level payload target (@payloadRef / @responseRef) is an
     * `object.value` OR a SOURCELESS `object.projection`. "Sourceless" is the #248
     * persistability contract: no declared/inherited `source.rdb` child (a concrete
     * projection cannot inherit one — `ERR_PROJECTION_INHERITED_SOURCE`).
     */
    fun isLegalPayloadTarget(obj: MetaObject): Boolean {
        if (obj.subType == MetaObject.SUBTYPE_VALUE) return true
        if (obj.subType != MetaObject.SUBTYPE_PROJECTION) return false
        // ADR-0039: resolving — a source anywhere in the extends chain binds the
        // projection to a backing store, which disqualifies it as a payload shape.
        return obj.getSources(true).none { it.isRdb }
    }

    /**
     * The first `source.rdb` child of [obj], RESOLVED through the `extends` super chain
     * (ADR-0039). `MetaObject.getSources(true)` walks the inheritance chain, so an entity
     * that inherits its `source.rdb` from a base entity still resolves a source — a raw
     * `obj.children.filterIsInstance<RdbSource>()` read returned null for such entities and
     * the generators emitted NOTHING for them (the high-blast-radius own-accessor bug).
     * Returns null when neither the object nor any ancestor declares an `source.rdb`.
     */
    fun firstRdbSource(obj: MetaObject): RdbSource? =
        obj.getSources(true).filterIsInstance<RdbSource>().firstOrNull()

    /**
     * True iff [obj] (or any ancestor via `extends`) declares a `source.rdb` — i.e. it is
     * persisted. Resolving (ADR-0039). See [firstRdbSource].
     */
    fun hasRdbSource(obj: MetaObject): Boolean = firstRdbSource(obj) != null

    /**
     * The writable-kind `source.rdb` of [obj] (a `@kind: table`) — the WRITE target of a
     * write-through entity read-view (FR-024 §7, #214). Role-agnostic; an entity may inherit it
     * (own sources come first), any other object declares its own (ADR-0039). Partitioning on
     * `isWritable` is declaration-order-independent (unlike [firstRdbSource], which returns the
     * FIRST-declared source and so can't safely pick table-vs-view for a two-source entity).
     * NOTE: a replica view carries `@role: replica`, so the role-scoped
     * `MetaObject.findPrimaryReadOnlySource()` cannot be used to find its counterpart — hence
     * these role-agnostic selectors. Null when [obj] has no writable rdb source.
     */
    fun writableRdbSource(obj: MetaObject): RdbSource? =
        obj.getSources(obj.subType == MetaObject.SUBTYPE_ENTITY).filterIsInstance<RdbSource>().firstOrNull { it.isWritable }

    /**
     * The OWN read-only-kind `source.rdb` of [obj] (a `@kind: view` / materializedView / …) —
     * the READ target of a write-through entity read-view (FR-024 §7, #214). Own-only +
     * role-agnostic (see [writableRdbSource]); use the source's [RdbSource.getPhysicalName]
     * for its physical view name (a `@role: replica @kind: view` source returns its `@view`
     * alias). Null when [obj] declares no own read-only rdb source.
     */
    fun readOnlyRdbSource(obj: MetaObject): RdbSource? =
        obj.getSources(false).filterIsInstance<RdbSource>().firstOrNull { it.isReadOnly }

    // =========================================================================
    // R15/§A2/§A3 (spec) — the per-object physical-name artifact resolver
    // ([KotlinNamesGenerator]). Mirrors the shipped C# `CSharpNaming.ResolveObjectNames`
    // and the TS reference (`codegen-ts/src/names.ts`) EXACTLY: same role-scoped
    // resolving source selection, same field resolution, and the same D4 divergence
    // refusal — which all three now inherit from ONE implementation rather than each
    // carrying a copy ([SourceResolution] here, `primaryRdbSource` in TS,
    // `MetaObjects.Meta.SourceResolution` in C#).
    // Neither [firstRdbSource] (role-blind, first-declared) nor [writableRdbSource] /
    // [readOnlyRdbSource] (role-agnostic) is the right selector here — this
    // is a DIFFERENT question ("what does this object's PRIMARY source resolve to?"),
    // not "does a table exist to bind to?" or "what is this write-through entity's own
    // read/write pair?".
    // =========================================================================

    /**
     * R27 (Task 6) — the role-scoped PRIMARY `source.rdb` of [obj], resolving through the
     * `extends` super chain (ADR-0039): `role == primary`, NEVER [firstRdbSource]'s
     * role-blind first-DECLARED pick. THE single selection algorithm behind
     * [resolveObjectNames] (the `<Entity>Names` artifact) AND
     * [KotlinExposedTableGenerator]'s single-object emission path (table name + `@kind`
     * dispatch) — both call this ONE function so the physical name a `<Entity>Names.NAME`
     * constant carries and the physical name/`@kind` the table binding emits can never be
     * resolved from two different source nodes.
     *
     * This matters on real, loadable metadata: an object may declare two OWN sources of
     * the SAME writable-or-read-only-ness (two read-only views, or two writable tables —
     * `ValidateOnePrimarySource` only forbids two OWN sources both claiming
     * `@role: primary`, never two OWN sources of the same writability with only one
     * marked primary), in either declaration order. [firstRdbSource] picks whichever was
     * declared FIRST; this picks whichever resolves `role == primary` — a DIFFERENT node
     * when the primary one is declared second. A write-through entity read-view (a
     * writable table + own read-only view, [MetaObject.isWriteThrough]) never reaches
     * here — [KotlinExposedTableGenerator.emitWriteThrough] classifies and dispatches it
     * BEFORE this selector would run, via the role-agnostic
     * [writableRdbSource]/[readOnlyRdbSource] pair.
     *
     * Returns null when no source in the resolving chain has `role == primary` — i.e.
     * [obj] has no rdb source at all (every loadable object with at least one declared
     * `source.rdb` resolves exactly one, since `@role` defaults to `primary` and
     * `ValidateOnePrimarySource` requires exactly one primary among each level's OWN
     * children).
     *
     * Runs [SourceResolution.refuseDivergentPrimaries], the ONE implementation for the
     * JVM ports, so this helper, `SpringNamesGenerator` and OMDB all inherit the same
     * primary-source DIVERGENCE refusal from the same code. That refusal used to live in
     * [resolveObjectNames], which runs only when the names generator is in the run — so
     * [KotlinExposedTableGenerator] and [KotlinStoredProcGenerator], which call THIS
     * function and not that one, got no refusal at all and bound the inherited parent's
     * table while the child declared its own. A refusal that depends on which consumer
     * asked is not a refusal.
     *
     * @throws com.metaobjects.MetaDataException when [obj]'s `@role: primary` sources
     *   disagree on a physical name
     */
    fun primaryRdbSource(obj: MetaObject): RdbSource? {
        // The refusal, from the ONE JVM implementation. The RdbSource narrowing below
        // stays rather than casting SourceResolution's MetaSource result: a cast that
        // misses would return null, and null here means "this object has no table" --
        // the generators then emit NOTHING for it, silently.
        SourceResolution.refuseDivergentPrimaries(obj)
        return obj.getSources(true).filterIsInstance<RdbSource>()
            .firstOrNull { MetaSource.ROLE_PRIMARY == it.role }
    }

    /**
     * §A2/§A3 — physical name + logical field name for one field.
     *
     * [members] is set only on a `@storage: "flattened"` value object, and there it is the
     * only column information: such a field has no column of its own ([column] is null), and
     * each member of the value object is a column of the owning table, named by core naming
     * ([ColumnNaming.resolveFlattened], the rule `meta migrate` names them by), keyed by the
     * member's field name.
     */
    data class KotlinFieldNames(
        val name: String,
        val column: String?,
        val members: Map<String, KotlinFieldNames>? = null,
    )

    /**
     * One `source.rdb` child, under the ROLE it plays.
     *
     * [alias] is the member-name segment the physical name is carried under — `table`,
     * `view`, `materializedView`, `proc`, `function` — and it is not invented here: it is
     * [MetaSource.PHYSICAL_NAME_ATTR_BY_KIND], the metamodel's own FR-016/ADR-0018 alias
     * map, the same one the canonical serializer rewrites through. A local `when` would be
     * a second answer to a question the metamodel already answers, and a sixth `@kind`
     * would then need an edit here to be spelled correctly.
     */
    data class KotlinSourceNames(
        val type: String,
        val subType: String,
        val kind: String,
        val schema: String?,
        val alias: String?,
        val physicalName: String?,
    )

    /**
     * One `identity.*` or `index.*` child.
     *
     * [subType] is load-bearing rather than decorative: it is the ONLY thing distinguishing
     * a unique alternate key from a non-unique lookup index, which is the whole reason
     * ADR-0040 put uniqueness in the type rather than in an attribute.
     *
     * [index] — the database name — is present only where [IndexNaming] produces it:
     * `identity.secondary` and `index.lookup`. It is deliberately ABSENT on
     * `identity.primary`, because no such name exists to carry: migrate hardcodes
     * `<table>_pkey` on Postgres, emits an unnamed PK on SQLite, and no port's codegen names
     * a primary key at all. Carrying it would restate a migrate-only, dialect-conditional
     * formula in an artifact whose entire promise is that a name is spelled once — the #293
     * defect, re-created by the mechanism built to prevent it.
     */
    data class KotlinKeyNames(
        val type: String,
        val subType: String,
        val name: String,
        val index: String?,
    )

    /**
     * The resolved shape for an object: what [KotlinNamesGenerator] emits as
     * `<Entity>Names`, and what [KotlinExposedTableGenerator] / [KotlinStoredProcGenerator]
     * consume instead of re-deriving the same names independently.
     *
     * The artifact MIRRORS THE METADATA TREE. It used to be flat, and one property carried
     * the cost: `name` held a table, a view and a stored procedure depending on the object,
     * told apart only by a sibling `kind`, and in none of them did it hold the object's own
     * name. Every node now carries its own [type], [subType] and [name], and a physical name
     * sits under the alias that says what it IS.
     *
     * Each collection has an ALL form and an OWN form. The ALL form is the lookup surface —
     * every field, source, identity and index the object resolves, inherited included —
     * because a miss on an inherited member is exactly the fallback-to-literal this artifact
     * removes. The OWN form is what the object DECLARES: inherited constants live on the
     * super's object and are re-exported by REFERENCE (Kotlin has no static inheritance), so
     * a subtype states each physical name once instead of restating its parent's. That is
     * ADR-0039's ONE sanctioned own-accessor use, in the exact form the ADR names it.
     *
     * [sources] is EMPTY on a FRAGMENT — an abstract base with no source of its own, which
     * contributes columns to its children and must never acquire a physical name it never
     * declared. There is no separate `inheritsSource` flag, and its absence is the own/all
     * split doing its job rather than an omission: a TPH subtype sharing its base's single
     * table declares no source of its own, so [ownSources] is empty and every source member
     * lands in the inherited half, re-exported by reference. That is the same structural
     * question ("did this object declare a source, or is it using its parent's?") answered
     * by the accessor that already had to be consulted, instead of by a second derivation
     * that could disagree with it.
     */
    data class KotlinObjectNames(
        val type: String,
        val subType: String,
        val name: String,
        val sources: Map<String, KotlinSourceNames> = emptyMap(),
        val ownSources: Map<String, KotlinSourceNames> = emptyMap(),
        val fields: Map<String, KotlinFieldNames> = emptyMap(),
        val ownFields: Map<String, KotlinFieldNames> = emptyMap(),
        val identities: Map<String, KotlinKeyNames> = emptyMap(),
        val ownIdentities: Map<String, KotlinKeyNames> = emptyMap(),
        val indexes: Map<String, KotlinKeyNames> = emptyMap(),
        val ownIndexes: Map<String, KotlinKeyNames> = emptyMap(),
        val superObject: MetaObject? = null,
        /** Package and name, unique in the whole model. */
        val fullName: String = name,
    )

    /**
     * Whether [obj] DECLARES anything a names object carries.
     *
     * One predicate, because the object has four collections and the two places that ask
     * this question must agree about all four. They used to ask about fields alone, and the
     * cost was precise: an intermediate abstract declaring only an `identity.secondary` — a
     * key hoisted onto a chain, which is the whole reason such a node exists — answered
     * "no". [namesArtifactSuperOf] then walked past it and [resolveSuperFragmentNames]
     * emitted nothing for it, so its key appeared in NEITHER the child's own map nor the
     * grandparent's. The Exposed table generator still referenced it, and the generated
     * Kotlin did not compile.
     *
     * ADR-0039: the own-only accessors are correct HERE — the question is what this node
     * declares, not what it can see. An inherited key belongs to the ancestor that declared
     * it and is reached through that ancestor's object.
     */
    private fun declaresNamesContent(obj: MetaObject): Boolean =
        obj.getMetaFields(false).isNotEmpty() ||
            obj.getIdentities(false).isNotEmpty() ||
            obj.getChildren(LookupIndex::class.java, false).isNotEmpty()

    /**
     * The nearest ancestor of [obj] carrying a names object of its own, or null.
     *
     * Walks PAST an ancestor with nothing to contribute — an abstract marker with no fields,
     * no keys and no source emits no object, so there is nothing to reference and the search
     * continues upward rather than stopping at a name that does not exist.
     */
    fun namesArtifactSuperOf(obj: MetaObject): MetaObject? {
        // getSuperData(), not the `superData` property: Kotlin resolves the bare name to
        // MetaData's PRIVATE field rather than the public generic getter.
        var cur: MetaData? = obj.getSuperData<MetaData>()
        while (cur != null) {
            if (cur is MetaObject &&
                (declaresNamesContent(cur) || primaryRdbSource(cur) != null)
            ) return cur
            cur = cur.getSuperData<MetaData>()
        }
        return null
    }

    /**
     * Every `source.rdb` child of [obj], keyed by effective `@role`.
     *
     * Role is the honest axis: the loader requires exactly one primary, and every consumer
     * that binds a second source picks it by role. Keying by role is also what finally gives
     * a WRITE-THROUGH entity's replica view a home — it declares two physical names and the
     * artifact carried one, so [KotlinExposedTableGenerator]'s read-view call had nothing to
     * reference and emitted the second in full.
     */
    private fun sourcesOf(obj: MetaObject, includeParentData: Boolean): Map<String, KotlinSourceNames> {
        val out = LinkedHashMap<String, KotlinSourceNames>()
        // ADR-0039: getSources(true) resolves through `extends`; getSources(false) is the
        // sanctioned own-only twin for "what does THIS object declare".
        for (src in obj.getSources(includeParentData)) {
            if (!src.isRdb) continue
            val role = src.role
            val resolved = sourceNamesOf(src)
            val existing = out[role]
            if (existing == null) {
                out[role] = resolved
                continue
            }
            // The refusal is about DISAGREEMENT, not about the count — the SAME rule
            // SourceResolution enforces, which now compares the whole ADDRESS
            // (SourceResolution.addressKey: kind, schema, physical name) rather than the
            // bare name. This used to say "deliberately the SAME rule" when the two in
            // fact differed: that one compared physical NAMES, so two primaries agreeing
            // on the name and differing on `@schema` got past it and were refused only
            // here. They are the same rule now; what remains for this loop is every
            // NON-primary role, which the authority does not see.
            //
            // An abstract base and the child that extends it may each declare a
            // `@role: primary` source naming the same relation; that is legal and
            // refusing it would make this artifact stricter than the invariant it serves.
            //
            // Two sources in one role that resolve DIFFERENTLY is the real problem, and
            // silently keeping one is the failure mode this artifact makes impossible: the
            // second name is carried nowhere, read by nobody, and the binding quietly takes
            // the first's.
            if (existing != resolved) {
                throw GeneratorException(
                    "${obj.name} declares more than one source.rdb with @role: \"$role\", and " +
                        "they disagree on the object's physical address: $existing vs " +
                        "$resolved. The names artifact keys " +
                        "sources by role, so the second has nowhere to go.")
            }
        }
        return out
    }

    /**
     * One source node's names, keyed by the metamodel's own kind-to-alias map.
     *
     * `readOnly` is deliberately NOT carried, and its removal is the shape's own rule applied
     * to itself: it is not metadata at all but a derivation over `@kind`
     * ([MetaSource.isReadOnly]), and a sweep of all five ports found ZERO consumers,
     * generated or hand-written. An artifact that mirrors the metadata tree carries what was
     * declared; a reader who wants read-only-ness asks [kind], which is the thing the author
     * actually wrote.
     */
    private fun sourceNamesOf(source: MetaSource): KotlinSourceNames {
        // effectiveKind, not a hand-rolled kind list -- derived from the source's own logic
        // so a second read-only-kind list here can't drift from the loader's.
        val kind = source.effectiveKind
        return KotlinSourceNames(
            type = source.type,
            subType = source.subType,
            kind = kind,
            schema = source.schema?.takeIf { it.isNotEmpty() },
            alias = MetaSource.PHYSICAL_NAME_ATTR_BY_KIND[kind],
            physicalName = source.physicalName,
        )
    }

    /**
     * The node types whose database index name the artifact carries.
     *
     * A closed set rather than "anything with a name", because the rule is narrow and worth
     * stating: the artifact carries a physical name only where ONE resolver, shared by every
     * consumer, produces it. See [KotlinKeyNames].
     */
    private val INDEX_NAMED_SUBTYPES = setOf(
        "${MetaIdentity.TYPE_IDENTITY}.${MetaIdentity.SUBTYPE_SECONDARY}",
        "${Index.TYPE_INDEX}.${Index.SUBTYPE_LOOKUP}",
    )

    /** Every `identity.*` / `index.*` child, keyed by metamodel name. */
    private fun keysOf(nodes: Collection<MetaData>): Map<String, KotlinKeyNames> {
        val out = LinkedHashMap<String, KotlinKeyNames>()
        for (node in nodes) {
            // IndexNaming owns BOTH the package strip and the empty-name refusal, so the
            // artifact and the DDL cannot disagree about what an index is called. It is the
            // same door KotlinExposedTableGenerator's `init { uniqueIndex(…) }` block now
            // goes through, where it used to answer with a local `shortName ?: name`.
            val named = "${node.type}.${node.subType}" in INDEX_NAMED_SUBTYPES
            out[node.shortName] = KotlinKeyNames(
                type = node.type,
                subType = node.subType,
                name = node.shortName,
                index = if (named) IndexNaming.resolve(node) else null,
            )
        }
        return out
    }

    private fun fieldMap(
        fields: Collection<MetaField<*>>,
        strategy: String,
        skipDerived: Boolean,
    ): Map<String, KotlinFieldNames> {
        val out = LinkedHashMap<String, KotlinFieldNames>()
        for (f in fields) {
            if (skipDerived && f.isDerived) continue
            out[f.name] = fieldNamesOf(f, strategy)
        }
        return out
    }

    /**
     * The flattened test is migrate's own: a `field.object` whose RESOLVED `@storage` is
     * `flattened`. Members are the value object's resolving fields.
     */
    private fun fieldNamesOf(f: MetaField<*>, strategy: String): KotlinFieldNames {
        val flattened = f is ObjectField && f.hasMetaAttr(ObjectField.ATTR_STORAGE, true) &&
            ObjectField.STORAGE_FLATTENED == f.getMetaAttr(ObjectField.ATTR_STORAGE, true).valueAsString
        if (!flattened) return KotlinFieldNames(f.name, resolveColumnName(f, strategy))
        val target = (f as ObjectField).objectRef
        val members = target?.metaFields.orEmpty()
            .associate { m -> m.name to KotlinFieldNames(m.name, ColumnNaming.resolveFlattened(f, m, strategy)) }
        return KotlinFieldNames(f.name, null, members)
    }

    /**
     * The names FRAGMENT for an object that a sourced object extends but which declares no
     * source of its own — the `BaseEntity` pattern: shared fields, no table.
     *
     * Separate from [resolveObjectNames] on purpose, and the separation is the #248 rule
     * intact rather than weakened. "Has a primary source" still decides whether an object is
     * a database participant, so an `object.value` carrying fields resolves to nothing here
     * as it always has. A fragment is emitted only for an object REACHED from a participant
     * by walking `extends` upward — the only context in which its fields are columns at all.
     * It carries NO source, because it has no physical name and must never acquire one.
     *
     * Returns null when the object declares nothing of its own: an abstract marker has
     * nothing to reference, and emitting an empty object for it would put a name in the
     * package that says nothing. "Nothing" is [declaresNamesContent] — fields OR keys, the
     * same question [namesArtifactSuperOf] asks, so the walk and the emit cannot disagree
     * about which ancestors exist.
     */
    fun resolveSuperFragmentNames(
        obj: MetaObject,
        strategy: String = PhysicalNaming.of(obj).columns(),
    ): KotlinObjectNames? {
        if (!declaresNamesContent(obj)) return null
        val own = obj.getMetaFields(false)
        val columnless = obj.subType == MetaObject.SUBTYPE_ENTITY
        return KotlinObjectNames(
            type = obj.type,
            subType = obj.subType,
            name = obj.shortName,
            fullName = obj.name,
            fields = fieldMap(obj.metaFields, strategy, columnless),
            ownFields = fieldMap(own, strategy, columnless),
            identities = keysOf(obj.getIdentities(true)),
            ownIdentities = keysOf(obj.getIdentities(false)),
            indexes = keysOf(obj.getChildren(LookupIndex::class.java, true)),
            ownIndexes = keysOf(obj.getChildren(LookupIndex::class.java, false)),
            superObject = namesArtifactSuperOf(obj),
        )
    }

    /**
     * §A2/§A3 — the ONE place a data name is resolved for a generator run. Both
     * [KotlinNamesGenerator] (the names artifact) and the Exposed table binding call this
     * rather than each re-deriving physical names independently, so the constant and the
     * binding it describes cannot be produced by two different resolvers or two different
     * argument sets. A name computed twice is a name that can disagree with itself.
     *
     * Returns `null` when [obj] has no primary source — #248: participation in the
     * database derives from a declared primary source, never from the object subtype.
     */
    fun resolveObjectNames(obj: MetaObject, strategy: String = PhysicalNaming.of(obj).columns()): KotlinObjectNames? {
        // R27: the ONE selection algorithm, shared with KotlinExposedTableGenerator's
        // single-object emission path -- see primaryRdbSource's doc for why neither
        // firstRdbSource nor writableRdbSource/readOnlyRdbSource is the right selector.
        // It also carries the divergence refusal that used to live in THIS function; see
        // below.
        val source = primaryRdbSource(obj) ?: return null
        // rc.21 (U7): a derived field of an object read from its table is no column of that
        // table, so it has no names entry. A projection's or write-through entity's derived
        // field is a column of its view and keeps its entry.
        val columnless = source.isWritable() && !obj.isWriteThrough

        // D4 -- every consumer downstream is meant to reference this name
        // UNCONDITIONALLY, no per-site equality guard, so an object whose @role: primary
        // sources disagree on a physical name must be REFUSED rather than resolved to one
        // of them. That refusal used to live HERE, and that was the defect: this function
        // runs only when the names generator is in the run, while
        // KotlinExposedTableGenerator and KotlinStoredProcGenerator call primaryRdbSource
        // directly and got no refusal at all. It now lives in SourceResolution
        // (metadata module), reached through primaryRdbSource above, so those two
        // generators, SpringNamesGenerator and OMDB all inherit it. See that class's doc
        // for the reachability analysis -- the shape loads with ZERO errors -- and for why
        // the check must be DIRECTION-BLIND rather than comparing against
        // findPrimaryWritableSource.
        //
        // A previous revision of this comment claimed the shape "could not be constructed
        // on THIS port" because object.base is not instantiable on the JVM. That reasoned
        // from ONE of the shapes and generalised. Two others need no object.base at all:
        // an object.entity may extend an abstract object.projection (only a PROJECTION is
        // restricted to extending projections), which reaches direction 1; and two plain
        // entities each declaring their own table reach direction 2. Both are pinned by
        // KotlinNamesDivergentSourceTest, which asserts zero load errors first.

        val superObj = namesArtifactSuperOf(obj)
        val ownFields = fieldMap(obj.getMetaFields(false), strategy, columnless).toMutableMap()
        // rc.21 fix round (M8): an abstract-entity fragment leaves its derived fields out (they are
        // no column of the tables extending it), so an object whose derived fields ARE columns (a
        // write-through entity's read view) declares the ones it inherits itself, or COLUMNS_BY_FIELD
        // would reference a constant no emitted object declares.
        if (!columnless && superObj != null
            && superObj.subType == MetaObject.SUBTYPE_ENTITY
            && isAbstractEntity(superObj)) {
            for (field in obj.metaFields) {
                if (field.isDerived && !ownFields.containsKey(field.name)) {
                    ownFields[field.name] = fieldNamesOf(field, strategy)
                }
            }
        }

        return KotlinObjectNames(
            type = obj.type,
            subType = obj.subType,
            // The object's OWN name. The physical name is reached through
            // `sources[role].physicalName`, which is the point of the restructure: one
            // property stopped meaning a table, a view and a procedure depending on the
            // object.
            name = obj.shortName,
            fullName = obj.name,
            sources = sourcesOf(obj, true),
            ownSources = sourcesOf(obj, false),
            // ADR-0039: metaFields is the RESOLVING accessor (getMetaFields() defaults to
            // includeParentData=true) -- an inherited @column must resolve here, or the
            // constant disagrees with the column the Exposed binding actually names.
            fields = fieldMap(obj.metaFields, strategy, columnless),
            // ADR-0039's sanctioned own-accessor use: what this object DECLARES.
            ownFields = ownFields,
            identities = keysOf(obj.getIdentities(true)),
            ownIdentities = keysOf(obj.getIdentities(false)),
            indexes = keysOf(obj.getChildren(LookupIndex::class.java, true)),
            ownIndexes = keysOf(obj.getChildren(LookupIndex::class.java, false)),
            superObject = superObj,
        )
    }

    /**
     * True iff [field] is DERIVED — it carries an `origin.*` child (its value is computed from a
     * read source, not stored on the writable table). Delegates to the shared
     * [MetaField.isDerived] predicate (own-only; `origin.*` never inherits — ADR-0029/0039).
     * A derived field is EXCLUDED from the write table + create/patch inputs and carried only on
     * the read (view) shape (#214). Thin wrapper so the generators read one named predicate.
     */
    fun isDerivedField(field: MetaField<*>): Boolean = field.isDerived

    /**
     * The fields [obj] reads from its own relation. A derived field on an entity that has no
     * read view (not [MetaObject.isWriteThrough]) has no column anywhere: its table never stores
     * it, so it is left out of every column read and write. An entity's primary source is always
     * writable (the loader refuses a read-only primary), so an entity that is not write-through
     * reads a table.
     */
    fun columnFields(obj: MetaObject): List<MetaField<*>> = obj.metaFields.filterNot {
        isDerivedField(it) && obj.subType == MetaObject.SUBTYPE_ENTITY && !obj.isWriteThrough
    }

    /**
     * FR-037 R1 — a field's EFFECTIVE `@mutability` mode: who may write it, and when.
     * Absent => `readWrite`. THE accessor every Kotlin consumer should use, so the
     * default lives in exactly one place. Delegates to the JVM loader's resolving
     * reader (ADR-0039), so a mode inherited through `extends` is honoured.
     */
    fun mutabilityOf(field: MetaField<*>): String = field.mutability

    /**
     * FR-037 R1 — true when NOBODY writes this field: excluded from the create shape
     * and the patch settable set alike.
     */
    fun isReadOnlyMutability(field: MetaField<*>): Boolean =
        mutabilityOf(field) == MetaField.MUTABILITY_READ_ONLY

    /**
     * FR-037 R1 — true when the field is settable on create and frozen thereafter:
     * present in the create shape, absent from the patch settable set. A value
     * presented on PATCH is STRIPPED (not in the settable set), never rejected.
     */
    fun isWriteOnceMutability(field: MetaField<*>): Boolean =
        mutabilityOf(field) == MetaField.MUTABILITY_WRITE_ONCE

    /**
     * Split `"A.b"` into `("A","b")`; null if the ref isn't a single-dot ref
     * (no dot, leading dot, or trailing dot).
     */
    fun splitDottedRef(ref: String): Pair<String, String>? {
        val dot = ref.indexOf('.')
        if (dot <= 0 || dot >= ref.length - 1) return null
        return ref.substring(0, dot) to ref.substring(dot + 1)
    }

    /**
     * True if [obj] has an own `@isAbstract` attribute set to boolean-true. ADR-0039:
     * `@isAbstract` is a declaration-layer marker — it describes THIS declaration and must
     * NOT be inherited (a concrete subtype extending an abstract base is itself concrete
     * and MUST emit). KEPT own-only, matching the ValidationPhase / GeneratorUtil.isAbstract
     * convention. Shared by every instance/write generator so the "never emit write
     * artifacts for an abstract entity" invariant has a single definition.
     */
    fun isAbstractEntity(obj: MetaObject): Boolean {
        if (!obj.hasMetaAttr(MetaData.ATTR_IS_ABSTRACT, false)) return false
        val v = runCatching { obj.getMetaAttr(MetaData.ATTR_IS_ABSTRACT, false).value }.getOrNull()
        return when (v) {
            is Boolean -> v
            is String -> v.equals("true", ignoreCase = true)
            else -> false
        }
    }

    /**
     * Required iff explicit `@required: true` attribute is set on the field (inheritance
     * allowed); otherwise nullable. MVP heuristic — refined when richer required-detection
     * lands (see fr-003 spec).
     */
    /**
     * The field names [identity] addresses a row of [entity] by. A projection's identity
     * passes the base entity's key through, and an `@fields` it omits is DERIVED, so reading
     * `identity.fields` gives the BASE entity's field names: a key renamed on the projection
     * (`regNo` extending `Invoice.id`) then names a column the projection's table does not
     * have. The loader's own derivation ([ValidationPhase.computePassthroughKey]) finds the
     * projection's field; an explicit `@fields` must equal it, so that form is unchanged.
     */
    fun keyFields(entity: MetaObject, identity: MetaIdentity): List<String> {
        if (entity.subType == MetaObject.SUBTYPE_PROJECTION) {
            ValidationPhase.computePassthroughKey(entity, identity)?.let { return it }
        }
        return identity.fields
    }

    /** The first field of [entity]'s primary key (`id` when it declares none). */
    fun primaryKeyField(entity: MetaObject): String {
        // ADR-0039: identities are inheritable — RESOLVE via getIdentities(true).
        val primary = entity.getIdentities(true)
            .filterIsInstance<MetaIdentity>()
            .firstOrNull { it.isPrimary } ?: return "id"
        return keyFields(entity, primary).firstOrNull() ?: "id"
    }

    /**
     * True when [primary] has a single auto-generated key column — the exact rule
     * [KotlinExposedTableGenerator] uses for `autoIncrement()` / `gen_random_uuid()`.
     * A composite key is never store-generated by Exposed, so every column of it is supplied
     * by the caller (or its own column default).
     */
    fun isStoreGeneratedPrimaryKey(primary: MetaIdentity?): Boolean =
        primary != null && primary.isAutoGenerated && primary.fields.size == 1

    /**
     * True when [field] participates in its owner's ASSIGNED primary key — an
     * `identity.primary` carrying no `@generation` (or an explicit `assigned`) — and has
     * no `@default` or `@dbDefault` to fill it.
     *
     * Such a key is create-REQUIRED regardless of `@required`: a natural key or an
     * externally-issued id has no other source, so a create body omitting it can only
     * fail at the database. An `increment`/`uuid` key is the opposite — the server
     * supplies it, so it stays optional. A key carrying a `@default` also stays optional:
     * the column has that default.
     *
     * Mirrors the TS `assignedPkFieldNames` and Java's `isAssignedPrimaryKeyField`; gated
     * cross-port by the `assigned-pk-missing` case in `fixtures/validation-conformance`.
     */
    fun isAssignedPrimaryKeyField(field: MetaField<*>): Boolean {
        val owner = field.parent as? MetaObject ?: return false
        val pk = owner.primaryIdentity ?: return false
        if (isStoreGeneratedPrimaryKey(pk)) return false
        if (!pk.fields.contains(field.name)) return false
        return !DatabaseDefault.hasStartingValue(field)
    }

    /** True when [field] declares (or inherits, ADR-0039: resolving read) `@dbDefault`. */
    fun declaresDbDefault(field: MetaField<*>): Boolean = field.hasMetaAttr(MetaField.ATTR_DB_DEFAULT)

    /** True when the database works out [field]'s starting value: `@dbDefault`, or an old `@default` spelling. */
    fun isDatabaseFilled(field: MetaField<*>): Boolean = DatabaseDefault.expression(field) != null

    /**
     * The insert statement that writes [field] from `dto`. A database-filled column the caller left
     * out is not named, because a NULL sent for it would be stored in place of the default.
     */
    @JvmOverloads
    fun insertColumnLine(
        stmt: String,
        table: String,
        field: MetaField<*>,
        exposedApi: ExposedApi = ExposedApi.V0,
    ): String {
        val column = "$table.${KotlinNaming.safeColumnProperty(field.name, exposedApi)}"
        val prop = KotlinNaming.propertyIdent(field.name)
        val mayBeAbsent = isDatabaseFilled(field) && isNullableShapeProperty(field)
        return if (mayBeAbsent) "dto.$prop?.let { value -> $stmt[$column] = value }"
        else "$stmt[$column] = dto.$prop"
    }

    /**
     * True when [field] is SERVER-OWNED on create for [obj]: a component of [obj]'s
     * `increment`/`uuid` primary key (the store generates it), an `@autoSet` column (the
     * CRUD path stamps it, issue #203), or — on an object with a WRITABLE rest surface —
     * a `readOnly` or derived column (the create SECURITY skip never binds it). The caller
     * never supplies any of these, so a create body that omits one is correct — the
     * complement of [isAssignedPrimaryKeyField]. Judged against the entity being
     * generated, not `field.parent`: a key idiomatically lives on an abstract base and is
     * inherited through `extends`. A read-only projection keeps its non-null read shape:
     * it has no create body to relax for.
     *
     * Mirrors the Java port's `SERVER_OWNED_ON_CREATE` set (SpringControllerGenerator).
     */
    fun isServerOwnedOnCreate(field: MetaField<*>, obj: MetaObject): Boolean {
        val pk = obj.primaryIdentity
        if (isStoreGeneratedPrimaryKey(pk) && pk!!.fields.contains(field.name)) return true
        if (autoSetPolicy(field) != null) return true
        if (!com.metaobjects.generator.util.RestSurfaceGate.isWritable(obj)) return false
        return isReadOnlyMutability(field) || isDerivedField(field)
    }

    /**
     * True when [field] is a `field.enum` stored as its declared INTEGER (`@intValueMap`) rather
     * than its member symbol. Read resolving (ADR-0039) — the same test the Exposed table
     * generator applies when it emits the INTEGER `customEnumeration` column, so the column and
     * the filter that reads it cannot disagree.
     */
    fun isIntBackedEnum(field: MetaField<*>): Boolean =
        field is com.metaobjects.field.EnumField && field.hasMetaAttr(com.metaobjects.field.EnumField.ATTR_INT_VALUE_MAP)

    /**
     * FR-044: the generated enum class each derived enum field of a served report is typed
     * by, keyed by derived field name. A report gets no enum of its own: its enum field
     * carries the values of the field the dimension (or min/max measure) reads, and is typed
     * by THAT field's class, the one [KotlinEntityGenerator] emits for the entity the item
     * reads from. Without `@via` that is the report's `@from` entity (which is how a field
     * `@from` inherits from an abstract base still names a class that exists); with `@via` it
     * is the entity the `@of` reference names. [ReportShape.ofEntity] answers both, by the
     * rule that derived the field.
     *
     * The ONE answer for every generator that names the class: the Exposed table types the
     * column by it, the data class types the property by it, and the controller's int-backed
     * filter arm resolves a member through it. Three answers would be a row mapper that does
     * not compile.
     *
     * @throws GeneratorException naming the report and the item when the entity does not
     *   resolve. The shape resolved the same reference to derive the field, so a loaded model
     *   cannot reach this; it guards a tree built in code, where typing the column by a
     *   guessed class would compile against the wrong enum.
     */
    fun reportEnumClasses(
        shape: ReportShape,
        provided: Fr019SharedEnum.ProvidedEnumConfig,
    ): Map<String, com.metaobjects.generator.kotlin.writer.KotlinClassName> {
        val report = shape.report()
        val out = LinkedHashMap<String, com.metaobjects.generator.kotlin.writer.KotlinClassName>()
        for (f in shape.fields()) {
            if (f.typeSource !is com.metaobjects.field.EnumField) continue
            val item = "${f.role.wireName()} \"${f.name}\""
            // The entity the field is read from, by the rule that derived the field: nothing
            // about packages or @via is restated here.
            val owner = shape.ofEntity(f)
                ?: throw GeneratorException(
                    "report \"${report.shortName}\": its $item reads the enum \"${f.typeSourceKey()}\", and the " +
                        "entity that reference names does not resolve, so the generated column has no enum " +
                        "class to be typed by."
                )
            out[f.name] = KotlinTypeMapper.enumTypeName(f.typeSource, owner, provided)
                ?: throw GeneratorException(
                    "report \"${report.shortName}\": its $item is an enum with no generated enum class."
                )
        }
        return out
    }

    @Deprecated(
        "Pass the generator's Fr019SharedEnum.ProvidedEnumConfig.fromArgs(args) as a second argument, so a " +
            "@provided enum is typed by its configured class. Without it a @provided enum is named by the " +
            "class in its declaration's own package.",
    )
    fun reportEnumClasses(shape: ReportShape): Map<String, com.metaobjects.generator.kotlin.writer.KotlinClassName> =
        reportEnumClasses(shape, Fr019SharedEnum.ProvidedEnumConfig.DECLARATION_PACKAGE)

    @Deprecated(
        "Pass the generator's Fr019SharedEnum.ProvidedEnumConfig.fromArgs(args) as a third argument, so a " +
            "@provided enum is typed by its configured class. Without it a @provided enum is named by the " +
            "class in its declaration's own package.",
    )
    fun reportEnumClasses(obj: MetaObject, loader: MetaDataLoader): Map<String, com.metaobjects.generator.kotlin.writer.KotlinClassName> =
        reportEnumClasses(obj, loader, Fr019SharedEnum.ProvidedEnumConfig.DECLARATION_PACKAGE)

    /** [reportEnumClasses] for a report's read model; empty for any other object. */
    fun reportEnumClasses(
        obj: MetaObject,
        loader: MetaDataLoader,
        provided: Fr019SharedEnum.ProvidedEnumConfig,
    ): Map<String, com.metaobjects.generator.kotlin.writer.KotlinClassName> {
        val report = (obj as? ReportReadModel)?.report() ?: return emptyMap()
        return reportEnumClasses(ReportShape.of(report, loader.root), provided)
    }

    /**
     * Whether the generated data-class property for [field] is nullable (with a `null` default),
     * outside the TPH-base and write-through relaxations [KotlinEntityGenerator] layers on top.
     * The ONE rule for a value-shaped object's properties: [KotlinEntityGenerator] declares them
     * with it, and the extraction mirror's `toStrict()` ([KotlinExtractSchemaEmitter]) maps onto
     * them with it, so the two cannot disagree about whether a property may be null (ADR-0056).
     *
     * A `@dbDefault` field is nullable even when `@required`: the one data class is the create body
     * too, and a create leaves the field out for the database to fill. A `@required` field whose
     * `@default` holds an old spelling (`now()`) keeps its non-null type, so a model written before
     * `@dbDefault` regenerates to the same property types.
     */
    fun isNullableShapeProperty(field: MetaField<*>): Boolean =
        declaresDbDefault(field) || isNullableReadProperty(field)

    /** [isNullableShapeProperty] for a shape that is only read back: a `@required` column has a value there. */
    fun isNullableReadProperty(field: MetaField<*>): Boolean =
        !isRequiredField(field) && !originGuaranteedNonNull(field) && !isAssignedPrimaryKeyField(field)

    /**
     * #484 — a credential: the field carries `@secret: true` or declares (or inherits, ADR-0039:
     * resolving read) a child `view.password`. A credential is never returned by a generated read
     * route and never written by a generated write route.
     */
    fun isCredentialField(field: MetaField<*>): Boolean =
        com.metaobjects.field.CredentialFields.isCredential(field)

    /**
     * #484 — the field names of a served report that are credentials. A report column is DERIVED from its
     * `@of` field (a dimension attribute, or a min/max measure over it), and the derived field carries
     * only type-shaping attrs, so it loses the source's `view.password`; the credential is read off the
     * type source instead ([com.metaobjects.reporting.ReportShape.Field.typeSource], resolving accessors).
     * Takes the declared `object.report` or its read model.
     */
    fun reportCredentialNames(report: MetaObject): List<String> {
        val declared = (report as? com.metaobjects.reporting.ReportReadModel)?.report() ?: report
        return com.metaobjects.reporting.ReportShape.of(declared).fields()
            .filter { it.typeSource() != null && isCredentialField(it.typeSource()) }
            .map { it.name() }
    }

    /** #484 — `@formExclude: true` (resolving read): the field is not part of the write shape. */
    fun isFormExcluded(field: MetaField<*>): Boolean = resolvedBooleanAttr(field, ATTR_FORM_EXCLUDE)

    /** Resolving boolean read: a Boolean value, or the string "true" in any case. */
    private fun resolvedBooleanAttr(field: MetaField<*>, name: String): Boolean {
        if (!field.hasMetaAttr(name, true)) return false
        val raw = runCatching { field.getMetaAttr(name, true).value }.getOrNull()
        return when (raw) {
            is Boolean -> raw
            is String -> raw.equals("true", ignoreCase = true)
            else -> false
        }
    }

    /**
     * #484 — true when a generated create / PATCH / PUT route must IGNORE the field (strip it, never
     * reject it): `@formExclude` or a credential. The application's own repository still writes it.
     */
    fun isApiWriteDenied(field: MetaField<*>): Boolean = isFormExcluded(field) || isCredentialField(field)

    private const val ATTR_FORM_EXCLUDE = "formExclude"

    fun isRequiredField(field: MetaField<*>): Boolean = resolvedBooleanAttr(field, MetaField.ATTR_REQUIRED)

    /**
     * The `@autoSet` policy of [field] — [AUTO_SET_ON_CREATE] / [AUTO_SET_ON_UPDATE] — or null
     * when the field is not auto-set (issue #203). Read RESOLVING (ADR-0039, `includeParentData
     * = true`): `@autoSet` is idiomatically declared once on a shared base entity's
     * `createdAt`/`updatedAt` and inherited by every concrete entity via `extends`, so a field
     * that inherits the marker must still be stamped. Only the two recognized policy strings are
     * returned; any other value is treated as absent.
     */
    fun autoSetPolicy(field: MetaField<*>): String? {
        if (!field.hasMetaAttr(MetaField.ATTR_AUTO_SET, true)) return null
        val raw = runCatching { field.getMetaAttr(MetaField.ATTR_AUTO_SET, true).value }.getOrNull()
        return when (raw) {
            AUTO_SET_ON_CREATE, AUTO_SET_ON_UPDATE -> raw as String
            else -> null
        }
    }

    /**
     * True iff [field] is a temporal subtype (`field.date` / `field.time` / `field.timestamp`) —
     * the only subtypes `@autoSet` stamping applies to. The registry constrains `@autoSet` to
     * these subtypes; this guard keeps the generated `now()` well-typed (every temporal Kotlin
     * type — `Instant`/`LocalDate`/`LocalTime`/`LocalDateTime` — has a static `now()`), so a
     * stray `@autoSet` on a non-temporal field is ignored rather than emitting non-compiling code.
     */
    fun isTemporalField(field: MetaField<*>): Boolean =
        field is DateField || field is TimeField || field is TimestampField

    /**
     * True iff [field] should be CRUD-stamped: it carries a recognized [autoSetPolicy] AND is a
     * [temporal][isTemporalField] subtype. The single predicate the repository generator branches
     * on so the "which columns does the CRUD layer own" decision has one definition (issue #203).
     */
    fun isAutoSetField(field: MetaField<*>): Boolean =
        isTemporalField(field) && autoSetPolicy(field) != null

    /**
     * #195 — true iff [field]'s value is derived by an `origin.aggregate` whose `@agg` is one of
     * the COALESCE-guaranteed-non-null reducers: `any`/`all` (a boolean quantifier, empty set →
     * `false`/`true` — never null) or `collect` (an array rollup, empty set → `[]` — never null).
     * A projection/read-model field so derived is non-null in the synthesized view EVEN WHEN it is
     * not `@required`, so its generated Kotlin type (data-class property AND Exposed view column)
     * must be non-null — the analog of the TypeScript `originGuaranteedNonNull` predicate that joins
     * `isRequired()` in the column mapper's not-null decision. `origin.first` (empty related set →
     * null) and `origin.computed` (expression-dependent) are deliberately NOT here — they keep the
     * conservative nullable default.
     *
     * ADR-0039/ADR-0029: `origin.*` never inherits, so this reads the field's OWN children
     * (`field.children`).
     */
    fun originGuaranteedNonNull(field: MetaField<*>): Boolean {
        val origin = field.children.filterIsInstance<AggregateOrigin>().firstOrNull() ?: return false
        return origin.agg == MetaOrigin.AGG_ANY ||
            origin.agg == MetaOrigin.AGG_ALL ||
            origin.agg == MetaOrigin.AGG_COLLECT
    }

    /**
     * Convert a camelCase identifier to snake_case for use as a physical SQL column name.
     *
     * Used by [KotlinExposedTableGenerator] so the column-name string argument matches the
     * snake_case convention nearly every Postgres schema uses, while the Kotlin property name
     * stays camelCase (Kotlin convention). Examples:
     * ```
     * camelToSnake("displayName") == "display_name"
     * camelToSnake("htmlContent") == "html_content"
     * camelToSnake("id")          == "id"
     * camelToSnake("userId")      == "user_id"
     * camelToSnake("URLPath")     == "url_path"   // leading run of caps treated as one word
     * ```
     *
     * The algorithm inserts `_` before any uppercase letter that is preceded by either a
     * lowercase letter OR by another uppercase letter immediately followed by a lowercase
     * letter (the second rule splits "URLPath" into "url_path" rather than "u_r_l_path").
     * The whole result is then lowercased. Non-ASCII letters are passed through unchanged.
     */
    /**
     * The project's column-naming strategy: how a field with NO explicit `@column`
     * becomes a physical column name.
     *
     * ADR-0058 — one project setting now (`naming.columns` in `.metaobjects/config.json`),
     * read from the loaded root ([PhysicalNaming.of]), the SAME rule the Java runtime's
     * `ObjectManagerDB` resolves through. The two JVM ports used to disagree AND each
     * configured its own rule separately (this one via a generator arg defaulting
     * `snake_case`, that one via a runtime setter defaulting `literal`); neither configures
     * anything of its own any more, so they cannot disagree. [DEFAULT_COLUMN_NAMING] is the
     * ultimate fallback for a node with no loaded root at all.
     */
    const val COLUMN_NAMING_SNAKE_CASE: String = ColumnNaming.SNAKE_CASE
    const val COLUMN_NAMING_LITERAL: String = ColumnNaming.LITERAL
    const val COLUMN_NAMING_KEBAB_CASE: String = ColumnNaming.KEBAB_CASE
    const val COLUMN_NAMING_PASCAL: String = ColumnNaming.PASCAL
    const val DEFAULT_COLUMN_NAMING: String = COLUMN_NAMING_SNAKE_CASE

    /**
     * REMOVED (ADR-0058, 1.1.0) — the pom `<args><columnNaming>` generator arg. Kept as a
     * named constant only so every generator's refusal (`hasArg(ARG_COLUMN_NAMING)`) names
     * the same key; see [ColumnNaming.removedConfigurationMessage].
     */
    const val ARG_COLUMN_NAMING: String = "columnNaming"

    /**
     * Generator arg gating [KotlinExposedTableGenerator]'s substitution of the table-name
     * and column-name string literals for `<Entity>Names.NAME` /
     * `<Entity>Names.<FIELD>_COLUMN` constant references. A PRESENCE guard ("is the names
     * artifact in this run"), never a divergence/equality guard — see [primaryRdbSource].
     *
     * Aliased to the shared SPI constant rather than respelled, because the party that
     * SETS it is not in this module: the Maven mojo derives it from the run's generator
     * set via [com.metaobjects.generator.EmitsPhysicalNameConstants], so a full suite gets
     * the constants with no project configuration and a narrowed suite that drops the
     * names generator falls back to literals rather than referencing a type nothing
     * generated. Two spellings of one arg name is exactly how that wiring would silently
     * stop working.
     *
     * The default stays "false" for a caller that builds a generator directly and never
     * goes through that derivation.
     */
    const val ARG_USE_NAMES: String = EmitsPhysicalNameConstants.ARG_USE_NAMES

    /**
     * Apply a column-naming strategy — a built-in or one the application registered in
     * [com.metaobjects.database.NamingStrategies] (ADR-0058 Amendment 1) — to a bare name.
     */
    fun applyColumnNamingStrategy(name: String, strategy: String): String =
        ColumnNaming.apply(name, strategy)

    /**
     * THE physical column name for a field: its explicit `@column` when present, else
     * `field.name` through the project's strategy.
     *
     * Every column-name string this port emits goes through here. It used to be a bare
     * [camelToSnake] of the field name at each site, which discarded `@column`
     * entirely — so a field declaring one bound the WRONG column at runtime, silently.
     *
     * ADR-0039: read RESOLVING — `@column` may be inherited through `extends`.
     */
    fun resolveColumnName(field: MetaField<*>, strategy: String = PhysicalNaming.of(field).columns()): String =
        ColumnNaming.resolve(field, strategy)

    fun camelToSnake(name: String): String {
        if (name.isEmpty()) return name
        val sb = StringBuilder(name.length + 4)
        for (i in name.indices) {
            val c = name[i]
            if (i > 0 && c.isUpperCase()) {
                val prev = name[i - 1]
                val next = if (i + 1 < name.length) name[i + 1] else null
                // Insert underscore between [lower|digit][Upper] (standard camelCase boundary)
                // OR between [Upper][Upper][lower] (acronym → word boundary, e.g. URLPath → URL_Path)
                if (prev.isLowerCase() || prev.isDigit() ||
                    (prev.isUpperCase() && next != null && next.isLowerCase())) {
                    sb.append('_')
                }
            }
            sb.append(c.lowercaseChar())
        }
        return sb.toString()
    }

    /**
     * The sortable fields of [entity], in declaration order: `@sortable: true`, or no `@sortable`
     * and `@filterable: true`. Never a credential, an array, or a field with no scalar column.
     * Lives on [KotlinGenUtil] (engine surface) so both the filter-allowlist and controller
     * generators read one rule without an ejected controller depending on another generator.
     */
    fun sortableFields(entity: MetaObject, credentials: Collection<String>): List<MetaField<*>> =
        columnFields(entity).filter { f ->
            f !is ObjectField && f !is com.metaobjects.field.MapField && !f.isArrayType &&
                !KotlinTypeMapper.isJsonbOpenBag(f) && f.name !in credentials &&
                (boolAttr(f, MetaField.ATTR_SORTABLE) ?: (boolAttr(f, "filterable") == true))
        }

    /** [field]'s `@sortable.defaultOrder` when it is `asc` or `desc`. */
    fun sortDefaultOrder(field: MetaField<*>): String? {
        if (!field.hasMetaAttr(MetaField.ATTR_SORTABLE_DEFAULT_ORDER, true)) return null
        return field.getMetaAttr(MetaField.ATTR_SORTABLE_DEFAULT_ORDER, true).valueAsString.takeIf { it == "asc" || it == "desc" }
    }

    /** The emitted `ListSortRule(...)` expression for [field]; [entityTextCases] applies to text columns only. */
    fun sortRuleExpr(field: MetaField<*>, entityTextCases: List<String>): String {
        val order = sortDefaultOrder(field)
        val casesArg = if (entityTextCases.isNotEmpty() && RestSurfaceGate.isTextSortField(field)) {
            "textSortCases = setOf(${entityTextCases.joinToString(", ") { "\"$it\"" }})"
        } else null
        // `@jsonName`: the parser answers by the model name.
        val modelName = if (KotlinNaming.fieldNamesOf(field).json != field.name) "modelName = ${KotlinWriter.str(field.name)}" else null
        return "ListSortRule(${listOfNotNull(order?.let { "\"$it\"" }, casesArg, modelName).joinToString(", ")})"
    }

    private fun boolAttr(field: MetaField<*>, attr: String): Boolean? {
        if (!field.hasMetaAttr(attr, true)) return null
        return when (val raw = runCatching { field.getMetaAttr(attr, true).value }.getOrNull()) {
            is Boolean -> raw
            is String -> raw.equals("true", ignoreCase = true)
            else -> false
        }
    }

    /**
     * ADR-0075: resolved reserved write-group ("create" or "update") for an entity.
     * [explicit] is true iff an effective `group.views` named [verb] exists (own or inherited).
     * [allowedFields] is non-null iff [explicit] is true (distinct field names from the group).
     * [viewValidatorsByField] collects validators under each resolved view (first entry wins
     * when a field appears more than once in the group).
     */
    data class WriteGroupResolution(
        val explicit: Boolean,
        val allowedFields: Set<String>?,
        val viewValidatorsByField: Map<String, List<com.metaobjects.validator.MetaValidator>>,
    ) {
        fun hasViewValidators(): Boolean = viewValidatorsByField.isNotEmpty()
    }

    /** Resolve the reserved `"create"` or `"update"` view group on [entity] (ADR-0075). */
    fun resolveWriteGroup(entity: MetaObject, verb: String): WriteGroupResolution {
        val explicit = com.metaobjects.screens.MetaGroups.group(entity, verb) != null
        val allowed = if (explicit) LinkedHashSet<String>() else null
        val viewValidators = LinkedHashMap<String, List<com.metaobjects.validator.MetaValidator>>()
        val seenFields = HashSet<String>()
        for (entry in com.metaobjects.screens.MetaGroups.groupViews(entity, verb)) {
            val fieldNode = entry.field() ?: continue
            val fn = fieldNode.shortName
            if (!seenFields.add(fn)) continue // §3.3: first entry wins
            allowed?.add(fn)
            val viewNode = entry.view() ?: continue
            val vals = com.metaobjects.screens.MetaGroups.effectiveChildrenInOrder(viewNode)
                .filterIsInstance<com.metaobjects.validator.MetaValidator>()
            if (vals.isNotEmpty()) viewValidators[fn] = vals
        }
        return WriteGroupResolution(explicit, allowed, viewValidators)
    }

    /** True when [validators] contains a `validator.required`. */
    fun hasRequiredValidator(validators: List<com.metaobjects.validator.MetaValidator>?): Boolean =
        validators?.any { it is com.metaobjects.validator.RequiredValidator } == true

    /**
     * ADR-0075 §7.3: when a concrete writable entity declares an explicit `"create"` group,
     * refuse at codegen if any required caller-supplied field is omitted with no default or
     * generated value.
     */
    fun checkCreateGroupRequiredFields(
        entity: MetaObject,
        createGroup: WriteGroupResolution,
        discriminatorField: String? = null,
    ) {
        val allowed = createGroup.allowedFields ?: return
        if (!createGroup.explicit) return
        if (isAbstractEntity(entity)) return
        if (!com.metaobjects.generator.util.RestSurfaceGate.isWritable(entity)) return
        val pk = entity.primaryIdentity
        val generatedPks = if (isStoreGeneratedPrimaryKey(pk)) pk!!.fields.toSet() else emptySet()
        for (f in entity.metaFields) {
            if (f.name in allowed) continue
            if (f.name in generatedPks) continue
            if (discriminatorField != null && f.name == discriminatorField) continue
            if (isAutoSetField(f)) continue
            if (isReadOnlyMutability(f)) continue
            if (isDerivedField(f)) continue
            if (isApiWriteDenied(f)) continue
            if (DatabaseDefault.hasStartingValue(f)) continue
            val hasReqVal = com.metaobjects.screens.MetaGroups.effectiveChildrenInOrder(f)
                .any { it is com.metaobjects.validator.RequiredValidator }
            val required = isRequiredField(f) || hasReqVal || isAssignedPrimaryKeyField(f)
            if (required) {
                throw GeneratorException(
                    "Entity \"${entity.shortName}\" omits required field \"${f.name}\" from its \"create\" group " +
                        "with no default or generated value."
                )
            }
        }
    }
}
