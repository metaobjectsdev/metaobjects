package com.metaobjects.generator.kotlin

// Eject note (ADR-0034, JVM eject design): these siblings stay in
// com.metaobjects.generator.kotlin when this generator is copied out via
// `mvn metaobjects:eject` and its own package is renamed — an explicit import, not
// same-package bare-name resolution, is what keeps the ejected copy compiling.
import com.metaobjects.generator.util.GeneratorUtil
import com.metaobjects.generator.kotlin.Fr019SharedEnum
import com.metaobjects.generator.kotlin.KotlinNaming
import com.metaobjects.generator.kotlin.KotlinTypeMapper
import com.metaobjects.generator.kotlin.PackageMapping
import com.metaobjects.generator.kotlin.writer.KotlinWriter

import com.metaobjects.config.ApiSettings
import com.metaobjects.config.TimersSettings
import com.metaobjects.generator.FileEmittingGenerator
import com.metaobjects.generator.FileEmittingGenerator.EmittedFile
import com.metaobjects.generator.util.CrudPermissions
import com.metaobjects.generator.util.OperationWalk
import com.metaobjects.generator.util.TenancyRefusal
import com.metaobjects.generator.util.OperationWalk.Operation
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.`object`.MetaObject
import java.util.TreeMap
import java.util.TreeSet

/**
 * The service shells of a model's declared operations (ADR-0066 §1, ADR-0067 layer 4) and, under
 * `api.guard: required` (ADR-0066 Amendment 1), the per-package `<Stem>Policy<A>` and
 * `MetaOperations.kt` for derived CRUD permission points: the Kotlin twin of Java's
 * `SpringServiceGenerator` and of the declared-operation half of TypeScript's `service` generator.
 *
 * - `<Stem>Bodies<A>`: the interface the project implements, one function per operation, taking
 *   its validated input, the list query of a `@many` query and a `BodyContext<A>` (the actor, the
 *   addressed key, `refuse(code)`).
 * - `<Stem>Policy<A>`: written when an operation asks a permission or, under `api.guard: required`,
 *   when the package has REST-served objects; the project's answer to whether the actor may pass a
 *   permission point.
 * - `<Stem>Service<A>`: generated, never hand-edited. Each operation asks the policy (401
 *   `unauthenticated` with no actor, 403 `forbidden` with an actor; a `@public` operation asks
 *   nothing), then calls its body with the errors it may refuse with (409). The `service-routes`
 *   generator mounts it.
 * - `MetaOperations.kt`: the package's `ServiceRefusal`, `BodyContext` and `PermissionRequest`.
 *
 * Derived CRUD and lifecycle transitions are not served here: the JVM ports have no service layer
 * yet (no row lock, state check or guarded update), so an operation that needs one is refused at
 * generation ([OperationWalk]). When that layer lands it sits under `<Stem>Service`: the bodies and
 * the policy keep their signatures, and `BodyContext` and `PermissionRequest` gain the loaded row.
 *
 * Args: `outputDir` (required).
 */
open class KotlinServiceGenerator : FileEmittingGenerator() {

    /** FR-019 / ADR-0026: where `@provided` enums and `@provided` value objects are referenced from. */
    private val providedEnums: Fr019SharedEnum.ProvidedEnumConfig
        get() = Fr019SharedEnum.ProvidedEnumConfig.fromArgs(args)

    protected var timersOn: Boolean = false

