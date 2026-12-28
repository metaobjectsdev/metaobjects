package acme.auth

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

/** GENERATED — every field AuthLine declares, as named on the wire: a body key outside it is refused. */
private val AuthLineKnownFields: Set<String> = setOf("id", "label")

/** GENERATED — the sort allowlist: every scalar field. */
private val AuthLineSortRules: Map<String, ListSortRule> = mapOf("id" to ListSortRule(), "label" to ListSortRule())

/** GENERATED — one leaf with its value in the column's own type. */
private data class AuthLineFilterPredicate(val field: String, val op: String, val value: Any?)

/** GENERATED — one parsed filter leaf as an Exposed {@code Op<Boolean>} against AuthLineTable. */
@Suppress("UNCHECKED_CAST")
private fun AuthLineLeafOp(leaf: FilterLeaf): Op<Boolean> {
    val value: Any = if (leaf.op == "isNull") leaf.value else when (leaf.field) {
        "id" -> leaf.operand { (it as Number).toLong() }
        else -> leaf.value
    }
    val p = AuthLineFilterPredicate(leaf.field, leaf.op, value)
    return with(SqlExpressionBuilder) {
        when (p.field) {
            "id" -> when (p.op) {
                "eq" -> AuthLineTable.id eq (p.value as Long)
                "ne" -> AuthLineTable.id neq (p.value as Long)
                "gt" -> AuthLineTable.id greater (p.value as Long)
                "gte" -> AuthLineTable.id greaterEq (p.value as Long)
                "lt" -> AuthLineTable.id less (p.value as Long)
                "lte" -> AuthLineTable.id lessEq (p.value as Long)
                "in" -> AuthLineTable.id inList (p.value as List<Long>)
                "isNull" -> if (p.value as Boolean) AuthLineTable.id.isNull() else AuthLineTable.id.isNotNull()
                else -> throw IllegalStateException("unsupported op for id: " + p.op)
            }
            "label" -> when (p.op) {
                "eq" -> AuthLineTable.label eq (p.value as String)
                "ne" -> AuthLineTable.label neq (p.value as String)
                "in" -> AuthLineTable.label inList (p.value as List<String>)
                "like" -> listLike(AuthLineTable.label, p.value as String)
                "isNull" -> if (p.value as Boolean) AuthLineTable.label.isNull() else AuthLineTable.label.isNotNull()
                else -> throw IllegalStateException("unsupported op for label: " + p.op)
            }
            else -> throw IllegalStateException("AuthLine: filter field has no column (generator drift): " + p.field)
        }
    }
}

/** GENERATED — the text columns `?search=` reads. */
private val AuthLineSearchColumns: Map<String, Column<*>> = mapOf("label" to AuthLineTable.label)

private val AuthLineSortColumns: Map<String, Column<*>> = mapOf(
    "id" to AuthLineTable.id,
    "label" to AuthLineTable.label,
)
private val AuthLineIdentityFields: List<String> = listOf("id")
private val AuthLineNonNullFields: Set<String> = setOf("id")

private fun AuthLineKeysetOp(field: String, op: String, value: Any): Op<Boolean> {
    return with(SqlExpressionBuilder) {
        when (field) {
            "id" -> {
                val v = when (value) { is Long -> value; is Int -> value.toLong(); else -> throw IllegalArgumentException("not long") }
                when (op) { "eq" -> AuthLineTable.id eq v; "gt" -> AuthLineTable.id greater v; "gte" -> AuthLineTable.id greaterEq v; "lt" -> AuthLineTable.id less v; "lte" -> AuthLineTable.id lessEq v; else -> error(op) }
            }
            "label" -> {
                val v = value as String
                when (op) { "eq" -> AuthLineTable.label eq v; "gt" -> AuthLineTable.label greater v; "gte" -> AuthLineTable.label greaterEq v; "lt" -> AuthLineTable.label less v; "lte" -> AuthLineTable.label lessEq v; else -> error(op) }
            }
            else -> throw IllegalArgumentException("AuthLine: unknown sort key: " + field)
        }
    }
}

private fun AuthLineKeyValue(row: AuthLine, field: String): Any? {
    val raw: Any? = when (field) {
        "id" -> row.id
        "label" -> row.label
        else -> error("AuthLine: key field not mapped: " + field)
    }
    return when (raw) {
        null, is Boolean, is Int, is Long, is Double, is Float, is String -> raw
        else -> raw.toString()
    }
}

