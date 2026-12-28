package com.metaobjects.generator.kotlin

import com.metaobjects.generator.kotlin.writer.KotlinWriter

/**
 * How generated Kotlin keeps a credential to itself: the `stripCredentials` helper a controller and
 * a service-routes file send their rows through, and the data class `toString` that leaves it out.
 */
object KotlinRedaction {

    internal const val SQLITE_PREFIX_LINE: String =
        "val sqlitePrefix = Regex(\"^(?:\\\\[SQLITE_CONSTRAINT_(FOREIGNKEY|UNIQUE|PRIMARYKEY|CHECK|NOTNULL)]|(?:\\\\[SQLITE_CONSTRAINT] [^\\\\n(]*\\\\()?(FOREIGN KEY|UNIQUE|PRIMARY KEY|CHECK|NOT NULL) constraint failed(?::|\\\\)|\\$))\")"

    /**
     * #484: the file-private helper every redaction goes through. The data class carries no wire annotation
     * for a credential, so its JSON key is whatever the host's ObjectMapper makes of the property: a naming
     * strategy (`SNAKE_CASE` writes `pinHash` as `pin_hash`), a mixin, a `@JsonProperty`. The key is READ from
     * that mapper's serialization contract, never re-derived from the property name, and cached per row
     * class. A contract that cannot be read (a custom serializer, a credential the class declares but the
     * contract has no property for) refuses the response (throws, 500) instead of sending it unstripped.
     * As a second line of defence any key spelling a credential ignoring case, `_` and `-` is removed too.
     */
    fun writeStripCredentials(w: KotlinWriter) {
        w.text(
            """
            /** GENERATED — #484: the wire keys of each row class's credentials, read once from the mapper's contract. */
            private val credentialWireKeys = java.util.concurrent.ConcurrentHashMap<Triple<ObjectMapper, Class<*>, List<String>>, Set<String>>()

            /**
             * GENERATED — #484: [row] as a JSON tree with its credential properties [hidden] removed, under the keys
             * [mapper] actually writes them with (a naming strategy, mixin or @JsonProperty is honoured), plus any key
             * that spells one ignoring case, `_` and `-`. Throws rather than send a row it cannot strip.
             */
            private fun stripCredentials(mapper: ObjectMapper, row: Any, vararg hidden: String): com.fasterxml.jackson.databind.node.ObjectNode {
                val node = mapper.valueToTree<com.fasterxml.jackson.databind.node.ObjectNode>(row)
                node.remove(credentialWireKeys.computeIfAbsent(Triple(mapper, row.javaClass, hidden.toList())) { credentialKeysOf(mapper, row.javaClass, hidden) })
                val spelled = hidden.map { normalizedKey(it) }.toSet()
                node.remove(node.fieldNames().asSequence().filter { normalizedKey(it) in spelled }.toList())
                return node
            }

            /** GENERATED — #484: the JSON keys [mapper] writes the credential properties [hidden] of [type] under. */
            private fun credentialKeysOf(mapper: ObjectMapper, type: Class<*>, hidden: Array<out String>): Set<String> {
                val desc: com.fasterxml.jackson.databind.BeanDescription = mapper.serializationConfig.introspect(mapper.constructType(type))
                val serializer = try {
                    mapper.serializerProviderInstance.findValueSerializer(type)
                } catch (e: com.fasterxml.jackson.databind.JsonMappingException) {
                    throw unstrippable(type, hidden.toList(), "the mapper has no serializer for it", e)
                }
                if (serializer !is com.fasterxml.jackson.databind.ser.std.BeanSerializerBase) {
                    throw unstrippable(type, hidden.toList(), "its serializer is not a bean serializer (a custom serializer?)", null)
                }
                val keys = HashSet<String>()
                for (name in hidden) {
                    val matched = desc.findProperties().filter { it.internalName == name }.map { it.name }
                    if (matched.isEmpty() && declaresMember(type, name) && name !in desc.ignoredPropertyNames) {
                        throw unstrippable(type, listOf(name), "the credential has no property in the mapper's contract", null)
                    }
                    keys += matched
                }
                return keys
            }

            private fun declaresMember(type: Class<*>, name: String): Boolean =
                generateSequence(type) { it.superclass }.takeWhile { it != Any::class.java }.any { c -> c.declaredFields.any { it.name == name } }

            private fun normalizedKey(key: String): String = key.replace("_", "").replace("-", "").lowercase()

            private fun unstrippable(type: Class<*>, credentials: List<String>, why: String, cause: Throwable?): IllegalStateException =
                IllegalStateException(
                    "cannot strip the credential " + credentials.joinToString(", ") { type.simpleName + "." + it } + " from a response: " + why +
                        ". Credential stripping reads the ObjectMapper's serialization contract; the response is refused rather than sent unstripped.",
                    cause,
                )
            """
        )
        w.blank()
    }

