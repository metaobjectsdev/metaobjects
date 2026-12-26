package acme.auth

import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.http.HttpServletRequest
import jakarta.validation.Validator
import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets
import java.sql.Timestamp
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import org.jetbrains.exposed.sql.Op
import org.jetbrains.exposed.sql.ResultRow
import org.jetbrains.exposed.sql.SortOrder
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

/** GENERATED — sort allowlist for AuthLine (cross-port API contract). */
private val AuthLineSortAllowlist = setOf(
    "id",
    "label",
)

/** GENERATED — declared @sortableDefaultOrder per field for AuthLine. */
private val AuthLineSortDefaultOrder: Map<String, String> = mapOf(
)

private fun parseAuthLineSort(raw: String): Pair<String, SortOrder>? {
    val parts = raw.split(":", limit = 2)
    val field = parts.getOrNull(0) ?: return null
    if (field !in AuthLineSortAllowlist) return null
    val dirRaw = parts.getOrNull(1)?.lowercase()
        ?: AuthLineSortDefaultOrder[field] ?: "asc"
    val dir = when (dirRaw) {
        "asc" -> SortOrder.ASC_NULLS_LAST
        "desc" -> SortOrder.DESC_NULLS_FIRST
        else -> return null
    }
    return field to dir
}

/** GENERATED — every field AuthLine declares, as named on the wire: a body key outside it is refused. */
private val AuthLineKnownFields: Set<String> = setOf("id", "label")

/** GENERATED — cross-port cap on `in`-list size (matches TS DEFAULT_MAX_IN_LIST). */
private const val MAX_IN_LIST = 100

/** GENERATED — single parsed + validated FR-009 filter predicate. */
private data class AuthLineFilterPredicate(val field: String, val op: String, val value: Any?)

/** GENERATED — parse outcome: predicates, or a cross-port error envelope key + the field it rejected. */
private data class AuthLineFilterResult(val predicates: List<AuthLineFilterPredicate>, val error: String?, val field: String? = null)

/**
 * GENERATED — decode one query component, keeping a malformed escape as written:
 * {@code %XX} is a byte (runs decode as UTF-8), {@code +} is a space, and a {@code %}
 * not followed by two hex digits stays a literal {@code %} — what the TypeScript, C#
 * and Python servers do, where {@code URLDecoder} would throw.
 */
private fun decodeQueryComponent(raw: String): String {
    if ('%' !in raw && '+' !in raw) return raw
    val out = StringBuilder(raw.length)
    val bytes = ByteArrayOutputStream()
    var i = 0
    while (i < raw.length) {
        val c = raw[i]
        if (c == '%' && i + 2 < raw.length && raw[i + 1].isHexDigitAscii() && raw[i + 2].isHexDigitAscii()) {
            bytes.write(raw.substring(i + 1, i + 3).toInt(16))
            i += 3
            continue
        }
        if (bytes.size() > 0) { out.append(bytes.toString(StandardCharsets.UTF_8)); bytes.reset() }
        out.append(if (c == '+') ' ' else c)
        i++
    }
    if (bytes.size() > 0) out.append(bytes.toString(StandardCharsets.UTF_8))
    return out.toString()
}

private fun Char.isHexDigitAscii(): Boolean = this in '0'..'9' || this in 'a'..'f' || this in 'A'..'F'

/**
 * GENERATED — parse the bracketed-qs FR-009 filter grammar from the raw query
 * string. Returns either a list of validated predicates or one of
 * the cross-port error envelope keys ({@code invalid_filter_field /
 * invalid_filter_op / invalid_filter_value / filter.in_too_large}) plus the
 * field each one is about.
 */
private fun parseAuthLineFilter(rawQuery: String?): AuthLineFilterResult {
    val out = mutableListOf<AuthLineFilterPredicate>()
    for (pair in rawQuery.orEmpty().split('&')) {
        if (pair.isEmpty()) continue
        val eq = pair.indexOf('=')
        val rawKey = decodeQueryComponent(if (eq < 0) pair else pair.substring(0, eq))
        val value = decodeQueryComponent(if (eq < 0) "" else pair.substring(eq + 1))
        if (!rawKey.startsWith("filter[")) continue
        val firstClose = rawKey.indexOf(']', 7)
        if (firstClose < 0) continue
        val field = rawKey.substring(7, firstClose)
        val rest = firstClose + 1
        val op: String = when {
            rest >= rawKey.length -> "eq"
            rawKey[rest] == '[' -> {
                val secondClose = rawKey.indexOf(']', rest + 1)
                if (secondClose < 0) continue
                rawKey.substring(rest + 1, secondClose)
            }
            else -> continue
        }
        if (field !in AuthLineFilterAllowlist.FIELDS) return AuthLineFilterResult(emptyList(), "invalid_filter_field", field)
        val ops = AuthLineFilterAllowlist.OPS_BY_FIELD[field]
        if (ops == null || op !in ops) return AuthLineFilterResult(emptyList(), "invalid_filter_op", field)
        val coerced = coerceAuthLineValue(field, op, value)
            ?: return AuthLineFilterResult(emptyList(), "invalid_filter_value", field)
        val coercedValue = coerced.value
        if (op == "in" && coercedValue is List<*> && coercedValue.size > MAX_IN_LIST) {
            return AuthLineFilterResult(emptyList(), "filter.in_too_large", field)
        }
        out.add(AuthLineFilterPredicate(field, op, coercedValue))
    }
    return AuthLineFilterResult(out, null)
}

