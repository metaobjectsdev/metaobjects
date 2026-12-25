package com.metaobjects.integration.kotlin.api

import com.fasterxml.jackson.databind.ObjectMapper
import com.metaobjects.integration.kotlin.PostgresContainer
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import org.jetbrains.exposed.sql.Column
import org.jetbrains.exposed.sql.Database
import org.jetbrains.exposed.sql.Op
import org.jetbrains.exposed.sql.ResultRow
import org.jetbrains.exposed.sql.SchemaUtils
import org.jetbrains.exposed.sql.SortOrder
import org.jetbrains.exposed.sql.SqlExpressionBuilder
import org.jetbrains.exposed.sql.Table
import org.jetbrains.exposed.sql.and
import org.jetbrains.exposed.sql.deleteWhere
import org.jetbrains.exposed.sql.insert
import org.jetbrains.exposed.sql.javatime.timestamp
import org.jetbrains.exposed.sql.selectAll
import org.jetbrains.exposed.sql.transactions.transaction
import org.jetbrains.exposed.sql.update
import java.net.InetSocketAddress
import java.sql.DriverManager
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/**
 * Minimal reference Kotlin/Exposed HTTP server implementing the cross-port
 * REST API contract for the `Author` entity from the api-contract-conformance
 * corpus.
 *
 * Why hand-rolled (vs the `KotlinSpringControllerGenerator` output): the
 * generator's output is a Spring `@RestController` requiring a Spring Boot
 * context — pulling all of Spring Boot in here for a 10-route contract test
 * is disproportionate. The handler logic and wire shape mirror the generator
 * output byte-for-byte; the corpus is the contract both must satisfy.
 *
 * Schema is created via Exposed `SchemaUtils.create`; seed/truncate go through
 * direct JDBC because they include `RESTART IDENTITY` which Exposed doesn't
 * expose cleanly.
 */
class AuthorApiServer(private val pg: PostgresContainer) : AutoCloseable {

    private val db: Database = Database.connect(pg.jdbcUrl, user = pg.username, password = pg.password)
    private val mapper = ObjectMapper()
    private val httpServer: HttpServer = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    val baseUrl: String

    init {
        transaction(db) { SchemaUtils.create(AuthorTable) }

        httpServer.createContext("/api/authors") { exchange -> handle(exchange) }
        httpServer.executor = null
        httpServer.start()
        baseUrl = "http://127.0.0.1:${httpServer.address.port}"
    }

    override fun close() {
        httpServer.stop(0)
    }

    /** TRUNCATE + RESTART IDENTITY — used by the `list-empty` scenario. */
    fun truncate() {
        DriverManager.getConnection(pg.jdbcUrl, pg.username, pg.password).use { c ->
            c.createStatement().use { it.execute("""TRUNCATE TABLE "authors" RESTART IDENTITY""") }
        }
    }

    /**
     * Apply the seed file's `rows[]`. Inserts each row with an explicit id, then
     * bumps the bigserial sequence so the next implicit-id insert lands at
     * `max(id) + 1` — matters for `create-201` to land at a deterministic id.
     */
    fun applySeed(rows: List<Map<String, Any?>>) {
        truncate()
        transaction(db) {
            for (r in rows) {
                AuthorTable.insert {
                    it[id] = (r["id"] as Number).toLong()
                    it[name] = r["name"] as String
                    it[bio] = r["bio"] as String?
                    it[createdAt] = parseTimestamp(r["createdAt"] as String)
                    // FR-037 R1: seed the writeOnce column so a later PATCH is observed to
                    // leave it alone.
                    it[issuedCurrency] = r["issuedCurrency"] as String?
                    // #203/ADR-0045: write the seed's @autoSet values VERBATIM (the old sentinel) —
                    // NOT stamped — so a later PATCH bumping autoUpdatedAt makes the two diverge.
                    it[autoCreatedAt] = parseTimestamp(r["autoCreatedAt"] as String)
                    it[autoUpdatedAt] = parseTimestamp(r["autoUpdatedAt"] as String)
                }
            }
        }
        DriverManager.getConnection(pg.jdbcUrl, pg.username, pg.password).use { c ->
            c.createStatement().use {
                it.execute("SELECT setval(pg_get_serial_sequence('authors', 'id'), COALESCE((SELECT MAX(id) FROM authors), 1))")
            }
        }
    }

