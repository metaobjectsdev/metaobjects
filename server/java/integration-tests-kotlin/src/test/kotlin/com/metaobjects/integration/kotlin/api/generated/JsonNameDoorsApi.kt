package com.metaobjects.integration.kotlin.api.generated

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.metaobjects.config.ApiSettings
import com.metaobjects.config.WireFormat
import com.metaobjects.field.MetaField
import com.metaobjects.generator.Generator
import com.metaobjects.generator.RunAware
import com.metaobjects.generator.kotlin.getGenerator
import com.metaobjects.generator.util.SecurityTestsWalk
import com.metaobjects.integration.kotlin.api.TomcatHost
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.loader.uri.URIHelper
import com.metaobjects.`object`.MetaObject
import com.metaobjects.render.FilesystemProvider
import com.metaobjects.render.Provider
import com.metaobjects.render.extract.ExtractionResult
import com.metaobjects.config.SourceResolver
import com.metaobjects.util.MetaDataUtil
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import jakarta.validation.Validation
import jakarta.validation.Validator
import org.jetbrains.exposed.sql.Database
import org.jetbrains.exposed.sql.SchemaUtils
import org.jetbrains.exposed.sql.Table
import org.jetbrains.exposed.sql.transactions.TransactionManager
import org.jetbrains.exposed.sql.transactions.transaction
import org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi
import org.springframework.core.annotation.AnnotatedElementUtils
import org.springframework.http.server.PathContainer
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController
import org.springframework.web.util.pattern.PathPattern
import org.springframework.web.util.pattern.PathPatternParser
import java.io.File
import java.lang.reflect.Method
import java.lang.reflect.Proxy
import java.nio.file.Files
import java.nio.file.Path
import java.sql.Connection
import java.sql.DriverManager
import java.util.Locale
import kotlin.reflect.KClass
import kotlin.reflect.KType
import kotlin.reflect.full.declaredMemberProperties
import kotlin.reflect.full.primaryConstructor

/**
 * The generated Kotlin code of the doors model, hosted over HTTP and an H2 database. The generated
 * controllers read and write the database themselves; the hand-written part, the operation bodies,
 * knows the model's names only. The seed and the stored rows are written and read by column.
 */
class JsonNameDoorsApi(dir: Path, private val corpus: JsonNode, unknownFields: String) : AutoCloseable {

    /** One mapped route, such as `GET /api/items/{id}`. */
    data class Route(val method: String, val path: String) {
        override fun toString() = "$method $path"
    }

    private val mapper = jacksonObjectMapper().findAndRegisterModules()
    private val validator: Validator = Validation.buildDefaultValidatorFactory().validator
    private val loader = load(unknownFields)
    private val generated: List<Class<*>>
    private val jdbcUrl = "jdbc:h2:mem:doors_$unknownFields;DB_CLOSE_DELAY=-1;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE"
    private val database: Database
    private val host: TomcatHost

    val routes = LinkedHashSet<Route>()

    /** What each operation body was given, by model name. */
    val received = HashMap<String, JsonNode>()

    /** The routes a request reached. */
    val called = LinkedHashSet<Route>()

    init {
        val src = Files.createDirectories(dir.resolve("src"))
        val run = GENERATORS.map { generator(it, src) }
        for (generator in run) {
            (generator as? RunAware)?.setRun(run)
            generator.execute(loader)
        }
        generated = compile(src)

        database = Database.connect(jdbcUrl, driver = "org.h2.Driver")
        transaction(database) {
            SchemaUtils.create(*TABLES.keys.map { type("${it}Table").getField("INSTANCE").get(null) as Table }.toTypedArray())
        }
        open().use { c ->
            // The cases remove and repoint rows that others refer to; the references are not their subject.
            c.createStatement().use { it.execute("SET REFERENTIAL_INTEGRITY FALSE") }
            for ((view, query) in corpus["views"].properties()) c.createStatement().use { it.execute("CREATE VIEW $view AS ${query.asText()}") }
        }

        val controllers = generated.filter { it.isAnnotationPresent(RestController::class.java) }
        for (type in controllers) {
            val prefix = type.getAnnotation(RequestMapping::class.java).value[0]
            for (method in type.methods) {
                val mapping = AnnotatedElementUtils.findMergedAnnotation(method, RequestMapping::class.java) ?: continue
                for (verb in mapping.method) for (path in mapping.path.ifEmpty { arrayOf("") }) routes.add(Route(verb.name, prefix + path))
            }
        }
        host = TomcatHost.start(mapper, *controllers.map(::construct).toTypedArray())
    }

