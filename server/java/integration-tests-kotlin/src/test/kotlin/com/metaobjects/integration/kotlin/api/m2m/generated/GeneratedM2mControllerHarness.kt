package com.metaobjects.integration.kotlin.api.m2m.generated

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.metaobjects.integration.kotlin.api.TomcatHost
import com.metaobjects.generator.kotlin.KotlinEntityGenerator
import com.metaobjects.generator.kotlin.KotlinExposedTableGenerator
import com.metaobjects.generator.kotlin.KotlinFilterAllowlistGenerator
import com.metaobjects.generator.kotlin.KotlinNamesGenerator
import com.metaobjects.generator.kotlin.KotlinRelationsGenerator
import com.metaobjects.generator.kotlin.KotlinSpringControllerGenerator
import com.metaobjects.integration.kotlin.PostgresContainer
import com.metaobjects.loader.uri.URIHelper
import com.metaobjects.metadata.ktx.loadUris
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import org.jetbrains.exposed.sql.Database
import org.jetbrains.exposed.sql.SchemaUtils
import org.jetbrains.exposed.sql.Table
import org.jetbrains.exposed.sql.transactions.transaction
import java.net.URI
import java.nio.file.Files
import java.nio.file.Path
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText

/**
 * FR-018 Unit 11 (Kotlin) — host the GENERATED Kotlin Spring `@RestController`s for
 * the shared M:N corpus (`Post`/`Person`/`Account`) over real HTTP (an embedded Tomcat,
 * [TomcatHost]) and drive the M:N traversal scenarios against them.
 *
 * FW-8 (FR-018 x FR-017): `Account` is the TPH discriminator base
 * (`MemberAccount`/`GuestAccount` concrete subtypes, `ScopedAccount` an abstract mid
 * level). Unlike Java's port (a repository INTERFACE the consumer implements), the
 * Kotlin generated controller embeds the Exposed query directly, so both TPH gates
 * are baked into the GENERATED code with no hand-written seam:
 *  - SOURCE side (rule c): a subtype-scoped route (e.g. `member/{id}/scopes`) composes
 *    a Stage-0 `(AccountTable.id eq id) and (AccountTable.kind eq AccountKind.Member)`
 *    check before ever calling the join helper — a mismatch short-circuits to `200 []`.
 *  - TARGET side (`Post.reviewers` -> `MemberAccount`): [KotlinRelationsGenerator] ANDs
 *    `AccountTable.kind eq AccountKind.Member` directly into the Exposed join
 *    (`PostRelations.kt`'s `reviewersQuery`), so no widened seam is needed at all.
 *
 * Mechanism (the SP-F generate→compile→load pattern, mirroring the Kotlin Author
 * harness — but adding [KotlinRelationsGenerator], whose `<Source>Table.<relation>Query`
 * Exposed join helper the generated controller's M:N endpoints call):
 *  1. Load `fixtures/api-contract-conformance/m2m/meta.json`.
 *  2. Run the six generators — [KotlinEntityGenerator] (the `Tag`/`Person`/`Account`/...
 *     data classes = controller response bodies, plus the materialized `AccountKind`
 *     enum), [KotlinNamesGenerator], [KotlinExposedTableGenerator] (the `<Entity>Table`
 *     objects — TPH subtypes fold into `AccountTable`, no table of their own),
 *     [KotlinRelationsGenerator] (the `<Source>Relations.kt` M:N junction-join query
 *     helpers), [KotlinFilterAllowlistGenerator], and [KotlinSpringControllerGenerator]
 *     (the controllers, `AccountController` additionally per-subtype-scoped). The
 *     `PostController`/`PersonController`/`AccountController` emitted here (with their
 *     GENERATED `GET /{id}/<relation>` traversal sub-resources delegating to the Exposed
 *     join helpers) are the artifacts under test, hosted UNMODIFIED.
 *  3. Compile every emitted `.kt` via kctfork (`inheritClassPath = true` → Spring +
 *     Exposed + serialization resolve from the test classpath).
 *  4. Provide the consumer persistence seam: the Kotlin controller embeds bare Exposed
 *     `transaction { }` against the thread-bound DEFAULT database. The harness connects
 *     Exposed to a Postgres testcontainer, creates the GENERATED `<Entity>Table` schemas via
 *     `SchemaUtils.create`, and seeds them with raw JDBC INSERTs (the corpus is keyed by
 *     physical table name). The generated controller's own Exposed join + map runs
 *     genuinely end-to-end against it. The testcontainer DB bootstrap is the ONLY hand-written
 *     piece — test scaffolding, not a conformance subject (real DB behavior is gated by
 *     persistence-conformance).
 *  5. Instantiate the generated controllers and serve all of them from ONE embedded
 *     Tomcat over a real socket ([TomcatHost]).
 *
 * The harness is built ONCE; the controllers and their Tomcat are rebuilt from a fresh
 * Postgres database in [reset] per scenario (isolation).
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class GeneratedM2mControllerHarness(
    corpusRoot: Path,
    genDir: Path,
    private val seed: Map<String, List<Map<String, Any?>>>,
) : AutoCloseable {

    private val mapper: ObjectMapper = ObjectMapper().registerKotlinModule()

    private val classLoader: ClassLoader
    private val postControllerClass: Class<*>
    private val personControllerClass: Class<*>
    private val accountControllerClass: Class<*> // FW-8 TPH base
    // PostCategory — no relationship; mounted so the GENERATED controller's route PATH
    // is exercised over HTTP rather than only asserted as a string.
    private val postCategoryControllerClass: Class<*>

    /** The generated `<Entity>Table` singletons, in dependency-safe create order. */
    private val tables: List<Table>

    private var host: TomcatHost? = null
    private var activeContainer: PostgresContainer? = null

    init {
        // 1. Load the corpus metadata.
        val metaJson = corpusRoot.resolve("meta.json")
        val uri: URI = URIHelper.toURI(
            "model:file:" + metaJson.toAbsolutePath().toString().replace('\\', '/'))
        val loader = loadUris("api-contract-m2m-generated", listOf(uri))
        // ADR-0058 — this corpus's committed .metaobjects/config.json (at corpusRoot,
        // fixtures/api-contract-conformance/) declares naming.columns: literal; every field
        // here declares no @column, so the generated columns and the runtime's reads of them
        // depend on this. Read with the SAME NeutralConfig reader every port uses.
        loader.root.physicalNaming =
            com.metaobjects.config.SourceResolver.resolvePhysicalNaming(corpusRoot)
        // ADR-0019 Amendment 2: the same file pins wire (decimals: string, nullMembers: omit), so the
        // generated serializers write the portable form. Discovered by walking up from the meta file, so a
        // sub-corpus directory (jsonb/, m2m/, ...) reads the config at the api-contract corpus root.
        loader.root.wireFormat = com.metaobjects.config.SourceResolver
            .discoverWireFormat(listOf(java.nio.file.Path.of(corpusRoot.toString(), "meta.json").toUri()))
            .orElse(com.metaobjects.config.WireFormat.DEFAULT)

        // 2. Generate entity data classes + Exposed tables + relation join helpers + filter
        //    allowlists + controllers, UNMODIFIED.
        val srcDir = genDir.resolve("src")
        Files.createDirectories(srcDir)
        for (g in listOf(
            KotlinEntityGenerator(),
            KotlinNamesGenerator(),
            KotlinExposedTableGenerator(),
            KotlinRelationsGenerator(),
            KotlinFilterAllowlistGenerator(),
            KotlinSpringControllerGenerator(),
        )) {
            // Task 6 — free compile-level proof that <Entity>Names const val references
            // actually resolve; useNames is ignored by every other generator.
            g.setArgs(mapOf("outputDir" to srcDir.toString(), "useNames" to "true"))
            g.execute(loader)
        }

        // 3. Compile every emitted .kt against the test classpath.
        val sources = Files.walk(srcDir).use { stream ->
            stream.filter { it.isRegularFile() && it.toString().endsWith(".kt") }
                .map { path ->
                    SourceFile.kotlin(srcDir.relativize(path).toString().replace('/', '_'), path.readText())
                }
                .toList()
        }
        check(sources.isNotEmpty()) { "no generated .kt sources under $srcDir" }

        val result = KotlinCompilation().apply {
            this.sources = sources
            inheritClassPath = true
            messageOutputStream = System.out
        }.compile()
        check(result.exitCode == KotlinCompilation.ExitCode.OK) {
            "generated Kotlin failed to compile:\n${result.messages}"
        }

        // 4. Load the compiled generated classes.
        classLoader = result.classLoader
        postControllerClass = classLoader.loadClass("$ENTITY_PKG.PostController")
        personControllerClass = classLoader.loadClass("$ENTITY_PKG.PersonController")
        accountControllerClass = classLoader.loadClass("$ENTITY_PKG.AccountController")
        postCategoryControllerClass = classLoader.loadClass("$ENTITY_PKG.PostCategoryController")
        // SchemaUtils.create resolves FK dependency order itself, but list the referenced
        // tables (posts/tags/people/accounts) before the junctions for readability. FW-8:
        // MemberAccount/GuestAccount fold into AccountTable — no table of their own.
        tables = listOf(
            "PostTable", "TagTable", "PersonTable", "PostTagTable", "FollowTable", "FriendshipTable",
            "AccountTable", "AccountTagTable", "ScopedAccountTagTable", "MemberAccountTagTable", "PostReviewerTable",
            // PostCategoryTable maps to the physical "blog_categories" (its @table), which
            // is deliberately unlike its route segment.
            "PostCategoryTable",
        ).map { loadTable(it) }
    }

    /**
     * Rebuild the controllers and their Tomcat against a fresh, freshly-seeded Postgres
     * database (one Testcontainers container per scenario, for isolation). Postgres
     * (not H2) is used here because the corpus is Postgres-only (ADR-0015) AND because
     * Postgres preserves the generated Exposed tables' quoted lowercase identifiers
     * (`"posts"`) — H2's default upper-folding diverges from the seed/schema identifiers.
     */
    fun reset(extraPostTags: com.metaobjects.integration.kotlin.api.m2m.M2mScenarios.ExtraPostTags? = null) {
        activeContainer?.close()
        val pg = PostgresContainer()
        activeContainer = pg
        val db = Database.connect(pg.jdbcUrl, driver = "org.postgresql.Driver",
            user = pg.username, password = pg.password)
        transaction(db) {
            SchemaUtils.create(*tables.toTypedArray())
            seedRaw(extraPostTags)
        }
        // FR-036: the generated controller ctors now also take a jakarta Validator.
        val validator = jakarta.validation.Validation.buildDefaultValidatorFactory().validator
        // FW-8: the TPH base controller takes the SAME (ObjectMapper, Validator) shape —
        // it embeds its own Exposed queries, so there is no repository ctor arg to widen.
        fun controller(cls: Class<*>): Any =
            cls.getDeclaredConstructor(ObjectMapper::class.java, jakarta.validation.Validator::class.java).newInstance(mapper, validator)
        // All four controllers on ONE server: Spring's own request mappings route between
        // them, as they would in an adopter's app.
        host?.close()
        host = TomcatHost.start(mapper,
            controller(postControllerClass), controller(personControllerClass),
            controller(accountControllerClass), controller(postCategoryControllerClass))
    }

    /** Issue an M:N traversal request; Spring routes it to the controller owning the path. */
    fun exchange(method: String, path: String): Response {
        val server = host ?: error("reset() must be called before exchange()")
        val res = server.exchange(method, path, null)
        return Response(res.status, res.body)
    }

    fun parseBody(body: String?): Any? = TomcatHost.parseBody(mapper, body)

    override fun close() {
        host?.close()
        activeContainer?.close()
    }

    data class Response(val status: Int, val body: String)

    // -----------------------------------------------------------------------
    // helpers
    // -----------------------------------------------------------------------

    /**
     * Seed the six generated tables with raw JDBC INSERTs against the open Exposed
     * transaction connection. Raw SQL (rather than typed Exposed inserts) keeps the
     * seam minimal + decoupled from each table object's column DSL.
     *
     * The physical COLUMN identifiers are derived from the corpus field names via
     * [camelToSnake] — mirroring the rule [KotlinExposedTableGenerator] applies when it
     * emits the schema — so a junction field like `postId` lands in the generated
     * `post_id` column. The values are read from the corpus seed by the original
     * (camelCase) key, then written to the snake_case physical column. Single-word
     * columns (`id`/`title`/`name`) are unaffected.
     */
    private fun seedRaw(extraPostTags: com.metaobjects.integration.kotlin.api.m2m.M2mScenarios.ExtraPostTags? = null) {
        val conn = org.jetbrains.exposed.sql.transactions.TransactionManager
            .current().connection.connection as java.sql.Connection
        fun bind(ps: java.sql.PreparedStatement, idx: Int, v: Any?) {
            if (v is Number) ps.setLong(idx, v.toLong()) else ps.setObject(idx, v)
        }
        // table -> ordered field keys (camelCase, as in the corpus seed).
        fun exec(table: String, vararg fieldKeys: String) {
            val cols = fieldKeys.joinToString(", ") { "\"${camelToSnake(it)}\"" }
            val qs = fieldKeys.joinToString(", ") { "?" }
            conn.prepareStatement("INSERT INTO \"$table\" ($cols) VALUES ($qs)").use { ps ->
                for (r in M2mSeedAccess.rows(seed, table)) {
                    fieldKeys.forEachIndexed { i, k -> bind(ps, i + 1, r[k]) }
                    ps.executeUpdate()
                }
            }
        }
        exec("posts", "id", "title")
        exec("tags", "id", "name")
        exec("post_tags", "postId", "tagId")
        exec("people", "id", "name")
        exec("follows", "followerId", "followeeId")
        exec("friendships", "personAId", "personBId")
        // FW-8 (FR-018 x FR-017): the TPH discriminator base's single shared table. "kind"
        // is the Exposed enumerationByName column — it stores the enum's own NAME, which is
        // exactly the corpus seed's "Member"/"Guest" string, so the generic bind() above
        // still applies there. karma/invitedBy are subtype-specific — explicit typed binding
        // (not the generic bind() helper) so a null there is never mis-typed against Postgres'
        // strict parameter-type inference (karma is INTEGER, not BIGINT — bind()'s Number
        // branch would call setLong).
        insertAccounts(conn)
        exec("blog_categories", "id", "name")
        exec("account_tags", "accountId", "tagId")
        exec("scoped_account_tags", "accountId", "tagId")
        exec("member_account_tags", "accountId", "tagId")
        exec("post_reviewers", "postId", "accountId")
        if (extraPostTags != null && extraPostTags.count > 0) {
            conn.prepareStatement("INSERT INTO \"posts\" (\"id\", \"title\") VALUES (?, ?)").use { ps ->
                ps.setLong(1, extraPostTags.postId)
                ps.setString(2, "Bulk")
                ps.executeUpdate()
            }
            val postCol = camelToSnake("postId")
            val tagCol = camelToSnake("tagId")
            conn.prepareStatement("INSERT INTO \"tags\" (\"id\", \"name\") VALUES (?, ?)").use { psTag ->
                conn.prepareStatement("INSERT INTO \"post_tags\" (\"$postCol\", \"$tagCol\") VALUES (?, ?)").use { psLink ->
                    for (i in 1..extraPostTags.count) {
                        val id = 1000L + i
                        psTag.setLong(1, id)
                        psTag.setString(2, "tag-%04d".format(i))
                        psTag.addBatch()
                        psLink.setLong(1, extraPostTags.postId)
                        psLink.setLong(2, id)
                        psLink.addBatch()
                    }
                    psTag.executeBatch()
                    psLink.executeBatch()
                }
            }
        }
    }

    private fun insertAccounts(conn: java.sql.Connection) {
        conn.prepareStatement(
            "INSERT INTO \"accounts\" (id, kind, handle, karma, invited_by) VALUES (?, ?, ?, ?, ?)"
        ).use { ps ->
            for (r in M2mSeedAccess.rows(seed, "accounts")) {
                ps.setLong(1, (r["id"] as Number).toLong())
                ps.setString(2, r["kind"] as String)
                ps.setString(3, r["handle"] as String)
                val karma = r["karma"]
                if (karma is Number) ps.setInt(4, karma.toInt()) else ps.setNull(4, java.sql.Types.INTEGER)
                val invitedBy = r["invitedBy"]
                if (invitedBy != null) ps.setString(5, invitedBy as String) else ps.setNull(5, java.sql.Types.VARCHAR)
                ps.executeUpdate()
            }
        }
    }

    private fun loadTable(simpleName: String): Table =
        classLoader.loadClass("$ENTITY_PKG.$simpleName").getDeclaredField("INSTANCE").get(null) as Table


    private companion object {
        const val ENTITY_PKG = "acme.social"

        /**
         * Mirror of `KotlinGenUtil.camelToSnake` (which is `internal` to codegen-kotlin):
         * insert `_` at a lower/digit→Upper boundary or an Upper→Upper→lower acronym
         * boundary, then lowercase. `postId`→`post_id`, `personAId`→`person_a_id`,
         * `id`→`id`. Used only to address the GENERATED snake_case junction columns when
         * seeding; the generated schema is the source of truth.
         */
        fun camelToSnake(name: String): String {
            if (name.isEmpty()) return name
            val sb = StringBuilder(name.length + 4)
            for (i in name.indices) {
                val c = name[i]
                if (i > 0 && c.isUpperCase()) {
                    val prev = name[i - 1]
                    val next = if (i + 1 < name.length) name[i + 1] else null
                    if (prev.isLowerCase() || prev.isDigit() ||
                        (prev.isUpperCase() && next != null && next.isLowerCase())) {
                        sb.append('_')
                    }
                }
                sb.append(c.lowercaseChar())
            }
            return sb.toString()
        }
    }

    /** Seed-row accessor kept local so the `generated` package needs no cross-package import. */
    private object M2mSeedAccess {
        fun rows(seed: Map<String, List<Map<String, Any?>>>, table: String) = seed[table] ?: emptyList()
    }
}
