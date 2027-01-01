package com.metaobjects.generator.kotlin

// Eject note (ADR-0034 Amendment 8): `mvn metaobjects:eject` copies this file with the generators
// that call it. These engine siblings stay in com.metaobjects.generator.kotlin, so each is imported
// by name — a bare same-package reference would not resolve from the copy.
import com.metaobjects.generator.kotlin.Fr019SharedEnum
import com.metaobjects.generator.kotlin.KotlinGenUtil
import com.metaobjects.generator.kotlin.KotlinNaming
import com.metaobjects.generator.kotlin.KotlinTphPlan
import com.metaobjects.generator.kotlin.PackageMapping

import com.metaobjects.MetaData
import com.metaobjects.api.ApiConstants
import com.metaobjects.api.Lifecycles
import com.metaobjects.api.RulesCheck
import com.metaobjects.database.CoreDBMetaDataProvider
import com.metaobjects.field.BooleanField
import com.metaobjects.field.CurrencyField
import com.metaobjects.field.DateField
import com.metaobjects.field.DecimalField
import com.metaobjects.field.DoubleField
import com.metaobjects.field.DurationField
import com.metaobjects.field.DurationWire
import com.metaobjects.field.EnumField
import com.metaobjects.field.FloatField
import com.metaobjects.field.InetField
import com.metaobjects.field.IntegerField
import com.metaobjects.field.LongField
import com.metaobjects.field.MapField
import com.metaobjects.field.MetaField
import com.metaobjects.field.ObjectField
import com.metaobjects.field.StringField
import com.metaobjects.field.TimeField
import com.metaobjects.field.TimestampField
import com.metaobjects.field.UriField
import com.metaobjects.field.UuidField
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.loader.References
import com.metaobjects.`object`.MetaObject
import com.metaobjects.validator.ArrayValidator
import com.metaobjects.validator.AtLeastOneValidator
import com.metaobjects.validator.ComparisonValidator
import com.metaobjects.validator.ExactlyOneValidator
import com.metaobjects.validator.LengthValidator
import com.metaobjects.validator.MetaValidator
import com.metaobjects.validator.NumericValidator
import com.metaobjects.validator.PresentIffValidator
import com.metaobjects.validator.RegexValidator
import com.metaobjects.validator.RequiredValidator
import com.metaobjects.validator.RequiredWhenValidator
import com.metaobjects.generator.kotlin.writer.KotlinWriter

/**
 * Entity-scoped cross-field validators (comparison / requiredWhen / presentIff / atLeastOne /
 * exactlyOne, each with an optional `@condition`) as Kotlin boolean expressions. Read by the entity data class's `isXxxValid` properties and by the
 * TPH per-subtype create handler, which validates the union body rather than the subtype class.
 */
object KotlinCrossFieldRules {
    private enum class CompareKind { NUMBER, DURATION, PLAIN }

    private fun compareKind(f: MetaField<*>?): CompareKind = when {
        f == null -> CompareKind.PLAIN
        isNumericCross(f) -> CompareKind.NUMBER
        f is DurationField -> CompareKind.DURATION
        else -> CompareKind.PLAIN
    }

    /** The field a value node compares as: itself, or a coalesce's first field. */
    private fun nodeField(node: Any?, fields: Map<String, MetaField<*>>): MetaField<*>? {
        val n = node as? Map<*, *> ?: return null
        (n["field"] as? String)?.let { return fields[it] }
        if (n["fn"] == "coalesce") {
            for (a in (n["args"] as? Collection<*>).orEmpty()) nodeField(a, fields)?.let { return it }
        }
        return null
    }

    /** Every field a value node reads: the field itself, or each field among a coalesce's arguments. */
    private fun nodeFields(node: Any?, fields: Map<String, MetaField<*>>): List<MetaField<*>> {
        val n = node as? Map<*, *> ?: return emptyList()
        (n["field"] as? String)?.let { return listOfNotNull(fields[it]) }
        if (n["fn"] == "coalesce") return (n["args"] as? Collection<*>).orEmpty().flatMap { nodeFields(it, fields) }
        return emptyList()
    }

    /** A comparison inside a condition follows the validator rule: every pair of fields it reads
     *  must be comparable, or the whole rule is left to the database. */
    private fun conditionComparable(left: Any?, right: Any?, op: String, fields: Map<String, MetaField<*>>): Boolean {
        val all = nodeFields(left, fields) + nodeFields(right, fields)
        return all.indices.all { i -> (i + 1 until all.size).all { j -> comparable(all[i], all[j], op) } }
    }

