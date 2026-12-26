package com.metaobjects.generator.kotlin

import com.metaobjects.field.EnumField
import com.metaobjects.field.MetaField
import com.metaobjects.generator.GeneratorException
import com.metaobjects.generator.kotlin.writer.KotlinClassName
import com.metaobjects.`object`.MetaObject

/**
 * FR-019 — shared + externally-provided enum resolution (Kotlin port of the TS reference
 * `enum-shared.ts`, the C# `Fr019SharedEnum`, and the Java `Fr019SharedEnum`).
 *
 * Kotlin already materializes a package-level abstract `field.enum` ONCE as a standalone
 * `enum class` ([KotlinEnumEmitter] + [KotlinTypeMapper.enumTypeName], deduped by FQN), so the
 * shared-materialize half of FR-019 is already satisfied — [KotlinTypeMapper.enumTypeName] and
 * [resolveSharedEnumDecl] below both delegate to the SAME cross-generator authority,
 * `EnumField.resolveSharedEnumDeclaration` (metadata module), so the two can never disagree. This
 * object holds the `@provided` arm [KotlinTypeMapper.enumTypeName] applies: detecting a
 * `@provided` shared enum (skip materialization) and resolving its reference to a
 * per-port-configured namespace (ADR-0001 — never an FQN in metadata). The namespace binds to
 * the enum's declaring metadata package via a package→namespace map + a single fallback, both
 * generator args every generator that types an enum reads through [ProvidedEnumConfig.fromArgs].
 *
 * <p>This object writes no output. It answers "what is this enum called, and where does it live",
 * and the type mapper, the generator utilities and the M:N support take its [ProvidedEnumConfig]
 * as an argument, so it is the engine (ADR-0034 Amendment 8, ruling 2) and `mvn metaobjects:eject`
 * leaves it in the package. The file an enum is written to is [KotlinEnumEmitter]'s, and that one
 * is handed over with `entity`.</p>
 */
object Fr019SharedEnum {

    /** Generator arg: the single fallback namespace every `@provided` enum and `@provided` `object.value` is referenced from. */
    const val ARG_PROVIDED_ENUM_NAMESPACE: String = "providedEnumNamespace"

    /** Generator arg: the `;`-delimited `<metaPackage>=<namespace>` map covering BOTH `@provided` enums and `@provided` `object.value` types (see [parsePackageMap]). */
    const val ARG_PROVIDED_ENUM_PACKAGES: String = "providedEnumPackages"

    /**
     * Per-port config for resolving `@provided` enum and `@provided` `object.value` Kotlin namespaces (ADR-0001, ADR-0026). Generator args only.
     *
     * [providedInDeclarationPackage] is the pre-config answer, held only by [DECLARATION_PACKAGE]:
     * `@provided` is not applied, so the type is named, and emitted, as the class in its
     * declaration's own package and the two namespaces are never read.
     */
    data class ProvidedEnumConfig(
        val fallbackNamespace: String?,
        val packageNamespaces: Map<String, String>,
        val providedInDeclarationPackage: Boolean = false,
    ) {
        companion object {
            /**
             * The config every deprecated helper form that takes none delegates with, so a
             * generator ejected before [fromArgs] existed keeps the answer it had then.
             */
            val DECLARATION_PACKAGE: ProvidedEnumConfig =
                ProvidedEnumConfig(null, emptyMap(), providedInDeclarationPackage = true)

            /**
             * The config a generator's args declare — the ONE place the two arg names are read, so
             * every generator that types an enum resolves a `@provided` one from the same input.
             * Absent args give a config under which a `@provided` enum is a [GeneratorException].
             */
            @JvmStatic
            fun fromArgs(args: Map<String, String>?): ProvidedEnumConfig =
                ProvidedEnumConfig(
                    args?.get(ARG_PROVIDED_ENUM_NAMESPACE)?.trim()?.takeIf { it.isNotEmpty() },
                    parsePackageMap(args?.get(ARG_PROVIDED_ENUM_PACKAGES)),
                )

            @Deprecated(
                "Read both generator args in one place with ProvidedEnumConfig.fromArgs(args), and pass " +
                    "the result to the helpers that type an enum.",
            )
            fun of(fallback: String?, packageMapArg: String?): ProvidedEnumConfig =
                ProvidedEnumConfig(fallback?.trim()?.takeIf { it.isNotEmpty() }, parsePackageMap(packageMapArg))
        }
    }