    // -----------------------------------------------------------------------
    // HTTP handler
    // -----------------------------------------------------------------------

    private fun handle(exchange: HttpExchange) {
        try {
            doHandle(exchange)
        } catch (e: Exception) {
            sendJson(exchange, 500, mapOf("error" to "internal", "message" to (e.message ?: e.toString())))
        } finally {
            exchange.close()
        }
    }

    private fun doHandle(exchange: HttpExchange) {
        val method = exchange.requestMethod.uppercase()
        val rawPath = exchange.requestURI.rawPath ?: ""
        val rawQuery = exchange.requestURI.rawQuery ?: ""
        val qs = parseQs(rawQuery)
        val idSegment = rawPath.removePrefix("/api/authors").trim('/').ifEmpty { null }

        when {
            method == "GET" && idSegment == null -> listAuthors(exchange, qs, rawQuery)
            method == "GET" && idSegment != null -> getAuthor(exchange, idSegment)
            method == "POST" && idSegment == null -> createAuthor(exchange)
            (method == "PATCH" || method == "PUT") && idSegment != null -> updateAuthor(exchange, idSegment)
            method == "DELETE" && idSegment != null -> deleteAuthor(exchange, idSegment)
            else -> sendJson(exchange, 404, mapOf("error" to "not_found"))
        }
    }

    private fun listAuthors(exchange: HttpExchange, qs: Map<String, String>, rawQuery: String) {
        val sort = parseSort(qs["sort"])
        if (sort is InvalidSort) {
            sendJson(exchange, 400, mapOf("error" to "invalid_sort", "field" to sort.field))
            return
        }
        // FR-009 filter operators — parse the bracketed-qs grammar from the raw
        // query string (must use the raw query, not the qs map, because the qs map
        // is URL-decoded but its keys aren't structured). Short-circuit on the
        // cross-port 400 envelope on invalid_filter_*.
        val filter = parseFilter(rawQuery)
        if (filter.error != null) {
            sendJson(exchange, 400, mapOf("error" to filter.error, "field" to filter.field))
            return
        }
        val limit = qs["limit"]?.toIntOrNull()
        if (limit != null && limit > 1000) {
            sendJson(exchange, 400, mapOf("error" to "limit_too_large", "maxLimit" to 1000,
                "message" to "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit."))
            return
        }
        val offset = qs["offset"]?.toLongOrNull() ?: 0L
        val withCount = qs["withCount"] == "1" || qs["withCount"] == "true"

        val whereOp: Op<Boolean>? = authorWhereOp(filter.predicates)
        val rows = transaction(db) {
            var q = if (whereOp != null) AuthorTable.selectAll().where { whereOp } else AuthorTable.selectAll()
            val activeSort = (sort as? ValidSort)
                // Default sort: id ascending — pagination stability across ports.
                ?: ValidSort("id", SortOrder.ASC)
            val col = AuthorTable.columns.first { it.name == activeSort.field }
            q = q.orderBy(col to activeSort.dir)
            if (limit != null) q = q.limit(limit, offset)
            q.map { rowToMap(it) }
        }

        if (withCount) {
            val total = transaction(db) {
                if (whereOp != null) AuthorTable.selectAll().where { whereOp }.count()
                else AuthorTable.selectAll().count()
            }
            sendJson(exchange, 200, mapOf("rows" to rows, "total" to total))
        } else {
            sendJson(exchange, 200, rows)
        }
    }

    private fun getAuthor(exchange: HttpExchange, idStr: String) {
        val id = idStr.toLongOrNull()
            ?: return sendJson(exchange, 400, mapOf("error" to "invalid_id"))
        val row = transaction(db) {
            AuthorTable.selectAll().where { AuthorTable.id eq id }.singleOrNull()?.let(::rowToMap)
        }
        if (row == null) sendJson(exchange, 404, mapOf("error" to "not_found"))
        else sendJson(exchange, 200, row)
    }

