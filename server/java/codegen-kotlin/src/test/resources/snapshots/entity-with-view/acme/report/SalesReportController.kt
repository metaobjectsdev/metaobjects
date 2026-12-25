package acme.report

import jakarta.servlet.http.HttpServletRequest
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import org.jetbrains.exposed.sql.Column
import org.jetbrains.exposed.sql.Op
import org.jetbrains.exposed.sql.ResultRow
import org.jetbrains.exposed.sql.SortOrder
import org.jetbrains.exposed.sql.SqlExpressionBuilder
import org.jetbrains.exposed.sql.and
import org.jetbrains.exposed.sql.selectAll
import org.jetbrains.exposed.sql.transactions.transaction
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController

/** GENERATED — one leaf with its value in the column's own type. */
private data class SalesReportFilterPredicate(val field: String, val op: String, val value: Any?)

/** GENERATED — one parsed filter leaf as an Exposed {@code Op<Boolean>} against SalesReportTable. */
@Suppress("UNCHECKED_CAST")
private fun SalesReportLeafOp(leaf: FilterLeaf): Op<Boolean> {
    val value: Any = if (leaf.op == "isNull") leaf.value else when (leaf.field) {
        "id" -> leaf.operand { (it as Number).toLong() }
        "totalCents" -> leaf.operand { (it as Number).toLong() }
        else -> leaf.value
    }
    val p = SalesReportFilterPredicate(leaf.field, leaf.op, value)
    return with(SqlExpressionBuilder) {
        when (p.field) {
            "id" -> when (p.op) {
                "eq" -> SalesReportTable.id eq (p.value as Long)
                "ne" -> SalesReportTable.id neq (p.value as Long)
                "gt" -> SalesReportTable.id greater (p.value as Long)
                "gte" -> SalesReportTable.id greaterEq (p.value as Long)
                "lt" -> SalesReportTable.id less (p.value as Long)
                "lte" -> SalesReportTable.id lessEq (p.value as Long)
                "in" -> SalesReportTable.id inList (p.value as List<Long>)
                "isNull" -> if (p.value as Boolean) SalesReportTable.id.isNull() else SalesReportTable.id.isNotNull()
                else -> throw IllegalStateException("unsupported op for id: " + p.op)
            }
            "regionName" -> when (p.op) {
                "eq" -> SalesReportTable.regionName eq (p.value as String)
                "ne" -> SalesReportTable.regionName neq (p.value as String)
                "in" -> SalesReportTable.regionName inList (p.value as List<String>)
                "like" -> SalesReportTable.regionName like (p.value as String)
                "isNull" -> if (p.value as Boolean) SalesReportTable.regionName.isNull() else SalesReportTable.regionName.isNotNull()
                else -> throw IllegalStateException("unsupported op for regionName: " + p.op)
            }
            "totalCents" -> when (p.op) {
                "eq" -> SalesReportTable.totalCents eq (p.value as Long)
                "ne" -> SalesReportTable.totalCents neq (p.value as Long)
                "gt" -> SalesReportTable.totalCents greater (p.value as Long)
                "gte" -> SalesReportTable.totalCents greaterEq (p.value as Long)
                "lt" -> SalesReportTable.totalCents less (p.value as Long)
                "lte" -> SalesReportTable.totalCents lessEq (p.value as Long)
                "in" -> SalesReportTable.totalCents inList (p.value as List<Long>)
                "isNull" -> if (p.value as Boolean) SalesReportTable.totalCents.isNull() else SalesReportTable.totalCents.isNotNull()
                else -> throw IllegalStateException("unsupported op for totalCents: " + p.op)
            }
            else -> throw IllegalStateException("SalesReport: filter field has no column (generator drift): " + p.field)
        }
    }
}

/** GENERATED — the text columns `?search=` reads. */
private val SalesReportSearchColumns: Map<String, Column<*>> = mapOf("regionName" to SalesReportTable.regionName)

/** GENERATED — map an Exposed ResultRow to the SalesReport data class. */
private fun rowToSalesReport(row: ResultRow): SalesReport = SalesReport(
    id = row[SalesReportTable.id],
    regionName = row[SalesReportTable.regionName],
    totalCents = row[SalesReportTable.totalCents],
)

/**
 * GENERATED — READ-ONLY REST controller for the SalesReport projection.
 *
 * Auth: these read endpoints are unauthenticated. In your Spring Security config, require
 * authentication for `/api/sales_reports` and every path under it (`requestMatchers` + `authenticated()`).
 * A row-ownership rule ("only the owner may read this row") can't be expressed in path
 * config — declare an owner-scoped `operation.query` with `@permission` (served by
 * `service` and `service-routes`) whose body filters by `ctx.actor`.
 * Component scan mounts this controller even if nothing wires it. Exclude the entity in
 * this generator's pom `<filters>` (e.g. `<filter>!pkg::Entity</filter>`), regenerate,
 * and delete this file if it is still on disk.
 */
@RestController
@RequestMapping("/api/sales_reports")
class SalesReportController {
    @GetMapping
    fun list(
        @RequestParam(required = false, name = "withCount") withCount: Int?,
        request: HttpServletRequest,
    ): ResponseEntity<Any> {
        val parsed = ListQueryParser.parse(request.queryString, SalesReportFilterAllowlist.RULES, SalesReportFilterAllowlist.SORT, SalesReportFilterAllowlist.FIELD_NAMES)
        if (parsed.error != null) return ResponseEntity.badRequest().body(parsed.error.body() as Any)
        val listQuery = parsed.query
        if ((listQuery.limit ?: 0L) > 1000L) return ResponseEntity.badRequest().body(mapOf("error" to "limit_too_large", "maxLimit" to 1000L, "message" to "At most 1000 rows per response; read in pages with ?limit= and ?offset=, or raise api.pagination.maxLimit.") as Any)
        return transaction {
            val where = listWhere(listQuery, SalesReportSearchColumns, ::SalesReportLeafOp)
            var q = if (where != null) SalesReportTable.selectAll().where { where } else SalesReportTable.selectAll()
            val total: Long = if (withCount == 1) q.count() else -1L
            val effectiveLimit = listQuery.limit?.toInt() ?: 50
            val effectiveOffset = listQuery.offset ?: 0L
            val rows = q.limit(effectiveLimit, effectiveOffset).map { rowToSalesReport(it) }
            if (withCount == 1) ResponseEntity.ok(mapOf("rows" to rows, "total" to total) as Any)
            else ResponseEntity.ok(rows as Any)
        }
    }

    @PostMapping
    fun create(): ResponseEntity<Any> = methodNotAllowed()

    private fun methodNotAllowed(): ResponseEntity<Any> =
        ResponseEntity.status(HttpStatus.METHOD_NOT_ALLOWED).body(
            mapOf(
                "error" to "method_not_allowed",
                "message" to "writes are not supported on a projection (read-only).",
            ) as Any
        )
}