    /**
     * Parse the `providedEnumPackages` generator arg — a `;`-delimited list of
     * `<metaPackage>=<namespace>` entries (metadata package in `::` form), e.g.
     * `"acme::shop=com.acme.ext;acme::billing=com.acme.money"`. Empty map for null/blank.
     */
    fun parsePackageMap(arg: String?): Map<String, String> {
        if (arg.isNullOrBlank()) return emptyMap()
        val map = LinkedHashMap<String, String>()
        for (entry in arg.split(";")) {
            val eq = entry.indexOf('=')
            if (eq <= 0) continue
            val key = entry.substring(0, eq).trim()
            val value = entry.substring(eq + 1).trim()
            if (key.isNotEmpty() && value.isNotEmpty()) map[key] = value
        }
        return map
    }

    /**
     * The shared-enum declaration [field] resolves to via `extends`, or `null` when the field is
     * an inline enum. Delegates entirely to the single cross-generator authority,
     * `EnumField.resolveSharedEnumDeclaration` (metadata module) — the SAME function
     * [KotlinTypeMapper.enumTypeName], the Java/Spring port, and the loader's #246 validator call,
     * so no two of them can disagree about what "shared" means. See that method's Javadoc for the
     * full rule (nearest-declaration-wins, an own-`@values`/`@intValueMap` node stops the walk, no
     * hop limit, no hosting-object-subtype condition).
     */
    fun resolveSharedEnumDecl(field: MetaField<*>): EnumField? =
        EnumField.resolveSharedEnumDeclaration(field) as? EnumField

    /**
     * Read `@provided` on an enum declaration. ADR-0039: `@provided` is a
     * declaration-layer marker (like `@isAbstract`) — describes THIS declaration,
     * never inherited through extends. KEPT own-only.
     */
    fun isProvided(decl: EnumField): Boolean {
        if (!decl.hasMetaAttr(EnumField.ATTR_PROVIDED, false)) return false
        val raw = runCatching { decl.getMetaAttr(EnumField.ATTR_PROVIDED, false).value }.getOrNull()
        return when (raw) {
            is Boolean -> raw
            else -> raw?.toString()?.toBoolean() ?: false
        }
    }

    /** True iff [field] resolves to a `@provided` shared enum (its type is referenced, not emitted). */
    fun isProvidedEnumField(field: MetaField<*>): Boolean {
        val decl = resolveSharedEnumDecl(field) ?: return false
        return isProvided(decl)
    }

    /**
     * The [KotlinClassName] of the `@provided` shared enum [decl] — `<ns>.<Name>`, with `ns` resolved
     * from the package map (keyed by the enum's declaring metadata package) then the single
     * fallback. Throws a codegen-time [GeneratorException] naming the enum, its package and the
     * two args when neither resolves, so no generator can emit a reference to a class nothing
     * writes. Under [ProvidedEnumConfig.DECLARATION_PACKAGE] the answer is the class in the
     * declaration's own package instead, and nothing throws.
     */
    internal fun providedClassName(decl: EnumField, config: ProvidedEnumConfig): KotlinClassName {
        val (declPackage, shortRaw) = PackageMapping.splitFqn(decl.name)
        val simple = shortRaw.replaceFirstChar { it.uppercase() }
        if (config.providedInDeclarationPackage) return KotlinClassName(declPackage, simple)
        val metaPackage = metaPackageOf(decl.name)
        val ns = config.packageNamespaces[metaPackage]?.takeIf { it.isNotBlank() } ?: config.fallbackNamespace
        if (ns.isNullOrBlank()) {
            throw GeneratorException(
                "provided enum \"$simple\" (declared in package \"$metaPackage\") is marked @provided " +
                "but no Kotlin namespace is configured to reference it from. Map its package via the " +
                "$ARG_PROVIDED_ENUM_PACKAGES generator arg (\"$metaPackage=your.app.enums\") or set the single " +
                "$ARG_PROVIDED_ENUM_NAMESPACE fallback, so the generated code can reference \"$simple\"."
            )
        }
        return KotlinClassName(ns, simple)
    }

