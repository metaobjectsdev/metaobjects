package com.metaobjects.generator.kotlin

import com.metaobjects.database.CoreDBMetaDataProvider
import com.metaobjects.field.BooleanField
import com.metaobjects.field.CurrencyField
import com.metaobjects.field.DateField
import com.metaobjects.field.DecimalField
import com.metaobjects.field.DoubleField
import com.metaobjects.field.EnumField
import com.metaobjects.field.FloatField
import com.metaobjects.field.IntegerField
import com.metaobjects.field.LongField
import com.metaobjects.field.MapField
import com.metaobjects.field.MetaField
import com.metaobjects.field.StringField
import com.metaobjects.field.TimeField
import com.metaobjects.field.TimestampField
import com.metaobjects.field.UuidField
import com.metaobjects.field.UriField
import com.metaobjects.field.InetField
import com.metaobjects.field.DurationField
import com.metaobjects.`object`.MetaObject
import com.metaobjects.generator.kotlin.writer.KotlinClassName
import com.metaobjects.generator.kotlin.writer.KotlinTypeName
import com.metaobjects.generator.kotlin.writer.KotlinTypes.ANY
import com.metaobjects.generator.kotlin.writer.KotlinTypes.BOOLEAN
import com.metaobjects.generator.kotlin.writer.KotlinTypes.DOUBLE
import com.metaobjects.generator.kotlin.writer.KotlinTypes.FLOAT
import com.metaobjects.generator.kotlin.writer.KotlinTypes.INT
import com.metaobjects.generator.kotlin.writer.KotlinTypes.LONG
import com.metaobjects.generator.kotlin.writer.KotlinTypes.MAP
import com.metaobjects.generator.kotlin.writer.KotlinTypes.STRING

/**
 * Centralized mapping from MetaField subtype to (a) [KotlinTypeName] for data class
 * properties and (b) the Exposed `Table` column statement.
 *
 * Per the codegen-kotlin spec §6 (type mapping table). Tier-1 invariant: the *semantic*
 * type per field subtype is identical across all language ports. The exact Kotlin/Exposed
 * names are Tier-2 idiomatic per port.
 *
 * Coverage: 7 primitive types + currency + enum + uuid + decimal. R6 Plan 2a: `field.uuid`
 * is a real [UuidField] JVM class, matched by instanceof (native `java.util.UUID` binding).
 * SP-A: `field.decimal` maps to native `java.math.BigDecimal` + Exposed `decimal(p, s)`.
 * Object / class etc. still throw IllegalArgumentException with a clear message; add support
 * per real consumer ask.
 */
object KotlinTypeMapper {

    /**
     * The width a string-backed `field.enum` column had when no length was configured. The
     * packaged generators no longer use it (that case is `text` now, as `meta migrate` creates
     * it); it stays so a generator ejected earlier, which still names it, keeps compiling.
     */
    const val ENUM_VARCHAR_LEN = 64

    /**
     * The VARCHAR width of a string-backed `field.enum`'s column: core's
     * [com.metaobjects.database.EnumLength.resolveMaxLength] (its `@maxLength`, else the
     * project's `enums.maxLength`, refusing a member that does not fit). Null when no length
     * is configured, and then the column is `text`, as `meta migrate` creates it.
     */
    fun enumVarcharLength(field: EnumField): Long? =
        com.metaobjects.database.EnumLength.resolveMaxLength(field)

    /**
     * Threshold beyond which a [StringField]'s `@maxLength` is treated as unbounded text and
     * emitted as Exposed `text(name)` rather than `varchar(name, N)`. Chosen at 4000 — the
     * customary Postgres inline-VARCHAR cutoff (TOAST boundary); larger values are better
     * served by `TEXT`, which Exposed maps to `text(name)`.
     */
    private const val VARCHAR_TEXT_THRESHOLD = 4000

    /**
     * Attribute name read off any field to override the default Exposed column type
     * (R6 Plan 2b — the registered physical `@dbColumnType` attr on the `dbProvider`,
     * [CoreDBMetaDataProvider.DB_COLUMN_TYPE]). The loader has already validated the
     * (logical subtype × value) pairing against the closed set; here we only ROUTE the
     * already-legal value to the matching Exposed column. Recognised values
     * (case-insensitive), all leaving the Kotlin data-class property type unchanged:
     * - `uuid` (on [StringField]) — emit Exposed `uuid("col")` instead of `text("col")`.
     *   Postgres maps this to the native `uuid` column type; the property stays `String`
     *   (Exposed coerces String ↔ uuid at the SQL boundary). The narrow "uuid column +
     *   String native type" escape hatch; `field.uuid` is preferred when a native UUID
     *   property is wanted.
     * - `jsonb` (on [StringField]) — emit Exposed `jsonb("col", { it }, { it })` (a real
     *   Postgres `JSONB` column). The property stays a raw-JSON `String`; the identity
     *   encode/decode functions pass the JSON text straight through.
     * Timestamp timezone-awareness is NOT a `@dbColumnType` value anymore (ADR-0036
     * Wave 2): a `field.timestamp` is an absolute INSTANT (`Column<java.time.Instant>`,
     * file-local `instantWithTimeZone("col")`, Postgres `timestamp with time zone`) by
     * DEFAULT, and the `@localTime:true` boolean is the rare naive opt-out (plain
     * `datetime("col")`, Postgres `timestamp without time zone`, `LocalDateTime`). See
     * [localTimeOptIn] / [EXPOSED_INSTANT_TZ_FN].
     *
     * Unknown values fall through to the default mapping for the field type.
     */
    private val ATTR_DB_COLUMN_TYPE = CoreDBMetaDataProvider.DB_COLUMN_TYPE

    /** `@localTime` boolean attr on [TimestampField] — ADR-0036 Wave 2 naive opt-out. */
    private val ATTR_LOCAL_TIME = CoreDBMetaDataProvider.LOCAL_TIME

    /** `@dbColumnType` value on [StringField] that selects Exposed `uuid("col")`. */
    private val DB_COLUMN_TYPE_UUID = CoreDBMetaDataProvider.DB_COLUMN_TYPE_UUID

    /**
     * `@dbColumnType` value on [StringField] that emits a real Postgres `JSONB` column
     * (matching the other ports). The Kotlin property stays a raw-JSON `String`; the
     * Exposed `jsonb(name, encoder, decoder)` extension is emitted with identity
     * String encode/decode so the raw JSON text passes straight through.
     *
     * Note: this is the **raw-string** open-JSON path for `field.string`. The
     * typed-object JSONB path on `field.object` (`@storage=jsonb`) lives in
     * [KotlinExposedTableGenerator]'s object-column emission and uses
     * `jsonb("col", encoder, decoder)` with the shared Jackson `metaJsonbMapper`.
     */
    private val DB_COLUMN_TYPE_JSONB = CoreDBMetaDataProvider.DB_COLUMN_TYPE_JSONB

