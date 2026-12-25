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
        for (name in listOf("Column", "Op", "TextColumnType", "and", "compoundAnd", "compoundOr", "lowerCase")) {
            w.use(ExposedImports.core(api, name))
        }
        w.use(ExposedImports.core(api, "castTo"))
        // `like` is top-level under 1.x and a SqlExpressionBuilder member before it.
        w.use(ExposedImports.core(api, if (v1) "like" else "SqlExpressionBuilder"))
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
        w.close("}")
        return w.toString()
    }
}
