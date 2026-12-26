package acme.auth

import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.http.HttpServletRequest
import jakarta.validation.Validator
import java.io.ByteArrayOutputStream
import java.math.BigDecimal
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
import org.jetbrains.exposed.sql.TextColumnType
import org.jetbrains.exposed.sql.and
import org.jetbrains.exposed.sql.castTo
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

/** GENERATED — sort allowlist for Auth (cross-port API contract). */
private val AuthSortAllowlist = setOf(
    "id",
    "type",
    "reference",
)

/** GENERATED — declared @sortableDefaultOrder per field for Auth. */
private val AuthSortDefaultOrder: Map<String, String> = mapOf(
    "reference" to "desc",
)

/** GENERATED — every field Auth declares, as named on the wire: a body key outside it is refused. */
private val AuthKnownFields: Set<String> = setOf("id", "type", "reference", "quantity", "couponAmount", "permitNumber")

private fun parseAuthSort(raw: String): Pair<String, SortOrder>? {
    val parts = raw.split(":", limit = 2)
    val field = parts.getOrNull(0) ?: return null
    if (field !in AuthSortAllowlist) return null
    val dir = when (parts.getOrNull(1)?.lowercase()
        ?: AuthSortDefaultOrder[field] ?: "asc") {
        "asc" -> SortOrder.ASC_NULLS_LAST
        "desc" -> SortOrder.DESC_NULLS_FIRST
        else -> return null
    }
    return field to dir
}

/** GENERATED — cross-port cap on `in`-list size (matches TS DEFAULT_MAX_IN_LIST). */
private const val MAX_IN_LIST = 100

/** GENERATED — single parsed + validated FR-009 filter predicate. */
private data class AuthFilterPredicate(val field: String, val op: String, val value: Any?)

/** GENERATED — parse outcome: predicates, or a cross-port error envelope key + the field it rejected. */
private data class AuthFilterResult(val predicates: List<AuthFilterPredicate>, val error: String?, val field: String? = null)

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
private fun parseAuthFilter(rawQuery: String?): AuthFilterResult {
    val out = mutableListOf<AuthFilterPredicate>()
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
        if (field !in AuthFilterAllowlist.FIELDS) return AuthFilterResult(emptyList(), "invalid_filter_field", field)
        val ops = AuthFilterAllowlist.OPS_BY_FIELD[field]
        if (ops == null || op !in ops) return AuthFilterResult(emptyList(), "invalid_filter_op", field)
        val coerced = coerceAuthValue(field, op, value)
            ?: return AuthFilterResult(emptyList(), "invalid_filter_value", field)
        val coercedValue = coerced.value
        if (op == "in" && coercedValue is List<*> && coercedValue.size > MAX_IN_LIST) {
            return AuthFilterResult(emptyList(), "filter.in_too_large", field)
        }
        out.add(AuthFilterPredicate(field, op, coercedValue))
    }
    return AuthFilterResult(out, null)
}

/** Box result: null = invalid; Box(value) = coerced. Distinguishes failure from a legitimate null. */
private data class AuthCoercedValue(val value: Any?)

private fun coerceAuthValue(field: String, op: String, raw: String): AuthCoercedValue? {
    if (op == "isNull") return when (raw) {
        "true" -> AuthCoercedValue(true)
        "false" -> AuthCoercedValue(false)
        else -> null
    }
    return when (field) {
        "id" -> coerceAuthLong(op, raw)
        "type" -> if (op == "in") AuthCoercedValue(raw.split(",").map { it.trim() }) else AuthCoercedValue(raw)
        "reference" -> if (op == "in") AuthCoercedValue(raw.split(",").map { it.trim() }) else AuthCoercedValue(raw)
        "quantity" -> coerceAuthInt(op, raw)
        "couponAmount" -> coerceAuthDecimal(op, raw)
        "permitNumber" -> if (op == "in") AuthCoercedValue(raw.split(",").map { it.trim() }) else AuthCoercedValue(raw)
        else -> null
    }
}

private fun coerceAuthLong(op: String, raw: String): AuthCoercedValue? {
    val parse: (String) -> Any? = { s -> runCatching { java.lang.Long.parseLong(s) }.getOrNull() }
    if (op == "in") {
        val parts = raw.split(",").map { it.trim() }
        val list = parts.map { parse(it) ?: return null }
        return AuthCoercedValue(list)
    }
    return AuthCoercedValue(parse(raw) ?: return null)
}

private fun coerceAuthInt(op: String, raw: String): AuthCoercedValue? {
    val parse: (String) -> Any? = { s -> runCatching { java.lang.Integer.parseInt(s) }.getOrNull() }
    if (op == "in") {
        val parts = raw.split(",").map { it.trim() }
        val list = parts.map { parse(it) ?: return null }
        return AuthCoercedValue(list)
    }
    return AuthCoercedValue(parse(raw) ?: return null)
}

