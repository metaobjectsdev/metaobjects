package com.metaobjects.generator.kotlin

import com.metaobjects.generator.util.GeneratorUtil
import com.metaobjects.`object`.MetaObject
import com.metaobjects.generator.GeneratorException
import com.metaobjects.generator.kotlin.writer.KotlinWriter
import com.metaobjects.generator.util.RouteNaming

/**
 * Generated-name seam for the codegen-kotlin generators — the single source of truth for the
 * Kotlin type / route / package names the generators emit. Parallels the Java
 * `com.metaobjects.generator.spring.SpringNaming` seam.
 *
 * Each method below returns EXACTLY the string the corresponding generator concatenates today
 * (verbatim, behaviour-preserving). The generators are routed through these methods so the
 * api-docs IR ([com.metaobjects.generator.kotlin.apidocs.KotlinApiModelBuilder]) shares ONE source
 * of truth for emitted names rather than re-concatenating them — guaranteeing documented ==
 * generated. Do NOT change a literal here without changing the generator and re-verifying the
 * generators' byte output (the snapshot + per-generator tests gate it).
 *
 * Package/FQN splitting stays in [PackageMapping] (the existing seam those generators already
 * share); this object owns only the per-artifact NAME rules.
 */
object KotlinNaming {

    /**
     * Capitalize the first character. Mirrors the `capitalizeFirst` helper duplicated across the
     * template-helper generators ([KotlinRenderHelperGenerator] etc.). A no-op when the first char
     * is already uppercase (the common case — template short names are PascalCase).
     */
    fun capitalizeFirst(s: String): String =
        if (s.isEmpty()) s else s[0].uppercaseChar() + s.substring(1)

    /** [KotlinExposedTableGenerator]: `shortName + "Table"`. */
    fun tableObjectName(shortName: String): String = shortName + "Table"

    /**
     * The (Kotlin package, Exposed object name) of the table [obj]'s rows are written to: its own,
     * or its base's when [obj] is an extended object ([KotlinTphPlan.extendedTableOwner]).
     */
    fun writeTableObject(obj: MetaObject): Pair<String, String> {
        val (pkg, shortName) = PackageMapping.splitFqn((KotlinTphPlan.extendedTableOwner(obj) ?: obj).name)
        return pkg to tableObjectName(shortName)
    }

    /**
     * [KotlinExposedTableGenerator]: `shortName + "View"` — the read-view Exposed object of a
     * WRITE-THROUGH entity read-view (FR-024 §7, #214). A write-through entity emits TWO Exposed
     * objects: the write `<Short>Table` (from the writable `source.rdb`, derived-free) and this
     * read `<Short>View` (from the read-only replica view source, carrying the derived fields).
     * The distinct suffix keeps the two objects from colliding; this is the SSOT for the read
     * object's name so the repository / controller reads route to the same symbol.
     */
    fun viewObjectName(shortName: String): String = shortName + "View"

    /** [KotlinStoredProcGenerator]: `shortName + "Proc"` — the stored-proc callable object. */
    fun procObjectName(shortName: String): String = shortName + "Proc"

    /**
     * Exposed `Table` (via `ColumnSet` / `FieldSet`) declares its own `val` members
     * (`source`, `columns`, `fields`, `index`, …). A generated column `val` of the same
     * name fails to compile — "hides member of supertype and needs an 'override' modifier"
     * — because a column property can't legally override those members. Used as the guard
     * set for [safeColumnProperty].
     */
    val RESERVED_TABLE_MEMBERS: Set<String> = setOf(
        "source", "fields", "columns", "index", "indices", "primaryKey",
        "tableName", "schemaName", "ddl", "foreignKeys", "checkConstraints", "sequences",
        "autoIncColumn", "realFields", "defaultExpression", "generatedSignature",
        "tableNameWithoutScheme", "tableNameWithoutSchemeSanitized",
    )

