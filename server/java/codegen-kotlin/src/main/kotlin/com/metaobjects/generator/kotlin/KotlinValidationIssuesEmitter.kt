package com.metaobjects.generator.kotlin

import com.metaobjects.generator.util.GeneratorUtil
import com.metaobjects.generator.kotlin.writer.KotlinWriter
import com.metaobjects.generator.util.GeneratedFileWriter
import java.nio.file.Path

/**
 * Writes the per-package `MetaValidationIssues.kt` support file: the cross-port validation answer
 * `400 {"error": "validation", "issues": [{"code", "path", "message"}]}` a generated controller
 * collects into. `code` uses Zod's names (`invalid_type`, `too_small`, `too_big`, `invalid_format`,
 * `invalid_value`, `custom`), `path` is the field's wire name (nested members and indexes as further
 * elements, empty when the body as a whole cannot be read), `message` is this port's own wording.
 *
 * Generated source, so the generated controller imports nothing from MetaObjects at runtime; the
 * only dependencies are the jakarta validation API the controller already uses and the package's
 * generated `MetaDecimalWire` (which classifies a binding failure). Written by the controller
 * generator into every package it emits a controller into; the content is fixed.
 */
object KotlinValidationIssuesEmitter {

    /** File name (sans `.kt`) and the name of the `internal object` it declares. */
    const val FILE_NAME = "MetaValidationIssues"

    /** Write `MetaValidationIssues.kt` into [pkg] under [outRoot]. */
    fun write(pkg: String, outRoot: Path, withProvidedVos: Boolean = false) {
        val outFile = outRoot.resolve(pkg.replace('.', '/')).resolve("$FILE_NAME.kt")
        GeneratedFileWriter.write(outFile, render(pkg, withProvidedVos))
    }

    /** The file for [pkg]: its package line, the imports and the fixed body. */
    fun render(pkg: String, withProvidedVos: Boolean = false): String {
        val w = KotlinWriter().packageName(pkg)
        writeBody(w, withProvidedVos)
        return w.toString()
    }

    /** The file with no package line, for a caller that places it in a package of its own. */
    val BODY: String get() = render("")

