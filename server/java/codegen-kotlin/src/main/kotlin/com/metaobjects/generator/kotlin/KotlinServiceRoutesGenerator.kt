package com.metaobjects.generator.kotlin

// Eject note (ADR-0034, JVM eject design): these siblings stay in
// com.metaobjects.generator.kotlin when this generator is copied out via
// `mvn metaobjects:eject` and its own package is renamed — an explicit import, not
// same-package bare-name resolution, is what keeps the ejected copy compiling.
import com.metaobjects.generator.util.GeneratorUtil
import com.metaobjects.generator.kotlin.Fr019SharedEnum
import com.metaobjects.generator.kotlin.KotlinCrossFieldRules
import com.metaobjects.generator.kotlin.KotlinDecimalWireEmitter
import com.metaobjects.generator.kotlin.KotlinGenUtil
import com.metaobjects.generator.kotlin.KotlinNaming
import com.metaobjects.generator.kotlin.KotlinRedaction
import com.metaobjects.generator.kotlin.KotlinTphPlan
import com.metaobjects.generator.kotlin.KotlinTypeMapper
import com.metaobjects.generator.kotlin.KotlinUnknownBodyKeysEmitter
import com.metaobjects.generator.kotlin.KotlinValidationIssuesEmitter
import com.metaobjects.generator.kotlin.PackageMapping
import com.metaobjects.generator.kotlin.writer.KotlinWriter

import com.metaobjects.config.WireFormat
import com.metaobjects.database.DatabaseDefault
import com.metaobjects.field.MetaField
import com.metaobjects.generator.FileEmittingGenerator
import com.metaobjects.generator.FileEmittingGenerator.EmittedFile
import com.metaobjects.generator.util.OperationWalk
import com.metaobjects.generator.util.RestSurfaceGate
import com.metaobjects.generator.util.SentSecrets
import com.metaobjects.generator.util.TenancyRefusal
import com.metaobjects.generator.util.OperationWalk.Operation
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.`object`.MetaObject
import java.util.Locale

/**
 * The Spring REST routes of a model's declared operations (ADR-0067 layer 5), one
 * `<Stem>ServiceRoutes<A>` per metadata package: the Kotlin twin of Java's
 * `SpringServiceRoutesGenerator` and of TypeScript's `service-routes` for declared operations.
 *
 * Each route reads its input (the JSON body, or the query string for a GET or DELETE), refuses an
 * undeclared key (400 `unknown_fields`), binds and validates the input with every issue listed (400
 * `validation`), resolves the actor through the project's `Actors`, and calls one operation of the
 * generated `<Stem>Service`. A keyed operation passes the path's key, which replaces any key the
 * input names. A command with no output answers 204. A `ServiceRefusal` from the service answers its
 * own status and body.
 *
 * Writes the package's `MetaValidationIssues`, `MetaUnknownBodyKeys` and `MetaDecimalWire` beside
 * the routes, byte-identical to the ones the `routes` generator writes.
 *
 * Args: `outputDir` (required).
 */
open class KotlinServiceRoutesGenerator : FileEmittingGenerator() {

    /** FR-019 / ADR-0026: where `@provided` enums and `@provided` value objects are referenced from. */
    private val providedEnums: Fr019SharedEnum.ProvidedEnumConfig
        get() = Fr019SharedEnum.ProvidedEnumConfig.fromArgs(args)

    private var currentLoader: MetaDataLoader? = null

    /** Whether an operation of the package being written answers rows with a renamed field. */
    private var renamedRows = false