    /**
     * The `Table` properties Exposed 1.x ADDS to [RESERVED_TABLE_MEMBERS] (checked with
     * `javap` against exposed-core 1.3.1: `options`, `storageParameters`). Reserved only in
     * the Exposed 1.x output mode: under 0.x neither is a `Table` member, a column property
     * of that name compiles, and renaming it would change working generated code.
     */
    val RESERVED_TABLE_MEMBERS_EXPOSED_1X: Set<String> = setOf("options", "storageParameters")

    /**
     * Unescaped Kotlin property name for a metadata field. Two kinds of name cannot be a
     * Kotlin/JVM property even in backticks and are renamed:
     * - `class` becomes `class_`: Kotlin synthesizes `getClass()`, which clashes with
     *   `java.lang.Object.getClass()`.
     * - `_`, `__`, ... become `field_`: every all-underscore identifier is reserved in Kotlin.
     *
     * Any other name is returned unchanged. A renamed property is paired with `@get:JsonProperty` /
     * `@param:JsonProperty` on the data class so the JSON wire name stays [fieldName].
     */
    fun propertyName(fieldName: String): String = when {
        fieldName == "class" -> "class_"
        fieldName.isNotEmpty() && fieldName.all { it == '_' } -> "field_"
        else -> fieldName
    }

    /** Whether [fieldName] was renamed by [propertyName] (and therefore needs `@JsonProperty`). */
    fun isRenamedProperty(fieldName: String): Boolean = propertyName(fieldName) != fieldName

    /**
     * Prepared names for one field across every Kotlin namespace so generators cannot mix
     * logical model names, JSON wire names, physical DB column names, and Kotlin identifiers.
     */
    data class FieldNames(
        val model: String,
        val json: String,
        val jsonLit: String,
        val column: String,
        val property: String,
        val propertyIdent: String,
        val tableProp: String,
    )

    /** Build the prepared [FieldNames] record for [field] from the single core accessor `field.jsonName`. */
    fun fieldNamesOf(
        field: com.metaobjects.field.MetaField<*>,
        exposedApi: ExposedApi = ExposedApi.V0,
    ): FieldNames {
        val model = field.name
        val json = jsonName(field)
        return FieldNames(
            model = model,
            json = json,
            jsonLit = KotlinWriter.str(json),
            column = com.metaobjects.database.ColumnNaming.resolve(field),
            property = propertyName(model),
            propertyIdent = propertyIdent(model),
            tableProp = safeColumnProperty(model, exposedApi),
        )
    }

    /** Effective JSON property name of [field]: declared `@jsonName` (resolving via `extends`), else `field.name` (ADR-0079). */
    fun jsonName(field: com.metaobjects.field.MetaField<*>): String = field.jsonName

    /** True iff [field] needs `@get:JsonProperty` / `@param:JsonProperty` (declared `@jsonName` or escaped property). */
    fun needsJsonProperty(field: com.metaobjects.field.MetaField<*>): Boolean =
        field.declaredJsonName != null || isRenamedProperty(field.name)

    /**
     * Kotlin source identifier for a metadata field: [propertyName] with Kotlin hard keywords
     * backtick-escaped via [KotlinWriter.escapeName].
     */
    fun propertyIdent(fieldName: String): String = KotlinWriter.escapeName(propertyName(fieldName))

    /**
     * Refuse an object whose fields map to the same generated Kotlin property name
     * (for example declaring both `class` and `class_`, which both map to `class_`).
     */
    fun checkPropertyCollisions(ownerName: String, fieldNames: Iterable<String>) {
        val seen = LinkedHashMap<String, String>()
        for (field in fieldNames) {
            val prop = propertyName(field)
            val prior = seen.putIfAbsent(prop, field)
            if (prior != null && prior != field) {
                throw GeneratorException(
                    "$ownerName: fields \"$prior\" and \"$field\" both map to generated Kotlin member \"$prop\". " +
                        "Rename one if the names are yours. If they come from an outside API, rename one field in the model and set @jsonName on it to keep its JSON name."
                )
            }
        }
    }