    override fun generate(loader: MetaDataLoader): List<EmittedFile> {
        clearWarnings()
        TenancyRefusal.refuseDataAccess(this, loader)
        timersOn = TimersSettings.of(loader.root).generate()
        val guardRequired = ApiSettings.of(loader.root).isGuardRequired
        val opPackages = TreeMap<String, OperationWalk.Package>()
        for (pkg in OperationWalk.packagesOf(loader.root, this::warn)) {
            opPackages[pkg.pkg()] = pkg
        }
        val crudByPackage: Map<String, Set<String>> = if (guardRequired) {
            CrudPermissions.permissionsByPackage(loader)
        } else {
            emptyMap()
        }
        val allPackages = TreeSet<String>(opPackages.keys).apply { addAll(crudByPackage.keys) }

        val files = ArrayList<EmittedFile>()
        for (pkgName in allPackages) {
            val pkg = opPackages[pkgName]
            val ktPkg = PackageMapping.toKotlin(pkgName)
            val stem = OperationWalk.serviceStem(pkgName)
            val dir = if (ktPkg.isEmpty()) "" else ktPkg.replace('.', '/') + "/"
            val policyPerms = LinkedHashSet<String>()
            if (pkg != null) {
                for (op in pkg.operations()) {
                    op.input()?.let {
                        if (!Fr019SharedEnum.isProvidedValueObject(it)) {
                            KotlinNaming.requireReferenceable(ktPkg, it, "operation ${op.name()}")
                        }
                    }
                    op.output()?.let {
                        if (!Fr019SharedEnum.isProvidedValueObject(it)) {
                            KotlinNaming.requireReferenceable(ktPkg, it, "operation ${op.name()}")
                        }
                    }
                }
                policyPerms.addAll(permissions(pkg))
            }
            crudByPackage[pkgName]?.let { policyPerms.addAll(it) }
            if (pkg != null || policyPerms.isNotEmpty()) {
                files += EmittedFile(dir + "$SUPPORT_FILE.kt", support(ktPkg))
            }
            if (pkg != null) {
                files += EmittedFile(dir + "${stem}Bodies.kt", bodies(pkg, ktPkg, stem))
            }
            if (policyPerms.isNotEmpty()) {
                files += EmittedFile(dir + "${stem}Policy.kt", policy(pkgName, policyPerms, ktPkg, stem))
            }
            if (pkg != null) {
                files += EmittedFile(dir + "${stem}Service.kt", service(pkg, ktPkg, stem))
            }
        }
        return files
    }

    // ------------------------------------------------------------------
    // Files
    // ------------------------------------------------------------------

    private fun newWriter(ktPkg: String): KotlinWriter = KotlinWriter().packageName(ktPkg)

    private fun label(pkg: String): String =
        if (pkg.isEmpty()) "the model's root package" else "package $pkg"

    private fun label(pkg: OperationWalk.Package): String = label(pkg.pkg())

    /** `<Stem>Bodies<A>`: the interface the project implements. */
    protected open fun bodies(pkg: OperationWalk.Package, ktPkg: String, stem: String): String {
        val w = newWriter(ktPkg)
        w.doc(
            "GENERATED — the declared operations of ${label(pkg)} (ADR-0066 §1).",
            GeneratorUtil.EDIT_NOTE,
            "Implement this interface: the generated ${stem}Service calls each",
            "function after the input is validated and the permission point is passed. `ctx.refuse(code)`",
            "answers one of the operation's `@errors` (409); a keyed operation finds its key in `ctx.key()`",
            "and answers `ctx.notFound()` (404) when it names no row.",
            "",
            "@param A the actor type the project resolves from a request",
        )
        w.block("interface ${stem}Bodies<A> {") {
            var first = true
            for (op in pkg.operations()) {
                if (!first) w.blank()
                first = false
                val doc = ArrayList<String>()
                doc += "`${op.name()}` (${op.kind().spelling()}): ${op.method()} ${op.path()}" +
                    (if (op.keyed()) "; keyed by ${op.target().shortName}.${op.keyField().shortName}" else "") + "."
                if (op.errors().isNotEmpty()) doc += "May refuse with: ${op.errors().joinToString(", ")}."
                w.doc(*doc.toTypedArray())
                val out = outputTypeOf(op, providedEnums)
                w.line("fun ${op.name()}(${bodyParams(op).joinToString(", ")})" + (if (out == null) "" else ": $out"))
            }
        }
        return w.toString()
    }

    private fun bodyParams(op: Operation): List<String> {
        val params = ArrayList<String>()
        op.input()?.let { params += "input: ${Fr019SharedEnum.operationTypeOf(it, providedEnums)}" }
        if (op.many()) params += "query: Map<String, String>"
        params += "ctx: BodyContext<A>"
        return params
    }

    /** `<Stem>Policy<A>`: whether the actor may pass a permission point. */
    protected open fun policy(pkg: OperationWalk.Package, ktPkg: String, stem: String): String =
        policy(pkg.pkg(), permissions(pkg), ktPkg, stem)