    /** A value node (field, literal, coalesce) as a Kotlin expression compared as [kind], or null. */
    private fun conditionValue(
        node: Any?, kind: CompareKind, fields: Map<String, MetaField<*>>, ref: (MetaField<*>) -> String,
    ): String? {
        val n = node as? Map<*, *> ?: return null
        (n["field"] as? String)?.let { name ->
            val f = fields[name] ?: return null
            if (f.isArrayType) return null
            val r = ref(f)
            return when (kind) {
                CompareKind.NUMBER -> "($r?.let { java.math.BigDecimal(it.toString()) })"
                CompareKind.DURATION -> r
                CompareKind.PLAIN -> "($r?.toString())"
            }
        }
        if (n.containsKey("value")) {
            val text = n["value"]?.toString() ?: return null
            return when (kind) {
                CompareKind.NUMBER -> "java.math.BigDecimal(${KotlinWriter.str(text)})"
                CompareKind.DURATION -> try {
                    val d = DurationWire.parse(text)
                    "java.time.Duration.ofSeconds(${d.seconds}L, ${d.nano}L)"
                } catch (e: RuntimeException) {
                    null
                }
                CompareKind.PLAIN -> KotlinWriter.str(text)
            }
        }
        if (n["fn"] == "coalesce") {
            val args = (n["args"] as? Collection<*>).orEmpty().map { conditionValue(it, kind, fields, ref) ?: return null }
            return args.joinToString(", ", "listOf<Any?>(", ").firstOrNull { it != null }")
        }
        return null
    }

    /** A condition node as a Kotlin `Boolean?` expression (null = SQL unknown), or null when unresolvable. */
    private fun conditionExpr(
        node: Any?, fields: Map<String, MetaField<*>>, ref: (MetaField<*>) -> String,
    ): String? {
        val n = node as? Map<*, *> ?: return null
        val op = n["op"] as? String ?: return null
        val kop = when (op) {
            "gt" -> ">"; "gte" -> ">="; "lt" -> "<"; "lte" -> "<="; "ne" -> "!="; "eq" -> "=="
            else -> null
        }
        if (kop != null) {
            if (!conditionComparable(n["left"], n["right"], op, fields)) return null
            val kind = compareKind(nodeField(n["left"], fields) ?: nodeField(n["right"], fields))
            val l = conditionValue(n["left"], kind, fields, ref) ?: return null
            val r = conditionValue(n["right"], kind, fields, ref) ?: return null
            return "(($l) as Comparable<Any>?)?.let { l_ -> ($r)?.let { r_ -> l_.compareTo(r_) $kop 0 } }"
        }
        when (op) {
            "isNull", "isNotNull" -> {
                val a = conditionValue(n["arg"], CompareKind.PLAIN, fields, ref) ?: return null
                return "($a ${if (op == "isNull") "==" else "!="} null)"
            }
            "not" -> {
                val a = conditionExpr(n["arg"], fields, ref) ?: return null
                return "($a)?.not()"
            }
            "and", "or" -> {
                val args = (n["args"] as? Collection<*>).orEmpty().map { conditionExpr(it, fields, ref) ?: return null }
                val decisive = if (op == "and") "false" else "true"
                val other = if (op == "and") "true" else "false"
                return args.joinToString(", ", "listOf<Boolean?>(", ").let { v_ -> if ($decisive in v_) $decisive else if (null in v_) null else $other }")
            }
        }
        return null
    }

    private fun isNumericCross(f: MetaField<*>): Boolean =
        f is IntegerField || f is LongField || f is DoubleField || f is FloatField ||
            f is DecimalField || f is CurrencyField

    private fun isTemporalCross(f: MetaField<*>): Boolean =
        f is DateField || f is TimeField || f is TimestampField

    private fun flag(f: MetaField<*>, attr: String): Boolean =
        f.hasMetaAttr(attr, true) &&
            runCatching { f.getMetaAttr(attr, true).value }.getOrNull()?.toString()?.trim().toBoolean()

    /**
     * What decides the Kotlin type of a field beyond its subtype: a timestamp is an Instant unless
     * `@localTime`, and a uri/inet is a native type unless `@lenient` (then a String). Read from the
     * attributes rather than the type mapper so an ejected copy of this file stands alone.
     */
    private fun nativeShape(f: MetaField<*>): Pair<Boolean, Boolean> =
        Pair(f is TimestampField && flag(f, CoreDBMetaDataProvider.LOCAL_TIME), (f is UriField || f is InetField) && flag(f, UriField.ATTR_LENIENT))

    /**
     * The comparison for two fields, or null when the pair has no sound one. Mirrors the C#
     * generator: numerics compare with each other, strings, temporals and durations only with their own
     * subtype and Kotlin type (a date has no ordering against a timestamp, nor an Instant against a
     * `@localTime` LocalDateTime, and casting both to Comparable throws
     * ClassCastException inside the validity property, turning a create into a 500), and
     * boolean, enum, uuid, uri and inet fields only test equality. Anything else is skipped, like every other port.
     */
    private fun orderableCross(f: MetaField<*>): Boolean =
        isNumericCross(f) || f is StringField || isTemporalCross(f) || f is DurationField