    /**
     * The imports and the fixed body. No Kotlin string templates, so the snippet needs no `$`
     * escaping. When [withProvidedVos] is false (the default), output is byte-identical for
     * projects not using `@provided` value objects.
     */
    fun writeBody(w: KotlinWriter, withProvidedVos: Boolean = false) {
        w.use("com.fasterxml.jackson.annotation.JsonProperty")
        w.use("com.fasterxml.jackson.databind.JsonMappingException")
        w.use("jakarta.validation.ConstraintViolation")
        w.use("jakarta.validation.Path")
        w.use("java.lang.reflect.ParameterizedType")
        w.use("java.lang.reflect.Type")
        w.text(
            """
            /**
             * GENERATED — ${GeneratorUtil.EDIT_NOTE} The validation envelope a controller collects every issue into
             * before answering `400 {"error": "validation", "issues": [...]}`.
             */
            """
        )
        w.open("internal object MetaValidationIssues {")
        w.line("/** Collects issues; [body] is the response body. */")
        w.open("class Collector {")
        w.text(
            """
            private val issues = ArrayList<Map<String, Any>>()

            fun isEmpty(): Boolean = issues.isEmpty()

            fun add(code: String, path: List<Any>, message: String): Collector {
                issues.add(linkedMapOf("code" to code, "path" to ArrayList(path), "message" to message))
                return this
            }

            /** Every violation of a whole-bean validate, its path read from the violation after [prefix]. */
            fun addViolations(violations: Collection<ConstraintViolation<*>>, vararg prefix: Any): Collector {
                for (v in violations) add(codeOf(v), prefix.toList() + pathOf(v.propertyPath, v.rootBeanClass), v.message)
                return this
            }
            """
        )
        w.blank()
        if (withProvidedVos) {
            w.text(
                """
                /** Every violation of a single-property validateValue, preserving nested sub-paths (e.g. @provided VOs). */
                fun addAt(violations: Collection<ConstraintViolation<*>>, vararg path: Any): Collector {
                    for (v in violations) {
                        val full = pathOf(v.propertyPath, v.rootBeanClass)
                        val out = ArrayList<Any>(path.toList())
                        if (full.size > 1) out.addAll(full.subList(1, full.size))
                        add(codeOf(v), out, v.message)
                    }
                    return this
                }
                """
            )
        } else {
            w.text(
                """
                /** Every violation of a single-property validateValue, at exactly [path]. */
                fun addAt(violations: Collection<ConstraintViolation<*>>, vararg path: Any): Collector {
                    for (v in violations) add(codeOf(v), path.toList(), v.message)
                    return this
                }
                """
            )
        }
        w.blank()
        w.text(
            """
            /** Run [read]; a failure becomes an issue at [field] and yields null. */
            fun <T> bind(field: String, read: () -> T): T? =
                try {
                    read()
                } catch (e: Exception) {
                    add(MetaDecimalWire.failureCode(e), listOf(field), "field '" + field + "' is not a valid value")
                    null
                }

            /** A body that could not be bound as a whole: an issue at the field it names (skipped if already listed). */
            fun addFailure(failure: Throwable): Collector {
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
                if (issues.any { it["path"] == path }) return this
                val message = if (path.isEmpty()) "request body is not readable" else "field '" + path[path.size - 1] + "' is not a valid value"
                return add(MetaDecimalWire.failureCode(failure), path, message)
            }

            fun body(): Map<String, Any> = linkedMapOf("error" to "validation", "issues" to issues)
            """
        )
        w.close("}")
        w.blank()
        w.text(
            """
            /**
             * A path as wire elements, with array indexes and map keys. A member is named by its `@JsonProperty`
             * where it has one, found by following the path from [root]; otherwise by its property name.
             */
            fun pathOf(path: Path, root: Class<*>? = null): List<Any> {
                val out = ArrayList<Any>()
                var type: Type? = root
                for (node in path) {
                    if (node.isInIterable) {
                        val index = node.index
                        val key = node.key
                        if (index != null) out.add(index) else if (key != null) out.add(key.toString())
                        type = (type as? ParameterizedType)?.actualTypeArguments?.lastOrNull()
                    }
                    val name = node.name ?: continue
                    val owner = ((type as? ParameterizedType)?.rawType ?: type) as? Class<*>
                    val getter = "get" + name.replaceFirstChar { it.uppercaseChar() }
                    val methods = owner?.methods?.filter { it.parameterCount == 0 }.orEmpty()
                    val member = methods.firstOrNull { it.name == getter } ?: methods.firstOrNull { it.name == name }
                    out.add(member?.getAnnotation(JsonProperty::class.java)?.value?.takeIf { it.isNotEmpty() } ?: name)
                    type = member?.genericReturnType
                }
                return out
            }

            /** The Zod-style code for a Bean Validation violation, from the constraint's annotation. */
            """
        )
        w.open("fun codeOf(v: ConstraintViolation<*>): String {")
        w.line("val descriptor = v.constraintDescriptor")
        w.line("val value = v.invalidValue")
        w.line("val attrs = descriptor.attributes")
        w.open("return when (descriptor.annotation.annotationClass.java.simpleName) {")
        w.text(
            """
            "NotNull" -> "invalid_type"
            "NotBlank", "NotEmpty" -> if (value == null) "invalid_type" else "too_small"
            "Size", "Length" -> {
                val max = attrs["max"] as? Number
                val length: Long? = when (value) {
                    is CharSequence -> value.length.toLong()
                    is Collection<*> -> value.size.toLong()
                    is Map<*, *> -> value.size.toLong()
                    else -> null
                }
                if (max != null && length != null && length > max.toLong()) "too_big" else "too_small"
            }
            "Max", "DecimalMax", "Digits", "Negative", "NegativeOrZero" -> "too_big"
            "Min", "DecimalMin", "Positive", "PositiveOrZero" -> "too_small"
            "Pattern", "Email", "URL" -> "invalid_format"
            """
        )
        if (withProvidedVos) {
            w.text(
                """
                else -> {
                    val annName = descriptor.annotation.annotationClass.java.simpleName
                    val msg = v.message
                    if (annName.startsWith("Provided") && msg != null) {
                        when {
                            msg.startsWith("must not be null") -> "invalid_type"
                            msg.startsWith("length must be at least")
                                || msg.startsWith("size must be at least")
                                || msg.startsWith("must be >=") -> "too_small"
                            msg.startsWith("length must be at most")
                                || msg.startsWith("size must be at most")
                                || msg.startsWith("must be <=") -> "too_big"
                            msg.startsWith("must match")
                                || msg.startsWith("must be a valid") -> "invalid_format"
                            msg.startsWith("must be one of") -> "invalid_value"
                            else -> "custom"
                        }
                    } else "custom"
                }
                """
            )
        } else {
            w.line("""else -> "custom"""")
        }
        w.close("}")
        w.close("}")
        w.close("}")
    }
}
