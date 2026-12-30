package com.metaobjects.generator.kotlin

// Eject note (ADR-0034, JVM eject design): these siblings stay in
// com.metaobjects.generator.kotlin when this generator is copied out via
// `mvn metaobjects:eject` and its own package is renamed — an explicit import, not
// same-package bare-name resolution, is what keeps the ejected copy compiling.
import org.slf4j.LoggerFactory
import com.metaobjects.generator.kotlin.KotlinGenUtil
import com.metaobjects.generator.kotlin.KotlinNaming
import com.metaobjects.generator.kotlin.PackageMapping
import com.metaobjects.generator.kotlin.writer.KotlinWriter

import com.metaobjects.generator.EmitsPhysicalNameConstants
import com.metaobjects.generator.GeneratorException
import com.metaobjects.generator.GeneratorIOWriter
import com.metaobjects.generator.direct.MultiFileDirectGeneratorBase
import com.metaobjects.generator.util.GeneratedFileWriter
import com.metaobjects.generator.util.GeneratorUtil
import com.metaobjects.generator.util.RestSurfaceGate
import com.metaobjects.generator.util.RuleNamesWalk
import com.metaobjects.reporting.ReportReadModel
import com.metaobjects.reporting.ReportShape
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.loader.References
import com.metaobjects.`object`.MetaObject
import com.metaobjects.MetaData
import com.metaobjects.MetaDataException
import com.metaobjects.field.MetaField
import com.metaobjects.source.MetaSource
import com.metaobjects.systems.SystemsConstants
import com.metaobjects.systems.SystemsNode
import java.io.OutputStream
import java.io.PrintWriter
import java.nio.file.Path
import java.nio.file.Paths

/**
 * Generator: one `<Entity>Names.kt` per object — GENERATED name `const val`s a hand-written
 * consumer references instead of a string literal, and whose physical names
 * [KotlinExposedTableGenerator] / [KotlinStoredProcGenerator] bind against instead of
 * re-deriving the same names independently.
 *
 * Every file carries the object's short name (`NAME`), its full name (`FULL_NAME`) and its field
 * names. An object with a declared (or inherited) primary `source.rdb`, and a report a view
 * serves, also carries its physical database names. An object nothing stores (a value object, a
 * report no view serves, an entity or projection with no source) carries no source, column or key
 * member: #248, participation in the database derives from a declared source, never from the
 * object subtype. An abstract object has a file only when a stored object extends it or it
 * declares a primary source itself.
 *
 * ## The artifact MIRRORS THE METADATA TREE
 *
 * It used to be flat, and one member carried the cost. `NAME` held a table, a view and a
 * stored procedure depending on the object, told apart only by a sibling `KIND`, and in
 * none of them did it hold the object's own name. Every node now carries its own `TYPE`,
 * `SUB_TYPE` and `NAME`, and a physical name sits under the member that says what it IS —
 * `SOURCE_PRIMARY_TABLE`, `SOURCE_REPLICA_VIEW`, `SOURCE_PRIMARY_PROC` — spelled from
 * `MetaSource.PHYSICAL_NAME_ATTR_BY_KIND`, the metamodel's own FR-016/ADR-0018 alias map.
 *
 * Sources are keyed by effective `@role`, and that is what finally gives a WRITE-THROUGH
 * entity's replica view a member of its own. It declares two physical names, the artifact
 * carried one, and [KotlinExposedTableGenerator]'s read-view call had nothing to reference
 * — so it emitted the second in full, under a comment saying there was deliberately no
 * slot for it. There is one now.
 *
 * `TYPE`/`SUB_TYPE` are on every node but a FIELD, and the exception is the point rather
 * than an oversight: a field's subType does not change what its column denotes, while an
 * object's decides table-vs-view and an identity's decides unique-vs-not — ADR-0040 put
 * uniqueness in the type rather than in an attribute, so `IDENTITY_<N>_SUB_TYPE` is the
 * only thing telling a unique alternate key from a non-unique lookup. Fields keep the
 * `<UPPER>_FIELD` / `<UPPER>_COLUMN` pair they always had.
 *
 * `READ_ONLY` is REMOVED rather than relocated. It was never metadata — it is a derivation
 * over `@kind` (`MetaSource.isReadOnly()`) — and a sweep of all five ports found zero
 * consumers, generated or hand-written. A reader who wants read-only-ness asks
 * `SOURCE_<ROLE>_KIND`.
 *
 * ## Shape
 *
 * `const val`, mirroring the shape [KotlinStoredProcGenerator] already emits and consumes
 * for `PROC_NAME`. `const` is legal only on String/primitive properties, never a `Map`, so
 * `COLUMNS_BY_FIELD` is a plain `val` — the same reason [KotlinFilterAllowlistGenerator]'s
 * `FIELDS` is `val`, not `const val`.
 *
 * Mirrors the shipped C# `NamesGenerator` / `CSharpNaming.ResolveObjectNames`, the Java
 * `SpringNamesGenerator` and the TS reference (`codegen-ts/src/names.ts` +
 * `templates/names-decl.ts`) member for member, with Kotlin casing (SCREAMING_SNAKE
 * members instead of PascalCase).
 *
 * Because this class carries [EmitsPhysicalNameConstants], a run that includes it turns
 * that substitution ON without any project configuration; a run that narrows the suite and
 * drops it goes back to literals rather than emitting a reference to a type nothing
 * generated.
 *
 * Args:
 *  - `outputDir` (required): output directory root.
 *
 * `columnNaming` is REMOVED (ADR-0058, 1.1.0) — column naming is `naming.columns` in
 * `.metaobjects/config.json` now, read from the loaded root
 * ([com.metaobjects.database.PhysicalNaming.of]), the SAME rule [KotlinExposedTableGenerator]
 * resolves, so the column this artifact declares and the column that generator binds
 * through cannot disagree any more.
 */