    /**
     * [KotlinExposedTableGenerator]: the Kotlin property name for a column. Identity for a
     * normal field; a field whose camelCase name collides with an Exposed `Table`/`ColumnSet`
     * member ([RESERVED_TABLE_MEMBERS], plus [RESERVED_TABLE_MEMBERS_EXPOSED_1X] when
     * [exposedApi] is 1.x) gets a `Column` suffix (e.g. `source` → `sourceColumn`), a JVM-illegal
     * name is renamed as by [propertyName], and Kotlin hard keywords are backtick-escaped.
     * The PHYSICAL column name is unaffected — only the Kotlin val identifier changes — so the
     * persisted schema is unchanged.
     *
     * Every site that names the property passes the run's [exposedApi], so the table that
     * declares it and the code that references it agree.
     */
    fun safeColumnProperty(name: String, exposedApi: ExposedApi = ExposedApi.V0): String {
        val reserved = name in RESERVED_TABLE_MEMBERS ||
            (exposedApi == ExposedApi.V1 && name in RESERVED_TABLE_MEMBERS_EXPOSED_1X)
        if (reserved) return name + "Column"
        return propertyIdent(name)
    }

    /**
     * Refuse an object whose Exposed column properties collide after [safeColumnProperty]
     * escaping (for example `class` + `class_` or `source` + `sourceColumn`).
     */
    fun checkColumnPropertyCollisions(ownerName: String, fieldNames: Iterable<String>, exposedApi: ExposedApi = ExposedApi.V0) {
        val seen = LinkedHashMap<String, String>()
        for (field in fieldNames) {
            val prop = safeColumnProperty(field, exposedApi).removeSurrounding("`")
            val prior = seen.putIfAbsent(prop, field)
            if (prior != null && prior != field) {
                throw GeneratorException(
                    "$ownerName: fields \"$prior\" and \"$field\" both map to generated Exposed column property \"$prop\". " +
                        "Rename one if the names are yours. If they come from an outside API, rename one field in the model and set @jsonName on it to keep its JSON name."
                )
            }
        }
    }

    /**
     * [KotlinSpringControllerGenerator] and the api docs: what a read-only object is called in
     * generated prose, `"report"` for an `object.report` (the declared node or its read model)
     * and `"projection"` otherwise. Prose only: no contract asserts it.
     */
    fun readOnlyNoun(obj: com.metaobjects.`object`.MetaObject): String =
        if (obj.subType == com.metaobjects.`object`.MetaObject.SUBTYPE_REPORT) "report" else "projection"

    /** [KotlinSpringControllerGenerator]: `shortName + "Controller"`. */
    fun controllerName(shortName: String): String = shortName + "Controller"

    /**
     * FR-036 [KotlinEntityGenerator] / [KotlinSpringControllerGenerator]: the per-subtype TPH
     * validation class `shortName + "Validation"`. A discriminator base's union data class is
     * annotation-free (a row of any other subtype stores NULL in a subtype column), so the base
     * controller's per-subtype POST/PATCH validates present values against this annotated,
     * validation-only shape instead. Mirrors the Java port's standalone `<Sub>Dto`.
     */
    fun tphSubtypeValidationName(shortName: String): String = shortName + "Validation"

    /** [KotlinRepositoryGenerator]: `shortName + "RepositoryBase"` — the open persistence base a consumer extends. */
    fun repositoryBaseName(shortName: String): String = shortName + "RepositoryBase"

    /** [KotlinFilterAllowlistGenerator]: `shortName + "FilterAllowlist"`. */
    fun filterAllowlistName(shortName: String): String = shortName + "FilterAllowlist"

    /**
     * [KotlinNamesGenerator]: `shortName + "Names"` — the per-object physical database
     * name constants artifact (table/view name, schema, column names). Mirrors the
     * shipped C# `CSharpNaming.NamesClassName` / TS `<Entity>Names` reference.
     */
    fun namesObjectName(shortName: String): String = shortName + "Names"

    /**
     * [KotlinNamesGenerator]: the SCREAMING_SNAKE member-name segment for a field on the
     * `<Entity>Names` object — the shared prefix of both `<MEMBER>_FIELD` and
     * `<MEMBER>_COLUMN`. (R27, Task 6) [KotlinExposedTableGenerator] builds the SAME
     * string when referencing `<Entity>Names.<MEMBER>_COLUMN` — one shared transform so
     * the table generator's constant REFERENCE and the names generator's constant
     * DECLARATION can never name two different members for the same field.
     */
    fun namesMember(fieldName: String): String = KotlinGenUtil.camelToSnake(fieldName).uppercase()