    /**
     * The kotlinx-serialization JSON-value type a `field.string @dbColumnType=jsonb` open-bag is
     * exposed as (issue #98). `JsonElement` is the idiomatic "any JSON value" type — kotlinx is
     * still this port's payload substrate (the FR-006 prompt payloads + enums), and its runtime
     * `Json.parseToJsonElement` needs no compiler plugin. (The typed `field.object` / `field.map`
     * jsonb columns, by contrast, now use the shared Jackson `metaJsonbMapper`, not kotlinx.) So a
     * client sends/receives a real JSON object rather than a double-encoded string.
     *
     * Used UNIFORMLY at every layer — the persistence holder ([kotlinTypeName], i.e. the entity
     * data class reused as the entity-CRUD DTO), the REST payload ([payloadTypeName]), and the
     * Exposed column codec ([exposedColumnSpec], which decodes the JSONB text to a `JsonElement`).
     * Matching the maintainer decision on #98: uniform parsed value at the API boundary across all
     * ports (TS `z.unknown()`, Python `Any`, C# `JsonDocument`). The wire/serialized form stays
     * byte-identical to those ports (`{...}`); only the in-process Kotlin type is `JsonElement`.
     */
    private val JSON_VALUE_TYPE = KotlinClassName("kotlinx.serialization.json", "JsonElement")

    /**
     * Name of the generated, file-local Exposed extension function emitted for an
     * instant (default, non-`@localTime`) [TimestampField]. It returns a
     * `Column<java.time.Instant>` whose `sqlType()` is `TIMESTAMP WITH TIME ZONE` — so the
     * column type MATCHES the `Instant` data-class property (zero `Instant`↔`OffsetDateTime`
     * coercion) while keeping the TZ-aware Postgres column (offset→UTC normalization, the
     * persistence-conformance contract). [KotlinExposedTableGenerator] emits the supporting
     * `ColumnType<Instant>` + this extension once per generated table file that needs it; it
     * lives in the table's own package, so no cross-file import is required (the column
     * function returns `null` from [exposedColumnImport]).
     */
    const val EXPOSED_INSTANT_TZ_FN = "instantWithTimeZone"

    /**
     * Name of the generated, file-local Exposed extension function emitted for a
     * [UriField] (ADR-0036/0037 Wave 3). Returns a `Column<java.net.URI>` whose
     * `sqlType()` is `text` (Postgres has no uri type), so the column type MATCHES the
     * `java.net.URI` data-class property while persisting plain text.
     * [KotlinExposedTableGenerator] emits the supporting `ColumnType<URI>` + this extension
     * into the package-shared [MetaInetUriColumnType] support file.
     */
    const val EXPOSED_URI_FN = "uriColumn"

    /**
     * Name of the generated, file-local Exposed extension function emitted for an
     * [InetField] (ADR-0036/0037 Wave 3). Returns a `Column<java.net.InetAddress>` whose
     * `sqlType()` is the Postgres-native `inet`, so the column type MATCHES the
     * `java.net.InetAddress` data-class property while using the native inet column.
     * [KotlinExposedTableGenerator] emits the supporting `ColumnType<InetAddress>` + this
     * extension into the package-shared [MetaInetUriColumnType] support file.
     */
    const val EXPOSED_INET_FN = "inetColumn"

    /**
     * Name of the generated, file-local Exposed extension function emitted for a
     * [DurationField]. Returns a `Column<java.time.Duration>` whose `sqlType()` is the
     * Postgres-native `INTERVAL` (elsewhere a BIGINT count of microseconds), so the
     * column type MATCHES the `java.time.Duration` data-class property.
     * [KotlinExposedTableGenerator] emits the supporting `ColumnType<Duration>` + this extension
     * into the package-shared `MetaDurationColumnType` support file.
     */
    const val EXPOSED_DURATION_FN = "durationColumn"

    /** [EXPOSED_DURATION_FN] for an `isArray` duration: `INTERVAL[]` on Postgres, a JSON text array of microsecond counts elsewhere. */
    const val EXPOSED_DURATION_ARRAY_FN = "durationArrayColumn"

    /**
     * Name of the generated, file-local Exposed extension function emitted for a
     * `field.string @dbColumnType=uuid` column (R6 Plan 2b physical escape hatch; ADR-0037:
     * `@dbColumnType` is physical-ONLY, so the field's logical/native Kotlin type stays
     * `String` — see [kotlinTypeName]'s `StringField` arm, unconditional on `@dbColumnType`).
     * Returns a `Column<String>` whose `sqlType()` is the Postgres-native `uuid` — so the
     * column type MATCHES the generated entity/controller's `String` property while the
     * physical column stays native uuid (every JDBC/DDL concern DELEGATED to Exposed's own
     * `UUIDColumnType`; this helper converts only at the Kotlin-value boundary). Previously this
     * emitted a bare `uuid(...)`/`javaUUID(...)` native `Column<UUID>` — self-consistent on the
     * TABLE in isolation, but a `String`/`UUID` mismatch against the generated entity data class
     * and controller (`KotlinSpringControllerGenerator` casts `p.value as String` and binds
     * `dto.externalId: String` directly against the column), which never compiled once a
     * controller was generated+compiled for such an entity. [KotlinExposedTableGenerator] emits
     * the supporting `ColumnType<String>` + this extension into the package-shared
     * `MetaUuidStringColumnType` support file.
     */
    const val EXPOSED_UUID_STRING_FN = "uuidString"

    /**
     * Builder extension for a native `field.uuid` column: a `Column<java.util.UUID>` that binds
     * through Postgres' native `uuid` type and as its 36-character text everywhere else (MySQL and
     * SQLite store a uuid as text, where Exposed's own `uuid()` binds 16 raw bytes and a filter
     * on the column never matches). Lives in the package-shared `MetaPortableColumnTypes` support file.
     */
    const val EXPOSED_PORTABLE_UUID_FN = "portableUuid"

    /**
     * Builder extension for a `field.decimal` column: a `Column<BigDecimal>` that binds a value as
     * the exact decimal on every engine but SQLite, which has no decimal and compares a bound
     * decimal string with a REAL as text (so `x > 0` is never true). Same support file as
     * [EXPOSED_PORTABLE_UUID_FN].
     */
    const val EXPOSED_PORTABLE_DECIMAL_FN = "portableDecimal"

    /**
     * Builder extension for an `isArray` `field.decimal` column: a `Column<List<BigDecimal>>` that is a
     * native `NUMERIC[]` on Postgres and a JSON text array of canonical strings on MySQL and SQLite,
     * which have no array type. Same support file as [EXPOSED_PORTABLE_DECIMAL_FN].
     */
    const val EXPOSED_PORTABLE_DECIMAL_ARRAY_FN = "portableDecimalArray"