    /** `<Stem>Policy<A>`: whether the actor may pass a permission point. */
    protected open fun policy(pkgName: String, policyPerms: Set<String>, ktPkg: String, stem: String): String {
        val w = newWriter(ktPkg)
        w.doc(
            "GENERATED — the policy of ${label(pkgName)} (ADR-0066 §1, Amendment 1).",
            GeneratorUtil.EDIT_NOTE,
            "Implement it: who holds a permission is data, and what the policy",
            "decides is code. Refusing answers 401 `unauthenticated` when no actor is present and 403",
            "`forbidden` when an actor is present.",
            "",
            "@param A the actor type the project resolves from a request",
        )
        w.block("fun interface ${stem}Policy<A> {") {
            w.doc("Whether `request.actor` may pass `request.permission`.")
            w.line("fun allows(request: PermissionRequest<A>): Boolean")
            w.blank()
            w.block("companion object {") {
                w.doc("Every permission point of the package.")
                w.line("val PERMISSIONS: Set<String> = setOf(" + policyPerms.joinToString(", ") { KotlinWriter.str(it) } + ")")
            }
        }
        return w.toString()
    }

    /** `<Stem>Service<A>`: the permission point, then the body. */
    protected open fun service(pkg: OperationWalk.Package, ktPkg: String, stem: String): String {
        val w = newWriter(ktPkg)
        val hasPolicy = permissions(pkg).isNotEmpty()
        if (timersOn) w.use("com.metaobjects.timers.CallTimers")
        w.doc(
            "GENERATED — the service of ${label(pkg)}'s declared operations (ADR-0067 layer 4).",
            GeneratorUtil.EDIT_NOTE,
            "Each operation asks the policy, then calls its body. Build",
            "it with the project's bodies" + (if (hasPolicy) " and policy" else "") + "; the generated ${stem}ServiceRoutes",
            "serve it over HTTP.",
            "",
            "@param A the actor type the project resolves from a request",
        )
        val ctor = "private val bodies: ${stem}Bodies<A>" + (if (hasPolicy) ", private val policy: ${stem}Policy<A>" else "")
        w.block("open class ${stem}Service<A>($ctor) {") {
            var first = true
            for (op in pkg.operations()) {
                if (!first) w.blank()
                first = false
                writeOperation(w, op)
            }
            if (hasPolicy) {
                w.blank()
                w.doc("Ask the policy; refused, the operation answers 401 `unauthenticated` with no actor or 403 `forbidden` with one.")
                w.block("protected open fun check(permission: String, actor: A, key: Any?, input: Any?) {") {
                    w.block("if (!policy.allows(PermissionRequest(permission, actor, key, input))) {") {
                        w.line("throw if (actor == null) ServiceRefusal.unauthenticated() else ServiceRefusal.forbidden()")
                    }
                }
            }
        }
        return w.toString()
    }

    protected open fun writeOperation(w: KotlinWriter, op: Operation) {
        val params = ArrayList<String>()
        if (op.keyed()) params += "key: ${keyTypeOf(op)}"
        op.input()?.let { params += "input: ${Fr019SharedEnum.operationTypeOf(it, providedEnums)}" }
        if (op.many()) params += "query: Map<String, String>"
        params += "actor: A"
        val keyArg = if (op.keyed()) "key" else "null"
        val inputArg = if (op.input() != null) "input" else "null"
        w.doc(
            "`${op.name()}` (${op.kind().spelling()}): " +
                (if (op.permission() == null) "`@public`, no permission point" else "the permission point `${op.permission()}`") +
                ", then the body.",
        )
        val out = outputTypeOf(op, providedEnums)
        w.block("open fun ${op.name()}(${params.joinToString(", ")})" + (if (out == null) "" else ": $out") + " {") {
            if (timersOn) {
                val ownerName = op.target()?.name ?: op.node().parent?.name ?: op.node().name
                w.line("val __t = CallTimers.openLayer(${KotlinWriter.str(ownerName)}, ${KotlinWriter.str(op.name())})")
                w.open("try {")
                writeOperationBody(w, op, out, keyArg, inputArg)
                w.reopen("} catch (__e: Throwable) {")
                w.line("if (!(__e is ServiceRefusal && __e.status < 500)) __t.fail()")
                w.line("throw __e")
                w.reopen("} finally {")
                w.line("__t.close()")
                w.close("}")
            } else {
                writeOperationBody(w, op, out, keyArg, inputArg)
            }
        }
    }

    protected open fun writeOperationBody(w: KotlinWriter, op: Operation, out: String?, keyArg: String, inputArg: String) {
        op.permission()?.let { w.line("check(${KotlinWriter.str(it)}, actor, $keyArg, $inputArg)") }
        val errors = "setOf(" + op.errors().joinToString(", ") { KotlinWriter.str(it) } + ")"
        val args = ArrayList<String>()
        if (op.input() != null) args += "input"
        if (op.many()) args += "query"
        args += "BodyContext(actor, $keyArg, $errors)"
        val call = "bodies.${op.name()}(${args.joinToString(", ")})"
        w.line(if (out == null) call else "return $call")
    }

