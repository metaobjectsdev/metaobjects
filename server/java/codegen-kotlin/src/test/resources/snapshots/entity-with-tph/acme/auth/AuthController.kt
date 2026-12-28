package acme.auth

import com.fasterxml.jackson.core.type.TypeReference
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.servlet.http.HttpServletRequest
import jakarta.validation.Validator
import java.math.BigDecimal
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import org.jetbrains.exposed.sql.Column
import org.jetbrains.exposed.sql.Op
import org.jetbrains.exposed.sql.ResultRow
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

/** GENERATED — every field Auth declares, as named on the wire: a body key outside it is refused. */
private val AuthKnownFields: Set<String> = setOf("id", "type", "reference", "quantity", "couponAmount", "permitNumber")

/** GENERATED — the sort allowlist: every scalar field. */
private val AuthSortRules: Map<String, ListSortRule> = mapOf(
    "id" to ListSortRule(),
    "type" to ListSortRule(),
    "reference" to ListSortRule("desc"),
)

/** GENERATED — one leaf with its value in the column's own type. */
private data class AuthFilterPredicate(val field: String, val op: String, val value: Any?)

/** GENERATED — one parsed filter leaf as an Exposed {@code Op<Boolean>} against AuthTable. */
@Suppress("UNCHECKED_CAST")
private fun AuthLeafOp(leaf: FilterLeaf): Op<Boolean> {
    val value: Any = if (leaf.op == "isNull") leaf.value else when (leaf.field) {
        "id" -> leaf.operand { (it as Number).toLong() }
        "quantity" -> leaf.operand { (it as Number).toInt() }
        "couponAmount" -> leaf.operand { BigDecimal(it as String) }
        else -> leaf.value
    }
    val p = AuthFilterPredicate(leaf.field, leaf.op, value)
    return with(SqlExpressionBuilder) {
        when (p.field) {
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
                "like" -> listLike(AuthTable.type.castTo<String>(TextColumnType()), p.value as String)
                "isNull" -> if (p.value as Boolean) AuthTable.type.isNull() else AuthTable.type.isNotNull()
                else -> throw IllegalStateException("unsupported op for type: " + p.op)
            }
            "reference" -> when (p.op) {
                "eq" -> AuthTable.reference eq (p.value as String)
                "ne" -> AuthTable.reference neq (p.value as String)
                "in" -> AuthTable.reference inList (p.value as List<String>)
                "like" -> listLike(AuthTable.reference, p.value as String)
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
                "like" -> listLike(AuthTable.permitNumber, p.value as String)
                "isNull" -> if (p.value as Boolean) AuthTable.permitNumber.isNull() else AuthTable.permitNumber.isNotNull()
                else -> throw IllegalStateException("unsupported op for permitNumber: " + p.op)
            }
            else -> throw IllegalStateException("Auth: filter field has no column (generator drift): " + p.field)
        }
    }
}

/** GENERATED — the text columns `?search=` reads. */
private val AuthSearchColumns: Map<String, Column<*>> = mapOf(
    "type" to AuthTable.type,
    "reference" to AuthTable.reference,
    "permitNumber" to AuthTable.permitNumber,
)

private val AuthSortColumns: Map<String, Column<*>> = mapOf(
    "id" to AuthTable.id,
    "type" to AuthTable.type,
    "reference" to AuthTable.reference,
)
private val AuthIdentityFields: List<String> = listOf("id")
private val AuthNonNullFields: Set<String> = setOf("id", "reference")

private fun AuthKeysetOp(field: String, op: String, value: Any): Op<Boolean> {
    return with(SqlExpressionBuilder) {
        when (field) {
            "id" -> {
                val v = when (value) { is Long -> value; is Int -> value.toLong(); else -> throw IllegalArgumentException("not long") }
                when (op) { "eq" -> AuthTable.id eq v; "gt" -> AuthTable.id greater v; "gte" -> AuthTable.id greaterEq v; "lt" -> AuthTable.id less v; "lte" -> AuthTable.id lessEq v; else -> error(op) }
            }
            "type" -> {
                val v = value as String
                when (op) { "eq" -> AuthTable.type.castTo<String>(TextColumnType()) eq v; "gt" -> AuthTable.type.castTo<String>(TextColumnType()) greater v; "gte" -> AuthTable.type.castTo<String>(TextColumnType()) greaterEq v; "lt" -> AuthTable.type.castTo<String>(TextColumnType()) less v; "lte" -> AuthTable.type.castTo<String>(TextColumnType()) lessEq v; else -> error(op) }
            }
            "reference" -> {
                val v = value as String
                when (op) { "eq" -> AuthTable.reference eq v; "gt" -> AuthTable.reference greater v; "gte" -> AuthTable.reference greaterEq v; "lt" -> AuthTable.reference less v; "lte" -> AuthTable.reference lessEq v; else -> error(op) }
            }
            else -> throw IllegalArgumentException("Auth: unknown sort key: " + field)
        }
    }
}

