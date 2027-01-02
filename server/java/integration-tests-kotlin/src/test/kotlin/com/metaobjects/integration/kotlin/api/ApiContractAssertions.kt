package com.metaobjects.integration.kotlin.api

import com.metaobjects.integration.kotlin.api.ApiContractScenarios.ApiRequest

/**
 * Assertion engine for api-contract-conformance scenarios. The vocabulary
 * (`equals` / `length` / `ids` / `names` / `row` / `unset` / `hasId` / `envelope` /
 * `error` / `empty` / `fieldsEqual` / `fieldsNotEqual`) is the cross-port
 * contract — every per-port runner must implement these keys identically.
 * See `fixtures/api-contract-conformance/README.md`.
 *
 * `body` here is the parsed JSON response (Map / List / scalar / null).
 */
object ApiContractAssertions {

    private val EXPECT_BODY_KEYS = setOf(
        "absent", "empty", "envelope", "equals", "error", "field", "fieldsEqual", "fieldsNotEqual", "hasId",
        "ids", "issues", "length", "limit", "more", "names", "namesUnordered", "nextIsNull", "nextIsString",
        "param", "row", "rowsAbsent", "rowsIds", "rowsLength", "text", "total", "unset", "xml",
    )

    private fun escapeText(s: String?): String =
        if (s == null) "null" else "\"" + s.replace("\r", "\\r").replace("\n", "\\n").replace("\t", "\\t") + "\""

    /**
     * As below for a lane that also keeps the raw body and the response headers: it checks
     * `expect.headers` (lower-cased name to its exact value, `null` for absent) and the body keys
     * `text` (the exact UTF-8 text) and `xml` (an XML infoset compare).
     */
    fun assertResponse(
        scenarioName: String, request: ApiRequest, status: Int, body: Any?,
        rawBody: String?, headers: Map<String, String>,
    ) {
        assertStatus(scenarioName, request, status, body)
        for ((name, wantRaw) in request.expectHeaders) {
            var want = wantRaw?.toString()
            var actual = headers[name.lowercase()]
            // Content-Type: Tomcat (the servlet container this lane hosts the controllers on)
            // re-spells a header it parses, "text/csv; charset=utf-8" as "text/csv;charset=utf-8",
            // so the space after ";" is the container's choice, not the controller's. Compared
            // without it; everything else is an exact compare.
            if (name.equals("content-type", ignoreCase = true)) {
                want = want?.replace("; ", ";")
                actual = actual?.replace("; ", ";")
            }
            if (want != actual)
                throw AssertionError(
                    "$scenarioName / ${request.id}: expected header $name=" +
                        (if (want == null) "(absent)" else "\"$want\"") + ", got " +
                        (if (actual == null) "(absent)" else "\"$actual\"")
                )
        }
        val wantBody = request.expectBody
        (wantBody?.get("text") as? String)?.let { wantText ->
            if (wantText != rawBody)
                throw AssertionError(
                    "$scenarioName / ${request.id}: body text mismatch\n  expected: ${escapeText(wantText)}\n  actual:   ${escapeText(rawBody)}"
                )
            return
        }
        (wantBody?.get("xml") as? String)?.let { wantXml ->
            val difference = XmlInfoset.difference(wantXml, rawBody)
            if (difference != null)
                throw AssertionError(
                    "$scenarioName / ${request.id}: body XML mismatch: $difference\n  expected: $wantXml\n  actual:   $rawBody"
                )
            return
        }
        assertBody(scenarioName, request, body)
    }

    fun assertResponse(scenarioName: String, request: ApiRequest, status: Int, body: Any?) {
        assertStatus(scenarioName, request, status, body)
        assertBody(scenarioName, request, body)
    }

    private fun assertStatus(scenarioName: String, request: ApiRequest, status: Int, body: Any?) {
        if (status != request.expectStatus) {
            throw AssertionError(
                "$scenarioName / ${request.id}: expected status ${request.expectStatus}, got $status; body: $body"
            )
        }
    }

