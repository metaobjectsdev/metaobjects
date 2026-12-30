package com.metaobjects.generator.kotlin

// Eject note (ADR-0034, JVM eject design): these siblings stay in
// com.metaobjects.generator.kotlin when this generator is copied out via
// `mvn metaobjects:eject` and its own package is renamed — an explicit import, not
// same-package bare-name resolution, is what keeps the ejected copy compiling.
import com.metaobjects.generator.kotlin.KotlinNaming
import com.metaobjects.generator.kotlin.PackageMapping
import com.metaobjects.generator.kotlin.writer.KotlinWriter

import com.metaobjects.api.ApiConstants
import com.metaobjects.generator.FileEmittingGenerator
import com.metaobjects.generator.FileEmittingGenerator.EmittedFile
import com.metaobjects.generator.util.RuleNamesWalk
import com.metaobjects.generator.util.RuleNamesWalk.Api
import com.metaobjects.generator.util.RuleNamesWalk.EntityRules
import com.metaobjects.generator.util.RuleNamesWalk.LifecycleNames
import com.metaobjects.generator.util.RuleNamesWalk.Members
import com.metaobjects.generator.util.RuleNamesWalk.Operation
import com.metaobjects.generator.util.RuleNamesWalk.PackageNames
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.loader.References
import org.slf4j.LoggerFactory

/**
 * The names a model's business rules give (ADR-0066, ADR-0067 layer 0), as constants: hand code
 * that names an operation, a permission, an error, a state or a transition stops compiling when the
 * model renames it. The Kotlin twin of Java's `SpringRulesNamesGenerator`.
 *
 * - `<Entity>Rules`: one per entity with a lifecycle: a nested object per lifecycle field with its
 *   states and transitions as enum classes, its initial and terminal states, and the permission each
 *   derived command asks.
 * - `<Api>Operations`: one per `api.operational`: the API's full name, and a nested object per
 *   operation with its name, its permission and its `@errors` codes.
 * - `RulePermissions`: one per package that asks a permission: all of them.
 * - `RuleErrorCodes`: one per package with any of the above: the codes the enforcing shell answers
 *   on its own, and every business error the package declares.
 *
 * A `@public` operation or transition has no permission constant: there is nothing to ask. The jobs
 * and resources of a `system.software` are written by the `names` generator.
 *
 * An entity selection narrows the `<Entity>Rules` files only; the others are per API and per
 * package. A type the model itself already holds in the same package keeps its name, and so does the
 * `service` generator's `MetaOperations.kt`: the names file is left out, with a warning.
 *
 * Args: `outputDir` (required).
 */
open class KotlinRulesNamesGenerator : FileEmittingGenerator() {

    override fun generate(loader: MetaDataLoader): List<EmittedFile> {
        val model = RuleNamesWalk.of(loader)
        val files = ArrayList<EmittedFile>()
        val types = Members("rules-names")

        fun place(pkg: String, type: String, node: String, body: (KotlinWriter) -> Unit) {
            val owner = if (type == SERVICE_SUPPORT) "the service generator"
                else RuleNamesWalk.ownerOf(loader.root, pkg, type)
            if (owner != null) {
                LOG.warn("rules-names: {}: no {} file is written, because {} already gives that name in the same " +
                    "package. Rename one.", node, type, owner)
                return
            }
            val ktPkg = PackageMapping.toKotlin(pkg)
            val path = (if (ktPkg.isEmpty()) "" else ktPkg.replace('.', '/') + "/") + "$type.kt"
            types.add(path, node)
            val w = KotlinWriter().packageName(ktPkg)
            body(w)
            files += EmittedFile(path, w.toString())
        }

        for (e in model.entities()) {
            if (!isSelected(e.entity())) continue
            val type = RuleNamesWalk.typeIdent(e.entity().shortName) + "Rules"
            place(References.effectivePackageOf(e.entity()), type, e.entity().name) { writeEntity(it, type, e) }
        }
        for (api in model.apis()) {
            val type = RuleNamesWalk.typeIdent(api.node().shortName) + "Operations"
            place(References.effectivePackageOf(api.node()), type, api.fullName()) { writeApi(it, type, api) }
        }
        for (p in model.packages()) {
            val node = "package \"${p.pkg()}\""
            if (p.permissions().isNotEmpty()) place(p.pkg(), "RulePermissions", node) { writePermissions(it, p) }
            place(p.pkg(), "RuleErrorCodes", node) { writeErrorCodes(it, p) }
        }
        return files
    }

    /** The `<Entity>Rules` object. */
    protected open fun writeEntity(w: KotlinWriter, type: String, rules: EntityRules) {
        val entity = rules.entity().shortName
        w.doc("GENERATED — the lifecycle names of $entity: states, transitions and the permissions its derived " +
            "commands ask (ADR-0066).")
        w.block("object $type {") {
            val members = Members("$entity lifecycles", type, "String", "List")
            for (l in rules.lifecycles()) {
                w.blank()
                writeLifecycle(w, entity, l, type, members.add(RuleNamesWalk.typeIdent(l.field()), "field \"${l.field()}\""))
            }
        }
    }

