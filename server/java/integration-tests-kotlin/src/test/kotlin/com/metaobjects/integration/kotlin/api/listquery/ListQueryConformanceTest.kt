package com.metaobjects.integration.kotlin.api.listquery

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.metaobjects.generator.kotlin.KotlinFilterAllowlistGenerator
import com.metaobjects.integration.kotlin.api.ApiContractScenarioLoader
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.TestFactory
import org.junit.jupiter.api.io.TempDir
import java.nio.file.Path
import kotlin.test.assertTrue
import com.metaobjects.testsupport.Proof

/**
 * `fixtures/list-query-conformance/` against the EMITTED `ListQueryParser`, handed the rules the
 * filter-allowlist generator emits from the corpus metadata. The runner writes no rule by hand.
 */
internal class ListQueryConformanceTest {

    private val json = ObjectMapper()

    @TestFactory
    fun cases(@TempDir dir: Path): List<DynamicTest> {
        val corpus = ApiContractScenarioLoader.findCorpusRoot().parent.resolve("list-query-conformance")
        val classes = generateAndCompile(corpus.resolve("meta.json"), null, dir, listOf(KotlinFilterAllowlistGenerator()))
        val parser = classes.loadClass("$PKG.ListQueryParser")
        val instance = parser.getField("INSTANCE").get(null)
        val parse = parser.methods.single { it.name == "parse" }
        val allow = classes.loadClass("$PKG.TicketFilterAllowlist")
        val allowInstance = allow.getField("INSTANCE").get(null)
        val (rules, sort, names) = listOf("getRULES", "getSORT", "getFIELD_NAMES").map { allow.getMethod(it).invoke(allowInstance) }

        val cases = json.readTree(corpus.resolve("cases.json").toFile()).get("cases").toList()
        assertTrue(cases.size >= 95, "the corpus lost cases: ${cases.size}")
        return cases.map { case ->
            DynamicTest.dynamicTest("${case.get("group").asText()}: ${case.get("name").asText()}") {
                val result = parse.invoke(instance, case.get("query").asText(), rules, sort, names, emptySet<String>())
                val error = call(result, "getError")
                val actual: Map<String, Any?> =
                    if (error != null) mapOf("error" to call(error, "body"))
                    else mapOf("list" to list(call(result, "getQuery")!!))
                val got = json.readTree(json.writeValueAsString(actual))
                val want = case.get("expect")
                assertTrue(same(want, got), "query: ${case.get("query").asText()}\nexpected $want\nactual   $got")
                Proof.proveCase("list-query-conformance/cases#${case.get("name").asText()}")
            }
        }
    }

    private fun call(target: Any?, method: String): Any? =
        target!!.javaClass.getMethod(method).apply { isAccessible = true }.invoke(target)

    /** The parsed query in the corpus's JSON shape; absent members are omitted. */
    private fun list(query: Any): Map<String, Any> = buildMap {
        call(query, "getFilter")?.let { put("filter", node(it)) }
        call(query, "getSearch")?.let { put("search", mapOf("term" to call(it, "getTerm"), "fields" to call(it, "getFields"))) }
        val sorts = call(query, "getSorts") as? List<*> ?: emptyList<Any>()
        if (sorts.isNotEmpty()) {
            put("sort", sortShape(sorts[0]!!))
            if (sorts.size > 1) {
                put("thenBy", sorts.drop(1).map { sortShape(it!!) })
            }
        }
        call(query, "getLimit")?.let { put("limit", it) }
        call(query, "getOffset")?.let { put("offset", it) }
        if (call(query, "getWithMore") == true) put("withMore", true)
        if (call(query, "getWithNext") == true) put("withNext", true)
        call(query, "getAfter")?.let { put("after", it) }
    }

    private fun sortShape(s: Any): Map<String, Any?> = buildMap {
        put("field", call(s, "getField"))
        put("order", call(s, "getOrder"))
        call(s, "getTextCase")?.let { put("textCase", it) }
    }

    private fun node(n: Any): Any = when (n.javaClass.simpleName) {
        "FilterLeaf" -> mapOf("field" to call(n, "getField"), "op" to call(n, "getOp"), "value" to call(n, "getValue"))
        "FilterAnd" -> mapOf("and" to (call(n, "getNodes") as List<*>).map { node(it!!) })
        else -> mapOf("or" to (call(n, "getNodes") as List<*>).map { node(it!!) })
    }

    /** JSON equality with numbers compared by value and arrays in order (`5` equals `5.0`). */
    private fun same(a: JsonNode, b: JsonNode): Boolean = when {
        a.isNumber && b.isNumber -> a.decimalValue().compareTo(b.decimalValue()) == 0
        a.isObject && b.isObject -> a.size() == b.size() && a.fieldNames().asSequence().all { b.has(it) && same(a.get(it), b.get(it)) }
        a.isArray && b.isArray -> a.size() == b.size() && (0 until a.size()).all { same(a.get(it), b.get(it)) }
        else -> a == b
    }

    private companion object {
        const val PKG = "acme.desk"
    }
}
