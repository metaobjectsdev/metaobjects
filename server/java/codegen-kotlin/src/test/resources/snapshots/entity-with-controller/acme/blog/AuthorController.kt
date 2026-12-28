package acme.blog

import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.http.HttpServletRequest
import jakarta.validation.Validator
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import org.jetbrains.exposed.sql.Column
import org.jetbrains.exposed.sql.Op
import org.jetbrains.exposed.sql.ResultRow
import org.jetbrains.exposed.sql.SqlExpressionBuilder
import org.jetbrains.exposed.sql.and
import org.jetbrains.exposed.sql.deleteWhere
import org.jetbrains.exposed.sql.insert
import org.jetbrains.exposed.sql.insertReturning
import org.jetbrains.exposed.sql.selectAll
import org.jetbrains.exposed.sql.statements.InsertStatement
import org.jetbrains.exposed.sql.transactions.transaction
import org.jetbrains.exposed.sql.update
import org.jetbrains.exposed.sql.vendors.PostgreSQLDialect
import org.jetbrains.exposed.sql.vendors.SQLiteDialect
import org.jetbrains.exposed.sql.vendors.currentDialect
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.DeleteMapping
import org.springframework.web.bind.annotation.ExceptionHandler
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestMethod
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController

/** GENERATED — every field Author declares, as named on the wire: a body key outside it is refused. */
private val AuthorKnownFields: Set<String> = setOf("id", "name")

/** GENERATED — the sort allowlist: every scalar field. */
private val AuthorSortRules: Map<String, ListSortRule> = mapOf("id" to ListSortRule(), "name" to ListSortRule("desc"))

/** GENERATED — one leaf with its value in the column's own type. */
private data class AuthorFilterPredicate(val field: String, val op: String, val value: Any?)

/** GENERATED — one parsed filter leaf as an Exposed {@code Op<Boolean>} against AuthorTable. */
@Suppress("UNCHECKED_CAST")
private fun AuthorLeafOp(leaf: FilterLeaf): Op<Boolean> {
    val value: Any = if (leaf.op == "isNull") leaf.value else when (leaf.field) {
        "id" -> leaf.operand { (it as Number).toLong() }
        else -> leaf.value
    }
    val p = AuthorFilterPredicate(leaf.field, leaf.op, value)
    return with(SqlExpressionBuilder) {
        when (p.field) {
            "id" -> when (p.op) {
                "eq" -> AuthorTable.id eq (p.value as Long)
                "ne" -> AuthorTable.id neq (p.value as Long)
                "gt" -> AuthorTable.id greater (p.value as Long)
                "gte" -> AuthorTable.id greaterEq (p.value as Long)
                "lt" -> AuthorTable.id less (p.value as Long)
                "lte" -> AuthorTable.id lessEq (p.value as Long)
                "in" -> AuthorTable.id inList (p.value as List<Long>)
                "isNull" -> if (p.value as Boolean) AuthorTable.id.isNull() else AuthorTable.id.isNotNull()
                else -> throw IllegalStateException("unsupported op for id: " + p.op)
            }
            "name" -> when (p.op) {
                "eq" -> AuthorTable.name eq (p.value as String)
                "ne" -> AuthorTable.name neq (p.value as String)
                "in" -> AuthorTable.name inList (p.value as List<String>)
                "like" -> listLike(AuthorTable.name, p.value as String)
                "isNull" -> if (p.value as Boolean) AuthorTable.name.isNull() else AuthorTable.name.isNotNull()
                else -> throw IllegalStateException("unsupported op for name: " + p.op)
            }
            else -> throw IllegalStateException("Author: filter field has no column (generator drift): " + p.field)
        }
    }
}

/** GENERATED — the text columns `?search=` reads. */
private val AuthorSearchColumns: Map<String, Column<*>> = mapOf("name" to AuthorTable.name)

private val AuthorSortColumns: Map<String, Column<*>> = mapOf("id" to AuthorTable.id, "name" to AuthorTable.name)
private val AuthorIdentityFields: List<String> = listOf("id")
private val AuthorNonNullFields: Set<String> = setOf("id", "name")