    /** The package's helper types, written beside its service. */
    protected open fun support(ktPkg: String): String {
        val w = newWriter(ktPkg)
        w.text(
            """
            /**
             * GENERATED — ${GeneratorUtil.EDIT_NOTE} An answer an operation gives instead of its output: the status and the
             * body, `error` first.
             */
            class ServiceRefusal(val status: Int, body: Map<String, Any?>) : RuntimeException(body["error"]?.toString()) {
                val body: Map<String, Any?> = java.util.Collections.unmodifiableMap(LinkedHashMap(body))

                companion object {
                    /** 401: the policy refused the permission point and no actor is present. */
                    fun unauthenticated(): ServiceRefusal = ServiceRefusal(401, mapOf("error" to "unauthenticated"))

                    /** 403: the policy refused the permission point. */
                    fun forbidden(): ServiceRefusal = ServiceRefusal(403, mapOf("error" to "forbidden"))

                    /** 404: the key names no row. */
                    fun notFound(): ServiceRefusal = ServiceRefusal(404, mapOf("error" to "not_found"))

                    /** 409: one of the operation's declared errors, with any details after the code. */
                    fun business(code: String, details: Map<String, Any?> = emptyMap()): ServiceRefusal {
                        val body = LinkedHashMap<String, Any?>()
                        body["error"] = code
                        for ((k, v) in details) if (k != "error") body[k] = v
                        return ServiceRefusal(409, body)
                    }
                }
            }

            /**
             * GENERATED — ${GeneratorUtil.EDIT_NOTE} What an operation's body is handed beside its input: the actor, the key a
             * keyed operation addresses, and the errors it may refuse with.
             */
            open class BodyContext<A>(val actor: A, private val keyValue: Any?, val errors: Set<String>) {
                /** The key a keyed operation addresses; null for one that is not keyed. */
                @Suppress("UNCHECKED_CAST")
                fun <K> key(): K = keyValue as K

                /** Answer 409 with [code], which must be one of the operation's declared errors. */
                fun refuse(code: String, details: Map<String, Any?> = emptyMap()): Nothing {
                    require(code in errors) { "'" + code + "' is not a declared error of this operation: " + errors }
                    throw ServiceRefusal.business(code, details)
                }

                /** Answer 404: the key names no row. */
                fun notFound(): Nothing = throw ServiceRefusal.notFound()
            }

            /**
             * GENERATED — ${GeneratorUtil.EDIT_NOTE} One question to the policy: may [actor] pass [permission], for the
             * operation's [key] (null when it is not keyed) and its validated [input] (null when it has none).
             */
            data class PermissionRequest<A>(val permission: String, val actor: A, val key: Any?, val input: Any?)
            """
        )
        return w.toString()
    }

    companion object {
        /** The per-package file holding `ServiceRefusal`, `BodyContext` and `PermissionRequest`. */
        const val SUPPORT_FILE = "MetaOperations"

        /** The Kotlin type an operation reads or answers: the class the entity generator writes for [obj]. */
        @JvmStatic
        fun typeOf(obj: MetaObject): String = KotlinNaming.strictRef(obj)

        /** What an operation's body returns: its output, a list of it for a `@many` query, or null for nothing. */
        @JvmStatic
        fun outputTypeOf(op: Operation): String? =
            outputTypeOf(op, Fr019SharedEnum.ProvidedEnumConfig.DECLARATION_PACKAGE)

        /** FR-019 / ADR-0026-aware [outputTypeOf]. */
        @JvmStatic
        fun outputTypeOf(op: Operation, provided: Fr019SharedEnum.ProvidedEnumConfig): String? {
            val output = op.output() ?: return null
            val type = Fr019SharedEnum.operationTypeOf(output, provided)
            return if (op.many()) "List<$type>" else type
        }

        /** The Kotlin type of a keyed operation's key: its target's key field. */
        @JvmStatic
        fun keyTypeOf(op: Operation): String = KotlinTypeMapper.kotlinTypeName(op.keyField()).copy(nullable = false).toString()

        /** The permissions the package's operations ask, in declaration order. */
        @JvmStatic
        fun permissions(pkg: OperationWalk.Package): Set<String> =
            pkg.operations().mapNotNullTo(LinkedHashSet()) { it.permission() }
    }
}