/** Box result: null = invalid; Box(value) = coerced. Distinguishes failure from a legitimate null. */
private data class AuthLineCoercedValue(val value: Any?)

private fun coerceAuthLineValue(field: String, op: String, raw: String): AuthLineCoercedValue? {
    if (op == "isNull") return when (raw) {
        "true" -> AuthLineCoercedValue(true)
        "false" -> AuthLineCoercedValue(false)
        else -> null
    }
    return when (field) {
        "id" -> coerceAuthLineLong(op, raw)
        "label" -> if (op == "in") AuthLineCoercedValue(raw.split(",").map { it.trim() }) else AuthLineCoercedValue(raw)
        else -> null
    }
}

private fun coerceAuthLineLong(op: String, raw: String): AuthLineCoercedValue? {
    val parse: (String) -> Any? = { s -> runCatching { java.lang.Long.parseLong(s) }.getOrNull() }
    if (op == "in") {
        val parts = raw.split(",").map { it.trim() }
        val list = parts.map { parse(it) ?: return null }
        return AuthLineCoercedValue(list)
    }
    return AuthLineCoercedValue(parse(raw) ?: return null)
}

private fun coerceAuthLineInt(op: String, raw: String): AuthLineCoercedValue? {
    val parse: (String) -> Any? = { s -> runCatching { java.lang.Integer.parseInt(s) }.getOrNull() }
    if (op == "in") {
        val parts = raw.split(",").map { it.trim() }
        val list = parts.map { parse(it) ?: return null }
        return AuthLineCoercedValue(list)
    }
    return AuthLineCoercedValue(parse(raw) ?: return null)
}

private fun coerceAuthLineDouble(op: String, raw: String): AuthLineCoercedValue? {
    val parse: (String) -> Any? = { s -> runCatching { java.lang.Double.parseDouble(s) }.getOrNull() }
    if (op == "in") {
        val parts = raw.split(",").map { it.trim() }
        val list = parts.map { parse(it) ?: return null }
        return AuthLineCoercedValue(list)
    }
    return AuthLineCoercedValue(parse(raw) ?: return null)
}

private fun coerceAuthLineDate(op: String, raw: String): AuthLineCoercedValue? {
    val parse: (String) -> Any? = { s -> runCatching { LocalDate.parse(s) }.getOrNull() }
    if (op == "in") {
        val parts = raw.split(",").map { it.trim() }
        val list = parts.map { parse(it) ?: return null }
        return AuthLineCoercedValue(list)
    }
    return AuthLineCoercedValue(parse(raw) ?: return null)
}

private fun coerceAuthLineTime(op: String, raw: String): AuthLineCoercedValue? {
    val parse: (String) -> Any? = { s -> runCatching { LocalTime.parse(s) }.getOrNull() }
    if (op == "in") {
        val parts = raw.split(",").map { it.trim() }
        val list = parts.map { parse(it) ?: return null }
        return AuthLineCoercedValue(list)
    }
    return AuthLineCoercedValue(parse(raw) ?: return null)
}

private val AuthLineTimestampFmt: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss")

private fun coerceAuthLineTimestamp(op: String, raw: String): AuthLineCoercedValue? {
    val parse: (String) -> LocalDateTime? = { s -> runCatching { LocalDateTime.parse(s, AuthLineTimestampFmt) }.getOrNull() }
    if (op == "in") {
        val parts = raw.split(",").map { it.trim() }
        val list = parts.map { parse(it) ?: return null }
        return AuthLineCoercedValue(list)
    }
    return AuthLineCoercedValue(parse(raw) ?: return null)
}

private fun coerceAuthLineBoolean(op: String, raw: String): AuthLineCoercedValue? {
    val parse: (String) -> Boolean? = { s -> when (s) { "true" -> true; "false" -> false; else -> null } }
    if (op == "in") {
        val parts = raw.split(",").map { it.trim() }
        val list = parts.map { parse(it) ?: return null }
        return AuthLineCoercedValue(list)
    }
    return AuthLineCoercedValue(parse(raw) ?: return null)
}

/**
 * GENERATED — fold a list of validated predicates into an Exposed
 * {@code Op<Boolean>}, AND-combining each predicate's column-op-value triple
 * against AuthLineTable. Returns null when [predicates] is empty so the
 * caller can elide the WHERE clause entirely.
 */