    private fun equatableCross(f: MetaField<*>): Boolean =
        f is BooleanField || f is EnumField || f is UuidField || f is UriField || f is InetField

    /** Whether the pair has a sound comparison (see [comparison]); emits nothing. */
    private fun comparable(l: MetaField<*>, r: MetaField<*>, op: String): Boolean {
        val ordering = op == "gt" || op == "gte" || op == "lt" || op == "lte"
        val same = l.subType == r.subType
        if (isNumericCross(l) && isNumericCross(r) && !same) return true
        if (!same) return false
        if (!orderableCross(l) && !(!ordering && equatableCross(l))) return false
        return nativeShape(l) == nativeShape(r)
    }

    private fun comparison(l: MetaField<*>, r: MetaField<*>, op: String, kop: String, ref: (MetaField<*>) -> String): String? {
        if (!comparable(l, r, op)) return null
        if (isNumericCross(l) && isNumericCross(r) && l.subType != r.subType) {
            return "java.math.BigDecimal(${ref(l)}.toString()).compareTo(java.math.BigDecimal(${ref(r)}.toString())) $kop 0"
        }
        if (orderableCross(l)) {
            return "(${ref(l)} as Comparable<Any>).compareTo(${ref(r)}) $kop 0"
        }
        return "(${ref(l)} ${if (op == "eq") "==" else "!="} ${ref(r)})"
    }

    private fun crossAttr(v: MetaData, attr: String): String? =
        if (v.hasMetaAttr(attr)) v.getMetaAttr(attr).value?.toString() else null

    /** Kotlin boolean expression: does the gating property equal the @equals literal (null gate = false)? */
    private fun crossEquals(w: MetaField<*>, wr: String, raw: String?): String {
        val s = raw ?: ""
        if (w is BooleanField) {
            val truthy = s == "true" || s == "1" || s == "TRUE"
            return "($wr == $truthy)"
        }
        if (isNumericCross(w) && Regex("-?\\d+(\\.\\d+)?").matches(s)) {
            return "($wr != null && java.math.BigDecimal($wr.toString()).compareTo(java.math.BigDecimal(${KotlinWriter.str(s)})) == 0)"
        }
        return "($wr?.toString() == ${KotlinWriter.str(s)})"
    }

    /**
     * The entity-scoped cross-field validators as Kotlin boolean expressions (true = satisfied),
     * in declaration order. [ref] renders a field reference: the bare property inside the data
     * class, or a body accessor / pinned literal in a controller that validates a different bean.
     */
    fun rules(obj: MetaObject, ref: (MetaField<*>) -> String): List<Pair<MetaValidator, String>> {
        val pk = obj.primaryIdentity
        val fields = obj.metaFields.filterNot { f ->
            f.isReadOnlyMutability || f.isDerived ||
                (pk != null && pk.isAutoGenerated && pk.fields.contains(f.name))
        }.associateBy { it.name }
        val out = mutableListOf<Pair<MetaValidator, String>>()
        for (v in obj.getChildren(MetaValidator::class.java)) {
            val expr: String = when (v) {
                is ComparisonValidator -> {
                    val l = fields[crossAttr(v, ComparisonValidator.ATTR_LEFT)] ?: continue
                    val r = fields[crossAttr(v, ComparisonValidator.ATTR_RIGHT)] ?: continue
                    val opName = crossAttr(v, ComparisonValidator.ATTR_OP)
                    val op = when (opName) {
                        "gt" -> ">"; "gte" -> ">="; "lt" -> "<"; "lte" -> "<="; "ne" -> "!="; "eq" -> "=="
                        else -> continue
                    }
                    if (l.isArrayType || r.isArrayType) continue
                    val cmp = comparison(l, r, opName!!, op, ref) ?: continue
                    "${ref(l)} == null || ${ref(r)} == null || $cmp"
                }
                is RequiredWhenValidator, is PresentIffValidator -> {
                    val t = fields[crossAttr(v, RequiredWhenValidator.ATTR_FIELD)] ?: continue
                    val w = fields[crossAttr(v, RequiredWhenValidator.ATTR_WHEN)] ?: continue
                    if (w.isArrayType) continue
                    val gate = crossEquals(w, ref(w), crossAttr(v, RequiredWhenValidator.ATTR_EQUALS))
                    if (v is RequiredWhenValidator) "!$gate || ${ref(t)} != null"
                    else "(${ref(t)} != null) == $gate"
                }
                is AtLeastOneValidator, is ExactlyOneValidator -> {
                    // atLeastOne and exactlyOne both name @fields; they differ only in the count they allow.
                    val raw = if (v.hasMetaAttr(AtLeastOneValidator.ATTR_FIELDS))
                        v.getMetaAttr(AtLeastOneValidator.ATTR_FIELDS).value else null
                    val names = when (raw) {
                        is Collection<*> -> raw.map { it.toString() }
                        null -> emptyList()
                        else -> listOf(raw.toString())
                    }
                    if (names.isEmpty() || names.any { it !in fields }) continue
                    if (v is AtLeastOneValidator) {
                        names.joinToString(" || ") { n -> "${ref(fields.getValue(n))} != null" }
                    } else {
                        names.joinToString(", ", "listOf(", ").count { it != null } == 1") { n -> ref(fields.getValue(n)) }
                    }
                }
                else -> continue
            }
            // The CHECK is NOT (condition) OR (rule): the rule binds only when the condition is TRUE under SQL
            // three-valued logic; FALSE and NULL (unknown) let the record through.
            if (v.hasMetaAttr(MetaValidator.ATTR_CONDITION)) {
                val cond = conditionExpr(v.getMetaAttr(MetaValidator.ATTR_CONDITION).value, fields, ref) ?: continue
                out.add(v to "($cond) != true || ($expr)")
            } else {
                out.add(v to expr)
            }
        }
        return out
    }