    private fun assertBody(scenarioName: String, request: ApiRequest, body: Any?) {
        val want = request.expectBody ?: return
        val unknown = want.keys - EXPECT_BODY_KEYS
        if (unknown.isNotEmpty())
            throw AssertionError("$scenarioName / ${request.id}: unknown expect.body keys $unknown")

        if (want["empty"] == true) {
            if (!isEmpty(body))
                throw AssertionError("$scenarioName / ${request.id}: expected empty body, got: $body")
            return
        }
        want["equals"]?.let { eq ->
            if (!structuralEquals(body, eq))
                throw AssertionError("$scenarioName / ${request.id}: body mismatch\n  expected: $eq\n  actual:   $body")
            return
        }
        if (want["envelope"] == true) {
            val map = body as? Map<*, *>
                ?: throw AssertionError("$scenarioName / ${request.id}: expected envelope { rows, ... }, got: $body")
            val rows = map["rows"] as? List<*>
                ?: throw AssertionError("$scenarioName / ${request.id}: envelope.rows missing or not a list; got: $body")
            if (want.containsKey("total")) {
                val total = (map["total"] as? Number)?.toLong()
                    ?: throw AssertionError("$scenarioName / ${request.id}: envelope.total missing or not a number; got: $body")
                (want["total"] as? Number)?.toLong()?.let { wantTotal ->
                    if (total != wantTotal)
                        throw AssertionError("$scenarioName / ${request.id}: expected total=$wantTotal, got $total")
                }
            }
            (want["rowsLength"] as? Number)?.toInt()?.let { wantLen ->
                if (rows.size != wantLen)
                    throw AssertionError("$scenarioName / ${request.id}: expected rows.length=$wantLen, got ${rows.size}")
            }
            (want["rowsIds"] as? List<*>)?.let { wantIds ->
                val actualLongs = rows.map { ((it as? Map<*, *>)?.get("id") as? Number)?.toLong() }
                val wantLongs = wantIds.map { (it as? Number)?.toLong() }
                if (actualLongs != wantLongs)
                    throw AssertionError("$scenarioName / ${request.id}: expected rowsIds $wantLongs, got $actualLongs")
            }
            if (want.containsKey("more")) {
                if (map["more"] != want["more"])
                    throw AssertionError("$scenarioName / ${request.id}: expected more=${want["more"]}, got ${map["more"]}")
            }
            if (want["nextIsString"] == true) {
                val next = map["next"] as? String
                if (next.isNullOrEmpty())
                    throw AssertionError("$scenarioName / ${request.id}: expected non-empty string next, got: $body")
            }
            if (want["nextIsNull"] == true) {
                if (!map.containsKey("next") || map["next"] != null)
                    throw AssertionError("$scenarioName / ${request.id}: expected next=null, got: $body")
            }
            (want["absent"] as? List<*>)?.let { keys ->
                val present = keys.filter { map.containsKey(it) }
                if (present.isNotEmpty())
                    throw AssertionError("$scenarioName / ${request.id}: expected envelope keys $present absent, got: $body")
            }
            (want["rowsAbsent"] as? List<*>)?.let { keys ->
                for ((i, item) in rows.withIndex()) {
                    val rowMap = item as? Map<*, *>
                        ?: throw AssertionError("$scenarioName / ${request.id}: expected object at rows[$i] for rowsAbsent, got: $item")
                    val present = keys.filter { rowMap.containsKey(it) }
                    if (present.isNotEmpty())
                        throw AssertionError("$scenarioName / ${request.id}: expected no $present in rows[$i], got: $rowMap")
                }
            }
            return
        }
        (want["error"] as? String)?.let { wantErr ->
            val map = body as? Map<*, *>
            val actual = map?.get("error") as? String
            if (actual != wantErr)
                throw AssertionError("$scenarioName / ${request.id}: expected error=\"$wantErr\", got: $body")
            // `field` rides INSIDE this branch, not beside it: the branch returns, so a
            // scenario declaring both would have its `field` silently skipped — the same
            // un-gateable shape F20 closed one layer down.
            (want["field"] as? String)?.let { wantField ->
                val actualField = map?.get("field") as? String
                if (actualField != wantField)
                    throw AssertionError("$scenarioName / ${request.id}: expected field=\"$wantField\", got: $body")
            }
            (want["limit"] as? Number)?.toLong()?.let { wantLimit ->
                if ((map?.get("limit") as? Number)?.toLong() != wantLimit)
                    throw AssertionError("$scenarioName / ${request.id}: expected limit=$wantLimit, got: $body")
            }
            (want["param"] as? String)?.let { wantParam ->
                if (map?.get("param") as? String != wantParam)
                    throw AssertionError("$scenarioName / ${request.id}: expected param=\"$wantParam\", got: $body")
            }
            (want["issues"] as? List<*>)?.let { wantIssues ->
                assertIssues(scenarioName, request.id, body, wantIssues)
            }
            return
        }
        (want["length"] as? Number)?.toInt()?.let { wantLen ->
            val list = body as? List<*>
                ?: throw AssertionError("$scenarioName / ${request.id}: expected array, got: $body")
            if (list.size != wantLen)
                throw AssertionError("$scenarioName / ${request.id}: expected length=$wantLen, got ${list.size}")
        }
        (want["ids"] as? List<*>)?.let { wantIds ->
            val list = body as? List<*>
                ?: throw AssertionError("$scenarioName / ${request.id}: expected array, got: $body")
            val actualIds = list.map { (it as? Map<*, *>)?.get("id") }
            val wantLongs = wantIds.map { (it as? Number)?.toLong() }
            val actualLongs = actualIds.map { (it as? Number)?.toLong() }
            if (actualLongs != wantLongs)
                throw AssertionError("$scenarioName / ${request.id}: expected ids $wantLongs, got $actualLongs")
        }
        (want["names"] as? List<*>)?.let { wantNames ->
            val list = body as? List<*>
                ?: throw AssertionError("$scenarioName / ${request.id}: expected array, got: $body")
            val actualNames = list.map { (it as? Map<*, *>)?.get("name") }
            if (actualNames != wantNames)
                throw AssertionError("$scenarioName / ${request.id}: expected names $wantNames, got $actualNames")
        }
        (want["namesUnordered"] as? List<*>)?.let { wantNames ->
            val list = body as? List<*>
                ?: throw AssertionError("$scenarioName / ${request.id}: expected array, got: $body")
            val actualNames = list.map { (it as? Map<*, *>)?.get("name")?.toString() }.sortedBy { it ?: "" }
            val expectedNames = wantNames.map { it?.toString() }.sortedBy { it ?: "" }
            if (actualNames != expectedNames)
                throw AssertionError("$scenarioName / ${request.id}: expected names (unordered) $expectedNames, got $actualNames")
        }
        (want["row"] as? Map<*, *>)?.let { wantRow ->
            val row = body as? Map<*, *>
                ?: throw AssertionError("$scenarioName / ${request.id}: expected object, got: $body")
            for ((k, v) in wantRow) {
                val actual = row[k]
                if (!structuralEquals(actual, v))
                    throw AssertionError("$scenarioName / ${request.id}: expected row.$k=$v, got $actual")
            }
        }
        // The listed keys must not be on the object (or any object in a list) at all (not even as
        // null): a key the client may not set or read never comes back.
        (want["absent"] as? List<*>)?.let { keys ->
            when (body) {
                is List<*> -> {
                    for ((i, item) in body.withIndex()) {
                        val row = item as? Map<*, *>
                            ?: throw AssertionError("$scenarioName / ${request.id}: expected object at [$i] for absent, got: $item")
                        val present = keys.filter { row.containsKey(it) }
                        if (present.isNotEmpty())
                            throw AssertionError("$scenarioName / ${request.id}: expected no $present in row [$i], got: $row")
                    }
                }
                is Map<*, *> -> {
                    val present = keys.filter { body.containsKey(it) }
                    if (present.isNotEmpty())
                        throw AssertionError("$scenarioName / ${request.id}: expected no $present in body, got: $body")
                }
                else -> throw AssertionError("$scenarioName / ${request.id}: expected object or array for absent, got: $body")
            }
        }
        // Each listed key is missing or null: a value the client may not set never reached storage.
        // (Missing-or-null, not strictly missing: ports differ on echoing an unset column as null.)
        (want["unset"] as? List<*>)?.let { keys ->
            val row = body as? Map<*, *>
                ?: throw AssertionError("$scenarioName / ${request.id}: expected object for unset, got: $body")
            val stored = keys.filter { row[it] != null }
            if (stored.isNotEmpty())
                throw AssertionError("$scenarioName / ${request.id}: expected $stored unset, got: $body")
        }
        if (want["hasId"] == true) {
            val row = body as? Map<*, *>
                ?: throw AssertionError("$scenarioName / ${request.id}: expected object, got: $body")
            val id = row["id"]
            if (id !is Number)
                throw AssertionError("$scenarioName / ${request.id}: expected numeric id in body, got: $body")
        }
        // #203/ADR-0045 — @autoSet gate. `fieldsEqual`/`fieldsNotEqual` compare RAW response
        // fields to EACH OTHER (field-vs-field, never a literal) so timestamp non-determinism is a
        // non-issue: an old sentinel vs a bumped now() differ regardless of format or clock skew.
        (want["fieldsEqual"] as? List<*>)?.let { fields ->
            val row = requireObject(body, scenarioName, request, "fieldsEqual")
            require2(fields, scenarioName, request, "fieldsEqual")
            val ref = fieldValue(row, fields[0], scenarioName, request)
            for (f in fields.drop(1)) {
                val v = fieldValue(row, f, scenarioName, request)
                if (!structuralEquals(ref, v))
                    throw AssertionError(
                        "$scenarioName / ${request.id}: expected fields $fields all equal, but $f=$v != ${fields[0]}=$ref")
            }
        }
        (want["fieldsNotEqual"] as? List<*>)?.let { fields ->
            val row = requireObject(body, scenarioName, request, "fieldsNotEqual")
            require2(fields, scenarioName, request, "fieldsNotEqual")
            for (i in fields.indices) for (j in i + 1 until fields.size) {
                val a = fieldValue(row, fields[i], scenarioName, request)
                val b = fieldValue(row, fields[j], scenarioName, request)
                if (structuralEquals(a, b))
                    throw AssertionError(
                        "$scenarioName / ${request.id}: expected fields ${fields[i]} and ${fields[j]} to differ, but both = $a")
            }
        }
    }