    override fun generate(loader: MetaDataLoader): List<EmittedFile> {
        clearWarnings()
        TenancyRefusal.refuseDataAccess(this, loader)
        currentLoader = loader
        val wire = WireFormat.of(loader.root)
        val files = ArrayList<EmittedFile>()
        val providedVoPackages = KotlinCrossFieldRules.packagesReachingProvidedVos(loader)
        for (pkg in OperationWalk.packagesOf(loader.root, this::warn)) {
            val ktPkg = PackageMapping.toKotlin(pkg.pkg())
            val stem = OperationWalk.serviceStem(pkg.pkg())
            val dir = if (ktPkg.isEmpty()) "" else ktPkg.replace('.', '/') + "/"
            files += EmittedFile(dir + "Actors.kt", actors(ktPkg))
            files += EmittedFile(dir + "${stem}ServiceRoutes.kt", routes(pkg, ktPkg, stem))
            files += EmittedFile(dir + "${KotlinValidationIssuesEmitter.FILE_NAME}.kt", KotlinValidationIssuesEmitter.render(ktPkg, ktPkg in providedVoPackages))
            files += EmittedFile(dir + "${KotlinUnknownBodyKeysEmitter.FILE_NAME}.kt", KotlinUnknownBodyKeysEmitter.render(ktPkg))
            files += EmittedFile(dir + "${KotlinDecimalWireEmitter.FILE_NAME}.kt", KotlinDecimalWireEmitter.render(ktPkg, wire))
        }
        return files
    }

    /** Per-package `Actors<A>`, byte-identical to the one [KotlinSpringControllerGenerator] writes. */
    protected open fun actors(ktPkg: String): String = KotlinNaming.renderActors(ktPkg)