private fun coerceAuthDouble(op: String, raw: String): AuthCoercedValue? {
    val parse: (String) -> Any? = { s -> runCatching { java.lang.Double.parseDouble(s) }.getOrNull() }
    if (op == "in") {
        val parts = raw.split(",").map { it.trim() }
        val list = parts.map { parse(it) ?: return null }
        return AuthCoercedValue(list)
    }
    return AuthCoercedValue(parse(raw) ?: return null)
}

private fun coerceAuthDecimal(op: String, raw: String): AuthCoercedValue? {
    val parse: (String) -> Any? = { s -> runCatching { MetaDecimalWire.parseFilterOperand(s) }.getOrNull() }
    if (op == "in") {
        val parts = raw.split(",").map { it.trim() }
        val list = parts.map { parse(it) ?: return null }
        return AuthCoercedValue(list)
    }
    return AuthCoercedValue(parse(raw) ?: return null)
}

private fun coerceAuthDate(op: String, raw: String): AuthCoercedValue? {
    val parse: (String) -> Any? = { s -> runCatching { LocalDate.parse(s) }.getOrNull() }
    if (op == "in") {
        val parts = raw.split(",").map { it.trim() }
        val list = parts.map { parse(it) ?: return null }
        return AuthCoercedValue(list)
    }
    return AuthCoercedValue(parse(raw) ?: return null)
}

private fun coerceAuthTime(op: String, raw: String): AuthCoercedValue? {
    val parse: (String) -> Any? = { s -> runCatching { LocalTime.parse(s) }.getOrNull() }
    if (op == "in") {
        val parts = raw.split(",").map { it.trim() }
        val list = parts.map { parse(it) ?: return null }
        return AuthCoercedValue(list)
    }
    return AuthCoercedValue(parse(raw) ?: return null)
}

private val AuthTimestampFmt: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss")

private fun coerceAuthTimestamp(op: String, raw: String): AuthCoercedValue? {
    val parse: (String) -> LocalDateTime? = { s -> runCatching { LocalDateTime.parse(s, AuthTimestampFmt) }.getOrNull() }
    if (op == "in") {
        val parts = raw.split(",").map { it.trim() }
        val list = parts.map { parse(it) ?: return null }
        return AuthCoercedValue(list)
    }
    return AuthCoercedValue(parse(raw) ?: return null)
}

private fun coerceAuthBoolean(op: String, raw: String): AuthCoercedValue? {
    val parse: (String) -> Boolean? = { s -> when (s) { "true" -> true; "false" -> false; else -> null } }
    if (op == "in") {
        val parts = raw.split(",").map { it.trim() }
        val list = parts.map { parse(it) ?: return null }
        return AuthCoercedValue(list)
    }
    return AuthCoercedValue(parse(raw) ?: return null)
}

/**
 * GENERATED — fold a list of validated predicates into an Exposed
 * {@code Op<Boolean>}, AND-combining each predicate's column-op-value triple
 * against AuthTable. Returns null when [predicates] is empty so the
 * caller can elide the WHERE clause entirely.
 */
