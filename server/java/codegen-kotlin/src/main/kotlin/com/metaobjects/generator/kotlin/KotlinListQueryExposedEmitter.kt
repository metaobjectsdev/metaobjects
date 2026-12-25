package com.metaobjects.generator.kotlin

import com.metaobjects.generator.kotlin.ExposedApi
import com.metaobjects.generator.kotlin.ExposedImports
import com.metaobjects.generator.kotlin.writer.KotlinWriter
import com.metaobjects.generator.util.GeneratedFileWriter
import java.nio.file.Path

/**
 * Emits `ListQueryExposed.kt`, one per package with a generated list route: a parsed `ListQuery`
 * (see [KotlinListQueryEmitter]) compiled to an Exposed predicate. The typed leaf comparison
 * stays in each controller, which knows its columns.
 */
object KotlinListQueryExposedEmitter {

    const val FILE_NAME: String = "ListQueryExposed"

    fun write(pkg: String, outRoot: Path, api: ExposedApi) {
        GeneratedFileWriter.write(outRoot.resolve(pkg.replace('.', '/')).resolve("$FILE_NAME.kt"), render(pkg, api))
    }

    fun render(pkg: String, api: ExposedApi): String {
        val w = KotlinWriter().packageName(pkg)
        val v1 = api == ExposedApi.V1
        for (name in listOf("Column", "Expression", "Op", "SortOrder", "TextColumnType", "and", "compoundAnd", "compoundOr", "lowerCase", "or")) {
            w.use(ExposedImports.core(api, name))
        }
        w.use(ExposedImports.core(api, "castTo"))
        // `like`, `isNull` and `isNotNull` are top-level under 1.x and SqlExpressionBuilder members before it.
        if (v1) {
            w.use(ExposedImports.core(api, "like"))
            w.use(ExposedImports.core(api, "isNull"))
            w.use(ExposedImports.core(api, "isNotNull"))
        } else {
            w.use(ExposedImports.core(api, "SqlExpressionBuilder"))
        }
        w.doc(
            "GENERATED — the WHERE of a list: the filter tree, ANDed with the search (a case-insensitive",
            "`%term%` over the searched columns, ORed). Null when the request asks for neither.",
        )
        w.open("internal fun listWhere(query: ListQuery, columns: Map<String, Column<*>>, leaf: (FilterLeaf) -> Op<Boolean>): Op<Boolean>? {")
        w.open("fun compile(node: FilterNode): Op<Boolean> = when (node) {")
        w.line("is FilterLeaf -> leaf(node)")
        w.line("is FilterAnd -> node.nodes.map { compile(it) }.compoundAnd()")
        w.line("is FilterOr -> node.nodes.map { compile(it) }.compoundOr()")
        w.close("}")
        w.line("val filter = query.filter?.let { compile(it) }")
        w.open("val search = query.search?.let { s ->")
        w.line("val pattern = \"%\" + s.term.lowercase() + \"%\"")
        val match = "columns.getValue(it).castTo<String>(TextColumnType()).lowerCase() like pattern"
        w.line("s.fields.map { ", if (v1) match else "with(SqlExpressionBuilder) { $match }", " }.compoundOr()")
        w.close("}")
        w.line("return if (filter != null && search != null) filter and search else filter ?: search")
        w.close("}").blank()

        w.doc("GENERATED — ORDER BY pairs for the effective sort list; NULLs sort as larger.")
        w.line("internal fun listOrderBy(sorts: List<ListSort>, columns: Map<String, Column<*>>): Array<Pair<Expression<*>, SortOrder>> =")
        w.indented {
            w.line("sorts.map { columns.getValue(it.field) to if (it.descending) SortOrder.DESC_NULLS_FIRST else SortOrder.ASC_NULLS_LAST }.toTypedArray()")
        }
        w.blank()

        w.doc(
            "GENERATED — keyset WHERE predicate strictly after [values] under [sorts], with NULLs",
            "sorting as larger (ASC NULLS LAST, DESC NULLS FIRST).",
        )
        w.open("internal fun listKeysetWhere(")
        w.line("sorts: List<ListSort>,")
        w.line("values: List<Any?>,")
        w.line("columns: Map<String, Column<*>>,")
        w.line("nonNullFields: Set<String>,")
        w.line("compare: (field: String, op: String, value: Any) -> Op<Boolean>,")
        w.reopen("): Op<Boolean> {")
        val isNullExpr = if (v1) "col.isNull()" else "with(SqlExpressionBuilder) { col.isNull() }"
        val isNotNullExpr = if (v1) "col.isNotNull()" else "with(SqlExpressionBuilder) { col.isNotNull() }"
        w.line("val branches = ArrayList<Op<Boolean>>(sorts.size)")
        w.open("for (i in sorts.indices) {")
        w.line("val s = sorts[i]")
        w.line("val v = values[i]")
        w.line("val col = columns.getValue(s.field)")
        w.line("val nullable = s.field !in nonNullFields")
        w.open("val strict: Op<Boolean> = if (s.descending) {")
        w.line("if (v == null) $isNotNullExpr else compare(s.field, \"lt\", v)")
        w.reopen("} else {")
        w.line("if (v == null) continue")
        w.line("val gt = compare(s.field, \"gt\", v)")
        w.line("if (nullable) gt or ($isNullExpr) else gt")
        w.close("}")
        w.line("val parts = ArrayList<Op<Boolean>>(i + 1)")
        w.open("for (p in 0 until i) {")
        w.line("val ps = sorts[p]")
        w.line("val pv = values[p]")
        w.line("val pcol = columns.getValue(ps.field)")
        val pIsNullExpr = if (v1) "pcol.isNull()" else "with(SqlExpressionBuilder) { pcol.isNull() }"
        w.line("parts.add(if (pv == null) $pIsNullExpr else compare(ps.field, \"eq\", pv))")
        w.close("}")
        w.line("parts.add(strict)")
        w.line("branches.add(parts.compoundAnd())")
        w.close("}")
        w.line("if (branches.isEmpty()) return Op.FALSE")
        w.line("val body = branches.compoundOr()")
        w.open("if (sorts.size > 1) {")
        w.line("val first = sorts[0]")
        w.line("val firstVal = values[0]")
        w.line("val firstCol = columns.getValue(first.field)")
        val fIsNullExpr = if (v1) "firstCol.isNull()" else "with(SqlExpressionBuilder) { firstCol.isNull() }"
        w.open("val bound: Op<Boolean>? = when {")
        w.line("firstVal == null -> if (!first.descending) ($fIsNullExpr) else null")
        w.line("first.descending -> compare(first.field, \"lte\", firstVal)")
        w.line("first.field in nonNullFields -> compare(first.field, \"gte\", firstVal)")
        w.line("else -> null")
        w.close("}")
        w.line("if (bound != null) return bound and body")
        w.close("}")
        w.line("return body")
        w.close("}")
        return w.toString()
    }
}