    /** One lifecycle field as a nested object. */
    protected open fun writeLifecycle(w: KotlinWriter, entity: String, l: LifecycleNames, outer: String, type: String) {
        val where = "$entity.${l.field()}"
        // A nested type may not take the name of a type around it.
        val inner = Members(where, outer)
        inner.add(type, "field \"${l.field()}\"")
        for (nested in listOf("States", "Transitions", "Permissions")) inner.add(nested, "the generated code")

        w.doc("The lifecycle held in field \"${l.field()}\".")
        w.block("object $type {") {
            constant(w, "FIELD", l.field())
            l.initial()?.let {
                w.doc("The state a new row starts in: the enum's @default.")
                w.line("val INITIAL: States = States.${member(it)}")
            }
            w.doc("The states no transition leaves.")
            w.line("val TERMINAL_STATES: List<States> = ",
                KotlinWriter.call("listOf", *l.terminal().map { "States.${member(it)}" }.toTypedArray()))
            w.blank()
            writeEnum(w, "States", "The lifecycle's states: the enum's @values.", "$where states", "state", l.states())
            w.blank()
            writeEnum(w, "Transitions", "The lifecycle's transitions.", "$where transitions", "transition",
                l.transitions().map { it.name() })
            val asking = l.transitions().mapNotNull { t -> t.permission()?.let { t.name() to it } }
            if (asking.isNotEmpty()) {
                w.blank()
                writeGroup(w, "Permissions", "The permission each derived command asks the policy about, by transition.",
                    "$where permissions", "transition", asking)
            }
        }
    }

    /** The `<Api>Operations` object. */
    protected open fun writeApi(w: KotlinWriter, type: String, api: Api) {
        val name = api.node().shortName
        w.doc("GENERATED — the operations of API \"$name\": each one's name, permission and declared error codes (ADR-0066).")
        w.block("object $type {") {
            w.doc("The API's full name.")
            constant(w, "API_FULL_NAME", api.fullName())
            val members = Members("api \"$name\" operations", type, "String")
            for (op in api.operations()) {
                w.blank()
                writeOperation(w, op, members.add(RuleNamesWalk.typeIdent(op.name()), "operation \"${op.name()}\""))
            }
        }
    }

    /** One operation as a nested object. */
    protected open fun writeOperation(w: KotlinWriter, op: Operation, type: String) {
        w.doc("operation.${op.kind()} \"${op.name()}\".")
        w.block("object $type {") {
            constant(w, "NAME", op.name())
            op.permission()?.let {
                w.doc("The permission the operation asks the policy about.")
                constant(w, "PERMISSION", it)
            }
            if (op.errors().isNotEmpty()) {
                Members("operation \"${op.name()}\"", "Errors").add(type, "operation \"${op.name()}\"")
                w.blank()
                writeGroup(w, "Errors", "The business error codes a body may refuse with: the operation's @errors.",
                    "operation \"${op.name()}\" errors", "error", op.errors().map { it to it })
            }
        }
    }

    /** The `RulePermissions` object of a package. */
    protected open fun writePermissions(w: KotlinWriter, p: PackageNames) {
        w.doc("GENERATED — every permission this package's operations and lifecycle commands ask (ADR-0066).")
        w.block("object RulePermissions {") { list(w, "ALL", p.permissions()) }
    }

    /** The `RuleErrorCodes` object of a package. */
    protected open fun writeErrorCodes(w: KotlinWriter, p: PackageNames) {
        w.doc("GENERATED — the error codes the enforcing shell answers on its own (ADR-0066 §6), which a declared",
            "@errors code may not be, and the business errors this package declares.")
        w.block("object RuleErrorCodes {") {
            for (code in ApiConstants.SHELL_ERROR_CODES) constant(w, member(code), code)
            w.blank()
            w.doc("Every business error this package's operations declare (@errors).")
            list(w, "BUSINESS_ERRORS", p.businessErrors())
        }
    }

    private fun writeEnum(w: KotlinWriter, type: String, doc: String, scope: String, kind: String, names: List<String>) {
        val members = Members(scope)
        w.doc(doc)
        w.block("enum class $type(val value: String) {") {
            for (name in names) w.line("${members.add(member(name), "$kind \"$name\"")}(${KotlinWriter.str(name)}),")
        }
    }

    private fun writeGroup(
        w: KotlinWriter, type: String, doc: String, scope: String, kind: String, items: List<Pair<String, String>>,
    ) {
        val members = Members(scope)
        w.doc(doc)
        w.block("object $type {") {
            for ((name, value) in items) constant(w, members.add(member(name), "$kind \"$name\""), value)
        }
    }

    private fun constant(w: KotlinWriter, member: String, value: String) {
        w.line("const val $member: String = ", KotlinWriter.str(value))
    }

    private fun list(w: KotlinWriter, member: String, values: List<String>) {
        w.line("val $member: List<String> = ", KotlinWriter.call("listOf", *values.map { KotlinWriter.str(it) }.toTypedArray()))
    }

    /** `noCarrierAvailable` and `no_carrier_available` become `NO_CARRIER_AVAILABLE`. */
    protected fun member(name: String): String = KotlinNaming.namesMember(name)

    private companion object {
        private val LOG = LoggerFactory.getLogger(KotlinRulesNamesGenerator::class.java)

        /** The type name of the file [KotlinServiceGenerator] writes in every package it covers. */
        const val SERVICE_SUPPORT = "MetaOperations"
    }
}