    /** Body must be a JSON object for a field-vs-field assertion. */
    private fun requireObject(body: Any?, scenarioName: String, request: ApiRequest, key: String): Map<*, *> =
        body as? Map<*, *>
            ?: throw AssertionError("$scenarioName / ${request.id}: expected object for $key, got: $body")

    /** A field-vs-field assertion needs at least two field names to compare. */
    private fun require2(fields: List<*>, scenarioName: String, request: ApiRequest, key: String) {
        if (fields.size < 2)
            throw AssertionError("$scenarioName / ${request.id}: $key needs >= 2 fields, got: $fields")
    }

    /** Look up a field that MUST be present in the response object (absence is a real failure). */
    private fun fieldValue(row: Map<*, *>, field: Any?, scenarioName: String, request: ApiRequest): Any? {
        if (!row.containsKey(field))
            throw AssertionError("$scenarioName / ${request.id}: field '$field' missing from response: $row")
        return row[field]
    }

    /**
     * Structural equality that normalizes Number subtypes (Int/Long/etc are equal
     * if their long value matches) and recurses into Maps/Lists.
     */
    private fun structuralEquals(a: Any?, b: Any?): Boolean {
        if (a === b) return true
        if (a == null || b == null) return a == null && b == null
        // Exact: BigDecimal.compareTo, never a long or a double, so 0.1 does not equal 0 and a
        // 20-digit decimal is compared digit for digit. An integer and a decimal of the same
        // value are equal (1 and 1.0), which is what the JSON number grammar says.
        if (a is Number && b is Number) return exactDecimal(a).compareTo(exactDecimal(b)) == 0
        if (a is List<*> && b is List<*>) {
            if (a.size != b.size) return false
            return a.indices.all { structuralEquals(a[it], b[it]) }
        }
        if (a is Map<*, *> && b is Map<*, *>) {
            if (a.keys != b.keys) return false
            return a.keys.all { structuralEquals(a[it], b[it]) }
        }
        return a == b
    }