    private fun createAuthor(exchange: HttpExchange) {
        @Suppress("UNCHECKED_CAST")
        val body = readJsonBody(exchange) as? Map<String, Any?>
            ?: return sendJson(exchange, 400, validationBody(listOf(issue("invalid_type", "request body must be a JSON object"))))
        if (refuseUnknownKeys(exchange, body)) return
        // FR-036: enforce @maxLength (name 100 / bio 1000) at the wire boundary — a too-long
        // present value is a 400 {error:"validation"} BEFORE the insert (mirrors the generated
        // controller's validator.validate on POST).
        // A @required field (name, createdAt) missing or null is an invalid_type issue; every issue is listed.
        val createIssues = lengthIssues(body)
        for (f in listOf("name", "createdAt")) {
            if (body[f] == null) createIssues.add(issue("invalid_type", "required", f))
        }
        if (createIssues.isNotEmpty()) return sendJson(exchange, 400, validationBody(createIssues))
        // #203/ADR-0045: @autoSet columns are server-owned — stamp BOTH onCreate + onUpdate from ONE
        // now() (a fresh row's autoUpdatedAt == autoCreatedAt exactly) and IGNORE any caller value.
        val now = Instant.now()
        val newId = transaction(db) {
            AuthorTable.insert {
                it[name] = body["name"] as String
                it[bio] = body["bio"] as String?
                it[createdAt] = parseTimestamp(body["createdAt"] as String)
                // FR-037 R1: writeOnce IS bound on create — settable exactly once.
                it[issuedCurrency] = body["issuedCurrency"] as String?
                it[autoCreatedAt] = now
                it[autoUpdatedAt] = now
            }[AuthorTable.id]
        }
        val row = transaction(db) {
            AuthorTable.selectAll().where { AuthorTable.id eq newId }.single().let(::rowToMap)
        }
        sendJson(exchange, 201, row)
    }

    private fun updateAuthor(exchange: HttpExchange, idStr: String) {
        val id = idStr.toLongOrNull()
            ?: return sendJson(exchange, 400, mapOf("error" to "invalid_id"))
        @Suppress("UNCHECKED_CAST")
        val body = readJsonBody(exchange) as? Map<String, Any?>
            ?: return sendJson(exchange, 400, validationBody(listOf(issue("invalid_type", "request body must be a JSON object"))))
        if (refuseUnknownKeys(exchange, body)) return
        // FR-035 PATCH-2: an explicit null on a @required field (name / createdAt, per
        // meta.json) is a 400 — a present null on the nullable bio clears it, and an
        // omitted required field is untouched (never a 400).
        val patchIssues = lengthIssues(body)
        for (f in listOf("name", "createdAt")) {
            if (body.containsKey(f) && body[f] == null) patchIssues.add(issue("invalid_type", "cannot be null", f))
        }
        // FR-036: validate PRESENT, non-null values against @maxLength (same rule as create) — a
        // too-long present value is a 400 BEFORE the write, leaving the stored row untouched.
        if (patchIssues.isNotEmpty()) return sendJson(exchange, 400, validationBody(patchIssues))
        val updated = transaction(db) {
            AuthorTable.update({ AuthorTable.id eq id }) {
                (body["name"] as? String)?.let { v -> it[name] = v }
                if (body.containsKey("bio")) it[bio] = body["bio"] as String?
                (body["createdAt"] as? String)?.let { v -> it[createdAt] = parseTimestamp(v) }
                // FR-037 R1: issuedCurrency is @mutability "writeOnce" — DELIBERATELY absent
                // from this update block. A presented value is STRIPPED (it never reaches the
                // UPDATE), not rejected, matching every other excluded key on this path. Do NOT
                // add a line for it: that would leave the mode unenforced. The omission also
                // covers the FR-035 present-null arm, since clearing a column is a write.
                // #203/ADR-0045: bump the onUpdate @autoSet column on EVERY write (even an empty
                // body) and NEVER rewrite the onCreate column — so autoCreatedAt (old sentinel) and
                // autoUpdatedAt (now()) diverge after a PATCH.
                it[autoUpdatedAt] = Instant.now()
            }
        }
        if (updated == 0) {
            sendJson(exchange, 404, mapOf("error" to "not_found"))
            return
        }
        val row = transaction(db) {
            AuthorTable.selectAll().where { AuthorTable.id eq id }.single().let(::rowToMap)
        }
        sendJson(exchange, 200, row)
    }

