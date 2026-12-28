package acme.catalog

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

/** GENERATED — every field Product declares, as named on the wire: a body key outside it is refused. */
private val ProductKnownFields: Set<String> = setOf("id", "name", "price", "rating")

/** GENERATED — the sort allowlist: every scalar field. */
private val ProductSortRules: Map<String, ListSortRule> = mapOf(
    "id" to ListSortRule(),
    "name" to ListSortRule(),
    "price" to ListSortRule(),
    "rating" to ListSortRule(),
)

/** GENERATED — one leaf with its value in the column's own type. */
private data class ProductFilterPredicate(val field: String, val op: String, val value: Any?)

/** GENERATED — one parsed filter leaf as an Exposed {@code Op<Boolean>} against ProductTable. */
@Suppress("UNCHECKED_CAST")
private fun ProductLeafOp(leaf: FilterLeaf): Op<Boolean> {
    val value: Any = if (leaf.op == "isNull") leaf.value else when (leaf.field) {
        "id" -> leaf.operand { (it as Number).toLong() }
        "price" -> leaf.operand { BigDecimal(it as String) }
        "rating" -> leaf.operand { (it as Number).toFloat() }
        else -> leaf.value
    }
    val p = ProductFilterPredicate(leaf.field, leaf.op, value)
    return with(SqlExpressionBuilder) {
        when (p.field) {
            "id" -> when (p.op) {
                "eq" -> ProductTable.id eq (p.value as Long)
                "ne" -> ProductTable.id neq (p.value as Long)
                "gt" -> ProductTable.id greater (p.value as Long)
                "gte" -> ProductTable.id greaterEq (p.value as Long)
                "lt" -> ProductTable.id less (p.value as Long)
                "lte" -> ProductTable.id lessEq (p.value as Long)
                "in" -> ProductTable.id inList (p.value as List<Long>)
                "isNull" -> if (p.value as Boolean) ProductTable.id.isNull() else ProductTable.id.isNotNull()
                else -> throw IllegalStateException("unsupported op for id: " + p.op)
            }
            "name" -> when (p.op) {
                "eq" -> ProductTable.name eq (p.value as String)
                "ne" -> ProductTable.name neq (p.value as String)
                "in" -> ProductTable.name inList (p.value as List<String>)
                "like" -> listLike(ProductTable.name, p.value as String)
                "isNull" -> if (p.value as Boolean) ProductTable.name.isNull() else ProductTable.name.isNotNull()
                else -> throw IllegalStateException("unsupported op for name: " + p.op)
            }
            "price" -> when (p.op) {
                "eq" -> ProductTable.price eq (p.value as BigDecimal)
                "ne" -> ProductTable.price neq (p.value as BigDecimal)
                "gt" -> ProductTable.price greater (p.value as BigDecimal)
                "gte" -> ProductTable.price greaterEq (p.value as BigDecimal)
                "lt" -> ProductTable.price less (p.value as BigDecimal)
                "lte" -> ProductTable.price lessEq (p.value as BigDecimal)
                "in" -> ProductTable.price inList (p.value as List<BigDecimal>)
                "isNull" -> if (p.value as Boolean) ProductTable.price.isNull() else ProductTable.price.isNotNull()
                else -> throw IllegalStateException("unsupported op for price: " + p.op)
            }
            "rating" -> when (p.op) {
                "eq" -> ProductTable.rating eq (p.value as Float)
                "ne" -> ProductTable.rating neq (p.value as Float)
                "gt" -> ProductTable.rating greater (p.value as Float)
                "gte" -> ProductTable.rating greaterEq (p.value as Float)
                "lt" -> ProductTable.rating less (p.value as Float)
                "lte" -> ProductTable.rating lessEq (p.value as Float)
                "in" -> ProductTable.rating inList (p.value as List<Float>)
                "isNull" -> if (p.value as Boolean) ProductTable.rating.isNull() else ProductTable.rating.isNotNull()
                else -> throw IllegalStateException("unsupported op for rating: " + p.op)
            }
            else -> throw IllegalStateException("Product: filter field has no column (generator drift): " + p.field)
        }
    }
}

/** GENERATED — the text columns `?search=` reads. */
private val ProductSearchColumns: Map<String, Column<*>> = mapOf("name" to ProductTable.name)