    protected open fun routes(pkg: OperationWalk.Package, ktPkg: String, stem: String): String {
        val w = KotlinWriter().packageName(ktPkg)
        w.use("com.fasterxml.jackson.databind.JsonNode")
        w.use("com.fasterxml.jackson.databind.ObjectMapper")
        w.use("com.fasterxml.jackson.databind.node.ObjectNode")
        w.use("jakarta.servlet.http.HttpServletRequest")
        w.use("jakarta.validation.Validator")
        w.use("org.springframework.http.ResponseEntity")
        w.use("org.springframework.http.converter.HttpMessageNotReadableException")
        w.use("org.springframework.web.bind.annotation.ExceptionHandler")
        w.use("org.springframework.web.bind.annotation.RequestMapping")
        w.use("org.springframework.web.bind.annotation.RestController")
        var pathVars = false
        var params = false
        var bodies = false
        for (op in pkg.operations()) {
            w.use("org.springframework.web.bind.annotation." + mappingAnnotation(op))
            pathVars = pathVars || OperationWalk.pathVariables(op.path()).isNotEmpty()
            params = params || (op.input() != null && op.inputFromQuery()) || op.many()
            bodies = bodies || (op.input() != null && !op.inputFromQuery())
        }
        if (pathVars) w.use("org.springframework.web.bind.annotation.PathVariable")
        if (params) w.use("org.springframework.web.bind.annotation.RequestParam")
        if (bodies) w.use("org.springframework.web.bind.annotation.RequestBody")

        renamedRows = pkg.operations().any { hiddenOf(it).isNotEmpty() && RestSurfaceGate.sendsRenamedRows(it.output(), it.output().loader) }
        if (pkg.operations().any { hiddenOf(it).isNotEmpty() }) KotlinRedaction.writeStripCredentials(w, renamedRows)

        val label = if (pkg.pkg().isEmpty()) "the model's root package" else "package ${pkg.pkg()}"
        w.doc(
            "GENERATED — the REST routes of $label's declared operations (ADR-0067 layer 5).",
            GeneratorUtil.EDIT_NOTE,
            "Each route reads and validates the input, resolves the actor",
            "and calls one operation of [${stem}Service]; it holds no rules. Register it with the service, the",
            "project's [Actors], the ObjectMapper and the Validator.",
            "",
            "@param A the actor type the project resolves from a request",
        )
        w.line("@RestController")
        w.line("@RequestMapping(${KotlinWriter.str(API_PREFIX)})")
        w.line("open class ${stem}ServiceRoutes<A>(")
        w.indented {
            w.line("private val service: ${stem}Service<A>,")
            w.line("private val actors: Actors<A>,")
            w.line("private val objectMapper: ObjectMapper,")
            w.line("private val validator: Validator,")
        }
        w.block(") {") {
            val providedInputs = LinkedHashMap<String, MetaObject>()
            for (op in pkg.operations()) {
                val inp = op.input()
                if (inp != null && Fr019SharedEnum.isProvidedValueObject(inp)) {
                    providedInputs.putIfAbsent(inp.name, inp)
                }
            }
            val providedInputStems = KotlinCrossFieldRules.providedVoCheckStems(providedInputs)
            var first = true
            for (op in pkg.operations()) {
                if (!first) w.blank()
                first = false
                writeRoute(w, op, providedInputStems)
            }
            w.blank()
            val renamedInput = pkg.operations().any { op -> op.input()?.let { RestSurfaceGate.renames(it) } == true }
            val modelProperty = "if (name == \"class\") \"class_\" else if (name.all { it == '_' }) \"field_\" else name"
            val propertyOf = if (renamedInput) "propertyOf(type, name)" else modelProperty
            if (renamedInput) {
                w.text(
                    """
                    /** The property of [type] that the JSON member [name] fills. */
                    private fun propertyOf(type: Class<*>, name: String): String =
                        objectMapper.deserializationConfig.introspect(objectMapper.constructType(type))
                            .findProperties().firstOrNull { it.name == name }?.let { it.field?.name ?: it.internalName }
                            ?: $modelProperty
                    """
                )
                w.blank()
            }
            w.text(
                """
                /** The JSON body as an object to fill; no body reads as `{}`. */
                protected fun objectOf(body: JsonNode?): ObjectNode {
                    if (body == null || body.isNull || body.isMissingNode) return objectMapper.createObjectNode()
                    if (body is ObjectNode) return body.deepCopy()
                    throw ServiceRefusal(400, MetaValidationIssues.Collector().add("invalid_type", emptyList(), "request body must be a JSON object").body())
                }

                /**
                 * Refuse an undeclared key, bind the input and validate it, every issue listed. A body that cannot bind
                 * as a whole (a member [required] lists is missing) is read member by member, so each issue is still named.
                 */
                protected fun <T : Any> readInput(given: ObjectNode, known: Set<String>, required: Set<String>, type: Class<T>): T {
                    MetaUnknownBodyKeys.refusal(given, known)?.let { throw ServiceRefusal(400, it) }
                    val input = try {
                        objectMapper.treeToValue(given, type)
                    } catch (e: Exception) {
                        val issues = MetaValidationIssues.Collector()
                        for (name in known) {
                            val node = given.get(name)
                            if (node == null || node.isNull) {
                                if (name in required) issues.add("invalid_type", listOf(name), "field '" + name + "' is required")
                                continue
                            }
                            val property = $propertyOf
                            val member = objectMapper.typeFactory.constructType(type.getDeclaredField(property).genericType)
                            val value: Any? = issues.bind(name) { objectMapper.readValue<Any?>(objectMapper.treeAsTokens(node), member) }
                            if (value != null) issues.addAt(validator.validateValue(type, property, value), name)
                        }
                        throw ServiceRefusal(400, issues.addFailure(e).body())
                    }
                    val issues = MetaValidationIssues.Collector().addViolations(validator.validate(input))
                    if (!issues.isEmpty()) throw ServiceRefusal(400, issues.body())
                    return input
                }

                @ExceptionHandler(ServiceRefusal::class)
                fun onRefusal(e: ServiceRefusal): ResponseEntity<Any> = ResponseEntity.status(e.status).body(e.body)

                @ExceptionHandler(HttpMessageNotReadableException::class)
                fun onUnreadableBody(e: HttpMessageNotReadableException): ResponseEntity<Any> =
                    ResponseEntity.badRequest().body(MetaDecimalWire.unreadableBody(e))
                """
            )
            currentLoader?.let { l ->
                KotlinCrossFieldRules.writeProvidedVoDirectValidators(w, providedInputs, providedInputStems, l)
            }
            val withInput = pkg.operations().filter { it.input() != null }
            if (withInput.isNotEmpty()) {
                w.blank()
                w.block("private companion object {") {
                    var first = true
                    for (op in withInput) {
                        if (!first) w.blank()
                        first = false
                        w.doc("The members `${op.name()}`'s input declares, and those a body must carry.")
                        w.line("val ${knownConstant(op)}: Set<String> = setOf(" +
                            inputMembers(op).joinToString(", ") { KotlinNaming.fieldNamesOf(it).jsonLit } + ")")
                        w.line("val ${requiredConstant(op)}: Set<String> = setOf(" +
                            inputMembers(op).filter { mustBeSent(it) }.joinToString(", ") { KotlinNaming.fieldNamesOf(it).jsonLit } + ")")
                    }
                }
            }
        }
        return w.toString()
    }