    /**
     * Builder extension for an int-backed `isArray` `field.enum` column: a `Column<List<E>>` holding each
     * member's declared integer, as a native `INTEGER[]` on Postgres and a JSON text array of numbers on
     * MySQL and SQLite. Its own support file, emitted only for a package with such a column; the two `when` lambdas it takes
     * are the generated symbol↔int mapping.
     */
    const val EXPOSED_PORTABLE_INT_ENUM_ARRAY_FN = "portableIntEnumArray"

    /**
     * Compute the generated Kotlin enum-class name for an [EnumField] hung off [entity].
     *
     * Returns {@code null} when [field] is not an {@link EnumField} (the caller should
     * fall through to the generic [kotlinTypeName] mapping).
     *
     * Shared-enum naming (FR-019 / ADR-0026): when [field]'s `extends` chain reaches a
     * package-level ABSTRACT {@code field.enum} that is a direct child of the metadata root — a
     * shared-enum DECLARATION, resolved by the single cross-generator authority
     * [EnumField.resolveSharedEnumDeclaration] (metadata module; the SAME function the Java/Spring
     * port and the loader's #246 validator use) — the type is named for THAT declaration and
     * collapses every field reaching it onto ONE class, however many hops away (a projection or
     * value-object field included: #259's per-object remedy is superseded — see that method's
     * Javadoc for the full rule, including the own-{@code @values}/{@code @intValueMap}
     * short-circuit). A declaration marked `@provided` is never generated: the answer is the
     * class [provided] names for it ([Fr019SharedEnum.providedClassName]), and an unconfigured one
     * is a `GeneratorException` here, in whichever generator asked. Every caller gets that answer
     * from this one function. With no reachable declaration the field keeps its per-object
     * {@code <EntityShortName><FieldNamePascalCase>} naming, in the same Kotlin package as the
     * entity (derived from the entity's metadata FQN via [PackageMapping.splitFqn]).
     *
     * Entity-prefixing (the inline case) prevents collisions across entities (e.g.,
     * {@code Player.status} → {@code PlayerStatus}; {@code Game.status} → {@code GameStatus}).
     * When [entity] is null (e.g., bare-mapper unit tests) the inline-case enum class is rendered
     * with no package prefix and no entity-name prefix — only the field name pascalised — so the
     * helper still produces a useful class name for documentation / debug output. Generators that
     * actually emit code always pass the owning entity.
     */
    fun enumTypeName(
        field: MetaField<*>,
        entity: MetaObject?,
        provided: Fr019SharedEnum.ProvidedEnumConfig,
    ): KotlinClassName? {
        if (field !is EnumField) return null

        val declaration = Fr019SharedEnum.resolveSharedEnumDecl(field)
        if (declaration != null) {
            if (Fr019SharedEnum.isProvided(declaration)) return Fr019SharedEnum.providedClassName(declaration, provided)
            val (declPkg, declShort) = PackageMapping.splitFqn(declaration.name)
            return KotlinClassName(declPkg, declShort.replaceFirstChar { it.uppercase() })
        }

        val fieldPascal = field.name.replaceFirstChar { it.uppercase() }
        return if (entity == null) {
            KotlinClassName("", fieldPascal)
        } else {
            // An extended object writes its base's table, so a stored column has the base's enum type.
            val owner = if (KotlinGenUtil.isDerivedField(field)) entity
                else KotlinTphPlan.extendedTableOwner(entity) ?: entity
            val (pkg, entityShort) = PackageMapping.splitFqn(owner.name)
            KotlinClassName(pkg, entityShort + fieldPascal)
        }
    }

    /**
     * [enumTypeName] with no provided-enum config: the same resolution, except that a `@provided`
     * declaration is named by the class in its own package and nothing throws.
     */
    @Deprecated(
        "Pass the generator's Fr019SharedEnum.ProvidedEnumConfig.fromArgs(args) as a third argument, so a " +
            "@provided enum is typed by its configured class. Without it a @provided enum is named by the " +
            "class in its declaration's own package.",
    )
    fun enumTypeName(field: MetaField<*>, entity: MetaObject?): KotlinClassName? =
        enumTypeName(field, entity, Fr019SharedEnum.ProvidedEnumConfig.DECLARATION_PACKAGE)

    /** Map a MetaField to its data-class property [KotlinTypeName]. */
    fun kotlinTypeName(field: MetaField<*>): KotlinTypeName = when (field) {
        // This is the SCALAR/element mapper — `isArray` List<…> wrapping is applied by the
        // CALLERS (entity + payload generators), so a `field.string`'s element type is plain
        // String even when isArray (the column DDL `text[]` is derived separately in
        // [exposedColumnSpec]). `@dbColumnType=jsonb` is the open JSON bag — a parsed JSON value
        // (kotlinx `JsonElement`, issue #98), uniform with the payload + Exposed column codec so
        // the entity-CRUD DTO is never a double-encoded String. Plain strings stay String.
        is StringField    ->
            if (dbColumnType(field) == DB_COLUMN_TYPE_JSONB) JSON_VALUE_TYPE else STRING
        is IntegerField   -> INT
        is LongField      -> LONG
        is DoubleField    -> DOUBLE
        // field.decimal → exact-precision java.math.BigDecimal (NUMERIC/DECIMAL). NEVER a
        // floating type — the whole point of field.decimal is to avoid float rounding.
        is DecimalField   -> KotlinClassName("java.math", "BigDecimal")
        // REAL (float4) — distinct single-precision arm so field.float round-trips as
        // Kotlin Float / Exposed REAL, separate from field.double (float8). See R6.
        is FloatField     -> FLOAT
        is BooleanField   -> BOOLEAN
        is DateField      -> KotlinClassName("java.time", "LocalDate")
        // field.time → java.time.LocalTime / Exposed `time(...)` (Postgres TIME). The
        // wall-clock-only sibling of DateField; the wire form is "HH:MM:SS".
        is TimeField      -> KotlinClassName("java.time", "LocalTime")
        // Default for field.timestamp is `java.time.Instant` — an absolute UTC instant
        // (Postgres `timestamp with time zone`), whose cross-port wire value carries a
        // `Z` (ADR-0036 Wave 2). The rare `@localTime:true` naive opt-out is the zone-less
        // wall-clock shape (`yyyy-MM-dd'T'HH:mm:ss`, no `Z`), which is `java.time.LocalDateTime`
        // (an Instant cannot carry a zone-less wall clock — Jackson 400s on it), paired with
        // the Exposed `datetime` column. Mirrors the Java SpringTypeMapper flip.
        is TimestampField ->
            if (localTimeOptIn(field)) KotlinClassName("java.time", "LocalDateTime")
            else KotlinClassName("java.time", "Instant")
        // Currency: integer minor units on the wire (project-wide invariant). Same JVM
        // representation as Long; surfaced as its own arm so the semantic is documented
        // and downstream tooling can branch on subtype.
        is CurrencyField  -> LONG
        // Enum (string-backed v1): emit as Kotlin String. Generating a real enum class
        // requires materialising the `@values` set into a top-level declaration — deferred
        // until the enum-class generator lands (see field-constants enum design doc).
        is EnumField      -> STRING
        // field.uuid → native java.util.UUID property (R6 Plan 2a). This is the SCALAR/element
        // type — `isArray` List<UUID> wrapping is applied by the callers; the native `uuid[]`
        // column DDL is derived separately in [exposedColumnSpec]. `@dbColumnType=uuid` on a
        // field.string is the separate physical escape hatch and keeps the String property —
        // handled by the StringField arm, not here.
        is UuidField      -> KotlinClassName("java.util", "UUID")
        // field.uri → native java.net.URI property (ADR-0036/0037 Wave 3). The DB column is
        // plain text (Postgres has no uri type); the file-local `uriColumn(...)` extension
        // gives a `Column<URI>` so the property and column types match.
        // #234: a @lenient field.uri degrades to a plain String (no native URI type, no validator).
        is UriField       -> if (lenientNetField(field)) STRING else KotlinClassName("java.net", "URI")
        // field.inet → native java.net.InetAddress property (ADR-0036/0037 Wave 3). The DB
        // column is the Postgres-native inet type; the file-local `inetColumn(...)` extension
        // gives a `Column<InetAddress>`. #234: a @lenient field.inet degrades to a plain String.
        is InetField      -> if (lenientNetField(field)) STRING else KotlinClassName("java.net", "InetAddress")
        // field.duration → native java.time.Duration property. The DB column is the Postgres-native
        // interval (a BIGINT count of microseconds elsewhere); the file-local `durationColumn(...)` extension gives a
        // `Column<Duration>`, and the wire is the canonical ISO-8601 string (MetaDurationWire).
        is DurationField  -> KotlinClassName("java.time", "Duration")
        // field.map → an open-keyed Map<String, V> stored in a single jsonb column.
        // Keys are always String. The value type is the scalar named by @valueType,
        // or (for an @objectRef map) the referenced VO — which needs the loader to
        // resolve, so the VO case is handled by KotlinEntityGenerator.resolveElementType;
        // here the @objectRef branch falls back to Map<String, Any>.
        is MapField       -> MAP.parameterizedBy(STRING, mapValueScalarTypeName(field) ?: ANY)
        else -> throw IllegalArgumentException(
            "unsupported Kotlin type mapping for ${field::class.simpleName} '${field.name}'"
        )
    }

