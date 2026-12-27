package acme.catalog

import org.jetbrains.exposed.sql.Column
import org.jetbrains.exposed.sql.Expression
import org.jetbrains.exposed.sql.Op
import org.jetbrains.exposed.sql.QueryBuilder
import org.jetbrains.exposed.sql.QueryParameter
import org.jetbrains.exposed.sql.SortOrder
import org.jetbrains.exposed.sql.SqlExpressionBuilder
import org.jetbrains.exposed.sql.TextColumnType
import org.jetbrains.exposed.sql.and
import org.jetbrains.exposed.sql.castTo
import org.jetbrains.exposed.sql.compoundAnd
import org.jetbrains.exposed.sql.compoundOr
import org.jetbrains.exposed.sql.lowerCase
import org.jetbrains.exposed.sql.or
import org.jetbrains.exposed.sql.vendors.currentDialect

/**
 * GENERATED — the WHERE of a list: the filter tree, ANDed with the search (a case-insensitive
 * `%term%` over the searched columns, ORed). Null when the request asks for neither.
 */
internal fun listWhere(query: ListQuery, columns: Map<String, Column<*>>, leaf: (FilterLeaf) -> Op<Boolean>): Op<Boolean>? {
    fun compile(node: FilterNode): Op<Boolean> = when (node) {
        is FilterLeaf -> leaf(node)
        is FilterAnd -> node.nodes.map { compile(it) }.compoundAnd()
        is FilterOr -> node.nodes.map { compile(it) }.compoundOr()
    }
    val filter = query.filter?.let { compile(it) }
    val search = query.search?.let { s ->
        val pattern = "%" + s.term.lowercase() + "%"
        s.fields.map { with(SqlExpressionBuilder) { columns.getValue(it).castTo<String>(TextColumnType()).lowerCase() like pattern } }.compoundOr()
    }
    return if (filter != null && search != null) filter and search else filter ?: search
}

/**
 * GENERATED — case-sensitive contract `like` with backslash escaping (`\%`, `\_`, `\\`;
 * any other backslash is literal). SQLite lowers to `GLOB`; MySQL uses `utf8mb4_bin`.
 */
private fun normalizeLikePattern(pattern: String): String {
    val out = StringBuilder(pattern.length)
    var i = 0
    while (i < pattern.length) {
        val ch = pattern[i]
        if (ch == '\\') {
            if (i + 1 < pattern.length && (pattern[i + 1] == '%' || pattern[i + 1] == '_' || pattern[i + 1] == '\\')) {
                out.append('\\').append(pattern[++i])
            } else {
                out.append("\\\\")
            }
        } else {
            out.append(ch)
        }
        i++
    }
    return out.toString()
}

private fun likePatternToGlob(pattern: String): String {
    val out = StringBuilder(pattern.length)
    var i = 0
    while (i < pattern.length) {
        val ch = pattern[i]
        if (ch == '\\') {
            if (i + 1 < pattern.length && (pattern[i + 1] == '%' || pattern[i + 1] == '_' || pattern[i + 1] == '\\')) {
                out.append(pattern[++i])
            } else {
                out.append('\\')
            }
        } else when (ch) {
            '%' -> out.append('*')
            '_' -> out.append('?')
            '*', '?', '[' -> out.append('[').append(ch).append(']')
            else -> out.append(ch)
        }
        i++
    }
    return out.toString()
}

private class ContractLikeOp(private val col: Expression<*>, private val pattern: String) : Op<Boolean>() {
    override fun toQueryBuilder(queryBuilder: QueryBuilder) {
        val name = currentDialect.name.lowercase()
        queryBuilder.append(col)
        when {
            "sqlite" in name -> {
                queryBuilder.append(" GLOB ")
                queryBuilder.append(QueryParameter(likePatternToGlob(pattern), TextColumnType()))
            }
            "mysql" in name || "mariadb" in name -> {
                queryBuilder.append(" LIKE ")
                queryBuilder.append(QueryParameter(normalizeLikePattern(pattern), TextColumnType()))
                queryBuilder.append(" COLLATE utf8mb4_bin ESCAPE '\\\\'")
            }
            else -> {
                queryBuilder.append(" LIKE ")
                queryBuilder.append(QueryParameter(normalizeLikePattern(pattern), TextColumnType()))
                queryBuilder.append(" ESCAPE '\\'")
            }
        }
    }
}

internal fun listLike(col: Expression<*>, pattern: String): Op<Boolean> = ContractLikeOp(col, pattern)

/** GENERATED — ORDER BY pairs for the effective sort list; NULLs sort as larger. */
internal fun listOrderBy(sorts: List<ListSort>, columns: Map<String, Column<*>>): Array<Pair<Expression<*>, SortOrder>> =
    sorts.map { columns.getValue(it.field) to if (it.descending) SortOrder.DESC_NULLS_FIRST else SortOrder.ASC_NULLS_LAST }.toTypedArray()

/**
 * GENERATED — keyset WHERE predicate strictly after [values] under [sorts], with NULLs
 * sorting as larger (ASC NULLS LAST, DESC NULLS FIRST).
 */
internal fun listKeysetWhere(
    sorts: List<ListSort>,
    values: List<Any?>,
    columns: Map<String, Column<*>>,
    nonNullFields: Set<String>,
    compare: (field: String, op: String, value: Any) -> Op<Boolean>,
): Op<Boolean> {
    val branches = ArrayList<Op<Boolean>>(sorts.size)
    for (i in sorts.indices) {
        val s = sorts[i]
        val v = values[i]
        val col = columns.getValue(s.field)
        val nullable = s.field !in nonNullFields
        val strict: Op<Boolean> = if (s.descending) {
            if (v == null) with(SqlExpressionBuilder) { col.isNotNull() } else compare(s.field, "lt", v)
        } else {
            if (v == null) continue
            val gt = compare(s.field, "gt", v)
            if (nullable) gt or (with(SqlExpressionBuilder) { col.isNull() }) else gt
        }
        val parts = ArrayList<Op<Boolean>>(i + 1)
        for (p in 0 until i) {
            val ps = sorts[p]
            val pv = values[p]
            val pcol = columns.getValue(ps.field)
            parts.add(if (pv == null) with(SqlExpressionBuilder) { pcol.isNull() } else compare(ps.field, "eq", pv))
        }
        parts.add(strict)
        branches.add(parts.compoundAnd())
    }
    if (branches.isEmpty()) return Op.FALSE
    val body = branches.compoundOr()
    if (sorts.size > 1) {
        val first = sorts[0]
        val firstVal = values[0]
        val firstCol = columns.getValue(first.field)
        val bound: Op<Boolean>? = when {
            firstVal == null -> if (!first.descending) (with(SqlExpressionBuilder) { firstCol.isNull() }) else null
            first.descending -> compare(first.field, "lte", firstVal)
            first.field in nonNullFields -> compare(first.field, "gte", firstVal)
            else -> null
        }
        if (bound != null) return bound and body
    }
    return body
}