    private fun load(unknownFields: String): MetaDataLoader {
        val loader = MetaDataLoader.fromUris("doors", listOf(URIHelper.toURI("model:file:${DOORS.resolve("meta.json")}")))
        check(loader.errors.isEmpty()) { loader.errors.toString() }
        loader.root.wireFormat = WireFormat(WireFormat.Decimals.STRING, WireFormat.NullMembers.OMIT, WireFormat.DEFAULT.durations())
        loader.root.apiSettings = ApiSettings(null, ApiSettings.UnknownFields.valueOf(unknownFields.uppercase(Locale.ROOT)))
        loader.root.physicalNaming = SourceResolver.resolvePhysicalNaming(DOORS)
        return loader
    }

    private fun generator(name: String, outDir: Path): Generator {
        val generator = getGenerator(name)!!.factory() as Generator
        generator.setArgs(mapOf("outputDir" to "$outDir", "templateRoot" to "${DOORS.resolve("templates")}", "apiPrefix" to "/api"))
        return generator
    }

    @OptIn(ExperimentalCompilerApi::class)
    private fun compile(src: Path): List<Class<*>> {
        val files = src.toFile().walk().filter { it.extension == "kt" }.sorted().toList()
        val result = KotlinCompilation().apply {
            sources = files.map { SourceFile.fromPath(it) }
            inheritClassPath = true
            messageOutputStream = System.out
        }.compile()
        check(result.exitCode == KotlinCompilation.ExitCode.OK) { "the generated code does not compile:\n${result.messages}" }
        val out = result.outputDirectory
        return out.walk().filter { it.extension == "class" }.sorted()
            .map { result.classLoader.loadClass(it.relativeTo(out).path.removeSuffix(".class").replace(File.separatorChar, '.')) }
            .toList()
    }

    private fun type(simpleName: String): Class<*> =
        generated.firstOrNull { it.simpleName == simpleName } ?: error("not generated: $simpleName")

    /** Construct a generated class, its parts filled in by type. */
    private fun construct(type: Class<*>): Any {
        val constructor = type.constructors.first()
        return constructor.newInstance(*constructor.parameterTypes.map(::part).toTypedArray())
    }

    private fun part(type: Class<*>): Any = when {
        type == ObjectMapper::class.java -> mapper
        type == Validator::class.java -> validator
        !type.isInterface -> construct(type)
        type.simpleName.endsWith("Bodies") -> proxy(type, ::operationBody)
        type.simpleName == "Actors" -> proxy(type) { _, _ -> "caller" }
        else -> error("no part for $type")
    }

    private fun proxy(type: Class<*>, call: (Method, Array<Any?>) -> Any?): Any =
        Proxy.newProxyInstance(type.classLoader, arrayOf(type)) { _, method, args -> call(method, args ?: emptyArray()) }

    /** Each operation answers the members of its input. */
    private fun operationBody(method: Method, args: Array<Any?>): Any? {
        val input = tree(args[0])
        received[method.name] = input
        return build(method.returnType.kotlin, input)
    }

    // ---- what a case asks for ------------------------------------------------------------------

    fun send(method: String, path: String, body: JsonNode?): TomcatHost.Response {
        val bare = PathContainer.parsePath(path.substringBefore('?'))
        routes.filter { it.method == method && pattern(it).matches(bare) }
            .minWithOrNull { a, b -> pattern(a).compareTo(pattern(b)) }?.let(called::add)
        return host.exchange(method, path, body?.toString())
    }

    private fun pattern(route: Route): PathPattern = PathPatternParser.defaultInstance.parse(route.path)