    /**
     * True iff [field] is the `field.string @dbColumnType=jsonb` open JSON bag — the sanctioned
     * "arbitrary JSON value" pattern whose physical column is JSONB while its logical subtype stays
     * `string`. The single source of truth both the payload type ([payloadTypeName]) and the
     * extract-mapper bridge ([KotlinExtractorGenerator]) dispatch on, so the two sites stay in
     * lockstep. Resolved THROUGH the `extends` chain (same as [dbColumnType]) so a projection field
     * that binds a base-entity jsonb column via `extends:` inherits the open-bag treatment.
     */
    fun isJsonbOpenBag(field: MetaField<*>): Boolean =
        field is StringField && dbColumnType(field) == DB_COLUMN_TYPE_JSONB

    /**
     * Map a MetaField to its [KotlinTypeName] for a REST/serialization **payload** property
     * (the value-object data classes the template tier binds to, ADR-0056).
     *
     * For the `field.string @dbColumnType=jsonb` open bag this is the parsed JSON value
     * [JSON_VALUE_TYPE] (issue #98). As of the #98 uniform-parsed-value cutover this now AGREES
     * with [kotlinTypeName] at every subtype — the persistence holder (entity data class reused as
     * the entity-CRUD DTO) and the Exposed column ([exposedColumnSpec]) ALSO expose the bag as a
     * `JsonElement`, so there is no longer a payload/persistence split. Retained as a distinct,
     * intention-revealing entry point for the payload generators (and to keep them robust if the
     * two surfaces ever diverge again).
     */
    fun payloadTypeName(field: MetaField<*>): KotlinTypeName =
        if (isJsonbOpenBag(field)) JSON_VALUE_TYPE else kotlinTypeName(field)

    /**
     * The Kotlin value KotlinTypeName for a scalar-valued [MapField] (the type named by its
     * `@valueType` attr — string/int/long/double/float/decimal/boolean/date/time/
     * timestamp/uuid). Returns null when the map carries no `@valueType` (an
     * `@objectRef`-valued map — the VO element type is resolved by the entity generator,
     * which has the loader). The loader has already validated that exactly one of
     * `@valueType` / `@objectRef` is set and that `@valueType` names a scalar subtype.
     */
    fun mapValueScalarTypeName(field: MapField): KotlinTypeName? =
        // ADR-0039: @valueType is an effective property — resolve through extends.
        when (stringAttr(field, MapField.ATTR_VALUE_TYPE, includeParent = true)) {
            StringField.SUBTYPE_STRING    -> STRING
            IntegerField.SUBTYPE_INT      -> INT
            LongField.SUBTYPE_LONG        -> LONG
            DoubleField.SUBTYPE_DOUBLE    -> DOUBLE
            FloatField.SUBTYPE_FLOAT      -> FLOAT
            DecimalField.SUBTYPE_DECIMAL  -> KotlinClassName("java.math", "BigDecimal")
            BooleanField.SUBTYPE_BOOLEAN  -> BOOLEAN
            DateField.SUBTYPE_DATE        -> KotlinClassName("java.time", "LocalDate")
            TimeField.SUBTYPE_TIME        -> KotlinClassName("java.time", "LocalTime")
            // A map's @valueType:timestamp follows the field.timestamp DEFAULT — an
            // absolute instant (ADR-0036 Wave 2). @localTime has no place on a map value.
            TimestampField.SUBTYPE_TIMESTAMP -> KotlinClassName("java.time", "Instant")
            UuidField.SUBTYPE_UUID        -> KotlinClassName("java.util", "UUID")
            else -> null
        }

    /** rc.21 part B: the Exposed column for a text `@dbColumnType` spelling, or null for none. */
    private fun textSpellingColumn(value: String?, colExpr: String): String? {
        if (value == null) return null
        if (value == "text" || value == "varchar" || value == "character varying") return "text($colExpr)"
        val m = Regex("^(varchar|character varying|character)\\(([1-9][0-9]{0,8})\\)$").matchEntire(value) ?: return null
        return if (m.groupValues[1] == "character") "char($colExpr, ${m.groupValues[2]})" else "varchar($colExpr, ${m.groupValues[2]})"
    }

