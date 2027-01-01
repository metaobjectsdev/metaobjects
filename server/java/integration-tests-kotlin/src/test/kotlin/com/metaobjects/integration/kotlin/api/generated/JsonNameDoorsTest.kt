package com.metaobjects.integration.kotlin.api.generated

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import com.metaobjects.testsupport.Proof
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestInstance
import org.junit.jupiter.api.io.TempDir
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.MethodSource
import java.net.URLEncoder
import java.nio.file.Path
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

/**
 * The `json-name-conformance/doors` cases (ADR-0079) through the generated Kotlin code: each door
 * where a value or a word crosses between the model's names and the JSON names. [JsonNameDoorsApi]
 * is the program the cases run against.
 *
 * `copied-generators-compile` runs beside the generators, in `EjectContractTest`.
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class JsonNameDoorsTest {

    private val mapper = ObjectMapper()
    private val corpus: JsonNode = mapper.readTree(JsonNameDoorsApi.DOORS.resolve("cases.json").toFile())

    @TempDir
    lateinit var tmp: Path

    /** One program per project setting the cases name; building one runs every generator. */
    private val built = HashMap<String, JsonNameDoorsApi>()

    private fun api(unknownFields: String) =
        built.getOrPut(unknownFields) { JsonNameDoorsApi(tmp.resolve("doors-$unknownFields"), corpus, unknownFields) }

    @AfterAll
    fun close() = built.values.forEach { it.close() }

    fun cases(): List<String> = corpus["cases"].filter { it["kind"].asText() != "copied-generators" }.map { it["name"].asText() }

    private fun texts(node: JsonNode?): List<String> = node?.map { it.asText() } ?: emptyList()

    @ParameterizedTest
    @MethodSource("cases")
    fun `every door puts the right name through`(name: String) {
        val c = corpus["cases"].first { it["name"].asText() == name }
        val api = api(c.at("/settings/api/unknownFields").asText("reject"))
        when (val kind = c["kind"].asText()) {
            "http" -> runHttp(api, c)
            "parse" -> api.parse(c["template"].asText(), c["text"].asText()).forEach { assertEquals(c["value"], it) }
            "output-format" -> {
                val text = api.promptFormat(c["template"].asText())
                for (part in texts(c["has"])) assertTrue(part in text, text)
                for (part in texts(c["hasNot"])) assertFalse(part in text, text)
            }
            "render" -> texts(c["templates"]).forEach { assertEquals(c["text"].asText(), api.render(it, c["payload"]), it) }
            "api-pages" -> runApiPages(api, c)
            "security-tests" -> assertEquals(
                texts(c["createBodyKeys"]).toSet(), api.securityTestCreateBodyKeys(c["object"].asText()).toSet(),
            )
            else -> error("no runner for a case of kind $kind")
        }
        Proof.proveCase("json-name-conformance/doors/cases#$name")
    }

    @Test
    fun `every route that exists is called by a case`() {
        val api = api("reject")
        api.called.clear()
        for (c in corpus["cases"]) {
            if (c["kind"].asText() != "http" || c.has("settings")) continue
            api.reset()
            for (request in c["requests"]) {
                api.send(request["method"].asText(), request["path"].asText().replace("\$next", ""), request["body"])
            }
        }
        // A verb the object refuses reads no body and answers no row: it has no door.
        val uncalled = (api.routes - api.called).filter {
            api.send(it.method, it.path.replace(Regex("\\{[^}]+}"), "1"), mapper.createObjectNode()).status != 405
        }
        assertEquals(emptyList(), uncalled)
    }

    private fun runHttp(api: JsonNameDoorsApi, c: JsonNode) {
        api.reset()
        var marker = ""
        for (request in c["requests"]) {
            val path = request["path"].asText().replace("\$next", URLEncoder.encode(marker, Charsets.UTF_8))
            val where = "${c["name"].asText()}: ${request["method"].asText()} $path"
            val response = api.send(request["method"].asText(), path, request["body"])
            check(where, request, response.status, response.body)
            if (request.path("keepNext").asBoolean()) marker = mapper.readTree(response.body)["next"].asText()
            request["stored"]?.let {
                assertEquals(it["row"], api.storedRow(it["object"].asText(), it["row"]["id"].asLong()), "$where: stored")
            }
            request["received"]?.let { assertEquals(it["input"], api.received[it["operation"].asText()], "$where: received") }
        }
    }

    private fun check(where: String, request: JsonNode, status: Int, text: String) {
        assertEquals(request["status"].asInt(), status, "$where: $text")
        request["text"]?.let { assertEquals(lines(it.asText()), lines(text), where) }
        for (part in texts(request["textHas"])) assertTrue(part in text, "$where: $text")
        if (request.has("text") || request.has("textHas") || text.isEmpty()) return

        var body = mapper.readTree(text)
        request["anyOrder"]?.let { key -> body = mapper.valueToTree(body.sortedBy { it[key.asText()].asLong() }) }
        request["reply"]?.let { want -> assertEquals(want, asExpected(body, want, request.path("partial").asBoolean()), where) }
        request["notReply"]?.properties()?.forEach { (key, value) -> assertNotEquals(value, body[key], where) }
        for (row in if (body.isArray) body.toList() else listOf(body)) {
            assertTrue(texts(request["absent"]).none(row::has), "$where: $row")
        }
        request["absentPerRow"]?.forEachIndexed { i, absent -> assertTrue(texts(absent).none(body[i]::has), "$where: ${body[i]}") }
        request["ids"]?.let { assertIds(where, it, body) }
        request["envelope"]?.let { envelope ->
            assertIds(where, envelope["ids"], body["rows"])
            envelope["total"]?.let { assertEquals(it, body["total"], where) }
        }
        request["paths"]?.let { paths ->
            assertEquals("validation", body.path("error").asText(), "$where: $text")
            val got = body["issues"].map { it["path"] }
            for (path in paths) assertTrue(path in got, "$where: $text")
        }
    }

    private fun lines(text: String) = text.replace("\r\n", "\n")

    /** [want] is the JSON key of the id, then the ids in order. */
    private fun assertIds(where: String, want: JsonNode, rows: JsonNode) =
        assertEquals(want[1].toList(), rows.map { it.path(want[0].asText()) }, where)

    /**
     * A null member may be written or left out, `$any` takes whatever is there, and a partial
     * case names only the members it is about.
     */
    private fun asExpected(got: JsonNode, want: JsonNode?, partial: Boolean): JsonNode {
        if (want != null && want.asText() == "\$any" && !got.isNull) return want
        if (got.isArray) return mapper.createArrayNode().addAll(got.mapIndexed { i, v -> asExpected(v, want?.get(i), partial) })
        if (!got.isObject) return got
        val out = mapper.createObjectNode()
        for ((key, value) in got.properties()) {
            val wanted = want?.get(key)
            if (!value.isNull && !(partial && wanted == null)) out.set<JsonNode>(key, asExpected(value, wanted, partial))
        }
        return out
    }

    /** Each renamed field has one line of the object's pages that holds both of its names. */
    private fun runApiPages(api: JsonNameDoorsApi, c: JsonNode) {
        val lines = api.apiPageLines(tmp.resolve("pages"), c["object"].asText())
        for (names in c["names"]) {
            assertTrue(lines.any { it.split('`').containsAll(texts(names)) }, "$names in no line of $lines")
        }
    }
}
