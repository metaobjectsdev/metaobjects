package com.metaobjects.integration.kotlin.api.generated

import ch.qos.logback.classic.Level
import ch.qos.logback.classic.Logger
import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.core.read.ListAppender
import com.metaobjects.generator.kotlin.KotlinEntityGenerator
import com.metaobjects.generator.kotlin.KotlinExposedTableGenerator
import com.metaobjects.generator.kotlin.KotlinRepositoryGenerator
import com.metaobjects.metadata.ktx.loadString
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import org.junit.jupiter.api.io.TempDir
import org.slf4j.LoggerFactory
import java.nio.file.Files
import java.nio.file.Path
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * FR-035 Phase 2 — the REAL gate for [KotlinRepositoryGenerator]. A golden pins the emitted
 * TEXT; this proves the emitted repository COMPILES and RUNS: generate → compile (Exposed on
 * classpath) → load → create an H2 schema → exercise insert / findById / patch / update / delete.
 *
 * Two entities, because the two insert branches differ and both matter to #197:
 *   - an INCREMENT PK — insert must skip the PK and return the DB-assigned id;
 *   - a UUID PK       — insert must return the generated uuid (the original #197 pain).
 *
 * The `patch` case is the #198 property: patch ONE column and assert the OTHER survives — a
 * full-row write would clobber it.
 *
 * A hand-written driver object is compiled ALONGSIDE the generated sources so the repository is
 * exercised in TYPE-SAFE Kotlin (a renamed generated symbol is a compile error here, not a
 * reflection surprise); the test invokes `run(jdbcUrl)` reflectively and asserts it returns "OK".
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class RepositoryGeneratorRunTest {

    // --- increment-PK entity ---------------------------------------------------------------
    private val incFixture = """{
      "metadata.root": { "package": "acme::repo", "children": [
        { "object.entity": { "name": "Item", "children": [
            { "source.rdb":   { "@table": "items" } },
            { "field.long":   { "name": "id" } },
            { "field.string": { "name": "label", "@required": true, "@maxLength": 200 } },
            { "field.string": { "name": "note" } },
            { "identity.primary": { "@fields": "id", "@generation": "increment" } }
        ] } }
      ] }
    }""".trimIndent()

    // Everything runs inside ONE outer transaction(db): SchemaUtils.create lets Exposed own the
    // exact table/column names, and the repository's own transaction{} blocks JOIN this outer one
    // (Exposed default), so they share the connection + the just-created schema — no H2 in-memory
    // cross-connection visibility surprises, and no manual DDL name-matching.
    private val incDriver = """
        package acme.repo
        import org.jetbrains.exposed.sql.Database
        import org.jetbrains.exposed.sql.SchemaUtils
        import org.jetbrains.exposed.sql.transactions.transaction

        object ItemRepoDriver {
            fun run(jdbcUrl: String): String {
                val db = Database.connect(jdbcUrl, driver = "org.h2.Driver")
                return transaction(db) {
                    SchemaUtils.create(ItemTable)
                    val repo = ItemRepositoryBase()

                    // insert must SKIP the PK and return the DB-assigned id
                    val created = repo.insert(Item(label = "a", note = "n1"))
                    check(created.id != null && created.id != 0L) { "insert did not return a DB-assigned id: ${'$'}{created.id}" }
                    val id = created.id!!
                    check(created.label == "a") { "insert lost label" }

                    check(repo.findById(id)?.label == "a") { "findById" }

                    // patch ONE column — the OMITTED one must survive (#198)
                    val patched = repo.patch(id) { it[ItemTable.label] = "b" }
                    check(patched?.label == "b") { "patch label -> ${'$'}{patched?.label}" }
                    check(patched?.note == "n1") { "patch clobbered the omitted note: ${'$'}{patched?.note}" }

                    // full-row update
                    val updated = repo.update(id, Item(id = id, label = "c", note = "n2"))
                    check(updated?.label == "c" && updated.note == "n2") { "update -> ${'$'}updated" }

                    check(repo.delete(id)) { "delete returned false" }
                    check(repo.findById(id) == null) { "row still present after delete" }
                    "OK"
                }
            }
        }
    """.trimIndent()

    // --- uuid-PK entity --------------------------------------------------------------------
    private val uuidFixture = """{
      "metadata.root": { "package": "acme::repo", "children": [
        { "object.entity": { "name": "Doc", "children": [
            { "source.rdb":   { "@table": "docs" } },
            { "field.uuid":   { "name": "id" } },
            { "field.string": { "name": "title", "@required": true, "@maxLength": 200 } },
            { "field.string": { "name": "tag" } },
            { "identity.primary": { "@fields": "id", "@generation": "uuid" } }
        ] } }
      ] }
    }""".trimIndent()

    // Same one-outer-transaction pattern. SchemaUtils.create(DocTable) exercises the generated
    // uuid table (incl. its server-side default) against H2; the repository CLIENT-generates the
    // uuid regardless, so the returned id is deterministic and does not depend on reading a
    // DB-default value back.
    private val uuidDriver = """
        package acme.repo
        import org.jetbrains.exposed.sql.Database
        import org.jetbrains.exposed.sql.SchemaUtils
        import org.jetbrains.exposed.sql.transactions.transaction

        object DocRepoDriver {
            fun run(jdbcUrl: String): String {
                val db = Database.connect(jdbcUrl, driver = "org.h2.Driver")
                return transaction(db) {
                    SchemaUtils.create(DocTable)
                    val repo = DocRepositoryBase()

                    // insert must return the GENERATED uuid (the #197 pain)
                    val created = repo.insert(Doc(title = "x", tag = "t1"))
                    check(created.id != null) { "uuid insert returned no id" }
                    val id = created.id!!
                    check(created.title == "x") { "insert lost title" }

                    check(repo.findById(id)?.title == "x") { "findById by uuid" }

                    // patch ONE column — the OMITTED one must survive (#198)
                    val patched = repo.patch(id) { it[DocTable.title] = "y" }
                    check(patched?.title == "y") { "patch title" }
                    check(patched?.tag == "t1") { "patch clobbered the omitted tag: ${'$'}{patched?.tag}" }

                    check(repo.delete(id)) { "delete returned false" }
                    check(repo.findById(id) == null) { "uuid row still present after delete" }
                    "OK"
                }
            }
        }
    """.trimIndent()

    // --- #214 write-through entity read-view --------------------------------------------------
    // Customer (table `customers`) + a write-through Order: a writable `orders` table source AND a
    // read-only replica view `v_order_with_customer`, with a DERIVED `customerName` pass-through
    // (Customer.name via the Order.customer relationship). The repository writes to `orders` and
    // re-reads through the view, so the returned Order carries the view-computed derived column.
    private val writeThroughFixture = """{
      "metadata.root": { "package": "acme::repo", "children": [
        { "object.entity": { "name": "Customer", "children": [
            { "field.long":   { "name": "id" } },
            { "field.string": { "name": "fullName", "@required": true, "@maxLength": 200 } },
            { "source.rdb":   { "@table": "customers" } },
            { "identity.primary": { "@fields": "id", "@generation": "increment" } }
        ] } },
        { "object.entity": { "name": "Order", "children": [
            { "source.rdb": { "@role": "primary", "@table": "orders" } },
            { "source.rdb": { "@role": "replica", "@kind": "view", "@view": "v_order_with_customer" } },
            { "field.long":   { "name": "id" } },
            { "field.long":   { "name": "customerId", "@required": true } },
            { "field.string": { "name": "customerName", "children": [
                { "origin.passthrough": { "@from": "acme::repo::Customer.fullName", "@via": "Order.customer" } }
            ] } },
            { "relationship.association": { "name": "customer", "@objectRef": "Customer", "@cardinality": "one" } },
            { "identity.primary":   { "@fields": "id", "@generation": "increment" } },
            { "identity.reference": { "name": "ref_customer", "@fields": "customerId", "@references": "Customer" } }
        ] } }
      ] }
    }""".trimIndent()

    // Reads route to the view, writes to the table. SchemaUtils.create builds the two tables; the
    // view is created by hand (Exposed cannot CREATE a view — its OrderView object is SELECT-only).
    // The derived customerName is NOT a column of the `orders` table; the repository must read it
    // back through v_order_with_customer (read-your-writes across the write→view boundary).
    private val writeThroughDriver = """
        package acme.repo
        import org.jetbrains.exposed.sql.Database
        import org.jetbrains.exposed.sql.SchemaUtils
        import org.jetbrains.exposed.sql.transactions.transaction

        object OrderRepoDriver {
            fun run(jdbcUrl: String): String {
                val db = Database.connect(jdbcUrl, driver = "org.h2.Driver")
                return transaction(db) {
                    SchemaUtils.create(CustomerTable, OrderTable)
                    exec(
                        "CREATE VIEW v_order_with_customer AS " +
                        "SELECT o.id AS id, o.customer_id AS customer_id, c.full_name AS customer_name " +
                        "FROM orders o JOIN customers c ON o.customer_id = c.id"
                    )
                    val customers = CustomerRepositoryBase()
                    val orders = OrderRepositoryBase()

                    val cust = customers.insert(Customer(fullName = "Acme"))
                    val custId = cust.id!!

                    // insert writes the `orders` table, then RE-READS through the view — so the
                    // returned Order carries the derived customerName the write table never stored.
                    val created = orders.insert(Order(customerId = custId))
                    check(created.id != null) { "order insert did not return a PK" }
                    check(created.customerId == custId) { "insert lost customerId: ${'$'}{created.customerId}" }
                    check(created.customerName == "Acme") {
                        "read-your-writes FAILED: derived customerName not read back through the view: ${'$'}{created.customerName}"
                    }

                    // findById reads through the view too.
                    val fetched = orders.findById(created.id!!)
                    check(fetched?.customerName == "Acme") {
                        "findById through the view lost the derived column: ${'$'}{fetched?.customerName}"
                    }

                    check(orders.delete(created.id!!)) { "order delete returned false" }
                    check(orders.findById(created.id!!) == null) { "order row still present after delete" }
                    "OK"
                }
            }
        }
    """.trimIndent()

    // --- the optional methods ---------------------------------------------------------------
    // One entity with every kind of key: a unique one, a partial unique one, an enum lookup, a
    // two-field lookup, a foreign key, an expression index (no field, so no finder) and a second
    // declaration of the unique key (one finder, still single-row). @autoSet proves writeColumns
    // leaves the stamped column to insert.
    private val optionsFixture = """{
      "metadata.root": { "package": "acme::repo", "children": [
        { "object.entity": { "name": "Team", "children": [
            { "source.rdb":   { "@table": "teams" } },
            { "field.long":   { "name": "id" } },
            { "field.string": { "name": "name", "@required": true, "@maxLength": 200 } },
            { "identity.primary": { "@fields": "id", "@generation": "increment" } }
        ] } },
        { "object.entity": { "name": "Member", "children": [
            { "source.rdb":   { "@table": "members" } },
            { "field.long":   { "name": "id" } },
            { "field.long":   { "name": "teamId", "@required": true } },
            { "field.string": { "name": "email", "@required": true, "@maxLength": 200 } },
            { "field.string": { "name": "badge", "@maxLength": 20 } },
            { "field.enum":   { "name": "status", "@required": true, "@values": ["ACTIVE", "GONE"] } },
            { "field.date":   { "name": "joinedOn", "@required": true } },
            { "field.timestamp": { "name": "createdAt", "@required": true, "@autoSet": "onCreate" } },
            { "identity.primary":   { "@fields": "id", "@generation": "increment" } },
            { "identity.secondary": { "name": "by_email", "@fields": ["email"] } },
            { "identity.secondary": { "name": "live_badge", "@fields": ["badge"], "@where": "status = 'ACTIVE'" } },
            { "identity.reference": { "name": "ref_team", "@fields": "teamId", "@references": "Team" } },
            { "index.lookup": { "name": "ix_status", "@fields": ["status"] } },
            { "index.lookup": { "name": "ix_team_joined", "@fields": ["teamId", "joinedOn"] } },
            { "index.lookup": { "name": "ix_email", "@fields": ["email"] } },
            { "index.lookup": { "name": "ix_lower_email", "@expr": "lower(email)" } }
        ] } }
      ] }
    }""".trimIndent()

    private val optionsDriver = """
        package acme.repo
        import java.time.Instant
        import java.time.LocalDate
        import org.jetbrains.exposed.sql.Database
        import org.jetbrains.exposed.sql.SchemaUtils
        import org.jetbrains.exposed.sql.insert
        import org.jetbrains.exposed.sql.statements.UpdateBuilder
        import org.jetbrains.exposed.sql.transactions.transaction

        class CountingMembers : MemberRepositoryBase() {
            var transactions = 0
            override fun <T> inTransaction(block: () -> T): T { transactions++; return super.inTransaction(block) }
            // An override reaches insert as well as a caller's own statement.
            override fun writeColumns(stmt: UpdateBuilder<*>, dto: Member) {
                super.writeColumns(stmt, dto)
                stmt[MemberTable.email] = dto.email.lowercase()
            }
        }

        object MemberRepoDriver {
            fun run(jdbcUrl: String): String {
                val db = Database.connect(jdbcUrl, driver = "org.h2.Driver")
                return transaction(db) {
                    SchemaUtils.create(TeamTable, MemberTable)
                    val teamId = TeamRepositoryBase().insert(Team(name = "t")).id!!
                    val repo = CountingMembers()
                    val day = LocalDate.of(2026, 1, 2)
                    fun member(email: String, badge: String?, status: MemberStatus) = Member(
                        teamId = teamId, email = email, badge = badge, status = status, joinedOn = day, createdAt = Instant.EPOCH,
                    )
                    val a = repo.insert(member("A@x", "7", MemberStatus.ACTIVE))
                    check(a.email == "a@x") { "insert did not go through writeColumns: ${'$'}a" }
                    check(a.createdAt != Instant.EPOCH) { "insert did not stamp createdAt" }
                    repo.insert(member("b@x", "7", MemberStatus.GONE))

                    // The caller's own statement, with the generated column list.
                    MemberTable.insert {
                        repo.writeColumns(it, member("c@x", null, MemberStatus.GONE))
                        it[MemberTable.createdAt] = Instant.EPOCH
                    }

                    check(repo.findAll().size == 3) { "findAll" }
                    val one: Member? = repo.findByEmail("a@x")
                    check(one?.id == a.id) { "unique finder" }
                    check(repo.findByEmail("nobody@x") == null) { "unique finder, no row" }
                    // Unique only among ACTIVE rows, so two rows can hold the badge.
                    val badges: List<Member> = repo.findByBadge("7")
                    check(badges.size == 2) { "partial unique finder" }
                    check(repo.findByStatus(MemberStatus.GONE).size == 2) { "enum finder" }
                    check(repo.findByTeamId(teamId).size == 3) { "foreign key finder" }
                    check(repo.findByTeamIdAndJoinedOn(teamId, day).size == 3) { "two-field finder" }
                    check(repo.findByTeamIdAndJoinedOn(teamId, day.plusDays(1)).isEmpty()) { "two-field finder, second key" }

                    val before = repo.transactions
                    repo.findById(a.id!!)
                    repo.update(a.id!!, a)
                    repo.patch(a.id!!) { it[MemberTable.badge] = "8" }
                    repo.insertPreserving(member("d@x", null, MemberStatus.GONE))
                    repo.delete(a.id!!)
                    check(repo.transactions - before == 5) { "a method skipped inTransaction: ${'$'}{repo.transactions - before}" }
                    "OK"
                }
            }
        }
    """.trimIndent()

    private val allOptions = listOf("emitFindAll", "emitIndexFinders", "emitColumnWriter", "emitTransactionHook")

    @Test
    fun `optional methods — index finders, findAll, writeColumns and inTransaction`() {
        runRepoScenario(
            "repo-options", optionsFixture, "MemberRepoDriver", optionsDriver,
            "jdbc:h2:mem:repo_options;DB_CLOSE_DELAY=-1;MODE=PostgreSQL",
            repositoryArgs = allOptions.associateWith { "true" },
        )
    }

    @Test
    fun `optional methods are off by default, and each arg adds only its own`() {
        fun emit(args: Map<String, String>): String {
            val outDir = Files.createTempDirectory("repo-args-")
            try {
                KotlinRepositoryGenerator().apply { setArgs(args + ("outputDir" to outDir.toString())) }
                    .execute(loadString("repo-args", optionsFixture))
                return outDir.resolve("acme/repo/MemberRepositoryBase.kt").readText()
            } finally {
                outDir.toFile().deleteRecursively()
            }
        }
        val methods = Regex("""fun (?:<T> )?(\w+)\(""")
        fun names(src: String) = methods.findAll(src).map { it.groupValues[1] }.toSet()

        val off = emit(emptyMap())
        assertEquals(off, emit(allOptions.associateWith { "false" }))
        val finders = setOf("findByEmail", "findByBadge", "findByTeamId", "findByStatus", "findByTeamIdAndJoinedOn")
        val added = mapOf(
            "emitFindAll" to setOf("findAll"), "emitIndexFinders" to finders,
            "emitColumnWriter" to setOf("writeColumns"), "emitTransactionHook" to setOf("inTransaction"),
        )
        for ((arg, expected) in added) assertEquals(expected, names(emit(mapOf(arg to "true"))) - names(off), arg)
    }

    @Test
    fun `write-through repository — insert re-reads the derived column through the view (read-your-writes)`() {
        runRepoScenario("repo-wt", writeThroughFixture, "OrderRepoDriver", writeThroughDriver, "jdbc:h2:mem:repo_wt;DB_CLOSE_DELAY=-1;MODE=PostgreSQL")
    }

    @Test
    fun `increment-PK repository — insert returns id, findById, patch keeps omitted col, update, delete`() {
        runRepoScenario("repo-inc", incFixture, "ItemRepoDriver", incDriver, "jdbc:h2:mem:repo_inc;DB_CLOSE_DELAY=-1;MODE=PostgreSQL")
    }

    private val insertSqlCountDriver = """
        package acme.repo
        import org.jetbrains.exposed.sql.Database
        import org.jetbrains.exposed.sql.DatabaseConfig
        import org.jetbrains.exposed.sql.SchemaUtils
        import org.jetbrains.exposed.sql.SqlLogger
        import org.jetbrains.exposed.sql.Transaction
        import org.jetbrains.exposed.sql.statements.StatementContext
        import org.jetbrains.exposed.sql.statements.expandArgs
        import org.jetbrains.exposed.sql.transactions.TransactionManager
        import org.jetbrains.exposed.sql.transactions.transaction

        object ItemSqlCountDriver {
            fun run(jdbcUrl: String): String {
                val isSqlite = jdbcUrl.startsWith("jdbc:sqlite:")
                val statements = mutableListOf<String>()
                val logger = object : SqlLogger {
                    override fun log(context: StatementContext, transaction: Transaction) {
                        statements += context.expandArgs(transaction)
                    }
                }
                val db = Database.connect(
                    url = jdbcUrl,
                    driver = if (isSqlite) "org.sqlite.JDBC" else "org.h2.Driver",
                    databaseConfig = DatabaseConfig { sqlLogger = logger },
                )
                try {
                    transaction(db) { SchemaUtils.create(ItemTable) }
                    val repo = ItemRepositoryBase()
                    statements.clear()
                    val created = repo.insert(Item(label = "a", note = "n1"))
                    val insertStatements = statements.toList()
                    val expectedCount = if (isSqlite) 1 else 2
                    check(insertStatements.size == expectedCount) {
                        "expected ${'$'}expectedCount SQL statement(s) for insert on ${'$'}jdbcUrl, got ${'$'}{insertStatements.size}: ${'$'}insertStatements"
                    }
                    if (isSqlite) {
                        check("RETURNING" in insertStatements.single().uppercase()) {
                            "expected RETURNING on SQLite: ${'$'}insertStatements"
                        }
                    }
                    val fetched = repo.findById(created.id!!)
                    check(fetched == created) { "insert result ${'$'}created != findById ${'$'}fetched" }
                    return "OK"
                } finally {
                    TransactionManager.closeAndUnregister(db)
                }
            }
        }
    """.trimIndent()

    @Test
    fun `repository insert uses one RETURNING statement on SQLite and falls back to read-back on H2`(@TempDir dir: Path) {
        runRepoScenario("repo-sql-sqlite", incFixture, "ItemSqlCountDriver", insertSqlCountDriver, "jdbc:sqlite:${dir.resolve("repo.db")}")
        runRepoScenario("repo-sql-h2", incFixture, "ItemSqlCountDriver", insertSqlCountDriver, "jdbc:h2:mem:repo_sql_h2_${System.nanoTime()};DB_CLOSE_DELAY=-1;MODE=PostgreSQL")
    }

    @Test
    fun `uuid-PK repository — insert returns generated uuid, findById, patch keeps omitted col, delete`() {
        runRepoScenario("repo-uuid", uuidFixture, "DocRepoDriver", uuidDriver, "jdbc:h2:mem:repo_uuid;DB_CLOSE_DELAY=-1;MODE=PostgreSQL")
    }

    // --- a table that holds a credential -----------------------------------------------------
    private val secretFixture = """{
      "metadata.root": { "package": "acme::repo", "children": [
        { "object.entity": { "name": "Login", "children": [
            { "source.rdb":   { "@table": "logins" } },
            { "field.long":   { "name": "id" } },
            { "field.string": { "name": "label", "@required": true, "@maxLength": 200 } },
            { "field.string": { "name": "pinHash", "@required": true, "@maxLength": 200, "@secret": true } },
            { "identity.primary": { "@fields": "id", "@generation": "increment" } },
            { "identity.secondary": { "name": "byPin", "@fields": "pinHash" } }
        ] } }
      ] }
    }""".trimIndent()

    // No outer transaction: the repository's own must be the one Exposed logs the failure of.
    private val secretDriver = """
        package acme.repo
        import java.sql.SQLException
        import org.jetbrains.exposed.sql.Database
        import org.jetbrains.exposed.sql.SchemaUtils
        import org.jetbrains.exposed.sql.transactions.transaction

        object LoginRepoDriver {
            fun run(jdbcUrl: String): String {
                val db = Database.connect(jdbcUrl, driver = "org.h2.Driver")
                transaction(db) {
                    SchemaUtils.create(LoginTable)
                    exec("ALTER TABLE logins ADD CONSTRAINT label_ck CHECK (label <> 'bad')")
                }
                val repo = LoginRepositoryBase()
                val id = repo.insert(Login(label = "a", pinHash = "stored-pin-1")).id!!
                check(repo.findByPinHash("stored-pin-1")?.id == id) { "finder" }
                fun fails(what: String, write: () -> Unit) {
                    val e = try { write(); null } catch (e: SQLException) { e } ?: error(what + " did not fail")
                    val text = e.stackTraceToString()
                    check("stored-pin" !in text) { what + " carries the secret: " + text }
                    check("Login database call failed" in text && e.sqlState != null) { what + " says too little: " + text }
                }
                fails("insert") { repo.insert(Login(label = "bad", pinHash = "stored-pin-2")) }
                fails("update") { repo.update(id, Login(id = id, label = "bad", pinHash = "stored-pin-3")) }
                fails("patch") { repo.patch(id) { it[LoginTable.label] = "bad" } }
                check(repo.findById(id)?.label == "a") { "a failed write was not rolled back" }
                transaction(db) { SchemaUtils.drop(LoginTable) }
                fails("finder") { repo.findByPinHash("stored-pin-1") }
                fails("delete") { repo.delete(id) }
                return "OK"
            }
        }
    """.trimIndent()

    @Test
    fun `a repository over a table with a credential never throws or logs its value`() {
        val root = LoggerFactory.getLogger(org.slf4j.Logger.ROOT_LOGGER_NAME) as Logger
        val logs = ListAppender<ILoggingEvent>().apply { start() }
        root.addAppender(logs)
        try {
            runRepoScenario(
                "repo-secret", secretFixture, "LoginRepoDriver", secretDriver,
                "jdbc:h2:mem:repo_secret;DB_CLOSE_DELAY=-1;MODE=PostgreSQL", mapOf("emitIndexFinders" to "true"),
            )
        } finally {
            root.detachAppender(logs)
        }
        val warnings = logs.list.filter { it.level.isGreaterOrEqual(Level.WARN) }
            .map { it.formattedMessage + " " + (it.throwableProxy?.message ?: "") }
        assertTrue(warnings.any { "Login database call failed" in it }, "Exposed logged no failed attempt: $warnings")
        assertTrue(warnings.none { "stored-pin" in it }, warnings.joinToString("\n"))
    }

    private fun runRepoScenario(
        name: String, fixture: String, driverClass: String, driverSource: String, jdbcUrl: String,
        repositoryArgs: Map<String, String> = emptyMap(),
    ) {
        val outDir = Files.createTempDirectory("$name-")
        try {
            val loader = loadString(name, fixture)
            for (g in listOf(KotlinEntityGenerator(), KotlinExposedTableGenerator(), KotlinRepositoryGenerator())) {
                val own = if (g is KotlinRepositoryGenerator) repositoryArgs else emptyMap()
                g.setArgs(own + ("outputDir" to outDir.toString()))
                g.execute(loader)
            }
            val sources = Files.walk(outDir).filter { it.isRegularFile() }
                .map { SourceFile.kotlin(outDir.relativize(it).toString().replace('/', '_'), it.readText()) }
                .toList() + SourceFile.kotlin("$driverClass.kt", driverSource)

            val result = KotlinCompilation().apply {
                this.sources = sources
                inheritClassPath = true
                // The whole generated module (entity + table + repository) must be warning-clean:
                // a `-Werror` consumer compiles it all together, so an unused import or an
                // always-true null-guard in the repository would break their build.
                allWarningsAsErrors = true
                messageOutputStream = System.out
            }.compile()
            assertEquals(
                KotlinCompilation.ExitCode.OK, result.exitCode,
                "generated repository failed to compile:\n${result.messages}",
            )

            val cl = result.classLoader
            val driver = cl.loadClass("acme.repo.$driverClass").getField("INSTANCE").get(null)
            val out = driver.javaClass.getMethod("run", String::class.java).invoke(driver, jdbcUrl)
            assertEquals("OK", out, "repository scenario did not complete")
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }
}