    /** The constant naming a flattened member's column: `SHIP_TO_STREET_COLUMN`. */
    fun flattenedColumnMember(fieldName: String, memberName: String): String =
        "${namesMember(fieldName)}_${namesMember(memberName)}_COLUMN"

    /**
     * [KotlinSpringControllerGenerator] / [KotlinM2mSupport]: the REST collection segment —
     * the ENTITY NAME snake_cased and then pluralized (`Author` -> `authors`,
     * `PostCategory` -> `post_categories`). Delegates to [RouteNaming], which Java's
     * generator shares, so the two JVM ports cannot drift apart.
     *
     * It was `shortName.lowercase() + "s"`, and the comment here asserted that was
     * "the same trivial rule TS / C# / Java use". Only Java's matched; TS and C# both
     * pluralized irregularly, and TS separated words. One URL, four spellings.
     */
    fun collectionSegment(shortName: String): String = RouteNaming.collectionSegment(shortName)

    /** [KotlinSpringControllerGenerator]: the controller route base `"/api/" + collectionSegment(shortName)`. */
    fun controllerPath(shortName: String): String = "/api/" + collectionSegment(shortName)

    /** As [controllerPath] for a name, honouring `@collectionName` and `naming.collections`. */
    fun controllerPath(obj: com.metaobjects.`object`.MetaObject): String = "/api/" + RouteNaming.collectionSegment(obj)

    /**
     * Output package for TEMPLATE-keyed artifacts: `"$pkg.prompts"`, or the root package when the
     * template has no package. Shared verbatim by the render-helper / output-prompt / output-parser /
     * extractor generators. A value object's own types never land here (ADR-0056): its data class
     * and its extraction mirror live in the value object's package.
     *
     * A no-package template stays in the root package, rather than a bare `prompts` package,
     * because its artifacts reference the value object's own data class — and a no-package value
     * object lives in the root package, which Kotlin cannot reference from a named one.
     */
    fun promptsPackage(pkg: String): String = if (pkg.isEmpty()) "" else "$pkg.prompts"

    /**
     * The `package` file header for a template-tier emission into [pkg]. A no-package template
     * emits into the ROOT package (see [promptsPackage]), where no `package` declaration may
     * appear — the one spelling of that rule for every template-tier generator.
     */
    fun packageHeader(pkg: String): String = KotlinWriter.packageHeader(pkg)

    /**
     * The strict value-object data-class reference for [vo], as [KotlinEntityGenerator] names it —
     * fully qualified unless [vo] has no package. The ONE way any tier names the entity-side type
     * (ADR-0056); mirrors Java's `SpringNaming.valueObjectRef`.
     */
    fun strictRef(vo: MetaObject): String {
        val (pkg, short) = PackageMapping.splitFqn(vo.name)
        return if (pkg.isEmpty()) short else "$pkg.$short"
    }

    /** The mirror class reference for [vo] — [strictRef]'s package with [extractedName]'s name;
     *  the mirror is emitted beside its value object (ADR-0056). */
    fun mirrorRef(vo: MetaObject): String {
        val (pkg, short) = PackageMapping.splitFqn(vo.name)
        val name = extractedName(short)
        return if (pkg.isEmpty()) name else "$pkg.$name"
    }

    /**
     * Fail codegen when a file in [fromPkg] would have to reference [vo]'s root-package types:
     * Kotlin cannot name a root-package class from a named package, so the emitted file would not
     * compile. [what] names the referring site, for the message.
     */
    fun requireReferenceable(fromPkg: String, vo: MetaObject, what: String) {
        if (fromPkg.isEmpty() || PackageMapping.splitFqn(vo.name).first.isNotEmpty()) return
        throw GeneratorException(
            "$what references value object '${vo.name}', which has no package. Kotlin cannot " +
                "reference a root-package class from the named package '$fromPkg' — declare " +
                "'${vo.name}' in a package"
        )
    }