    // =========================================================================
    // ADR-0026: model-driven validation for @provided object.value types
    // =========================================================================

    private const val EMAIL_REGEX = "^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$"
    private const val HOSTNAME_REGEX =
        "^(?=.{1,253}\$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\$"

    /**
     * Collect every distinct `@provided` `object.value` directly referenced by [fields] (single
     * `field.object`, array `field.object`, or `field.map @objectRef`), keyed by FQN.
     */
    fun providedValueObjectsIn(fields: Collection<MetaField<*>>, loader: MetaDataLoader): Map<String, MetaObject> {
        val out = LinkedHashMap<String, MetaObject>()
        for (field in fields) {
            val vo = valueObjectTargetOf(field, loader) ?: continue
            if (Fr019SharedEnum.isProvidedValueObject(vo)) {
                out.putIfAbsent(vo.name, vo)
            }
        }
        return out
    }

    /**
     * The Kotlin packages whose generated validation can meet a `@provided` value object, through an
     * object's fields (TPH subtypes and nested value objects included) or an operation's input. Both
     * generators that write a package's `MetaValidationIssues` answer from this.
     */
    fun packagesReachingProvidedVos(loader: MetaDataLoader): Set<String> {
        fun reaches(fields: Collection<MetaField<*>>, seen: MutableSet<String>): Boolean =
            fields.any { field ->
                val vo = valueObjectTargetOf(field, loader) ?: return@any false
                Fr019SharedEnum.isProvidedValueObject(vo) || (seen.add(vo.name) && reaches(vo.metaFields, seen))
            }

        val out = LinkedHashSet<String>()
        for (obj in loader.metaObjects) {
            val fields = obj.metaFields + KotlinTphPlan.collectSubtypeFields(obj, loader)
            if (reaches(fields, HashSet())) out.add(PackageMapping.splitFqn(obj.name).first)
        }
        for (op in RulesCheck.modelOperations(loader.root)) {
            val ref = Lifecycles.stringValue(op, ApiConstants.ATTR_INPUT_REF) ?: continue
            val input = Lifecycles.resolveObjectOn(op, ref) as? MetaObject ?: continue
            if (Fr019SharedEnum.isProvidedValueObject(input) || reaches(input.metaFields, HashSet())) {
                out.add(PackageMapping.toKotlin(References.effectivePackageOf(op)))
            }
        }
        return out
    }

    /** Assign a unique, deterministic stem per `@provided` value object FQN. */
    fun providedVoCheckStems(providedVos: Map<String, MetaObject>): Map<String, String> {
        val shortCounts = HashMap<String, Int>()
        for (vo in providedVos.values) {
            val shortName = PackageMapping.splitFqn(vo.name).second
            shortCounts[shortName] = (shortCounts[shortName] ?: 0) + 1
        }
        val stems = LinkedHashMap<String, String>()
        for (vo in providedVos.values) {
            val (pkg, shortName) = PackageMapping.splitFqn(vo.name)
            val stem = if (shortCounts[shortName] == 1) {
                KotlinNaming.capitalizeFirst(shortName)
            } else {
                pkg.split('.').filter { it.isNotEmpty() }.joinToString("") { KotlinNaming.capitalizeFirst(it) } +
                    KotlinNaming.capitalizeFirst(shortName)
            }
            stems[vo.name] = stem
        }
        return stems
    }

    /** Simple name of the nested Jakarta constraint annotation for [field], or null if not a `@provided` VO. */
    fun providedVoCheckSimpleName(field: MetaField<*>, loader: MetaDataLoader, checkStems: Map<String, String>): String? {
        if (checkStems.isEmpty()) return null
        val vo = valueObjectTargetOf(field, loader) ?: return null
        val stem = checkStems[vo.name] ?: return null
        return "Provided${stem}Check"
    }