private val ProductSortColumns: Map<String, Column<*>> = mapOf(
    "id" to ProductTable.id,
    "name" to ProductTable.name,
    "price" to ProductTable.price,
    "rating" to ProductTable.rating,
)
private val ProductIdentityFields: List<String> = listOf("id")
private val ProductNonNullFields: Set<String> = setOf("id", "name")

private fun ProductKeysetOp(field: String, op: String, value: Any): Op<Boolean> {
    return with(SqlExpressionBuilder) {
        when (field) {
            "id" -> {
                val v = when (value) { is Long -> value; is Int -> value.toLong(); else -> throw IllegalArgumentException("not long") }
                when (op) { "eq" -> ProductTable.id eq v; "gt" -> ProductTable.id greater v; "gte" -> ProductTable.id greaterEq v; "lt" -> ProductTable.id less v; "lte" -> ProductTable.id lessEq v; else -> error(op) }
            }
            "name" -> {
                val v = value as String
                when (op) { "eq" -> ProductTable.name eq v; "gt" -> ProductTable.name greater v; "gte" -> ProductTable.name greaterEq v; "lt" -> ProductTable.name less v; "lte" -> ProductTable.name lessEq v; else -> error(op) }
            }
            "price" -> {
                val v = BigDecimal(value.toString())
                when (op) { "eq" -> ProductTable.price eq v; "gt" -> ProductTable.price greater v; "gte" -> ProductTable.price greaterEq v; "lt" -> ProductTable.price less v; "lte" -> ProductTable.price lessEq v; else -> error(op) }
            }
            "rating" -> {
                val v = (value as Number).toFloat()
                when (op) { "eq" -> ProductTable.rating eq v; "gt" -> ProductTable.rating greater v; "gte" -> ProductTable.rating greaterEq v; "lt" -> ProductTable.rating less v; "lte" -> ProductTable.rating lessEq v; else -> error(op) }
            }
            else -> throw IllegalArgumentException("Product: unknown sort key: " + field)
        }
    }
}

private fun ProductKeyValue(row: Product, field: String): Any? {
    val raw: Any? = when (field) {
        "id" -> row.id
        "name" -> row.name
        "price" -> row.price
        "rating" -> row.rating
        else -> error("Product: key field not mapped: " + field)
    }
    return when (raw) {
        null, is Boolean, is Int, is Long, is Double, is Float, is String -> raw
        is BigDecimal -> if (raw.signum() == 0) "0" else raw.stripTrailingZeros().toPlainString()
        else -> raw.toString()
    }
}

/** GENERATED — map an Exposed ResultRow to the Product data class. */
private fun rowToProduct(row: ResultRow): Product = Product(
    id = row[ProductTable.id],
    name = row[ProductTable.name],
    price = row[ProductTable.price],
    rating = row[ProductTable.rating],
)

/**
 * GENERATED — REST controller for Product entity. Implements the cross-port API contract.
 *
 * Auth: these endpoints are unauthenticated. In your Spring Security config, require
 * authentication for `/api/products` and every path under it (`requestMatchers` + `authenticated()`).
 * A row-ownership rule ("only the owner may read this row") can't be expressed in path
 * config — declare an owner-scoped `operation.query` or `operation.command` with
 * `@permission` (served by `service` and `service-routes`) whose body filters by `ctx.actor`.
 * Component scan mounts this controller even if nothing wires it. Exclude the entity in
 * this generator's pom `<filters>` (e.g. `<filter>!pkg::Entity</filter>`), regenerate,
 * and delete this file if it is still on disk.
 */