    private fun deleteAuthor(exchange: HttpExchange, idStr: String) {
        val id = idStr.toLongOrNull()
            ?: return sendJson(exchange, 400, mapOf("error" to "invalid_id"))
        val deleted = transaction(db) {
            // deleteWhere's lambda receives (Table, ISqlExpressionBuilder) — use the
            // builder receiver explicitly to resolve `eq` past the table-side ambiguity.
            AuthorTable.deleteWhere { with(SqlExpressionBuilder) { AuthorTable.id eq id } }
        }
        if (deleted == 0) sendJson(exchange, 404, mapOf("error" to "not_found"))
        else sendNoContent(exchange)
    }

    // -----------------------------------------------------------------------
    // Helpers
    // -----------------------------------------------------------------------

    /**
     * FR-036: true iff a PRESENT string value exceeds its `@maxLength` (name 100 / bio 1000).
     * Only present, non-null strings are checked — absent fields and nulls are handled by the
     * per-verb guards. Mirrors the generated controller's field constraints over HTTP.
     */
    /** Answers 400 unknown_fields (keys in code-point order) when [body] carries a key Author does not declare. */
    private fun refuseUnknownKeys(exchange: HttpExchange, body: Map<String, Any?>): Boolean {
        val unknown = body.keys.filter { it !in DECLARED_KEYS }.sortedWith { x, y -> compareCodePoints(x, y) }
        if (unknown.isEmpty()) return false
        sendJson(exchange, 400, linkedMapOf("error" to "unknown_fields", "fields" to unknown))
        return true
    }

    private fun compareCodePoints(a: String, b: String): Int {
        var i = 0
        var j = 0
        while (i < a.length && j < b.length) {
            val ca = a.codePointAt(i)
            val cb = b.codePointAt(j)
            if (ca != cb) return ca.compareTo(cb)
            i += Character.charCount(ca)
            j += Character.charCount(cb)
        }
        return (a.length - i).compareTo(b.length - j)
    }

    private fun lengthIssues(body: Map<String, Any?>): MutableList<Map<String, Any>> {
        val out = ArrayList<Map<String, Any>>()
        (body["name"] as? String)?.let { if (it.length > 100) out.add(issue("too_big", "too long", "name")) }
        (body["bio"] as? String)?.let { if (it.length > 1000) out.add(issue("too_big", "too long", "bio")) }
        return out
    }

    /** One validation issue: `{code, path, message}`; `path` is the field, empty when none is given. */
    private fun issue(code: String, message: String, vararg path: String): Map<String, Any> =
        linkedMapOf("code" to code, "path" to path.toList(), "message" to message)

    private fun validationBody(issues: List<Map<String, Any>>): Map<String, Any> =
        linkedMapOf("error" to "validation", "issues" to issues)

    private fun rowToMap(row: ResultRow): Map<String, Any?> {
        val ts = row[AuthorTable.createdAt]
        return linkedMapOf(
            "id" to row[AuthorTable.id],
            "name" to row[AuthorTable.name],
            "bio" to row[AuthorTable.bio],
            // ADR-0036 Wave 2: createdAt is an absolute instant — normalize to the UTC wire
            // form yyyy-MM-ddTHH:mm:ssZ.
            "createdAt" to formatInstant(ts),
            // FR-037 R1: the writeOnce column is part of the response shape so the
            // writeonce-patch-stripped scenario can assert it survives a PATCH.
            "issuedCurrency" to row[AuthorTable.issuedCurrency],
            // #203/ADR-0045: the @autoSet columns are part of the response shape (same instant
            // wire form as createdAt) so the fieldsNotEqual gate can compare them field-vs-field.
            "autoCreatedAt" to formatInstant(row[AuthorTable.autoCreatedAt]),
            "autoUpdatedAt" to formatInstant(row[AuthorTable.autoUpdatedAt]),
        )
    }

    private fun readJsonBody(exchange: HttpExchange): Any? {
        val bytes = exchange.requestBody.readAllBytes()
        if (bytes.isEmpty()) return null
        return mapper.readValue(bytes, Any::class.java)
    }

    private fun sendJson(exchange: HttpExchange, status: Int, body: Any?) {
        val bytes = mapper.writeValueAsBytes(body)
        exchange.responseHeaders.set("Content-Type", "application/json")
        exchange.sendResponseHeaders(status, bytes.size.toLong())
        exchange.responseBody.use { it.write(bytes) }
    }

    private fun sendNoContent(exchange: HttpExchange) {
        exchange.sendResponseHeaders(204, -1)
        exchange.responseBody.close()
    }