open class KotlinNamesGenerator :
    MultiFileDirectGeneratorBase<MetaObject>(), EmitsPhysicalNameConstants {

    override fun getFilterClass(): Class<MetaObject> = MetaObject::class.java

    override fun execute(loader: MetaDataLoader) {
        parseArgs()
        // ADR-0058 — the pom generator arg is REMOVED; refuse by name.
        if (hasArg(KotlinGenUtil.ARG_COLUMN_NAMING)) {
            throw GeneratorException(com.metaobjects.database.ColumnNaming.removedConfigurationMessage(
                "the columnNaming generator arg in pom.xml", getArg(KotlinGenUtil.ARG_COLUMN_NAMING)))
        }
        val outRoot = Paths.get(outDir.absolutePath)
        val strategy = com.metaobjects.database.PhysicalNaming.of(loader.root).columns()
        // Pass 1 — every object that participates in the database (#248).
        val emitted = mutableSetOf<String>()
        val ownObjects = GeneratorUtil.ownMetaObjects(loader)
        for (entity in ownObjects) {
            if (!isSelected(entity)) continue
            // FR-044: a served report (a view-backed one) gets a names artifact built from its
            // READ MODEL, so the derived columns have constants for hand-written SQL over the
            // view to use; its Exposed table still binds by literal. A report that is not
            // served has no view, so pass 3 writes its names alone.
            if (GeneratorUtil.isReport(entity)) {
                if (RestSurfaceGate.isServedReport(entity) &&
                    emit(ReportReadModel.of(entity), outRoot, strategy)) emitted += entity.name
                continue
            }
            if (emit(entity, outRoot, strategy)) emitted += entity.name
        }
        // Pass 2 — the abstract bases those participants EXTEND, each carrying the columns
        // it declares so a child states them once rather than restating its parent's.
        //
        // Reached by walking UP from a participant, never by scanning for abstracts: that is
        // what keeps #248 intact. A sourceless object nothing persistable extends — an
        // `object.value`, say — is not reached, so it acquires no column and no phantom
        // participation.
        for (entity in GeneratorUtil.ownMetaObjects(loader)) {
            if (entity.name !in emitted) continue
            emitAncestors(entity, emitted, outRoot, strategy)
        }
        // Pass 3 — every other object: its names and its field names, nothing physical.
        emitUnstored(ownObjects, emitted, outRoot, strategy)
        // Pass 4 — per own `system.software`: `<System>Jobs.kt` when it has a scheduled
        // `app.job`, `<System>Resources.kt` when it has a resource.
        emitSystems(loader, outRoot)
    }

    private fun emitAncestors(obj: MetaObject, emitted: MutableSet<String>, outRoot: Path, strategy: String) {
        var sup = KotlinGenUtil.namesArtifactSuperOf(obj)
        while (sup != null) {
            // Already emitted, and so is everything above it.
            if (!emitted.add(sup.name)) break
            // "Fragment" means "declares no source", DERIVED rather than asserted:
            // this walk reaches a TPH base, which owns the shared table, and a
            // fragment renders no source constants at all.
            emit(sup, outRoot, strategy, fragment = KotlinGenUtil.primaryRdbSource(sup) == null)
            sup = KotlinGenUtil.namesArtifactSuperOf(sup)
        }
    }

    private fun emitUnstored(
        ownObjects: Collection<MetaObject>, emitted: MutableSet<String>, outRoot: Path, strategy: String,
    ) {
        // Read from the whole model, never from what this run selected: what a file holds must
        // not depend on the selection.
        val ancestors = mutableSetOf<String>()
        for (entity in ownObjects) {
            if (GeneratorUtil.isReport(entity) || !hasPrimarySource(entity)) continue
            var sup = KotlinGenUtil.namesArtifactSuperOf(entity)
            while (sup != null && ancestors.add(sup.name)) sup = KotlinGenUtil.namesArtifactSuperOf(sup)
        }
        for (obj in ownObjects) {
            // Code names an abstract object only through the objects that extend it.
            if (!isSelected(obj) || GeneratorUtil.isAbstract(obj) || obj.name in emitted) continue
            // A stored object's constants reference this one's, so it is that object's column fragment.
            if (obj.name in ancestors) {
                emitted += obj.name
                emit(obj, outRoot, strategy, fragment = true)
                emitAncestors(obj, emitted, outRoot, strategy)
            } else {
                emitNamesOnly(obj, outRoot)
            }
        }
    }

    /**
     * Whether a table or view holds [obj]. It asks without the refusal
     * [KotlinGenUtil.primaryRdbSource] makes, so an object this run did not select cannot fail it.
     */
    private fun hasPrimarySource(obj: MetaObject): Boolean =
        obj.getSources(true).any { it.isRdb && MetaSource.ROLE_PRIMARY == it.role }

    /**
     * The object for a model object nothing stores: its names and its field names, inherited ones
     * included. It references no base, because its base has no artifact of its own.
     */
    protected open fun emitNamesOnly(obj: MetaObject, outRoot: Path) {
        if (nameIsTaken(obj)) return
        val (pkg, shortName) = PackageMapping.splitFqn(obj.name)
        val className = KotlinNaming.namesObjectName(shortName)
        val members = selfMembers(obj.type, obj.subType, obj.shortName, obj.name).toMutableList()
        try {
            for (field in fieldNamesOnly(obj)) {
                members += NameConst(
                    "${KotlinNaming.namesMember(field)}_FIELD", field, "${obj.shortName}.fields.$field", "fields")
            }
            refuseCollidingMembers(obj, members)
        } catch (e: MetaDataException) {
            LOG.warn("names: {}: no names file is written: {}", obj.name, e.message)
            return
        }
        val w = KotlinWriter().packageName(pkg)
        w.doc("GENERATED — the names of $shortName and its fields. No table holds it.")
        w.block("object $className {") { writeConstants(w, members) }
        GeneratedFileWriter.write(outRoot.resolve(pkg.replace('.', '/')).resolve("$className.kt"), w.toString())
    }

    /** Resolved field names, sorted; a report's come from its derived shape. */
    private fun fieldNamesOnly(obj: MetaObject): List<String> =
        (if (GeneratorUtil.isReport(obj)) ReportShape.of(obj).fields().map { it.name() }
         else obj.metaFields.map { it.name }).sorted()

    /**
     * True, with a warning, when the model already holds a type of this object's name in the same
     * package: an object or a shared enum that is itself called `AddressNames`. Its file was there
     * first, so the new one gives way.
     */
    private fun nameIsTaken(obj: MetaObject): Boolean {
        val taken = KotlinNaming.namesObjectName(obj.name)
        val clash = obj.loader.root.children.any { (it is MetaObject || it is MetaField<*>) && it.name == taken }
        if (clash) {
            LOG.warn("names: {}: no names file is written, because {} already gives the name \"{}\" in the " +
                "same package. Rename one.", obj.name, taken, KotlinNaming.namesObjectName(obj.shortName))
        }
        return clash
    }

    private fun emitSystems(loader: MetaDataLoader, outRoot: Path) {
        for (system in RuleNamesWalk.systems(loader)) {
            val jobs = system.children.filter { child ->
                child.type == SystemsConstants.TYPE_APP &&
                    child.subType == SystemsConstants.APP_SUBTYPE_JOB &&
                    nonEmptyStringAttr(child, SystemsConstants.APP_ATTR_SCHEDULE) != null
            }
            val resources = system.children.filter { it.type == SystemsNode.TYPE_RESOURCE }
            if (jobs.isNotEmpty()) writeSystemJobs(system, jobs, outRoot)
            if (resources.isNotEmpty()) writeSystemResources(loader, system, resources, outRoot)
        }
    }

    /** The model address of a system's child: a member it inherits is named by the system that has it. */
    private fun childFullName(system: MetaData, child: MetaData): String = "${system.name}.${child.shortName}"

    private fun systemMember(child: MetaData): String =
        KotlinNaming.namesMember(child.shortName).let { if (it[0].isDigit()) "_$it" else it }

    /** The `<System>Resources` object: each declared resource's name, kind and full name. */
    private fun writeSystemResources(
        loader: MetaDataLoader, system: MetaData, resources: List<MetaData>, outRoot: Path,
    ) {
        val (pkg, shortName) = PackageMapping.splitFqn(system.name)
        val objectName = "${pascalIdent(shortName)}Resources"
        val owner = RuleNamesWalk.ownerOf(loader.root, References.effectivePackageOf(system), objectName)
        if (owner != null) {
            LOG.warn("names: {}: no resources file is written, because {} already gives the name \"{}\" in the " +
                "same package. Rename one.", system.name, owner, objectName)
            return
        }
        val w = KotlinWriter().packageName(pkg)
        w.doc("GENERATED — resources of system $shortName: name, kind and full name.")
        w.block("object $objectName {") {
            val constants = RuleNamesWalk.Members("${system.name} resources")
            for (resource in resources) {
                val node = "resource '${resource.shortName}'"
                val member = systemMember(resource)
                w.blank()
                w.line("const val ${constants.add("${member}_NAME", node)}: String = ", KotlinWriter.str(resource.shortName))
                w.line("const val ${constants.add("${member}_KIND", node)}: String = ", KotlinWriter.str(resource.subType))
                w.line("const val ${constants.add("${member}_FULL_NAME", node)}: String = ",
                    KotlinWriter.str(childFullName(system, resource)))
            }
        }
        GeneratedFileWriter.write(outRoot.resolve(pkg.replace('.', '/')).resolve("$objectName.kt"), w.toString())
    }

    private fun nonEmptyStringAttr(node: MetaData, attrName: String): String? {
        if (!node.hasMetaAttr(attrName)) return null
        val v = node.getMetaAttr(attrName).value
        return if (v is String && v.isNotEmpty()) v else null
    }

    private fun pascalIdent(raw: String): String {
        val sb = StringBuilder()
        var cap = true
        for (c in raw) {
            if (!c.isLetterOrDigit()) {
                cap = true
                continue
            }
            sb.append(if (cap) c.uppercaseChar() else c)
            cap = false
        }
        if (sb.isEmpty()) return "_"
        if (sb[0].isDigit()) sb.insert(0, '_')
        return sb.toString()
    }

    private fun writeSystemJobs(system: MetaData, jobs: List<MetaData>, outRoot: Path) {
        val (pkg, shortName) = PackageMapping.splitFqn(system.name)
        val objectName = "${pascalIdent(shortName)}Jobs"
        val seen = linkedMapOf<String, String>()

        val w = KotlinWriter().packageName(pkg)
        w.doc("GENERATED — scheduled jobs of system $shortName: name, cron schedule, time zone and full name.")
        w.block("object $objectName {") {
            val constants = RuleNamesWalk.Members("${system.name} jobs")
            for (job in jobs) {
                w.line("const val ${constants.add("${systemMember(job)}_FULL_NAME", "job '${job.shortName}'")}: String = ",
                    KotlinWriter.str(childFullName(system, job)))
            }
            for (job in jobs) {
                val jobName = job.shortName
                val member = pascalIdent(jobName)
                val prev = seen.putIfAbsent(member, jobName)
                if (prev != null) {
                    throw GeneratorException(
                        "${system.name}: jobs '$prev' and '$jobName' both yield the nested object '$member'. Rename one."
                    )
                }
                val schedule = requireNotNull(nonEmptyStringAttr(job, SystemsConstants.APP_ATTR_SCHEDULE))
                val tz = nonEmptyStringAttr(job, SystemsConstants.APP_ATTR_TIME_ZONE) ?: UTC_TIME_ZONE
                w.blank()
                w.block("object $member {") {
                    w.line("const val NAME: String = ", KotlinWriter.str(jobName))
                    w.line("const val SCHEDULE: String = ", KotlinWriter.str(schedule))
                    w.line("const val TIME_ZONE: String = ", KotlinWriter.str(tz))
                }
            }
        }
        GeneratedFileWriter.write(outRoot.resolve(pkg.replace('.', '/')).resolve("$objectName.kt"), w.toString())
    }

    /**
     * One emitted constant: its member name, the string it holds, the node path it came
     * from, and the collection it belongs to.
     *
     * [path] is what a collision is reported against — two DISTINCT nodes yielding one
     * member — and [section] exists only so the emitted file keeps the tree's shape
     * visually, one blank line between the object's own identity, its sources, its fields,
     * its identities and its indexes. Neither is read as data.
     */
    protected data class NameConst(
        val member: String,
        val value: String,
        val path: String,
        val section: String,
        /** A flattened value object's member column: left out, not refused, when it collides. */
        val flattened: Boolean = false,
        /** The one-line comment written above the constant, if any. */
        val doc: String? = null,
    )

    /**
     * The flattened-member constants of [names] that would share a name with another
     * constant of the same object — a field `shipToStreet` beside the member `street` of a
     * flattened `shipTo`. They are left out, with a warning, rather than refused: such a model
     * generated before member constants existed, and every other constant it had is still
     * emitted. Computed over the WHOLE resolved set, so an object and its base agree.
     */
    protected fun collidingFlattenedMembers(names: KotlinGenUtil.KotlinObjectNames): Set<String> {
        val raw = rawMembersOf(names, all = true)
        val taken = raw.filter { !it.flattened }.mapTo(mutableSetOf()) { it.member }
        return raw.filter { it.flattened && !taken.add(it.member) }.mapTo(sortedSetOf()) { it.member }
    }

    /** @return true when a file was written. */
    protected open fun emit(
        entity: MetaObject,
        outRoot: Path,
        strategy: String,
        fragment: Boolean = false,
    ): Boolean {
        // #248: participation derives from a declared/inherited primary source, never
        // from the object subtype — never gate on isEntity()/abstract/etc.
        // resolveObjectNames returns null when none exists.
        val names = (if (fragment) KotlinGenUtil.resolveSuperFragmentNames(entity, strategy)
                     else KotlinGenUtil.resolveObjectNames(entity, strategy)) ?: return false

        val (pkg, shortName) = PackageMapping.splitFqn(entity.name)
        val className = KotlinNaming.namesObjectName(shortName)

        // Kotlin has no static inheritance: a subclass's companion does NOT inherit the
        // base's members, and an `object` cannot extend another `object` at all. So an
        // artifact with a super re-exports the inherited constants BY REFERENCE rather than
        // restating their literals — one spelling of each physical name, which is the whole
        // guarantee. (C# and Java use real class inheritance; the emitted shape differs per
        // language, the guarantee does not.)
        val superObj = names.superObject
        val superRef: String? = superObj?.let {
            val (supPkg, supShort) = PackageMapping.splitFqn(it.name)
            val obj = KotlinNaming.namesObjectName(supShort)
            if (supPkg == pkg || supPkg.isEmpty()) obj else "$supPkg.$obj"
        }

        val resolved = membersOf(names, all = true)
        val own = membersOf(names, all = false)
        for (skipped in collidingFlattenedMembers(names)) {
            LOG.warn("names: {}: the flattened column constant {} would share its name with another " +
                "constant of the object, so it is not emitted. Rename the field or the value-object " +
                "member to get it.", entity.name, skipped)
        }

        // Two nodes whose SCREAMING_SNAKE member forms collide would emit duplicate const
        // members. Kotlin would refuse to compile it, but the error would name a generated
        // file and read as a codegen bug. Fail here, naming the model instead.
        //
        // Checked over the WHOLE resolved member set, never just what this object declares:
        // once a child stopped restating its inherited constants, an own-only check could no
        // longer see a collision that spans the `extends` boundary — and here the two
        // constants land in the SAME object (the child re-exports the inherited one under
        // its own name), so the emitted file would not even compile, blaming a generated
        // file for a model problem.
        //
        // Over the WHOLE member set rather than per collection, too, because the emitted
        // object has ONE flat namespace — a per-collection check would be four checks that
        // each pass while the file still fails to compile. What keeps the collections from
        // colliding with EACH OTHER is not this call but the member prefix, which is derived
        // from the node's own metamodel type (`IDENTITY_`, `INDEX_`, `SOURCE_`) rather than
        // chosen: an identity and an index of the same name land under different prefixes by
        // construction. What this catches beyond fields is two nodes of the SAME type whose
        // names snake-fold together — `by_name` and `byName`, both `IDENTITY_BY_NAME_*`.
        refuseCollidingMembers(entity, resolved)

        val declared = if (superRef == null) resolved else own
        val declaredMembers = declared.mapTo(mutableSetOf()) { it.member }
        val inherited = if (superRef == null) emptyList()
                        else resolved.filter { it.member !in declaredMembers }

        val skippedMembers = collidingFlattenedMembers(names)
        val rows = names.fields.values.flatMap { f ->
            (if (f.members == null) listOf(f.name to "${KotlinNaming.namesMember(f.name)}_COLUMN") else emptyList()) +
                f.members.orEmpty().values
                    .map { m -> "${f.name}.${m.name}" to KotlinNaming.flattenedColumnMember(f.name, m.name) }
                    .filter { (_, constant) -> constant !in skippedMembers }
        }.sortedBy { it.first }

        val w = KotlinWriter().packageName(pkg)
        w.doc("GENERATED — per-object physical database names for $shortName.")
        w.block("object $className {") {
            writeConstants(w, declared)
            w.blank()
            for (c in inherited) w.line("const val ${c.member}: String = $superRef.${c.member}")
            w.blank()
            w.line(
                "val COLUMNS_BY_FIELD: Map<String, String> = ",
                KotlinWriter.call("mapOf", *rows.map { (key, constant) -> listOf(KotlinWriter.str(key), " to ", constant) }.toTypedArray()),
            )
        }
        val out = w.toString()

        GeneratedFileWriter.write(outRoot.resolve(pkg.replace('.', '/')).resolve("$className.kt"), out)
        return true
    }

    /** The constants, one blank line between the sections of the tree. */
    private fun writeConstants(w: KotlinWriter, members: List<NameConst>) {
        var section: String? = null
        for (c in members) {
            if (section != null && section != c.section) w.blank()
            section = c.section
            c.doc?.let { w.commentLine("/** $it */") }
            w.line("const val ${c.member}: String = ", KotlinWriter.str(c.value))
        }
    }

    /**
     * Every constant this artifact describes, in emission order.
     *
     * [all] selects the RESOLVED set (the collision guard, and the declaration set of an
     * object with no super) over the OWN set (what an object with a super declares, the rest
     * being re-exported by reference).
     *
     * The object's own `TYPE`/`SUB_TYPE`/`NAME`/`FULL_NAME` are in BOTH, base or no base: they differ
     * per object, so `CarNames.NAME` must say `"Car"` while `VehicleNames.NAME` says
     * `"Vehicle"`. Everything else follows the own/all split, INCLUDING the sources — a TPH
     * subtype declares none of its own, so its source members land in the inherited half and
     * are re-exported, with no `inheritsSource` flag needed to say so.
     */
    protected fun membersOf(names: KotlinGenUtil.KotlinObjectNames, all: Boolean): List<NameConst> {
        val skipped = collidingFlattenedMembers(names)
        return rawMembersOf(names, all).filterNot { it.flattened && it.member in skipped }
    }

    private fun rawMembersOf(names: KotlinGenUtil.KotlinObjectNames, all: Boolean): List<NameConst> {
        val out = mutableListOf<NameConst>()
        val self = names.name
        out += selfMembers(names.type, names.subType, names.name, names.fullName)

        val sources = if (all) names.sources else names.ownSources
        for (role in sources.keys.sorted()) {
            val s = sources.getValue(role)
            val prefix = "${KotlinNaming.namesMember(s.type)}_${KotlinNaming.namesMember(role)}_"
            val path = "$self.sources.$role"
            out += NameConst("${prefix}TYPE", s.type, path, "sources")
            out += NameConst("${prefix}SUB_TYPE", s.subType, path, "sources")
            out += NameConst("${prefix}KIND", s.kind, path, "sources")
            // Omitted when absent: `const val SCHEMA: String? = null` does not compile, and
            // an empty string would read as "declared blank" rather than "undeclared".
            s.schema?.let { out += NameConst("${prefix}SCHEMA", it, path, "sources") }
            // No alias means a @kind carrying no physical-name slot. Omitting keeps a future
            // @kind from emitting a member holding "null". Captured into locals rather than
            // smart-cast on `s.alias`/`s.physicalName` directly: those are Java getters on a
            // type from another module (metadata/codegen-base), and a cross-module property
            // is not always safe for the compiler to smart-cast.
            val alias = s.alias
            val physicalName = s.physicalName
            if (alias != null && physicalName != null) {
                out += NameConst("$prefix${KotlinNaming.namesMember(alias)}", physicalName, path, "sources")
            }
        }

        val fields = if (all) names.fields else names.ownFields
        for (name in fields.keys.sorted()) {
            val f = fields.getValue(name)
            val member = KotlinNaming.namesMember(f.name)
            val path = "$self.fields.${f.name}"
            out += NameConst("${member}_FIELD", f.name, path, "fields")
            val column = f.column
            if (column != null) {
                out += NameConst("${member}_COLUMN", column, path, "fields")
            }
            // A flattened field has no column of its own: one constant per member's column.
            for (m in f.members.orEmpty().values.sortedBy { it.name }) {
                out += NameConst(KotlinNaming.flattenedColumnMember(f.name, m.name), checkNotNull(m.column), "$path.${m.name}", "fields", flattened = true)
            }
        }

        addKeys(out, self, "identities", if (all) names.identities else names.ownIdentities)
        addKeys(out, self, "indexes", if (all) names.indexes else names.ownIndexes)
        return out
    }

    private fun selfMembers(type: String, subType: String, name: String, fullName: String) = listOf(
        NameConst("TYPE", type, name, "self"),
        NameConst("SUB_TYPE", subType, name, "self"),
        NameConst("NAME", name, name, "self", doc = SHORT_NAME_DOC),
        NameConst("FULL_NAME", fullName, name, "self", doc = FULL_NAME_DOC),
    )

    private fun addKeys(
        out: MutableList<NameConst>,
        self: String,
        label: String,
        keys: Map<String, KotlinGenUtil.KotlinKeyNames>,
    ) {
        for (name in keys.keys.sorted()) {
            val k = keys.getValue(name)
            // The prefix comes from the node's own metamodel TYPE — `IDENTITY_`, `INDEX_` —
            // rather than from a literal, so the member and the tree agree by construction.
            val prefix = "${KotlinNaming.namesMember(k.type)}_${KotlinNaming.namesMember(k.name)}_"
            val path = "$self.$label.${k.name}"
            out += NameConst("${prefix}TYPE", k.type, path, label)
            out += NameConst("${prefix}SUB_TYPE", k.subType, path, label)
            out += NameConst("${prefix}NAME", k.name, path, label)
            k.index?.let { out += NameConst("${prefix}INDEX", it, path, label) }
        }
    }

    private fun refuseCollidingMembers(entity: MetaObject, members: List<NameConst>) {
        members.groupBy({ it.member }, { it.path })
            // One node contributes several members and legitimately repeats a path; only TWO
            // DISTINCT nodes yielding one member is a collision.
            .mapValues { (_, paths) -> paths.distinct() }
            .filterValues { it.size > 1 }
            .forEach { (member, paths) ->
                throw GeneratorException(
                    "${entity.name}: ${paths.joinToString()} all yield the constant member " +
                        "'$member'. Rename one, or give a field an explicit @column.")
            }
    }

    // === MultiFileDirectGeneratorBase abstract-method stubs ====================
    override fun writeSingleFile(md: MetaObject, writer: GeneratorIOWriter<*>?) { /* unused */ }
    override fun <T : GeneratorIOWriter<*>?> getSingleWriter(
        loader: MetaDataLoader?, md: MetaObject?, pw: PrintWriter?
    ): T? = null
    override fun <T : GeneratorIOWriter<*>?> getFinalWriter(
        loader: MetaDataLoader?, out: OutputStream?
    ): T? = null
    override fun writeFinalFile(metadata: MutableCollection<MetaObject>?, writer: GeneratorIOWriter<*>?) { /* none */ }
    override fun getSingleOutputFilePath(md: MetaObject): String =
        PackageMapping.splitFqn(md.name).first.replace('.', '/')
    override fun getSingleOutputFilename(md: MetaObject): String =
        KotlinNaming.namesObjectName(PackageMapping.splitFqn(md.name).second) + ".kt"

    private companion object {
        val LOG = LoggerFactory.getLogger(KotlinNamesGenerator::class.java)
        const val UTC_TIME_ZONE = "UTC"
        const val SHORT_NAME_DOC = "Short name: unique inside its package; what the object manager takes."
        const val FULL_NAME_DOC =
            "Full name: package and name, unique in the whole model; what timers, logs and loader lookups take."
    }
}