    /**
     * The credentials an operation's answer leaves out: the ones its output's own CRUD routes leave
     * out. None of a value object's, which is sent whole.
     */
    private fun credentialsOf(op: Operation): Collection<String> =
        if (op.answersNothing() || op.output().subType == MetaObject.SUBTYPE_VALUE) emptyList()
        else KotlinTphPlan.hierarchyCredentialNames(op.output(), op.output().loader)

    /** [credentialsOf] that a route removes itself: none where [wireObjectOf] has no member for them. */
    private fun hiddenOf(op: Operation): Collection<String> = if (wireObjectOf(op) != null) emptyList() else credentialsOf(op)

    /** The object that turns a row of this operation into the JSON type of its own subtype; null for most operations. */
    private fun wireObjectOf(op: Operation): String? = op.output()?.let { output ->
        KotlinTphPlan.wireObjectName(output, output.loader)?.let { KotlinNaming.strictRef(output).substringBeforeLast('.', "").let { pkg -> if (pkg.isEmpty()) it else "$pkg.$it" } }
    }

    /** The objects an operation's rows are: its output, and a TPH base's subtypes. */
    private fun rowsOf(op: Operation): List<MetaObject> =
        listOf(op.output()) + KotlinTphPlan.planFor(op.output(), op.output().loader)?.subtypes.orEmpty().map { it.entity }

    protected open fun writeRoute(w: KotlinWriter, op: Operation) {
        writeRoute(w, op, emptyMap())
    }