@Suppress("UNCHECKED_CAST")
private fun AuthWhereOp(predicates: List<AuthFilterPredicate>): Op<Boolean>? {
    if (predicates.isEmpty()) return null
    return with(SqlExpressionBuilder) {
        var combined: Op<Boolean>? = null
        for (p in predicates) {
            val op: Op<Boolean> = when (p.field) {
                "id" -> when (p.op) {
                    "eq" -> AuthTable.id eq (p.value as Long)
                    "ne" -> AuthTable.id neq (p.value as Long)
                    "gt" -> AuthTable.id greater (p.value as Long)
                    "gte" -> AuthTable.id greaterEq (p.value as Long)
                    "lt" -> AuthTable.id less (p.value as Long)
                    "lte" -> AuthTable.id lessEq (p.value as Long)
                    "in" -> AuthTable.id inList (p.value as List<Long>)
                    "isNull" -> if (p.value as Boolean) AuthTable.id.isNull() else AuthTable.id.isNotNull()
                    else -> throw IllegalStateException("unsupported op for id: " + p.op)
                }
                "type" -> when (p.op) {
                    "eq" -> AuthTable.type.castTo<String>(TextColumnType()) eq (p.value as String)
                    "ne" -> AuthTable.type.castTo<String>(TextColumnType()) neq (p.value as String)
                    "in" -> AuthTable.type.castTo<String>(TextColumnType()) inList (p.value as List<String>)
                    "like" -> AuthTable.type.castTo<String>(TextColumnType()) like (p.value as String)
                    "isNull" -> if (p.value as Boolean) AuthTable.type.isNull() else AuthTable.type.isNotNull()
                    else -> throw IllegalStateException("unsupported op for type: " + p.op)
                }
                "reference" -> when (p.op) {
                    "eq" -> AuthTable.reference eq (p.value as String)
                    "ne" -> AuthTable.reference neq (p.value as String)
                    "in" -> AuthTable.reference inList (p.value as List<String>)
                    "like" -> AuthTable.reference like (p.value as String)
                    "isNull" -> if (p.value as Boolean) AuthTable.reference.isNull() else AuthTable.reference.isNotNull()
                    else -> throw IllegalStateException("unsupported op for reference: " + p.op)
                }
                "quantity" -> when (p.op) {
                    "eq" -> AuthTable.quantity eq (p.value as Int)
                    "ne" -> AuthTable.quantity neq (p.value as Int)
                    "gt" -> AuthTable.quantity greater (p.value as Int)
                    "gte" -> AuthTable.quantity greaterEq (p.value as Int)
                    "lt" -> AuthTable.quantity less (p.value as Int)
                    "lte" -> AuthTable.quantity lessEq (p.value as Int)
                    "in" -> AuthTable.quantity inList (p.value as List<Int>)
                    "isNull" -> if (p.value as Boolean) AuthTable.quantity.isNull() else AuthTable.quantity.isNotNull()
                    else -> throw IllegalStateException("unsupported op for quantity: " + p.op)
                }
                "couponAmount" -> when (p.op) {
                    "eq" -> AuthTable.couponAmount eq (p.value as BigDecimal)
                    "ne" -> AuthTable.couponAmount neq (p.value as BigDecimal)
                    "gt" -> AuthTable.couponAmount greater (p.value as BigDecimal)
                    "gte" -> AuthTable.couponAmount greaterEq (p.value as BigDecimal)
                    "lt" -> AuthTable.couponAmount less (p.value as BigDecimal)
                    "lte" -> AuthTable.couponAmount lessEq (p.value as BigDecimal)
                    "in" -> AuthTable.couponAmount inList (p.value as List<BigDecimal>)
                    "isNull" -> if (p.value as Boolean) AuthTable.couponAmount.isNull() else AuthTable.couponAmount.isNotNull()
                    else -> throw IllegalStateException("unsupported op for couponAmount: " + p.op)
                }
                "permitNumber" -> when (p.op) {
                    "eq" -> AuthTable.permitNumber eq (p.value as String)
                    "ne" -> AuthTable.permitNumber neq (p.value as String)
                    "in" -> AuthTable.permitNumber inList (p.value as List<String>)
                    "like" -> AuthTable.permitNumber like (p.value as String)
                    "isNull" -> if (p.value as Boolean) AuthTable.permitNumber.isNull() else AuthTable.permitNumber.isNotNull()
                    else -> throw IllegalStateException("unsupported op for permitNumber: " + p.op)
                }
                else -> continue
            }
            combined = combined?.and(op) ?: op
        }
        combined
    }
}

/** GENERATED — map an Exposed ResultRow to the union Auth data class. */
private fun rowToAuth(row: ResultRow): Auth = Auth(
    id = row[AuthTable.id],
    type = row[AuthTable.type],
    reference = row[AuthTable.reference],
    quantity = row[AuthTable.quantity],
    couponAmount = row[AuthTable.couponAmount],
    permitNumber = row[AuthTable.permitNumber],
)

/**
 * GENERATED — TPH discriminator-base controller for Auth (polymorphic + per-subtype CRUD).
 *
 * Auth: these endpoints are unauthenticated. In your Spring Security config, require
 * authentication for `/api/auths` and every path under it (`requestMatchers` + `authenticated()`).
 * A row-ownership rule ("only the owner may read this row") can't be expressed in path
 * config — declare an owner-scoped `operation.query` or `operation.command` with
 * `@permission` (served by `service` and `service-routes`) whose body filters by `ctx.actor`.
 * Component scan mounts this controller even if nothing wires it. Exclude the entity in
 * this generator's pom `<filters>` (e.g. `<filter>!pkg::Entity</filter>`), regenerate,
 * and delete this file if it is still on disk.
 */