@Suppress("UNCHECKED_CAST")
private fun AuthLineWhereOp(predicates: List<AuthLineFilterPredicate>): Op<Boolean>? {
    if (predicates.isEmpty()) return null
    return with(SqlExpressionBuilder) {
        var combined: Op<Boolean>? = null
        for (p in predicates) {
            val op: Op<Boolean> = when (p.field) {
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
                    "like" -> AuthLineTable.label like (p.value as String)
                    "isNull" -> if (p.value as Boolean) AuthLineTable.label.isNull() else AuthLineTable.label.isNotNull()
                    else -> throw IllegalStateException("unsupported op for label: " + p.op)
                }
                else -> continue
            }
            combined = combined?.and(op) ?: op
        }
        combined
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
        @RequestParam(required = false) limit: Int?,
        @RequestParam(required = false) offset: Int?,
        @RequestParam(required = false) sort: String?,
        @RequestParam(required = false, name = "withCount") withCount: Int?,
        request: HttpServletRequest,
    ): ResponseEntity<Any> {
        if (limit != null && limit < 0) return ResponseEntity.badRequest().body(mapOf("error" to "pagination.invalid_value", "param" to "limit", "value" to limit.toString(), "expected" to "a non-negative integer (0 or more)") as Any)
        if (limit != null && limit > 1000L) return ResponseEntity.badRequest().body(mapOf("error" to "limit_too_large", "maxLimit" to 1000L, "message" to "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit.") as Any)
        // FR-009 filter operators — short-circuit 400 on invalid field/op/value.
        val filterResult = parseAuthLineFilter(request.queryString)
        if (filterResult.error != null) {
            return ResponseEntity.badRequest().body(mapOf("error" to filterResult.error, "field" to filterResult.field) as Any)
        }
        val parsedSort = if (sort == null) null else parseAuthLineSort(sort)
            ?: return ResponseEntity.badRequest().body(mapOf("error" to "invalid_sort", "field" to sort.substringBefore(':')) as Any)
        return transaction {
            val whereOp = AuthLineWhereOp(filterResult.predicates)
            var q = if (whereOp != null) AuthLineTable.selectAll().where { whereOp } else AuthLineTable.selectAll()
            if (parsedSort != null) {
                val (field, dir) = parsedSort
                q = q.orderBy(when (field) {
                    "id" -> AuthLineTable.id
                    "label" -> AuthLineTable.label
                    else -> error("AuthLine: sort field has no column (generator drift): " + field)
                } to dir)
            }
            val total: Long = if (withCount == 1) q.count() else -1L
            val effectiveLimit = limit ?: 50
            val effectiveOffset = (offset ?: 0).toLong()
            val rows = q.limit(effectiveLimit, effectiveOffset).map { rowToAuthLine(it) }
            if (withCount == 1) ResponseEntity.ok(mapOf("rows" to rows, "total" to total) as Any)
            else ResponseEntity.ok(rows as Any)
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
    fun handleUnreadableBody(e: org.springframework.http.converter.HttpMessageNotReadableException): ResponseEntity<Any> =
        ResponseEntity.badRequest().body(MetaDecimalWire.unreadableBody(e) as Any)

    /**
     * A database constraint violation is a CLIENT error, not a 500: the
     * identity.reference / identity.secondary that declare these constraints are the
     * same metadata this controller already validates against. Anything else is
     * rethrown, so the operator keeps the diagnostic and the caller gets none of it.
     */
    @ExceptionHandler(RuntimeException::class, java.sql.SQLException::class)
    fun handleConstraintViolation(e: Exception): ResponseEntity<Any> {
        val text = generateSequence<Throwable>(e) { if (it.cause === it) null else it.cause }
            .take(8)
            .flatMap { t -> sequenceOf((t as? java.sql.SQLException)?.sqlState, t.message) }
            .filterNotNull()
            .joinToString(" ")
            .uppercase()
        val kind = when {
            "23503" in text || "FOREIGN KEY" in text || "SQLITE_CONSTRAINT_FOREIGNKEY" in text -> "foreign_key"
            "23505" in text || "UNIQUE CONSTRAINT" in text || "SQLITE_CONSTRAINT_UNIQUE" in text -> "unique"
            "23514" in text || "CHECK CONSTRAINT" in text || "SQLITE_CONSTRAINT_CHECK" in text -> "check"
            "23502" in text || "NOT NULL" in text || "SQLITE_CONSTRAINT_NOTNULL" in text -> "not_null"
            else -> throw e
        }
        val status = if (kind == "foreign_key" || kind == "unique") HttpStatus.CONFLICT else HttpStatus.BAD_REQUEST
        return ResponseEntity.status(status).body(mapOf("error" to "constraint_violation", "constraint" to kind) as Any)
    }
}