    /**
     * Emit the nested Jakarta `@Constraint` annotations, `ConstraintValidator` classes, and
     * reflection property reader enforcing every model-declared field rule on each `@provided`
     * value object in [providedVos]. Works on Kotlin `data class`, plain Kotlin `class`, Java
     * `record`, and Java POJO with ZERO annotations or MetaObjects imports on the external class.
     */
    fun writeProvidedVoValidationMembers(
        w: KotlinWriter,
        providedVos: Map<String, MetaObject>,
        checkStems: Map<String, String>,
        loader: MetaDataLoader,
    ) {
        if (providedVos.isEmpty()) return
        val closure = LinkedHashMap<String, MetaObject>()
        for (vo in providedVos.values) collectVoClosure(vo, loader, closure)
        val closureStems = LinkedHashMap(providedVoCheckStems(closure))
        closureStems.putAll(checkStems)

        for (vo in providedVos.values) {
            val stem = checkStems.getValue(vo.name)
            val ann = "Provided${stem}Check"
            val validatorCls = "Provided${stem}Validator"
            w.blank()
            w.doc("Model-declared validation constraint for @provided value object ${vo.shortName}.")
            w.line("@Target(AnnotationTarget.FIELD, AnnotationTarget.PROPERTY_GETTER)")
            w.line("@Retention(AnnotationRetention.RUNTIME)")
            w.line("@jakarta.validation.Constraint(validatedBy = [$validatorCls::class])")
            w.line("annotation class $ann(")
            w.indented {
                w.line("val message: String = ${KotlinWriter.str("invalid ${vo.shortName}")},")
                w.line("val groups: Array<kotlin.reflect.KClass<*>> = [],")
                w.line("val payload: Array<kotlin.reflect.KClass<out jakarta.validation.Payload>> = [],")
            }
            w.line(")")
            w.blank()
            w.block("class $validatorCls : jakarta.validation.ConstraintValidator<$ann, Any?> {") {
                w.block("override fun isValid(value: Any?, ctx: jakarta.validation.ConstraintValidatorContext): Boolean {") {
                    w.line("if (value == null) return true")
                    w.block("if (value is Collection<*>) {") {
                        w.line("var ok = true")
                        w.block("value.forEachIndexed { idx, el ->") {
                            w.line("if (el != null && !__ProvidedValidation.validate$stem(el, ctx, listOf(idx))) ok = false")
                        }
                        w.line("return ok")
                    }
                    w.block("if (value is Map<*, *>) {") {
                        w.line("var ok = true")
                        w.block("for ((k, v) in value) {") {
                            w.line("if (v != null && !__ProvidedValidation.validate$stem(v, ctx, listOf(arrayOf(k.toString())))) ok = false")
                        }
                        w.line("return ok")
                    }
                    w.line("return __ProvidedValidation.validate$stem(value, ctx, emptyList())")
                }
            }
        }

        w.blank()
        w.block("private object __ProvidedValidation {") {
            for (vo in closure.values) {
                val stem = closureStems.getValue(vo.name)
                w.block("fun validate$stem(__v: Any, __ctx: jakarta.validation.ConstraintValidatorContext, __prefix: List<Any>): Boolean {") {
                    w.line("var __ok = true")
                    writeProvidedVoFieldChecks(w, vo, closureStems, loader, directIssues = false)
                    w.line("return __ok")
                }
                w.blank()
            }
            writeProvidedViolationHelper(w)
            w.blank()
            writeProvidedPropReader(w)
        }
    }

    /**
     * Write direct `MetaValidationIssues.Collector`-populating validators for standalone `@provided`
     * value object inputs (used by `KotlinServiceRoutesGenerator`).
     */
    fun writeProvidedVoDirectValidators(
        w: KotlinWriter,
        providedVos: Map<String, MetaObject>,
        checkStems: Map<String, String>,
        loader: MetaDataLoader,
    ) {
        if (providedVos.isEmpty()) return
        val closure = LinkedHashMap<String, MetaObject>()
        for (vo in providedVos.values) collectVoClosure(vo, loader, closure)
        val closureStems = LinkedHashMap(providedVoCheckStems(closure))
        closureStems.putAll(checkStems)

        for (vo in closure.values) {
            val stem = closureStems.getValue(vo.name)
            w.blank()
            w.block("private fun __validateProvided$stem(__v: Any?, __issues: MetaValidationIssues.Collector, __prefix: List<Any>) {") {
                w.line("if (__v == null) return")
                writeProvidedVoFieldChecks(w, vo, closureStems, loader, directIssues = true)
            }
        }
        w.blank()
        writeProvidedPropReader(w)
    }

    private fun collectVoClosure(vo: MetaObject, loader: MetaDataLoader, out: MutableMap<String, MetaObject>) {
        if (out.containsKey(vo.name)) return
        out[vo.name] = vo
        for (field in vo.metaFields) {
            val nested = valueObjectTargetOf(field, loader) ?: continue
            collectVoClosure(nested, loader, out)
        }
    }

