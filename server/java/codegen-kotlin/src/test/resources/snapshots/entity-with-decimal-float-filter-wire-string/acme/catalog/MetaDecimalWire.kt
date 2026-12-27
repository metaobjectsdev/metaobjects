package acme.catalog

import com.fasterxml.jackson.core.JsonGenerator
import com.fasterxml.jackson.core.JsonParser
import com.fasterxml.jackson.core.JsonToken
import com.fasterxml.jackson.databind.BeanProperty
import com.fasterxml.jackson.databind.DeserializationContext
import com.fasterxml.jackson.databind.JsonDeserializer
import com.fasterxml.jackson.databind.JsonMappingException
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.SerializerProvider
import com.fasterxml.jackson.databind.deser.ContextualDeserializer
import com.fasterxml.jackson.databind.deser.std.StdDeserializer
import com.fasterxml.jackson.databind.exc.InvalidFormatException
import com.fasterxml.jackson.databind.ser.std.StdSerializer
import java.math.BigDecimal
import java.math.MathContext
import java.math.RoundingMode

/**
 * GENERATED (ADR-0019 Amendment 1) — Change the model and run mvn metaobjects:generate. A hand edit here is not merged, and mvn metaobjects:verify fails on it. The decimal wire rule: a decimal is
 * written as a canonical string (plain notation, no trailing fraction zeros, zero as "0"),
 * and read from a string or number in the JSON-number grammar, exactly, never through a
 * binary float. Dependency-free (Jackson only).
 */
internal object MetaDecimalWire {
    private val JSON_NUMBER = Regex("-?(0|[1-9][0-9]*)(\\.[0-9]+)?([eE][+-]?[0-9]+)?")
    private const val MAX_INTEGER_DIGITS = 131072
    private const val MAX_FRACTION_DIGITS = 16383
    private const val SQLITE_SIGNIFICANT_DIGITS = 15

    /** The canonical string of a decimal: plain notation, no trailing fraction zeros, zero as "0". */
    fun format(value: BigDecimal?): String? {
        if (value == null) return null
        if (value.signum() == 0) return "0"
        return value.stripTrailingZeros().toPlainString()
    }

    /** Strict read of a decimal string (the JSON-number grammar; an exponent is allowed). */
    fun parse(text: String?): BigDecimal {
        require(text != null && JSON_NUMBER.matches(text)) { "not a decimal: " + text }
        val value = try {
            BigDecimal(text)
        } catch (e: NumberFormatException) {
            throw IllegalArgumentException("decimal out of range: " + text)
        }
        return checkRange(value, text)
    }

    /** A filter operand: parsed exactly, the same grammar as a body value. */
    fun parseFilterOperand(text: String): BigDecimal = parse(text)

    /** A JSON number token already parsed as a decimal (never a double). */
    fun fromJsonNumber(value: BigDecimal): BigDecimal = checkRange(value, value.toString())

    /** A decimal from a JSON node: a string or a number, anything else is rejected. */
    fun fromNode(node: JsonNode): BigDecimal {
        if (node.isTextual) return parse(node.asText())
        if (node.isNumber) return fromJsonNumber(node.decimalValue())
        throw IllegalArgumentException("not a decimal: " + node)
    }

    /** SQLite keeps a REAL: a stored double reads at 15 significant digits, so 0.1 + 0.2 reads 0.3. */
    fun fromDouble15(value: Double): BigDecimal {
        require(!value.isNaN() && !value.isInfinite()) { "not a finite decimal: " + value }
        if (value == 0.0) return BigDecimal.ZERO
        val rounded = BigDecimal(value).round(MathContext(SQLITE_SIGNIFICANT_DIGITS, RoundingMode.HALF_EVEN))
        return if (rounded.signum() == 0) BigDecimal.ZERO else rounded.stripTrailingZeros()
    }

    /** True when [value] fits decimal(precision, scale): at most scale fraction digits and precision - scale integer digits. */
    fun fits(value: BigDecimal?, precision: Int, scale: Int): Boolean {
        if (value == null || value.signum() == 0) return true
        val stripped = value.stripTrailingZeros()
        val integerDigits = maxOf(0L, stripped.precision().toLong() - stripped.scale())
        val fractionDigits = maxOf(0, stripped.scale())
        return fractionDigits <= scale && integerDigits <= precision.toLong() - scale
    }

    private fun checkRange(value: BigDecimal, shown: String): BigDecimal {
        if (value.signum() == 0) return BigDecimal.ZERO
        val stripped = value.stripTrailingZeros()
        val integerDigits = stripped.precision().toLong() - stripped.scale()
        require(integerDigits <= MAX_INTEGER_DIGITS && stripped.scale() <= MAX_FRACTION_DIGITS) {
            "decimal out of range: " + shown
        }
        return value
    }