@RestController
@RequestMapping("/api/auths")
class AuthController(private val objectMapper: ObjectMapper, private val validator: Validator) {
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
        val filterResult = parseAuthFilter(request.queryString)
        if (filterResult.error != null) return ResponseEntity.badRequest().body(mapOf("error" to filterResult.error, "field" to filterResult.field) as Any)
        val parsedSort = if (sort == null) null else parseAuthSort(sort)
            ?: return ResponseEntity.badRequest().body(mapOf("error" to "invalid_sort", "field" to sort.substringBefore(':')) as Any)
        return transaction {
            val whereOp = AuthWhereOp(filterResult.predicates)
            var q = if (whereOp != null) AuthTable.selectAll().where { whereOp } else AuthTable.selectAll()
            if (parsedSort != null) {
                val (field, dir) = parsedSort
                q = q.orderBy(when (field) {
                    "id" -> AuthTable.id
                    "type" -> AuthTable.type
                    "reference" -> AuthTable.reference
                    else -> error("Auth: sort field has no column (generator drift): " + field)
                } to dir)
            }
            val total: Long = if (withCount == 1) q.count() else -1L
            val rows = q.limit(limit ?: 50, (offset ?: 0).toLong()).map { rowToAuth(it) }
            if (withCount == 1) ResponseEntity.ok(mapOf("rows" to rows, "total" to total) as Any)
            else ResponseEntity.ok(rows as Any)
        }
    }

    @GetMapping("/{id}")
    fun get(@PathVariable id: Long): ResponseEntity<Any> = transaction {
        val row = AuthTable.selectAll().where { AuthTable.id eq id }.singleOrNull()
            ?: return@transaction ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf("error" to "not_found") as Any)
        ResponseEntity.ok(rowToAuth(row) as Any)
    }

    // --- subtype Bridge (segment /bridge) ---
    @GetMapping("/bridge")
    fun listBridge(
        @RequestParam(required = false) limit: Int?,
        @RequestParam(required = false) offset: Int?,
        @RequestParam(required = false) sort: String?,
        request: HttpServletRequest,
    ): ResponseEntity<Any> {
        if (limit != null && limit < 0) return ResponseEntity.badRequest().body(mapOf("error" to "pagination.invalid_value", "param" to "limit", "value" to limit.toString(), "expected" to "a non-negative integer (0 or more)") as Any)
        if (limit != null && limit > 1000L) return ResponseEntity.badRequest().body(mapOf("error" to "limit_too_large", "maxLimit" to 1000L, "message" to "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit.") as Any)
        val filterResult = parseAuthFilter(request.queryString)
        if (filterResult.error != null) return ResponseEntity.badRequest().body(mapOf("error" to filterResult.error, "field" to filterResult.field) as Any)
        val parsedSort = if (sort == null) null else parseAuthSort(sort)
            ?: return ResponseEntity.badRequest().body(mapOf("error" to "invalid_sort", "field" to sort.substringBefore(':')) as Any)
        return transaction {
            val whereOp = AuthWhereOp(filterResult.predicates)
            var q = AuthTable.selectAll().where {
                val d = AuthTable.type eq AuthType.Bridge
                if (whereOp != null) d and whereOp else d
            }
            if (parsedSort != null) {
                val (field, dir) = parsedSort
                q = q.orderBy(when (field) {
                    "id" -> AuthTable.id
                    "type" -> AuthTable.type
                    "reference" -> AuthTable.reference
                    else -> error("Auth: sort field has no column (generator drift): " + field)
                } to dir)
            }
            val rows = q.limit(limit ?: 50, (offset ?: 0).toLong()).map { rowToAuth(it) }
            ResponseEntity.ok(rows as Any)
        }
    }

    @GetMapping("/bridge/{id}")
    fun getBridge(@PathVariable id: Long): ResponseEntity<Any> = transaction {
        val row = AuthTable.selectAll().where { (AuthTable.id eq id) and (AuthTable.type eq AuthType.Bridge) }.singleOrNull()
            ?: return@transaction ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf("error" to "not_found") as Any)
        ResponseEntity.ok(rowToAuth(row) as Any)
    }

    @PostMapping("/bridge")
    fun createBridge(@RequestBody body: JsonNode): ResponseEntity<Any> {
        if (!body.isObject) return ResponseEntity.badRequest().body(MetaValidationIssues.Collector().add("invalid_type", emptyList(), "request body must be a JSON object").body() as Any)
        val unknownKeys = MetaUnknownBodyKeys.refusal(body, AuthKnownFields)
        if (unknownKeys != null) return ResponseEntity.badRequest().body(unknownKeys as Any)
        val dto: Auth = try {
            objectMapper.treeToValue(body, Auth::class.java)
        } catch (e: Exception) {
            return ResponseEntity.badRequest().body(MetaDecimalWire.unreadableBody(e) as Any)
        }
        val issues = MetaValidationIssues.Collector()
        issues.addAt(validator.validateValue(BridgeAuthValidation::class.java, "quantity", dto.quantity), "quantity")
        issues.addAt(validator.validateValue(BridgeAuthValidation::class.java, "reference", dto.reference), "reference")
        if (!issues.isEmpty()) return ResponseEntity.badRequest().body(issues.body() as Any)
        return transaction {
            val values: AuthTable.(InsertStatement<Number>) -> Unit = {
                it[AuthTable.type] = AuthType.Bridge
                it[AuthTable.reference] = dto.reference!!
                it[AuthTable.quantity] = dto.quantity
            }
            // PostgreSQL and SQLite answer the stored row from the INSERT itself; other stores (e.g. MySQL, H2, MariaDB on Exposed 0.x) read it back.
            val saved = if (currentDialect is PostgreSQLDialect || currentDialect is SQLiteDialect) {
                AuthTable.insertReturning(body = values).single()
            } else {
                val newId = AuthTable.insert(values)[AuthTable.id]
                AuthTable.selectAll().where { AuthTable.id eq newId }.single()
            }
            ResponseEntity.status(HttpStatus.CREATED).body(rowToAuth(saved) as Any)
        }
    }

    @RequestMapping(value = ["/bridge/{id}"], method = [RequestMethod.PATCH, RequestMethod.PUT])
    fun updateBridge(@PathVariable id: Long, @RequestBody body: JsonNode): ResponseEntity<Any> {
        val issues = MetaValidationIssues.Collector()
        if (!body.isObject) return ResponseEntity.badRequest().body(issues.add("invalid_type", emptyList(), "request body must be a JSON object").body() as Any)
        val unknownKeys = MetaUnknownBodyKeys.refusal(body, AuthKnownFields)
        if (unknownKeys != null) return ResponseEntity.badRequest().body(unknownKeys as Any)
        if (body.has("quantity") && body.get("quantity").isNull) issues.add("invalid_type", listOf("quantity"), "field 'quantity' cannot be null")
        if (body.has("reference") && body.get("reference").isNull) issues.add("invalid_type", listOf("reference"), "field 'reference' cannot be null")
        val hasQuantity = body.has("quantity")
        val nullQuantity = hasQuantity && body.get("quantity").isNull
        val vQuantity: kotlin.Int? = if (hasQuantity && !nullQuantity) issues.bind<kotlin.Int>("quantity") { objectMapper.treeToValue(body.get("quantity"), object : TypeReference<kotlin.Int>() {}) } else null
        if (vQuantity != null) issues.addAt(validator.validateValue(BridgeAuthValidation::class.java, "quantity", vQuantity), "quantity")
        val hasReference = body.has("reference")
        val nullReference = hasReference && body.get("reference").isNull
        val vReference: kotlin.String? = if (hasReference && !nullReference) issues.bind<kotlin.String>("reference") { objectMapper.treeToValue(body.get("reference"), object : TypeReference<kotlin.String>() {}) } else null
        if (vReference != null) issues.addAt(validator.validateValue(BridgeAuthValidation::class.java, "reference", vReference), "reference")
        if (!issues.isEmpty()) return ResponseEntity.badRequest().body(issues.body() as Any)
        return transaction {
            if (listOf("quantity", "reference").any { body.has(it) }) {
                AuthTable.update({ (AuthTable.id eq id) and (AuthTable.type eq AuthType.Bridge) }) {
                    if (hasQuantity) it[AuthTable.quantity] = vQuantity!!
                    if (hasReference) it[AuthTable.reference] = vReference!!
                }
            }
            val row = AuthTable.selectAll().where { (AuthTable.id eq id) and (AuthTable.type eq AuthType.Bridge) }.singleOrNull()
            if (row == null) ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf("error" to "not_found") as Any)
            else ResponseEntity.ok(rowToAuth(row) as Any)
        }
    }

    @DeleteMapping("/bridge/{id}")
    fun deleteBridge(@PathVariable id: Long): ResponseEntity<Any> = transaction {
        val deleted = AuthTable.deleteWhere { with(SqlExpressionBuilder) { (AuthTable.id eq id) and (AuthTable.type eq AuthType.Bridge) } }
        if (deleted == 0) ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf("error" to "not_found") as Any)
        else ResponseEntity.noContent().build<Any>()
    }

    // --- subtype Coupon (segment /coupon) ---
    @GetMapping("/coupon")
    fun listCoupon(
        @RequestParam(required = false) limit: Int?,
        @RequestParam(required = false) offset: Int?,
        @RequestParam(required = false) sort: String?,
        request: HttpServletRequest,
    ): ResponseEntity<Any> {
        if (limit != null && limit < 0) return ResponseEntity.badRequest().body(mapOf("error" to "pagination.invalid_value", "param" to "limit", "value" to limit.toString(), "expected" to "a non-negative integer (0 or more)") as Any)
        if (limit != null && limit > 1000L) return ResponseEntity.badRequest().body(mapOf("error" to "limit_too_large", "maxLimit" to 1000L, "message" to "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit.") as Any)
        val filterResult = parseAuthFilter(request.queryString)
        if (filterResult.error != null) return ResponseEntity.badRequest().body(mapOf("error" to filterResult.error, "field" to filterResult.field) as Any)
        val parsedSort = if (sort == null) null else parseAuthSort(sort)
            ?: return ResponseEntity.badRequest().body(mapOf("error" to "invalid_sort", "field" to sort.substringBefore(':')) as Any)
        return transaction {
            val whereOp = AuthWhereOp(filterResult.predicates)
            var q = AuthTable.selectAll().where {
                val d = AuthTable.type eq AuthType.Coupon
                if (whereOp != null) d and whereOp else d
            }
            if (parsedSort != null) {
                val (field, dir) = parsedSort
                q = q.orderBy(when (field) {
                    "id" -> AuthTable.id
                    "type" -> AuthTable.type
                    "reference" -> AuthTable.reference
                    else -> error("Auth: sort field has no column (generator drift): " + field)
                } to dir)
            }
            val rows = q.limit(limit ?: 50, (offset ?: 0).toLong()).map { rowToAuth(it) }
            ResponseEntity.ok(rows as Any)
        }
    }

    @GetMapping("/coupon/{id}")
    fun getCoupon(@PathVariable id: Long): ResponseEntity<Any> = transaction {
        val row = AuthTable.selectAll().where { (AuthTable.id eq id) and (AuthTable.type eq AuthType.Coupon) }.singleOrNull()
            ?: return@transaction ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf("error" to "not_found") as Any)
        ResponseEntity.ok(rowToAuth(row) as Any)
    }

    @PostMapping("/coupon")
    fun createCoupon(@RequestBody body: JsonNode): ResponseEntity<Any> {
        if (!body.isObject) return ResponseEntity.badRequest().body(MetaValidationIssues.Collector().add("invalid_type", emptyList(), "request body must be a JSON object").body() as Any)
        val unknownKeys = MetaUnknownBodyKeys.refusal(body, AuthKnownFields)
        if (unknownKeys != null) return ResponseEntity.badRequest().body(unknownKeys as Any)
        val dto: Auth = try {
            objectMapper.treeToValue(body, Auth::class.java)
        } catch (e: Exception) {
            return ResponseEntity.badRequest().body(MetaDecimalWire.unreadableBody(e) as Any)
        }
        val issues = MetaValidationIssues.Collector()
        issues.addAt(validator.validateValue(CouponAuthValidation::class.java, "couponAmount", dto.couponAmount), "couponAmount")
        if (!MetaDecimalWire.fits(dto.couponAmount, 10, 2)) issues.add("too_big", listOf("couponAmount"), "decimal does not fit the declared precision and scale")
        issues.addAt(validator.validateValue(CouponAuthValidation::class.java, "reference", dto.reference), "reference")
        if (!issues.isEmpty()) return ResponseEntity.badRequest().body(issues.body() as Any)
        return transaction {
            val values: AuthTable.(InsertStatement<Number>) -> Unit = {
                it[AuthTable.type] = AuthType.Coupon
                it[AuthTable.reference] = dto.reference!!
                it[AuthTable.couponAmount] = dto.couponAmount
            }
            // PostgreSQL and SQLite answer the stored row from the INSERT itself; other stores (e.g. MySQL, H2, MariaDB on Exposed 0.x) read it back.
            val saved = if (currentDialect is PostgreSQLDialect || currentDialect is SQLiteDialect) {
                AuthTable.insertReturning(body = values).single()
            } else {
                val newId = AuthTable.insert(values)[AuthTable.id]
                AuthTable.selectAll().where { AuthTable.id eq newId }.single()
            }
            ResponseEntity.status(HttpStatus.CREATED).body(rowToAuth(saved) as Any)
        }
    }

    @RequestMapping(value = ["/coupon/{id}"], method = [RequestMethod.PATCH, RequestMethod.PUT])
    fun updateCoupon(@PathVariable id: Long, @RequestBody body: JsonNode): ResponseEntity<Any> {
        val issues = MetaValidationIssues.Collector()
        if (!body.isObject) return ResponseEntity.badRequest().body(issues.add("invalid_type", emptyList(), "request body must be a JSON object").body() as Any)
        val unknownKeys = MetaUnknownBodyKeys.refusal(body, AuthKnownFields)
        if (unknownKeys != null) return ResponseEntity.badRequest().body(unknownKeys as Any)
        if (body.has("reference") && body.get("reference").isNull) issues.add("invalid_type", listOf("reference"), "field 'reference' cannot be null")
        val hasCouponAmount = body.has("couponAmount")
        val nullCouponAmount = hasCouponAmount && body.get("couponAmount").isNull
        val vCouponAmount: java.math.BigDecimal? = if (hasCouponAmount && !nullCouponAmount) issues.bind<java.math.BigDecimal>("couponAmount") { MetaDecimalWire.fromNode(body.get("couponAmount")) } else null
        if (vCouponAmount != null) issues.addAt(validator.validateValue(CouponAuthValidation::class.java, "couponAmount", vCouponAmount), "couponAmount")
        if (!MetaDecimalWire.fits(vCouponAmount, 10, 2)) issues.add("too_big", listOf("couponAmount"), "decimal does not fit the declared precision and scale")
        val hasReference = body.has("reference")
        val nullReference = hasReference && body.get("reference").isNull
        val vReference: kotlin.String? = if (hasReference && !nullReference) issues.bind<kotlin.String>("reference") { objectMapper.treeToValue(body.get("reference"), object : TypeReference<kotlin.String>() {}) } else null
        if (vReference != null) issues.addAt(validator.validateValue(CouponAuthValidation::class.java, "reference", vReference), "reference")
        if (!issues.isEmpty()) return ResponseEntity.badRequest().body(issues.body() as Any)
        return transaction {
            if (listOf("couponAmount", "reference").any { body.has(it) }) {
                AuthTable.update({ (AuthTable.id eq id) and (AuthTable.type eq AuthType.Coupon) }) {
                    if (hasCouponAmount) { if (nullCouponAmount) it[AuthTable.couponAmount] = null else it[AuthTable.couponAmount] = vCouponAmount }
                    if (hasReference) it[AuthTable.reference] = vReference!!
                }
            }
            val row = AuthTable.selectAll().where { (AuthTable.id eq id) and (AuthTable.type eq AuthType.Coupon) }.singleOrNull()
            if (row == null) ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf("error" to "not_found") as Any)
            else ResponseEntity.ok(rowToAuth(row) as Any)
        }
    }

    @DeleteMapping("/coupon/{id}")
    fun deleteCoupon(@PathVariable id: Long): ResponseEntity<Any> = transaction {
        val deleted = AuthTable.deleteWhere { with(SqlExpressionBuilder) { (AuthTable.id eq id) and (AuthTable.type eq AuthType.Coupon) } }
        if (deleted == 0) ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf("error" to "not_found") as Any)
        else ResponseEntity.noContent().build<Any>()
    }

    // --- subtype Permit (segment /permit) ---
    @GetMapping("/permit")
    fun listPermit(
        @RequestParam(required = false) limit: Int?,
        @RequestParam(required = false) offset: Int?,
        @RequestParam(required = false) sort: String?,
        request: HttpServletRequest,
    ): ResponseEntity<Any> {
        if (limit != null && limit < 0) return ResponseEntity.badRequest().body(mapOf("error" to "pagination.invalid_value", "param" to "limit", "value" to limit.toString(), "expected" to "a non-negative integer (0 or more)") as Any)
        if (limit != null && limit > 1000L) return ResponseEntity.badRequest().body(mapOf("error" to "limit_too_large", "maxLimit" to 1000L, "message" to "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit.") as Any)
        val filterResult = parseAuthFilter(request.queryString)
        if (filterResult.error != null) return ResponseEntity.badRequest().body(mapOf("error" to filterResult.error, "field" to filterResult.field) as Any)
        val parsedSort = if (sort == null) null else parseAuthSort(sort)
            ?: return ResponseEntity.badRequest().body(mapOf("error" to "invalid_sort", "field" to sort.substringBefore(':')) as Any)
        return transaction {
            val whereOp = AuthWhereOp(filterResult.predicates)
            var q = AuthTable.selectAll().where {
                val d = AuthTable.type eq AuthType.Permit
                if (whereOp != null) d and whereOp else d
            }
            if (parsedSort != null) {
                val (field, dir) = parsedSort
                q = q.orderBy(when (field) {
                    "id" -> AuthTable.id
                    "type" -> AuthTable.type
                    "reference" -> AuthTable.reference
                    else -> error("Auth: sort field has no column (generator drift): " + field)
                } to dir)
            }
            val rows = q.limit(limit ?: 50, (offset ?: 0).toLong()).map { rowToAuth(it) }
            ResponseEntity.ok(rows as Any)
        }
    }

    @GetMapping("/permit/{id}")
    fun getPermit(@PathVariable id: Long): ResponseEntity<Any> = transaction {
        val row = AuthTable.selectAll().where { (AuthTable.id eq id) and (AuthTable.type eq AuthType.Permit) }.singleOrNull()
            ?: return@transaction ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf("error" to "not_found") as Any)
        ResponseEntity.ok(rowToAuth(row) as Any)
    }

    @PostMapping("/permit")
    fun createPermit(@RequestBody body: JsonNode): ResponseEntity<Any> {
        if (!body.isObject) return ResponseEntity.badRequest().body(MetaValidationIssues.Collector().add("invalid_type", emptyList(), "request body must be a JSON object").body() as Any)
        val unknownKeys = MetaUnknownBodyKeys.refusal(body, AuthKnownFields)
        if (unknownKeys != null) return ResponseEntity.badRequest().body(unknownKeys as Any)
        val dto: Auth = try {
            objectMapper.treeToValue(body, Auth::class.java)
        } catch (e: Exception) {
            return ResponseEntity.badRequest().body(MetaDecimalWire.unreadableBody(e) as Any)
        }
        val issues = MetaValidationIssues.Collector()
        issues.addAt(validator.validateValue(PermitAuthValidation::class.java, "permitNumber", dto.permitNumber), "permitNumber")
        issues.addAt(validator.validateValue(PermitAuthValidation::class.java, "reference", dto.reference), "reference")
        if (!issues.isEmpty()) return ResponseEntity.badRequest().body(issues.body() as Any)
        return transaction {
            val values: AuthTable.(InsertStatement<Number>) -> Unit = {
                it[AuthTable.type] = AuthType.Permit
                it[AuthTable.reference] = dto.reference!!
                it[AuthTable.permitNumber] = dto.permitNumber
            }
            // PostgreSQL and SQLite answer the stored row from the INSERT itself; other stores (e.g. MySQL, H2, MariaDB on Exposed 0.x) read it back.
            val saved = if (currentDialect is PostgreSQLDialect || currentDialect is SQLiteDialect) {
                AuthTable.insertReturning(body = values).single()
            } else {
                val newId = AuthTable.insert(values)[AuthTable.id]
                AuthTable.selectAll().where { AuthTable.id eq newId }.single()
            }
            ResponseEntity.status(HttpStatus.CREATED).body(rowToAuth(saved) as Any)
        }
    }

    @RequestMapping(value = ["/permit/{id}"], method = [RequestMethod.PATCH, RequestMethod.PUT])
    fun updatePermit(@PathVariable id: Long, @RequestBody body: JsonNode): ResponseEntity<Any> {
        val issues = MetaValidationIssues.Collector()
        if (!body.isObject) return ResponseEntity.badRequest().body(issues.add("invalid_type", emptyList(), "request body must be a JSON object").body() as Any)
        val unknownKeys = MetaUnknownBodyKeys.refusal(body, AuthKnownFields)
        if (unknownKeys != null) return ResponseEntity.badRequest().body(unknownKeys as Any)
        if (body.has("reference") && body.get("reference").isNull) issues.add("invalid_type", listOf("reference"), "field 'reference' cannot be null")
        val hasPermitNumber = body.has("permitNumber")
        val nullPermitNumber = hasPermitNumber && body.get("permitNumber").isNull
        val vPermitNumber: kotlin.String? = if (hasPermitNumber && !nullPermitNumber) issues.bind<kotlin.String>("permitNumber") { objectMapper.treeToValue(body.get("permitNumber"), object : TypeReference<kotlin.String>() {}) } else null
        if (vPermitNumber != null) issues.addAt(validator.validateValue(PermitAuthValidation::class.java, "permitNumber", vPermitNumber), "permitNumber")
        val hasReference = body.has("reference")
        val nullReference = hasReference && body.get("reference").isNull
        val vReference: kotlin.String? = if (hasReference && !nullReference) issues.bind<kotlin.String>("reference") { objectMapper.treeToValue(body.get("reference"), object : TypeReference<kotlin.String>() {}) } else null
        if (vReference != null) issues.addAt(validator.validateValue(PermitAuthValidation::class.java, "reference", vReference), "reference")
        if (!issues.isEmpty()) return ResponseEntity.badRequest().body(issues.body() as Any)
        return transaction {
            if (listOf("permitNumber", "reference").any { body.has(it) }) {
                AuthTable.update({ (AuthTable.id eq id) and (AuthTable.type eq AuthType.Permit) }) {
                    if (hasPermitNumber) { if (nullPermitNumber) it[AuthTable.permitNumber] = null else it[AuthTable.permitNumber] = vPermitNumber }
                    if (hasReference) it[AuthTable.reference] = vReference!!
                }
            }
            val row = AuthTable.selectAll().where { (AuthTable.id eq id) and (AuthTable.type eq AuthType.Permit) }.singleOrNull()
            if (row == null) ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf("error" to "not_found") as Any)
            else ResponseEntity.ok(rowToAuth(row) as Any)
        }
    }

    @DeleteMapping("/permit/{id}")
    fun deletePermit(@PathVariable id: Long): ResponseEntity<Any> = transaction {
        val deleted = AuthTable.deleteWhere { with(SqlExpressionBuilder) { (AuthTable.id eq id) and (AuthTable.type eq AuthType.Permit) } }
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