    private fun valueObjectTargetOf(field: MetaField<*>, loader: MetaDataLoader): MetaObject? {
        if (field !is ObjectField && field !is MapField) return null
        if (!field.hasMetaAttr(ObjectField.ATTR_OBJECTREF, true)) return null
        val ref = runCatching { field.getMetaAttr(ObjectField.ATTR_OBJECTREF, true).valueAsString }.getOrNull() ?: return null
        val target = KotlinGenUtil.lookupCanonicalObject(loader, ref) ?: return null
        return target.takeIf { it.subType == MetaObject.SUBTYPE_VALUE }
    }

    private fun writeProvidedVoFieldChecks(
        w: KotlinWriter,
        vo: MetaObject,
        closureStems: Map<String, String>,
        loader: MetaDataLoader,
        directIssues: Boolean,
    ) {
        var idx = 0
        for (field in vo.metaFields) {
            val fn = KotlinNaming.fieldNamesOf(field)
            val fName = fn.model
            val fLit = KotlinWriter.str(fName)
            val wireLit = fn.jsonLit
            // Read the SAFE property name first (the one generated data classes use —
            // `class` -> `class_`), then the declared raw name, so a class written under it
            // still works. A failure's path carries the JSON name.
            val escapedProp = fn.property
            val vName = "__f${idx++}"
            val isArray = field.isArrayType
            val isString = field is StringField
            val required = KotlinGenUtil.isRequiredField(field) || hasFieldValidator(field, RequiredValidator::class.java)
            val nestedVo = valueObjectTargetOf(field, loader)

            var lengthMin: Int? = null
            var lengthMax: Int? = null
            if (isString && !isArray) {
                fieldValidator(field, LengthValidator::class.java)?.let { lv ->
                    lengthMin = attrIntVal(lv, LengthValidator.ATTR_MIN)
                    lengthMax = attrIntVal(lv, LengthValidator.ATTR_MAX)
                }
                attrIntVal(field, StringField.ATTR_MAX_LENGTH)?.let { cap ->
                    lengthMax = lengthMax?.let { minOf(it, cap) } ?: cap
                }
                if (required) {
                    lengthMin = when (lengthMin) {
                        null -> 1
                        0 -> null
                        else -> lengthMin
                    }
                }
            }
            val regex = fieldValidator(field, RegexValidator::class.java)?.resolvePattern()
            val nv = fieldValidator(field, NumericValidator::class.java)
            val numMin = nv?.takeIf { it.hasMetaAttr(NumericValidator.ATTR_MIN) }
                ?.getMetaAttr(NumericValidator.ATTR_MIN)?.valueAsString?.trim()
            val numMax = nv?.takeIf { it.hasMetaAttr(NumericValidator.ATTR_MAX) }
                ?.getMetaAttr(NumericValidator.ATTR_MAX)?.valueAsString?.trim()

            val av = fieldValidator(field, ArrayValidator::class.java)
            val arrMin = av?.let { attrIntVal(it, ArrayValidator.ATTR_MIN) }
            val arrMax = av?.let { attrIntVal(it, ArrayValidator.ATTR_MAX) }

            val stringFormat = if (isString && !isArray && field.hasMetaAttr(StringField.ATTR_STRING_FORMAT)) {
                field.getMetaAttr(StringField.ATTR_STRING_FORMAT).value?.toString()?.trim()
            } else null

            val enumValues: List<String> = if (field is EnumField && field.hasMetaAttr(EnumField.ATTR_VALUES)) {
                (runCatching { field.getMetaAttr(EnumField.ATTR_VALUES).value }.getOrNull() as? List<*>)
                    ?.mapNotNull { it?.toString() } ?: emptyList()
            } else emptyList()

            val hasAny = required || lengthMin != null || lengthMax != null || regex != null ||
                numMin != null || numMax != null || arrMin != null || arrMax != null ||
                stringFormat == StringField.STRING_FORMAT_EMAIL || stringFormat == StringField.STRING_FORMAT_HOSTNAME ||
                enumValues.isNotEmpty() || nestedVo != null
            if (!hasAny) continue

            if (escapedProp != fName) {
                w.line("val $vName = __readProvidedProp(__v, ${KotlinWriter.str(escapedProp)}, $fLit)")
            } else {
                w.line("val $vName = __readProvidedProp(__v, $fLit)")
            }
            if (required) {
                w.block("if ($vName == null) {") {
                    emitProvidedFail(w, directIssues, "\"invalid_type\"", wireLit, "\"must not be null\"")
                }
            }
            w.block("if ($vName != null) {") {
                if (lengthMin != null || lengthMax != null || regex != null ||
                    stringFormat == StringField.STRING_FORMAT_EMAIL || stringFormat == StringField.STRING_FORMAT_HOSTNAME) {
                    w.block("if ($vName is CharSequence) {") {
                        if (lengthMin != null) {
                            w.block("if ($vName.length < $lengthMin) {") {
                                emitProvidedFail(w, directIssues, "\"too_small\"", wireLit, "\"length must be at least $lengthMin\"")
                            }
                        }
                        if (lengthMax != null) {
                            w.block("if ($vName.length > $lengthMax) {") {
                                emitProvidedFail(w, directIssues, "\"too_big\"", wireLit, "\"length must be at most $lengthMax\"")
                            }
                        }
                        if (regex != null) {
                            w.block("if (!java.util.regex.Pattern.compile(${KotlinWriter.str(regex)}).matcher($vName).matches()) {") {
                                emitProvidedFail(w, directIssues, "\"invalid_format\"", wireLit, "\"must match pattern\"")
                            }
                        }
                        if (stringFormat == StringField.STRING_FORMAT_EMAIL) {
                            w.block("if (!java.util.regex.Pattern.compile(${KotlinWriter.str(EMAIL_REGEX)}).matcher($vName).matches()) {") {
                                emitProvidedFail(w, directIssues, "\"invalid_format\"", wireLit, "\"must be a valid email\"")
                            }
                        } else if (stringFormat == StringField.STRING_FORMAT_HOSTNAME) {
                            w.block("if (!java.util.regex.Pattern.compile(${KotlinWriter.str(HOSTNAME_REGEX)}).matcher($vName).matches()) {") {
                                emitProvidedFail(w, directIssues, "\"invalid_format\"", wireLit, "\"must be a valid hostname\"")
                            }
                        }
                    }
                }
                if (numMin != null || numMax != null) {
                    w.block("if ($vName is Number) {") {
                        w.line("val __bd = java.math.BigDecimal($vName.toString())")
                        if (numMin != null) {
                            w.block("if (__bd.compareTo(java.math.BigDecimal(${KotlinWriter.str(numMin)})) < 0) {") {
                                emitProvidedFail(w, directIssues, "\"too_small\"", wireLit, KotlinWriter.str("must be >= $numMin"))
                            }
                        }
                        if (numMax != null) {
                            w.block("if (__bd.compareTo(java.math.BigDecimal(${KotlinWriter.str(numMax)})) > 0) {") {
                                emitProvidedFail(w, directIssues, "\"too_big\"", wireLit, KotlinWriter.str("must be <= $numMax"))
                            }
                        }
                    }
                }
                if (arrMin != null || arrMax != null) {
                    w.line("val __sz = when { $vName is Collection<*> -> $vName.size; $vName.javaClass.isArray -> java.lang.reflect.Array.getLength($vName); else -> -1 }")
                    if (arrMin != null) {
                        w.block("if (__sz in 0 until $arrMin) {") {
                            emitProvidedFail(w, directIssues, "\"too_small\"", wireLit, "\"size must be at least $arrMin\"")
                        }
                    }
                    if (arrMax != null) {
                        w.block("if (__sz > $arrMax) {") {
                            emitProvidedFail(w, directIssues, "\"too_big\"", wireLit, "\"size must be at most $arrMax\"")
                        }
                    }
                }
                if (enumValues.isNotEmpty()) {
                    val setExpr = enumValues.joinToString(", ", "setOf(", ")") { KotlinWriter.str(it) }
                    val msgLit = KotlinWriter.str("must be one of ${enumValues.joinToString(", ")}")
                    if (isArray) {
                        w.block("if ($vName is Collection<*>) {") {
                            w.line("val __allowed = $setExpr")
                            w.block("for (__ev in $vName) {") {
                                w.line("if (__ev == null) continue")
                                w.line("val __es = if (__ev is Enum<*>) __ev.name else __ev.toString()")
                                w.block("if (__es !in __allowed) {") {
                                    emitProvidedFail(w, directIssues, "\"invalid_value\"", wireLit, msgLit)
                                }
                            }
                        }
                    } else {
                        w.line("val __es = if ($vName is Enum<*>) $vName.name else $vName.toString()")
                        w.block("if (__es !in $setExpr) {") {
                            emitProvidedFail(w, directIssues, "\"invalid_value\"", wireLit, msgLit)
                        }
                    }
                }
                if (nestedVo != null) {
                    val nStem = closureStems.getValue(nestedVo.name)
                    val callTarget = if (directIssues) "__validateProvided$nStem" else "validate$nStem"
                    if (field is MapField) {
                        w.block("if ($vName is Map<*, *>) {") {
                            w.block("for ((__nk, __nv) in $vName) {") {
                                w.line("if (__nv == null) continue")
                                w.line("val __np = __prefix + listOf($wireLit, arrayOf(__nk.toString()))")
                                if (directIssues) w.line("$callTarget(__nv, __issues, __np)")
                                else w.line("if (!$callTarget(__nv, __ctx, __np)) __ok = false")
                            }
                        }
                    } else if (isArray) {
                        w.block("if ($vName is Collection<*>) {") {
                            w.block("$vName.forEachIndexed { __ni, __nel ->") {
                                w.block("if (__nel != null) {") {
                                    w.line("val __np = __prefix + listOf($wireLit, __ni)")
                                    if (directIssues) w.line("$callTarget(__nel, __issues, __np)")
                                    else w.line("if (!$callTarget(__nel, __ctx, __np)) __ok = false")
                                }
                            }
                        }
                    } else {
                        w.line("val __np = __prefix + listOf($wireLit)")
                        if (directIssues) w.line("$callTarget($vName, __issues, __np)")
                        else w.line("if (!$callTarget($vName, __ctx, __np)) __ok = false")
                    }
                }
            }
        }
    }