private fun AuthKeyValue(row: Auth, field: String): Any? {
    val raw: Any? = when (field) {
        "id" -> row.id
        "type" -> row.type
        "reference" -> row.reference
        else -> error("Auth: key field not mapped: " + field)
    }
    return when (raw) {
        null, is Boolean, is Int, is Long, is Double, is Float, is String -> raw
        is BigDecimal -> if (raw.signum() == 0) "0" else raw.stripTrailingZeros().toPlainString()
        is Enum<*> -> raw.name
        else -> raw.toString()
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
        @RequestParam(required = false, name = "withCount") withCount: Int?,
        request: HttpServletRequest,
    ): ResponseEntity<Any> {
        val parsed = ListQueryParser.parse(request.queryString, AuthFilterAllowlist.RULES, AuthSortRules, AuthFilterAllowlist.FIELD_NAMES)
        if (parsed.error != null) return ResponseEntity.badRequest().body(parsed.error.body() as Any)
        val listQuery = parsed.query
        if ((listQuery.limit ?: 0L) > 1000L) return ResponseEntity.badRequest().body(mapOf("error" to "limit_too_large", "maxLimit" to 1000L, "message" to "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit.") as Any)
        val effectiveSorts = ListQueryParser.effectiveSort(listQuery.sorts, AuthIdentityFields)
        val keyset: Op<Boolean>? = if (listQuery.after != null) {
            val afterValues = ListMarker.decode(listQuery.after, effectiveSorts, AuthNonNullFields)
                ?: return ResponseEntity.badRequest().body(ListQueryParser.brokenMarker(listQuery.after).body() as Any)
            try { listKeysetWhere(effectiveSorts, afterValues, AuthSortColumns, AuthNonNullFields, ::AuthKeysetOp) }
                catch (_: RuntimeException) { return ResponseEntity.badRequest().body(ListQueryParser.brokenMarker(listQuery.after).body() as Any) }
        } else null
        return transaction {
            val where = listWhere(listQuery, AuthSearchColumns, ::AuthLeafOp)
            val baseQ = if (where != null) AuthTable.selectAll().where { where } else AuthTable.selectAll()
            val total: Long? = if (withCount == 1) baseQ.count() else null
            var q = if (keyset != null) AuthTable.selectAll().where { if (where != null) where and keyset else keyset } else baseQ
            if (effectiveSorts.isNotEmpty()) q = q.orderBy(*listOrderBy(effectiveSorts, AuthSortColumns))
            val effectiveLimit = listQuery.limit?.toInt() ?: 50
            val effectiveOffset = listQuery.offset ?: 0L
            val wantMore = listQuery.withMore
            val wantNext = listQuery.withNext || listQuery.after != null
            val fetchLimit = if (wantMore || wantNext) effectiveLimit + 1 else effectiveLimit
            val rawRows = q.limit(fetchLimit, effectiveOffset).map { rowToAuth(it) }
            val hasMore = (wantMore || wantNext) && rawRows.size > effectiveLimit
            val pageRows = if (hasMore) rawRows.take(effectiveLimit) else rawRows
            val nextMarker = if (wantNext && hasMore && pageRows.isNotEmpty()) ListMarker.encode(effectiveSorts, effectiveSorts.map { AuthKeyValue(pageRows.last(), it.field) }) else null
            ResponseEntity.ok(ListMarker.pageBody(pageRows, total, if (wantMore) hasMore else null, wantNext, nextMarker))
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
        @RequestParam(required = false, name = "withCount") withCount: Int?,
        request: HttpServletRequest,
    ): ResponseEntity<Any> {
        val parsed = ListQueryParser.parse(request.queryString, AuthFilterAllowlist.RULES, AuthSortRules, AuthFilterAllowlist.FIELD_NAMES)
        if (parsed.error != null) return ResponseEntity.badRequest().body(parsed.error.body() as Any)
        val listQuery = parsed.query
        if ((listQuery.limit ?: 0L) > 1000L) return ResponseEntity.badRequest().body(mapOf("error" to "limit_too_large", "maxLimit" to 1000L, "message" to "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit.") as Any)
        val effectiveSorts = ListQueryParser.effectiveSort(listQuery.sorts, AuthIdentityFields)
        val keyset: Op<Boolean>? = if (listQuery.after != null) {
            val afterValues = ListMarker.decode(listQuery.after, effectiveSorts, AuthNonNullFields)
                ?: return ResponseEntity.badRequest().body(ListQueryParser.brokenMarker(listQuery.after).body() as Any)
            try { listKeysetWhere(effectiveSorts, afterValues, AuthSortColumns, AuthNonNullFields, ::AuthKeysetOp) }
                catch (_: RuntimeException) { return ResponseEntity.badRequest().body(ListQueryParser.brokenMarker(listQuery.after).body() as Any) }
        } else null
        return transaction {
            val whereOp = listWhere(listQuery, AuthSearchColumns, ::AuthLeafOp)
            val discOp = with(SqlExpressionBuilder) { AuthTable.type eq AuthType.Bridge }
            val baseWhere = if (whereOp != null) discOp and whereOp else discOp
            val baseQ = AuthTable.selectAll().where { baseWhere }
            val total: Long? = if (withCount == 1) baseQ.count() else null
            var q = if (keyset != null) AuthTable.selectAll().where { baseWhere and keyset } else baseQ
            if (effectiveSorts.isNotEmpty()) q = q.orderBy(*listOrderBy(effectiveSorts, AuthSortColumns))
            val effectiveLimit = listQuery.limit?.toInt() ?: 50
            val effectiveOffset = listQuery.offset ?: 0L
            val wantMore = listQuery.withMore
            val wantNext = listQuery.withNext || listQuery.after != null
            val fetchLimit = if (wantMore || wantNext) effectiveLimit + 1 else effectiveLimit
            val rawRows = q.limit(fetchLimit, effectiveOffset).map { rowToAuth(it) }
            val hasMore = (wantMore || wantNext) && rawRows.size > effectiveLimit
            val pageRows = if (hasMore) rawRows.take(effectiveLimit) else rawRows
            val nextMarker = if (wantNext && hasMore && pageRows.isNotEmpty()) ListMarker.encode(effectiveSorts, effectiveSorts.map { AuthKeyValue(pageRows.last(), it.field) }) else null
            ResponseEntity.ok(ListMarker.pageBody(pageRows, total, if (wantMore) hasMore else null, wantNext, nextMarker))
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
        @RequestParam(required = false, name = "withCount") withCount: Int?,
        request: HttpServletRequest,
    ): ResponseEntity<Any> {
        val parsed = ListQueryParser.parse(request.queryString, AuthFilterAllowlist.RULES, AuthSortRules, AuthFilterAllowlist.FIELD_NAMES)
        if (parsed.error != null) return ResponseEntity.badRequest().body(parsed.error.body() as Any)
        val listQuery = parsed.query
        if ((listQuery.limit ?: 0L) > 1000L) return ResponseEntity.badRequest().body(mapOf("error" to "limit_too_large", "maxLimit" to 1000L, "message" to "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit.") as Any)
        val effectiveSorts = ListQueryParser.effectiveSort(listQuery.sorts, AuthIdentityFields)
        val keyset: Op<Boolean>? = if (listQuery.after != null) {
            val afterValues = ListMarker.decode(listQuery.after, effectiveSorts, AuthNonNullFields)
                ?: return ResponseEntity.badRequest().body(ListQueryParser.brokenMarker(listQuery.after).body() as Any)
            try { listKeysetWhere(effectiveSorts, afterValues, AuthSortColumns, AuthNonNullFields, ::AuthKeysetOp) }
                catch (_: RuntimeException) { return ResponseEntity.badRequest().body(ListQueryParser.brokenMarker(listQuery.after).body() as Any) }
        } else null
        return transaction {
            val whereOp = listWhere(listQuery, AuthSearchColumns, ::AuthLeafOp)
            val discOp = with(SqlExpressionBuilder) { AuthTable.type eq AuthType.Coupon }
            val baseWhere = if (whereOp != null) discOp and whereOp else discOp
            val baseQ = AuthTable.selectAll().where { baseWhere }
            val total: Long? = if (withCount == 1) baseQ.count() else null
            var q = if (keyset != null) AuthTable.selectAll().where { baseWhere and keyset } else baseQ
            if (effectiveSorts.isNotEmpty()) q = q.orderBy(*listOrderBy(effectiveSorts, AuthSortColumns))
            val effectiveLimit = listQuery.limit?.toInt() ?: 50
            val effectiveOffset = listQuery.offset ?: 0L
            val wantMore = listQuery.withMore
            val wantNext = listQuery.withNext || listQuery.after != null
            val fetchLimit = if (wantMore || wantNext) effectiveLimit + 1 else effectiveLimit
            val rawRows = q.limit(fetchLimit, effectiveOffset).map { rowToAuth(it) }
            val hasMore = (wantMore || wantNext) && rawRows.size > effectiveLimit
            val pageRows = if (hasMore) rawRows.take(effectiveLimit) else rawRows
            val nextMarker = if (wantNext && hasMore && pageRows.isNotEmpty()) ListMarker.encode(effectiveSorts, effectiveSorts.map { AuthKeyValue(pageRows.last(), it.field) }) else null
            ResponseEntity.ok(ListMarker.pageBody(pageRows, total, if (wantMore) hasMore else null, wantNext, nextMarker))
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
        @RequestParam(required = false, name = "withCount") withCount: Int?,
        request: HttpServletRequest,
    ): ResponseEntity<Any> {
        val parsed = ListQueryParser.parse(request.queryString, AuthFilterAllowlist.RULES, AuthSortRules, AuthFilterAllowlist.FIELD_NAMES)
        if (parsed.error != null) return ResponseEntity.badRequest().body(parsed.error.body() as Any)
        val listQuery = parsed.query
        if ((listQuery.limit ?: 0L) > 1000L) return ResponseEntity.badRequest().body(mapOf("error" to "limit_too_large", "maxLimit" to 1000L, "message" to "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit.") as Any)
        val effectiveSorts = ListQueryParser.effectiveSort(listQuery.sorts, AuthIdentityFields)
        val keyset: Op<Boolean>? = if (listQuery.after != null) {
            val afterValues = ListMarker.decode(listQuery.after, effectiveSorts, AuthNonNullFields)
                ?: return ResponseEntity.badRequest().body(ListQueryParser.brokenMarker(listQuery.after).body() as Any)
            try { listKeysetWhere(effectiveSorts, afterValues, AuthSortColumns, AuthNonNullFields, ::AuthKeysetOp) }
                catch (_: RuntimeException) { return ResponseEntity.badRequest().body(ListQueryParser.brokenMarker(listQuery.after).body() as Any) }
        } else null
        return transaction {
            val whereOp = listWhere(listQuery, AuthSearchColumns, ::AuthLeafOp)
            val discOp = with(SqlExpressionBuilder) { AuthTable.type eq AuthType.Permit }
            val baseWhere = if (whereOp != null) discOp and whereOp else discOp
            val baseQ = AuthTable.selectAll().where { baseWhere }
            val total: Long? = if (withCount == 1) baseQ.count() else null
            var q = if (keyset != null) AuthTable.selectAll().where { baseWhere and keyset } else baseQ
            if (effectiveSorts.isNotEmpty()) q = q.orderBy(*listOrderBy(effectiveSorts, AuthSortColumns))
            val effectiveLimit = listQuery.limit?.toInt() ?: 50
            val effectiveOffset = listQuery.offset ?: 0L
            val wantMore = listQuery.withMore
            val wantNext = listQuery.withNext || listQuery.after != null
            val fetchLimit = if (wantMore || wantNext) effectiveLimit + 1 else effectiveLimit
            val rawRows = q.limit(fetchLimit, effectiveOffset).map { rowToAuth(it) }
            val hasMore = (wantMore || wantNext) && rawRows.size > effectiveLimit
            val pageRows = if (hasMore) rawRows.take(effectiveLimit) else rawRows
            val nextMarker = if (wantNext && hasMore && pageRows.isNotEmpty()) ListMarker.encode(effectiveSorts, effectiveSorts.map { AuthKeyValue(pageRows.last(), it.field) }) else null
            ResponseEntity.ok(ListMarker.pageBody(pageRows, total, if (wantMore) hasMore else null, wantNext, nextMarker))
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