    protected open fun writeRoute(w: KotlinWriter, op: Operation, providedInputStems: Map<String, String>) {
        val params = ArrayList<String>()
        val key = if (op.keyed()) op.keyField().shortName else null
        for (v in OperationWalk.pathVariables(op.path())) {
            val type = if (v == key) keyTypeOf(op) else "String"
            params += "@PathVariable(${KotlinWriter.str(v)}) ${pathParam(v)}: $type"
        }
        val readsParams = (op.input() != null && op.inputFromQuery()) || op.many()
        if (readsParams) params += "@RequestParam params: Map<String, String>"
        if (op.input() != null && !op.inputFromQuery()) params += "@RequestBody(required = false) body: JsonNode?"
        params += "request: HttpServletRequest"

        w.doc("`${op.name()}` (${op.kind().spelling()}).")
        w.line("@${mappingAnnotation(op)}(${KotlinWriter.str(op.path())})")
        if (params.size > 1) {
            w.line("fun ${op.name()}(")
            w.indented { for (p in params) w.line("$p,") }
            w.open("): ResponseEntity<Any> {")
        } else {
            w.open("fun ${op.name()}(${params[0]}): ResponseEntity<Any> {")
        }
        val args = ArrayList<String>()
        if (op.keyed()) args += pathParam(key!!)
        val input = op.input()
        if (input != null) {
            val type = Fr019SharedEnum.operationTypeOf(input, providedEnums)
            val known = knownConstant(op)
            if (op.inputFromQuery()) {
                w.line("val given = objectMapper.createObjectNode()")
                if (op.many()) {
                    w.line("params.forEach { (name, value) -> if (name in $known) given.put(name, value) }")
                } else {
                    w.line("params.forEach { (name, value) -> given.put(name, value) }")
                }
            } else {
                w.line("val given = objectOf(body)")
            }
            op.inputKeyJsonName()?.let {
                w.line("// The key is the path's: it replaces any the input names.")
                w.line("given.set<JsonNode>(${KotlinWriter.str(it)}, objectMapper.valueToTree(${pathParam(key!!)}))")
            }
            w.line("val input = readInput(given, $known, ${requiredConstant(op)}, $type::class.java)")
            providedInputStems[input.name]?.let { pStem ->
                w.line("val __providedIssues = MetaValidationIssues.Collector()")
                w.line("__validateProvided$pStem(input, __providedIssues, emptyList())")
                w.line("if (!__providedIssues.isEmpty()) throw ServiceRefusal(400, __providedIssues.body())")
            }
            args += "input"
        }
        if (op.many()) {
            if (input != null && op.inputFromQuery()) {
                w.line("val query = params.filterKeys { it !in ${knownConstant(op)} }")
                args += "query"
            } else {
                args += "params"
            }
        }
        args += "actors.actorOf(request)"
        val call = "service.${op.name()}(${args.joinToString(", ")})"
        if (op.answersNothing()) {
            w.line(call)
            w.line("return ResponseEntity.noContent().build()")
        } else {
            val hidden = hiddenOf(op)
            SentSecrets.refuse("operation \"${op.name()}\"", rowsOf(op), credentialsOf(op)) { true }
            val wireObj = wireObjectOf(op)
            val names = KotlinRedaction.hiddenArgs(hidden, renamedRows)
            w.line(
                when {
                    wireObj != null && op.many() -> "return ResponseEntity.ok($call.map { $wireObj.of(it) })"
                    wireObj != null -> "return ResponseEntity.ok($wireObj.of($call))"
                    hidden.isEmpty() -> "return ResponseEntity.ok($call)"
                    op.many() -> "return ResponseEntity.ok($call.map { stripCredentials(objectMapper, it, $names) })"
                    else -> "return ResponseEntity.ok(stripCredentials(objectMapper, $call, $names))"
                },
            )
        }
        w.close("}")
    }

    companion object {
        /** The prefix every generated Spring route mounts under, as `KotlinNaming.controllerPath`. */
        const val API_PREFIX = "/api"

        /** The Kotlin type of a keyed operation's key, as the `service` generator writes it. */
        @JvmStatic
        fun keyTypeOf(op: Operation): String = KotlinTypeMapper.kotlinTypeName(op.keyField()).copy(nullable = false).toString()

        /** The input members an operation's input may name, in declaration order. */
        @JvmStatic
        fun inputMembers(op: Operation): List<MetaField<*>> = op.input().metaFields.toList()

        /**
         * Whether a body must carry [field]: the data class gives it no default, so a body without it
         * cannot bind (the property is non-null and has no `@default`).
         */
        @JvmStatic
        fun mustBeSent(field: MetaField<*>): Boolean =
            !KotlinGenUtil.isNullableShapeProperty(field) && !DatabaseDefault.hasStartingValue(field)

        /** The constant holding an operation's input members: `SEARCH_NOTES_INPUT`. */
        @JvmStatic
        fun knownConstant(op: Operation): String = constantStem(op) + "_INPUT"

        /** The constant holding the members a body must carry: `SEARCH_NOTES_REQUIRED`. */
        @JvmStatic
        fun requiredConstant(op: Operation): String = constantStem(op) + "_REQUIRED"

        private fun constantStem(op: Operation): String =
            op.name().replace(Regex("([a-z0-9])([A-Z])"), "$1_$2").uppercase(Locale.ROOT)

        @JvmStatic
        fun mappingAnnotation(op: Operation): String {
            val m = op.method()
            return m[0] + m.substring(1).lowercase(Locale.ROOT) + "Mapping"
        }

        /** The Kotlin parameter a path variable binds to. */
        @JvmStatic
        fun pathParam(variable: String): String {
            val cleaned = variable.replace(Regex("[^A-Za-z0-9_]"), "_")
            return "path" + cleaned[0].uppercaseChar() + cleaned.substring(1)
        }
    }
}