    private fun emitProvidedFail(w: KotlinWriter, directIssues: Boolean, codeExpr: String, fLit: String, msgLit: String) {
        if (directIssues) {
            w.line("val __p = __prefix.map { if (it is Array<*>) it[0]!! else it } + listOf($fLit)")
            w.line("__issues.add($codeExpr, __p, $msgLit)")
        } else {
            w.line("__addProvidedViolation(__ctx, __prefix, $fLit, $msgLit)")
            w.line("__ok = false")
        }
    }

    private fun writeProvidedViolationHelper(w: KotlinWriter) {
        w.text(
            """
            private fun __addProvidedViolation(ctx: jakarta.validation.ConstraintValidatorContext, prefix: List<Any>, prop: String, msg: String) {
                ctx.disableDefaultConstraintViolation()
                val b = ctx.buildConstraintViolationWithTemplate(msg)
                var add: (String) -> jakarta.validation.ConstraintValidatorContext.ConstraintViolationBuilder.NodeBuilderCustomizableContext = b::addPropertyNode
                var end: (() -> jakarta.validation.ConstraintValidatorContext)? = null
                var pendingIter: Any? = null
                for (seg in prefix + prop) {
                    if (seg is Int || seg is Array<*>) { pendingIter = seg; continue }
                    val node = add(seg.toString())
                    val iter = pendingIter
                    if (iter == null) {
                        add = node::addPropertyNode
                        end = node::addConstraintViolation
                    } else {
                        val at = if (iter is Int) node.inIterable().atIndex(iter) else node.inIterable().atKey((iter as Array<*>)[0])
                        add = at::addPropertyNode
                        end = at::addConstraintViolation
                        pendingIter = null
                    }
                }
                end!!()
            }
            """
        )
    }