    /** What each generated reader of a reply makes of [text]. A prompt that answers XML has no strict reader. */
    fun parse(template: String, text: String): List<JsonNode> {
        val parser = type("${template}Parser")
        val strict = parser.methods.firstOrNull { it.name == "parse$template" }
            ?.let { tree(it.invoke(instance(parser), text)) }
        return listOfNotNull(strict) + listOf(parser, type("${template}Extractor")).map { reader ->
            val extract = reader.methods.first { it.name == "extractLenient" && it.parameterCount == 3 }
            val options = com.metaobjects.render.extract.ExtractOptions.defaults()
            tree((extract.invoke(instance(reader), loader, text, options) as ExtractionResult<*>).data())
        }
    }

    fun promptFormat(template: String): String =
        type("${template}ResponseFormat").let { it.getMethod("renderFormat").invoke(instance(it)) as String }

    fun render(template: String, payload: JsonNode): String {
        val helper = type("${template}RenderHelper")
        val render = helper.methods.first { it.name == "render" && it.parameterTypes.getOrNull(1) == Provider::class.java }
        return render.invoke(instance(helper), build(render.parameterTypes[0].kotlin, payload), FilesystemProvider(DOORS.resolve("templates"))) as String
    }

    private fun instance(type: Class<*>): Any = type.getField("INSTANCE").get(null)

    fun apiPageLines(out: Path, objectName: String): List<String> {
        generator("api-docs", Files.createDirectories(out)).execute(loader)
        return out.toFile().walk().filter { it.isFile && it.nameWithoutExtension.equals(objectName, ignoreCase = true) }
            .flatMap { it.readLines() }.toList()
    }

    fun securityTestCreateBodyKeys(objectName: String): List<String> {
        val route = SecurityTestsWalk.planOf(loader, SecurityTestsWalk.PlanOptions.defaults()).routes()
            .first { it.method() == "POST" && it.entityName() == objectName }
        return mapper.readTree(route.sampleBodyJson()).fieldNames().asSequence().toList()
    }

    /** The default database is one for the whole process: left set, every later suite would write to this one. */
    override fun close() {
        host.close()
        TransactionManager.defaultDatabase = null
        TransactionManager.closeAndUnregister(database)
    }

    // ---- the database, by column ---------------------------------------------------------------

    private fun open(): Connection = DriverManager.getConnection(jdbcUrl)

    private fun metaObject(name: String): MetaObject = loader.getMetaObjectByName("acme::doors::$name")

    private fun column(field: MetaField<*>) = field.name.replace(Regex("([A-Z])"), "_$1").lowercase(Locale.ROOT)

    /** The seed rows, and nothing else. */
    fun reset() {
        TransactionManager.defaultDatabase = database
        received.clear()
        open().use { c ->
            for (table in TABLES.values) c.createStatement().use { it.execute("DELETE FROM $table") }
            for ((name, rows) in corpus["seed"].properties()) {
                for (row in rows) insert(c, TABLES.getValue(name), metaObject(row.path("kind").asText(name)), row)
                val next = rows.maxOf { it["id"].asLong() } + 1
                c.createStatement().use { it.execute("ALTER TABLE ${TABLES[name]} ALTER COLUMN id RESTART WITH $next") }
            }
        }
    }

    private fun insert(c: Connection, table: String, owner: MetaObject, row: JsonNode) {
        val cells = row.properties().map { (name, value) -> owner.getMetaField(name) to value }
        val marks = cells.joinToString { (_, value) -> if (value.isContainerNode) "? FORMAT JSON" else "?" }
        c.prepareStatement("INSERT INTO $table (${cells.joinToString { (field, _) -> column(field) }}) VALUES ($marks)").use { insert ->
            cells.forEachIndexed { i, (field, value) ->
                insert.setObject(i + 1, when {
                    value.isContainerNode -> document(field, value, stored = true).toString()
                    value.isNumber -> value.asLong()
                    else -> value.asText()
                })
            }
            insert.executeUpdate()
        }
    }