/** GENERATED — map an Exposed ResultRow to the AuthLine data class. */
private fun rowToAuthLine(row: ResultRow): AuthLine = AuthLine(
    id = row[AuthLineTable.id],
    label = row[AuthLineTable.label],
)

/**
 * GENERATED — REST controller for AuthLine entity. Implements the cross-port API contract.
 *
 * Auth: these endpoints are unauthenticated. In your Spring Security config, require
 * authentication for `/api/auth_lines` and every path under it (`requestMatchers` + `authenticated()`).
 * A row-ownership rule ("only the owner may read this row") can't be expressed in path
 * config — declare an owner-scoped `operation.query` or `operation.command` with
 * `@permission` (served by `service` and `service-routes`) whose body filters by `ctx.actor`.
 * Component scan mounts this controller even if nothing wires it. Exclude the entity in
 * this generator's pom `<filters>` (e.g. `<filter>!pkg::Entity</filter>`), regenerate,
 * and delete this file if it is still on disk.
 */
@RestController
@RequestMapping("/api/auth_lines")
class AuthLineController(private val objectMapper: ObjectMapper, private val validator: Validator) {
    @GetMapping
    fun list(
        @RequestParam(required = false, name = "withCount") withCount: Int?,
        request: HttpServletRequest,
    ): ResponseEntity<Any> {
        val parsed = ListQueryParser.parse(request.queryString, AuthLineFilterAllowlist.RULES, AuthLineSortRules, AuthLineFilterAllowlist.FIELD_NAMES)
        if (parsed.error != null) return ResponseEntity.badRequest().body(parsed.error.body() as Any)
        val listQuery = parsed.query
        if ((listQuery.limit ?: 0L) > 1000L) return ResponseEntity.badRequest().body(mapOf("error" to "limit_too_large", "maxLimit" to 1000L, "message" to "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit.") as Any)
        val effectiveSorts = ListQueryParser.effectiveSort(listQuery.sorts, AuthLineIdentityFields)
        val keyset: Op<Boolean>? = if (listQuery.after != null) {
            val afterValues = ListMarker.decode(listQuery.after, effectiveSorts, AuthLineNonNullFields)
                ?: return ResponseEntity.badRequest().body(ListQueryParser.brokenMarker(listQuery.after).body() as Any)
            try { listKeysetWhere(effectiveSorts, afterValues, AuthLineSortColumns, AuthLineNonNullFields, ::AuthLineKeysetOp) }
                catch (_: RuntimeException) { return ResponseEntity.badRequest().body(ListQueryParser.brokenMarker(listQuery.after).body() as Any) }
        } else null
        return transaction {
            val where = listWhere(listQuery, AuthLineSearchColumns, ::AuthLineLeafOp)
            val baseQ = if (where != null) AuthLineTable.selectAll().where { where } else AuthLineTable.selectAll()
            val total: Long? = if (withCount == 1) baseQ.count() else null
            var q = if (keyset != null) AuthLineTable.selectAll().where { if (where != null) where and keyset else keyset } else baseQ
            if (effectiveSorts.isNotEmpty()) q = q.orderBy(*listOrderBy(effectiveSorts, AuthLineSortColumns))
            val effectiveLimit = listQuery.limit?.toInt() ?: 50
            val effectiveOffset = listQuery.offset ?: 0L
            val wantMore = listQuery.withMore
            val wantNext = listQuery.withNext || listQuery.after != null
            val fetchLimit = if (wantMore || wantNext) effectiveLimit + 1 else effectiveLimit
            val rawRows = q.limit(fetchLimit, effectiveOffset).map { rowToAuthLine(it) }
            val hasMore = (wantMore || wantNext) && rawRows.size > effectiveLimit
            val pageRows = if (hasMore) rawRows.take(effectiveLimit) else rawRows
            val nextMarker = if (wantNext && hasMore && pageRows.isNotEmpty()) ListMarker.encode(effectiveSorts, effectiveSorts.map { AuthLineKeyValue(pageRows.last(), it.field) }) else null
            ResponseEntity.ok(ListMarker.pageBody(pageRows, total, if (wantMore) hasMore else null, wantNext, nextMarker))
        }
    }