    private fun writeProvidedPropReader(w: KotlinWriter) {
        w.text(
            """
            private fun __readProvidedProp(target: Any, vararg names: String): Any? {
                val cls = target.javaClass
                for (name in names) {
                    try {
                        if (name !in setOf("clone", "finalize", "getClass", "hashCode", "notify", "notifyAll", "toString", "wait")) {
                            val m = cls.getMethod(name)
                            if (m.parameterCount == 0) return m.invoke(target)
                        }
                    } catch (_: NoSuchMethodException) {
                    } catch (e: ReflectiveOperationException) {
                        throw IllegalStateException("failed reading property '" + name + "' on " + cls.name, e)
                    }
                    val cap = name.replaceFirstChar { it.uppercaseChar() }
                    for (pfx in listOf("get", "is")) {
                        try {
                            val m = cls.getMethod(pfx + cap)
                            if (m.parameterCount == 0 && m.declaringClass != Any::class.java) return m.invoke(target)
                        } catch (_: NoSuchMethodException) {
                        } catch (e: ReflectiveOperationException) {
                            throw IllegalStateException("failed reading property '" + name + "' on " + cls.name, e)
                        }
                    }
                    try {
                        return cls.getField(name).get(target)
                    } catch (_: NoSuchFieldException) {
                    } catch (e: IllegalAccessException) {
                        throw IllegalStateException("failed reading field '" + name + "' on " + cls.name, e)
                    }
                }
                val primary = names[0]
                val cap = primary.replaceFirstChar { it.uppercaseChar() }
                throw IllegalStateException("provided value object " + cls.name + " has no public accessor '" + primary + "()', 'get" + cap + "()', 'is" + cap + "()', or public field '" + primary + "'")
            }
            """
        )
    }

    @Suppress("UNCHECKED_CAST")
    private fun <V : MetaValidator> fieldValidator(field: MetaField<*>, type: Class<V>): V? {
        for (child in field.children) if (type.isInstance(child)) return child as V
        return null
    }

    private fun hasFieldValidator(field: MetaField<*>, type: Class<out MetaValidator>): Boolean =
        fieldValidator(field, type) != null

    private fun attrIntVal(node: MetaData, attr: String): Int? =
        if (node.hasMetaAttr(attr)) node.getMetaAttr(attr).valueAsString?.trim()?.toIntOrNull() else null
}
