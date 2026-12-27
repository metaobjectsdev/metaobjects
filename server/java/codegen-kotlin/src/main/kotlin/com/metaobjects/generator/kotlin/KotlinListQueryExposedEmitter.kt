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

    fun write(pkg: String, outRoot: Path, api: ExposedApi, withTextSortCase: Boolean = false) {
        GeneratedFileWriter.write(outRoot.resolve(pkg.replace('.', '/')).resolve("$FILE_NAME.kt"), render(pkg, api, withTextSortCase))
    }

    fun render(pkg: String, api: ExposedApi, withTextSortCase: Boolean = false): String {
        val w = KotlinWriter().packageName(pkg)
        val v1 = api == ExposedApi.V1
        for (name in listOf("Column", "Expression", "Op", "QueryBuilder", "QueryParameter", "SortOrder", "TextColumnType", "and", "compoundAnd", "compoundOr", "lowerCase", "or")) {
            w.use(ExposedImports.core(api, name))
        }
        w.use(ExposedImports.vendors(api, "currentDialect"))
        if (withTextSortCase) {
            for (name in listOf("EqOp", "GreaterEqOp", "GreaterOp", "LessEqOp", "LessOp")) {
                w.use(ExposedImports.core(api, name))
            }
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

        w.doc(
            "GENERATED — case-sensitive contract `like` with backslash escaping (`\\%`, `\\_`, `\\\\`;",
            "any other backslash is literal). SQLite lowers to `GLOB`; MySQL uses `utf8mb4_bin`.",
        )
        w.open("private fun normalizeLikePattern(pattern: String): String {")
        w.line("val out = StringBuilder(pattern.length)")
        w.line("var i = 0")
        w.open("while (i < pattern.length) {")
        w.line("val ch = pattern[i]")
        w.open("if (ch == '\\\\') {")
        w.open("if (i + 1 < pattern.length && (pattern[i + 1] == '%' || pattern[i + 1] == '_' || pattern[i + 1] == '\\\\')) {")
        w.line("out.append('\\\\').append(pattern[++i])")
        w.reopen("} else {")
        w.line("out.append(\"\\\\\\\\\")")
        w.close("}")
        w.reopen("} else {")
        w.line("out.append(ch)")
        w.close("}")
        w.line("i++")
        w.close("}")
        w.line("return out.toString()")
        w.close("}").blank()

        w.open("private fun likePatternToGlob(pattern: String): String {")
        w.line("val out = StringBuilder(pattern.length)")
        w.line("var i = 0")
        w.open("while (i < pattern.length) {")
        w.line("val ch = pattern[i]")
        w.open("if (ch == '\\\\') {")
        w.open("if (i + 1 < pattern.length && (pattern[i + 1] == '%' || pattern[i + 1] == '_' || pattern[i + 1] == '\\\\')) {")
        w.line("out.append(pattern[++i])")
        w.reopen("} else {")
        w.line("out.append('\\\\')")
        w.close("}")
        w.reopen("} else when (ch) {")
        w.line("'%' -> out.append('*')")
        w.line("'_' -> out.append('?')")
        w.line("'*', '?', '[' -> out.append('[').append(ch).append(']')")
        w.line("else -> out.append(ch)")
        w.close("}")
        w.line("i++")
        w.close("}")
        w.line("return out.toString()")
        w.close("}").blank()

        w.open("private class ContractLikeOp(private val col: Expression<*>, private val pattern: String) : Op<Boolean>() {")
        w.open("override fun toQueryBuilder(queryBuilder: QueryBuilder) {")
        w.line("val name = currentDialect.name.lowercase()")
        w.line("queryBuilder.append(col)")
        w.open("when {")
        w.open("\"sqlite\" in name -> {")
        w.line("queryBuilder.append(\" GLOB \")")
        w.line("queryBuilder.append(QueryParameter(likePatternToGlob(pattern), TextColumnType()))")
        w.close("}")
        w.open("\"mysql\" in name || \"mariadb\" in name -> {")
        w.line("queryBuilder.append(\" LIKE \")")
        w.line("queryBuilder.append(QueryParameter(normalizeLikePattern(pattern), TextColumnType()))")
        w.line("queryBuilder.append(\" COLLATE utf8mb4_bin ESCAPE '\\\\\\\\'\")")
        w.close("}")
        w.open("else -> {")
        w.line("queryBuilder.append(\" LIKE \")")
        w.line("queryBuilder.append(QueryParameter(normalizeLikePattern(pattern), TextColumnType()))")
        w.line("queryBuilder.append(\" ESCAPE '\\\\'\")")
        w.close("}")
        w.close("}")
        w.close("}")
        w.close("}").blank()

        w.line("internal fun listLike(col: Expression<*>, pattern: String): Op<Boolean> = ContractLikeOp(col, pattern)").blank()

        if (withTextSortCase) {
            // textCase "insensitive" folds A to Z only; the order is by binary value on every dialect.
            w.open("private fun appendTextSort(queryBuilder: QueryBuilder, textCase: String, operand: () -> Unit) {")
            w.line("val name = currentDialect.name.lowercase()")
            w.line("val insensitive = textCase == \"insensitive\"")
            w.open("when {")
            w.open("\"sqlite\" in name -> {")
            w.line("if (insensitive) queryBuilder.append(\"LOWER(\")")
            w.line("operand()")
            w.line("if (insensitive) queryBuilder.append(\")\")")
            w.line("queryBuilder.append(\" COLLATE BINARY\")")
            w.close("}")
            w.open("\"mysql\" in name || \"mariadb\" in name -> {")
            w.line("if (insensitive) repeat(26) { queryBuilder.append(\"REPLACE(\") }")
            w.line("operand()")
            w.line("if (insensitive) for (c in 'A'..'Z') queryBuilder.append(\", '\" + c + \"', '\" + c.lowercaseChar() + \"')\")")
            w.line("queryBuilder.append(\" COLLATE utf8mb4_bin\")")
            w.close("}")
            w.open("else -> {")
            w.line("if (insensitive) queryBuilder.append(\"LOWER(\")")
            w.line("operand()")
            w.line("queryBuilder.append(\" COLLATE \\\"C\\\"\")")
            w.line("if (insensitive) queryBuilder.append(\")\")")
            w.close("}")
            w.close("}")
            w.close("}").blank()

            w.open("private class TextSortColExpr(private val col: Expression<*>, private val textCase: String) : Expression<String>() {")
            w.open("override fun toQueryBuilder(queryBuilder: QueryBuilder) {")
            w.line("appendTextSort(queryBuilder, textCase) { queryBuilder.append(col) }")
            w.close("}")
            w.close("}").blank()

            w.open("private class TextSortParamExpr(private val value: String, private val textCase: String) : Expression<String>() {")
            w.open("override fun toQueryBuilder(queryBuilder: QueryBuilder) {")
            w.line("val isPg = \"postgres\" in currentDialect.name.lowercase()")
            w.line("val param = QueryParameter(value, TextColumnType())")
            w.open("appendTextSort(queryBuilder, textCase) {")
            w.line("if (isPg) queryBuilder.append(\"CAST(\")")
            w.line("queryBuilder.append(param)")
            w.line("if (isPg) queryBuilder.append(\" AS TEXT)\")")
            w.close("}")
            w.close("}")
            w.close("}").blank()

            w.open("private fun textSortCompare(col: Column<*>, op: String, value: Any, textCase: String): Op<Boolean> {")
            w.line("val lhs = TextSortColExpr(col, textCase)")
            w.line("val rhs = TextSortParamExpr(value.toString(), textCase)")
            w.open("return when (op) {")
            w.line("\"eq\" -> EqOp(lhs, rhs)")
            w.line("\"gt\" -> GreaterOp(lhs, rhs)")
            w.line("\"gte\" -> GreaterEqOp(lhs, rhs)")
            w.line("\"lt\" -> LessOp(lhs, rhs)")
            w.line("\"lte\" -> LessEqOp(lhs, rhs)")
            w.line("else -> error(\"unknown keyset op: \" + op)")
            w.close("}")
            w.close("}").blank()
        }

        w.doc("GENERATED — ORDER BY pairs for the effective sort list; NULLs sort as larger.")
        w.line("internal fun listOrderBy(sorts: List<ListSort>, columns: Map<String, Column<*>>): Array<Pair<Expression<*>, SortOrder>> =")
        w.indented {
            if (withTextSortCase) {
                w.line("sorts.map { (if (it.textCase != null) TextSortColExpr(columns.getValue(it.field), it.textCase) else columns.getValue(it.field)) to if (it.descending) SortOrder.DESC_NULLS_FIRST else SortOrder.ASC_NULLS_LAST }.toTypedArray()")
            } else {
                w.line("sorts.map { columns.getValue(it.field) to if (it.descending) SortOrder.DESC_NULLS_FIRST else SortOrder.ASC_NULLS_LAST }.toTypedArray()")
            }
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
        fun cmp(sortVar: String, colVar: String, op: String, valVar: String): String =
            if (withTextSortCase) "if ($sortVar.textCase != null) textSortCompare($colVar, \"$op\", $valVar, $sortVar.textCase) else compare($sortVar.field, \"$op\", $valVar)"
            else "compare($sortVar.field, \"$op\", $valVar)"
        w.line("val branches = ArrayList<Op<Boolean>>(sorts.size)")
        w.open("for (i in sorts.indices) {")
        w.line("val s = sorts[i]")
        w.line("val v = values[i]")
        w.line("val col = columns.getValue(s.field)")
        w.line("val nullable = s.field !in nonNullFields")
        w.open("val strict: Op<Boolean> = if (s.descending) {")
        w.line("if (v == null) $isNotNullExpr else ${cmp("s", "col", "lt", "v")}")
        w.reopen("} else {")
        w.line("if (v == null) continue")
        w.line("val gt = ${cmp("s", "col", "gt", "v")}")
        w.line("if (nullable) gt or ($isNullExpr) else gt")
        w.close("}")
        w.line("val parts = ArrayList<Op<Boolean>>(i + 1)")
        w.open("for (p in 0 until i) {")
        w.line("val ps = sorts[p]")
        w.line("val pv = values[p]")
        w.line("val pcol = columns.getValue(ps.field)")
        val pIsNullExpr = if (v1) "pcol.isNull()" else "with(SqlExpressionBuilder) { pcol.isNull() }"
        w.line("parts.add(if (pv == null) $pIsNullExpr else ${cmp("ps", "pcol", "eq", "pv")})")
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
        w.line("first.descending -> ${cmp("first", "firstCol", "lte", "firstVal")}")
        w.line("first.field in nonNullFields -> ${cmp("first", "firstCol", "gte", "firstVal")}")
        w.line("else -> null")
        w.close("}")
        w.line("if (bound != null) return bound and body")
        w.close("}")
        w.line("return body")
        w.close("}")
        return w.toString()
    }
}