@RestController
@RequestMapping("/api/products")
class ProductController(private val objectMapper: ObjectMapper, private val validator: Validator) {
    @GetMapping
    fun list(
        @RequestParam(required = false, name = "withCount") withCount: Int?,
        request: HttpServletRequest,
    ): ResponseEntity<Any> {
        val parsed = ListQueryParser.parse(request.queryString, ProductFilterAllowlist.RULES, ProductSortRules, ProductFilterAllowlist.FIELD_NAMES)
        if (parsed.error != null) return ResponseEntity.badRequest().body(parsed.error.body() as Any)
        val listQuery = parsed.query
        if ((listQuery.limit ?: 0L) > 1000L) return ResponseEntity.badRequest().body(mapOf("error" to "limit_too_large", "maxLimit" to 1000L, "message" to "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit.") as Any)
        val effectiveSorts = ListQueryParser.effectiveSort(listQuery.sorts, ProductIdentityFields)
        val keyset: Op<Boolean>? = if (listQuery.after != null) {
            val afterValues = ListMarker.decode(listQuery.after, effectiveSorts, ProductNonNullFields)
                ?: return ResponseEntity.badRequest().body(ListQueryParser.brokenMarker(listQuery.after).body() as Any)
            try { listKeysetWhere(effectiveSorts, afterValues, ProductSortColumns, ProductNonNullFields, ::ProductKeysetOp) }
                catch (_: RuntimeException) { return ResponseEntity.badRequest().body(ListQueryParser.brokenMarker(listQuery.after).body() as Any) }
        } else null
        return transaction {
            val where = listWhere(listQuery, ProductSearchColumns, ::ProductLeafOp)
            val baseQ = if (where != null) ProductTable.selectAll().where { where } else ProductTable.selectAll()
            val total: Long? = if (withCount == 1) baseQ.count() else null
            var q = if (keyset != null) ProductTable.selectAll().where { if (where != null) where and keyset else keyset } else baseQ
            if (effectiveSorts.isNotEmpty()) q = q.orderBy(*listOrderBy(effectiveSorts, ProductSortColumns))
            val effectiveLimit = listQuery.limit?.toInt() ?: 50
            val effectiveOffset = listQuery.offset ?: 0L
            val wantMore = listQuery.withMore
            val wantNext = listQuery.withNext || listQuery.after != null
            val fetchLimit = if (wantMore || wantNext) effectiveLimit + 1 else effectiveLimit
            val rawRows = q.limit(fetchLimit, effectiveOffset).map { rowToProduct(it) }
            val hasMore = (wantMore || wantNext) && rawRows.size > effectiveLimit
            val pageRows = if (hasMore) rawRows.take(effectiveLimit) else rawRows
            val nextMarker = if (wantNext && hasMore && pageRows.isNotEmpty()) ListMarker.encode(effectiveSorts, effectiveSorts.map { ProductKeyValue(pageRows.last(), it.field) }) else null
            ResponseEntity.ok(ListMarker.pageBody(pageRows, total, if (wantMore) hasMore else null, wantNext, nextMarker))
        }
    }