    @GetMapping("/{id}")
    fun get(@PathVariable id: Long): ResponseEntity<Any> = transaction {
        val row = AuthLineTable.selectAll().where { AuthLineTable.id eq id }.singleOrNull()
            ?: return@transaction ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf("error" to "not_found") as Any)
        ResponseEntity.ok(rowToAuthLine(row) as Any)
    }

    @PostMapping
    fun create(@RequestBody body: JsonNode): ResponseEntity<Any> {
        val issues = MetaValidationIssues.Collector()
        if (!body.isObject) return ResponseEntity.badRequest().body(issues.add("invalid_type", emptyList(), "request body must be a JSON object").body() as Any)
        val unknownKeys = MetaUnknownBodyKeys.refusal(body, AuthLineKnownFields)
        if (unknownKeys != null) return ResponseEntity.badRequest().body(unknownKeys as Any)
        val dto: AuthLine = try {
            objectMapper.treeToValue(body, AuthLine::class.java)
        } catch (e: Exception) {
            if (body.has("label") && !body.get("label").isNull) {
                val vLabel: kotlin.String? = issues.bind<kotlin.String>("label") { objectMapper.treeToValue(body.get("label"), object : TypeReference<kotlin.String>() {}) }
                if (vLabel != null) issues.addAt(validator.validateValue(AuthLine::class.java, "label", vLabel), "label")
            }
            issues.addFailure(e)
            return ResponseEntity.badRequest().body(issues.body() as Any)
        }
        issues.addViolations(validator.validate(dto))
        if (!issues.isEmpty()) return ResponseEntity.badRequest().body(issues.body() as Any)
        return transaction {
            val values: AuthLineTable.(InsertStatement<Number>) -> Unit = {
                it[AuthLineTable.label] = dto.label
            }
            // PostgreSQL and SQLite answer the stored row from the INSERT itself; other stores (e.g. MySQL, H2, MariaDB on Exposed 0.x) read it back.
            val saved = if (currentDialect is PostgreSQLDialect || currentDialect is SQLiteDialect) {
                AuthLineTable.insertReturning(body = values).single()
            } else {
                val newId = AuthLineTable.insert(values)[AuthLineTable.id]
                AuthLineTable.selectAll().where { AuthLineTable.id eq newId }.single()
            }
            ResponseEntity.status(HttpStatus.CREATED).body(rowToAuthLine(saved) as Any)
        }
    }

    @RequestMapping(value = ["/{id}"], method = [RequestMethod.PATCH, RequestMethod.PUT])
    fun update(@PathVariable id: Long, @RequestBody body: JsonNode): ResponseEntity<Any> {
        val issues = MetaValidationIssues.Collector()
        if (!body.isObject) return ResponseEntity.badRequest().body(issues.add("invalid_type", emptyList(), "request body must be a JSON object").body() as Any)
        val unknownKeys = MetaUnknownBodyKeys.refusal(body, AuthLineKnownFields)
        if (unknownKeys != null) return ResponseEntity.badRequest().body(unknownKeys as Any)
        val hasLabel = body.has("label")
        val nullLabel = hasLabel && body.get("label").isNull
        val vLabel: kotlin.String? = if (hasLabel && !nullLabel) issues.bind<kotlin.String>("label") { objectMapper.treeToValue(body.get("label"), object : TypeReference<kotlin.String>() {}) } else null
        if (vLabel != null) issues.addAt(validator.validateValue(AuthLine::class.java, "label", vLabel), "label")
        if (!issues.isEmpty()) return ResponseEntity.badRequest().body(issues.body() as Any)
        return transaction {
            if (listOf("label").any { body.has(it) }) {
                AuthLineTable.update({ AuthLineTable.id eq id }) {
                    if (hasLabel) { if (nullLabel) it[AuthLineTable.label] = null else it[AuthLineTable.label] = vLabel }
                }
            }
            val row = AuthLineTable.selectAll().where { AuthLineTable.id eq id }.singleOrNull()
            if (row == null) ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf("error" to "not_found") as Any)
            else ResponseEntity.ok(rowToAuthLine(row) as Any)
        }
    }

    @DeleteMapping("/{id}")
    fun delete(@PathVariable id: Long): ResponseEntity<Any> = transaction {
        val deleted = AuthLineTable.deleteWhere { with(SqlExpressionBuilder) { AuthLineTable.id eq id } }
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