    private fun exactDecimal(n: Number): java.math.BigDecimal = when (n) {
        is java.math.BigDecimal -> n
        is java.math.BigInteger -> java.math.BigDecimal(n)
        is Double, is Float -> java.math.BigDecimal(n.toString())
        else -> java.math.BigDecimal(n.toLong())
    }

    private fun isEmpty(body: Any?): Boolean = when (body) {
        null -> true
        "" -> true
        is Map<*, *> -> body.isEmpty()
        is List<*> -> body.isEmpty()
        else -> false
    }

    /**
     * The validation envelope lists its issues: `issues` is an array, every issue carries a string
     * `code`, an array `path` and a string `message`, and each expected `{ path, code }` is among them.
     */
    private fun assertIssues(scenarioName: String, requestId: String, body: Any?, expected: List<*>) {
        val actual = (body as? Map<*, *>)?.get("issues") as? List<*>
            ?: throw AssertionError("$scenarioName / $requestId: expected an issues array, got: $body")
        for (issue in actual) {
            val im = issue as? Map<*, *>
            if (im == null || im["code"] !is String || im["path"] !is List<*> || im["message"] !is String)
                throw AssertionError("$scenarioName / $requestId: an issue lacks code, path or message: $issue")
        }
        for (want in expected) {
            val w = want as Map<*, *>
            val found = actual.any { issue ->
                val im = issue as Map<*, *>
                im["code"] == w["code"] && im["path"].toString() == w["path"].toString()
            }
            if (!found) throw AssertionError("$scenarioName / $requestId: expected an issue $want, got: $actual")
        }
    }
}