    /**
     * A data class `toString` without the properties [hidden], so a logged row or an exception that
     * quotes one never shows a credential. Writes nothing when no property is hidden.
     */
    fun writeToString(w: KotlinWriter, className: String, properties: List<String>, hidden: Collection<String>) {
        if (!hides(properties, hidden)) return
        w.doc("The value's text, without its credentials.")
        val shown = properties.filter { it !in hidden }.joinToString(", ") { "$it=\${${KotlinWriter.escapeName(it)}}" }
        w.line("override fun toString(): String =")
        w.indented { w.line("\"$className($shown)\"") }
    }

    /** Whether [writeToString] writes anything. */
    fun hides(properties: List<String>, hidden: Collection<String>): Boolean = properties.any { it in hidden }

    /**
     * The members a controller or a repository over a table that holds a credential carries. A driver's text can carry
     * the stored row (Postgres adds a `Detail: Failing row contains (...)` line), and both Exposed, which
     * logs every failed attempt itself, and Spring would log it. So the error is replaced INSIDE the
     * transaction block, before Exposed sees it. The replacement is a `java.sql.SQLException` with the
     * same SQLSTATE and vendor code (SQLite's generic code becomes the extended one for the constraint),
     * so Exposed still rolls back and retries, and a constraint handler still classifies it.
     */
    fun writeValueFree(w: KotlinWriter, subject: String) {
        w.doc(
            "Runs database calls so that an error leaves them without the driver's text, which can carry",
            "the stored row and with it a secret. It must run inside the transaction: Exposed logs a",
            "failed attempt itself.",
        )
        w.line("private inline fun <T> valueFree(write: () -> T): T =")
        w.indented { w.line("try { write() } catch (e: java.sql.SQLException) { throw valueFreeError(e) }") }.blank()
        w.doc(
            "The error to log in place of [e]: the entity, each exception's class, SQLSTATE and vendor",
            "code, and the original stack trace. An exception with no database error in it is the",
            "application's own and is returned as it is.",
        )
        w.open("private fun valueFreeError(e: Exception): Exception {")
        w.line("if (e is ValueFreeSqlException) return e")
        w.line("val chain = generateSequence<Throwable>(e) { if (it.cause === it) null else it.cause }.take(8).toList()")
        w.line("val errors = chain.filterIsInstance<java.sql.SQLException>()")
        w.indented { w.line(".flatMap { head -> generateSequence(head) { if (it.nextException === it) null else it.nextException }.take(8) }") }
        w.line("if (errors.isEmpty()) return e")
        w.open("val kinds = chain.joinToString(\"; \") { t ->")
        w.line("t.javaClass.name + if (t is java.sql.SQLException) \" (SQLSTATE \" + t.sqlState + \", code \" + t.errorCode + \")\" else \"\"")
        w.close("}")
        w.line("val state = errors.firstNotNullOfOrNull { it.sqlState?.ifEmpty { null } }")
        w.line("val code = errors.firstOrNull { it.errorCode != 0 }?.errorCode ?: 0")
        w.line(SQLITE_PREFIX_LINE)
        w.open("val sqliteCode = if (state == null && (code == 0 || code == 19)) {")
        w.open("errors.filter { it.cause !is java.sql.SQLException }.firstNotNullOfOrNull { sql ->")
        w.line("val m = sqlitePrefix.find(sql.message ?: \"\")")
        w.open("when (m?.groupValues?.get(1)?.ifEmpty { m.groupValues[2] }) {")
        w.line("\"FOREIGNKEY\", \"FOREIGN KEY\" -> 787")
        w.line("\"UNIQUE\", \"PRIMARYKEY\", \"PRIMARY KEY\" -> 2067")
        w.line("\"CHECK\" -> 275")
        w.line("\"NOTNULL\", \"NOT NULL\" -> 1299")
        w.line("else -> null")
        w.close("}")
        w.close("}")
        w.close("} else null")
        w.open("return ValueFreeSqlException(")
        w.line("\"$subject database call failed: \" + kinds + \". The driver's text is left out: it can carry a secret.\",")
        w.line("state,")
        w.line("sqliteCode ?: code,")
        w.close(").apply { stackTrace = e.stackTrace }")
        w.close("}").blank()
        w.line("private class ValueFreeSqlException(message: String, state: String?, code: Int) :")
        w.indented { w.line("java.sql.SQLException(message, state, code)") }.blank()
    }
}