    /**
     * The configured class of the `@provided` shared enum [field] resolves to, or `null` when
     * [field] does not resolve to one. Throws as [KotlinTypeMapper.enumTypeName] does when the
     * declaration's namespace is not configured.
     */
    @Deprecated(
        "KotlinTypeMapper.enumTypeName(field, entity, provided) answers the configured class of a " +
            "@provided enum itself; call it instead of checking for one first.",
    )
    fun providedClassName(field: MetaField<*>, config: ProvidedEnumConfig): KotlinClassName? {
        val decl = resolveSharedEnumDecl(field) ?: return null
        return if (isProvided(decl)) providedClassName(decl, config) else null
    }

    /** The declaration's metadata package in `::` form, stripped of the trailing `::Name`. */
    private fun metaPackageOf(fqn: String): String {
        val idx = fqn.lastIndexOf("::")
        return if (idx < 0) "" else fqn.substring(0, idx)
    }

    // =========================================================================
    // ADR-0026: @provided on object.value (reuses ProvidedEnumConfig)
    // =========================================================================

    /**
     * Read `@provided` on an `object.value` declaration (ADR-0026).
     * ADR-0039: `@provided` is a declaration-layer marker (like `@isAbstract`) — describes THIS
     * declaration, never inherited through `extends`. KEPT own-only (`includeParentData = false`)
     * so a non-provided subtype extending a `@provided` value object IS materialized under its
     * own name with all effective fields.
     */
    fun isProvidedValueObject(obj: MetaObject?): Boolean {
        if (obj == null || obj.subType != MetaObject.SUBTYPE_VALUE) return false
        if (!obj.hasMetaAttr(MetaObject.ATTR_PROVIDED, false)) return false
        val raw = runCatching { obj.getMetaAttr(MetaObject.ATTR_PROVIDED, false).value }.getOrNull()
        return when (raw) {
            is Boolean -> raw
            else -> raw?.toString()?.toBoolean() ?: false
        }
    }

    /**
     * The [KotlinClassName] of an `object.value` (or sourceless projection):
     * - non-`@provided` -> `<declPkg>.<Short>`
     * - `@provided: true` -> `<ns>.<Short>`, where `ns` resolves from [ARG_PROVIDED_ENUM_PACKAGES]
     *   (keyed by the declaring metadata package in `::` form) then [ARG_PROVIDED_ENUM_NAMESPACE].
     *   Throws a codegen-time [GeneratorException] naming BOTH the value object AND its declaring
     *   metadata package AND the config keys when neither resolves.
     */
    fun valueObjectClassName(vo: MetaObject, config: ProvidedEnumConfig): KotlinClassName {
        val (declPackage, simple) = PackageMapping.splitFqn(vo.name)
        if (!isProvidedValueObject(vo) || config.providedInDeclarationPackage) {
            return KotlinClassName(declPackage, simple)
        }
        val metaPackage = metaPackageOf(vo.name)
        val ns = config.packageNamespaces[metaPackage]?.takeIf { it.isNotBlank() } ?: config.fallbackNamespace
        if (ns.isNullOrBlank()) {
            throw GeneratorException(
                "provided value object \"$simple\" (declared in package \"$metaPackage\") is marked @provided " +
                "but no Kotlin namespace is configured to reference it from. Map its package via the " +
                "$ARG_PROVIDED_ENUM_PACKAGES generator arg (\"$metaPackage=your.app.model\") or set the single " +
                "$ARG_PROVIDED_ENUM_NAMESPACE fallback, so the generated code can reference \"$simple\"."
            )
        }
        return KotlinClassName(ns, simple)
    }

    /** Fully-qualified Kotlin reference string for [vo] (`<pkg>.<Short>` or bare `<Short>`). */
    fun valueObjectRef(vo: MetaObject, config: ProvidedEnumConfig): String {
        val cn = valueObjectClassName(vo, config)
        return if (cn.packageName.isEmpty()) cn.simpleName else "${cn.packageName}.${cn.simpleName}"
    }

    /**
     * FR-019 / ADR-0026-aware operation type reference: resolves a `@provided` value object to its
     * configured external Kotlin FQN, and delegates every other object to [KotlinNaming.strictRef].
     */
    fun operationTypeOf(obj: MetaObject, config: ProvidedEnumConfig): String =
        if (obj.subType == MetaObject.SUBTYPE_VALUE) valueObjectRef(obj, config) else KotlinNaming.strictRef(obj)
}