    /**
     * Map a MetaField to the Exposed `Table` column statement (e.g., `varchar("name", 100)`).
     *
     * The default physical column name is [field.name] snake_case-d (Postgres convention:
     * `displayName` → `display_name`). Callers needing a verbatim column name (or a custom
     * one — e.g., the flattened `@storage` path that prefix-joins parent + sub field) use
     * the two-arg overload [exposedColumnSpec] and pass the column name explicitly.
     */
    fun exposedColumnSpec(field: MetaField<*>, exposedApi: ExposedApi = ExposedApi.V0): String =
        exposedColumnSpec(field, "\"${KotlinGenUtil.resolveColumnName(field)}\"", exposedApi)

    /**
     * Return the fully-qualified import required for the Exposed column function this
     * field maps to, or `null` when the column function is a member of [org.jetbrains.exposed.sql.Table]
     * (no import beyond `Table` itself needed).
     *
     * Used by [KotlinExposedTableGenerator] to assemble the per-file import block — without
     * this, generated tables that use `date(...)`, `timestampWithTimeZone(...)`, etc.
     * compile-fail with unresolved-reference errors. Extension functions from the
     * `org.jetbrains.exposed.sql.javatime` package must be imported explicitly.
     *
     * Returns `null` for column functions that are members of `Table` itself
     * (`varchar`, `integer`, `long`, `double`, `bool`, `text`, `uuid`, `enumerationByName`,
     * `binary`) — those are inherited by the `object FooTable : Table(...)` declaration
     * and don't need their own import line.
     */
    fun exposedColumnImport(field: MetaField<*>, exposedApi: ExposedApi = ExposedApi.V0): String? = when (field) {
        is DateField      -> ExposedImports.javatime(exposedApi, "date")
        // field.time → Exposed `time(...)` (javatime extension; needs an explicit import,
        // same as `date(...)`).
        is TimeField      -> ExposedImports.javatime(exposedApi, "time")
        // Default for field.timestamp (ADR-0036 Wave 2) emits the file-local
        // `instantWithTimeZone(...)` extension — a `Column<java.time.Instant>` with
        // `TIMESTAMP WITH TIME ZONE` DDL (see [EXPOSED_INSTANT_TZ_FN]). That helper is
        // emitted into the table's own file by [KotlinExposedTableGenerator], so it needs
        // NO external import — return null for the default branch. The rare `@localTime:true`
        // naive opt-out emits `datetime(...)` — Postgres `timestamp without time zone`,
        // mapped by exposed-java-time to `java.time.LocalDateTime` (the zone-less wall-clock
        // shape) — which needs the javatime `datetime` import.
        is TimestampField -> {
            if (localTimeOptIn(field)) ExposedImports.javatime(exposedApi, "datetime")
            else null
        }
        // `@dbColumnType=jsonb` on a field.string emits the `jsonb(...)` extension, which
        // needs the exposed-json import. `@dbColumnType=uuid` emits `uuidString(...)` — the
        // package-shared file-local extension [EXPOSED_UUID_STRING_FN] (see its doc) — on
        // EITHER [ExposedApi], so (like `uriColumn`/`inetColumn`) it needs NO import here
        // regardless of version. All other StringField shapes (varchar/text) are Table
        // members. A derived `isArray` string emits Exposed's `array<E>("col")` — a Table
        // MEMBER (like uuid/integer), so no import is required (same as the uuid/text paths).
        is StringField    -> when {
            isArrayResolved(field) -> null
            dbColumnType(field) == DB_COLUMN_TYPE_UUID -> null
            dbColumnType(field) == DB_COLUMN_TYPE_JSONB -> ExposedImports.json(exposedApi, "jsonb")
            else -> null
        }
        // field.map emits the `jsonb(...)` extension (single JSONB column), which needs
        // the exposed-json import — same as the `@dbColumnType=jsonb` string path.
        is MapField       -> ExposedImports.json(exposedApi, "jsonb")
        // field.uuid (scalar, non-array) → `uuid(...)` under 0.x (a Table member — no
        // import) but `javaUUID(...)` under 1.x (issue #390), same reasoning as the
        // `@dbColumnType=uuid` StringField case above. The array arm stays a Table member
        // (`array<E>("col", columnType)`) under both — only the explicit element
        // `UUIDColumnType()` instance it's handed changes, inline-qualified in
        // [exposedColumnSpec] rather than imported, so it needs no import here.
        is UuidField      -> null
        // IntegerField, LongField, DoubleField, FloatField, BooleanField, CurrencyField, and
        // EnumField all map to member functions on Table. No additional import required.
        else -> null
    }