    /** Crude application/x-www-form-urlencoded query-string parser (single value per key). */
    private fun parseQs(raw: String): Map<String, String> {
        if (raw.isEmpty()) return emptyMap()
        return raw.split('&')
            .filter { it.isNotEmpty() }
            .associate { pair ->
                val eq = pair.indexOf('=')
                if (eq < 0) pair to "" else {
                    val k = java.net.URLDecoder.decode(pair.substring(0, eq), Charsets.UTF_8)
                    val v = java.net.URLDecoder.decode(pair.substring(eq + 1), Charsets.UTF_8)
                    k to v
                }
            }
    }

    private fun parseSort(raw: String?): Any? {
        if (raw.isNullOrEmpty()) return null
        val parts = raw.split(":", limit = 2)
        val field = parts.getOrNull(0) ?: return InvalidSort("")
        if (field !in SORT_ALLOWLIST) return InvalidSort(field)
        // No `:dir` supplied -> the named field's declared @sortableDefaultOrder, and
        // "asc" when it declares none. The explicit branch is untouched, so a
        // caller-supplied order always beats the declaration.
        val dir = when ((parts.getOrNull(1)
            ?: SORT_DEFAULT_ORDER[field] ?: "asc").lowercase()) {
            "asc" -> SortOrder.ASC
            "desc" -> SortOrder.DESC
            else -> return InvalidSort(field)
        }
        return ValidSort(field, dir)
    }

    private fun parseTimestamp(s: String): Instant {
        // Corpus values are offset-less wall-clock (yyyy-MM-ddTHH:mm:ss); per the instant
        // wire contract an offset-less value is interpreted as UTC (append Z).
        val withZone = if (s.endsWith("Z") || s.contains("+")) s else s + "Z"
        return Instant.parse(withZone)
    }

    private fun formatInstant(instant: Instant): String =
        TIMESTAMP_FMT.format(instant.atOffset(ZoneOffset.UTC)) + "Z"

    /** Rejected sort spec — carries the field so the 400 envelope can name it. */
    private data class InvalidSort(val field: String)
    private data class ValidSort(val field: String, val dir: SortOrder)

    // -----------------------------------------------------------------------
    // FR-009 filter pipeline
    //
    // Mirrors the Java reference (`server/java/integration-tests/.../AuthorApiServer.java`)
    // — hand-rolled here for the same reason as the rest of this file: the
    // KotlinSpringControllerGenerator's output requires a Spring Boot context to
    // execute, but its filter wiring (FILTER_ALLOWLIST + parseAuthorFilter +
    // AuthorWhereOp) is line-equivalent to what is hand-built below.
    // -----------------------------------------------------------------------

    /** A single parsed + validated predicate (field, op, coerced value). */
    private data class FilterPredicate(val field: String, val op: String, val value: Any?)

    /** Outcome of [parseFilter]: predicates or one of the cross-port error envelope keys. */
    private data class FilterResult(val predicates: List<FilterPredicate>, val error: String?, val field: String? = null)

    /**
     * Parse the bracketed-qs filter grammar `filter[<field>][<op>]=<value>` (with
     * the `filter[<field>]=<value>` sugar form for `eq`) from a raw URL query
     * string. Validates each entry against [FILTER_ALLOWLIST] and coerces the
     * value to the field's substrate type. Returns the first error envelope on
     * any failure (unknown field / disallowed op / invalid value coercion).
     */
    private fun parseFilter(rawQuery: String): FilterResult {
        if (rawQuery.isEmpty()) return FilterResult(emptyList(), null)
        val out = mutableListOf<FilterPredicate>()
        for (pair in rawQuery.split('&')) {
            if (pair.isEmpty()) continue
            val eq = pair.indexOf('=')
            val rawKey = if (eq < 0) pair else pair.substring(0, eq)
            val rawValue = if (eq < 0) "" else pair.substring(eq + 1)
            val key = java.net.URLDecoder.decode(rawKey, Charsets.UTF_8)
            val value = java.net.URLDecoder.decode(rawValue, Charsets.UTF_8)
            if (!key.startsWith("filter[")) continue

            val firstClose = key.indexOf(']', 7)
            if (firstClose < 0) continue
            val field = key.substring(7, firstClose)
            val rest = firstClose + 1
            val op: String = when {
                rest >= key.length -> "eq"
                key[rest] == '[' -> {
                    val secondClose = key.indexOf(']', rest + 1)
                    if (secondClose < 0) continue
                    key.substring(rest + 1, secondClose)
                }
                else -> continue
            }
            val rule = FILTER_ALLOWLIST[field] ?: return FilterResult(emptyList(), "invalid_filter_field", field)
            if (op !in rule.ops) return FilterResult(emptyList(), "invalid_filter_op", field)
            val coerced = coerceValue(value, rule.subType, op)
                ?: return FilterResult(emptyList(), "invalid_filter_value", field)
            if (op == "in" && coerced is List<*> && coerced.size > MAX_IN_LIST) {
                return FilterResult(emptyList(), "filter.in_too_large", field)
            }
            out.add(FilterPredicate(field, op, coerced))
        }
        return FilterResult(out, null)
    }