private fun AuthorKeysetOp(field: String, op: String, value: Any): Op<Boolean> {
    return with(SqlExpressionBuilder) {
        when (field) {
            "id" -> {
                val v = when (value) { is Long -> value; is Int -> value.toLong(); else -> throw IllegalArgumentException("not long") }
                when (op) { "eq" -> AuthorTable.id eq v; "gt" -> AuthorTable.id greater v; "gte" -> AuthorTable.id greaterEq v; "lt" -> AuthorTable.id less v; "lte" -> AuthorTable.id lessEq v; else -> error(op) }
            }
            "name" -> {
                val v = value as String
                when (op) { "eq" -> AuthorTable.name eq v; "gt" -> AuthorTable.name greater v; "gte" -> AuthorTable.name greaterEq v; "lt" -> AuthorTable.name less v; "lte" -> AuthorTable.name lessEq v; else -> error(op) }
            }
            else -> throw IllegalArgumentException("Author: unknown sort key: " + field)
        }
    }
}

private fun AuthorKeyValue(row: Author, field: String): Any? {
    val raw: Any? = when (field) {
        "id" -> row.id
        "name" -> row.name
        else -> error("Author: key field not mapped: " + field)
    }
    return when (raw) {
        null, is Boolean, is Int, is Long, is Double, is Float, is String -> raw
        else -> raw.toString()
    }
}

/** GENERATED — map an Exposed ResultRow to the Author data class. */
private fun rowToAuthor(row: ResultRow): Author = Author(
    id = row[AuthorTable.id],
    name = row[AuthorTable.name],
)

/**
 * GENERATED — REST controller for Author entity. Implements the cross-port API contract.
 *
 * Auth: these endpoints are unauthenticated. In your Spring Security config, require
 * authentication for `/api/authors` and every path under it (`requestMatchers` + `authenticated()`).
 * A row-ownership rule ("only the owner may read this row") can't be expressed in path
 * config — declare an owner-scoped `operation.query` or `operation.command` with
 * `@permission` (served by `service` and `service-routes`) whose body filters by `ctx.actor`.
 * Component scan mounts this controller even if nothing wires it. Exclude the entity in
 * this generator's pom `<filters>` (e.g. `<filter>!pkg::Entity</filter>`), regenerate,
 * and delete this file if it is still on disk.
 */
@RestController
@RequestMapping("/api/authors")
class AuthorController(private val objectMapper: ObjectMapper, private val validator: Validator) {
    @GetMapping
    fun list(
        @RequestParam(required = false, name = "withCount") withCount: Int?,
        request: HttpServletRequest,
    ): ResponseEntity<Any> {
        val parsed = ListQueryParser.parse(request.queryString, AuthorFilterAllowlist.RULES, AuthorSortRules, AuthorFilterAllowlist.FIELD_NAMES)
        if (parsed.error != null) return ResponseEntity.badRequest().body(parsed.error.body() as Any)
        val listQuery = parsed.query
        if ((listQuery.limit ?: 0L) > 1000L) return ResponseEntity.badRequest().body(mapOf("error" to "limit_too_large", "maxLimit" to 1000L, "message" to "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit.") as Any)
        val effectiveSorts = ListQueryParser.effectiveSort(listQuery.sorts, AuthorIdentityFields)
        val keyset: Op<Boolean>? = if (listQuery.after != null) {
            val afterValues = ListMarker.decode(listQuery.after, effectiveSorts, AuthorNonNullFields)
                ?: return ResponseEntity.badRequest().body(ListQueryParser.brokenMarker(listQuery.after).body() as Any)
            try { listKeysetWhere(effectiveSorts, afterValues, AuthorSortColumns, AuthorNonNullFields, ::AuthorKeysetOp) }
                catch (_: RuntimeException) { return ResponseEntity.badRequest().body(ListQueryParser.brokenMarker(listQuery.after).body() as Any) }
        } else null
        return transaction {
            val where = listWhere(listQuery, AuthorSearchColumns, ::AuthorLeafOp)
            val baseQ = if (where != null) AuthorTable.selectAll().where { where } else AuthorTable.selectAll()
            val total: Long? = if (withCount == 1) baseQ.count() else null
            var q = if (keyset != null) AuthorTable.selectAll().where { if (where != null) where and keyset else keyset } else baseQ
            if (effectiveSorts.isNotEmpty()) q = q.orderBy(*listOrderBy(effectiveSorts, AuthorSortColumns))
            val effectiveLimit = listQuery.limit?.toInt() ?: 50
            val effectiveOffset = listQuery.offset ?: 0L
            val wantMore = listQuery.withMore
            val wantNext = listQuery.withNext || listQuery.after != null
            val fetchLimit = if (wantMore || wantNext) effectiveLimit + 1 else effectiveLimit
            val rawRows = q.limit(fetchLimit, effectiveOffset).map { rowToAuthor(it) }
            val hasMore = (wantMore || wantNext) && rawRows.size > effectiveLimit
            val pageRows = if (hasMore) rawRows.take(effectiveLimit) else rawRows
            val nextMarker = if (wantNext && hasMore && pageRows.isNotEmpty()) ListMarker.encode(effectiveSorts, effectiveSorts.map { AuthorKeyValue(pageRows.last(), it.field) }) else null
            ResponseEntity.ok(ListMarker.pageBody(pageRows, total, if (wantMore) hasMore else null, wantNext, nextMarker))
        }
    }