    /**
     * Same as [exposedColumnSpec], but with an explicit column-name EXPRESSION rather
     * than a bare name — the caller renders it (a quoted string literal, or — Task 6 —
     * an `<Entity>Names.<FIELD>_COLUMN` constant reference), and this mapper stays
     * ignorant of where the string came from: its job is the column TYPE, not the
     * naming policy. Used by the `@storage: "flattened"` codepath to emit prefixed
     * columns (e.g., `address_street`) for nested object.value fields without mutating
     * the underlying MetaField, and by [KotlinExposedTableGenerator]'s per-entity column
     * loop.
     */
    fun exposedColumnSpec(field: MetaField<*>, colExpr: String, exposedApi: ExposedApi = ExposedApi.V0): String = when (field) {
        is StringField    -> {
            // Phase 1 (dbColumnType slim-and-derive): a `field.string` + `isArray` DERIVES a
            // native Postgres `text[]` via Exposed's `array<E>("col", columnType)` Table member.
            // The element ColumnType is explicit (TextColumnType) so emission never depends on
            // Exposed's reified resolveColumnType picking VARCHAR vs TEXT for String — `text[]`
            // matches the canonical migrate-ts DDL. Derivation wins over any `@dbColumnType`.
            // Inline-qualified (not imported) so it reads correctly under either [ExposedApi].
            //
            // `@dbColumnType=uuid` opt-in: emit `uuidString("col")` — the package-shared
            // `Column<String>` extension (see [EXPOSED_UUID_STRING_FN]'s doc) — on EITHER
            // [ExposedApi]. ADR-0037: `@dbColumnType` is PHYSICAL-only, so the Kotlin
            // data-class property stays `String` (unconditional — see [kotlinTypeName]'s
            // `StringField` arm); Exposed has no codec layer below its typed `Column<T>` (unlike
            // Java's OMDB, which converts at its JDBC codec beneath the ORM), so this helper IS
            // that layer — it persists through the real Postgres `uuid` type (delegating every
            // JDBC/DDL concern to Exposed's own `UUIDColumnType`) while converting only at the
            // Kotlin-value boundary, so adopters can convert a string-shaped FK column to the
            // native Postgres uuid type without changing their data class shape. (Previously
            // this emitted a bare `uuid("col")`/`javaUUID("col")` — a native `Column<UUID>` that
            // was self-consistent on the table alone but mismatched the generated entity/
            // controller's `String` property; see [EXPOSED_UUID_STRING_FN]'s doc.)
            //
            // `@dbColumnType=jsonb` opt-in: emit a real Postgres `JSONB` column via the
            // Exposed `jsonb(name, encoder, decoder)` extension with identity String
            // functions (the property stays raw-JSON `String`; the JSON text passes
            // straight through). Matches the other ports' JSONB emission — a TEXT column
            // would never round-trip to JSONB through the introspection corpus.
            if (isArrayResolved(field)) {
                "array<String>($colExpr, ${ExposedImports.core(exposedApi, "TextColumnType")}())"
            } else when (dbColumnType(field)) {
                DB_COLUMN_TYPE_UUID  -> "$EXPOSED_UUID_STRING_FN($colExpr)"
                // `@dbColumnType=jsonb` open bag (#98): decode the JSONB text to a kotlinx
                // `JsonElement` (so the data-class property + CRUD DTO is a parsed JSON value, not
                // a double-encoded String) and encode it back via `toString()` (a JsonElement's
                // toString is canonical JSON). `Json.parseToJsonElement` returns a concrete
                // `JsonElement`, which ANCHORS the Exposed column's generic to `Column<JsonElement>`
                // (the `{ it }` identity codec would have left it `Column<String>`). The table file
                // imports `kotlinx.serialization.json.Json` (see KotlinExposedTableGenerator).
                DB_COLUMN_TYPE_JSONB -> "jsonb($colExpr, { it.toString() }, { Json.parseToJsonElement(it) })"
                // rc.21 part B (fix round M6): the text spellings. `character(n)` is Exposed's
                // `char(name, n)`, a sized varchar `varchar(name, n)`; an unbounded varchar or `text`
                // is `text(name)` (Exposed has no unbounded varchar; Postgres treats them alike).
                else -> textSpellingColumn(dbColumnType(field), colExpr) ?: run {
                    // Dispatch to Exposed `text(name)` when the field is unbounded text:
                    //   (1) no `@maxLength` declared — the DEFAULT for `field.string` (Phase 1:
                    //       no-maxLength string → `text`, matching the canonical TS Postgres DDL), OR
                    //   (2) `@maxLength` exceeds the VARCHAR/TEXT cutoff (Postgres TOAST boundary).
                    // Otherwise (a `@maxLength` within the cutoff) emit `varchar(name, N)`.
                    val maxLen = stringMaxLengthOrNull(field)
                    if (maxLen == null || maxLen > VARCHAR_TEXT_THRESHOLD) "text($colExpr)"
                    else "varchar($colExpr, $maxLen)"
                }
            }
        }
        is IntegerField   -> "integer($colExpr)"
        is LongField      -> "long($colExpr)"
        is DoubleField    -> "double($colExpr)"
        // Exposed `float(name)` maps to Postgres REAL (float4); `double` maps to
        // DOUBLE PRECISION (float8). Keeps field.float distinct on the wire. See R6.
        is FloatField     -> "float($colExpr)"
        // field.decimal → Exposed `decimal(name, precision, scale)` (Postgres NUMERIC(p,s)).
        // A declared @precision gives `portableDecimal(name, p, s)`; with none the column is
        // unbounded (plain NUMERIC, nothing rounded on read), as the schema owner emits it.
        //
        // An `isArray` decimal is a native `NUMERIC[]` on Postgres (the schema owner declares no bound on
        // the elements; the wire layer has range-checked each against @precision/@scale), read unrounded.
        is DecimalField   ->
            if (isArrayResolved(field)) "$EXPOSED_PORTABLE_DECIMAL_ARRAY_FN($colExpr)"
            else if (isUnboundedDecimal(field)) "$EXPOSED_PORTABLE_DECIMAL_FN($colExpr)"
            else "$EXPOSED_PORTABLE_DECIMAL_FN($colExpr, ${decimalPrecision(field)}, ${decimalScale(field)})"
        is BooleanField   -> "bool($colExpr)"
        is DateField      -> "date($colExpr)"
        // field.time → Exposed `time(name)` (Postgres TIME, java.time.LocalTime).
        is TimeField      -> "time($colExpr)"
        // Default for field.timestamp is TZ-aware (`java.time.Instant`) — ADR-0036 Wave 2:
        // emits the file-local `instantWithTimeZone(...)` extension, a
        // `Column<java.time.Instant>` (matches the Instant data class) whose DDL is
        // `TIMESTAMP WITH TIME ZONE` (see [EXPOSED_INSTANT_TZ_FN]). The rare `@localTime:true`
        // naive opt-out emits `datetime(...)` — Postgres `timestamp without time zone`
        // (`java.time.LocalDateTime`), the zone-less wall-clock shape.
        is TimestampField -> {
            if (localTimeOptIn(field)) "datetime($colExpr)"
            else "$EXPOSED_INSTANT_TZ_FN($colExpr)"
        }
        // Currency stored as BIGINT minor units — same as Long. Separate arm for
        // semantic clarity (a future migration generator can branch on it).
        is CurrencyField  -> "long($colExpr)"
        // Enum stored as VARCHAR for v1. Proper enum-column handling needs the generated
        // enum class (Exposed's `customEnumeration` / `enumerationByName` takes a KClass<E>)
        // and is intentionally deferred.
        is EnumField      -> enumVarcharLength(field)?.let { "varchar($colExpr, $it)" } ?: "text($colExpr)"
        // field.uuid → Exposed's first-class `uuid(name)` under 0.x (native Postgres uuid
        // column, java.util.UUID) or `javaUUID(name)` under 1.x (issue #390 — 1.x's `uuid()`
        // binds `kotlin.uuid.Uuid` instead; `javaUUID` is the replacement that keeps
        // `Column<java.util.UUID>`, matching the data-class property). R6 Plan 2a: matched by
        // instanceof now that UuidField is a real JVM class. Phase 1: with `isArray` it
        // DERIVES a native Postgres `uuid[]` via Exposed's `array<E>("col", columnType)`
        // Table member (explicit UUIDColumnType element, inline-qualified per [ExposedApi]) —
        // matching the canonical migrate-ts DDL.
        is UuidField      ->
            if (isArrayResolved(field)) {
                val uuidColumnTypeFqn =
                    if (exposedApi == ExposedApi.V1) ExposedImports.javaUuid("UUIDColumnType")
                    else ExposedImports.core(exposedApi, "UUIDColumnType")
                "array<java.util.UUID>($colExpr, $uuidColumnTypeFqn())"
            } else "$EXPOSED_PORTABLE_UUID_FN($colExpr)"
        // field.uri → file-local `uriColumn(...)` extension: a `Column<java.net.URI>` whose
        // DDL is plain `text` (Postgres has no uri type). The helper lives in the package-shared
        // MetaInetUriColumnType.kt support file (emitted once per package).
        // #234: a @lenient field.uri is a plain `text` column (no uriColumn / Column<URI>).
        is UriField       -> if (lenientNetField(field)) "text($colExpr)" else "$EXPOSED_URI_FN($colExpr)"
        // field.inet → file-local `inetColumn(...)` extension: a `Column<java.net.InetAddress>`
        // whose DDL is the Postgres-native `inet`. The helper lives in the package-shared
        // MetaInetUriColumnType.kt support file (emitted once per package). #234: a @lenient
        // field.inet is a plain `text` column (the native inet column would reject a
        // not-strictly-valid value at INSERT).
        is InetField      -> if (lenientNetField(field)) "text($colExpr)" else "$EXPOSED_INET_FN($colExpr)"
        // field.duration → file-local `durationColumn(...)` (a `Column<java.time.Duration>` over the
        // Postgres-native INTERVAL, a BIGINT count of microseconds elsewhere) or, with `isArray`,
        // `durationArrayColumn(...)` (INTERVAL[] / a JSON text array of microsecond counts). The helpers live in the package-shared
        // MetaDurationColumnType.kt support file.
        is DurationField  ->
            if (isArrayResolved(field)) "$EXPOSED_DURATION_ARRAY_FN($colExpr)" else "$EXPOSED_DURATION_FN($colExpr)"
        // field.map → a single Postgres `JSONB` column holding the JSON object. Same emission
        // as a `field.object` jsonb column (the typed-object JSONB path) — the Exposed
        // `jsonb(name, encoder, decoder)` extension encoded/decoded through the shared Jackson
        // `metaJsonbMapper` (NOT kotlinx — the generated data classes are plain, no compiler
        // plugin). Never flattened; isArray does not apply to a map. The value type V decodes
        // via a Jackson `TypeReference<Map<String, V>>`; this loader-free arm can only name the
        // scalar `@valueType` (an `@objectRef` map falls back to `Any`) — the loader-aware
        // KotlinExposedTableGenerator.buildObjectColumns is where a typed VO map is emitted, and
        // is the normal producer of map columns; this arm keeps the mapper total for direct callers.
        is MapField       -> {
            val valueType = mapValueScalarTypeName(field)?.toString() ?: "Any"
            "jsonb($colExpr, { metaJsonbMapper.writeValueAsString(it) }, " +
                "{ metaJsonbMapper.readValue(it, object : com.fasterxml.jackson.core.type.TypeReference<Map<String, $valueType>>() {}) })"
        }
        else -> throw IllegalArgumentException(
            "unsupported Exposed column mapping for ${field::class.simpleName} '${field.name}'"
        )
    }