    /** Coerce a raw URL-decoded value for [op] against the field's [subType]. */
    private fun coerceValue(raw: String, subType: String, op: String): Any? {
        if (op == "isNull") return when (raw) {
            "true" -> true
            "false" -> false
            else -> null
        }
        if (op == "in") {
            val parts = raw.split(',').map { it.trim() }
            val list = parts.map { coerceScalar(it, subType) ?: return null }
            return list
        }
        return coerceScalar(raw, subType)
    }

    /** Coerce a single non-list, non-isNull value into the per-subtype Kotlin type. */
    private fun coerceScalar(raw: String, subType: String): Any? = when (subType) {
        "string" -> raw
        "datetime" -> runCatching { parseTimestamp(raw) }.getOrNull()
        "number" -> raw.toLongOrNull()
        "boolean" -> when (raw) { "true" -> true; "false" -> false; else -> null }
        else -> null
    }

    /**
     * Translate validated [predicates] into an Exposed `Op<Boolean>` against
     * [AuthorTable]. Multiple predicates AND together. Returns null when the
     * list is empty so the caller can elide the WHERE clause.
     */
    private fun authorWhereOp(predicates: List<FilterPredicate>): Op<Boolean>? {
        if (predicates.isEmpty()) return null
        return with(SqlExpressionBuilder) {
            var combined: Op<Boolean>? = null
            for (p in predicates) {
                val op: Op<Boolean> = when (p.field) {
                    "id" -> longColOp(AuthorTable.id, p)
                    "name" -> stringColOp(AuthorTable.name, p)
                    "bio" -> stringColOp(AuthorTable.bio, p)
                    "createdAt" -> datetimeColOp(AuthorTable.createdAt, p)
                    else -> continue
                }
                combined = combined?.and(op) ?: op
            }
            combined
        }
    }

    @Suppress("UNCHECKED_CAST")
    private fun SqlExpressionBuilder.stringColOp(col: Column<String>, p: FilterPredicate): Op<Boolean> =
        when (p.op) {
            "eq" -> col eq (p.value as String)
            "ne" -> col neq (p.value as String)
            "in" -> col inList (p.value as List<String>)
            "like" -> col like (p.value as String)
            "isNull" -> if (p.value as Boolean) col.isNull() else col.isNotNull()
            else -> throw IllegalStateException("unsupported op for string col: ${p.op}")
        }

    @Suppress("UNCHECKED_CAST")
    @JvmName("stringNullableColOp")
    private fun SqlExpressionBuilder.stringColOp(col: Column<String?>, p: FilterPredicate): Op<Boolean> =
        when (p.op) {
            "eq" -> col eq (p.value as String)
            "ne" -> col neq (p.value as String)
            "in" -> col inList (p.value as List<String>)
            "like" -> col like (p.value as String)
            "isNull" -> if (p.value as Boolean) col.isNull() else col.isNotNull()
            else -> throw IllegalStateException("unsupported op for string col: ${p.op}")
        }

    @Suppress("UNCHECKED_CAST")
    private fun SqlExpressionBuilder.longColOp(col: Column<Long>, p: FilterPredicate): Op<Boolean> =
        when (p.op) {
            "eq" -> col eq (p.value as Long)
            "ne" -> col neq (p.value as Long)
            "gt" -> col greater (p.value as Long)
            "gte" -> col greaterEq (p.value as Long)
            "lt" -> col less (p.value as Long)
            "lte" -> col lessEq (p.value as Long)
            "in" -> col inList (p.value as List<Long>)
            "isNull" -> if (p.value as Boolean) col.isNull() else col.isNotNull()
            else -> throw IllegalStateException("unsupported op for long col: ${p.op}")
        }