    @GetMapping("/{id}")
    fun get(@PathVariable id: Long): ResponseEntity<Any> = transaction {
        val row = ProductTable.selectAll().where { ProductTable.id eq id }.singleOrNull()
            ?: return@transaction ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf("error" to "not_found") as Any)
        ResponseEntity.ok(rowToProduct(row) as Any)
    }

    @PostMapping
    fun create(@RequestBody body: JsonNode): ResponseEntity<Any> {
        val issues = MetaValidationIssues.Collector()
        if (!body.isObject) return ResponseEntity.badRequest().body(issues.add("invalid_type", emptyList(), "request body must be a JSON object").body() as Any)
        val unknownKeys = MetaUnknownBodyKeys.refusal(body, ProductKnownFields)
        if (unknownKeys != null) return ResponseEntity.badRequest().body(unknownKeys as Any)
        val dto: Product = try {
            objectMapper.treeToValue(body, Product::class.java)
        } catch (e: Exception) {
            if (!body.has("name") || body.get("name").isNull) issues.add("invalid_type", listOf("name"), "field 'name' is required")
            if (body.has("name") && !body.get("name").isNull) {
                val vName: kotlin.String? = issues.bind<kotlin.String>("name") { objectMapper.treeToValue(body.get("name"), object : TypeReference<kotlin.String>() {}) }
                if (vName != null) issues.addAt(validator.validateValue(Product::class.java, "name", vName), "name")
            }
            if (body.has("price") && !body.get("price").isNull) {
                val vPrice: java.math.BigDecimal? = issues.bind<java.math.BigDecimal>("price") { MetaDecimalWire.fromNode(body.get("price")) }
                if (vPrice != null) issues.addAt(validator.validateValue(Product::class.java, "price", vPrice), "price")
                if (!MetaDecimalWire.fits(vPrice, 10, 2)) issues.add("too_big", listOf("price"), "decimal does not fit the declared precision and scale")
            }
            if (body.has("rating") && !body.get("rating").isNull) {
                val vRating: kotlin.Float? = issues.bind<kotlin.Float>("rating") { objectMapper.treeToValue(body.get("rating"), object : TypeReference<kotlin.Float>() {}) }
                if (vRating != null) issues.addAt(validator.validateValue(Product::class.java, "rating", vRating), "rating")
            }
            issues.addFailure(e)
            return ResponseEntity.badRequest().body(issues.body() as Any)
        }
        issues.addViolations(validator.validate(dto))
        if (!MetaDecimalWire.fits(dto.price, 10, 2)) issues.add("too_big", listOf("price"), "decimal does not fit the declared precision and scale")
        if (!issues.isEmpty()) return ResponseEntity.badRequest().body(issues.body() as Any)
        return transaction {
            val values: ProductTable.(InsertStatement<Number>) -> Unit = {
                it[ProductTable.name] = dto.name
                it[ProductTable.price] = dto.price
                it[ProductTable.rating] = dto.rating
            }
            // PostgreSQL and SQLite answer the stored row from the INSERT itself; other stores (e.g. MySQL, H2, MariaDB on Exposed 0.x) read it back.
            val saved = if (currentDialect is PostgreSQLDialect || currentDialect is SQLiteDialect) {
                ProductTable.insertReturning(body = values).single()
            } else {
                val newId = ProductTable.insert(values)[ProductTable.id]
                ProductTable.selectAll().where { ProductTable.id eq newId }.single()
            }
            ResponseEntity.status(HttpStatus.CREATED).body(rowToProduct(saved) as Any)
        }
    }

    @RequestMapping(value = ["/{id}"], method = [RequestMethod.PATCH, RequestMethod.PUT])
    fun update(@PathVariable id: Long, @RequestBody body: JsonNode): ResponseEntity<Any> {
        val issues = MetaValidationIssues.Collector()
        if (!body.isObject) return ResponseEntity.badRequest().body(issues.add("invalid_type", emptyList(), "request body must be a JSON object").body() as Any)
        val unknownKeys = MetaUnknownBodyKeys.refusal(body, ProductKnownFields)
        if (unknownKeys != null) return ResponseEntity.badRequest().body(unknownKeys as Any)
        if (body.has("name") && body.get("name").isNull) issues.add("invalid_type", listOf("name"), "field 'name' cannot be null")
        val hasName = body.has("name")
        val nullName = hasName && body.get("name").isNull
        val vName: kotlin.String? = if (hasName && !nullName) issues.bind<kotlin.String>("name") { objectMapper.treeToValue(body.get("name"), object : TypeReference<kotlin.String>() {}) } else null
        if (vName != null) issues.addAt(validator.validateValue(Product::class.java, "name", vName), "name")
        val hasPrice = body.has("price")
        val nullPrice = hasPrice && body.get("price").isNull
        val vPrice: java.math.BigDecimal? = if (hasPrice && !nullPrice) issues.bind<java.math.BigDecimal>("price") { MetaDecimalWire.fromNode(body.get("price")) } else null
        if (vPrice != null) issues.addAt(validator.validateValue(Product::class.java, "price", vPrice), "price")
        if (!MetaDecimalWire.fits(vPrice, 10, 2)) issues.add("too_big", listOf("price"), "decimal does not fit the declared precision and scale")
        val hasRating = body.has("rating")
        val nullRating = hasRating && body.get("rating").isNull
        val vRating: kotlin.Float? = if (hasRating && !nullRating) issues.bind<kotlin.Float>("rating") { objectMapper.treeToValue(body.get("rating"), object : TypeReference<kotlin.Float>() {}) } else null
        if (vRating != null) issues.addAt(validator.validateValue(Product::class.java, "rating", vRating), "rating")
        if (!issues.isEmpty()) return ResponseEntity.badRequest().body(issues.body() as Any)
        return transaction {
            if (listOf("name", "price", "rating").any { body.has(it) }) {
                ProductTable.update({ ProductTable.id eq id }) {
                    if (hasName) it[ProductTable.name] = vName!!
                    if (hasPrice) { if (nullPrice) it[ProductTable.price] = null else it[ProductTable.price] = vPrice }
                    if (hasRating) { if (nullRating) it[ProductTable.rating] = null else it[ProductTable.rating] = vRating }
                }
            }
            val row = ProductTable.selectAll().where { ProductTable.id eq id }.singleOrNull()
            if (row == null) ResponseEntity.status(HttpStatus.NOT_FOUND).body(mapOf("error" to "not_found") as Any)
            else ResponseEntity.ok(rowToProduct(row) as Any)
        }
    }

    @DeleteMapping("/{id}")
    fun delete(@PathVariable id: Long): ResponseEntity<Any> = transaction {
        val deleted = ProductTable.deleteWhere { with(SqlExpressionBuilder) { ProductTable.id eq id } }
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