    /**
     * Read the `@dbColumnType` attribute (case-folded) for column-type overrides. Resolved
     * THROUGH the `extends` super-field chain (`includeParent = true`), so an `object.projection`
     * field that binds a base-entity column via `extends:` inherits that column's physical type
     * (uuid / jsonb) — exactly as it already inherits `@maxLength` (see
     * [stringMaxLengthOrNull]) and `isArray` (see [isArrayResolved]). Own value still wins
     * (checked first by [MetaData.hasMetaAttr]). Returns null when absent. See
     * [ATTR_DB_COLUMN_TYPE] for recognised values.
     */
    private fun dbColumnType(field: MetaField<*>): String? =
        stringAttr(field, ATTR_DB_COLUMN_TYPE, includeParent = true)?.lowercase()

    /**
     * True iff [field] is an array — own `isArray` flag/attr OR (for an `object.projection`
     * field that binds an array base field via `extends:`) the inherited `isArray` from the
     * super-field chain. Phase 1 derives native Postgres `text[]` / `uuid[]` from this, so
     * resolving it THROUGH `extends` keeps the projection-inheritance contract intact — a
     * projection field inherits its base field's array-ness the same way it inherits
     * `@maxLength` and `@dbColumnType` (own-flag wins; checked first by [MetaField.isArrayType]).
     */
    private fun isArrayResolved(field: MetaField<*>): Boolean {
        if (field.isArrayType()) return true
        // Walk the `extends` super-field chain (defensive against cycles via a visited set).
        var current: MetaField<*>? = field.superField
        val seen = HashSet<String>()
        while (current != null) {
            if (!seen.add(current.name)) break
            if (current.isArrayType()) return true
            current = current.superField
        }
        return false
    }

    /**
     * True iff [field] carries `@localTime=true` (ADR-0036 Wave 2) — the naive wall-clock
     * opt-out. Absent/false (the default) = an absolute instant. Resolved THROUGH the
     * `extends` chain (so a projection field inherits the base column's tz/naive shape).
     * Centralised so the type spec and the import set stay in lockstep — both call this.
     */
    private fun localTimeOptIn(field: MetaField<*>): Boolean =
        booleanAttr(field, ATTR_LOCAL_TIME)

    /**
     * #234 — true iff [field] is a `field.uri` / `field.inet` carrying `@lenient=true` (the opt-out of
     * strict well-formedness). A lenient uri/inet degrades to a plain `String` property + a plain `text`
     * column (no native java.net.URI / InetAddress type, no wire deserializer). ADR-0039: resolving read
     * ([booleanAttr] passes includeParent=true) so an abstract `field.uri @lenient` inherited via
     * `extends` degrades the concrete field too. Public so [KotlinEntityGenerator] shares the SSOT.
     */
    fun lenientNetField(field: MetaField<*>): Boolean =
        (field is UriField || field is InetField) && booleanAttr(field, UriField.ATTR_LENIENT)

    /**
     * True iff [field] is a [TimestampField] using the instant/TZ-aware column — i.e. the
     * DEFAULT (ADR-0036 Wave 2): every `field.timestamp` NOT flagged `@localTime:true`.
     * [KotlinExposedTableGenerator] uses this to decide whether a table file must carry the
     * file-local `instantWithTimeZone(...)` support helper (the custom
     * `Column<java.time.Instant>` / `TIMESTAMP WITH TIME ZONE` column type). Non-timestamp
     * fields are always false.
     */
    fun usesInstantWithTimeZone(field: MetaField<*>): Boolean =
        field is TimestampField && !localTimeOptIn(field)

    /**
     * True iff [field] needs the package-shared `MetaInetUriColumnType.kt` support file —
     * i.e. it is a [UriField] (custom `Column<URI>` over `text`) or an [InetField] (custom
     * `Column<InetAddress>` over the Postgres-native `inet` type). ADR-0036/0037 Wave 3.
     * [KotlinExposedTableGenerator] uses this to decide whether a package needs the support
     * file (one `uriColumn`/`inetColumn` extension declaration shared across its tables).
     */
    fun usesInetUriHelper(field: MetaField<*>): Boolean =
        (field is UriField || field is InetField) && !lenientNetField(field)

    /**
     * True iff [field] needs the package-shared `MetaDurationColumnType.kt` support file — a
     * [DurationField] (custom `Column<Duration>` over the Postgres-native interval, a BIGINT count of microseconds elsewhere).
     */
    fun usesDurationHelper(field: MetaField<*>): Boolean = field is DurationField