    @Suppress("UNCHECKED_CAST")
    private fun SqlExpressionBuilder.datetimeColOp(col: Column<Instant>, p: FilterPredicate): Op<Boolean> =
        when (p.op) {
            "eq" -> col eq (p.value as Instant)
            "ne" -> col neq (p.value as Instant)
            "gt" -> col greater (p.value as Instant)
            "gte" -> col greaterEq (p.value as Instant)
            "lt" -> col less (p.value as Instant)
            "lte" -> col lessEq (p.value as Instant)
            "in" -> col inList (p.value as List<Instant>)
            "isNull" -> if (p.value as Boolean) col.isNull() else col.isNotNull()
            else -> throw IllegalStateException("unsupported op for datetime col: ${p.op}")
        }

    companion object {
        // Mirrors the TS server's SORT_ALLOWLIST; cross-port contract.
        /** Every field Author declares, as named on the wire; the corpus sets no api.unknownFields, so any other body key is refused. */
        private val DECLARED_KEYS = setOf("id", "name", "bio", "createdAt", "issuedCurrency", "autoCreatedAt", "autoUpdatedAt")

        private val SORT_ALLOWLIST = setOf("id", "name", "createdAt")

        // Cross-port contract: each field's DECLARED @sortableDefaultOrder — the direction
        // a `?sort=<field>` carrying no `:dir` takes. Hardcoded from meta.json for the same
        // reason the allowlist above is: this is the hand-rolled fixed point the generated
        // controllers are measured against, so it must not reach the generator's code to
        // agree with it. A field absent here declares nothing and takes the "asc" fallback
        // at the read — one place per port spells the default.
        private val SORT_DEFAULT_ORDER = mapOf("createdAt" to "desc")

        // Cross-port cap on `in`-list size (matches TS DEFAULT_MAX_IN_LIST). An
        // over-cap `in` list is rejected with the `filter.in_too_large` envelope.
        private const val MAX_IN_LIST = 100
        private val TIMESTAMP_FMT: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss")

        // Cross-port FILTER_ALLOWLIST — mirrors the TS api-contract-server. Per
        // FR-009 §5 the operator set per field is gated by its subtype:
        //   string                     → eq, ne, in, like, isNull
        //   number / date / timestamp  → eq, ne, gt, gte, lt, lte, in, isNull
        //   boolean                    → eq, isNull
        private val FILTER_ALLOWLIST: Map<String, FilterRule> = mapOf(
            "id"        to FilterRule("number",   setOf("eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull")),
            "name"      to FilterRule("string",   setOf("eq", "ne", "in", "like", "isNull")),
            "bio"       to FilterRule("string",   setOf("eq", "ne", "in", "like", "isNull")),
            "createdAt" to FilterRule("datetime", setOf("eq", "ne", "gt", "gte", "lt", "lte", "in", "isNull")),
        )

        /** Per-field operator allowlist. Mirrors the cross-port FILTER_ALLOWLIST. */
        private data class FilterRule(val subType: String, val ops: Set<String>)
    }

    /**
     * Exposed table for `authors`. Hand-written rather than reusing the
     * `entity-with-controller` snapshot (which is package `acme.blog`) — keeps
     * this test module self-contained.
     */
    object AuthorTable : Table("authors") {
        val id = long("id").autoIncrement()
        val name = varchar("name", 100)
        val bio = varchar("bio", 1000).nullable()
        val createdAt = timestamp("createdAt")
        // FR-037 R1 — the @mutability "writeOnce" column: bound on insert, DELIBERATELY
        // absent from the update block below (settable exactly once).
        val issuedCurrency = varchar("issuedCurrency", 3).nullable()
        // #203/ADR-0045 @autoSet columns — server-owned timestamps. onCreate is stamped once at
        // insert and never rewritten; onUpdate is re-stamped on every write. Both are seeded
        // verbatim in applySeed (so a PATCH can diverge them from the old sentinel).
        val autoCreatedAt = timestamp("autoCreatedAt")
        val autoUpdatedAt = timestamp("autoUpdatedAt")

        override val primaryKey = PrimaryKey(id)
    }
}