    /** One row of [name]'s table by the names of its fields, or null. */
    fun storedRow(name: String, id: Long): JsonNode? {
        val table = TABLES[name] ?: TABLES.getValue("Asset")
        open().use { c ->
            c.createStatement().use { select ->
                val row = select.executeQuery("SELECT * FROM $table WHERE id = $id")
                if (!row.next()) return null
                val out = mapper.createObjectNode()
                for (field in metaObject(name).metaFields) {
                    val text = row.getString(column(field)) ?: continue
                    when {
                        MetaDataUtil.hasObjectRef(field) -> out.set<JsonNode>(field.name, document(field, mapper.readTree(text), stored = false))
                        field.subType in setOf("int", "long") -> out.set<JsonNode>(field.name, mapper.readTree(text))
                        else -> out.put(field.name, text)
                    }
                }
                return out
            }
        }
    }

    /** A stored document keeps its JSON names: [stored] writes them, else they are read back. */
    private fun document(field: MetaField<*>, value: JsonNode, stored: Boolean): JsonNode {
        if (!MetaDataUtil.hasObjectRef(field)) return value
        if (value.isArray) return mapper.createArrayNode().addAll(value.map { document(field, it, stored) })
        val ref = MetaDataUtil.getObjectRef(field)
        if (field.subType != "map") return document(ref, value, stored)
        return mapper.createObjectNode().apply { value.properties().forEach { (k, v) -> set<JsonNode>(k, document(ref, v, stored)) } }
    }

    private fun document(owner: MetaObject, value: JsonNode, stored: Boolean): ObjectNode {
        val out = mapper.createObjectNode()
        for (field in owner.metaFields) {
            val (from, to) = if (stored) field.name to field.jsonName else field.jsonName to field.name
            value[from]?.let { out.set<JsonNode>(to, document(field, it, stored)) }
        }
        return out
    }

    // ---- generated values by the names of their properties -------------------------------------

    /** The properties of a generated value by name, nested ones too, without the null ones. */
    private fun tree(value: Any?): JsonNode = when {
        value is List<*> -> mapper.createArrayNode().addAll(value.map(::tree))
        value is Map<*, *> -> mapper.createObjectNode().apply { value.forEach { (k, v) -> set<JsonNode>(k as String, tree(v)) } }
        value != null && value::class.isData -> mapper.createObjectNode().apply {
            for (property in value::class.declaredMemberProperties) {
                property.getter.call(value)?.let { set<JsonNode>(property.name, tree(it)) }
            }
        }
        // Read back from text, so a number compares with one from the case file.
        else -> mapper.readTree(mapper.writeValueAsString(value))
    }

    private fun build(type: KClass<*>, values: JsonNode): Any {
        val constructor = type.primaryConstructor!!
        return constructor.callBy(constructor.parameters.filter { values.has(it.name!!) }
            .associateWith { typed(it.type, values[it.name!!]) })
    }

    private fun typed(type: KType, value: JsonNode): Any? {
        val kind = type.classifier as KClass<*>
        return when {
            value.isNull -> null
            kind == List::class -> value.map { typed(type.arguments[0].type!!, it) }
            kind == Map::class -> value.properties().associate { (k, v) -> k to typed(type.arguments[1].type!!, v) }
            kind.isData -> build(kind, value)
            else -> mapper.treeToValue(value, kind.javaObjectType)
        }
    }

    companion object {
        val DOORS: Path = Path.of(System.getProperty("user.dir"))
            .resolve("../../../fixtures/json-name-conformance/doors").normalize()

        /** Every generator whose output takes part in a door; the pages are run by their own case. */
        private val GENERATORS = listOf(
            "entity", "exposed-table", "filter-allowlist", "relations", "routes", "repository", "names", "rules-names",
            "service", "service-routes", "report-export", "extractor", "output-parser", "output-prompt", "render-helper",
        )

        /** The saved entities, each with its table; a subtype's rows are in its base's. */
        private val TABLES = linkedMapOf(
            "SiteAsset" to "site_assets", "Item" to "items", "Stamp" to "stamps", "Asset" to "assets", "Site" to "sites",
        )
    }
}