    @GetMapping("/{id}")
    fun get(@PathVariable id: Long): ResponseEntity<Any> = transaction {
        val row = AuthorTable.selectAll().where { AuthorTable.id eq id }.singleOrNull()
            ?: return@transaction ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf("error" to "not_found") as Any)
        ResponseEntity.ok(rowToAuthor(row) as Any)
    }

    @PostMapping
    fun create(@RequestBody body: JsonNode): ResponseEntity<Any> {
        val issues = MetaValidationIssues.Collector()
        if (!body.isObject) return ResponseEntity.badRequest().body(issues.add("invalid_type", emptyList(), "request body must be a JSON object").body() as Any)
        val unknownKeys = MetaUnknownBodyKeys.refusal(body, AuthorKnownFields)
        if (unknownKeys != null) return ResponseEntity.badRequest().body(unknownKeys as Any)
        val dto: Author = try {
            objectMapper.treeToValue(body, Author::class.java)
        } catch (e: Exception) {
            if (!body.has("name") || body.get("name").isNull) issues.add("invalid_type", listOf("name"), "field 'name' is required")
            if (body.has("name") && !body.get("name").isNull) {
                val vName: kotlin.String? = issues.bind<kotlin.String>("name") { objectMapper.treeToValue(body.get("name"), object : TypeReference<kotlin.String>() {}) }
                if (vName != null) issues.addAt(validator.validateValue(Author::class.java, "name", vName), "name")
            }
            issues.addFailure(e)
            return ResponseEntity.badRequest().body(issues.body() as Any)
        }
        issues.addViolations(validator.validate(dto))
        if (!issues.isEmpty()) return ResponseEntity.badRequest().body(issues.body() as Any)
        return transaction {
            val values: AuthorTable.(InsertStatement<Number>) -> Unit = {
                it[AuthorTable.name] = dto.name
            }
            // PostgreSQL and SQLite answer the stored row from the INSERT itself; other stores (e.g. MySQL, H2, MariaDB on Exposed 0.x) read it back.
            val saved = if (currentDialect is PostgreSQLDialect || currentDialect is SQLiteDialect) {
                AuthorTable.insertReturning(body = values).single()
            } else {
                val newId = AuthorTable.insert(values)[AuthorTable.id]
                AuthorTable.selectAll().where { AuthorTable.id eq newId }.single()
            }
            ResponseEntity.status(HttpStatus.CREATED).body(rowToAuthor(saved) as Any)
        }
    }

    @RequestMapping(value = ["/{id}"], method = [RequestMethod.PATCH, RequestMethod.PUT])
    fun update(@PathVariable id: Long, @RequestBody body: JsonNode): ResponseEntity<Any> {
        val issues = MetaValidationIssues.Collector()
        if (!body.isObject) return ResponseEntity.badRequest().body(issues.add("invalid_type", emptyList(), "request body must be a JSON object").body() as Any)
        val unknownKeys = MetaUnknownBodyKeys.refusal(body, AuthorKnownFields)
        if (unknownKeys != null) return ResponseEntity.badRequest().body(unknownKeys as Any)
        if (body.has("name") && body.get("name").isNull) issues.add("invalid_type", listOf("name"), "field 'name' cannot be null")
        val hasName = body.has("name")
        val nullName = hasName && body.get("name").isNull
        val vName: kotlin.String? = if (hasName && !nullName) issues.bind<kotlin.String>("name") { objectMapper.treeToValue(body.get("name"), object : TypeReference<kotlin.String>() {}) } else null
        if (vName != null) issues.addAt(validator.validateValue(Author::class.java, "name", vName), "name")
        if (!issues.isEmpty()) return ResponseEntity.badRequest().body(issues.body() as Any)
        return transaction {
            if (listOf("name").any { body.has(it) }) {
                AuthorTable.update({ AuthorTable.id eq id }) {
                    if (hasName) it[AuthorTable.name] = vName!!
                }
            }
            val row = AuthorTable.selectAll().where { AuthorTable.id eq id }.singleOrNull()
            if (row == null) ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf("error" to "not_found") as Any)
            else ResponseEntity.ok(rowToAuthor(row) as Any)
        }
    }

    @DeleteMapping("/{id}")
    fun delete(@PathVariable id: Long): ResponseEntity<Any> = transaction {
        val deleted = AuthorTable.deleteWhere { with(SqlExpressionBuilder) { AuthorTable.id eq id } }
        if (deleted == 0) ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf("error" to "not_found") as Any)
        else ResponseEntity.noContent().build<Any>()
    }

    /** A request body that cannot be read is a client error naming the field, not a 500. */
    @ExceptionHandler(org.springframework.http.converter.HttpMessageNotReadableException::class)
    fun handleUnreadableBody(e: org.springframework.http.converter.HttpMessageNotReadableException): ResponseEntity<Any> {
        // Text that is not JSON at all names no field: the cross-port `invalid_json`.
        val causes = generateSequence<Throwable>(e) { if (it.cause === it) null else it.cause }.take(8)
        if (causes.any { it is com.fasterxml.jackson.core.JsonParseException }) return ResponseEntity.badRequest().body(mapOf("error" to "invalid_json") as Any)
        return ResponseEntity.badRequest().body(MetaDecimalWire.unreadableBody(e) as Any)
    }

    @org.springframework.web.bind.annotation.ExceptionHandler(org.springframework.web.method.annotation.MethodArgumentTypeMismatchException::class)
    fun handleInvalidId(e: org.springframework.web.method.annotation.MethodArgumentTypeMismatchException): ResponseEntity<Any> {
        if (e.name != "id") throw e
        return ResponseEntity.badRequest().body(mapOf("error" to "invalid_id") as Any)
    }

    /**
     * A database constraint violation is a CLIENT error, not a 500: the
     * identity.reference / identity.secondary that declare these constraints are the
     * same metadata this controller already validates against. Anything else is
     * rethrown, so the operator keeps the diagnostic and the caller gets none of it.
     */
    @ExceptionHandler(RuntimeException::class, java.sql.SQLException::class)
    fun handleConstraintViolation(e: Exception): ResponseEntity<Any> {
        val sqlErrors = generateSequence<Throwable>(e) { if (it.cause === it) null else it.cause }
            .take(8)
            .filterIsInstance<java.sql.SQLException>()
            .flatMap { head -> generateSequence(head) { if (it.nextException === it) null else it.nextException }.take(8) }
        val kind = sqlErrors.firstNotNullOfOrNull { constraintKind(it) } ?: throw e
        val status = if (kind == "foreign_key" || kind == "unique") HttpStatus.CONFLICT else HttpStatus.BAD_REQUEST
        return ResponseEntity.status(status).body(mapOf("error" to "constraint_violation", "constraint" to kind) as Any)
    }

    /** The constraint [sql] itself reports, or null. */
    private fun constraintKind(sql: java.sql.SQLException): String? = when (sql.sqlState) {
        "23001", "23503", "23506" -> "foreign_key"
        "23505" -> "unique"
        "23513", "23514" -> "check"
        "23502" -> "not_null"
        else -> when (sql.errorCode) {
            787, 1216, 1217, 1451, 1452 -> "foreign_key"
            2067, 1555, 1062 -> "unique"
            275, 3819 -> "check"
            1299, 1048 -> "not_null"
            0, 19, 1811 -> if (sql.sqlState.isNullOrEmpty() && sql.cause !is java.sql.SQLException) {
                val msg = sql.message ?: ""
                val triggerFk = Regex("^(?:\\[SQLITE_CONSTRAINT_TRIGGER] [^\\n(]*\\(FOREIGN KEY constraint failed\\)|FOREIGN KEY constraint failed)\$")
                if (triggerFk.matches(msg)) "foreign_key" else if (sql.errorCode != 1811) {
                    val sqlitePrefix = Regex("^(?:\\[SQLITE_CONSTRAINT_(FOREIGNKEY|UNIQUE|PRIMARYKEY|CHECK|NOTNULL)]|(?:\\[SQLITE_CONSTRAINT] [^\\n(]*\\()?(FOREIGN KEY|UNIQUE|PRIMARY KEY|CHECK|NOT NULL) constraint failed(?::|\\)|\$))")
                    val m = sqlitePrefix.find(msg)
                    when (m?.groupValues?.get(1)?.ifEmpty { m.groupValues[2] }) {
                        "FOREIGNKEY", "FOREIGN KEY" -> "foreign_key"
                        "UNIQUE", "PRIMARYKEY", "PRIMARY KEY" -> "unique"
                        "CHECK" -> "check"
                        "NOTNULL", "NOT NULL" -> "not_null"
                        else -> null
                    }
                } else null
            } else null
            else -> null
        }
    }
}