    /**
     * The Zod-style code for a binding failure: a decimal over its precision/scale or range is too_big, an
     * unknown enum member invalid_value, a malformed date/time/uuid/uri invalid_format, anything else (a
     * wrong JSON type, an unparseable value) invalid_type.
     */
    fun failureCode(failure: Throwable): String {
        var t: Throwable? = failure
        while (t != null) {
            val message = t.message
            if (t is InvalidFormatException) {
                val target = t.targetType
                if (target != null) {
                    if (target.isEnum) return "invalid_value"
                    val n = target.name
                    if (n.startsWith("java.time.") || n == "java.util.UUID" || n == "java.net.URI" ||
                        n == "java.net.URL" || n == "java.util.Date") return "invalid_format"
                }
                if (message != null && message.contains(": decimal out of range: ")) return "too_big"
            }
            if (t is IllegalArgumentException && message != null && message.startsWith("decimal out of range: ")) return "too_big"
            t = if (t.cause === t) null else t.cause
        }
        return "invalid_type"
    }

    /**
     * The validation envelope for a request body Jackson could not read: one issue whose path is every property
     * Jackson was binding (empty when the body as a whole cannot be read), plus the last field name as `field`.
     */
    fun unreadableBody(failure: Throwable): Map<String, Any> {
        val path = ArrayList<Any>()
        var t: Throwable? = failure
        while (t != null) {
            if (t is JsonMappingException && t.path.isNotEmpty()) {
                for (ref in t.path) {
                    if (ref.fieldName != null) path.add(ref.fieldName) else if (ref.index >= 0) path.add(ref.index)
                }
                break
            }
            t = if (t.cause === t) null else t.cause
        }
        val message = if (path.isEmpty()) "request body is not readable" else "field '" + path[path.size - 1] + "' is not a valid value"
        val issue = linkedMapOf<String, Any>("code" to failureCode(failure), "path" to path, "message" to message)
        val out = LinkedHashMap<String, Any>()
        out["error"] = "validation"
        out["issues"] = listOf(issue)
        val field = path.lastOrNull { it is String }
        if (field != null) out["field"] = field
        return out
    }

    /** Writes a decimal as its canonical string. */
    class Serializer : StdSerializer<BigDecimal>(BigDecimal::class.java) {
        override fun serialize(value: BigDecimal, gen: JsonGenerator, provider: SerializerProvider) {
            gen.writeString(format(value))
        }
    }

    /**
     * The `@precision` and `@scale` a decimal inside a value object declares. [Deserializer] reads it
     * from the property it is bound to and refuses, with a 400, a value the field cannot hold
     * (more fraction digits than [scale], or more integer digits than precision - scale). Trailing
     * zeros do not count and nothing is rounded.
     */
    @Retention(AnnotationRetention.RUNTIME)
    @Target(AnnotationTarget.VALUE_PARAMETER, AnnotationTarget.PROPERTY, AnnotationTarget.FIELD)
    annotation class Declared(val precision: Int, val scale: Int)

    /**
     * Reads a decimal from a string or a number, exactly; anything else is a 400-shaped mapping
     * error. A property carrying [Declared] is also range-checked against it.
     */
    class Deserializer(private val precision: Int? = null, private val scale: Int = 0) :
        StdDeserializer<BigDecimal>(BigDecimal::class.java), ContextualDeserializer {
        override fun createContextual(ctxt: DeserializationContext, property: BeanProperty?): JsonDeserializer<*> {
            val declared = property?.getAnnotation(Declared::class.java) ?: return this
            return Deserializer(declared.precision, declared.scale)
        }

        override fun deserialize(p: JsonParser, ctxt: DeserializationContext): BigDecimal? {
            val token = p.currentToken()
            try {
                val value = when (token) {
                    JsonToken.VALUE_STRING -> parse(p.text)
                    JsonToken.VALUE_NUMBER_INT, JsonToken.VALUE_NUMBER_FLOAT -> fromJsonNumber(p.decimalValue)
                    else -> return ctxt.handleUnexpectedToken(BigDecimal::class.java, p) as BigDecimal?
                }
                require(precision == null || fits(value, precision, scale)) { "decimal out of range: " + value }
                return value
            } catch (e: IllegalArgumentException) {
                return ctxt.handleWeirdStringValue(BigDecimal::class.java, p.text, "%s", e.message) as BigDecimal?
            }
        }
    }
}