    /**
     * True iff [field] needs the package-shared `MetaUuidStringColumnType.kt` support file —
     * i.e. it is a non-array [StringField] carrying `@dbColumnType=uuid` (R6 Plan 2b). Mirrors
     * [exposedColumnSpec]'s StringField/`DB_COLUMN_TYPE_UUID` branch exactly (array wins over
     * `@dbColumnType`, same as that branch). [KotlinExposedTableGenerator] uses this to decide
     * whether a package needs the support file (one `uuidString(...)` extension declaration
     * shared across its tables).
     */
    /**
     * True iff [field] needs the package-shared `MetaPortableColumnTypes.kt` support file: a
     * non-array `field.uuid` ([EXPOSED_PORTABLE_UUID_FN]) or `field.decimal`
     * ([EXPOSED_PORTABLE_DECIMAL_FN]). Mirrors [exposedColumnSpec]'s two branches.
     */
    fun usesPortableHelper(field: MetaField<*>): Boolean =
        field is DecimalField || (field is UuidField && !isArrayResolved(field))

    /**
     * True for an `isArray` `field.enum` that declares `@intValueMap` (own or inherited, ADR-0039):
     * its column holds each member's declared integer, so it needs the package's
     * `MetaIntEnumArrayColumnType.kt` support file. A string-backed enum array is not this.
     */
    fun isIntBackedEnumArray(field: MetaField<*>): Boolean =
        field is EnumField && isArrayResolved(field) && field.hasMetaAttr(EnumField.ATTR_INT_VALUE_MAP)

    fun usesUuidStringHelper(field: MetaField<*>): Boolean =
        field is StringField && !isArrayResolved(field) && dbColumnType(field) == DB_COLUMN_TYPE_UUID

    /**
     * Best-effort read of a named boolean attribute on [field], resolved THROUGH the `extends`
     * super-field chain (own value wins). Returns false when absent/unparseable. Used for the
     * `@localTime` naive-timestamp opt-out.
     */
    private fun booleanAttr(field: MetaField<*>, name: String): Boolean {
        if (!field.hasMetaAttr(name, true)) return false
        val raw = runCatching { field.getMetaAttr(name, true).value }.getOrNull() ?: return false
        return raw.toString().trim().toBoolean()
    }

    /**
     * Best-effort read of a named string attribute on [field] (own-only by default;
     * [includeParent] = true also walks the `extends` super-field chain). Returns null when
     * the attribute is absent, throws during lookup, or isn't a [com.metaobjects.attr.MetaAttribute].
     * Used for non-typed dispatch keys (e.g. `@dbColumnType`, `@valueType`) read off a field.
     * ADR-0039: [includeParent] defaults to true (resolving is the default); pass false only
     * for the rare own-only case.
     */
    private fun stringAttr(field: MetaField<*>, name: String, includeParent: Boolean = true): String? {
        if (!field.hasMetaAttr(name, includeParent)) return null
        val attr = runCatching {
            field.getMetaAttr(name, includeParent)
        }.getOrNull() as? com.metaobjects.attr.MetaAttribute<*> ?: return null
        return attr.valueAsString
    }

    /**
     * Default NUMERIC precision when a [DecimalField] declares no `@precision`. Matches the
     * TS column-mapper fallback so a decimal with no precision/scale lands on the same
     * physical NUMERIC(19,4) shape across ports.
     */
    private const val DECIMAL_DEFAULT_PRECISION = 19

    /** Default NUMERIC scale when a [DecimalField] declares no `@scale`. See [DECIMAL_DEFAULT_PRECISION]. */
    private const val DECIMAL_DEFAULT_SCALE = 4

    /**
     * True when a [DecimalField] declares no `@precision`: its column is plain unbounded NUMERIC
     * (what the schema owner emits), so it is neither rounded on read nor range-checked on write.
     */
    fun isUnboundedDecimal(field: DecimalField): Boolean =
        intAttr(field, DecimalField.ATTR_PRECISION) == null

    /** Resolve @precision on a DecimalField; default [DECIMAL_DEFAULT_PRECISION]. */
    fun decimalPrecision(field: DecimalField): Int =
        intAttr(field, DecimalField.ATTR_PRECISION) ?: DECIMAL_DEFAULT_PRECISION

    /**
     * Resolve @scale on a DecimalField. A declared @precision with no @scale means scale 0 (the
     * column is `decimal(p)`), as the Java port reads it; with neither, [DECIMAL_DEFAULT_SCALE].
     */
    fun decimalScale(field: DecimalField): Int =
        intAttr(field, DecimalField.ATTR_SCALE)
            ?: if (intAttr(field, DecimalField.ATTR_PRECISION) != null) 0 else DECIMAL_DEFAULT_SCALE

    /**
     * Best-effort read of a named int-valued attribute on [field], resolved THROUGH the
     * `extends` super-field chain (own value wins); null when absent/unparseable. ADR-0039:
     * `@precision`/`@scale` are effective properties — a concrete field extending an abstract
     * decimal must inherit them (consistent with [stringMaxLengthOrNull] which resolves).
     */
    private fun intAttr(field: MetaField<*>, name: String): Int? {
        if (!field.hasMetaAttr(name, true)) return null
        val raw = runCatching { field.getMetaAttr(name, true).value }.getOrNull()
        return when (raw) {
            is Number -> raw.toInt()
            is String -> raw.toIntOrNull()
            else -> null
        }
    }

    /**
     * Resolve `@maxLength` on a StringField (resolved THROUGH the `extends` chain), or `null`
     * when none is declared. Phase 1: a no-`@maxLength` string is unbounded text and derives to
     * Exposed `text(name)` (matching the canonical TS Postgres `text` DDL) — there is no longer a
     * `varchar(255)` default. Returns null both when the attr is absent and when it is present but
     * unparseable.
     */
    private fun stringMaxLengthOrNull(field: StringField): Int? {
        if (!field.hasMetaAttr(StringField.ATTR_MAX_LENGTH, true)) return null
        val raw = runCatching {
            field.getMetaAttr(StringField.ATTR_MAX_LENGTH, true).value
        }.getOrNull()
        return when (raw) {
            is Number -> raw.toInt()
            is String -> raw.toIntOrNull()
            else -> null
        }
    }

    /**
     * The `now()` expression for [field]'s temporal COLUMN type (issue #203 / ADR-0045) — keyed
     * off the column type so it generalizes across every temporal subtype: `field.timestamp`
     * (default) → `java.time.Instant.now()`, `@localTime` → `java.time.LocalDateTime.now()`,
     * `field.date` → `java.time.LocalDate.now()`, `field.time` → `java.time.LocalTime.now()`. Each
     * of those `java.time` types exposes a static `now()`. Fully-qualified so no import bookkeeping
     * is needed (the four types would otherwise collide on simple names across generated files).
     */
    fun nowExpr(field: MetaField<*>): String {
        val tn = kotlinTypeName(field)
        val fqn = (tn as? KotlinClassName)?.canonicalName ?: tn.toString()
        return "$fqn.now()"
    }
}
