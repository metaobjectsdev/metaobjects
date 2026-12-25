package acme.catalog

import org.jetbrains.exposed.sql.Column
import org.jetbrains.exposed.sql.Op
import org.jetbrains.exposed.sql.SqlExpressionBuilder
import org.jetbrains.exposed.sql.TextColumnType
import org.jetbrains.exposed.sql.and
import org.jetbrains.exposed.sql.castTo
import org.jetbrains.exposed.sql.compoundAnd
import org.jetbrains.exposed.sql.compoundOr
import org.jetbrains.exposed.sql.lowerCase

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
