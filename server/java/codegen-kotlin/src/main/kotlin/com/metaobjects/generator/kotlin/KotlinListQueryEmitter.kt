package com.metaobjects.generator.kotlin

import com.metaobjects.generator.kotlin.writer.KotlinWriter
import com.metaobjects.generator.util.GeneratedFileWriter
import java.nio.file.Path

/**
 * Emits `ListQuery.kt`, one per package with a filter allowlist: the list-query parser every
 * generated list route uses, its parsed types and its ordered refusals
 * (`fixtures/list-query-conformance/`). Plain Kotlin and `java.time`, so a package with no store
 * behind it still compiles. The Exposed half is [KotlinListQueryExposedEmitter].
 */
object KotlinListQueryEmitter {

    const val FILE_NAME: String = "ListQuery"

    fun write(pkg: String, outRoot: Path, withTextSortCase: Boolean = false, withModelNames: Boolean = false) {
        GeneratedFileWriter.write(
            outRoot.resolve(pkg.replace('.', '/')).resolve("$FILE_NAME.kt"),
            render(pkg, withTextSortCase, withModelNames),
        )
    }

    /**
     * @param withModelNames a field of this package has another name in the JSON (`@jsonName`): the
     *        rules then carry the model name, and the parser answers by it. A refusal still names
     *        the word that was sent.
     */
    fun render(pkg: String, withTextSortCase: Boolean = false, withModelNames: Boolean = false): String {
        val w = KotlinWriter().packageName(pkg)
        w.use("java.math.BigDecimal")
        w.use("java.time.Instant")
        w.use("java.time.LocalDate")
        w.use("java.time.LocalDateTime")
        w.use("java.time.LocalTime")
        w.use("java.time.OffsetDateTime")
        w.use("java.time.ZoneOffset")
        w.use("java.util.Base64")
        val listSortDecl = if (withTextSortCase) {
            "data class ListSort(val field: String, val order: String, val textCase: String? = null)"
        } else {
            "data class ListSort(val field: String, val order: String)"
        }
        val modelNameParam = if (withModelNames) ", val modelName: String? = null" else ""
        val listSortRuleDecl = if (withTextSortCase) {
            "data class ListSortRule(val defaultOrder: String? = null, val textSortCases: Set<String> = emptySet()$modelNameParam)"
        } else {
            "data class ListSortRule(val defaultOrder: String? = null$modelNameParam)"
        }
        val elsewhereArg = if (withModelNames) ", elsewhere" else ""
        val elsewhereDecl = if (withModelNames) ", elsewhere: Map<String, String>" else ""
        val elsewhereMessage = if (withModelNames) ", *message(elsewhere[key])" else ""
        val sortMessage = if (withModelNames) ", *message(elsewhere[field])" else ""
        val searchFields = if (withModelNames) "map { (word, rule) -> rule.modelName ?: word }" else "keys.toList()"
        val leafField = if (withModelNames) "rule.modelName ?: field" else "field"
        w.text(
            """
        /** GENERATED — a parsed filter: a neutral tree of leaves joined by and / or. */
        sealed interface FilterNode

        /** `value` is typed: String, Long, Double, Boolean, or a List of those for `in`. */
        data class FilterLeaf(val field: String, val op: String, val value: Any) : FilterNode

        data class FilterAnd(val nodes: List<FilterNode>) : FilterNode

        data class FilterOr(val nodes: List<FilterNode>) : FilterNode

        data class ListSearch(val term: String, val fields: List<String>)

        $listSortDecl {
            val descending: Boolean get() = order == "desc"
        }

        data class ListQuery(
            val filter: FilterNode? = null,
            val search: ListSearch? = null,
            val sorts: List<ListSort> = emptyList(),
            val limit: Long? = null,
            val offset: Long? = null,
            val withMore: Boolean = false,
            val withNext: Boolean = false,
            val after: String? = null,
        )

        /** Why a list request was refused; [body] is the exact 400 body. */
        class ListQueryError(val error: String, val details: List<Pair<String, Any>> = emptyList()) {
            fun body(): Map<String, Any> = linkedMapOf<String, Any>("error" to error).apply { putAll(details) }
        }

        class ListQueryResult(val query: ListQuery, val error: ListQueryError?)

        enum class ListValueKind { STRING, NUMBER, BOOLEAN, DATETIME }

        /** What one filterable field accepts. `format` is the field subtype whose text form an operand must have. */
        data class ListFilterRule(
            val kind: ListValueKind,
            val ops: List<String>,
            val format: String? = null,
            val instant: Boolean = false,
            val integer: Boolean = false,
            val int32: Boolean = false,
            val enumValues: List<String>? = null,
            val leadingWildcard: Boolean = false,
            """
        )
        if (withModelNames) {
            w.indented {
                w.line("/** The field's name in the model, where the query word is another one. */")
                w.line("val modelName: String? = null,")
            }
        }
        w.text(
            """
        )

        $listSortRuleDecl

        /** A leaf's value converted to the column's type; an `in` list converts element by element. */
        fun FilterLeaf.operand(convert: (Any) -> Any): Any =
            (value as? List<*>)?.map { convert(it!!) } ?: convert(value)
            """
        )
        w.blank()
        w.block("object ListQueryParser {") {
            w.text(
                """
            const val MAX_NESTING = 5
            const val MAX_IN_LIST = 100
            const val MAX_SORT_KEYS = 3
            const val SORT_EXPECTED = "sort=<field>:asc|desc"
            const val PAGINATION_EXPECTED = "a non-negative integer (0 or more)"
            const val AFTER_EXPECTED = "a marker from this list's `next`, sent with the same sort"
            const val LIMIT_WITH_NEXT_EXPECTED = "an integer of 1 or more when paging with withNext or after"

            private const val MAX_SAFE_INTEGER = 9007199254740991L
            private const val INTEGER_EXPECTED = "integer (a whole number)"
            private val RESERVED = setOf("filter", "sort", "limit", "offset", "search", "withCount", "withMore", "withNext", "after")

            private class Refusal(val refused: ListQueryError) : RuntimeException()

            private fun refuse(error: String, vararg details: Pair<String, Any>): Nothing =
                throw Refusal(ListQueryError(error, details.toList()))

            /**
             * Parse the RAW query string against the ordered rules. The first fault wins: bare field
             * parameters, limit, offset, filter (depth first, in the order sent), sort, withMore /
             * withNext / after, search.
             */
            fun parse(
                rawQuery: String?,
                rules: Map<String, ListFilterRule>,
                sortRules: Map<String, ListSortRule>,
                fieldNames: Set<String> = emptySet(),
                reserved: Set<String> = emptySet(),
                """
            )
            if (withModelNames) {
                w.indented {
                    w.line("/** A word that means different fields in the subtypes of this list, and what to send instead. */")
                    w.line("elsewhere: Map<String, String> = emptyMap(),")
                }
            }
            w.text(
                """
            ): ListQueryResult = try {
                val q = QueryNode.parse(rawQuery)
                rejectBareFields(q, rules, fieldNames, reserved)
                val limit = pageBound(q, "limit")
                val offset = pageBound(q, "offset")
                val filter = (q.children["filter"])?.takeIf { it.isMap }?.let { parseNode(it, rules, 0$elsewhereArg) }
                val sorts = q.children["sort"]?.scalar?.let { parseSorts(it, sortRules$elsewhereArg) } ?: emptyList()
                val withMore = flag(q, "withMore")
                val withNext = flag(q, "withNext")
                val after = parseAfter(q, offset)
                if ((withNext || after != null) && limit != null && limit == 0L) {
                    refuse("pagination.invalid_value", "param" to "limit", "value" to "0", "expected" to LIMIT_WITH_NEXT_EXPECTED)
                }
                val term = q.children["search"]?.scalar.orEmpty()
                val searchFields = rules.filterValues { it.kind == ListValueKind.STRING && it.format == null && "like" in it.ops }.$searchFields
                val search = if (term.isEmpty() || searchFields.isEmpty()) null else ListSearch(term, searchFields)
                ListQueryResult(ListQuery(filter, search, sorts, limit, offset, withMore, withNext, after), null)
            } catch (r: Refusal) {
                ListQueryResult(ListQuery(), r.refused)
            }

            /** The 400 body when `after` fails marker decode or sort match. */
            fun brokenMarker(raw: String): ListQueryError =
                ListQueryError("pagination.invalid_value", listOf("param" to "after", "value" to raw, "expected" to AFTER_EXPECTED))

            /** The 400 body when `withNext` or `after` is sent to a keyless list. */
            fun noIdentity(param: String): ListQueryError =
                ListQueryError("pagination.no_identity", listOf("param" to param))

            /** Append the object's identity fields (unless already named) ascending. */
            fun effectiveSort(sorts: List<ListSort>, identity: List<String>): List<ListSort> {
                val out = ArrayList<ListSort>(sorts.size + identity.size)
                val seen = HashSet<String>()
                for (s in sorts) {
                    out.add(s)
                    seen.add(s.field)
                }
                for (id in identity) {
                    if (seen.add(id)) out.add(ListSort(id, "asc"))
                }
                return out
            }

            private fun flag(q: QueryNode, param: String): Boolean {
                val s = q.children[param]?.scalar ?: return false
                return s == "1" || s.equals("true", ignoreCase = true)
            }

            private fun parseAfter(q: QueryNode, offset: Long?): String? {
                val node = q.children["after"] ?: return null
                val raw = node.scalar
                if (raw == null || raw.isEmpty()) {
                    refuse("pagination.invalid_value", "param" to "after", "value" to node.text(), "expected" to AFTER_EXPECTED)
                }
                if (offset != null) refuse("pagination.after_with_offset")
                return raw
            }

            private fun rejectBareFields(q: QueryNode, rules: Map<String, ListFilterRule>, fieldNames: Set<String>, reserved: Set<String>) {
                for ((key, value) in q.entries()) {
                    if (key in RESERVED || key in reserved) continue
                    if (key in rules) {
                        refuse("filter.bare_field", "field" to key, "expected" to "filter[" + key + "][eq]=" + (value.scalar ?: "<value>"))
                    }
                    if (key in fieldNames) {
                        refuse(
                            "filter.bare_field", "field" to key, "filterable" to false,
                            "expected" to "a filterable field — \"" + key + "\" is not @filterable", "allowed" to rules.keys.toList(),
                        )
                    }
                }
            }

            private fun pageBound(q: QueryNode, param: String): Long? {
                val text = q.children[param]?.text() ?: return null
                val n = if (text.isNotEmpty() && text.all { it in '0'..'9' }) text.toLongOrNull() else null
                if (n != null && n <= MAX_SAFE_INTEGER) return n
                refuse("pagination.invalid_value", "param" to param, "value" to text, "expected" to PAGINATION_EXPECTED)
            }

            private fun parseNode(node: QueryNode, rules: Map<String, ListFilterRule>, depth: Int$elsewhereDecl): FilterNode? {
                if (depth > MAX_NESTING) refuse("filter.nesting_too_deep", "limit" to MAX_NESTING)
                val parts = mutableListOf<FilterNode>()
                for ((key, value) in node.entries()) {
                    if (key == "or" || key == "and") {
                        if (!value.isMap) refuse("invalid_filter_value", "field" to key)
                        val subs = value.entries().mapNotNull { (_, branch) ->
                            if (!branch.isMap) refuse("invalid_filter_value", "field" to key)
                            parseNode(branch, rules, depth + 1$elsewhereArg)
                        }
                        if (subs.size == 1) parts.add(subs[0])
                        else if (subs.size > 1) parts.add(if (key == "or") FilterOr(subs) else FilterAnd(subs))
                        continue
                    }
                    val rule = rules[key] ?: refuse("invalid_filter_field", "field" to key, "allowed" to rules.keys.toList()$elsewhereMessage)
                    if (value.isMap) {
                        for ((op, operand) in value.entries()) parts.add(leaf(key, rule, op, operand.text()))
                    } else {
                        parts.add(leaf(key, rule, "eq", value.text()))
                    }
                }
                return if (parts.size > 1) FilterAnd(parts) else parts.firstOrNull()
            }

            private fun leaf(field: String, rule: ListFilterRule, op: String, operand: String): FilterLeaf {
                if (op !in rule.ops) refuse("invalid_filter_op", "field" to field, "op" to op, "allowed" to rule.ops)
                return when (op) {
                    "in" -> {
                        val list = operand.split(',').map { value(it.trim(), rule, field, op) }
                        if (list.size > MAX_IN_LIST) refuse("filter.in_too_large", "field" to field, "limit" to MAX_IN_LIST)
                        FilterLeaf($leafField, op, list)
                    }
                    "like" -> {
                        if (operand.startsWith("%") && !rule.leadingWildcard) refuse("filter.leading_wildcard_disallowed", "field" to field)
                        FilterLeaf($leafField, op, operand)
                    }
                    "isNull" -> FilterLeaf($leafField, op, asBoolean(operand, field, op))
                    else -> FilterLeaf($leafField, op, value(operand, rule, field, op))
                }
            }

            private fun invalid(field: String, op: String, expected: String, vararg extra: Pair<String, Any>): Nothing =
                refuse("invalid_filter_value", "field" to field, "op" to op, "expected" to expected, *extra)

            private fun value(s: String, rule: ListFilterRule, field: String, op: String): Any {
                val members = rule.enumValues
                if (members != null && s !in members) invalid(field, op, "one of: " + members.joinToString(", "), "allowed" to members)
                val format = rule.format
                if (format != null) {
                    return ValueFormat.canonical(format, s, rule.instant) ?: run {
                        if (format == ValueFormat.TIMESTAMP && ValueFormat.looksLikeUnencodedPlus(s)) {
                            invalid(field, op, ValueFormat.expected(format), "hint" to ValueFormat.PLUS_HINT)
                        }
                        invalid(field, op, ValueFormat.expected(format))
                    }
                }
                return when (rule.kind) {
                    ListValueKind.BOOLEAN -> asBoolean(s, field, op)
                    ListValueKind.NUMBER -> number(s.trim(), rule, field, op)
                    ListValueKind.DATETIME -> if (ValueFormat.anyTemporal(s)) s else invalid(field, op, "date, time or timestamp (ISO 8601)")
                    ListValueKind.STRING -> s
                }
            }

            private fun number(t: String, rule: ListFilterRule, field: String, op: String): Any {
                var whole = if (rule.integer) t.toLongOrNull() else null
                if (whole == null) {
                    val n = t.toDoubleOrNull()?.takeIf { it.isFinite() && NUMBER.matches(t) } ?: invalid(field, op, "number")
                    if (!rule.integer) return n
                    if (Math.floor(n) != n || n < Long.MIN_VALUE.toDouble() || n > Long.MAX_VALUE.toDouble()) invalid(field, op, INTEGER_EXPECTED)
                    whole = n.toLong()
                }
                if (rule.int32 && whole !in Int.MIN_VALUE.toLong()..Int.MAX_VALUE.toLong()) invalid(field, op, INTEGER_EXPECTED)
                return whole
            }

            private val NUMBER = Regex("[+-]?([0-9]+(\\.[0-9]*)?|\\.[0-9]+)([eE][+-]?[0-9]+)?")

            private fun asBoolean(s: String, field: String, op: String): Boolean = when (s) {
                "true", "1" -> true
                "false", "0" -> false
                else -> invalid(field, op, "boolean")
            }
                """
            )
            w.blank()
            if (withModelNames) {
                w.text(
                    """
                private fun message(text: String?): Array<Pair<String, Any>> =
                    if (text == null) emptyArray() else arrayOf("message" to text)
                    """
                )
                w.blank()
            }
            w.block("private fun parseSorts(spec: String, sortRules: Map<String, ListSortRule>$elsewhereDecl): List<ListSort> {") {
                w.text(
                    """
                val parts = spec.split(',')
                if (parts.size > MAX_SORT_KEYS) {
                    refuse("sort.too_many_keys", "limit" to MAX_SORT_KEYS)
                }
                val out = ArrayList<ListSort>(parts.size)
                val seen = HashSet<String>()
                    """
                )
                w.block("for (part in parts) {") {
                    if (withTextSortCase) {
                        w.text(
                            """
                        val segs = part.split(':')
                        val field = segs[0]
                        val rule = sortRules[field]
                        if (rule == null || segs.size > 3) {
                            refuse("invalid_sort", "field" to field, "expected" to SORT_EXPECTED, "allowed" to sortRules.keys.toList()$sortMessage)
                        }
                        val order = if (segs.size >= 2) segs[1].lowercase() else rule.defaultOrder ?: "asc"
                        if (order != "asc" && order != "desc") {
                            refuse("invalid_sort", "field" to field, "expected" to SORT_EXPECTED, "allowed" to sortRules.keys.toList())
                        }
                        val textCase = if (segs.size == 3) {
                            val mode = segs[2]
                            if ((mode != "insensitive" && mode != "sensitive") || mode !in rule.textSortCases) {
                                refuse("invalid_sort", "field" to field, "expected" to SORT_EXPECTED, "allowed" to sortRules.keys.toList())
                            }
                            mode
                        } else null
                        if (!seen.add(field)) {
                            refuse("invalid_sort", "field" to field, "expected" to "each field at most once", "allowed" to sortRules.keys.toList())
                        }
                        out.add(ListSort($leafField, order, textCase))
                            """
                        )
                    } else {
                        w.text(
                            """
                        val field = part.substringBefore(':')
                        val rule = sortRules[field]
                        val order = if (':' in part) part.substringAfter(':').lowercase() else rule?.defaultOrder ?: "asc"
                        if (rule == null || (order != "asc" && order != "desc")) {
                            refuse("invalid_sort", "field" to field, "expected" to SORT_EXPECTED, "allowed" to sortRules.keys.toList()$sortMessage)
                        }
                        if (!seen.add(field)) {
                            refuse("invalid_sort", "field" to field, "expected" to "each field at most once", "allowed" to sortRules.keys.toList())
                        }
                        out.add(ListSort($leafField, order))
                            """
                        )
                    }
                }
                w.line("return out")
            }
        }
        w.blank()
        w.text(
            """
        /**
         * Opaque keyset pagination marker and additive list-page envelope.
         * Payload: UTF-8 JSON `{"s":[[field,order],...],"v":[val,...]}` as paddingless base64url.
         */
            """
        )
        w.block("object ListMarker {") {
            w.block("fun encode(sorts: List<ListSort>, values: List<Any?>): String {") {
                w.text(
                    """
                val sb = StringBuilder(64)
                sb.append("{\"s\":[")
                    """
                )
                w.block("for (i in sorts.indices) {") {
                    w.line("if (i > 0) sb.append(',')")
                    if (withTextSortCase) {
                        w.text(
                            """
                        sb.append('[')
                        appendJsonString(sb, sorts[i].field)
                        sb.append(',')
                        appendJsonString(sb, sorts[i].order)
                        val tc = sorts[i].textCase
                        if (tc != null) {
                            sb.append(',')
                            appendJsonString(sb, tc)
                        }
                        sb.append(']')
                            """
                        )
                    } else {
                        w.text(
                            """
                        sb.append('[')
                        appendJsonString(sb, sorts[i].field)
                        sb.append(',')
                        appendJsonString(sb, sorts[i].order)
                        sb.append(']')
                            """
                        )
                    }
                }
                w.text(
                    """
                sb.append("],\"v\":[")
                for (i in values.indices) {
                    if (i > 0) sb.append(',')
                    appendJsonScalar(sb, values[i])
                }
                sb.append("]}")
                return Base64.getUrlEncoder().withoutPadding().encodeToString(sb.toString().toByteArray(Charsets.UTF_8))
                    """
                )
            }
            w.blank()
            w.block("fun decode(raw: String, expectedSort: List<ListSort>, nonNullFields: Set<String>): List<Any?>? {") {
                w.text(
                    """
                if (raw.isEmpty() || !raw.all { it in 'A'..'Z' || it in 'a'..'z' || it in '0'..'9' || it == '-' || it == '_' }) return null
                val text = try {
                    String(Base64.getUrlDecoder().decode(raw), Charsets.UTF_8)
                } catch (_: IllegalArgumentException) {
                    return null
                }
                val parsed = JsonReader(text).parseRootObject() ?: return null
                if (parsed.size != 2 || !parsed.containsKey("s") || !parsed.containsKey("v")) return null
                val sList = parsed["s"] as? List<*> ?: return null
                val vList = parsed["v"] as? List<*> ?: return null
                if (sList.size != expectedSort.size || vList.size != expectedSort.size) return null
                    """
                )
                w.block("for (i in expectedSort.indices) {") {
                    w.line("val pair = sList[i] as? List<*> ?: return null")
                    if (withTextSortCase) {
                        w.text(
                            """
                        val expectedTc = expectedSort[i].textCase
                        val expectedSize = if (expectedTc != null) 3 else 2
                        if (pair.size != expectedSize || pair[0] != expectedSort[i].field || pair[1] != expectedSort[i].order) return null
                        if (expectedTc != null && pair[2] != expectedTc) return null
                            """
                        )
                    } else {
                        w.line("if (pair.size != 2 || pair[0] != expectedSort[i].field || pair[1] != expectedSort[i].order) return null")
                    }
                    w.text(
                        """
                    val v = vList[i]
                    if (v is List<*> || v is Map<*, *>) return null
                    if (v == null && expectedSort[i].field in nonNullFields) return null
                        """
                    )
                }
                w.line("return vList")
            }
            w.blank()
            w.text(
                """
            fun pageBody(rows: Any, total: Long?, more: Boolean?, includeNext: Boolean, next: String?): Any {
                if (total == null && more == null && !includeNext) return rows
                val body = LinkedHashMap<String, Any?>()
                body["rows"] = rows
                if (total != null) body["total"] = total
                if (more != null) body["more"] = more
                if (includeNext) body["next"] = next
                return body
            }

            private fun appendJsonScalar(sb: StringBuilder, v: Any?) {
                when (v) {
                    null -> sb.append("null")
                    is Boolean -> sb.append(if (v) "true" else "false")
                    is Number -> sb.append(v.toString())
                    else -> appendJsonString(sb, v.toString())
                }
            }

            private fun appendJsonString(sb: StringBuilder, s: String) {
                sb.append('"')
                for (c in s) {
                    when (c) {
                        '"' -> sb.append("\\\"")
                        '\\' -> sb.append("\\\\")
                        '\b' -> sb.append("\\b")
                        '\u000C' -> sb.append("\\f")
                        '\n' -> sb.append("\\n")
                        '\r' -> sb.append("\\r")
                        '\t' -> sb.append("\\t")
                        else -> if (c.code < 0x20) sb.append("\\u%04x".format(c.code)) else sb.append(c)
                    }
                }
                sb.append('"')
            }

            private class JsonReader(private val s: String) {
                private var pos = 0

                fun parseRootObject(): Map<String, Any?>? {
                    skipWs()
                    val obj = readObject() ?: return null
                    skipWs()
                    return if (pos == s.length) obj else null
                }

                private fun skipWs() {
                    while (pos < s.length && (s[pos] == ' ' || s[pos] == '\t' || s[pos] == '\r' || s[pos] == '\n')) pos++
                }

                private fun readValue(): Any? {
                    skipWs()
                    if (pos >= s.length) return INVALID
                    return when (s[pos]) {
                        '{' -> readObject() ?: INVALID
                        '[' -> readArray() ?: INVALID
                        '"' -> readString() ?: INVALID
                        't' -> if (s.startsWith("true", pos)) true.also { pos += 4 } else INVALID
                        'f' -> if (s.startsWith("false", pos)) false.also { pos += 5 } else INVALID
                        'n' -> if (s.startsWith("null", pos)) null.also { pos += 4 } else INVALID
                        else -> readNumber()
                    }
                }

                private fun readObject(): Map<String, Any?>? {
                    if (pos >= s.length || s[pos] != '{') return null
                    pos++
                    skipWs()
                    val out = LinkedHashMap<String, Any?>()
                    if (pos < s.length && s[pos] == '}') {
                        pos++
                        return out
                    }
                    while (true) {
                        skipWs()
                        val key = readString() ?: return null
                        skipWs()
                        if (pos >= s.length || s[pos] != ':') return null
                        pos++
                        val v = readValue()
                        if (v === INVALID) return null
                        out[key] = v
                        skipWs()
                        if (pos >= s.length) return null
                        if (s[pos] == '}') {
                            pos++
                            return out
                        }
                        if (s[pos] != ',') return null
                        pos++
                    }
                }

                private fun readArray(): List<Any?>? {
                    if (pos >= s.length || s[pos] != '[') return null
                    pos++
                    skipWs()
                    val out = ArrayList<Any?>()
                    if (pos < s.length && s[pos] == ']') {
                        pos++
                        return out
                    }
                    while (true) {
                        val v = readValue()
                        if (v === INVALID) return null
                        out.add(v)
                        skipWs()
                        if (pos >= s.length) return null
                        if (s[pos] == ']') {
                            pos++
                            return out
                        }
                        if (s[pos] != ',') return null
                        pos++
                    }
                }

                private fun readString(): String? {
                    if (pos >= s.length || s[pos] != '"') return null
                    pos++
                    val sb = StringBuilder()
                    while (pos < s.length) {
                        val c = s[pos++]
                        if (c == '"') return sb.toString()
                        if (c.code < 0x20) return null
                        if (c == '\\') {
                            if (pos >= s.length) return null
                            when (val e = s[pos++]) {
                                '"' -> sb.append('"')
                                '\\' -> sb.append('\\')
                                '/' -> sb.append('/')
                                'b' -> sb.append('\b')
                                'f' -> sb.append('\u000C')
                                'n' -> sb.append('\n')
                                'r' -> sb.append('\r')
                                't' -> sb.append('\t')
                                'u' -> {
                                    if (pos + 4 > s.length) return null
                                    val code = s.substring(pos, pos + 4).toIntOrNull(16) ?: return null
                                    sb.append(code.toChar())
                                    pos += 4
                                }
                                else -> return null
                            }
                        } else {
                            sb.append(c)
                        }
                    }
                    return null
                }

                private fun readNumber(): Any {
                    val start = pos
                    if (pos < s.length && s[pos] == '-') pos++
                    if (pos >= s.length || s[pos] !in '0'..'9') return INVALID
                    if (s[pos] == '0') pos++ else while (pos < s.length && s[pos] in '0'..'9') pos++
                    var isFloat = false
                    if (pos < s.length && s[pos] == '.') {
                        isFloat = true
                        pos++
                        if (pos >= s.length || s[pos] !in '0'..'9') return INVALID
                        while (pos < s.length && s[pos] in '0'..'9') pos++
                    }
                    if (pos < s.length && (s[pos] == 'e' || s[pos] == 'E')) {
                        isFloat = true
                        pos++
                        if (pos < s.length && (s[pos] == '+' || s[pos] == '-')) pos++
                        if (pos >= s.length || s[pos] !in '0'..'9') return INVALID
                        while (pos < s.length && s[pos] in '0'..'9') pos++
                    }
                    val token = s.substring(start, pos)
                    return if (!isFloat) {
                        token.toLongOrNull() ?: token.toDoubleOrNull()?.takeIf { it.isFinite() } ?: INVALID
                    } else {
                        token.toDoubleOrNull()?.takeIf { it.isFinite() } ?: INVALID
                    }
                }

                companion object {
                    private val INVALID = Any()
                }
            }
                """
            )
        }
        w.blank()
        w.text(
            """
        /** The text forms an operand may take, and the form it is carried in once accepted. */
        object ValueFormat {
            const val TIMESTAMP = "timestamp"
            const val PLUS_HINT = "a \"+\" in a query string decodes to a space: URL-encode the offset's \"+\" as %2B, or use Z for UTC"

            private const val MAX_INTEGER_DIGITS = 131072
            private const val MAX_FRACTION_DIGITS = 16383
            private const val TIME_PATTERN = "(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d{1,9})?)?"

            private val DATE = Regex("(\\d{4})-(\\d{2})-(\\d{2})")
            private val TIME = Regex(TIME_PATTERN)
            private val DATE_TIME = Regex("(\\d{4}-\\d{2}-\\d{2})(?:[T ](" + TIME_PATTERN + ")(Z|[+-](?:[01]\\d|2[0-3]):?[0-5]\\d)?)?", RegexOption.IGNORE_CASE)
            private val UUID_TEXT = Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", RegexOption.IGNORE_CASE)
            private val DECIMAL = Regex("-?(0|[1-9][0-9]*)(\\.[0-9]+)?([eE][+-]?[0-9]+)?")
            private val DURATION = Regex("[-+]?P(?!$)(?:\\d+W)?(?:\\d+D)?(?:T(?=\\d)(?:\\d+H)?(?:\\d+M)?(?:\\d+(?:\\.\\d+)?S)?)?")
            private val SPACE_FOR_PLUS = Regex("\\d{4}-\\d{2}-\\d{2}[Tt ]\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)? \\d{2}(?::?\\d{2})?")

            fun expected(format: String): String = when (format) {
                "date" -> "date (YYYY-MM-DD)"
                "time" -> "time (HH:MM[:SS[.fff]])"
                TIMESTAMP -> "timestamp (YYYY-MM-DD[THH:MM[:SS[.fff]]][Z|±HH:MM])"
                "uuid" -> "uuid (8-4-4-4-12 hex)"
                "decimal" -> "decimal number (digits, optional fraction, optional exponent)"
                else -> "duration (ISO 8601, e.g. PT1H30M; no years or months)"
            }

            /** The accepted operand in its carried form, or null when [s] is not of [format]. */
            fun canonical(format: String, s: String, instant: Boolean): String? = when (format) {
                "date" -> s.takeIf { isDate(it) }
                "time" -> s.takeIf { TIME.matches(it) }
                TIMESTAMP -> timestamp(s, instant)
                "uuid" -> s.takeIf { UUID_TEXT.matches(it) }
                "decimal" -> decimal(s)
                else -> s.takeIf { DURATION.matches(it) }
            }

            fun anyTemporal(s: String): Boolean = isDate(s) || TIME.matches(s) || timestamp(s, false) != null

            fun looksLikeUnencodedPlus(s: String): Boolean = SPACE_FOR_PLUS.matches(s)

            private fun isDate(s: String): Boolean =
                DATE.matches(s) && !s.startsWith("0000") && runCatching { LocalDate.parse(s) }.isSuccess

            private fun decimal(s: String): String? {
                if (!DECIMAL.matches(s)) return null
                val v = runCatching { BigDecimal(s).stripTrailingZeros() }.getOrNull() ?: return null
                if (v.signum() == 0) return "0"
                if (v.precision().toLong() - v.scale() > MAX_INTEGER_DIGITS || v.scale() > MAX_FRACTION_DIGITS) return null
                return v.toPlainString()
            }

            /** An instant column reads any form as UTC; a wall-clock one keeps the text unless it names a zone. */
            private fun timestamp(s: String, instant: Boolean): String? {
                val m = DATE_TIME.matchEntire(s) ?: return null
                val (date, time, zone) = m.destructured
                if (!isDate(date)) return null
                if (!instant && zone.isEmpty()) return s
                val canonicalAlready = zone == "Z" && s.length >= 20 && s[10] == 'T'
                if (canonicalAlready) return s
                val local = LocalDateTime.of(LocalDate.parse(date), if (time.isEmpty()) LocalTime.MIDNIGHT else LocalTime.parse(time))
                val offset = when {
                    zone.isEmpty() || zone.equals("z", ignoreCase = true) -> ZoneOffset.UTC
                    else -> ZoneOffset.of(if (zone.length == 5) zone.substring(0, 3) + ":" + zone.substring(3) else zone)
                }
                val utc = OffsetDateTime.of(local, offset).withOffsetSameInstant(ZoneOffset.UTC).toLocalDateTime()
                val millis = utc.nano / 1_000_000
                val fraction = if (millis == 0) "" else "." + millis.toString().padStart(3, '0').trimEnd('0')
                return "%04d-%02d-%02dT%02d:%02d:%02d".format(utc.year, utc.monthValue, utc.dayOfMonth, utc.hour, utc.minute, utc.second) + fraction + "Z"
            }

            fun instant(s: String): Instant = Instant.parse(s)

            /** A wall-clock operand as sent (a bare date is its midnight), or the UTC form of a zoned one. */
            fun localDateTime(s: String): LocalDateTime {
                val text = s.removeSuffix("Z").uppercase().replace(' ', 'T')
                return if (text.length == 10) LocalDate.parse(text).atStartOfDay() else LocalDateTime.parse(text)
            }
        }

        /** The query string as qs reads it: bracketed keys nest, a repeated key collects its values. */
        private class QueryNode {
            val values = mutableListOf<String>()
            val children = LinkedHashMap<String, QueryNode>()
            val isMap: Boolean get() = children.isNotEmpty()
            val scalar: String? get() = if (isMap) null else values.singleOrNull()

            fun text(): String = if (isMap) "[object Object]" else values.joinToString(",")

            /** Array-index keys first in numeric order, then the rest in the order sent. */
            fun entries(): List<Pair<String, QueryNode>> {
                val (indexed, named) = children.entries.map { it.key to it.value }.partition { isIndex(it.first) }
                return indexed.sortedBy { it.first.toLong() } + named
            }

            private fun isIndex(k: String): Boolean =
                k.length in 1..10 && k.all { it in '0'..'9' } && (k == "0" || k[0] != '0') && k.toLong() < 4294967295L

            companion object {
                fun parse(raw: String?): QueryNode {
                    val root = QueryNode()
                    for (pair in raw.orEmpty().removePrefix("?").split('&')) {
                        if (pair.isEmpty()) continue
                        val eq = pair.indexOf('=')
                        val path = keyPath(decode(if (eq < 0) pair else pair.substring(0, eq)))
                        if (path[0].isEmpty()) continue
                        var node = root
                        for (segment in path) node = node.children.getOrPut(segment) { QueryNode() }
                        node.values.add(if (eq < 0) "" else decode(pair.substring(eq + 1)))
                    }
                    return root
                }

                private fun keyPath(key: String): List<String> {
                    var open = key.indexOf('[')
                    if (open <= 0) return listOf(key)
                    val path = mutableListOf(key.substring(0, open))
                    while (open < key.length && key[open] == '[') {
                        val close = key.indexOf(']', open + 1)
                        if (close < 0) break
                        path.add(key.substring(open + 1, close))
                        open = close + 1
                    }
                    if (open < key.length) path[path.lastIndex] = path.last() + key.substring(open)
                    return path
                }

                /**
                 * `%XX` is a byte (runs decode as UTF-8), `+` a space, and a `%` without two hex digits
                 * stays as written, where `URLDecoder` would throw.
                 */
                private fun decode(raw: String): String {
                    if ('%' !in raw && '+' !in raw) return raw
                    val out = StringBuilder(raw.length)
                    val bytes = java.io.ByteArrayOutputStream()
                    fun flush() {
                        if (bytes.size() > 0) out.append(bytes.toString(Charsets.UTF_8.name())).also { bytes.reset() }
                    }
                    var i = 0
                    while (i < raw.length) {
                        val c = raw[i]
                        val hex = if (c == '%' && i + 2 < raw.length) raw.substring(i + 1, i + 3) else ""
                        if (hex.length == 2 && hex.all { Character.digit(it, 16) >= 0 && it.code < 128 }) {
                            bytes.write(hex.toInt(16))
                            i += 3
                            continue
                        }
                        flush()
                        out.append(if (c == '+') ' ' else c)
                        i++
                    }
                    flush()
                    return out.toString()
                }
            }
        }
            """
        )
        return w.toString()
    }
}