    /**
     * [KotlinExtractSchemaEmitter]: `voShort + "Extracted"` — the all-nullable extraction mirror
     * of a value object, emitted beside it (ADR-0056). Keyed by the VALUE OBJECT's short name,
     * never a template's.
     */
    fun extractedName(voShort: String): String = voShort + "Extracted"

    /** [KotlinRenderHelperGenerator]: `capitalizeFirst(templateShort) + "RenderHelper"`. */
    fun renderHelperName(templateShort: String): String = capitalizeFirst(templateShort) + "RenderHelper"

    /** [KotlinOutputPromptGenerator]: `templateShort + "Prompt"`. */
    /**
     * ADR-0052 D4 — the FR-010 fragment class that tells a model how to format its reply.
     * Renamed from `<Short>Prompt`: generated FROM a `template.prompt` now, the old suffix
     * produced `ClassifyPromptPrompt`. Mirrors Java's `SpringNaming.responseFormatName`.
     */
    fun responseFormatName(templateShort: String): String = capitalizeFirst(templateShort) + "ResponseFormat"

    /** [KotlinOutputParserGenerator]: `templateShort + "Parser"`. */
    fun parserName(templateShort: String): String = capitalizeFirst(templateShort) + "Parser"

    /** [KotlinExtractorGenerator]: `templateShort + "Extractor"`. */
    fun extractorName(templateShort: String): String = capitalizeFirst(templateShort) + "Extractor"

    // ---------------------------------------------------------------------
    // ADR-0038 — reverse-relationship navigation via explicit FK finders.
    //
    // For each FK an entity `E` holds (an `identity.reference`), `E`'s relations
    // file gains an Exposed query function returning the `E` rows matching a given
    // target id. The CROSS-PORT INVARIANT is the FK-FIELD DERIVATION (PascalCase,
    // drop a single trailing `Id`) — unique within an entity by construction, so
    // same-pair FKs (GameSession → Scene ×3) yield three DISTINCT finders, never
    // colliding, with no `@reverseName` vocabulary. The function name is idiomatic
    // (`findBy<FkField>` — the entity is the receiver table, so it is implied).
    // ---------------------------------------------------------------------

    /**
     * The reverse-finder disambiguator segment derived from an FK field name:
     * PascalCase, dropping a single trailing `Id` (but never reducing a bare
     * `id`/`Id` to the empty string). E.g. `currentSceneId` → `CurrentScene`;
     * `playerId` → `Player`; `id` → `Id`.
     */
    fun reverseFinderFkSegment(fkFieldName: String): String {
        val pascal = capitalizeFirst(fkFieldName)
        return if (pascal.length > 2 && pascal.endsWith("Id")) pascal.dropLast(2) else pascal
    }

    /** [KotlinRelationsGenerator]: reverse single-value finder name `findBy<FkField>`. */
    fun reverseFinderName(fkFieldName: String): String = "findBy" + reverseFinderFkSegment(fkFieldName)

    /** [KotlinRelationsGenerator]: reverse batched finder name `findBy<FkField>In`. */
    fun reverseFinderInName(fkFieldName: String): String = reverseFinderName(fkFieldName) + "In"

    /**
     * Render the per-package `Actors<A>` functional interface (ADR-0067 §7), shared
     * byte-identically by [KotlinSpringControllerGenerator] (under `api.guard: required`) and
     * [KotlinServiceRoutesGenerator] so one Spring `Actors<A>` bean serves both CRUD controllers
     * and declared-operation routes in the same package.
     */
    fun renderActors(ktPkg: String): String {
        val w = KotlinWriter().packageName(ktPkg)
        w.use("jakarta.servlet.http.HttpServletRequest")
        w.doc(
            "GENERATED — who is calling: the project's own reading of a request (ADR-0067 §7).",
            "Return `null` for an anonymous caller. ${GeneratorUtil.EDIT_NOTE}",
            "",
            "@param A the actor type the project resolves from a request",
        )
        w.block("fun interface Actors<A> {") {
            w.line("fun actorOf(request: HttpServletRequest): A")
        }
        return w.toString()
    }
}
