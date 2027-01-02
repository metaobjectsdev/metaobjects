// ValidationPasses — stateless validation passes for the MetaDataLoader pipeline.
//
// Ported from three TypeScript files:
//   - typescript/packages/metadata/src/subtype-rules.ts
//   - typescript/packages/metadata/src/loader/validation-passes.ts
//   - typescript/packages/metadata/src/attr-schema-validate.ts
//
// Each method takes a fully-merged MetaData root (or registry) and returns
// errors / warnings. No loader state is read or written — pure functions.

using System.Text.RegularExpressions;
using MetaObjects.Core.Attr;
using MetaObjects.Core.Field;
using MetaObjects.Core.Relationship;
using MetaObjects.Core.Renames;
using MetaObjects.Core.Requirement;
using MetaObjects.Meta;
using MetaObjects.Persistence.Source;
using MetaObjects.Presentation.Screens;
using MetaObjects.Source;

namespace MetaObjects.Loader;

/// <summary>
/// Stateless validation passes for the loader pipeline.
/// Called in order after super resolution, before freeze.
/// </summary>
/// <remarks>
/// ADR-0039 accessor discipline for the loader (aligned 1:1 to the TS oracle
/// <c>loader/validation-passes.ts</c>): <b>resolving is the default</b>. An inheritable attr a
/// concrete node may pick up from an abstract base via <c>extends</c> — @filterable, @db.indexed,
/// @defaultSortField, @filter, identity @fields, relationship @objectRef/@through/@sourceRefField/
/// @symmetric/@cardinality, template @kind/@textRef/@subjectRef/@htmlBodyRef/@payloadRef/
/// @requiredSlots, source @parameterRef — is read via the RESOLVING <c>Attr</c> accessor, and a
/// cross-object field/relationship lookup uses the RESOLVING <c>Children()</c>. The OWN accessors
/// (<c>OwnAttr</c> / <c>OwnChildren</c>) are reserved for the narrow sanctioned categories:
///   (a) <b>declaration-structure tree walks</b> — recursive <c>OwnChildren()</c> descent that must
///       visit each physically-declared node exactly once (resolving would double-visit inherited
///       children, which are validated on their declaring parent). The per-object outer loops
///       iterate own children for this reason, then read inheritable attrs resolving.
///   (b) <b>origin.* attr reads</b> — origins never inherit (ADR-0029), so @from/@via/@of are own.
///   (c) <b>the @default coercibility pass</b> — validates the default DECLARED on THIS node
///       (an inherited default was already gated on its declaring parent).
/// (Effective, extends-resolving reads also live in the typed node getters —
/// <c>MetaField</c>/<c>MetaIdentity</c>/<c>MetaRelationship</c> — used by codegen and runtime.)
/// </remarks>
public static partial class ValidationPasses
{
    private const string PropertiesScalarHint = "each value must be a single text, number or true/false";

    // -------------------------------------------------------------------------
    // Result types
    // -------------------------------------------------------------------------

    public sealed record SubtypeRuleResult(
        IReadOnlyList<MetaError> Errors,
        IReadOnlyList<string> Warnings);

    public sealed record AttrSchemaValidationResult(
        IReadOnlyList<MetaError> Errors,
        IReadOnlyList<string> Warnings);

    // =========================================================================
    // Pass 2: ValidateSubtypeRules
    //   - value objects MUST NOT have a primary identity (error)
    //   - entity objects SHOULD have a primary identity, unless @isAbstract (warning)
    //   - base objects have no rule
    //
    // Ported from typescript/packages/metadata/src/subtype-rules.ts
    // =========================================================================

    public static SubtypeRuleResult ValidateSubtypeRules(MetaData root)
    {
        var errors = new List<MetaError>();
        var warnings = new List<string>();
        WalkSubtypeRules(root, errors, warnings);
        return new SubtypeRuleResult(errors.AsReadOnly(), warnings.AsReadOnly());
    }

    private static void WalkSubtypeRules(
        MetaData model,
        List<MetaError> errors,
        List<string> warnings)
    {
        // FR-024 D2 — identity nodes require an author-chosen name (any nesting:
        // object children AND field-nested identities). A nameless node parses
        // with Name == "".
        if (model.Type == TYPE_IDENTITY && model.Name == "")
        {
            var owner = model.Parent?.Fqn();
            errors.Add(new MetaError(
                $"identity.{model.SubType}" +
                (owner is not null && owner != "" ? $" under '{owner}'" : "") +
                " has no name — identity nodes require an author-chosen name (e.g. \"id\") " +
                "so dotted extends refs can address them (FR-024)",
                ErrorCode.ERR_IDENTITY_NAME_REQUIRED,
                Envelope: model.Source));
        }

        if (model.Type == TYPE_OBJECT)
        {
            switch (model.SubType)
            {
                case OBJECT_SUBTYPE_VALUE:
                    ValidateValuePurity(model, errors);
                    break;
                case OBJECT_SUBTYPE_ENTITY:
                    ValidateEntityIdentity(model, warnings);
                    break;
                case OBJECT_SUBTYPE_PROJECTION:
                    ValidateProjectionLicensing(model, errors);
                    break;
                // object.base is a template — no rule.
            }
        }

        // Recurse into own children only (don't double-visit inherited nodes).
        foreach (var child in model.OwnChildren())
        {
            WalkSubtypeRules(child, errors, warnings);
        }
    }

    // FR-024 value purity (ADR-0028): a value object owns NO identity and NO source.
    // ADR-0046 admits ONE exception: a navigation-only identity.reference with explicit
    // @enforce:false — an outbound pointer to an entity (a DTO/message referencing X by
    // id) is not persistence. Its target still resolves (dangling → ERR_INVALID_REFERENCE
    // via the registry-derived pass) and codegen emits no FK/DDL. The value's OWN identity
    // (primary/secondary) and any enforced reference (a physical FK it has no table to
    // hold) stay banned.
    private static void ValidateValuePurity(MetaData model, List<MetaError> errors)
    {
        foreach (var child in model.Children())
        {
            if (child.Type == TYPE_IDENTITY)
            {
                if (child.SubType == IDENTITY_SUBTYPE_REFERENCE)
                {
                    // ADR-0046: navigation-only reference is the sanctioned exception.
                    if (child.Attr(IDENTITY_REFERENCE_ATTR_ENFORCE) is false) continue;
                    errors.Add(new MetaError(
                        $"value object '{model.Fqn()}' has an enforced reference " +
                        $"({TYPE_IDENTITY}.{child.SubType} '{child.Name}') — a value is not persisted " +
                        "and has no table to hold a physical FK; declare a navigation-only reference " +
                        "with @enforce: false (FR-024, ADR-0028, ADR-0046)",
                        ErrorCode.ERR_SUBTYPE_RULE_VIOLATION,
                        Envelope: child.Source));
                    continue;
                }
                errors.Add(new MetaError(
                    $"value object '{model.Fqn()}' must not have an identity " +
                    $"({TYPE_IDENTITY}.{child.SubType} '{child.Name}') — value objects are " +
                    "pure data shapes; use subType: \"entity\" for records with identity (FR-024, ADR-0028)",
                    ErrorCode.ERR_SUBTYPE_RULE_VIOLATION,
                    Envelope: child.Source));
            }
            else if (child.Type == TYPE_SOURCE)
            {
                errors.Add(new MetaError(
                    $"value object '{model.Fqn()}' must not have a source " +
                    $"({TYPE_SOURCE}.{child.SubType}) — value objects are not persisted " +
                    "shapes; use subType: \"entity\" or \"projection\" for stored objects (FR-024, ADR-0028)",
                    ErrorCode.ERR_SUBTYPE_RULE_VIOLATION,
                    Envelope: child.Source));
            }
        }
    }

    // Entities SHOULD have a primary identity unless abstract (warning).
    private static void ValidateEntityIdentity(MetaData model, List<string> warnings)
    {
        bool hasPrimary = model.Children().Any(
            c => c.Type == TYPE_IDENTITY && c.SubType == IDENTITY_SUBTYPE_PRIMARY);
        if (!hasPrimary && !model.IsAbstract)
        {
            warnings.Add(
                $"entity object '{model.Fqn()}' has no primary identity " +
                "(add an identity child or mark @isAbstract: true)");
        }
    }

    // FR-024 projection licensing (ADR-0028):
    //   - object-level extends may only target another object.projection;
    //   - every OWN source must have a read-only @kind;
    //   - identity is OPTIONAL on a projection (no warning when absent).
    private static void ValidateProjectionLicensing(MetaData model, List<MetaError> errors)
    {
        var sup = model.SuperData;
        if (sup is not null &&
            (sup.Type != TYPE_OBJECT || sup.SubType != OBJECT_SUBTYPE_PROJECTION))
        {
            errors.Add(new MetaError(
                $"projection '{model.Fqn()}' extends '{sup.Fqn()}' which is " +
                $"{sup.Type}.{sup.SubType} — a projection may only extend another projection (FR-024, ADR-0028)",
                ErrorCode.ERR_SUBTYPE_RULE_VIOLATION,
                Envelope: model.Source));
        }

        // A projection's extends is SHAPE lineage, not a shared-storage hierarchy, so a
        // CONCRETE projection must declare its own source rather than inherit one.
        // extends only ADDS members, so the child's extra fields have no provider in the
        // parent's view, and both objects would claim one physical view while declaring
        // different exposures (the declared field set IS the exposure, fail-closed).
        // Prior art splits the same way: shared-storage inheritance (JPA @Inheritance,
        // EF Core TPH) inherits binding AND writability together; shape-reuse inheritance
        // (@MappedSuperclass, Django abstract bases) does not inherit the binding at all.
        //
        // Enforced at the CONCRETE level (mirrors #236) — an abstract base carries shape
        // only, and a source on one is inert until a concrete child extends it. Skipped
        // when the super is not a legal projection: that trips the rule above and
        // inherits its source too, and one defect should yield one error.
        bool superIsLegalProjection = sup is null ||
            (sup.Type == TYPE_OBJECT && sup.SubType == OBJECT_SUBTYPE_PROJECTION);
        if (!model.IsAbstract && superIsLegalProjection)
        {
            int own = model.OwnChildren().Count(c => c.Type == TYPE_SOURCE);
            int resolved = model.Children().Count(c => c.Type == TYPE_SOURCE);
            if (resolved > own)
            {
                errors.Add(new MetaError(
                    $"projection '{model.Fqn()}' inherits a source through extends instead of " +
                    "declaring its own — a projection's extends is shape lineage, not a " +
                    "shared-storage hierarchy. Declare the source on this projection; an " +
                    "abstract projection base carries shape only (FR-024, ADR-0028)",
                    ErrorCode.ERR_PROJECTION_INHERITED_SOURCE,
                    Envelope: model.Source));
            }
        }

        // OWN sources only: an inherited source is validated on the object that
        // declares it; an inherited source from a non-projection super is
        // unreachable without first tripping the extends rule above.
        foreach (var child in model.OwnChildren())
        {
            if (child.Type != TYPE_SOURCE || child.SubType != SOURCE_SUBTYPE_RDB) continue;
            string kind = child is MetaSource ms ? ms.EffectiveKind : child.SubType;
            if (!SOURCE_READ_ONLY_KINDS.Contains(kind))
            {
                errors.Add(new MetaError(
                    $"projection '{model.Fqn()}' has a writable source (@kind \"{kind}\") — " +
                    "a projection is a derived read-only representation; its sources must be " +
                    "read-only kinds (view, materializedView, storedProc, tableFunction) (FR-024, ADR-0028)",
                    ErrorCode.ERR_PROJECTION_SOURCE_WRITABLE,
                    Envelope: child.Source));
            }
        }
    }

    // =========================================================================
    // Pass 3: ValidateDataGridSortFields
    //   - @defaultSortField must name a field on the entity (use effective Children())
    //   - Error: ERR_BAD_DEFAULT_SORT_FIELD
    //
    // Ported from typescript/packages/metadata/src/loader/validation-passes.ts
    // =========================================================================

    public static IReadOnlyList<MetaError> ValidateDataGridSortFields(MetaData root)
    {
        var errors = new List<MetaError>();

        foreach (var obj in root.OwnChildren()
                     .Where(c => c.Type == TYPE_OBJECT))
        {
            // Use Children() (effective) so inherited fields are visible when
            // validating @defaultSortField references.
            var effective = obj.Children();
            var fieldNames = new HashSet<string>(
                effective
                    .Where(c => c.Type == TYPE_FIELD)
                    .Select(f => f.Name),
                StringComparer.Ordinal);

            foreach (var layout in effective.Where(
                c => c.Type == TYPE_LAYOUT &&
                     c.SubType == LAYOUT_SUBTYPE_DATA_GRID))
            {
                // ADR-0039: resolving — a layout may inherit its grid attrs via extends (TS validation-passes.ts:120).
                var sortField = layout.Attr(LAYOUT_DATA_GRID_ATTR_DEFAULT_SORT_FIELD);
                if (sortField is string sf && !fieldNames.Contains(sf))
                {
                    errors.Add(new MetaError(
                        $"dataGrid layout \"{layout.Name}\" on entity \"{obj.Name}\" " +
                        $"has @defaultSortField \"{sf}\" " +
                        $"but no such field exists on \"{obj.Name}\". " +
                        $"Available fields: {string.Join(", ", fieldNames)}",
                        ErrorCode.ERR_BAD_DEFAULT_SORT_FIELD,
                        Envelope: layout.Source));
                }
            }
        }

        return errors.AsReadOnly();
    }

    // =========================================================================
    // Pass 4: ValidateFilterableHasIndex
    //   - @filterable: true or @sortable: true field that is not part of any identity,
    //     leads no index.lookup AND is not @db.indexed: true → warning
    //     [filterable-without-index]. @db.indexed creates no index, so the message
    //     does not suggest it.
    //
    // Ported from typescript/packages/metadata/src/loader/validation-passes.ts
    // =========================================================================

    public static IReadOnlyList<string> ValidateFilterableHasIndex(MetaData root)
    {
        var warnings = new List<string>();

        foreach (var obj in root.OwnChildren()
                     .Where(c => c.Type == TYPE_OBJECT))
        {
            // Use Children() (effective) so inherited fields and identities are included.
            var effective = obj.Children();

            // Build the set of field names covered by any identity on this object.
            var indexedFieldNames = new HashSet<string>(StringComparer.Ordinal);
            foreach (var identity in effective.Where(c => c.Type == TYPE_IDENTITY))
            {
                // ADR-0039: resolving — an identity may inherit @fields via extends (TS validation-passes.ts:291).
                var fields = identity.Attr(IDENTITY_ATTR_FIELDS);
                if (fields is string singleField)
                {
                    // Bare string (pre-desugar): split on comma.
                    foreach (var part in singleField.Split(','))
                    {
                        indexedFieldNames.Add(part.Trim());
                    }
                }
                else if (fields is IReadOnlyList<string> fieldList)
                {
                    foreach (var name in fieldList)
                    {
                        indexedFieldNames.Add(name);
                    }
                }
                else if (fields is IReadOnlyList<object?> objList)
                {
                    // Defensive: handle object[] backing from the parser.
                    foreach (var item in objList)
                    {
                        if (item is string s) indexedFieldNames.Add(s);
                    }
                }
            }

            // An index.lookup serves the field it starts with; a later one does not help a query
            // that names it alone. ADR-0039: resolving — an index may inherit @fields via extends.
            foreach (var index in effective.Where(c => c.Type == TYPE_INDEX))
            {
                var leading = index.Attr(IDENTITY_ATTR_FIELDS) switch
                {
                    string one => one.Split(',')[0].Trim(),
                    IReadOnlyList<string> many => many.FirstOrDefault(),
                    IReadOnlyList<object?> many => many.FirstOrDefault() as string,
                    _ => null,
                };
                if (leading is not null) indexedFieldNames.Add(leading);
            }

            foreach (var field in effective.Where(c => c.Type == TYPE_FIELD))
            {
                // ADR-0039: resolving — a concrete field may inherit @filterable / @sortable /
                // @db.indexed via extends (TS validation-passes.ts).
                var filterable = field.Attr(FIELD_ATTR_FILTERABLE) is true;
                if (!filterable && field.Attr(FIELD_ATTR_SORTABLE) is not true) continue;
                var (mark, use) = filterable ? (FIELD_ATTR_FILTERABLE, "Filtering") : (FIELD_ATTR_SORTABLE, "Sorting");
                if (field.Attr(FIELD_ATTR_DB_INDEXED) is true) continue;
                if (indexedFieldNames.Contains(field.Name)) continue;

                warnings.Add(
                    $"[filterable-without-index] field \"{obj.Name}.{field.Name}\" has @{mark}: true but is not " +
                    $"part of any identity and leads no index.lookup. {use} on this field will sequential-scan. " +
                    $"Add an index.lookup whose first field is this one, or remove @{mark}: true.");
            }
        }

        return warnings.AsReadOnly();
    }

    // =========================================================================
    // Pass 4b: ValidateFilterableHasSupportedOps (SP-H Unit9)
    //   - @filterable: true on a field subtype with NO entry in OPS_BY_SUBTYPE
    //     (e.g. field.object) → error ERR_FILTERABLE_UNSUPPORTED_SUBTYPE.
    //     Such a field would silently generate an empty-ops filter — a route
    //     that rejects every request.
    //
    // Ported from typescript/packages/metadata/src/loader/validation-passes.ts
    // validateFilterableHasSupportedOps.
    // =========================================================================

    public static IReadOnlyList<MetaError> ValidateFilterableHasSupportedOps(MetaData root)
    {
        var errors = new List<MetaError>();

        foreach (var obj in root.OwnChildren()
                     .Where(c => c.Type == TYPE_OBJECT))
        {
            // Children() (effective) — inherited @filterable fields are visible.
            foreach (var field in obj.Children().Where(c => c.Type == TYPE_FIELD))
            {
                // ADR-0039: resolving — a concrete field may inherit @filterable via extends (TS validation-passes.ts:332).
                if (field.Attr(FIELD_ATTR_FILTERABLE) is not true) continue;

                // #335 Half B — an ARRAY field has no operator band either. Every FR-009
                // operator (eq/ne/gt/gte/lt/lte/in/like/isNull) is a scalar comparison;
                // none applies to a collection column. Same reason as the subtype check
                // below, so same code.
                // ADR-0039: ResolvedIsArray(), never the own `isArray` flag.
                if (field.ResolvedIsArray())
                {
                    errors.Add(new MetaError(
                        $"Field \"{obj.Name}.{field.Name}\" has @filterable: true but is an array " +
                        "(isArray: true). No filter operator applies to a collection column. " +
                        "Remove @filterable from this field.",
                        ErrorCode.ERR_FILTERABLE_UNSUPPORTED_SUBTYPE,
                        Envelope: field.Source));
                    continue;
                }

                if (OpsForSubType(field.SubType).Length > 0) continue;
                errors.Add(new MetaError(
                    $"Field \"{obj.Name}.{field.Name}\" has @filterable: true but its subtype " +
                    $"\"{field.SubType}\" has no filter-operator band. Remove @filterable, or use a " +
                    "field subtype that supports filtering (string/enum/uuid/number/currency/date/boolean).",
                    ErrorCode.ERR_FILTERABLE_UNSUPPORTED_SUBTYPE,
                    Envelope: field.Source));
            }
        }

        return errors.AsReadOnly();
    }

    // =========================================================================
    // Pass 4c: ValidateSortableHasSupportedSubtype (#335 Half B)
    //   - @sortable: true on an ARRAY field, or a field subtype with NO entry in
    //     OPS_BY_SUBTYPE → error ERR_SORTABLE_UNSUPPORTED_SUBTYPE. @sortable
    //     defaults FROM @filterable, so it is independently checked only when
    //     explicit — a @sortable JSON or array column emits a sort entry over a
    //     column no dialect can ORDER BY meaningfully.
    //
    // Ported from typescript/packages/metadata/src/loader/validation-passes.ts
    // validateSortableHasSupportedSubtype.
    // =========================================================================

    public static IReadOnlyList<MetaError> ValidateSortableHasSupportedSubtype(MetaData root)
    {
        var errors = new List<MetaError>();

        foreach (var obj in root.OwnChildren()
                     .Where(c => c.Type == TYPE_OBJECT))
        {
            // Children() (effective) — inherited @sortable fields are visible.
            foreach (var field in obj.Children().Where(c => c.Type == TYPE_FIELD))
            {
                // ADR-0039: resolving — a concrete field may inherit @sortable via extends.
                if (field.Attr(FIELD_ATTR_SORTABLE) is not true) continue;
                // ADR-0039: ResolvedIsArray(), never the own `isArray` flag.
                bool isArray = field.ResolvedIsArray();
                if (!isArray && OpsForSubType(field.SubType).Length > 0) continue;

                var reason = isArray
                    ? "is an array (isArray: true) — a collection column has no ordering."
                    : $"its subtype \"{field.SubType}\" cannot be ordered.";
                errors.Add(new MetaError(
                    $"Field \"{obj.Name}.{field.Name}\" has @sortable: true but {reason} " +
                    "Remove @sortable from this field.",
                    ErrorCode.ERR_SORTABLE_UNSUPPORTED_SUBTYPE,
                    Envelope: field.Source));
            }
        }

        return errors.AsReadOnly();
    }

    // =========================================================================
    // Pass 5: ValidateOriginPaths
    //   - passthrough.@from / aggregate.@of must resolve to existing Entity.field
    //   - .@via must resolve through valid relationships, hopping entity-by-entity
    //     using each relationship's @objectRef
    //   - Error: ERR_INVALID_ORIGIN
    //
    // Ported from typescript/packages/metadata/src/loader/validation-passes.ts
    // =========================================================================

    public static IReadOnlyList<MetaError> ValidateOriginPaths(MetaData root)
    {
        var errors = new List<MetaError>();

        foreach (var obj in root.OwnChildren()
                     .Where(c => c.Type == TYPE_OBJECT))
        {
            // FR-024 B5: object.value hosts are EXEMPT from @via inference and
            // cardinality checks — a value's origin.passthrough is FR-015 parameter
            // lineage (values are constructed, never assembled; spec §7), not an
            // assembly path. Their @from refs are still resolution-validated.
            bool isValueHost = obj.SubType == OBJECT_SUBTYPE_VALUE;

            foreach (var field in obj.OwnChildren()
                         .Where(c => c.Type == TYPE_FIELD))
            {
                foreach (var origin in field.OwnChildren()
                             .Where(c => c.Type == TYPE_ORIGIN))
                {
                    // #210 — assembly origins live on projections. A value-hosted
                    // field may not carry origin.aggregate / origin.computed /
                    // origin.first: a value is constructed — by a caller or by
                    // embedding — never assembled from a backing store.
                    // origin.passthrough STAYS legal on a value (FR-015 parameter
                    // lineage; the B5 exemption above).
                    if (isValueHost && ASSEMBLY_ORIGIN_SUBTYPES.Contains(origin.SubType))
                    {
                        errors.Add(new MetaError(
                            $"value object '{obj.Fqn()}' field '{field.Name}' hosts origin.{origin.SubType} — " +
                            "assembly origins (aggregate, computed, first) live on " +
                            "object.projection; a value is constructed by a caller or by embedding, " +
                            "never assembled from a backing store. Re-host this field on a sourceless " +
                            "object.projection; origin.passthrough (FR-015 parameter lineage) remains " +
                            "legal on a value (#210, ADR-0028)",
                            ErrorCode.ERR_SUBTYPE_RULE_VIOLATION, Envelope: origin.Source));
                        continue;
                    }
                    if (origin.SubType == ORIGIN_SUBTYPE_PASSTHROUGH)
                    {
                        var fromObj = origin.OwnAttr(ORIGIN_PASSTHROUGH_ATTR_FROM);
                        if (fromObj is not string from || from == "")
                        {
                            // Missing-attr (not a reference resolution failure) —
                            // keep the node's own source envelope (json/yaml/merged).
                            errors.Add(new MetaError(
                                $"origin.passthrough on {obj.Name}.{field.Name}: missing @from.",
                                ErrorCode.ERR_INVALID_ORIGIN,
                                Envelope: origin.Source));
                            continue;
                        }
                        var fromTarget = ValidateFromPath(from, root, obj, field.Name, errors,
                            "origin.passthrough.@from", origin.Source);
                        // rc.21 part B (U14): on a @grain projection, a @from on the grain field's value
                        // object reads a member of the array element; there is no path to walk.
                        if (fromTarget is ResolvedFromTarget gt && GrainValueObject(obj, root) is { } grainVo
                            && ReferenceEquals(gt.Entity, grainVo))
                        {
                            bool gconvert = origin.OwnAttr(ORIGIN_PASSTHROUGH_ATTR_CONVERT) is true;
                            CheckPassthroughType(field, gt.Field, from, gconvert, obj, origin.Source, errors);
                            if ((gt.Field is MetaField gmf && gmf.ResolvedIsArray()) || gt.Field.SubType is FIELD_SUBTYPE_OBJECT or FIELD_SUBTYPE_MAP)
                                errors.Add(new MetaError(
                                    $"origin.passthrough on {obj.Name}.{field.Name}: @from \"{from}\" is not a scalar member of the @grain element.",
                                    ErrorCode.ERR_INVALID_ORIGIN, Envelope: origin.Source));
                            if (origin.OwnAttr(ORIGIN_PASSTHROUGH_ATTR_VIA) is not null)
                                errors.Add(new MetaError(
                                    $"origin.passthrough on {obj.Name}.{field.Name}: @from \"{from}\" reads the @grain element, which takes no @via.",
                                    ErrorCode.ERR_INVALID_ORIGIN, Envelope: origin.Source));
                            // fix round M2: a value-mapped enum member is held in the document as its symbol.
                            if (gt.Field.SubType == FIELD_SUBTYPE_ENUM && (gt.Field.Attr(FIELD_ATTR_INT_VALUE_MAP) is not null || gt.Field.Attr(FIELD_ATTR_STRING_VALUE_MAP) is not null))
                                errors.Add(new MetaError(
                                    $"origin.passthrough on {obj.Name}.{field.Name}: @from \"{from}\" is an enum with a value map, but a @grain element holds the member's symbol; " +
                                    "read it as a field.string, or drop the map on the value object's member.",
                                    ErrorCode.ERR_INVALID_ORIGIN, Envelope: origin.Source));
                            continue;
                        }
                        // FR-024 B6 — extends/origin agreement (host-agnostic; runs
                        // whether @via is explicit, inferred, or a base-relation column).
                        if (fromTarget is ResolvedFromTarget ft1)
                        {
                            CheckExtendsOriginAgreement(field, ft1.Field, from, obj, origin.Source, errors);
                            // #185 — passthrough is type-preserving unless @convert acknowledges a change.
                            // ADR-0039: own — origin.* never inherits (ADR-0029).
                            bool convert = origin.OwnAttr(ORIGIN_PASSTHROUGH_ATTR_CONVERT) is true;
                            CheckPassthroughType(field, ft1.Field, from, convert, obj, origin.Source, errors);
                        }
                        var viaObj = origin.OwnAttr(ORIGIN_PASSTHROUGH_ATTR_VIA);
                        if (viaObj is string via && via != "")
                        {
                            var walked = ValidateViaPath(via, root, obj, field.Name, errors, origin.Source);
                            if (walked is WalkedViaPath wp)
                                CheckPassthroughCardinality(wp.Hops, obj, field.Name, origin.Source, errors, wp.Reverse);
                        }
                        else if (fromTarget is ResolvedFromTarget ft2 && !isValueHost)
                        {
                            // FR-024 §6 — no @via: derive the base entity; a @from
                            // targeting the base relation itself is a plain base column
                            // (no checks); otherwise infer the single-hop-unique path
                            // and gate cardinality.
                            var baseEntity = DeriveBaseEntity(obj, root, field.Name, origin.Source, errors);
                            if (baseEntity is not null && !IsBaseRelationTarget(ft2.Entity, baseEntity, obj))
                            {
                                var hops = InferViaSingleHop(baseEntity, ft2.Entity, obj, field.Name, from,
                                    "origin.passthrough.@from", origin.Source, errors);
                                if (hops is not null)
                                    CheckPassthroughCardinality(hops, obj, field.Name, origin.Source, errors);
                            }
                        }
                    }
                    else if (origin.SubType == ORIGIN_SUBTYPE_AGGREGATE)
                    {
                        // ADR-0039: own — origin.* never inherits (ADR-0029).
                        var src = origin.Source;
                        string? agg = origin.OwnAttr(ORIGIN_AGGREGATE_ATTR_AGG) as string;
                        var ofObj = origin.OwnAttr(ORIGIN_AGGREGATE_ATTR_OF);
                        bool ofPresent = ofObj is string ofPeek && ofPeek != "";
                        bool hasFilter = origin.OwnAttr(ORIGIN_AGGREGATE_ATTR_FILTER) is not null;
                        bool hasDistinct = origin.OwnAttr(ORIGIN_ATTR_DISTINCT) is not null;
                        var orderBy = origin.OwnAttr(ORIGIN_ATTR_ORDER_BY);
                        bool hasOrderBy = orderBy is not null;
                        bool isPredicate = agg == AGG_ANY || agg == AGG_ALL;
                        bool isCollect = agg == AGG_COLLECT;

                        // --- #195 field-shape rules ---
                        // collect ⇒ the carrying field is an array (it produces a list);
                        // every other @agg reduces to a scalar (the inverse rule).
                        if (isCollect && !field.ResolvedIsArray())
                            errors.Add(new MetaError(
                                $"origin.aggregate @agg:collect on {obj.Name}.{field.Name}: the carrying field must be isArray:true (collect produces a list).",
                                ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
                        else if (!isCollect && field.ResolvedIsArray())
                            errors.Add(new MetaError(
                                $"origin.aggregate @agg:{agg} on {obj.Name}.{field.Name}: a non-collect aggregate reduces to a scalar — the field must be isArray:false.",
                                ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
                        // any/all yield a boolean.
                        if (isPredicate && field.SubType != FIELD_SUBTYPE_BOOLEAN)
                            errors.Add(new MetaError(
                                $"origin.aggregate @agg:{agg} on {obj.Name}.{field.Name}: a predicate quantifier yields a boolean — the field must be field.boolean.",
                                ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));

                        // --- #195 attr-presence rules ---
                        if (hasDistinct && !isCollect)
                            errors.Add(new MetaError(
                                $"origin.aggregate on {obj.Name}.{field.Name}: @distinct is valid only on @agg:collect.",
                                ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
                        if (hasOrderBy && !isCollect)
                            errors.Add(new MetaError(
                                $"origin.aggregate on {obj.Name}.{field.Name}: @orderBy is valid only on @agg:collect.",
                                ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
                        if (isCollect && hasDistinct && hasOrderBy)
                            errors.Add(new MetaError(
                                $"origin.aggregate @agg:collect on {obj.Name}.{field.Name}: @orderBy and @distinct are mutually exclusive — a distinct collect uses value-ascending order (explicit element order is meaningful only without dedupe).",
                                ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));

                        if (isPredicate)
                        {
                            // --- any/all: @filter REQUIRED, @of FORBIDDEN, @via REQUIRED
                            // (no @of to infer the path from) + must be to-many. ---
                            if (!hasFilter)
                                errors.Add(new MetaError(
                                    $"origin.aggregate @agg:{agg} on {obj.Name}.{field.Name}: a predicate quantifier requires @filter (the quantified predicate); \"does any related row exist\" is @agg:count.",
                                    ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
                            if (ofPresent)
                                errors.Add(new MetaError(
                                    $"origin.aggregate @agg:{agg} on {obj.Name}.{field.Name}: @of is forbidden — a quantifier ranges over rows, not a column (the predicate is @filter).",
                                    ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
                            if (origin.OwnAttr(ORIGIN_AGGREGATE_ATTR_VIA) is not string predVia || predVia == "")
                                errors.Add(new MetaError(
                                    $"origin.aggregate @agg:{agg} on {obj.Name}.{field.Name}: requires an explicit @via (a quantifier has no @of to infer the path from).",
                                    ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
                            else
                            {
                                var predWalked = ValidateViaPath(predVia, root, obj, field.Name, errors, src);
                                if (predWalked is WalkedViaPath pw) CheckAggregateCardinality(pw.Hops, obj, field.Name, src, errors, pw.Reverse);
                            }
                            continue;
                        }

                        // --- @of: REQUIRED for count/sum/avg/min/max; OPTIONAL for collect ---
                        // #335 — an @of-absent collect is a WHOLE-OBJECT rollup: collect the
                        // related rows as an array of the field's declared @objectRef value
                        // object rather than an array of one scalar column.
                        if (!ofPresent)
                        {
                            if (!isCollect)
                            {
                                // Missing-attr — keep origin's own source envelope.
                                errors.Add(new MetaError(
                                    $"origin.aggregate on {obj.Name}.{field.Name}: missing @of.",
                                    ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
                                continue;
                            }
                            // Whole-object rollup. The carrying field must be a field.object
                            // naming a value object, and @via must be explicit (there is no @of
                            // entity to infer the single-hop relation from).
                            // ADR-0039: resolving — @objectRef may be inherited via extends.
                            var objectRefObj = field.Attr(FIELD_ATTR_OBJECT_REF);
                            if (field.SubType != FIELD_SUBTYPE_OBJECT
                                || objectRefObj is not string objectRef || objectRef == "")
                            {
                                errors.Add(new MetaError(
                                    $"origin.aggregate @agg:collect on {obj.Name}.{field.Name}: @of is omitted, so this is a " +
                                    "whole-object rollup — the carrying field must be a field.object declaring @objectRef " +
                                    "(add @of to collect a single column instead).",
                                    ErrorCode.ERR_COLLECT_WHOLE_OBJECT, Envelope: src));
                                continue;
                            }
                            // #210's value-only rule is PAYLOAD-scoped and never reaches a
                            // projection-hosted field, so this branch enforces it itself.
                            // Without it an @objectRef to an entity silently rolls up the FULL
                            // entity — the #270 shape, this time baked into DDL.
                            // ADR-0042 — a bare @objectRef resolves in the DECLARING owner's
                            // package (an inherited field resolves in the package that declared it).
                            var refTarget = NamingRefs.RefTarget(field, FIELD_ATTR_OBJECT_REF);
                            if (refTarget is not null && refTarget.SubType != OBJECT_SUBTYPE_VALUE)
                            {
                                errors.Add(new MetaError(
                                    $"origin.aggregate @agg:collect on {obj.Name}.{field.Name}: @objectRef '{objectRef}' " +
                                    $"resolves to {TYPE_OBJECT}.{refTarget.SubType} — a whole-object rollup must target an " +
                                    "object.value (#210, ADR-0028).",
                                    ErrorCode.ERR_SUBTYPE_RULE_VIOLATION, Envelope: src));
                                continue;
                            }
                            // ADR-0039: own — origin.* never inherits (ADR-0029).
                            if (origin.OwnAttr(ORIGIN_AGGREGATE_ATTR_VIA) is not string woVia || woVia == "")
                            {
                                errors.Add(new MetaError(
                                    $"origin.aggregate @agg:collect on {obj.Name}.{field.Name}: @via is required on a " +
                                    "whole-object rollup — there is no @of entity to infer the relationship from.",
                                    ErrorCode.ERR_COLLECT_WHOLE_OBJECT, Envelope: src));
                                continue;
                            }
                            // @distinct is refused on the object form. It is NOT an engine limit
                            // (both engines dedupe JSON objects); it is a guaranteed no-op
                            // whenever the value object carries the entity's primary key, which
                            // is the common case, and a silent no-op is worse than a refusal.
                            if (hasDistinct)
                            {
                                errors.Add(new MetaError(
                                    $"origin.aggregate @agg:collect on {obj.Name}.{field.Name}: @distinct is not supported on a " +
                                    "whole-object rollup (it is a no-op whenever the value object carries the primary key).",
                                    ErrorCode.ERR_COLLECT_WHOLE_OBJECT, Envelope: src));
                                continue;
                            }
                            // One walk yields both the hops (cardinality) and the terminal entity
                            // (@orderBy keys, member resolution). An invalid @via (e.g. a single-
                            // segment "A") returns null having already pushed its own error, so
                            // everything downstream is skipped and no second, misleadingly-scoped
                            // error is emitted.
                            var woWalked = ValidateViaPath(woVia, root, obj, field.Name, errors, src);
                            if (woWalked is WalkedViaPath ww)
                            {
                                CheckAggregateCardinality(ww.Hops, obj, field.Name, src, errors, ww.Reverse);
                                // @orderBy keys resolve against the @via TERMINAL entity, not @of.
                                ValidateOrderByKeys(orderBy, ww.Terminal, obj, field.Name,
                                    "origin.aggregate @agg:collect", src, errors,
                                    ErrorCode.ERR_COLLECT_WHOLE_OBJECT);
                                if (refTarget is not null)
                                    CheckCollectMembers(refTarget, ww.Terminal, obj, field, src, errors);
                            }
                            continue;
                        }
                        string of = (string)ofObj!;
                        // NOTE (FR-024 B6): NO extends/origin agreement on aggregates.
                        var ofTarget = ValidateFromPath(of, root, obj, field.Name, errors,
                            "origin.aggregate.@of", src);
                        // A sum/avg/min/max reduces ONE column. A value-object field is several columns
                        // (flattened) or a document (jsonb), so there is no column to reduce, and summing a
                        // Money-shaped value would add amounts in different currencies.
                        // ADR-0039: resolving — @objectRef may be inherited via extends.
                        if (ofTarget is ResolvedFromTarget valueTarget
                            && agg is not null && Array.IndexOf(COLUMN_VALUE_AGGREGATES, agg) >= 0
                            && (valueTarget.Field.SubType == FIELD_SUBTYPE_OBJECT
                                || valueTarget.Field.Attr(FIELD_ATTR_OBJECT_REF) is not null))
                            errors.Add(new MetaError(
                                $"origin.aggregate @agg:{agg} on {obj.Name}.{field.Name}: @of \"{of}\" is a value-object " +
                                $"field (field.{valueTarget.Field.SubType}), which has no single column to aggregate. " +
                                "Aggregate a scalar field instead: model the amount as its own field (and group by its currency).",
                                ErrorCode.ERR_INVALID_ORIGIN,
                                Envelope: ResolvedSource.From(src, $"{obj.Fqn()}::{field.Name}", of)));
                        // #195 — collect preserves the element type: the array field's own
                        // subType must equal the @of column's subType (the #185 doctrine).
                        if (isCollect && ofTarget is ResolvedFromTarget collectTarget
                            && field.SubType != collectTarget.Field.SubType)
                            errors.Add(new MetaError(
                                $"origin.aggregate @agg:collect on {obj.Name}.{field.Name}: field element type field.{field.SubType} does not match the @of column type field.{collectTarget.Field.SubType} — collect preserves the element type.",
                                ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
                        // @orderBy keys (collect only, non-distinct) resolve against the @of entity.
                        if (isCollect && hasOrderBy && !hasDistinct)
                            ValidateOrderByKeys(orderBy, ofTarget is ResolvedFromTarget ct ? ct.Entity : null,
                                obj, field.Name, "origin.aggregate @agg:collect", src, errors);

                        var viaObj = origin.OwnAttr(ORIGIN_AGGREGATE_ATTR_VIA);
                        if (viaObj is string via && via != "")
                        {
                            var walked = ValidateViaPath(via, root, obj, field.Name, errors, src);
                            if (walked is WalkedViaPath aw)
                                CheckAggregateCardinality(aw.Hops, obj, field.Name, src, errors, aw.Reverse);
                            continue;
                        }
                        // FR-024 §6 — no @via on an aggregate: inference applies only
                        // when @of targets a non-base entity. (A value host never
                        // reaches here — the #210 assembly-origin check above already
                        // rejected it.)
                        if (ofTarget is not ResolvedFromTarget oft) continue; // @of did not resolve
                        var aggBase = DeriveBaseEntity(obj, root, field.Name, src, errors);
                        if (aggBase is null) continue; // base underivable — error already pushed
                        if (IsBaseRelationTarget(oft.Entity, aggBase, obj))
                        {
                            errors.Add(new MetaError(
                                $"origin.aggregate on {obj.Name}.{field.Name}: missing @via " +
                                "(aggregates require a relationship path).",
                                ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
                            continue;
                        }
                        var aggHops = InferViaSingleHop(aggBase, oft.Entity, obj, field.Name, of,
                            "origin.aggregate.@of", src, errors);
                        if (aggHops is not null)
                            CheckAggregateCardinality(aggHops, obj, field.Name, src, errors);
                    }
                    else if (origin.SubType == ORIGIN_SUBTYPE_COMPUTED)
                    {
                        // #195 — a row-level expression over the base entity's OWN fields.
                        // No @via/@of (strict scoping already rejects them as ERR_UNKNOWN_ATTR).
                        var src = origin.Source;
                        var expr = origin.OwnAttr(ORIGIN_COMPUTED_ATTR_EXPR);
                        // schema requires @expr as an object (ERR_MISSING_REQUIRED_ATTR /
                        // ERR_BAD_ATTR_VALUE) — a non-object is already flagged there.
                        if (expr is not IReadOnlyDictionary<string, object?>) continue;
                        // Structural closed-grammar (fail-closed unknown node) is validated
                        // HERE, not in the attr class, so every port validates identically
                        // (the other ports store @expr verbatim).
                        var structural = ExpressionGrammar.ValidateExprNode(expr);
                        if (structural.Count > 0)
                        {
                            foreach (var m in structural)
                                errors.Add(new MetaError(
                                    $"origin.computed on {obj.Name}.{field.Name}: {m}",
                                    ErrorCode.ERR_UNKNOWN_EXPR_NODE, Envelope: src));
                            continue;
                        }
                        // Type inference against the base entity's EFFECTIVE fields (ADR-0039).
                        var computedBase = DeriveBaseEntity(obj, root, field.Name, src, errors);
                        if (computedBase is null) continue;
                        // rc.19 computed-over-joined: a ref names one of the projection's own fields
                        // first (a passthrough, an origin.first, another computed — never itself, never
                        // an aggregate), else a base field.
                        // rc.21 part B: also a scalar origin.aggregate (U13, read on the grouped row) and,
                        // on a projection, a PATH of to-one hops from the base (U3). Never a collect.
                        Func<string, MetaData?> fieldNode = name =>
                        {
                            if (!ReferenceEquals(obj, computedBase) && name != field.Name
                                && obj.Children().FirstOrDefault(f => f.Type == TYPE_FIELD && f.Name == name) is { } own)
                                return own;
                            var baseField = computedBase!.Children().FirstOrDefault(f => f.Type == TYPE_FIELD && f.Name == name);
                            if (baseField is not null || ReferenceEquals(obj, computedBase) || !name.Contains('.')) return baseField;
                            return computedBase is MetaObject bo ? FilterPaths.Resolve(bo, name, out _)?.Field : null;
                        };
                        // ADR-0039: own — origin.* never inherits (ADR-0029), so a field's origin is declared on it.
                        Func<string, MetaData?> ownOriginOf = name => obj.Children()
                            .FirstOrDefault(f => f.Type == TYPE_FIELD && f.Name == name)?.OwnChildren()
                            .FirstOrDefault(c => c.Type == TYPE_ORIGIN);
                        Func<string, string?> resolveField = name =>
                        {
                            if (fieldNode(name) is not { } node) return null;
                            var nodeOrigin = node.OwnChildren().FirstOrDefault(c => c.Type == TYPE_ORIGIN);
                            if (!ReferenceEquals(node, field) && nodeOrigin?.SubType == ORIGIN_SUBTYPE_AGGREGATE
                                && nodeOrigin.OwnAttr(ORIGIN_AGGREGATE_ATTR_AGG) as string == AGG_COLLECT) return null;
                            return node.SubType;
                        };
                        Func<string, bool> isIntStoredEnum = name =>
                            fieldNode(name) is { } node && node.SubType == FIELD_SUBTYPE_ENUM && node.Attr(FIELD_ATTR_INT_VALUE_MAP) is not null;
                        // A sibling computed ref is inlined by the view, so the refs must not lead back here.
                        // ADR-0039: own — origin.* never inherits (ADR-0029), so @expr is declared on the origin.
                        Func<string, List<string>> computedRefs = name => ownOriginOf(name) is { SubType: ORIGIN_SUBTYPE_COMPUTED } o
                            ? ExpressionGrammar.FieldRefs(o.OwnAttr(ORIGIN_COMPUTED_ATTR_EXPR)).Where(r => r != name).ToList()
                            : [];
                        Func<string, HashSet<string>> reach = start =>
                        {
                            var seen = new HashSet<string>(StringComparer.Ordinal);
                            var pending = computedRefs(start);
                            while (pending.Count > 0)
                            {
                                var r = pending[^1];
                                pending.RemoveAt(pending.Count - 1);
                                if (seen.Add(r)) pending.AddRange(computedRefs(r));
                            }
                            return seen;
                        };
                        HashSet<string> reached = !ReferenceEquals(obj, computedBase) ? reach(field.Name) : [];
                        if (reached.Contains(field.Name))
                        {
                            // The cycle itself is refused, once per cycle, by ValidateDerivedCycles; here the
                            // field is only skipped, since its type cannot be inferred through the cycle.
                            continue;
                        }
                        var inferred = ExpressionGrammar.InferExprType(expr, resolveField, isIntStoredEnum);
                        if (inferred.Errors.Count > 0)
                        {
                            foreach (var m in inferred.Errors)
                                errors.Add(new MetaError(
                                    $"origin.computed on {obj.Name}.{field.Name}: {m}",
                                    ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
                            continue;
                        }
                        // A literal compared with a field must be able to equal it: of its kind, and for
                        // an enum one of its @values (the rule a validator's @condition follows).
                        // Resolved as the inference resolved the ref: a projection field first, else a base field.
                        var literalProblem = LiteralComparisonProblem(expr, name =>
                        {
                            if (!ReferenceEquals(obj, computedBase) && name != field.Name
                                && obj.Children().FirstOrDefault(f => f.Type == TYPE_FIELD && f.Name == name) is MetaField own)
                            {
                                return ownOriginOf(name)?.SubType == ORIGIN_SUBTYPE_AGGREGATE ? null : own;
                            }
                            return computedBase!.Children().FirstOrDefault(f => f.Type == TYPE_FIELD && f.Name == name) as MetaField;
                        });
                        if (literalProblem is not null)
                        {
                            errors.Add(new MetaError(
                                $"origin.computed on {obj.Name}.{field.Name}: @expr {literalProblem}",
                                ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
                            continue;
                        }
                        if (inferred.Type is not null && inferred.Type != field.SubType)
                            errors.Add(new MetaError(
                                $"origin.computed on {obj.Name}.{field.Name}: @expr infers field.{inferred.Type} but the field is declared field.{field.SubType} — a computed column's type is derived from its expression and must match (no @convert escape).",
                                ErrorCode.ERR_COMPUTED_TYPE_MISMATCH, Envelope: src));
                    }
                    else if (origin.SubType == ORIGIN_SUBTYPE_FUNCTION)
                    {
                        ValidateFunctionOrigin(origin, obj, field, root, errors);
                    }
                    else if (origin.SubType == ORIGIN_SUBTYPE_FIRST)
                    {
                        // #195 — pick one related row by @orderBy along @via, project @of.
                        var src = origin.Source;
                        var ofObj = origin.OwnAttr(ORIGIN_FIRST_ATTR_OF);
                        if (ofObj is not string of || of == "")
                        {
                            errors.Add(new MetaError(
                                $"origin.first on {obj.Name}.{field.Name}: missing @of.",
                                ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
                            continue;
                        }
                        // The carrying field must NOT be @required — an empty related set
                        // (after @filter) selects no row, so the value is null. ADR-0039: resolving.
                        if (field.Attr(FIELD_ATTR_REQUIRED) is true)
                            errors.Add(new MetaError(
                                $"origin.first on {obj.Name}.{field.Name}: the field must not be @required — an empty related set (after @filter) yields null.",
                                ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
                        var ofTarget = ValidateFromPath(of, root, obj, field.Name, errors,
                            "origin.first.@of", src);
                        // #185 type-preservation: first projects the @of column unchanged, so
                        // the field's subType must equal the @of column's subType (scalar).
                        if (ofTarget is ResolvedFromTarget firstTarget && field.SubType != firstTarget.Field.SubType)
                            errors.Add(new MetaError(
                                $"origin.first on {obj.Name}.{field.Name}: field field.{field.SubType} does not match the @of column field.{firstTarget.Field.SubType} — first projects the column unchanged, so the types must match.",
                                ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
                        // @via — explicit (validated + cardinality) or single-hop-unique inferred.
                        var viaObj = origin.OwnAttr(ORIGIN_FIRST_ATTR_VIA);
                        if (viaObj is string via && via != "")
                        {
                            var walked = ValidateViaPath(via, root, obj, field.Name, errors, src);
                            if (walked is WalkedViaPath fw) CheckAggregateCardinality(fw.Hops, obj, field.Name, src, errors, fw.Reverse);
                        }
                        else if (ofTarget is ResolvedFromTarget inferTarget)
                        {
                            // (A value host never reaches here — the #210 assembly-origin
                            // check above already rejected origin.first on a value.)
                            var firstBase = DeriveBaseEntity(obj, root, field.Name, src, errors);
                            if (firstBase is not null && !IsBaseRelationTarget(inferTarget.Entity, firstBase, obj))
                            {
                                var hops = InferViaSingleHop(firstBase, inferTarget.Entity, obj, field.Name, of,
                                    "origin.first.@of", src, errors);
                                if (hops is not null) CheckAggregateCardinality(hops, obj, field.Name, src, errors);
                            }
                        }
                        // @orderBy keys resolve against the related (@of) entity.
                        ValidateOrderByKeys(origin.OwnAttr(ORIGIN_ATTR_ORDER_BY),
                            ofTarget is ResolvedFromTarget orderTarget ? orderTarget.Entity : null,
                            obj, field.Name, "origin.first", src, errors);
                    }
                }
            }
        }

        return errors.AsReadOnly();
    }

    // -------------------------------------------------------------------------
    // #195 — @orderBy key resolution (shared by @agg:collect + origin.first)
    // -------------------------------------------------------------------------

    /// <summary>
    /// #195 — validate <c>@orderBy</c> keys (<c>field[:asc|desc]</c>) resolve against
    /// the RELATED entity's effective fields (reached via <c>@via</c>/<c>@of</c>), and
    /// any direction suffix is <c>asc</c>/<c>desc</c>. Null placement is pinned
    /// (nulls-last) and carries no vocabulary. Shared by <c>@agg:collect</c> (element
    /// order) and <c>origin.first</c> (row selection). A null related entity means a
    /// prior error already fired — skip silently. Mirrors TS <c>_validateOrderByKeys</c>.
    /// </summary>
    /// A field's declared type on BOTH axes — <c>field.&lt;subType&gt;</c> plus <c>[]</c> when it
    /// is an array. ADR-0039: ResolvedIsArray(), so array-ness inherited via extends counts.
    /// Mirrors the TS <c>_typeLabel</c>.
    private static string TypeLabel(MetaData field)
        => $"field.{field.SubType}{(field.ResolvedIsArray() ? "[]" : "")}";

    /// #335 — a whole-object <c>@agg:collect</c> projects EXACTLY the declared value object's
    /// members, matched BY NAME against the <c>@via</c> terminal entity's fields:
    /// <list type="bullet">
    ///   <item>an unmatched member is an error, never a silent drop. Failing open here is how
    ///     #270 turned a curated value object into the full entity, invisible in a diff because
    ///     the metadata still read as curated.</item>
    ///   <item>a matched member must agree on BOTH type axes (#185 type-preserving doctrine),
    ///     so a scalar member cannot bind an array field or vice versa.</item>
    /// </list>
    /// Both refusals carry a whole-object-specific code — ERR_COLLECT_MEMBER_UNRESOLVED for the
    /// unmatched member, ERR_COLLECT_WHOLE_OBJECT for the type disagreement. The latter is
    /// deliberately NOT the scalar arm's ERR_INVALID_ORIGIN: a loader that still requires @of
    /// rejects this metadata with ERR_INVALID_ORIGIN too, so sharing the code would make a
    /// corpus fixture pass on a port that implements nothing.
    /// Mirrors the TS <c>_checkCollectMembers</c>.
    private static void CheckCollectMembers(
        MetaData refTarget, MetaData terminal, MetaData obj, MetaData field,
        ErrorSource src, List<MetaError> errors)
    {
        // ADR-0039: resolving — a value object may inherit members via extends, and the
        // terminal entity may inherit fields; own-only would silently skip inherited
        // members, which is exactly the #270 bug class this guards.
        var terminalFields = terminal.Children().Where(c => c.Type == TYPE_FIELD).ToList();
        foreach (var member in refTarget.Children().Where(c => c.Type == TYPE_FIELD))
        {
            var match = terminalFields.FirstOrDefault(f => f.Name == member.Name);
            if (match is null)
            {
                errors.Add(new MetaError(
                    $"origin.aggregate @agg:collect on {obj.Name}.{field.Name}: value-object member " +
                    $"'{member.Name}' has no matching field on '{terminal.Name}' — a whole-object " +
                    "rollup projects exactly the declared members.",
                    ErrorCode.ERR_COLLECT_MEMBER_UNRESOLVED, Envelope: src));
                continue;
            }
            string memberLabel = TypeLabel(member);
            string matchLabel = TypeLabel(match);
            if (memberLabel != matchLabel)
            {
                errors.Add(new MetaError(
                    $"origin.aggregate @agg:collect on {obj.Name}.{field.Name}: value-object member " +
                    $"'{member.Name}' is {memberLabel} but '{terminal.Name}.{match.Name}' is " +
                    $"{matchLabel} — a whole-object rollup preserves each member's type.",
                    ErrorCode.ERR_COLLECT_WHOLE_OBJECT, Envelope: src));
            }
        }
    }

    /// <paramref name="code"/> lets #335's whole-object <c>@agg:collect</c> arm report
    /// ERR_COLLECT_WHOLE_OBJECT instead; it defaults to ERR_INVALID_ORIGIN so the scalar
    /// <c>@of</c> and <c>origin.first</c> call sites keep their existing envelope byte-for-byte.
    private static void ValidateOrderByKeys(
        object? orderBy, MetaData? relatedEntity, MetaData obj, string fieldName,
        string label, ErrorSource originSource, List<MetaError> errors,
        ErrorCode code = ErrorCode.ERR_INVALID_ORIGIN)
    {
        // @orderBy is a declared string[] attr → stored as IReadOnlyList<string>.
        if (orderBy is not IReadOnlyList<string> keys || relatedEntity is null) return;
        foreach (var raw in keys)
        {
            int colonIdx = raw.IndexOf(':');
            string key = colonIdx == -1 ? raw : raw[..colonIdx];
            string? dir = colonIdx == -1 ? null : raw[(colonIdx + 1)..];
            // ADR-0039: resolving — an ordering key may target an inherited field.
            var target = relatedEntity.Children()
                .FirstOrDefault(f => f.Type == TYPE_FIELD && f.Name == key);
            if (target is null)
            {
                errors.Add(new MetaError(
                    $"{label} on {obj.Name}.{fieldName}: @orderBy key \"{raw}\" — no such field \"{key}\" on {relatedEntity.Name}.",
                    code, Envelope: originSource));
            }
            else if (dir is not null && !SORT_ORDER_VALUES.Contains(dir))
            {
                errors.Add(new MetaError(
                    $"{label} on {obj.Name}.{fieldName}: @orderBy key \"{raw}\" — direction must be one of {string.Join("|", SORT_ORDER_VALUES)}.",
                    code, Envelope: originSource));
            }
        }
    }

    // -------------------------------------------------------------------------
    // Origin helper: _findObject
    // -------------------------------------------------------------------------

    // ADR-0042 — package-local OBJECT reference resolution. An FQN resolves exactly on the
    // canonical ResolutionKey(); a bare name resolves in the referrer's package, else a
    // root-level object. Shares the single NamingRefs.ResolveObjectRef matcher (the loader
    // AND codegen resolvers must not drift). `referrerPkg` is the effective package of the
    // node carrying the ref — see NamingRefs.EffectivePackage.
    private static MetaData? FindObject(MetaData root, string name, string referrerPkg)
        => NamingRefs.ResolveObjectRef(root, name, referrerPkg);

    // ADR-0042 — the cross-package ambiguity pass (ERR_AMBIGUOUS_REF) is RETIRED. A bare
    // reference now resolves package-locally (referrer's package, else root-level) at every
    // ref site via NamingRefs.ResolveObjectRef, so cross-package ambiguity is unreachable; an
    // unresolved ref fails closed with its per-attr code (ERR_INVALID_RELATIONSHIP /
    // ERR_INVALID_REFERENCE / ERR_UNRESOLVED_OBJECT_REF / ERR_INVALID_ORIGIN /
    // ERR_INVALID_TEMPLATE / ERR_PARAMETER_REF_UNRESOLVED).

    // -------------------------------------------------------------------------
    // Origin helper: _findField
    // -------------------------------------------------------------------------

    private static MetaData? FindField(MetaData obj, string name)
    {
        // Use Children() so inherited fields (via extends) are included.
        return obj.Children()
            .FirstOrDefault(c => c.Type == TYPE_FIELD && c.Name == name);
    }

    // -------------------------------------------------------------------------
    // Origin helper: _findRelationship
    // -------------------------------------------------------------------------

    private static MetaData? FindRelationship(MetaData obj, string name)
    {
        // Use Children() so inherited relationships (via extends) are included.
        return obj.Children()
            .FirstOrDefault(c => c.Type == TYPE_RELATIONSHIP && c.Name == name);
    }

    // -------------------------------------------------------------------------
    // Origin helper: _findReference / _isReferenceHop / _hopTargetName (FR-024)
    // -------------------------------------------------------------------------

    /// Find an `identity.reference` (a forward-FK) by name — the "reference hop"
    /// FR-024 allows in a `@via` path. The reference IS the FK (single source of
    /// truth for direction + join column), so naming it in `@via` navigates its
    /// many-to-one edge without a redundant `relationship.*`. Inherited via
    /// extends — use Children().
    private static MetaData? FindReference(MetaData obj, string name)
    {
        return obj.Children()
            .FirstOrDefault(c => c.Type == TYPE_IDENTITY &&
                                 c.SubType == IDENTITY_SUBTYPE_REFERENCE &&
                                 c.Name == name);
    }

    /// True for an `identity.reference` node (a `@via` reference hop).
    private static bool IsReferenceHop(MetaData hop)
        => hop.Type == TYPE_IDENTITY && hop.SubType == IDENTITY_SUBTYPE_REFERENCE;

    /// The target entity a `@via` hop points at: @objectRef (relationship) or
    /// @references (reference hop).
    private static object? HopTargetName(MetaData hop)
        => IsReferenceHop(hop)
            ? hop.Attr(IDENTITY_REFERENCE_ATTR_REFERENCES)
            : hop.Attr(RELATIONSHIP_ATTR_OBJECT_REF);

    // -------------------------------------------------------------------------
    // Origin helper: _validateFromPath
    // -------------------------------------------------------------------------

    /// Resolved `Entity.field` reference target: the entity AND the field node.
    /// FR-024 B5 inference needs the entity; the B6 agreement check compares
    /// against the field node identity.
    private readonly record struct ResolvedFromTarget(MetaData Entity, MetaData Field);

    /// ADR-0059 §2: a `..::` owner with more parent steps than the referrer's package has segments
    /// is ERR_BAD_ATTR_VALUE, the code every reference reader uses for an over-drop. Pushes the
    /// error and returns true when the owner over-drops.
    private static bool ReportOverDrop(string owner, string referrerPkg, string where, ErrorSource source, List<MetaError> errors)
    {
        try { NamingRefs.OwnerCandidateKeys(owner, referrerPkg); return false; }
        catch (RefOverDropException)
        {
            errors.Add(new MetaError(
                $"{where}: \"{owner}\" climbs above the root package — each \"..::\" drops one segment of the package \"{referrerPkg}\".",
                ErrorCode.ERR_BAD_ATTR_VALUE,
                Envelope: source));
            return true;
        }
    }

    /// Validate a passthrough `@from` / aggregate `@of` "Entity.field" reference.
    /// Returns the resolved (entity, field) on full success, or null when any
    /// error was pushed (malformed shape / unknown entity / unknown field).
    private static ResolvedFromTarget? ValidateFromPath(
        string fromAttr,
        MetaData root,
        MetaData projection,
        string fieldName,
        List<MetaError> errors,
        string label,
        ErrorSource originSource)
    {
        string projectionName = projection.Name;
        // FR5d — referrer is `<projection-FQN>::<fieldName>` (the canonical
        // "where the broken reference lives" identifier).
        string referrer = $"{projection.Fqn()}::{fieldName}";

        // ADR-0059 §2: the owner ends at the first '.' after the last '::', so a
        // parent-relative `..::Entity.field` keeps its owner whole.
        var (entityName, fieldTail) = NamingRefs.SplitChildTail(fromAttr);
        string targetFieldName = fieldTail.Length == 0 ? "" : fieldTail[CHILD_REF_SEPARATOR.Length..];
        if (entityName.Length == 0 || targetFieldName.Length == 0)
        {
            // Malformed shape (not "Entity.field") — not a reference resolution
            // failure per se, but emit format=resolved with target=the bad string
            // so consumers see the same envelope shape across all FR5d sites.
            errors.Add(new MetaError(
                $"{label} \"{fromAttr}\" on {projectionName}.{fieldName}: " +
                "must be of form \"Entity.field\".",
                ErrorCode.ERR_INVALID_ORIGIN,
                Envelope: ResolvedSource.From(originSource, referrer, fromAttr)));
            return null;
        }

        if (ReportOverDrop(entityName, NamingRefs.EffectivePackage(projection),
                $"{label} \"{fromAttr}\" on {projectionName}.{fieldName}", ResolvedSource.From(originSource, referrer, fromAttr), errors))
            return null;

        // ADR-0042 — a bare @from/@of head resolves in the projection's package.
        var sourceObj = FindObject(root, entityName, NamingRefs.EffectivePackage(projection));
        if (sourceObj is null)
        {
            // FR5d — entity half of the ref didn't resolve. target = full ref.
            errors.Add(new MetaError(
                $"{label} \"{fromAttr}\" on {projectionName}.{fieldName}: " +
                $"no such entity \"{entityName}\".",
                ErrorCode.ERR_INVALID_ORIGIN,
                Envelope: ResolvedSource.From(originSource, referrer, fromAttr)));
            return null;
        }

        // A member of a flattened value object (`Plan.address.city`) is a column of the owning table.
        var sourceField = FindField(sourceObj, targetFieldName) ?? FlattenedMembers.Resolve(sourceObj, targetFieldName)?.Member;
        if (sourceField is null)
        {
            // FR5d — entity resolved, field on it did not. target = full ref.
            errors.Add(new MetaError(
                $"{label} \"{fromAttr}\" on {projectionName}.{fieldName}: " +
                $"no such field \"{targetFieldName}\" on {entityName}.",
                ErrorCode.ERR_INVALID_ORIGIN,
                Envelope: ResolvedSource.From(originSource, referrer, fromAttr)));
            return null;
        }

        return new ResolvedFromTarget(sourceObj, sourceField);
    }

    // -------------------------------------------------------------------------
    // Origin helper: _validateViaPath
    // -------------------------------------------------------------------------

    /// <summary>
    /// The entity an origin.aggregate's or origin.first's <c>@filter</c> keys name: the <c>@of</c>
    /// entity, else the <c>@via</c> terminal. Null when neither resolves (ValidateOriginPaths reports why).
    /// </summary>
    private static MetaData? OriginFilterEntity(MetaData origin, MetaData root)
    {
        if (origin.Parent is not { } field || field.Parent is not { } projection) return null;
        // ADR-0039: own — origin.* never inherits (ADR-0029).
        if (origin.OwnAttr(ORIGIN_AGGREGATE_ATTR_OF) is string of && of != "")
            return ValidateFromPath(of, root, projection, field.Name, [], "", origin.Source)?.Entity;
        return origin.OwnAttr(ORIGIN_AGGREGATE_ATTR_VIA) is string via && via != ""
            ? ValidateViaPath(via, root, projection, field.Name, [], origin.Source)?.Terminal
            : null;
    }

    /// Validate an explicit `@via` "Entity.rel[.rel...]" path. Returns the walked
    /// relationship hop nodes (in path order) on full success — FR-024 B5 runs
    /// the cardinality checks over them — or null when any error was pushed.
    /// A fully-walked <c>@via</c> path: the relationship hop nodes in path order, plus the
    /// entity they terminate at. Returned as a pair (rather than re-walking for the terminal)
    /// because a second walk means a second copy of the ADR-0042 package-resolution rule —
    /// mirrors the TS <c>WalkedViaPath</c>.
    private readonly record struct WalkedViaPath(List<MetaData> Hops, MetaData Terminal, IReadOnlyDictionary<MetaData, string> Reverse);

    private static WalkedViaPath? ValidateViaPath(
        string viaAttr,
        MetaData root,
        MetaData projection,
        string fieldName,
        List<MetaError> errors,
        ErrorSource originSource)
    {
        string projectionName = projection.Name;
        // FR5d — referrer is `<projection-FQN>::<fieldName>`.
        string referrer = $"{projection.Fqn()}::{fieldName}";

        var segments = NamingRefs.SplitViaPath(viaAttr);
        if (segments.Length < 2)
        {
            errors.Add(new MetaError(
                $"origin.@via \"{viaAttr}\" on {projectionName}.{fieldName}: " +
                "must be of form \"Entity.relationship[.relationship...]\".",
                ErrorCode.ERR_INVALID_ORIGIN,
                Envelope: ResolvedSource.From(originSource, referrer, viaAttr)));
            return null;
        }

        string entityName = segments[0];
        var relSegments = segments.Skip(1).ToArray();

        if (ReportOverDrop(entityName, NamingRefs.EffectivePackage(projection),
                $"origin.@via \"{viaAttr}\" on {projectionName}.{fieldName}", ResolvedSource.From(originSource, referrer, viaAttr), errors))
            return null;

        // ADR-0042 — a bare @via HEAD resolves in the projection's package.
        var currentObj = FindObject(root, entityName, NamingRefs.EffectivePackage(projection));
        if (currentObj is null)
        {
            errors.Add(new MetaError(
                $"origin.@via \"{viaAttr}\" on {projectionName}.{fieldName}: " +
                $"no such entity \"{entityName}\".",
                ErrorCode.ERR_INVALID_ORIGIN,
                Envelope: ResolvedSource.From(originSource, referrer, viaAttr)));
            return null;
        }

        // FR5d — track the deepest-valid-prefix as we walk. The prefix grows
        // segment-by-segment; on a hop failure the error message names the
        // prefix that DID resolve, so authors can fix multi-hop typos quickly.
        // After the entity lookup above, the deepest valid prefix is just the
        // entity name; each successful relationship hop appends a segment.
        var validSegments = new List<string> { entityName };
        var hops = new List<MetaData>();
        var reverse = new Dictionary<MetaData, string>(ReferenceEqualityComparer.Instance);

        foreach (var relName in relSegments)
        {
            // FR-024: a hop may name a relationship OR a reference-only FK
            // (identity.reference) — the reference IS a navigable many-to-one edge.
            var rel = FindRelationship(currentObj, relName) ?? FindReference(currentObj, relName);
            if (rel is null)
            {
                // A hop may walk an identity.reference BACKWARDS, from the entity it targets
                // to the entity that declares it, named by that entity's collection name
                // (`Patient.consents` for Consent.patient). A declared relationship or reference wins.
                var reversed = currentObj is MetaObject walkedFrom && root is MetaRoot metaRoot
                    ? ReverseReferenceHops.Find(walkedFrom, relName, metaRoot.Objects())
                    : [];
                if (reversed.Count == 1)
                {
                    validSegments.Add(relName);
                    hops.Add(reversed[0].Reference);
                    reverse[reversed[0].Reference] = relName;
                    currentObj = reversed[0].Holder;
                    continue;
                }
                if (reversed.Count > 1)
                {
                    string candidates = string.Join(", ", reversed.Select(r => $"\"{r.Reference.Name}\""));
                    errors.Add(new MetaError(
                        $"origin.@via \"{viaAttr}\" on {projectionName}.{fieldName}: the reverse hop \"{relName}\" from {currentObj.Name} " +
                        $"matches {reversed.Count} identity.reference nodes onto it ({candidates}) — ambiguous. Declare a relationship on " +
                        $"{currentObj.Name} for this hop, or keep one reference.",
                        ErrorCode.ERR_AMBIGUOUS_PATH,
                        Envelope: ResolvedSource.From(originSource, referrer, viaAttr)));
                    return null;
                }
                string prefix = string.Join('.', validSegments);
                errors.Add(new MetaError(
                    $"origin.@via \"{viaAttr}\" on {projectionName}.{fieldName}: " +
                    $"no such relationship or reference \"{relName}\" on {currentObj.Name}. " +
                    $"Deepest valid prefix was \"{prefix}\"." +
                    (currentObj is MetaObject from && root is MetaRoot all ? ReverseReferenceHops.Hint(from, all.Objects()) : ""),
                    ErrorCode.ERR_INVALID_ORIGIN,
                    Envelope: ResolvedSource.From(originSource, referrer, viaAttr)));
                return null;
            }

            // ADR-0039: resolving — a relationship/reference may inherit its target via
            // extends (TS validation-passes.ts:522). Target entity: @objectRef
            // (relationship) or @references (reference hop).
            var refTarget = HopTargetName(rel);
            if (refTarget is not string refStr || refStr == "")
            {
                string missingAttr = IsReferenceHop(rel) ? "@references" : "@objectRef";
                string kind = IsReferenceHop(rel) ? "reference" : "relationship";
                errors.Add(new MetaError(
                    $"origin.@via \"{viaAttr}\" on {projectionName}.{fieldName}: " +
                    $"{kind} \"{relName}\" on {currentObj.Name} is missing {missingAttr}.",
                    ErrorCode.ERR_INVALID_ORIGIN,
                    Envelope: ResolvedSource.From(originSource, referrer, viaAttr)));
                return null;
            }

            var nextObj = NamingRefs.RefTarget(rel, IsReferenceHop(rel) ? IDENTITY_REFERENCE_ATTR_REFERENCES : RELATIONSHIP_ATTR_OBJECT_REF);
            if (nextObj is null)
            {
                // FR5d — the hop's target points at a missing entity.
                // target = the bad ref value (NOT the full via path).
                string kind = IsReferenceHop(rel) ? "reference" : "relationship";
                errors.Add(new MetaError(
                    $"origin.@via \"{viaAttr}\" on {projectionName}.{fieldName}: " +
                    $"{kind} \"{relName}\" points to non-existent entity \"{refStr}\".",
                    ErrorCode.ERR_INVALID_ORIGIN,
                    Envelope: ResolvedSource.From(originSource, referrer, refStr)));
                return null;
            }

            validSegments.Add(relName);
            hops.Add(rel);
            currentObj = nextObj;
        }

        // currentObj is the terminal: every earlier exit returned null.
        return new WalkedViaPath(hops, currentObj, reverse);
    }

    // -------------------------------------------------------------------------
    // FR-024 B5 — base-entity derivation, single-hop-unique @via inference, and
    // origin cardinality checks (spec §5–§6; ADR-0029 decisions 5–6).
    // -------------------------------------------------------------------------

    /// A hop's effective @cardinality, or null when not declared. A reference hop
    /// (a forward FK) is inherently to-one — a child names the parent it points at.
    private static string? HopCardinality(MetaData rel, IReadOnlyDictionary<MetaData, string>? reverse = null, bool uniqueReverseIsOne = false)
        => reverse is not null && reverse.ContainsKey(rel)
            // R-walk: a reference walked backwards reaches every row that references the walked-from one —
            // unless (rc.21 part B) its holder declares a unique identity over exactly its fields.
            // (only a passthrough asks: an aggregate over such a hop stays legal, as it was).
            ? (uniqueReverseIsOne && ReverseHopIsUnique(rel) ? CARDINALITY_ONE : CARDINALITY_MANY)
            : IsReferenceHop(rel)
                ? CARDINALITY_ONE
                : rel.Attr(RELATIONSHIP_ATTR_CARDINALITY) as string;

    /// <summary>The field names an identity or reference declares (<c>@fields</c>), sorted.</summary>
    private static string IdentityFieldSet(MetaData node)
    {
        var raw = node.Attr(IDENTITY_ATTR_FIELDS);
        IEnumerable<string> list = raw switch
        {
            IReadOnlyList<object?> l => l.Select(x => x?.ToString() ?? ""),
            string s => s.Split(','),
            _ => [],
        };
        return string.Join(",", list.Select(f => f.Trim()).Where(f => f.Length > 0).OrderBy(f => f, StringComparer.Ordinal));
    }

    /// <summary>
    /// rc.21 part B: whether a reference walked backwards reaches at most one row — its holder declares
    /// (resolving) an identity.primary or identity.secondary over exactly the reference's fields. TS
    /// <c>_reverseHopIsUnique</c>.
    /// </summary>
    private static bool ReverseHopIsUnique(MetaData rel)
    {
        if (rel.Parent is not { } holder) return false;
        var fields = IdentityFieldSet(rel);
        if (fields.Length == 0) return false;
        // A partial (@where) or expression (@expr) unique index never makes the hop to-one.
        return holder.Children().Any(c => c.Type == TYPE_IDENTITY
            && (c.SubType == IDENTITY_SUBTYPE_PRIMARY || c.SubType == IDENTITY_SUBTYPE_SECONDARY)
            && c.Attr(IDENTITY_ATTR_WHERE) is null && c.Attr(IDENTITY_ATTR_EXPR) is null
            && IdentityFieldSet(c) == fields);
    }

    /// FR-024: the entity NAMED by a node's dotted extends ref — the OWNER part
    /// of `<owner>.<child>...` resolved as an object. Differs from
    /// SuperData.Parent when the resolved child is INHERITED.
    /// ADR-0042: the owner is resolved AS AUTHORED — an FQN owner (`acme::Customer`)
    /// resolves exactly, a bare owner (`Product`) resolves in <paramref name="referrerPkg"/>.
    /// Do NOT strip the package to a bare tail.
    private static MetaData? RefNamedOwner(MetaData node, MetaData root, string referrerPkg)
    {
        var reference = node.SuperRef;
        if (reference is null) return null;
        // Owner = everything before the child dot in the FINAL ::-segment.
        int lastSep = reference.LastIndexOf(PACKAGE_SEPARATOR, StringComparison.Ordinal);
        int segStart = lastSep == -1 ? 0 : lastSep + PACKAGE_SEPARATOR.Length;
        int dotInSeg = reference.IndexOf(CHILD_REF_SEPARATOR, segStart, StringComparison.Ordinal);
        if (dotInSeg <= segStart) return null; // no dotted child owner
        return FindObject(root, reference[..dotInSeg], referrerPkg);
    }

    /// Derive the BASE entity a no-`@via` origin path anchors at (spec §5).
    /// Returns null when no base is derivable (an error has been pushed).
    /// <summary>
    /// rc.21 part B (I2, widened by L5): warn when an extender's base CHANGED with the identity-anchor
    /// rule. A projection with no identity of its own keeps the base its super anchors on; before rc.21
    /// its base came from its own fields' entities. Whenever the two differ, the extender's view is no
    /// longer the one the old rule lowered, and the next `meta migrate` replaces it. The TPH case is named
    /// precisely: a field bound to a column only a subtype carries, over the TPH base, with no `@filter`
    /// on the discriminator, whose view held only the subtype's rows and now holds every row of the base.
    /// An extender that scopes its rows by the discriminator keeps the same rows and is not warned about.
    /// TS <c>validateExtenderSubtypeScope</c>, message for message.
    /// </summary>
    public static IReadOnlyList<string> ValidateExtenderSubtypeScope(MetaData root)
    {
        var warnings = new List<string>();
        // ADR-0039: effective children, the nodes TS iterates (fix round 2, N4).
        foreach (var obj in root.Children().Where(c => c.Type == TYPE_OBJECT && c.SubType == OBJECT_SUBTYPE_PROJECTION))
        {
            // An abstract extender emits no view, so nothing it declares widened one.
            if (obj.IsAbstract) continue;
            if (obj.OwnChildren().Any(c => c.Type == TYPE_IDENTITY)) continue;
            if (obj.SuperData is not { Type: TYPE_OBJECT, SubType: OBJECT_SUBTYPE_PROJECTION } sup || !AnchorsByIdentity(sup)) continue;
            if (DeriveBaseEntity(obj, root, "@extends", obj.Source, new List<MetaError>()) is not { } baseEntity) continue;
            // The base the pre-rc.21 derivation gave. None: no view was lowered before, so none is replaced.
            if (DeriveBaseEntity(obj, root, "@extends", obj.Source, new List<MetaError>(), preRc21: true) is not { } legacyBase
                || ReferenceEquals(legacyBase, baseEntity)) continue;
            string? discriminator = null;
            for (var cur = baseEntity; cur is { Type: TYPE_OBJECT }; cur = cur.SuperData)
                if (cur.OwnAttr(OBJECT_ATTR_DISCRIMINATOR) is string d) { discriminator = d; break; }
            if (discriminator is not null
                && ProjectionFilters.Effective(obj) is IReadOnlyDictionary<string, object?> filter
                && FilterKeys(filter).Contains(discriminator)) continue;
            var pkg = NamingRefs.EffectivePackage(obj);
            // Only the extender's OWN fields chose its base before rc.21, so only they can have widened it.
            var subtypeFields = new List<string>();
            MetaData? subtype = null;
            if (discriminator is not null)
            {
                foreach (var f in obj.OwnChildren().Where(c => c.Type == TYPE_FIELD))
                {
                    var owner = RefNamedOwner(f, root, pkg);
                    if (owner is null || ReferenceEquals(owner, baseEntity)) continue;
                    var descends = false;
                    for (var cur = owner.SuperData; cur is not null; cur = cur.SuperData)
                        if (ReferenceEquals(cur, baseEntity)) { descends = true; break; }
                    if (!descends) continue;
                    var col = f.SuperRef is { } r ? r.Split('.').Last() : f.Name;
                    subtypeFields.Add($"\"{f.Name}\" ({owner.Name}.{col})");
                    subtype ??= owner;
                }
            }
            if (subtype is not null)
                warnings.Add(
                    $"object.projection {obj.Name}: {string.Join(", ", subtypeFields)} read columns only a subtype carries, over the TPH base " +
                    $"{baseEntity.Name} with no @filter on its discriminator \"{discriminator}\", so the view returns every {baseEntity.Name} row " +
                    "(rc.21: an extender keeps its super's identity anchor; before, its base was the subtype). To keep a subtype-scoped " +
                    $"view, add @filter {{ {discriminator}: <value> }} or declare identity.primary {{ extends: {subtype.Name}.primary }}.");
            else
                warnings.Add(
                    $"object.projection {obj.Name}: its base entity is now {baseEntity.Name}, where before it was {legacyBase.Name} " +
                    "(rc.21: an extender with no identity of its own keeps its super's identity anchor), so its view is lowered " +
                    "differently and the next meta migrate replaces it. To keep the old base, declare " +
                    $"identity.primary {{ extends: {legacyBase.Name}.<identity> }}.");
        }
        return warnings.AsReadOnly();
    }

    /// <summary>rc.21 part B: whether a projection (or one it extends) anchors its base with an extended identity.</summary>
    private static bool AnchorsByIdentity(MetaData obj)
    {
        // ADR-0039: own — an anchor is a locally declared extends-bound identity, at some level of the chain.
        if (obj.OwnChildren().Any(c => c.Type == TYPE_IDENTITY && c.SuperData is { Type: TYPE_IDENTITY })) return true;
        return obj.SuperData is { Type: TYPE_OBJECT, SubType: OBJECT_SUBTYPE_PROJECTION } sup && AnchorsByIdentity(sup);
    }

    private static MetaData? DeriveBaseEntity(
        MetaData obj, MetaData root, string fieldName, ErrorSource originSource, List<MetaError> errors,
        bool preRc21 = false)
    {
        if (obj.SubType != OBJECT_SUBTYPE_PROJECTION) return obj;

        // ADR-0042 — a bare extends owner resolves in this projection's package.
        string referrerPkg = NamingRefs.EffectivePackage(obj);

        // 1) The extended identity anchors the base entity (declared, not inferred).
        foreach (var identity in obj.OwnChildren().Where(c => c.Type == TYPE_IDENTITY))
        {
            var extended = identity.SuperData;
            if (extended is not null && extended.Type == TYPE_IDENTITY)
            {
                var named = RefNamedOwner(identity, root, referrerPkg);
                if (named is not null) return named;
                var owner = extended.Parent;
                if (owner is not null && owner.Type == TYPE_OBJECT) return owner;
            }
        }

        // 1b) rc.21 part B (G13): an extender with no identity of its own keeps the identity its super
        //     anchors with, so its own fields (a TPH subtype's columns, say) do not move the base.
        //     `preRc21` re-derives the base as it was before 1b existed, so the widening warning can compare.
        if (!preRc21 && !obj.OwnChildren().Any(c => c.Type == TYPE_IDENTITY)
            && obj.SuperData is { Type: TYPE_OBJECT, SubType: OBJECT_SUBTYPE_PROJECTION } anchoredSuper
            && AnchorsByIdentity(anchoredSuper))
            return DeriveBaseEntity(anchoredSuper, root, fieldName, originSource, errors);

        // 2) Fallback: the single distinct entity targeted by plain field-extends —
        //    preferring the ref-named owner over the physical declaring ancestor.
        var targets = new HashSet<MetaData>();
        foreach (var f in obj.OwnChildren().Where(c => c.Type == TYPE_FIELD))
        {
            var sup = f.SuperData;
            if (sup is null) continue;
            var named = RefNamedOwner(f, root, referrerPkg);
            var owner = named ?? sup.Parent;
            if (owner is not null && owner.Type == TYPE_OBJECT &&
                owner.SubType != OBJECT_SUBTYPE_VALUE && !ReferenceEquals(owner, obj))
            {
                targets.Add(owner);
            }
        }
        if (targets.Count == 1) return targets.First();
        // A projection that extends another projection, and anchors nothing of its own, has
        // the base entity its super has.
        if (targets.Count == 0 && obj.SuperData is { Type: TYPE_OBJECT, SubType: OBJECT_SUBTYPE_PROJECTION } superProjection)
            return DeriveBaseEntity(superProjection, root, fieldName, originSource, errors, preRc21);
        if (targets.Count > 1)
        {
            string names = string.Join(", ", targets.Select(t => $"\"{t.Name}\""));
            errors.Add(new MetaError(
                $"origin on {obj.Name}.{fieldName}: cannot derive the base entity — the projection's fields extend " +
                $"multiple entities ({names}) and no identity extends an entity identity. Declare an extended identity " +
                "(e.g. identity.primary { name: \"id\", extends: \"<Entity>.<identity>\" }) to anchor the base entity (FR-024).",
                ErrorCode.ERR_AMBIGUOUS_PATH,
                Envelope: originSource));
        }
        else
        {
            errors.Add(new MetaError(
                $"origin on {obj.Name}.{fieldName}: cannot derive the base entity for @via inference — the projection " +
                "has no extended identity and no entity-targeted field extends. Declare an extended identity or an explicit @via (FR-024).",
                ErrorCode.ERR_INVALID_ORIGIN,
                Envelope: originSource));
        }
        return null;
    }

    /// True when the @from/@of target IS the host's base relation: the derived
    /// base entity itself, or an ancestor on the base's (or host's) extends chain.
    private static bool IsBaseRelationTarget(MetaData target, MetaData baseEntity, MetaData host)
    {
        for (MetaData? cur = baseEntity; cur is not null; cur = cur.SuperData)
            if (ReferenceEquals(cur, target)) return true;
        for (MetaData? cur = host; cur is not null; cur = cur.SuperData)
            if (ReferenceEquals(cur, target)) return true;
        return false;
    }

    /// Single-hop-unique `@via` inference (ADR-0029 decision 5). Exactly one
    /// matching relationship → the inferred path; zero → ERR_INVALID_ORIGIN;
    /// more than one → ERR_AMBIGUOUS_PATH.
    private static List<MetaData>? InferViaSingleHop(
        MetaData baseEntity, MetaData targetEntity, MetaData obj, string fieldName,
        string fromAttr, string label, ErrorSource originSource, List<MetaError> errors)
    {
        var candidates = baseEntity.Children()
            .Where(c => c.Type == TYPE_RELATIONSHIP)
            .Where(rel => ReferenceEquals(NamingRefs.RefTarget(rel, RELATIONSHIP_ATTR_OBJECT_REF), targetEntity))
            .ToList();
        string referrer = $"{obj.Fqn()}::{fieldName}";
        if (candidates.Count == 1) return new List<MetaData> { candidates[0] };
        if (candidates.Count == 0)
        {
            errors.Add(new MetaError(
                $"{label} \"{fromAttr}\" on {obj.Name}.{fieldName}: no @via and no single-hop relationship from base " +
                $"entity \"{baseEntity.Name}\" to \"{targetEntity.Name}\" — cannot infer the path. Declare @via explicitly " +
                "(multi-hop paths are always explicit; ADR-0029).",
                ErrorCode.ERR_INVALID_ORIGIN,
                Envelope: ResolvedSource.From(originSource, referrer, fromAttr)));
            return null;
        }
        string names = string.Join(", ", candidates.Select(r => $"\"{r.Name}\""));
        errors.Add(new MetaError(
            $"{label} \"{fromAttr}\" on {obj.Name}.{fieldName}: no @via and {candidates.Count} relationships from " +
            $"base entity \"{baseEntity.Name}\" to \"{targetEntity.Name}\" ({names}) — ambiguous. Declare @via naming one of them (ADR-0029).",
            ErrorCode.ERR_AMBIGUOUS_PATH,
            Envelope: ResolvedSource.From(originSource, referrer, fromAttr)));
        return null;
    }

    /// ADR-0029 decision 6 — a passthrough via-path must be effectively to-one at
    /// EVERY hop. A hop is to-many only when it DECLARES @cardinality "many".
    private static void CheckPassthroughCardinality(
        IReadOnlyList<MetaData> hops, MetaData obj, string fieldName, ErrorSource originSource, List<MetaError> errors,
        IReadOnlyDictionary<MetaData, string>? reverse = null)
    {
        foreach (var rel in hops)
        {
            if (HopCardinality(rel, reverse, uniqueReverseIsOne: true) == CARDINALITY_MANY)
            {
                errors.Add(new MetaError(
                    $"origin.passthrough on {obj.Name}.{fieldName}: @via hop \"{(reverse is not null && reverse.TryGetValue(rel, out var hop) ? hop : rel.Name)}\" is to-many " +
                    (reverse?.ContainsKey(rel) == true
                        ? $"(reverse hop over identity.reference \"{rel.Name}\")"
                        : $"(@cardinality \"{CARDINALITY_MANY}\")") +
                    " — a row-multiplying passthrough — you meant aggregate (ADR-0029).",
                    ErrorCode.ERR_ORIGIN_CARDINALITY,
                    Envelope: originSource));
                return;
            }
        }
    }

    /// ADR-0029 decision 6 — an aggregate via-path must contain at least one
    /// to-many hop. The error fires only when the path is PROVABLY to-one
    /// (every hop declares @cardinality "one").
    private static void CheckAggregateCardinality(
        IReadOnlyList<MetaData> hops, MetaData obj, string fieldName, ErrorSource originSource, List<MetaError> errors,
        IReadOnlyDictionary<MetaData, string>? reverse = null)
    {
        if (hops.Count == 0) return;
        bool provablyToOne = hops.All(rel => HopCardinality(rel, reverse) == CARDINALITY_ONE);
        if (provablyToOne)
        {
            errors.Add(new MetaError(
                $"origin.aggregate on {obj.Name}.{fieldName}: every @via hop is to-one (@cardinality \"{CARDINALITY_ONE}\") — " +
                "aggregating over a to-one path — you meant passthrough (ADR-0029).",
                ErrorCode.ERR_ORIGIN_CARDINALITY,
                Envelope: originSource));
        }
    }

    /// FR-024 B6 (spec §4; ADR-0029 decision 7) — extends/origin agreement.
    /// When a field declares BOTH an entity-nested extends and an
    /// origin.passthrough @from, the resolved @from target must be the same node
    /// as the field's resolved extends target (or on its extends chain).
    private static void CheckExtendsOriginAgreement(
        MetaData field, MetaData fromField, string fromAttr, MetaData obj, ErrorSource originSource, List<MetaError> errors)
    {
        var sup = field.SuperData;
        if (sup is null || sup.Type != TYPE_FIELD) return;
        var supOwner = sup.Parent;
        if (supOwner is null || supOwner.Type != TYPE_OBJECT) return;
        for (MetaData? cur = sup; cur is not null; cur = cur.SuperData)
            if (ReferenceEquals(cur, fromField)) return; // shape + data lineage agree
        errors.Add(new MetaError(
            $"origin.passthrough on {obj.Name}.{field.Name}: @from \"{fromAttr}\" disagrees with the field's extends " +
            $"target \"{supOwner.Name}.{sup.Name}\" — extends (shape lineage) and origin.passthrough (data lineage) " +
            "must point at the same entity field (FR-024).",
            ErrorCode.ERR_EXTENDS_ORIGIN_MISMATCH,
            Envelope: ResolvedSource.From(originSource, $"{obj.Fqn()}::{field.Name}", fromAttr)));
    }

    /// #185 — origin.passthrough is type-preserving. A field forwarding another
    /// field's value via origin.passthrough must declare the SAME field.&lt;subType&gt;
    /// and the same array-ness as its resolved @from source — otherwise the
    /// projected type silently diverges from its source (e.g. a field.uuid surfaced
    /// as field.string, forcing hand-written String↔UUID bridging). Compares the
    /// RESOLVING/effective subType + isArray (ADR-0039), so a field inheriting its
    /// shape via `extends` is judged on its effective type.
    ///
    /// Nullability is deliberately NOT judged: a view over an outer join legitimately
    /// widens a NOT NULL source column to nullable, so a nullability check would
    /// false-positive on valid projections.
    ///
    /// Escape hatch: @convert: true on the origin.passthrough acknowledges a
    /// deliberate type change and suppresses the error (it does NOT emit a cast —
    /// the consumer owns any coercion; real converting projections are #159's
    /// origin.expression). Host-agnostic (projections, entities, values, and the
    /// FR-015 stored-proc parameter refs the retired ERR_PARAMETER_REF_PASSTHROUGH_
    /// TYPE_MISMATCH used to cover).
    private static void CheckPassthroughType(
        MetaData field, MetaData fromField, string fromAttr, bool convert, MetaData obj, ErrorSource originSource, List<MetaError> errors)
    {
        if (convert) return; // deliberate type change acknowledged
        // Compare both axes at once via the type-label: subtype names never contain
        // "[]", so equal labels ⇔ same SubType AND same array-ness.
        string declared = $"field.{field.SubType}{(field.ResolvedIsArray() ? "[]" : "")}";
        string source = $"field.{fromField.SubType}{(fromField.ResolvedIsArray() ? "[]" : "")}";
        if (declared == source) return;
        errors.Add(new MetaError(
            $"origin.passthrough on {obj.Name}.{field.Name}: field is {declared} but its @from source " +
            $"\"{fromAttr}\" is {source} — a passthrough forwards the value unchanged, so the types must " +
            "match. Declare " + source + ", or set @convert: true to acknowledge a deliberate type change.",
            ErrorCode.ERR_PASSTHROUGH_TYPE_MISMATCH,
            Envelope: ResolvedSource.From(originSource, $"{obj.Fqn()}::{field.Name}", fromAttr)));
    }

    // =========================================================================
    // FR-024 B3 — projection identity pass-through + key correspondence.
    //   ERR_PROJECTION_IDENTITY_NOT_EXTENDED / ERR_IDENTITY_KEY_MISMATCH.
    //   Ported from core/identity/validate-identity-passthrough.ts
    // =========================================================================

    public static IReadOnlyList<MetaError> ValidateIdentityPassthrough(MetaData root)
    {
        var errors = new List<MetaError>();
        foreach (var obj in root.OwnChildren()
                     .Where(c => c.Type == TYPE_OBJECT && c.SubType == OBJECT_SUBTYPE_PROJECTION))
        {
            foreach (var identity in obj.OwnChildren().Where(c => c.Type == TYPE_IDENTITY))
            {
                if (identity.SuperRef is null)
                {
                    errors.Add(new MetaError(
                        $"identity '{identity.Name}' on projection '{obj.Name}' must extend an entity identity " +
                        "(e.g. extends: \"Customer.id\") — a projection identity is a pass-through (FR-024)",
                        ErrorCode.ERR_PROJECTION_IDENTITY_NOT_EXTENDED,
                        Envelope: identity.Source));
                    continue;
                }

                var res = ResolveIdentityPassthrough(identity);
                // Unresolved / non-identity target: ERR_UNRESOLVED_SUPER /
                // ERR_EXTENDS_TARGET_MISMATCH already reported by super resolution.
                if (res is null) continue;
                var (entity, computedFields, missing) = res.Value;

                if (missing.Count > 0)
                {
                    string missingRefs = string.Join(", ", missing.Select(f => $"'{entity.Name}.{f}'"));
                    errors.Add(new MetaError(
                        $"identity '{identity.Name}' on projection '{obj.Name}' does not correspond to its " +
                        $"extended identity: no local field extends {missingRefs} — every field of the " +
                        "extended identity needs a pass-through field on the projection (FR-024)",
                        ErrorCode.ERR_IDENTITY_KEY_MISMATCH,
                        Envelope: identity.Source));
                    continue;
                }

                var explicitFields = IdentityOwnFields(identity);
                if (explicitFields is not null && !explicitFields.SequenceEqual(computedFields))
                {
                    errors.Add(new MetaError(
                        $"identity '{identity.Name}' on projection '{obj.Name}' declares @fields " +
                        $"[{string.Join(", ", explicitFields)}] but the computed pass-through key is " +
                        $"[{string.Join(", ", computedFields)}] — omit @fields (it is derived) or make them agree (FR-024)",
                        ErrorCode.ERR_IDENTITY_KEY_MISMATCH,
                        Envelope: identity.Source));
                }
            }
        }
        return errors.AsReadOnly();
    }

    private static List<string>? NormalizeIdentityFields(object? raw)
    {
        if (raw is null) return null;
        if (raw is string s)
            return s.Split(',').Select(p => p.Trim()).Where(p => p.Length > 0).ToList();
        if (raw is System.Collections.IEnumerable en)
            return en.Cast<object?>().Select(v => (v?.ToString() ?? "").Trim()).ToList();
        return null;
    }

    private static List<string>? IdentityOwnFields(MetaData identity)
        => NormalizeIdentityFields(identity.OwnAttr(IDENTITY_ATTR_FIELDS));

    // Internal: the report shape (ReportShapes, FR-044 Table C) reads a primary key's
    // effective @fields with the same rule, so it uses this one.
    internal static List<string>? IdentityEffectiveFields(MetaData identity)
        => NormalizeIdentityFields(identity.Attr(IDENTITY_ATTR_FIELDS));

    internal static (MetaData Entity, List<string> ComputedFields, List<string> Missing)?
        ResolveIdentityPassthrough(MetaData identity)
    {
        var extended = identity.SuperData;
        if (extended is null || extended.Type != TYPE_IDENTITY) return null;
        var entity = extended.Parent;
        if (entity is null || entity.Type != TYPE_OBJECT) return null;
        var owner = identity.Parent;
        if (owner is null) return null;

        var extendedFields = IdentityEffectiveFields(extended) ?? new List<string>();
        var computedFields = new List<string>();
        var missing = new List<string>();
        foreach (var fieldName in extendedFields)
        {
            var entityField = entity.Children()
                .FirstOrDefault(c => c.Type == TYPE_FIELD && c.Name == fieldName);
            if (entityField is null) { missing.Add(fieldName); continue; }
            var local = owner.OwnChildren()
                .FirstOrDefault(c => c.Type == TYPE_FIELD && ExtendsChainReaches(c, entityField));
            if (local is null) { missing.Add(fieldName); continue; }
            computedFields.Add(local.Name);
        }
        return (entity, computedFields, missing);
    }

    private static bool ExtendsChainReaches(MetaData node, MetaData target)
    {
        var cur = node.SuperData;
        while (cur is not null)
        {
            if (ReferenceEquals(cur, target)) return true;
            cur = cur.SuperData;
        }
        return false;
    }


    // =========================================================================
    // rc.19 entity-derived — the entity fields projections REACH without outputting them (a
    // @filter key naming a base field or a to-one path, a passthrough @from). Ported from
    // validation-passes.ts projectionReachedEntityFields.
    // =========================================================================

    private static HashSet<MetaData> ProjectionReachedEntityFields(MetaData root)
    {
        var reached = new HashSet<MetaData>(ReferenceEqualityComparer.Instance);
        foreach (var obj in root.OwnChildren().Where(c => c.Type == TYPE_OBJECT && c.SubType == OBJECT_SUBTYPE_PROJECTION))
        {
            var silent = new List<MetaError>();
            var baseEntity = DeriveBaseEntity(obj, root, "@filter", obj.Source, silent);
            if (baseEntity is MetaObject baseObject && !ReferenceEquals(baseEntity, obj)
                // C1: the effective filter — an extender reaches what its supers' filters name.
                && ProjectionFilters.Effective(obj) is IReadOnlyDictionary<string, object?> filter)
            {
                foreach (var key in FilterKeys(filter))
                {
                    var path = FilterPaths.Resolve(baseObject, key, out var why);
                    if (path is not null) reached.Add(path.Field);
                    else if (why is null && baseObject.Children().FirstOrDefault(c => c.Type == TYPE_FIELD && c.Name == key) is { } f)
                        reached.Add(f);
                }
            }
            foreach (var field in obj.Children().Where(c => c.Type == TYPE_FIELD))
            {
                foreach (var origin in field.OwnChildren().Where(c => c.Type == TYPE_ORIGIN && c.SubType == ORIGIN_SUBTYPE_PASSTHROUGH))
                    if (origin.OwnAttr(ORIGIN_PASSTHROUGH_ATTR_FROM) is string from
                        && ValidateFromPath(from, root, obj, field.Name, silent, "origin.passthrough.@from", origin.Source) is { } target)
                        reached.Add(target.Field);
                // rc.21 part B (U3): a computed expression's path ref reaches the field at its end.
                if (baseEntity is MetaObject bo2 && !ReferenceEquals(baseEntity, obj))
                    foreach (var origin in field.OwnChildren().Where(c => c.Type == TYPE_ORIGIN && c.SubType == ORIGIN_SUBTYPE_COMPUTED))
                        foreach (var name in ExpressionGrammar.FieldRefs(origin.OwnAttr(ORIGIN_COMPUTED_ATTR_EXPR)).Where(n => n.Contains('.')))
                            if (FilterPaths.Resolve(bo2, name, out _) is { } p) reached.Add(p.Field);
            }
        }
        // rc.21 part B fix round (I4): a reached origin.function's arguments are reached too.
        foreach (var f in reached.ToList()) ReachFunctionArgs(f, reached);
        return reached;
    }

    private static void ReachFunctionArgs(MetaData f, HashSet<MetaData> reached)
    {
        var origin = f.OwnChildren().FirstOrDefault(c => c.Type == TYPE_ORIGIN && c.SubType == ORIGIN_SUBTYPE_FUNCTION);
        if (origin is null || f.Parent is not { } host) return;
        var raw = origin.OwnAttr(ORIGIN_FUNCTION_ATTR_ARGS);
        var names = raw switch { null => new List<object?>(), IReadOnlyList<object?> l => l.ToList(), _ => new List<object?> { raw } };
        foreach (var name in names.OfType<string>())
            if (host.Children().FirstOrDefault(c => c.Type == TYPE_FIELD && c.Name == name) is { } arg && reached.Add(arg))
                ReachFunctionArgs(arg, reached);
    }

    // =========================================================================
    // rc.21 part B fix round 2 (N3): no derived field depends on itself. A view inlines a derived
    // field's dependencies on the same row (an origin.function's @args, an origin.computed
    // expression's field refs), so a cycle has no SQL and would recurse forever. Refused once per
    // cycle, naming the path (ERR_INVALID_ORIGIN). Ported from validation-passes.ts
    // validateDerivedCycles.
    // =========================================================================

    public static IReadOnlyList<MetaError> ValidateDerivedCycles(MetaData root)
    {
        var errors = new List<MetaError>();
        // ADR-0039: effective children, as TS iterates them.
        foreach (var obj in root.Children().Where(c => c.Type == TYPE_OBJECT))
        {
            // ADR-0039: effective — an inherited field's origin is inlined on the extender's row too.
            var fields = obj.Children().Where(c => c.Type == TYPE_FIELD).ToList();
            var byName = new Dictionary<string, MetaData>();
            foreach (var f in fields) byName.TryAdd(f.Name, f);
            // ADR-0039: own — origin.* never inherits (ADR-0029).
            MetaData? OriginOf(MetaData f) => f.OwnChildren().FirstOrDefault(c => c.Type == TYPE_ORIGIN);
            List<MetaData> Deps(MetaData f)
            {
                var origin = OriginOf(f);
                var names = new List<string>();
                // A function naming itself in @args is refused by ValidateFunctionOrigin already. On an
                // entity, a computed expression reading its own name reads itself: a one-node cycle,
                // reported here (M3). On a projection that name is the base entity's field: no cycle.
                var selfAllowed = origin?.SubType == ORIGIN_SUBTYPE_COMPUTED && obj.SubType != OBJECT_SUBTYPE_PROJECTION;
                if (origin?.SubType == ORIGIN_SUBTYPE_FUNCTION)
                {
                    var raw = origin.OwnAttr(ORIGIN_FUNCTION_ATTR_ARGS);
                    var list = raw switch { null => new List<object?>(), IReadOnlyList<object?> l => l.ToList(), _ => new List<object?> { raw } };
                    names.AddRange(list.OfType<string>());
                }
                else if (origin?.SubType == ORIGIN_SUBTYPE_COMPUTED)
                {
                    names.AddRange(ExpressionGrammar.FieldRefs(origin.OwnAttr(ORIGIN_COMPUTED_ATTR_EXPR)).Select(n => n.Split('.')[0]));
                }
                return names.Select(n => byName.TryGetValue(n, out var d) ? d : null)
                    .Where(d => d is not null && (selfAllowed || !ReferenceEquals(d, f)) && OriginOf(d) is not null).Select(d => d!).ToList();
            }
            var done = new HashSet<MetaData>(ReferenceEqualityComparer.Instance);
            var reported = new HashSet<string>();
            void Visit(MetaData f, List<MetaData> path)
            {
                var at = path.FindIndex(x => ReferenceEquals(x, f));
                if (at >= 0)
                {
                    var cycle = path.Skip(at).Append(f).Select(x => x.Name).ToList();
                    var key = string.Join(",", cycle.Take(cycle.Count - 1).OrderBy(n => n, StringComparer.Ordinal));
                    if (reported.Add(key))
                    {
                        errors.Add(new MetaError(
                            $"{obj.Name}.{f.Name}: a derived field depends on itself through {string.Join(" → ", cycle)}; a view inlines each dependency on the same row, so the cycle has no SQL. Break it.",
                            ErrorCode.ERR_INVALID_ORIGIN, Envelope: (OriginOf(f) ?? f).Source));
                    }
                    return;
                }
                if (done.Contains(f)) return;
                foreach (var d in Deps(f)) Visit(d, [.. path, f]);
                done.Add(f);
            }
            foreach (var f in fields.Where(f => OriginOf(f) is not null)) Visit(f, []);
        }
        return errors;
    }

    // =========================================================================
    // rc.19 origin-segment and correlated-filter, on every origin.first / origin.aggregate:
    // @segment names a segment of the related entity (ERR_INVALID_ORIGIN); an @filter operand
    // { field: "<name>" } names a base-row field with a column-comparing op, and the null-safe
    // ops take only such an operand (ERR_BAD_ATTR_FILTER). Ported from validation-passes.ts
    // validateOriginSegmentsAndCorrelation.
    // =========================================================================

    private static readonly string[] CorrelatedFilterOps =
        ["eq", "ne", "gt", "gte", "lt", "lte", FILTER_OP_IS_DISTINCT_FROM, FILTER_OP_IS_NOT_DISTINCT_FROM];

    public static IReadOnlyList<MetaError> ValidateOriginSegmentsAndCorrelation(MetaData root)
    {
        var errors = new List<MetaError>();
        foreach (var obj in root.OwnChildren().Where(c => c.Type == TYPE_OBJECT
                     && (c.SubType == OBJECT_SUBTYPE_PROJECTION || c.SubType == OBJECT_SUBTYPE_ENTITY)))
        {
            foreach (var field in obj.OwnChildren().Where(c => c.Type == TYPE_FIELD))
            {
                foreach (var origin in field.OwnChildren().Where(c => c.Type == TYPE_ORIGIN
                             && (c.SubType == ORIGIN_SUBTYPE_FIRST || c.SubType == ORIGIN_SUBTYPE_AGGREGATE)))
                {
                    var where = $"origin.{origin.SubType} on {obj.Name}.{field.Name}";
                    if (origin.OwnAttr(ORIGIN_ATTR_SEGMENT) is string segment
                        && OriginRelatedEntity(origin, obj, root) is { } related
                        && !related.Children().Any(c => c.Type == TYPE_SEGMENT && c.Name == segment))
                    {
                        errors.Add(new MetaError(
                            $"{where}: @segment \"{segment}\" is not a segment declared on \"{related.Name}\", the entity whose rows it scopes.",
                            ErrorCode.ERR_INVALID_ORIGIN, Envelope: origin.Source));
                    }
                    if (origin.OwnAttr(ORIGIN_FIRST_ATTR_FILTER) is not IReadOnlyDictionary<string, object?> filter) continue;
                    var silent = new List<MetaError>();
                    if (DeriveBaseEntity(obj, root, field.Name, origin.Source, silent) is not { } baseEntity) continue;
                    CheckCorrelatedOperands(filter, baseEntity, where, origin.Source, errors, obj.SubType == OBJECT_SUBTYPE_PROJECTION);
                }
            }
        }
        return errors.AsReadOnly();
    }

    /// <summary>
    /// rc.21 part B (U10) — origin.function: its name and schema are plain identifiers (never free
    /// SQL); each argument names a scalar field of the host entity, or of the projection (not an
    /// aggregate, not the field itself) or its base. Mirrors TS <c>_validateFunctionOrigin</c>.
    /// </summary>
    private static void ValidateFunctionOrigin(MetaData origin, MetaData obj, MetaData field, MetaData root, List<MetaError> errors)
    {
        var src = origin.Source;
        var where = $"origin.function on {obj.Name}.{field.Name}";
        foreach (var attr in new[] { ORIGIN_FUNCTION_ATTR_FUNCTION, ORIGIN_FUNCTION_ATTR_SCHEMA })
        {
            var v = origin.OwnAttr(attr);
            if (v is not null && (v is not string sv || !ORIGIN_FUNCTION_IDENTIFIER.IsMatch(sv)))
                errors.Add(new MetaError(
                    $"{where}: @{attr} {System.Text.Json.JsonSerializer.Serialize(v?.ToString())} is not a plain identifier ([A-Za-z_][A-Za-z0-9_]*); a function is named, never written as SQL.",
                    ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
        }
        var raw = origin.OwnAttr(ORIGIN_FUNCTION_ATTR_ARGS);
        var args = raw switch { null => new List<object?>(), IReadOnlyList<object?> l => l.ToList(), _ => new List<object?> { raw } };
        // rc.21 part B fix round (I4): the declared signature (TS _validateFunctionOrigin, message for message).
        var rawParams = origin.OwnAttr(ORIGIN_FUNCTION_ATTR_PARAMS);
        var parameters = rawParams switch { null => new List<object?>(), IReadOnlyList<object?> pl => pl.ToList(), _ => new List<object?> { rawParams } };
        var returns = origin.OwnAttr(ORIGIN_FUNCTION_ATTR_RETURNS);
        foreach (var t in parameters.Concat(returns is null ? [] : new[] { returns }))
            if (t is not string ts || !ExpressionGrammar.CastTargets.Contains(ts))
                errors.Add(new MetaError(
                    $"{where}: {System.Text.Json.JsonSerializer.Serialize(t?.ToString())} is not a parameter or return type; use one of {string.Join(", ", ExpressionGrammar.CastTargets)}.",
                    ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
        if (returns is string r && r != field.SubType)
            errors.Add(new MetaError(
                $"{where}: @returns {r}, but the field is field.{field.SubType}; the declared return type must be the field's type.",
                ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
        if (parameters.Count != args.Count)
            errors.Add(new MetaError(
                $"{where}: @params declares {parameters.Count} parameter type(s) for {args.Count} argument(s); declare one per @args entry.",
                ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
        var isProjection = obj.SubType == OBJECT_SUBTYPE_PROJECTION;
        var baseEntity = isProjection ? DeriveBaseEntity(obj, root, field.Name, src, new List<MetaError>()) : obj;
        for (var index = 0; index < args.Count; index++)
        {
            var a = args[index];
            var name = a as string;
            var own = name is not null && name != field.Name
                ? obj.Children().FirstOrDefault(c => c.Type == TYPE_FIELD && c.Name == name) : null;
            var ownOrigin = own?.OwnChildren().FirstOrDefault(c => c.Type == TYPE_ORIGIN);
            var arg = own ?? (name is not null && baseEntity is not null
                ? baseEntity.Children().FirstOrDefault(c => c.Type == TYPE_FIELD && c.Name == name) : null);
            if (arg is null || name == field.Name)
                errors.Add(new MetaError(
                    $"{where}: @args names \"{a}\", which is not a field of {(isProjection ? "the projection or its base entity" : $"\"{obj.Name}\"")}.",
                    ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
            else if (ownOrigin?.SubType == ORIGIN_SUBTYPE_AGGREGATE)
                errors.Add(new MetaError(
                    $"{where}: @args names \"{a}\", an origin.aggregate; a function takes values of the row, not of the group.",
                    ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
            else if (arg.SubType is FIELD_SUBTYPE_OBJECT or FIELD_SUBTYPE_MAP || (arg is MetaField af && af.ResolvedIsArray()))
                errors.Add(new MetaError(
                    $"{where}: @args names \"{a}\", a field.{arg.SubType}{(arg is MetaField af2 && af2.ResolvedIsArray() ? " array" : "")}; a function argument is a scalar.",
                    ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
            else if (index < parameters.Count && parameters[index] is string p && arg.SubType != p)
                errors.Add(new MetaError(
                    $"{where}: argument {index + 1} \"{a}\" is a field.{arg.SubType}, but parameter {index + 1} is declared {p}; " +
                    $"pass an origin.computed field that casts it ({{ cast: {{ field: {a} }}, as: {p} }}).",
                    ErrorCode.ERR_INVALID_ORIGIN, Envelope: src));
        }
    }

    /// <summary>rc.21 part B (U14): the value object a <c>@grain</c> projection's rows are elements of.</summary>
    private static MetaData? GrainValueObject(MetaData obj, MetaData root)
    {
        if (obj.SubType != OBJECT_SUBTYPE_PROJECTION || obj.Attr(OBJECT_PROJECTION_ATTR_GRAIN) is not string grain) return null;
        var baseEntity = DeriveBaseEntity(obj, root, "@grain", obj.Source, new List<MetaError>());
        var field = baseEntity?.Children().FirstOrDefault(c => c.Type == TYPE_FIELD && c.Name == grain);
        return field is null ? null : NamingRefs.RefTarget(field, FIELD_ATTR_OBJECT_REF);
    }

    /// <summary>
    /// rc.21 part B — @union shapes (U15) and @grain projections (U14). Mirrors TS
    /// <c>validateProjectionUnionAndGrain</c>, message for message.
    /// </summary>
    public static IReadOnlyList<MetaError> ValidateProjectionUnionAndGrain(MetaData root)
    {
        var errors = new List<MetaError>();
        foreach (var obj in root.Children().Where(c => c.Type == TYPE_OBJECT && c.SubType == OBJECT_SUBTYPE_PROJECTION))
        {
            void Bad(string message) => errors.Add(new MetaError($"object.projection {obj.Name}: {message}", ErrorCode.ERR_BAD_ATTR_VALUE, Envelope: obj.Source));
            // ADR-0039: own — a projection's @union / @grain names ITS view's shape.
            var union = obj.OwnAttr(OBJECT_PROJECTION_ATTR_UNION);
            if (obj.OwnAttr(OBJECT_PROJECTION_ATTR_UNION_ALL) is not null && union is null)
                Bad($"@{OBJECT_PROJECTION_ATTR_UNION_ALL} needs @{OBJECT_PROJECTION_ATTR_UNION}.");
            if (union is not null)
            {
                var pkg = NamingRefs.EffectivePackage(obj);
                var mine = obj.Children().Where(c => c.Type == TYPE_FIELD).ToList();
                var names = union is IReadOnlyList<object?> l ? l.ToList() : new List<object?> { union };
                static string Describe(MetaData f)
                {
                    var arr = f is MetaField mf && mf.ResolvedIsArray() ? "[]" : "";
                    var col = f.Attr(FIELD_ATTR_COLUMN) is string c ? $" @column {c}" : "";
                    // fix round M4: an enum's members and value maps are part of the column's meaning.
                    var enumShape = f.SubType != FIELD_SUBTYPE_ENUM ? ""
                        : " " + System.Text.Json.JsonSerializer.Serialize(new object?[] { f.Attr(FIELD_ATTR_VALUES), f.Attr(FIELD_ATTR_INT_VALUE_MAP), f.Attr(FIELD_ATTR_STRING_VALUE_MAP) });
                    return $"{f.Name}: field.{f.SubType}{arr}{col}{enumShape}";
                }
                foreach (var nameObj in names)
                {
                    var member = nameObj is string name ? NamingRefs.ResolveObjectRef(root, name, pkg) : null;
                    if (member is null || member.Type != TYPE_OBJECT || member.SubType != OBJECT_SUBTYPE_PROJECTION)
                    {
                        Bad($"@{OBJECT_PROJECTION_ATTR_UNION} names \"{nameObj}\", which is not an object.projection.");
                        continue;
                    }
                    if (ReferenceEquals(member, obj))
                    {
                        Bad($"@{OBJECT_PROJECTION_ATTR_UNION} names the projection itself.");
                        continue;
                    }
                    if (member.OwnAttr(OBJECT_PROJECTION_ATTR_UNION) is not null)
                        Bad($"@{OBJECT_PROJECTION_ATTR_UNION} member \"{member.Name}\" declares its own @{OBJECT_PROJECTION_ATTR_UNION}; name its members here instead.");
                    var a = mine.Select(Describe).ToList();
                    var b = member.Children().Where(c => c.Type == TYPE_FIELD).Select(Describe).ToList();
                    if (!a.SequenceEqual(b))
                        Bad($"@{OBJECT_PROJECTION_ATTR_UNION} member \"{member.Name}\" has a different shape: " +
                            $"({string.Join(", ", b)}) where this view is ({string.Join(", ", a)}). A union's members have the same fields, in order.");
                }
            }
            var grain = obj.OwnAttr(OBJECT_PROJECTION_ATTR_GRAIN);
            var ordinal = obj.OwnAttr(OBJECT_PROJECTION_ATTR_GRAIN_ORDINAL);
            if (ordinal is not null && grain is null) Bad($"@{OBJECT_PROJECTION_ATTR_GRAIN_ORDINAL} needs @{OBJECT_PROJECTION_ATTR_GRAIN}.");
            if (grain is string g)
            {
                var baseEntity = DeriveBaseEntity(obj, root, "@grain", obj.Source, new List<MetaError>());
                var field = baseEntity?.Children().FirstOrDefault(c => c.Type == TYPE_FIELD && c.Name == g);
                var isArray = field is MetaField gf && gf.ResolvedIsArray();
                var storage = field?.Attr(FIELD_ATTR_STORAGE) as string;
                if (field is null || field.SubType != FIELD_SUBTYPE_OBJECT || !isArray || (storage is not null && storage != STORAGE_JSONB)
                    || NamingRefs.RefTarget(field, FIELD_ATTR_OBJECT_REF) is null)
                    Bad($"@{OBJECT_PROJECTION_ATTR_GRAIN} \"{g}\" must name a field.object array (isArray, jsonb storage, with @objectRef) of the base entity{(baseEntity is null ? "" : $" \"{baseEntity.Name}\"")}.");
                foreach (var f in obj.Children().Where(c => c.Type == TYPE_FIELD))
                    if (f.OwnChildren().Any(c => c.Type == TYPE_ORIGIN && c.SubType == ORIGIN_SUBTYPE_AGGREGATE))
                        Bad($"\"{f.Name}\" is an origin.aggregate; a @grain view has one row per element and groups nothing.");
                if (ordinal is not null)
                {
                    var f = obj.Children().FirstOrDefault(c => c.Type == TYPE_FIELD && c.Name == ordinal as string);
                    if (f is null || (f.SubType != FIELD_SUBTYPE_INT && f.SubType != FIELD_SUBTYPE_LONG)
                        || f.OwnChildren().Any(c => c.Type == TYPE_ORIGIN) || f.SuperRef is not null)
                        Bad($"@{OBJECT_PROJECTION_ATTR_GRAIN_ORDINAL} \"{ordinal}\" must name a field.int or field.long of the projection, with no origin and no extends.");
                }
            }
        }
        return errors.AsReadOnly();
    }

    private static MetaData? OriginRelatedEntity(MetaData origin, MetaData obj, MetaData root)
    {
        if (origin.OwnAttr(ORIGIN_FIRST_ATTR_OF) is string of && of.Length > 0)
            return ValidateFromPath(of, root, obj, origin.Parent?.Name ?? "", [], "", origin.Source)?.Entity;
        if (origin.OwnAttr(ORIGIN_AGGREGATE_ATTR_VIA) is not string via) return null;
        var pkg = NamingRefs.EffectivePackage(obj);
        var segments = NamingRefs.SplitViaPath(via);
        var current = NamingRefs.ResolveObjectRef(root, segments[0], pkg);
        foreach (var hop in segments.Skip(1))
        {
            if (current is null) return null;
            var rel = current.Children().FirstOrDefault(c => (c.Type == TYPE_RELATIONSHIP || c.Type == TYPE_IDENTITY) && c.Name == hop);
            current = rel is not null
                ? NamingRefs.RefTarget(rel, rel.Type == TYPE_RELATIONSHIP ? RELATIONSHIP_ATTR_OBJECT_REF : IDENTITY_REFERENCE_ATTR_REFERENCES)
                : current is MetaObject target && root is MetaRoot r
                    ? ReverseReferenceHops.Find(target, hop, r.Objects()).FirstOrDefault()?.Holder
                    : null;
        }
        return current;
    }

    private static void CheckCorrelatedOperands(
        IReadOnlyDictionary<string, object?> filter, MetaData baseEntity, string where, ErrorSource source, List<MetaError> errors,
        bool onProjection)
    {
        foreach (var (key, clause) in filter)
        {
            if (key == FILTER_COMPOSE_AND || key == FILTER_COMPOSE_OR)
            {
                if (clause is IReadOnlyList<object?> subs)
                    foreach (var sub in subs)
                        if (sub is IReadOnlyDictionary<string, object?> subFilter)
                            CheckCorrelatedOperands(subFilter, baseEntity, where, source, errors, onProjection);
                continue;
            }
            if (clause is not IReadOnlyDictionary<string, object?> ops) continue;
            foreach (var (op, value) in ops)
            {
                var nullSafe = op == FILTER_OP_IS_DISTINCT_FROM || op == FILTER_OP_IS_NOT_DISTINCT_FROM;
                if (value is not IReadOnlyDictionary<string, object?> operand || !operand.ContainsKey(FILTER_OPERAND_FIELD))
                {
                    if (nullSafe)
                        errors.Add(new MetaError(
                            $"{where}: @filter on \"{key}\" uses \"{op}\", which compares with a base-row field: write {{ {op}: {{ {FILTER_OPERAND_FIELD}: \"<base field>\" }} }}.",
                            ErrorCode.ERR_BAD_ATTR_FILTER, Envelope: source));
                    continue;
                }
                var name = operand[FILTER_OPERAND_FIELD] as string;
                if (!CorrelatedFilterOps.Contains(op))
                    errors.Add(new MetaError(
                        $"{where}: @filter on \"{key}\" compares with a base-row field using \"{op}\"; a correlated operand takes {string.Join(", ", CorrelatedFilterOps)}.",
                        ErrorCode.ERR_BAD_ATTR_FILTER, Envelope: source));
                else if (name is null || !baseEntity.Children().Any(c => c.Type == TYPE_FIELD && c.Name == name))
                {
                    // rc.21 part B (U4): on a projection, a PATH of to-one hops from the base row.
                    string? why = null;
                    var path = name is not null && name.Contains('.') && onProjection && baseEntity is MetaObject bo
                        ? FilterPaths.Resolve(bo, name, out why) : null;
                    if (path is not null) continue;
                    errors.Add(new MetaError(
                        why is not null
                            ? $"{where}: @filter on \"{key}\" compares with the base-row path \"{name}\": {why}."
                            : name is not null && name.Contains('.') && !onProjection
                                ? $"{where}: @filter on \"{key}\" compares with the path \"{name}\"; a path operand is legal only on a projection, whose view joins it."
                                : $"{where}: @filter on \"{key}\" names base-row field \"{name}\", which \"{baseEntity.Name}\" does not declare.",
                        ErrorCode.ERR_BAD_ATTR_FILTER, Envelope: source));
                }
            }
        }
    }

    // =========================================================================
    // FR-024 B6 — derived-field providability (spec §7 population doctrine).
    //   An object.entity field carrying any origin.* is derived (read-only): it
    //   does not exist on the writable table — a read-capable (read-only-kind)
    //   source must provide it on read. → ERR_DERIVED_FIELD_NO_READ_SOURCE.
    //   Ported from loader/validation-passes.ts validateDerivedFieldProvidability.
    // =========================================================================

    public static IReadOnlyList<MetaError> ValidateDerivedFieldProvidability(MetaData root)
    {
        var errors = new List<MetaError>();
        var reached = ProjectionReachedEntityFields(root);
        foreach (var obj in root.OwnChildren()
                     .Where(c => c.Type == TYPE_OBJECT && c.SubType == OBJECT_SUBTYPE_ENTITY))
        {
            bool hasReadCapableSource = obj.Children()
                .Where(c => c.Type == TYPE_SOURCE)
                .OfType<MetaSource>()
                .Any(s => s.IsReadOnly());
            if (hasReadCapableSource) continue;
            foreach (var field in obj.OwnChildren().Where(c => c.Type == TYPE_FIELD))
            {
                var origin = field.OwnChildren().FirstOrDefault(c => c.Type == TYPE_ORIGIN);
                if (origin is null) continue;
                // A derived field a projection reaches (its @filter or a passthrough
                // @from) is lowered inline there, so it needs no read source. Only the inlinable origins.
                if ((origin.SubType == ORIGIN_SUBTYPE_FIRST || origin.SubType == ORIGIN_SUBTYPE_COMPUTED
                        || origin.SubType == ORIGIN_SUBTYPE_FUNCTION) && reached.Contains(field))
                    continue;
                errors.Add(new MetaError(
                    $"derived field \"{obj.Name}.{field.Name}\" carries an origin.* but entity \"{obj.Name}\" declares no " +
                    "read-capable source — derived fields do not exist on the writable table. Declare a read-only source " +
                    "(e.g. source.rdb @kind \"view\" @role \"replica\") to provide it, move the field to an object.projection (FR-024 §7), " +
                    "or reach it from a projection's @filter or @from (an origin.first or origin.computed is then inlined there).",
                    ErrorCode.ERR_DERIVED_FIELD_NO_READ_SOURCE,
                    Envelope: field.Source));
            }
        }
        return errors.AsReadOnly();
    }

    // =========================================================================
    // Pass 6: ValidateAttrSchema
    //   Three checks per node:
    //   1. Required attrs present (use effective Attrs())
    //   2. Declared own attrs well-typed (use own OwnAttrs())
    //   3. allowedValues membership on declared own attrs
    //   Undeclared attrs are NOT flagged (open policy).
    //
    // Ported from typescript/packages/metadata/src/attr-schema-validate.ts
    // =========================================================================

    public static AttrSchemaValidationResult ValidateAttrSchema(
        MetaData root,
        TypeRegistry registry,
        // ADR-0023 — strict load closes the open-attr policy: an own @-attr matching
        // no per-type schema and no commonAttr -> ERR_UNKNOWN_ATTR (Check 0). Defaults
        // false so lax callers keep the legacy open policy; the library loader (and
        // the conformance runner) load strict.
        bool strict = false)
    {
        var errors = new List<MetaError>();
        var reportedConflicts = new HashSet<string>(StringComparer.Ordinal);
        WalkAttrSchema(root, registry, errors, reportedConflicts, strict);
        return new AttrSchemaValidationResult(errors.AsReadOnly(), []);
    }

    // =========================================================================
    // Pass 6b: ValidateMaxOccurs
    //   Generic singleton-cardinality enforcement. Per parent, tallies own children
    //   by (type, subType); the moment a group exceeds its registered MaxOccurs the
    //   OFFENDING child is reported with ERR_TOO_MANY_OCCURRENCES (envelope = that
    //   child's source, so the cross-port jsonPath points at it).
    //
    //   MaxOccurs == 0 means unbounded (the default) — skipped. This is the generic
    //   enforcement backing the config-driven default-name rule: identity.primary
    //   (MaxOccurs == 1, DefaultName == "primary") is the first consumer.
    // =========================================================================

    public static IReadOnlyList<MetaError> ValidateMaxOccurs(MetaData root, TypeRegistry registry)
    {
        var errors = new List<MetaError>();
        WalkMaxOccurs(root, registry, errors);
        return errors;
    }

    private static void WalkMaxOccurs(MetaData node, TypeRegistry registry, List<MetaError> errors)
    {
        var counts = new Dictionary<string, int>(StringComparer.Ordinal);
        foreach (var child in node.OwnChildren())
        {
            TypeDefinition? def = registry.Find(child.Type, child.SubType);
            if (def is null || def.MaxOccurs < 1) continue; // 0 = unbounded
            string key = $"{child.Type}.{child.SubType}";
            counts.TryGetValue(key, out int seen);
            seen++;
            counts[key] = seen;
            if (seen > def.MaxOccurs)
            {
                string head = node.Name != "" ? $"'{node.Name}' " : "";
                errors.Add(new MetaError(
                    $"{head}declares more than {def.MaxOccurs} {key} " +
                    $"child{(def.MaxOccurs == 1 ? "" : "ren")}; at most {def.MaxOccurs} is allowed",
                    ErrorCode.ERR_TOO_MANY_OCCURRENCES,
                    Envelope: child.Source));
            }
        }
        CheckChildRuleMax(node, registry, errors);
        foreach (var child in node.OwnChildren())
        {
            WalkMaxOccurs(child, registry, errors);
        }
    }

    // A child rule's Max (an app has at most one build.*, of any kind) bounds the
    // parent's EFFECTIVE children, so a child inherited through extends counts:
    // inherited children are taken first, and each declared child past the bound
    // is reported.
    private static void CheckChildRuleMax(MetaData node, TypeRegistry registry, List<MetaError> errors)
    {
        TypeDefinition? def = registry.Find(node.Type, node.SubType);
        if (def is null) return;
        foreach (ChildRule rule in def.ChildRules)
        {
            if (rule.Max is not int max || rule.ChildType == MetaObjects.Shared.BaseTypes.TYPE_ATTR) continue;
            // ADR-0039: resolving, so a child inherited through extends counts against the bound.
            var matching = node.Children()
                .Where(c => ChildRuleHelper.ChildRuleMatches(rule, c.Type, c.SubType, c.Name))
                .ToList();
            if (matching.Count <= max) continue;
            // ADR-0039: own — the declared children are the ones this node can be blamed for.
            var own = new HashSet<MetaData>(node.OwnChildren(), ReferenceEqualityComparer.Instance);
            var ordered = matching.Where(c => !own.Contains(c)).Concat(matching.Where(own.Contains)).ToList();
            string owner = node.Name != "" ? $" '{node.Name}'" : "";
            foreach (MetaData extra in ordered.Skip(max))
            {
                if (!own.Contains(extra)) continue;
                errors.Add(new MetaError(
                    $"{extra.Type}.{extra.SubType} '{extra.Name}' is one too many under " +
                    $"{node.Type}.{node.SubType}{owner}: at most {max} {rule.ChildType}.{rule.ChildSubType} is allowed",
                    ErrorCode.ERR_TOO_MANY_OCCURRENCES,
                    Envelope: extra.Source));
            }
        }
    }

    // =========================================================================
    // Pass 7: ValidateDataGridFilterValues
    //   - @filter over a non-@filterable field → ERR_BAD_ATTR_FILTER
    //   - @filter uses a disallowed op for the field subtype → ERR_BAD_ATTR_FILTER
    //
    // Runs after extends: resolution (so inherited @filterable fields are visible)
    // and after parse-time desugaring (every clause is canonical { op: value }).
    //
    // Ported from typescript/packages/metadata/src/loader/validation-passes.ts
    // validateDataGridFilterValues + checkFilterClauses.
    // =========================================================================

    public static IReadOnlyList<MetaError> ValidateDataGridFilterValues(MetaData root)
    {
        var errors = new List<MetaError>();

        foreach (var obj in root.OwnChildren()
                     .Where(c => c.Type == TYPE_OBJECT))
        {
            // Use Children() (effective) so inherited @filterable fields are visible.
            var effective = obj.Children();

            // Build allowlist: field name → allowed ops for its subtype.
            var allow = new Dictionary<string, string[]>(StringComparer.Ordinal);
            foreach (var f in effective.Where(c => c.Type == TYPE_FIELD))
            {
                // ADR-0039: resolving — a concrete field may inherit @filterable via extends (TS validation-passes.ts:1252).
                if (f.Attr(FIELD_ATTR_FILTERABLE) is true)
                {
                    // OpsForField, not OpsForSubType — an int-backed field.enum
                    // (@intValueMap) stores as an integer, so `like` is not in its band.
                    allow[f.Name] = OpsForField(f);
                }
            }

            foreach (var layout in effective.Where(
                c => c.Type == TYPE_LAYOUT &&
                     c.SubType == LAYOUT_SUBTYPE_DATA_GRID))
            {
                // ADR-0039: resolving — a layout may inherit @filter via extends (TS validation-passes.ts:1260).
                var filter = layout.Attr(LAYOUT_DATA_GRID_ATTR_FILTER);
                // Type errors (e.g. legacy string form) are reported by ValidateAttrSchema.
                if (filter is not IReadOnlyDictionary<string, object?> filterObj) continue;
                CheckFilterClauses(filterObj, allow, obj.Name, layout.Name, errors, layout.Source);
            }
        }

        return errors.AsReadOnly();
    }

    private static void CheckFilterClauses(
        IReadOnlyDictionary<string, object?> filter,
        Dictionary<string, string[]> allow,
        string entityName,
        string layoutName,
        List<MetaError> errors,
        ErrorSource layoutSource)
    {
        foreach (var (key, clause) in filter)
        {
            if (key == FILTER_COMPOSE_OR || key == FILTER_COMPOSE_AND)
            {
                if (clause is IReadOnlyList<object?> subList)
                {
                    foreach (var sub in subList)
                    {
                        if (sub is IReadOnlyDictionary<string, object?> subFilter)
                            CheckFilterClauses(subFilter, allow, entityName, layoutName, errors, layoutSource);
                    }
                }
                continue;
            }

            if (!allow.TryGetValue(key, out var allowedOps))
            {
                errors.Add(new MetaError(
                    $"dataGrid layout \"{layoutName}\" on entity \"{entityName}\" has @filter over " +
                    $"non-filterable field \"{key}\". Filterable fields: " +
                    $"{(allow.Count > 0 ? string.Join(", ", allow.Keys) : "(none)")}",
                    ErrorCode.ERR_BAD_ATTR_FILTER,
                    Envelope: layoutSource));
                continue;
            }

            // After parse-time desugaring, every non-composition field clause is
            // canonical { op: value }. The object guard below is defensive.
            if (clause is IReadOnlyDictionary<string, object?> clauseObj)
            {
                foreach (var op in clauseObj.Keys)
                {
                    if (!allowedOps.Contains(op))
                    {
                        errors.Add(new MetaError(
                            $"dataGrid layout \"{layoutName}\" on entity \"{entityName}\" @filter uses disallowed " +
                            $"op \"{key}.{op}\". Allowed ops for \"{key}\": {string.Join(", ", allowedOps)}",
                            ErrorCode.ERR_BAD_ATTR_FILTER,
                            Envelope: layoutSource));
                    }
                }
            }
        }
    }

    // =========================================================================
    // Pass 7b: ValidateProjectionFilter (#207)
    //   A view-level @filter on object.projection may only reference the
    //   projection's OWN declared, addressable fields. Two cross-port-gated
    //   checks, each fail-closed with ERR_BAD_ATTR_FILTER:
    //     - dangling ref — a field-ref naming no OWN declared field;
    //     - aggregate-derived ref — a field-ref naming an OWN field whose origin
    //       child is aggregate-derived (origin subType OTHER than
    //       passthrough/computed; a plain field with no origin is addressable).
    //   A view WHERE runs before aggregation, so it cannot filter an aggregate.
    //
    // Operator-band + malformed-compose-shape checks are TS-reference-only
    // hardening, NOT gated cross-port — intentionally omitted here (the
    // compose recursion skips non-array/non-object shapes silently).
    //
    // Effective, not own: the @filter is every level of the extends chain
    // ANDed (ProjectionFilters.Effective), and the fields are the projection's resolved
    // ones; each field's origin.* is read own (it never inherits, ADR-0029 / ADR-0039).
    //
    // Ported from typescript/packages/metadata/src/loader/validation-passes.ts
    // validateProjectionFilter + checkProjectionFilterRefs.
    // =========================================================================

    public static IReadOnlyList<MetaError> ValidateProjectionFilter(MetaData root)
    {
        var errors = new List<MetaError>();

        foreach (var obj in root.OwnChildren()
                     .Where(c => c.Type == TYPE_OBJECT && c.SubType == OBJECT_SUBTYPE_PROJECTION))
        {
            // The EFFECTIVE @filter — every level of an extends chain, supers first, ANDed —
            // is what the view applies, so it is what is checked.
            // Non-object shapes are rejected by the attr-schema check (FilterAttr).
            if (ProjectionFilters.Effective(obj)
                is not IReadOnlyDictionary<string, object?> filter)
            {
                continue;
            }

            // Classify the projection's EFFECTIVE fields (the declared set IS the exposure —
            // FR-024 / ADR-0028): a field is aggregate-derived when it carries an OWN
            // origin child whose subType is OTHER than passthrough/computed. ADR-0039:
            // resolving — a field inherited from a super projection is a column of this view
            // and carries its own origin child, read own below.
            var declared = new HashSet<string>(StringComparer.Ordinal);
            var aggregateDerived = new HashSet<string>(StringComparer.Ordinal);
            foreach (var f in obj.Children().Where(c => c.Type == TYPE_FIELD))
            {
                declared.Add(f.Name);
                var origin = f.OwnChildren().FirstOrDefault(c => c.Type == TYPE_ORIGIN);
                if (origin is not null &&
                    origin.SubType != ORIGIN_SUBTYPE_PASSTHROUGH &&
                    (origin.SubType != ORIGIN_SUBTYPE_COMPUTED || ComputedReadsAggregate(f, obj, new HashSet<string>(StringComparer.Ordinal))))
                {
                    aggregateDerived.Add(f.Name);
                }
            }

            // A field of the BASE entity the view does not output is filterable too (a WHERE
            // reads the base row); a projection field of the same name wins.
            if (DeriveBaseEntity(obj, root, "@filter", obj.Source, []) is { } baseEntity && !ReferenceEquals(baseEntity, obj))
            {
                foreach (var f in baseEntity.Children().Where(c => c.Type == TYPE_FIELD))
                {
                    if (!declared.Add(f.Name)) continue;
                    if (EntityFieldAggregates(f)) aggregateDerived.Add(f.Name);
                }
                // A key that is a PATH of to-one hops from the base,
                // then a field of the entity reached (`caseId.status`). Not output; the view joins it.
                if (baseEntity is MetaObject baseObject)
                {
                    foreach (var key in FilterKeys(filter))
                    {
                        if (declared.Contains(key)) continue;
                        var path = FilterPaths.Resolve(baseObject, key, out var why);
                        if (path is null && why is null) continue;
                        declared.Add(key);
                        if (path is null)
                        {
                            errors.Add(new MetaError(
                                $"projection \"{obj.Name}\" @filter path \"{key}\" does not resolve: {why}.",
                                ErrorCode.ERR_BAD_ATTR_FILTER, Envelope: obj.Source));
                            continue;
                        }
                        if (EntityFieldAggregates(path.Field)) aggregateDerived.Add(key);
                    }
                }
            }

            CheckProjectionFilterRefs(filter, declared, aggregateDerived, obj.Name, obj.Source, errors);
        }

        return errors.AsReadOnly();
    }

    /// <summary>
    /// An entity field a projection @filter reaches (on the base, or through a path) cannot be filtered
    /// when it is an aggregate (a WHERE runs before grouping); its column, an origin.computed or an
    /// origin.first (a correlated scalar subquery) can (entity-derived). origin.* never inherits.
    /// </summary>
    /// <summary>
    /// rc.21 part B (U13): whether an origin.computed reads an origin.aggregate of its projection,
    /// directly or through another computed — a value of the grouped row a WHERE cannot hold.
    /// </summary>
    private static bool ComputedReadsAggregate(MetaData f, MetaData obj, HashSet<string> seen)
    {
        if (!seen.Add(f.Name)) return false;
        // ADR-0039: own — origin.* never inherits (ADR-0029).
        var origin = f.OwnChildren().FirstOrDefault(c => c.Type == TYPE_ORIGIN);
        if (origin?.SubType != ORIGIN_SUBTYPE_COMPUTED) return false;
        foreach (var name in ExpressionGrammar.FieldRefs(origin.OwnAttr(ORIGIN_COMPUTED_ATTR_EXPR)))
        {
            if (name == f.Name) continue;
            var other = obj.Children().FirstOrDefault(c => c.Type == TYPE_FIELD && c.Name == name);
            if (other is null) continue;
            if (EntityFieldAggregates(other) || ComputedReadsAggregate(other, obj, seen)) return true;
        }
        return false;
    }

    private static bool EntityFieldAggregates(MetaData f) =>
        f.OwnChildren().FirstOrDefault(c => c.Type == TYPE_ORIGIN) is { SubType: ORIGIN_SUBTYPE_AGGREGATE };

    /// <summary>Every field key of a filter, through and/or.</summary>
    private static IEnumerable<string> FilterKeys(IReadOnlyDictionary<string, object?> filter)
    {
        foreach (var (key, clause) in filter)
        {
            if (key == FILTER_COMPOSE_OR || key == FILTER_COMPOSE_AND)
            {
                if (clause is IReadOnlyList<object?> subs)
                    foreach (var sub in subs)
                        if (sub is IReadOnlyDictionary<string, object?> subFilter)
                            foreach (var k in FilterKeys(subFilter)) yield return k;
                continue;
            }
            yield return key;
        }
    }

    private static void CheckProjectionFilterRefs(
        IReadOnlyDictionary<string, object?> filter,
        HashSet<string> declared,
        HashSet<string> aggregateDerived,
        string projectionName,
        ErrorSource source,
        List<MetaError> errors)
    {
        foreach (var (key, clause) in filter)
        {
            if (key == FILTER_COMPOSE_OR || key == FILTER_COMPOSE_AND)
            {
                // Compose key → recurse into each sub-clause object. A non-array /
                // non-object element is skipped silently (shape checks are TS-only).
                if (clause is IReadOnlyList<object?> subList)
                {
                    foreach (var sub in subList)
                    {
                        if (sub is IReadOnlyDictionary<string, object?> subFilter)
                        {
                            CheckProjectionFilterRefs(
                                subFilter, declared, aggregateDerived, projectionName, source, errors);
                        }
                    }
                }
                continue;
            }

            if (!declared.Contains(key))
            {
                errors.Add(new MetaError(
                    $"projection \"{projectionName}\" @filter references \"{key}\", which is not a declared " +
                    "field of the projection or of its base entity. A view-level @filter may only reference those fields.",
                    ErrorCode.ERR_BAD_ATTR_FILTER,
                    Envelope: source));
                continue;
            }

            if (aggregateDerived.Contains(key))
            {
                errors.Add(new MetaError(
                    $"projection \"{projectionName}\" @filter references \"{key}\", an aggregate-derived field. " +
                    "A view-level WHERE runs before aggregation, so it cannot filter on an aggregate. Filter on " +
                    "a passthrough or computed field instead.",
                    ErrorCode.ERR_BAD_ATTR_FILTER,
                    Envelope: source));
            }
        }
    }

    private static void WalkAttrSchema(
        MetaData node,
        TypeRegistry registry,
        List<MetaError> errors,
        HashSet<string> reportedConflicts,
        bool strict)
    {
        ValidateAttrSchemaNode(node, registry, errors, reportedConflicts, strict);
        foreach (var child in node.OwnChildren())
        {
            WalkAttrSchema(child, registry, errors, reportedConflicts, strict);
        }
    }

    private static string NodeLabel(MetaData node)
    {
        string head = $"{node.Type}.{node.SubType}";
        return node.Name != "" ? $"{head} '{node.Name}'" : head;
    }

    private static string ViewUnderGroupMessage(MetaData child, MetaData group)
    {
        MetaData? owner = group.Parent;
        string onObject = owner is not null && owner.Name != "" ? $" on object '{owner.Name}'" : "";
        return $"Child {NodeLabel(child)} is not allowed under {NodeLabel(group)}{onObject} — " +
            "declare the view under its field and name it in @views";
    }

    private static void ValidateAttrSchemaNode(
        MetaData node,
        TypeRegistry registry,
        List<MetaError> errors,
        HashSet<string> reportedConflicts,
        bool strict)
    {
        var perType = registry.AttrsOf(node.Type, node.SubType);
        var common  = registry.GetCommonAttrs();

        // Build the effective schema (per-type wins on name collision, common fills
        // the rest) and surface common-vs-per-type collisions in the same pass —
        // a name in both lists means a provider tried to overload a declared attr.
        var byName = new Dictionary<string, AttrSchema>(perType.Count + common.Count, StringComparer.Ordinal);
        foreach (var spec in perType) byName[spec.Name] = spec;

        var typeKey = $"{node.Type}.{node.SubType}";
        foreach (var ca in common)
        {
            if (byName.ContainsKey(ca.Name))
            {
                if (reportedConflicts.Add(typeKey))
                {
                    errors.Add(new MetaError(
                        $"Common attr '{ca.Name}' conflicts with per-type attr on {typeKey}",
                        ErrorCode.ERR_PROVIDER_ATTR_CONFLICT,
                        Envelope: node.Source));
                }
                continue; // per-type wins
            }
            byName[ca.Name] = ca;
        }

        // --- Check 0 (ADR-0023): strict-load undeclared-attr rejection ---
        //
        // Runs BEFORE the byName.Count early-return: a node type with no per-type
        // schema and no common attrs (byName empty) must still reject an authored
        // @-attr under strict. Own-attrs only — an inherited/overlaid declared attr
        // was validated on its declaring node and never appears in OwnAttrs().
        // An own attr matching neither a per-type schema entry nor a commonAttr is
        // a made-up attribute -> ERR_UNKNOWN_ATTR (closing the open policy). In lax
        // mode this stays a no-op (legacy open-attr behavior).
        if (strict)
        {
            // attr.properties is a first-class, registered, canonical attr subtype
            // whose designed purpose is an arbitrary-named structural property bag
            // (its NAME is intentionally not declared by any per-type schema). It is
            // sanctioned vocabulary, not a made-up attribute, so strict-attr exempts a
            // materialized properties-attr from ERR_UNKNOWN_ATTR. (A typo'd plain @-attr
            // still fails — only the `properties` subtype is exempt.) An own attr is
            // dual-stored (a structural MetaAttr child + a SetAttr map entry), so the
            // child's subType is the SSOT for the exemption. Mirrors the TS reference
            // (attr-schema-validate.ts: `if (inst.subType === ATTR_SUBTYPE_PROPERTIES)`).
            var propertyBagNames = node
                .OwnChildrenOfSubType(TYPE_ATTR, ATTR_SUBTYPE_PROPERTIES)
                .Select(c => c.Name)
                .ToHashSet(StringComparer.Ordinal);

            foreach (var (attrName, _) in node.OwnAttrs())
            {
                // The reserved structural key `value` is dual-stored on an attr
                // node's _attrs map (parseAttrChild: SetAttr(RESERVED_KEY_VALUE, …)).
                // It is the node's intrinsic value, never an authored @-attr, so it
                // must not be mistaken for a made-up attribute. (In the TS reference
                // an attr node's `value` is not a MetaAttr instance, so it never
                // appears in ownMetaAttrs() — skipping it here gives identical walk
                // behavior on this C#-port dual-storage representation.)
                if (attrName == RESERVED_KEY_VALUE) continue;
                if (propertyBagNames.Contains(attrName)) continue;
                if (!byName.ContainsKey(attrName))
                {
                    errors.Add(new MetaError(
                        $"Unknown attribute '@{attrName}' on {NodeLabel(node)} — " +
                        $"not declared by any registered provider for {typeKey}",
                        ErrorCode.ERR_UNKNOWN_ATTR,
                        Envelope: node.Source));
                }
            }
        }

        // --- Check 0b (FR-033): strict-load structural-child placement ---
        //
        // The structural analogue of Check 0. A STRUCTURAL child (field / identity /
        // source / validator / … — NOT an attr; attrs go through Check 0's
        // ERR_UNKNOWN_ATTR path) must be admitted by the parent's registered
        // childRules under the same wildcard match semantics used everywhere
        // (ChildRuleHelper.ChildRuleMatches — childType / childSubType / childName
        // may be "*"). A child the rules do not admit -> ERR_CHILD_NOT_ALLOWED (the
        // structural analogue of Check 0's ERR_UNKNOWN_ATTR). Strict-load only; lax
        // keeps the legacy open policy. An UNREGISTERED parent cannot be judged here
        // (ERR_UNKNOWN_TYPE / ERR_UNKNOWN_SUBTYPE is reported elsewhere) -> skip so we
        // never double-report. Note: on this C# port attrs are dual-stored as
        // attr.* MetaData children, so OwnChildren() includes them — they are
        // filtered out (Type == TYPE_ATTR) so they stay on the ERR_UNKNOWN_ATTR path.
        // Mirrors the TS reference Check 0b in attr-schema-validate.ts + Python's
        // Check 0b in validation_passes.py. A `view.*` child directly under
        // `group.views` is always refused (both strict and default/lax loads) with
        // fix guidance naming the view, group and object.
        var parentDef = registry.Find(node.Type, node.SubType);
        if (parentDef is not null)
        {
            var rules = parentDef.ChildRules;
            foreach (var child in node.OwnChildren())
            {
                if (child.Type == TYPE_ATTR) continue; // attrs -> Check 0
                bool isViewUnderViewsGroup =
                    node.Type == TYPE_GROUP &&
                    node.SubType == ScreensConstants.GROUP_SUBTYPE_VIEWS &&
                    child.Type == TYPE_VIEW;
                if (!strict && !isViewUnderViewsGroup) continue;
                bool admitted = rules.Any(r =>
                    ChildRuleHelper.ChildRuleMatches(r, child.Type, child.SubType, child.Name));
                if (!admitted)
                {
                    string message = isViewUnderViewsGroup
                        ? ViewUnderGroupMessage(child, node)
                        : $"Child {NodeLabel(child)} is not allowed under {NodeLabel(node)} — " +
                          $"no registered child rule for {typeKey} admits " +
                          $"(type='{child.Type}', subType='{child.SubType}', name='{child.Name}')";
                    errors.Add(new MetaError(
                        message,
                        ErrorCode.ERR_CHILD_NOT_ALLOWED,
                        Envelope: node.Source));
                }
            }
        }

        if (byName.Count == 0) return;

        // --- Check 1: required attrs present ---
        // Use Attrs() (effective = own + inherited) so a node that legitimately
        // inherits a required attr from its super is not flagged as missing it.
        // #236: an ABSTRACT node is a template, not instantiated — it may omit a required
        // attr for concrete subtypes / `extends` to supply. Enforcement stays at the
        // concrete level (a concrete's resolving Attrs() must satisfy it). ADR-0039.
        if (!node.IsAbstract)
        {
            var effective = node.Attrs();
            foreach (var spec in byName.Values)
            {
                if (spec.Required && !effective.ContainsKey(spec.Name))
                {
                    errors.Add(new MetaError(
                        $"{NodeLabel(node)} is missing required attribute '@{spec.Name}'",
                        ErrorCode.ERR_MISSING_REQUIRED_ATTR,
                        Envelope: node.Source));
                }
            }
        }

        // --- Checks 2 + 3: declared own attrs are well-typed + in range ---
        foreach (var (attrName, value) in node.OwnAttrs())
        {
            if (!byName.TryGetValue(attrName, out var spec)) continue; // open policy

            // Check 2: value runtime type matches the declared valueType.
            // When valueType is absent (declared-but-untyped, e.g. @default), skip type check.
            // An array-valued attr (the `string` + IsArray model that replaced the
            // `stringarray` subtype) is validated as a string array.
            string? effectiveValueType = spec.ValueType is not null
                && (spec.IsArray || spec.ValueType == ATTR_SUBTYPE_STRINGARRAY)
                ? ATTR_SUBTYPE_STRINGARRAY
                : spec.ValueType;
            if (effectiveValueType is not null && !ValueMatchesType(value, effectiveValueType))
            {
                errors.Add(new MetaError(
                    $"{NodeLabel(node)} attribute '@{attrName}' must be of type " +
                    $"'{effectiveValueType}' but got {RuntimeTypeName(value)}" +
                    (effectiveValueType is ATTR_SUBTYPE_INT or ATTR_SUBTYPE_LONG && value is double or float
                        ? "; this attribute is integral, so write an integer (for a validator @min/@max, use an integer bound)"
                        : ""),
                    ErrorCode.ERR_BAD_ATTR_VALUE,
                    Envelope: node.Source));
                // Skip allowedValues check when type is already wrong.
                continue;
            }
            // @renamedFrom has its own check, which says how to write several old names (ADR-0076).
            if (effectiveValueType == ATTR_SUBTYPE_PROPERTIES
                && attrName != RenamesConstants.ATTR_RENAMED_FROM
                && value is IReadOnlyDictionary<string, object?> propsMap)
            {
                bool hasNonScalarEntry = false;
                foreach (var (key, entry) in propsMap)
                {
                    string? kind = entry switch
                    {
                        null => "empty (null)",
                        IReadOnlyList<object?> or IReadOnlyList<string> => "a list",
                        IReadOnlyDictionary<string, object?> => "an object",
                        _ => null,
                    };
                    if (kind is not null)
                    {
                        errors.Add(new MetaError(
                            $"{NodeLabel(node)} attribute '@{attrName}' key '{key}' cannot be {kind}; {PropertiesScalarHint}",
                            ErrorCode.ERR_BAD_ATTR_VALUE,
                            Envelope: node.Source));
                        hasNonScalarEntry = true;
                    }
                }
                if (hasNonScalarEntry) continue;
            }

            // Check 3: allowedValues membership.
            //
            // For an isArray attr the value is an array, so each ELEMENT must be
            // a member (not the array as a whole); a scalar attr checks the value
            // directly. Mirrors the TS Check-3 per-element logic in attr-schema-validate.ts.
            //
            // @dbColumnType is exempt here: it carries `allowedValues` ONLY so the
            // value-set surfaces in the registry manifest (ADR-0036 Wave 1), but its
            // real constraint — both an unrecognized value AND the (subtype × value)
            // pairing — is enforced by ValidateDbColumnType, which emits the single
            // ERR_BAD_ATTR_VALUE. Running the flat membership check too would
            // double-report. Mirrors the TS Check-3 exemption.
            if (attrName != FIELD_ATTR_DB_COLUMN_TYPE
                && spec.AllowedValues is { Count: > 0 } allowed)
            {
                // Collect offending values — for arrays, check each element; for scalars, check directly.
                List<object?> offenders;
                if (value is IReadOnlyList<string> strList)
                {
                    offenders = strList.Cast<object?>()
                        .Where(v => !allowed.Any(av => Equals(av, v)))
                        .ToList();
                }
                else if (value is IReadOnlyList<object?> objList)
                {
                    offenders = objList
                        .Where(v => !allowed.Any(av => Equals(av, v)))
                        .ToList();
                }
                else
                {
                    offenders = allowed.Any(av => Equals(av, value)) ? [] : [value];
                }

                foreach (var bad in offenders)
                {
                    errors.Add(new MetaError(
                        $"{NodeLabel(node)} attribute '@{attrName}' has value " +
                        $"'{bad}' which is not one of the allowed values: " +
                        $"{string.Join(", ", allowed.Select(v => v?.ToString() ?? "null"))}",
                        ErrorCode.ERR_BAD_ATTR_VALUE,
                        Envelope: node.Source));
                }
            }
        }
    }

    // ---------------------------------------------------------------------------
    // Cross-field validators (comparison / requiredWhen / presentIff / atLeastOne / exactlyOne),
    // which the database enforces as CHECKs (ERR_BAD_ATTR_VALUE): exactlyOne @fields names two or
    // more fields (one is just a required field); every field a @condition names is a field of the owning entity;
    // a requiredWhen / presentIff @equals gating a field.duration is an ISO-8601 duration;
    // and the @condition can become a CHECK guard (ConditionProblem). Read RESOLVING
    // (ADR-0039). Mirrors TS validateCrossFieldValidators.
    // ---------------------------------------------------------------------------
    private static readonly HashSet<string> CrossFieldValidatorSubtypes = new(StringComparer.Ordinal)
    {
        VALIDATOR_SUBTYPE_COMPARISON, VALIDATOR_SUBTYPE_REQUIRED_WHEN,
        VALIDATOR_SUBTYPE_PRESENT_IFF, VALIDATOR_SUBTYPE_AT_LEAST_ONE, VALIDATOR_SUBTYPE_EXACTLY_ONE,
    };

    /// <param name="strict">A strict load already refuses an atLeastOne @max as an unregistered attr
    /// while parsing, so the check here runs only on the default load, keeping one error per node.</param>
    public static IReadOnlyList<MetaError> ValidateCrossFieldValidators(MetaData root, bool strict = false)
    {
        var errors = new List<MetaError>();
        foreach (var obj in root.Children().OfType<MetaObject>())
        {
            foreach (var v in obj.OwnChildren().Where(c => c.Type == TYPE_VALIDATOR && CrossFieldValidatorSubtypes.Contains(c.SubType)))
            {
                // validator.atLeastOne takes no @max: "exactly one of these fields" is
                // validator.exactlyOne. A strict load already refuses the unregistered attr; this
                // refuses it under the default load too, where it would be kept and ignored.
                // (A strict load has already reported it while parsing.)
                // ADR-0039: own — checked on the validator that declares it.
                if (!strict && v.SubType == VALIDATOR_SUBTYPE_AT_LEAST_ONE && v.OwnAttr(VALIDATOR_ATTR_MAX) is not null)
                {
                    errors.Add(new MetaError(
                        $"validator.atLeastOne \"{obj.Name}.{v.Name}\" carries @max, which atLeastOne does not take. " +
                        "For \"exactly one of these fields\", declare validator.exactlyOne instead; for \"at least one\", remove @max.",
                        ErrorCode.ERR_UNKNOWN_ATTR,
                        Envelope: v.Source));
                    continue;
                }
                if (v.SubType == VALIDATOR_SUBTYPE_EXACTLY_ONE)
                {
                    var fields = v.Attr(VALIDATOR_ATTR_FIELDS) switch
                    {
                        string s => 1,
                        IReadOnlyList<string> ss => ss.Count,
                        IReadOnlyList<object?> os => os.Count,
                        _ => 0,
                    };
                    if (fields < 2)
                    {
                        errors.Add(new MetaError(
                            $"validator.exactlyOne \"{obj.Name}.{v.Name}\" @fields names {fields} field{(fields == 1 ? "" : "s")}; " +
                            "it needs two or more. For one field, make that field required.",
                            ErrorCode.ERR_BAD_ATTR_VALUE,
                            Envelope: v.Source));
                        continue;
                    }
                }
                if (v.SubType == VALIDATOR_SUBTYPE_REQUIRED_WHEN || v.SubType == VALIDATOR_SUBTYPE_PRESENT_IFF)
                {
                    var whenName = v.Attr(VALIDATOR_ATTR_WHEN) as string;
                    var when = obj.Fields().FirstOrDefault(f => f.Name == whenName);
                    var equals = v.Attr(VALIDATOR_ATTR_EQUALS);
                    if (when?.SubType == FIELD_SUBTYPE_DURATION && !(equals is string e && DurationLiteral.IsMatch(e)))
                    {
                        errors.Add(new MetaError(
                            $"validator.{v.SubType} \"{obj.Name}.{v.Name}\" @equals {JsonStringify(equals)} gates field.duration " +
                            $"\"{when.Name}\"; it needs {DurationLiteralForm}.",
                            ErrorCode.ERR_BAD_ATTR_VALUE,
                            Envelope: v.Source));
                        continue;
                    }
                }
                var condition = v.Attr(VALIDATOR_ATTR_CONDITION);
                if (condition is null) continue;
                var message = ConditionMessage(condition, obj, $"validator.{v.SubType} \"{obj.Name}.{v.Name}\" @condition");
                if (message is not null)
                {
                    errors.Add(new MetaError(message, ErrorCode.ERR_BAD_ATTR_VALUE, Envelope: v.Source));
                }
            }
        }
        return errors;
    }

    /// <summary>
    /// Why a <c>@condition</c> (the attr.expression grammar) over <paramref name="obj"/>'s own fields is
    /// refused, or null when it is legal. <paramref name="label"/> opens the message. One rule for a
    /// cross-field validator's condition and a transition's guard (ADR-0066): every named field is a
    /// field of <paramref name="obj"/>, and the expression passes <see cref="ConditionProblem"/>.
    /// Mirrors TS conditionMessage.
    /// </summary>
    public static string? ConditionMessage(object condition, MetaObject obj, string label)
    {
        var fieldNames = obj.Fields().Select(f => f.Name).ToHashSet(StringComparer.Ordinal);
        var unknown = MetaObjects.Core.Attr.ExpressionGrammar.FieldRefs(condition)
            .Distinct(StringComparer.Ordinal).Where(f => !fieldNames.Contains(f))
            .OrderBy(f => f, StringComparer.Ordinal).ToList();
        if (unknown.Count > 0)
        {
            return $"{label} names {string.Join(", ", unknown.Select(f => $"\"{f}\""))}, " +
                   $"which {(unknown.Count == 1 ? "is not a field" : "are not fields")} of \"{obj.Name}\".";
        }
        return ConditionProblem(condition, obj) is { } problem ? $"{label} {problem}" : null;
    }

    /// <summary>The accepted ISO-8601 duration form, the same pattern as TS DURATION_PATTERN.</summary>
    private static readonly Regex DurationLiteral =
        new(@"^[-+]?P(?!\z)([0-9]+W)?([0-9]+D)?(T(?=[0-9])([0-9]+H)?([0-9]+M)?([0-9]+(\.[0-9]+)?S)?)?\z", RegexOptions.CultureInvariant);

    /// <summary>What a literal compared with a field.duration must be.</summary>
    private const string DurationLiteralForm = "an ISO-8601 duration (such as PT1H30M; no years or months)";

    /// <summary>Field subtypes whose values a condition compares with a number literal.</summary>
    private static readonly HashSet<string> ConditionNumberSubtypes = new(StringComparer.Ordinal)
    {
        FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT,
        FIELD_SUBTYPE_DECIMAL, FIELD_SUBTYPE_CURRENCY,
    };

    /// <summary>
    /// Why a cross-field validator's <c>@condition</c> cannot become a CHECK guard, or null when
    /// it can. Its names are already known to be fields. The rule, the same in every port:
    /// it types cleanly (the origin.computed inference) and its root is boolean, since a CHECK
    /// negates it; a literal compared with a field is of that field's kind (a boolean for
    /// field.boolean, a number for a numeric field, a string otherwise) and, for field.enum, one
    /// of its @values, for field.duration, an ISO-8601 duration; and no comparison has a null literal (<c>x = NULL</c> is never true, so
    /// use isNull / isNotNull). Mirrors TS conditionProblem.
    /// </summary>
    private static string? ConditionProblem(object condition, MetaObject obj)
    {
        var unrenderable = MetaObjects.Core.Attr.ExpressionGrammar.Nodes(condition)
            .FirstOrDefault(n => n.ContainsKey(ExpressionGrammar.EXPR_CASE) || n.ContainsKey(ExpressionGrammar.EXPR_NOW));
        if (unrenderable is not null)
        {
            var kind = unrenderable.ContainsKey(ExpressionGrammar.EXPR_CASE) ? ExpressionGrammar.EXPR_CASE : ExpressionGrammar.EXPR_NOW;
            return $"is not a valid expression: a condition takes no '{kind}' node, since a CHECK can hold neither a CASE nor the current time.";
        }
        // A CHECK holds only the subset every port's CHECK emitter renders.
        if (MetaObjects.Core.Attr.ExpressionGrammar.ExprViewOnlyNode(condition) is { } viewOnly)
            return $"uses {viewOnly}, which a CHECK condition cannot hold: it takes fields, literals, comparisons, null tests, and / or / not, and coalesce.";
        var fields = new Dictionary<string, MetaField>(StringComparer.Ordinal);
        foreach (var f in obj.Fields()) fields.TryAdd(f.Name, f);
        var inferred = MetaObjects.Core.Attr.ExpressionGrammar.InferExprType(
            condition, name => fields.TryGetValue(name, out var f) ? f.SubType : null);
        if (inferred.Errors.Count > 0) return $"is not a valid expression: {string.Join("; ", inferred.Errors)}.";
        if (inferred.Type != FIELD_SUBTYPE_BOOLEAN)
        {
            return $"must be a boolean expression (a comparison, a null test, or and / or / not of them), not a field.{inferred.Type ?? "undefined"}.";
        }
        foreach (var n in ExpressionGrammar.Nodes(condition))
        {
            if (n.TryGetValue("left", out var left) && left is not null && n.TryGetValue("right", out var right) && right is not null
                && new[] { left, right }.Any(side => side is IReadOnlyDictionary<string, object?> lit && lit.TryGetValue("value", out var v) && v is null))
            {
                return "compares with null, which is never true: use isNull or isNotNull.";
            }
        }
        return LiteralComparisonProblem(condition, name => fields.TryGetValue(name, out var f) ? f : null);
    }

    /// <summary>
    /// The first literal in <paramref name="expr"/> that cannot equal the field it is compared
    /// with, or null. A literal is compared with a field by a comparison (either side) or as a
    /// simple case's <c>when</c> against a <c>{field}</c> operand. The rule, the same in every port
    /// and shared by a validator's @condition and an origin.computed @expr: the literal is of the
    /// field's kind (a boolean for field.boolean, a number for a numeric field, a string otherwise),
    /// one of its @values for field.enum, and an ISO-8601 duration for field.duration. A null
    /// literal, and a literal facing anything but a field ref, are not checked here. Mirrors TS
    /// literalComparisonProblem.
    /// </summary>
    internal static string? LiteralComparisonProblem(object? expr, Func<string, MetaField?> fieldOf)
    {
        string? Check(object? a, object? b)
        {
            if (a is not IReadOnlyDictionary<string, object?> lit || !lit.TryGetValue("value", out var value) || value is null) return null;
            if (b is not IReadOnlyDictionary<string, object?> refNode
                || !refNode.TryGetValue("field", out var refName) || refName is not string name
                || fieldOf(name) is not { } field)
            {
                return null;
            }
            var kind = field.SubType == FIELD_SUBTYPE_BOOLEAN ? "boolean"
                : ConditionNumberSubtypes.Contains(field.SubType) ? "number" : "string";
            var actual = value switch
            {
                bool => "boolean",
                long or int or double or decimal or System.Numerics.BigInteger => "number",
                string => "string",
                _ => null,
            };
            if (actual != kind)
                return $"compares \"{field.Name}\" (field.{field.SubType}) with {JsonStringify(value)}; it needs a {kind}.";
            var members = field.SubType == FIELD_SUBTYPE_ENUM ? field.EffectiveEnumValues : null;
            if (members is not null && !members.Contains(Convert.ToString(value, System.Globalization.CultureInfo.InvariantCulture), StringComparer.Ordinal))
                return $"compares \"{field.Name}\" with {JsonStringify(value)}, which is not one of its @values ({string.Join(", ", members)}).";
            if (field.SubType == FIELD_SUBTYPE_DURATION && !DurationLiteral.IsMatch((string)value))
                return $"compares \"{field.Name}\" with {JsonStringify(value)}, which is not {DurationLiteralForm}.";
            return null;
        }
        foreach (var n in ExpressionGrammar.Nodes(expr))
        {
            if (n.TryGetValue("left", out var left) && left is not null && n.TryGetValue("right", out var right) && right is not null
                && (Check(left, right) ?? Check(right, left)) is { } problem)
            {
                return problem;
            }
            if (n.TryGetValue(ExpressionGrammar.EXPR_CASE_OPERAND, out var operand) && operand is not null
                && n.TryGetValue(ExpressionGrammar.EXPR_CASE, out var arms) && arms is IEnumerable<object?> armList)
            {
                foreach (var arm in armList)
                {
                    if (arm is IReadOnlyDictionary<string, object?> a && a.TryGetValue(ExpressionGrammar.EXPR_CASE_WHEN, out var when)
                        && Check(when, operand) is { } armProblem)
                    {
                        return armProblem;
                    }
                }
            }
        }
        return null;
    }

    // ---------------------------------------------------------------------------
    // identity.primary @sequenceStart / @sequenceName describe the sequence an @generation
    // "increment" key draws from; on any other generation there is none, so either one is
    // refused (ERR_SEQUENCE_WITHOUT_INCREMENT). Read RESOLVING (ADR-0039), reported on the
    // identity that declares one of them. Mirrors TS validateIdentitySequence.
    // ---------------------------------------------------------------------------
    public static IReadOnlyList<MetaError> ValidateIdentitySequence(MetaData root)
    {
        var errors = new List<MetaError>();
        foreach (var obj in root.Children().Where(c => c.Type == TYPE_OBJECT))
        {
            foreach (var id in obj.OwnChildren().Where(c => c.Type == TYPE_IDENTITY && c.SubType == IDENTITY_SUBTYPE_PRIMARY))
            {
                var declared = new[] { MetaObjects.Persistence.Db.DbConstants.IDENTITY_ATTR_SEQUENCE_START, MetaObjects.Persistence.Db.DbConstants.IDENTITY_ATTR_SEQUENCE_NAME }
                    .Where(a => id.OwnAttr(a) is not null).ToList();
                var generation = id.Attr(IDENTITY_ATTR_GENERATION) as string;
                if (declared.Count == 0) continue;
                if (generation == GENERATION_INCREMENT)
                {
                    // The key field's own range bounds the start (Postgres refuses the sequence
                    // otherwise, at apply time): 1 to the largest value of a field.int / field.long.
                    if (id.Attr(MetaObjects.Persistence.Db.DbConstants.IDENTITY_ATTR_SEQUENCE_START) is long start)
                    {
                        var keyName = id.Attr(IDENTITY_ATTR_FIELDS) switch
                        {
                            string s => s,
                            IReadOnlyList<string> ss => ss.FirstOrDefault(),
                            IReadOnlyList<object?> os => os.FirstOrDefault() as string,
                            _ => null,
                        };
                        var key = (obj as MetaObject)?.Fields().FirstOrDefault(f => f.Name == keyName);
                        long? max = key?.SubType == FIELD_SUBTYPE_INT ? int.MaxValue : null;
                        if (start < 1 || (max is { } m && start > m))
                        {
                            errors.Add(new MetaError(
                                $"identity.primary \"{obj.Name}.{id.Name}\" @sequenceStart {start} is out of range for its key " +
                                $"\"{keyName}\"{(key is not null ? $" (field.{key.SubType})" : "")}: it must be at least 1" +
                                $"{(max is { } mx ? $" and at most {mx}" : "")}.",
                                ErrorCode.ERR_SEQUENCE_START_OUT_OF_RANGE,
                                Envelope: id.Source));
                        }
                    }
                    continue;
                }
                var shown = generation is null ? "not set" : $"\"{generation}\"";
                var names = string.Join(" and ", declared.Select(a => "@" + a));
                errors.Add(new MetaError(
                    $"identity.primary \"{obj.Name}.{id.Name}\" sets {names}, but its @generation is {shown}; " +
                    $"only an @generation \"increment\" key draws from a sequence. Set @generation \"increment\", or remove {names}.",
                    ErrorCode.ERR_SEQUENCE_WITHOUT_INCREMENT,
                    Envelope: id.Source));
            }
        }
        return errors;
    }

    // ---------------------------------------------------------------------------
    // @dbCheck: false (db provider) asks a CHECK-generating validator or a field.enum for no
    // database CHECK; @constraintName names that CHECK. Together there is nothing to name, so the
    // node is refused (ERR_CONSTRAINT_NAME_WITHOUT_CHECK). A cross-field validator is enforced only
    // by its CHECK, so @dbCheck: false on one is refused (ERR_CROSS_FIELD_WITHOUT_CHECK), the one
    // error such a node gets. Read RESOLVING (ADR-0039), reported on each node that declares either
    // of the two itself. Mirrors TS validateDbCheck.
    // ---------------------------------------------------------------------------
    public static IReadOnlyList<MetaError> ValidateDbCheck(MetaData root)
    {
        var errors = new List<MetaError>();
        const string dbCheck = MetaObjects.Core.Validator.ValidatorConstants.VALIDATOR_ATTR_DB_CHECK;
        const string constraintName = MetaObjects.Core.Validator.ValidatorConstants.VALIDATOR_ATTR_CONSTRAINT_NAME;
        void Visit(MetaData node, string? owner)
        {
            var checkedNode = (node.Type == TYPE_VALIDATOR && MetaObjects.Core.Validator.ValidatorConstants.CHECK_VALIDATOR_SUBTYPES.Contains(node.SubType))
                || (node.Type == TYPE_FIELD && node.SubType == FIELD_SUBTYPE_ENUM);
            var label = $"{node.Type}.{node.SubType} \"{(owner is null ? "" : owner + ".")}{node.Name}\"";
            var declares = checkedNode && (node.OwnAttr(dbCheck) is not null || node.OwnAttr(constraintName) is not null);
            if (declares && node.Attr(dbCheck) is false && node.Type == TYPE_VALIDATOR
                && MetaObjects.Core.Validator.ValidatorConstants.CROSS_FIELD_VALIDATOR_SUBTYPES_FOR_DB_CHECK.Contains(node.SubType))
            {
                // A cross-field validator has no app-level enforcement: its CHECK is the rule.
                errors.Add(new MetaError(
                    $"{label} sets @dbCheck: false, but this validator is enforced only by its CHECK, so the rule would be " +
                    "enforced nowhere. Remove the validator, or remove @dbCheck: false.",
                    ErrorCode.ERR_CROSS_FIELD_WITHOUT_CHECK,
                    Envelope: node.Source));
            }
            else if (declares && node.Attr(dbCheck) is false && node.Attr(constraintName) is string { Length: > 0 } name)
            {
                errors.Add(new MetaError(
                    $"{label} sets @dbCheck: false and @constraintName \"{name}\"; with no CHECK there is nothing for the name to name. " +
                    "Remove @constraintName, or remove @dbCheck: false.",
                    ErrorCode.ERR_CONSTRAINT_NAME_WITHOUT_CHECK,
                    Envelope: node.Source));
            }
            var next = node.Type == TYPE_OBJECT || node.Type == TYPE_FIELD ? node.Name : owner;
            foreach (var child in node.OwnChildren()) Visit(child, next);
        }
        foreach (var child in root.OwnChildren()) Visit(child, null);
        return errors;
    }

    // ---------------------------------------------------------------------------
    // @dbDefault (db provider) is a SQL expression, so a blank one says nothing (ERR_BAD_ATTR_VALUE).
    // @default is a plain value, and a field has one starting value: both together are refused
    // (ERR_DEFAULT_AND_DB_DEFAULT), read RESOLVING (ADR-0039) and reported on each field that
    // declares either of the two itself. Mirrors TS validateDbDefault.
    // ---------------------------------------------------------------------------
    public static IReadOnlyList<MetaError> ValidateDbDefault(MetaData root)
    {
        var errors = new List<MetaError>();
        const string dbDefault = MetaObjects.Persistence.Db.DbConstants.FIELD_ATTR_DB_DEFAULT;
        void Visit(MetaData node, string? owner)
        {
            if (node.Type == TYPE_FIELD)
            {
                var label = $"{node.Type}.{node.SubType} \"{(owner is null ? "" : owner + ".")}{node.Name}\"";
                // ADR-0039 sanctioned own: each declaration is judged once, where it is written.
                var ownExpression = node.OwnAttr(dbDefault);
                if (ownExpression is string text && string.IsNullOrWhiteSpace(text))
                {
                    errors.Add(new MetaError(
                        $"{label} sets a blank @dbDefault. Write the SQL expression the database works out, or remove it.",
                        ErrorCode.ERR_BAD_ATTR_VALUE,
                        Envelope: node.Source));
                }
                else if ((ownExpression is not null || node.OwnAttr(FIELD_ATTR_DEFAULT) is not null)
                    && node.Attr(dbDefault) is not null && node.Attr(FIELD_ATTR_DEFAULT) is not null)
                {
                    errors.Add(new MetaError(
                        $"{label} sets both @default and @dbDefault, itself or through extends; a field has one starting value. " +
                        "Keep @default for a plain value, or @dbDefault for a SQL expression.",
                        ErrorCode.ERR_DEFAULT_AND_DB_DEFAULT,
                        Envelope: node.Source));
                }
            }
            var next = node.Type == TYPE_OBJECT || node.Type == TYPE_FIELD ? node.Name : owner;
            foreach (var child in node.OwnChildren()) Visit(child, next);
        }
        foreach (var child in root.OwnChildren()) Visit(child, null);
        return errors;
    }

    // ---------------------------------------------------------------------------
    // field.enum @maxLength — the column length of a string-stored enum:
    //   1. every member of @values fits in it (ERR_ENUM_VALUE_EXCEEDS_MAX_LENGTH), the
    //      longest offender named;
    //   2. it is refused beside @intValueMap (ERR_ENUM_MAX_LENGTH_WITH_INT_VALUE_MAP): an
    //      int-stored enum's column is an integer, so a length would change nothing.
    // Read RESOLVING (ADR-0039), reported on the node that DECLARES one of the three, so an
    // enum that only inherits them is not reported twice. Every field.enum in the tree is
    // checked, root-level abstract enums included. Mirrors TS validateEnumMaxLength.
    // ---------------------------------------------------------------------------
    public static IReadOnlyList<MetaError> ValidateEnumMaxLength(MetaData root)
    {
        var errors = new List<MetaError>();
        void Visit(MetaData node)
        {
            foreach (var child in node.OwnChildren())
            {
                if (child.Type == TYPE_FIELD && child.SubType == FIELD_SUBTYPE_ENUM && child is MetaField f) CheckEnum(f);
                if (child.Type != TYPE_FIELD) Visit(child);
            }
        }
        void CheckEnum(MetaField field)
        {
            var declares = new[] { FIELD_ATTR_MAX_LENGTH, FIELD_ATTR_VALUES, FIELD_ATTR_INT_VALUE_MAP, FIELD_ATTR_STRING_VALUE_MAP }
                .Any(a => field.OwnAttr(a) is not null);
            if (!declares || field.MaxLength is not { } maxLength) return;
            var owner = field.Parent;
            var label = owner is not null && owner.Type == TYPE_OBJECT ? $"{owner.Name}.{field.Name}" : field.Name;
            if (field.Attr(FIELD_ATTR_INT_VALUE_MAP) is not null)
            {
                errors.Add(new MetaError(
                    $"field.enum \"{label}\" sets @maxLength {maxLength} and @intValueMap; an @intValueMap enum is stored as an integer, so a column length does not apply. Remove @maxLength.",
                    ErrorCode.ERR_ENUM_MAX_LENGTH_WITH_INT_VALUE_MAP,
                    Envelope: field.Source));
                return;
            }
            // The column holds each member's STORED string (@stringValueMap), so that is what must fit.
            var tooLong = EnumStorage.StoredValues(field)
                .Where(v => v.Length > maxLength)
                .OrderByDescending(v => v.Length)
                .FirstOrDefault();
            if (tooLong is not null)
            {
                errors.Add(new MetaError(
                    $"field.enum \"{label}\" @maxLength {maxLength} is shorter than its {(EnumStorage.StringValueMapOf(field) is null ? "member" : "stored value")} \"{tooLong}\" ({tooLong.Length} characters). Raise @maxLength to at least {tooLong.Length}, or shorten the member.",
                    ErrorCode.ERR_ENUM_VALUE_EXCEEDS_MAX_LENGTH,
                    Envelope: field.Source));
            }
        }
        Visit(root);
        return errors;
    }

    // -------------------------------------------------------------------------
    // Attr-type check helper — mirrors valueMatchesType() in attr-schema-validate.ts
    //
    // Numeric attr subtypes (int / long / double) map to either long or double
    // in C# (the parser stores JSON numbers as long when integral, double when
    // fractional). String, class → value is string. Boolean → bool.
    // stringarray → IReadOnlyList<string> (parser desugars bare strings).
    // properties, filter → object-shaped (IReadOnlyDictionary<string, object?>).
    // base or anything unexpected → accept anything.
    // -------------------------------------------------------------------------

    private static bool ValueMatchesType(object? value, string valueType)
    {
        return valueType switch
        {
            ATTR_SUBTYPE_STRING or
            ATTR_SUBTYPE_CLASS => value is string,

            ATTR_SUBTYPE_INT or
            ATTR_SUBTYPE_LONG => value is long or int,

            ATTR_SUBTYPE_DOUBLE => value is double or float or long or int,

            ATTR_SUBTYPE_BOOLEAN => value is bool,

            ATTR_SUBTYPE_STRINGARRAY =>
                // Must be a real string list; the parser already desugared bare strings.
                value is IReadOnlyList<string> ||
                (value is IReadOnlyList<object?> ol && ol.All(e => e is string)),

            ATTR_SUBTYPE_PROPERTIES or
            ATTR_SUBTYPE_FILTER or
            ATTR_SUBTYPE_EXPRESSION =>
                // Object-typed attrs must be a dictionary (not string, not array).
                // A string @filter value is the legacy form → fails this check → ERR_BAD_ATTR_VALUE.
                // #195: a non-object origin.computed @expr (e.g. a raw-SQL string) likewise fails
                // here → ERR_BAD_ATTR_VALUE, matching TS (ExpressionAttr.validateValue) + Java;
                // an object @expr then flows to the closed-grammar check in the origin pass.
                value is IReadOnlyDictionary<string, object?>,

            // Int-backed-enum-values plan, Task 6 — attr.intMap: object-shaped AND every
            // member value must be an integer (JSON integral numbers parse as `long`/`int`
            // in this port's DataConverter; a fractional number parses as `double` and fails
            // here). Mirrors TS's generic IntMapAttr.validateValue per-member type check —
            // in this port that generic check lives here rather than in a per-subtype class.
            // field.enum's own key-set/uniqueness content rules run separately (Pass 10).
            //
            // Final-review fix: also bound every value to the 32-bit signed int range
            // (inclusive) — the eventual DB column for an int-backed enum is a 32-bit
            // Postgres/SQLite `integer` (design doc D5), matching Java's
            // IntMapAttribute#setValueAsString bound check exactly. A `long` here can
            // exceed Int32 range even though it's a whole number.
            ATTR_SUBTYPE_INT_MAP =>
                value is IReadOnlyDictionary<string, object?> intMap
                && intMap.Values.All(v => v switch
                {
                    int => true,
                    long l => l >= int.MinValue && l <= int.MaxValue,
                    _ => false,
                }),

            _ => true, // SUBTYPE_BASE or unknown → accept anything
        };
    }

    private static string RuntimeTypeName(object? value)
    {
        return value switch
        {
            null => "null",
            IReadOnlyList<string> => "array",
            IReadOnlyList<object?> => "array",
            IReadOnlyDictionary<string, object?> => "object",
            string => "string",
            bool => "boolean",
            long or int or System.Numerics.BigInteger => "number",
            double or float => "number",
            _ => value.GetType().Name,
        };
    }

    // =========================================================================
    // Pass: ValidateOnePrimarySource (source-v2, ADR-0007)
    //   An object that declares ≥1 source children MUST have exactly one whose
    //   effective role is "primary":
    //   Counts source.rdb children only; a document or search source is never a
    //   relational primary.
    //     0 sources           → OK (object is not persisted; no rule to enforce).
    //     1+ sources, 1 primary → OK
    //     1+ sources, 0 primary → OK for an entity that inherits a writable primary
    //                             (its table is the base's), else ERR_SOURCE_NO_PRIMARY
    //     1+ sources, 2+ primary → ERR_SOURCE_MULTIPLE_PRIMARY
    //
    //   Counting is own-only: an object that restates its base's table declares one primary,
    //   not two. Only the missing-primary answer looks through extends (ADR-0039).
    //
    //   Ported from typescript/packages/metadata/src/persistence/source/validate-source-roles.ts
    //   and Java loader/ValidationPhase#validateOnePrimarySource.
    // =========================================================================

    public static IReadOnlyList<MetaError> ValidateOnePrimarySource(MetaData root)
    {
        var errors = new List<MetaError>();
        WalkOnePrimarySource(root, errors);
        return errors.AsReadOnly();
    }

    private static void WalkOnePrimarySource(MetaData node, List<MetaError> errors)
    {
        if (node is MetaObject obj)
        {
            ValidateObjectPrimarySource(obj, errors);
        }
        // Recurse into own children — handles nested objects (e.g. value objects).
        foreach (var child in node.OwnChildren())
        {
            WalkOnePrimarySource(child, errors);
        }
    }

    private static void ValidateObjectPrimarySource(MetaObject obj, List<MetaError> errors)
    {
        // Own-only source.rdb children: @role and the one-primary rule are rdb-only.
        var sources = obj.OwnSources().Where(s => s.IsRdb).ToList();
        if (sources.Count == 0)
        {
            // No sources declared — object is not persisted; rule does not apply.
            return;
        }

        int primaryCount = 0;
        foreach (var s in sources)
        {
            if (s.Role == SOURCE_ROLE_PRIMARY) primaryCount++;
        }

        // ADR-0039: resolving — an extending entity that adds only a read-only view writes to the
        // table it inherits. A projection never writes, so an inherited table says nothing for it.
        bool inheritsTable = obj.IsEntity()
            && obj.Sources().Any(s => s.Role == SOURCE_ROLE_PRIMARY && s.IsWritable());

        if (primaryCount == 0 && !inheritsTable)
        {
            errors.Add(new MetaError(
                $"object '{obj.Name}' declares {sources.Count} source(s) but none has role \"{SOURCE_ROLE_PRIMARY}\"",
                ErrorCode.ERR_SOURCE_NO_PRIMARY,
                Envelope: obj.Source));
        }
        else if (primaryCount > 1)
        {
            errors.Add(new MetaError(
                $"object '{obj.Name}' declares {primaryCount} sources with role \"{SOURCE_ROLE_PRIMARY}\"; exactly one is required",
                ErrorCode.ERR_SOURCE_MULTIPLE_PRIMARY,
                Envelope: obj.Source));
        }

        // FR-024 (ADR-0028) — THE HARD CUTOVER (B4b): an entity's PRIMARY source
        // must be a writable kind; read-only kinds (view/materializedView/storedProc/
        // tableFunction) are legal only in non-primary (read) roles. The pre-FR-024
        // spellings (view-primary "projection" entities, proc-result-as-entity) are
        // removed outright — a derived read model is an object.projection.
        if (obj.IsEntity())
        {
            foreach (var s in sources)
            {
                if (s.Role == SOURCE_ROLE_PRIMARY && s.IsReadOnly())
                {
                    errors.Add(new MetaError(
                        $"entity \"{obj.Name}\" has a primary source of read-only kind \"{s.EffectiveKind}\" — " +
                        "read-only kinds are legal only in non-primary roles; a derived read model " +
                        "is an object.projection (FR-024, ADR-0028)",
                        ErrorCode.ERR_ENTITY_PRIMARY_SOURCE_READONLY,
                        Envelope: s.Source));
                }
            }
        }
    }

    // =========================================================================
    // Pass: ValidateSourcePhysicalNames (FR-016 / ADR-0018)
    //   Per-kind physical-name aliases on source.rdb. Each source.rdb may declare
    //   at most one of @table / @view / @materializedView / @proc / @function.
    //   The chosen alias must match the source's @kind, with one pre-1.0 legacy
    //   exception: @table is also accepted for non-table kinds, which emits
    //   WARN_LEGACY_PHYSICAL_NAME_ALIAS (loader accepts; canonical-serializer
    //   rewrites to the kind-matching alias).
    //
    //   Codes:
    //     ERR_BAD_ATTR_VALUE              — kind-aware alias set to "" (explicit empty).
    //     ERR_PHYSICAL_NAME_MULTIPLE      — two or more kind-aware aliases on one source.
    //     ERR_PHYSICAL_NAME_KIND_MISMATCH — alias other than @table set with a non-matching @kind.
    //     WARN_LEGACY_PHYSICAL_NAME_ALIAS — @table set with a non-table @kind (legacy spelling).
    // =========================================================================

    /// <summary>Result of the FR-016 physical-name validation pass.</summary>
    public sealed record PhysicalNameValidationResult(
        IReadOnlyList<MetaError> Errors,
        IReadOnlyList<LoaderWarning> Warnings);

    public static PhysicalNameValidationResult ValidateSourcePhysicalNames(MetaData root)
    {
        var errors = new List<MetaError>();
        var warnings = new List<LoaderWarning>();

        foreach (var obj in root.OwnChildren().Where(c => c.Type == TYPE_OBJECT))
        {
            var sources = obj.OwnChildren()
                .Where(c => c.Type == TYPE_SOURCE
                    && c.SubType == SourceConstants.SOURCE_SUBTYPE_RDB
                    && c is MetaSource)
                .Cast<MetaSource>();

            foreach (var source in sources)
            {
                // Empty-string check first — explicit "" is meaningless and an
                // authoring error regardless of which alias was used.
                foreach (var attr in SourceConstants.ALL_PHYSICAL_NAME_ALIASES)
                {
                    if (source.OwnAttr(attr) is string sv && sv == "")
                    {
                        errors.Add(new MetaError(
                            $"source.rdb on object \"{obj.Name}\" sets @{attr} to an empty string; " +
                            "physical name attrs require a non-empty value",
                            ErrorCode.ERR_BAD_ATTR_VALUE,
                            Envelope: source.Source));
                    }
                }

                var setAliases = SourceConstants.ALL_PHYSICAL_NAME_ALIASES
                    .Where(attr => source.OwnAttr(attr) is string v && v != "")
                    .ToList();

                if (setAliases.Count > 1)
                {
                    errors.Add(new MetaError(
                        $"source.rdb on object \"{obj.Name}\" declares multiple physical-name aliases (" +
                        string.Join(", ", setAliases.Select(a => "@" + a)) +
                        "); set exactly one",
                        ErrorCode.ERR_PHYSICAL_NAME_MULTIPLE,
                        Envelope: source.Source));
                    continue;
                }

                if (setAliases.Count == 0) continue;

                string chosenAlias = setAliases[0];
                SourceConstants.PHYSICAL_NAME_ATTR_BY_KIND.TryGetValue(source.EffectiveKind, out var expectedAlias);

                if (chosenAlias == expectedAlias) continue;

                // Legacy: @table is permitted for non-table kinds with a warning.
                if (chosenAlias == SourceConstants.SOURCE_ATTR_TABLE)
                {
                    warnings.Add(new LoaderWarning(
                        Code: WarningCodes.WARN_LEGACY_PHYSICAL_NAME_ALIAS,
                        Message:
                            $"source.rdb on object \"{obj.Name}\" uses @table with @kind: \"{source.EffectiveKind}\"; " +
                            $"prefer the kind-matching alias @{expectedAlias} (ADR-0018)",
                        Source: source.Source));
                    continue;
                }

                // Any other mismatch is a hard error.
                errors.Add(new MetaError(
                    $"source.rdb on object \"{obj.Name}\" uses @{chosenAlias} with @kind: \"{source.EffectiveKind}\"; " +
                    $"@{chosenAlias} is only valid for @kind: \"{KindForAlias(chosenAlias)}\"",
                    ErrorCode.ERR_PHYSICAL_NAME_KIND_MISMATCH,
                    Envelope: source.Source));
            }
        }

        return new PhysicalNameValidationResult(errors.AsReadOnly(), warnings.AsReadOnly());
    }

    private static string KindForAlias(string alias)
    {
        foreach (var (kind, attr) in SourceConstants.PHYSICAL_NAME_ATTR_BY_KIND)
        {
            if (attr == alias) return kind;
        }
        return "(unknown)";
    }

    // =========================================================================
    // Pass: ValidateSourceEscapes (#208 DDL-ownership escape valves)
    //   source.rdb's @sql / @unmanaged fail-closed rules (design doc §5):
    //     R1  @sql AND @unmanaged on the SAME source          → ERR_SQL_BODY_WITH_UNMANAGED
    //     R2  @sql on a writable @kind ("table", the default) → ERR_SQL_BODY_ON_WRITABLE_KIND
    //     R3  @sql present but empty / whitespace-only        → ERR_BAD_ATTR_VALUE
    //     R4  origin.*-bearing own field under an @sql host    → ERR_ORIGIN_UNDER_SQL_BODY
    //     R5  object.projection @filter (#207) + @sql host     → ERR_ORIGIN_UNDER_SQL_BODY
    //     R6  origin.*-bearing own field under an @unmanaged host → WARN_ORIGIN_UNDER_UNMANAGED
    //
    //   R1–R3 are per-source (declaration-layer). R4–R6 are per-host-object: a host
    //   with ANY own source.rdb carrying @sql/@unmanaged is judged against its own
    //   fields (and, for R5, its own @filter). The asymmetry between R4 (hard error)
    //   and R6 (warn) is deliberate (design doc §5.6): @sql is a second body (two
    //   sources of truth for the SAME data); @unmanaged acts on nothing, so a
    //   documented-but-unacted-on lineage is benign. @sql takes PRIORITY over
    //   @unmanaged when a host declares both markers across different sources.
    //
    //   Ported from typescript/packages/metadata/src/persistence/source/
    //   validate-source-escapes.ts. Wired AFTER Pass 11 (ValidateOnePrimarySource) —
    //   the source-roles pass.
    // =========================================================================

    /// <summary>Result of the #208 source-escapes validation pass.</summary>
    public sealed record SourceEscapeValidationResult(
        IReadOnlyList<MetaError> Errors,
        IReadOnlyList<LoaderWarning> Warnings);

    public static SourceEscapeValidationResult ValidateSourceEscapes(MetaData root)
    {
        var errors = new List<MetaError>();
        var warnings = new List<LoaderWarning>();

        // ADR-0039: root has no super; OwnChildren()==Children() but resolving is the
        // default policy everywhere else in this pass.
        foreach (var obj in root.OwnChildren().Where(c => c.Type == TYPE_OBJECT))
        {
            // ADR-0039: own — declaration-layer source iteration (mirrors
            // ValidateObjectPrimarySource / ValidateSourcePhysicalNames): R1–R3 judge
            // markers DECLARED on this object's own sources.
            var sources = obj.OwnChildren()
                .Where(c => c.Type == TYPE_SOURCE && c.SubType == SourceConstants.SOURCE_SUBTYPE_RDB && c is MetaSource)
                .Cast<MetaSource>();

            bool hasSqlHost = false;
            bool hasUnmanagedHost = false;

            foreach (var source in sources)
            {
                // ADR-0039: resolving — @sql/@unmanaged are inheritable (follow the
                // @role/EffectiveKind precedent — sources are inheritable, NOT the
                // @dbColumnType own-only exception).
                bool sqlSet = source.SqlBody is not null;
                bool unmanagedSet = source.IsUnmanaged;

                // R1 — contradictory DDL owners on the same source.
                if (sqlSet && unmanagedSet)
                {
                    errors.Add(new MetaError(
                        $"source.rdb on object \"{obj.Name}\" declares both @sql and @unmanaged — these are the " +
                        "mutually exclusive non-default states of one DDL-ownership axis (an author-supplied body " +
                        "contradicts \"someone else owns this DDL\")",
                        ErrorCode.ERR_SQL_BODY_WITH_UNMANAGED,
                        Envelope: source.Source));
                }

                // R2 — @sql on a writable kind would bypass the column-diff machinery;
                // tables are fully modeled or @unmanaged, never opaque-bodied.
                if (sqlSet && source.IsWritable())
                {
                    errors.Add(new MetaError(
                        $"source.rdb on object \"{obj.Name}\" declares @sql with a writable @kind (\"{source.EffectiveKind}\") — " +
                        "@sql is legal only on a read-only kind (view/materializedView/storedProc/tableFunction); " +
                        "a writable table is either fully modeled or marked @unmanaged, never opaque-bodied",
                        ErrorCode.ERR_SQL_BODY_ON_WRITABLE_KIND,
                        Envelope: source.Source));
                }

                // R3 — @sql present but empty/whitespace. MUST read the RAW attr, not
                // the SqlBody accessor: SqlBody already narrows an empty string to
                // null, which would make a present-but-empty @sql indistinguishable
                // from an absent one.
                var rawSql = source.Attr(SourceConstants.SOURCE_ATTR_SQL);
                if (rawSql is not null && (rawSql is not string rawSqlStr || rawSqlStr.Trim() == ""))
                {
                    errors.Add(new MetaError(
                        $"source.rdb on object \"{obj.Name}\" sets @sql to an empty/whitespace-only value; " +
                        "@sql requires a non-empty SQL body",
                        ErrorCode.ERR_BAD_ATTR_VALUE,
                        Envelope: source.Source));
                }

                if (sqlSet) hasSqlHost = true;
                if (unmanagedSet) hasUnmanagedHost = true;
            }

            if (!hasSqlHost && !hasUnmanagedHost) continue;

            // R4 / R6 — origin.*-bearing (derived) own fields under an @sql / @unmanaged
            // host. ADR-0039: own — origin.* never inherits (ADR-0029), so IsDerived()
            // is own-only by policy (mirrors ValidateDerivedFieldProvidability). @sql
            // (hard error) takes priority over @unmanaged (warn) when a host happens
            // to declare both markers across different sources.
            foreach (var field in obj.OwnChildren()
                         .Where(c => c.Type == TYPE_FIELD && c is MetaField)
                         .Cast<MetaField>())
            {
                if (!field.IsDerived()) continue;
                if (hasSqlHost)
                {
                    errors.Add(new MetaError(
                        $"field \"{obj.Name}.{field.Name}\" carries an origin.* (derived) child, but \"{obj.Name}\" has a " +
                        "read source carrying @sql — the synthesized derivation and the author's verbatim SQL are two " +
                        "sources of truth for the same body",
                        ErrorCode.ERR_ORIGIN_UNDER_SQL_BODY,
                        Envelope: field.Source));
                }
                else
                {
                    warnings.Add(new LoaderWarning(
                        Code: WarningCodes.WARN_ORIGIN_UNDER_UNMANAGED,
                        Message:
                            $"field \"{obj.Name}.{field.Name}\" carries an origin.* (derived) child, but \"{obj.Name}\" has a " +
                            "source marked @unmanaged — the tool never touches this object's DDL, so the derivation is " +
                            "documented lineage only (not acted on); this is informational, not an error",
                        Source: field.Source));
                }
            }

            // R5 — a projection's row-scope @filter (#207) lowers to the outer WHERE
            // of a TOOL-SYNTHESIZED body; with @sql the author owns the body (and its
            // WHERE), so wrapping it is deferred cleverness (design doc D5) — reject.
            if (hasSqlHost && obj.SubType == OBJECT_SUBTYPE_PROJECTION)
            {
                // The effective @filter (mirrors ValidateProjectionFilter) — an inherited row
                // scope cannot be applied to an author-owned body either, so it is refused.
                var filter = ProjectionFilters.Effective(obj);
                if (filter is not null)
                {
                    errors.Add(new MetaError(
                        $"projection \"{obj.Name}\" declares both @filter and an @sql read source — a view-level @filter " +
                        "lowers to the outer WHERE of a synthesized body; with @sql the author owns the body (and its " +
                        "WHERE), so the two cannot be combined",
                        ErrorCode.ERR_ORIGIN_UNDER_SQL_BODY,
                        Envelope: obj.Source));
                }
            }
        }

        return new SourceEscapeValidationResult(errors.AsReadOnly(), warnings.AsReadOnly());
    }

    // =========================================================================
    // Pass 10: ValidateEnumValues
    //   Enforces the cross-language @values / @intValueMap rules on every
    //   field.enum node:
    //     1. @values must be non-empty.
    //     2. Every member must match ENUM_MEMBER_PATTERN (identifier-safe).
    //     3. No duplicate members.
    //     4. FR-011: @coerceDefault / @default (when set) must name a @values member.
    //     5. Int-backed-enum-values plan: @intValueMap (when set) keys must exactly
    //        match @values, and no two members may share the same int.
    //   Error: ERR_BAD_ATTR_VALUE for all five.
    //
    //   Note: Pass 6 (ValidateAttrSchema) already enforces that @values is
    //   present (Required: true → ERR_MISSING_REQUIRED_ATTR) and that it is a
    //   stringarray, and that @intValueMap (when present) is intMap-shaped with
    //   every member value an integer. This pass runs after that and handles the
    //   content rules.
    // =========================================================================

    private static readonly Regex EnumMemberRegex =
        new Regex(ENUM_MEMBER_PATTERN, RegexOptions.Compiled);

    public static IReadOnlyList<MetaError> ValidateEnumValues(MetaData root)
    {
        var errors = new List<MetaError>();
        WalkEnumValues(root, errors);
        return errors.AsReadOnly();
    }

    /// <summary>
    /// The shared-enum super of <paramref name="field"/>, or null when it has none.
    /// "Shared" (FR-019 / #246) means the IMMEDIATE super is a shared enum declaration per
    /// <see cref="SharedEnumDeclaration.IsSharedEnumDeclaration"/> — the single cross-port
    /// authority also used by every codegen port's naming/materialization walk
    /// (<see cref="SharedEnumDeclaration.ResolveSharedEnumDeclaration"/>), so this check and
    /// that walk can never disagree about what "shared" means. Such a declaration is
    /// materialized ONCE per port as a single named type, so anything a consuming field
    /// re-declares that belongs to the shared TYPE's contract (its @values member set, or
    /// the @intValueMap integer backing of that set) is a conflict — checked immediate-super-only
    /// because that is the one hop a field can own a conflicting redeclaration against; a
    /// mid-chain redeclaration further up the chain is a different field's own concern.
    /// </summary>
    private static MetaField? SharedEnumSuper(MetaField field) =>
        field.ResolveSuper() is { } sup && SharedEnumDeclaration.IsSharedEnumDeclaration(sup) ? sup : null;

    private static void WalkEnumValues(MetaData node, List<MetaError> errors)
    {
        if (node is MetaField { SubType: FIELD_SUBTYPE_ENUM } field)
        {
            // Own @values only — content rules apply per-field, not via extends: inheritance.
            var members = field.EnumValues;

            if (members is not null)
            {
                // Rule 1: non-empty.
                if (members.Count == 0)
                {
                    errors.Add(new MetaError(
                        $"field.enum '{field.Name}' @values must not be empty",
                        ErrorCode.ERR_BAD_ATTR_VALUE,
                        Envelope: field.Source));
                }
                else
                {
                    // Rule 2: each member must match the identifier pattern.
                    foreach (var member in members)
                    {
                        if (!EnumMemberRegex.IsMatch(member))
                        {
                            errors.Add(new MetaError(
                                $"field.enum '{field.Name}' @values member \"{member}\" is not a valid identifier " +
                                $"(must match {ENUM_MEMBER_PATTERN})",
                                ErrorCode.ERR_BAD_ATTR_VALUE,
                                Envelope: field.Source));
                        }
                    }

                    // Rule 3: no duplicates.
                    var seen = new HashSet<string>(StringComparer.Ordinal);
                    foreach (var member in members)
                    {
                        if (!seen.Add(member))
                        {
                            errors.Add(new MetaError(
                                $"field.enum '{field.Name}' @values contains duplicate member \"{member}\"",
                                ErrorCode.ERR_BAD_ATTR_VALUE,
                                Envelope: field.Source));
                            break; // one duplicate error per field is enough
                        }
                    }
                }

                // #246: a field.enum extending a shared root-level abstract enum (a metadata.root
                // child, not one nested under an object) that ALSO declares its own @values is a
                // conflict: one shared enum type has one member set, so codegen's shared-enum
                // collapse would silently drop this field's own @values in favor of the shared
                // type's. Own-attrs-only (matches Rules 1-3 above): only fires when THIS node
                // declares @values itself, not when it merely inherits.
                if (SharedEnumSuper(field) is { } sharedSuper)
                {
                    errors.Add(new MetaError(
                        $"field.enum '{field.Name}' extends shared abstract enum '{sharedSuper.Name}' AND declares its own " +
                        $"@{FIELD_ATTR_VALUES} — a shared enum's member set is owned by the shared declaration; " +
                        $"remove the own @{FIELD_ATTR_VALUES} to inherit it, or extend a non-shared enum instead.",
                        ErrorCode.ERR_ENUM_EXTENDS_VALUES_CONFLICT,
                        Envelope: field.Source));
                }
            }

            // Rule 4 (FR-011): the enum fallback attrs must be one of the field's @values.
            //
            // Both @coerceDefault (extract-time coercion fallback) and @default (absent-fill
            // member) name an enum member, so each must be a member of @values. This block is
            // already inside the field.enum gate, so @default here is the enum-member default —
            // NOT the polymorphic column default on string/int/bool/etc. fields, which is never
            // member-checked.
            //
            // Only validate when THIS node owns the attr (own-attrs-only policy, matching the
            // @values rules above). The membership set is the EFFECTIVE @values — own or
            // inherited via extends: — so a concrete enum that owns the fallback attr and
            // inherits @values from an abstract super still validates correctly.
            foreach (var attrName in new[] { FIELD_ATTR_COERCE_DEFAULT, FIELD_ATTR_DEFAULT })
            {
                if (field.OwnAttr(attrName) is string ownValue)
                {
                    var effective = field.EffectiveEnumValues ?? new List<string>();
                    if (!effective.Contains(ownValue, StringComparer.Ordinal))
                    {
                        errors.Add(new MetaError(
                            $"field.enum '{field.Name}' attribute '@{attrName}' value " +
                            $"'{ownValue}' is not one of '@{FIELD_ATTR_VALUES}': {string.Join(", ", effective)}.",
                            ErrorCode.ERR_BAD_ATTR_VALUE,
                            Envelope: field.Source));
                    }
                }
            }

            // Rule 5 (int-backed-enum-values plan, Task 6): @intValueMap content rules
            // (optional attr — nothing to check when absent).
            //   a. Key set must exactly match @values.
            //   b. No two members may share the same int (protobuf's stance — no alias
            //      opt-in). (Every-value-is-an-integer is already enforced by
            //      ValueMatchesType's ATTR_SUBTYPE_INT_MAP case in Pass 6, which runs
            //      before this pass.)
            if (field.OwnAttr(FIELD_ATTR_INT_VALUE_MAP) is IReadOnlyDictionary<string, object?> intValueMap)
            {
                // #246 (int-backed twin): the symbol→int mapping is a property of the enum
                // VOCABULARY, not of one column that uses it — it is @values' numeric half.
                // A shared enum is materialized once as a single type, so a per-field map
                // would give one logical type N storage encodings (and, where a port emits
                // per-TYPE codec artifacts, two same-named declarations). Same remedy as the
                // @values half: declare it on the shared declaration and inherit it.
                if (SharedEnumSuper(field) is { } sharedIntSuper)
                {
                    errors.Add(new MetaError(
                        $"field.enum '{field.Name}' extends shared abstract enum '{sharedIntSuper.Name}' AND declares its own " +
                        $"@{FIELD_ATTR_INT_VALUE_MAP} — a shared enum's integer backing is owned by the shared declaration; " +
                        $"move @{FIELD_ATTR_INT_VALUE_MAP} onto '{sharedIntSuper.Name}' to inherit it, or extend a non-shared enum instead.",
                        ErrorCode.ERR_ENUM_EXTENDS_VALUES_CONFLICT,
                        Envelope: field.Source));
                }

                var effective = field.EffectiveEnumValues ?? new List<string>();
                var memberSet = new HashSet<string>(effective, StringComparer.Ordinal);
                var mapKeys = intValueMap.Keys.ToList();
                var keySet = new HashSet<string>(mapKeys, StringComparer.Ordinal);

                var missing = effective.Where(m => !keySet.Contains(m)).ToList();
                var extra = mapKeys.Where(k => !memberSet.Contains(k)).ToList();
                if (missing.Count > 0 || extra.Count > 0)
                {
                    errors.Add(new MetaError(
                        $"field.enum '{field.Name}' attribute '@{FIELD_ATTR_INT_VALUE_MAP}' keys must exactly match '@{FIELD_ATTR_VALUES}' members" +
                        (missing.Count > 0 ? $" (missing: {string.Join(", ", missing)})" : "") +
                        (extra.Count > 0 ? $" (unknown: {string.Join(", ", extra)})" : "") + ".",
                        ErrorCode.ERR_BAD_ATTR_VALUE,
                        Envelope: field.Source));
                }

                var seenValues = new Dictionary<long, string>();
                foreach (var key in mapKeys)
                {
                    // Skip a non-integer member value here — ValueMatchesType (Pass 6)
                    // already reported it; avoid a redundant/misleading double-report.
                    if (intValueMap[key] is not (long or int)) continue;
                    long value = System.Convert.ToInt64(intValueMap[key]);
                    if (seenValues.TryGetValue(value, out var owner))
                    {
                        errors.Add(new MetaError(
                            $"field.enum '{field.Name}' attribute '@{FIELD_ATTR_INT_VALUE_MAP}' members '{owner}' and '{key}' " +
                            $"share the same value {value}; every member must have a unique int.",
                            ErrorCode.ERR_BAD_ATTR_VALUE,
                            Envelope: field.Source));
                    }
                    else
                    {
                        seenValues[value] = key;
                    }
                }
            }

            // Rule 6 (rc.21): @stringValueMap content rules — the string twin of Rule 5, with its
            // policies (own-only; a shared enum's backing owned by the shared declaration). Keys must
            // exactly match @values; values are unique non-empty strings. An enum that is not
            // string-stored refuses it: an @intValueMap enum stores integers, and an array enum
            // stores its members as text[] elements, which no port maps through it.
            if (field.OwnAttr(FIELD_ATTR_STRING_VALUE_MAP) is { } rawStringMap)
            {
                void Bad(string message, ErrorCode code = ErrorCode.ERR_BAD_ATTR_VALUE) => errors.Add(new MetaError(
                    $"field.enum '{field.Name}' attribute '@{FIELD_ATTR_STRING_VALUE_MAP}' {message}", code, Envelope: field.Source));
                if (SharedEnumSuper(field) is { } sharedStringSuper)
                {
                    Bad($"is declared on a field extending shared abstract enum '{sharedStringSuper.Name}' — a shared enum's " +
                        $"stored strings are owned by the shared declaration; move it onto '{sharedStringSuper.Name}' to inherit it.",
                        ErrorCode.ERR_ENUM_EXTENDS_VALUES_CONFLICT);
                }
                else if (field.Attr(FIELD_ATTR_INT_VALUE_MAP) is not null)
                {
                    Bad($"is refused beside '@{FIELD_ATTR_INT_VALUE_MAP}': an @intValueMap enum is stored as integers, not strings. Keep one.");
                }
                else if (field.ResolvedIsArray())
                {
                    Bad($"is refused on an array enum: its column holds the members as text[] elements, which no port maps through @{FIELD_ATTR_STRING_VALUE_MAP}.");
                }
                else if (rawStringMap is not IReadOnlyDictionary<string, object?> stringMap)
                {
                    Bad("must be an object of { member: storedString }.");
                }
                else
                {
                    var effective = field.EffectiveEnumValues ?? new List<string>();
                    var memberSet = new HashSet<string>(effective, StringComparer.Ordinal);
                    var keySet = new HashSet<string>(stringMap.Keys, StringComparer.Ordinal);
                    var missing = effective.Where(m => !keySet.Contains(m)).ToList();
                    var extra = stringMap.Keys.Where(k => !memberSet.Contains(k)).ToList();
                    if (missing.Count > 0 || extra.Count > 0)
                        Bad($"keys must exactly match '@{FIELD_ATTR_VALUES}' members" +
                            (missing.Count > 0 ? $" (missing: {string.Join(", ", missing)})" : "") +
                            (extra.Count > 0 ? $" (unknown: {string.Join(", ", extra)})" : "") + ".");
                    var seen = new Dictionary<string, string>(StringComparer.Ordinal);
                    foreach (var (member, value) in stringMap)
                    {
                        if (value is null or IReadOnlyList<object?> or IReadOnlyList<string> or IReadOnlyDictionary<string, object?>) continue;
                        if (value is not string { Length: > 0 } stored)
                        {
                            Bad($"member '{member}' must map to a non-empty string.");
                            continue;
                        }
                        if (seen.TryGetValue(stored, out var owner))
                            Bad($"members '{owner}' and '{member}' share the stored string '{stored}'; every member must have a unique one.");
                        else
                            seen[stored] = member;
                    }
                }
            }
        }

        foreach (var child in node.OwnChildren())
            WalkEnumValues(child, errors);
    }

    // =========================================================================
    // Pass 10b: ValidateFieldDefaults (Phase B — generalized @default per-type)
    //
    // The @default attribute is registered on the field base, so any field subtype may
    // declare it. Its string value must coerce to the field's type:
    //   - int / long / currency       → integer parse (or finite-number truncation)
    //   - double / float / decimal     → finite-number parse
    //   - boolean                      → true|false (exact)
    //   - enum                         → member of @values (handled by ValidateEnumValues Rule 4)
    //   - string / date / time / others → any (no validation)
    // A violation emits ERR_BAD_ATTR_VALUE, mirroring the enum @default membership check.
    //
    // Own-only: validates @default declared on THIS node, matching the @values / FR-011 own-attr
    // passes. Numeric gates are ASCII-only (CultureInfo.InvariantCulture / NumberStyles without
    // AllowThousands) to match the Java/Python ports exactly — no "1_000"-style separators.
    // =========================================================================

    public static IReadOnlyList<MetaError> ValidateFieldDefaults(MetaData root)
    {
        var errors = new List<MetaError>();
        WalkFieldDefaults(root, errors);
        return errors.AsReadOnly();
    }

    private static void WalkFieldDefaults(MetaData node, List<MetaError> errors)
    {
        if (node is MetaField field
            && field.SubType != FIELD_SUBTYPE_ENUM   // enum @default membership: ValidateEnumValues Rule 4
            && field.OwnAttr(FIELD_ATTR_DEFAULT) is { } rawDefault)
        {
            // @default is declared-but-untyped (ValueType: null), so the parser stores the raw
            // JSON value type-preserved: a JSON true/false → bool, a JSON number → long/double,
            // a JSON string → string. Stringify to the canonical form Java's getValueAsString
            // produces (lower-case bool, invariant-culture number) before the per-type gate.
            string def = StringifyDefault(rawDefault);
            bool ok = field.SubType switch
            {
                FIELD_SUBTYPE_INT or FIELD_SUBTYPE_LONG or FIELD_SUBTYPE_CURRENCY => ParsesAsLong(def),
                FIELD_SUBTYPE_DOUBLE or FIELD_SUBTYPE_FLOAT or FIELD_SUBTYPE_DECIMAL => ParsesAsFiniteNumber(def),
                FIELD_SUBTYPE_BOOLEAN => def == "true" || def == "false",
                _ => true,   // string / date / time / object / others — any value allowed
            };

            if (!ok)
            {
                errors.Add(new MetaError(
                    $"field.{field.SubType} '{field.Name}' @{FIELD_ATTR_DEFAULT} '{def}' " +
                    "is not coercible to the field's type",
                    ErrorCode.ERR_BAD_ATTR_VALUE,
                    Envelope: field.Source));
            }
        }

        foreach (var child in node.OwnChildren())
            WalkFieldDefaults(child, errors);
    }

    /// <summary>
    /// Canonical string form of a type-preserved <c>@default</c> value, matching Java's
    /// <c>getValueAsString</c>: a bool lowercases to <c>true</c>/<c>false</c>; a number renders
    /// invariant-culture; a string passes through; null becomes the empty string.
    /// </summary>
    private static string StringifyDefault(object value) => value switch
    {
        string s => s,
        bool b => b ? "true" : "false",
        IFormattable f => f.ToString(null, System.Globalization.CultureInfo.InvariantCulture),
        _ => value.ToString() ?? "",
    };

    /// <summary>
    /// ASCII-only integer gate (Java parity): an integer parse, or a finite decimal that
    /// truncates to an integer (matches the engine's <c>Coerce.Scalar</c> INT/LONG fallback).
    /// Uses <see cref="NumberStyles"/> without <c>AllowThousands</c> and InvariantCulture.
    /// </summary>
    private static bool ParsesAsLong(string s)
    {
        string t = s.Trim();
        if (long.TryParse(t, System.Globalization.NumberStyles.Integer,
                System.Globalization.CultureInfo.InvariantCulture, out _))
            return true;
        return double.TryParse(t, System.Globalization.NumberStyles.Float,
                   System.Globalization.CultureInfo.InvariantCulture, out double d)
               && double.IsFinite(d);
    }

    /// <summary>ASCII-only finite-number gate (Java parity): InvariantCulture, no thousands separator.</summary>
    private static bool ParsesAsFiniteNumber(string s) =>
        double.TryParse(s.Trim(), System.Globalization.NumberStyles.Float,
            System.Globalization.CultureInfo.InvariantCulture, out double d)
        && double.IsFinite(d);

    // =========================================================================
    // Pass 12: ValidateDbColumnType (R6 Plan 2b, ADR-0013)
    //   Own-only validation of the @dbColumnType physical column-type attribute,
    //   mirroring the field.enum @values precedent. Two rules:
    //
    //     1. The value must be one of the closed set uuid|jsonb (ADR-0036 Wave 2:
    //        timestamp_with_tz retired) → ERR_BAD_ATTR_VALUE otherwise.
    //     2. The (logical subtype × value) pairing must be legal:
    //          uuid  → field.string
    //          jsonb → field.string
    //        → ERR_BAD_ATTR_VALUE on an illegal pairing.
    //
    //   The error message names the field, the value, and the legal set — matching
    //   the field.enum ERR_BAD_ATTR_VALUE precedent. Own-only: only @dbColumnType
    //   declared on THIS node is validated (a physical attr is never inherited via
    //   extends:). Cross-port: TS/Java/Python run the identical own-only check.
    // =========================================================================

    public static IReadOnlyList<MetaError> ValidateDbColumnType(MetaData root)
    {
        var errors = new List<MetaError>();
        WalkDbColumnType(root, errors);
        return errors.AsReadOnly();
    }

    private static void WalkDbColumnType(MetaData node, List<MetaError> errors)
    {
        if (node is MetaField field && field.DbColumnType is { } value)
        {
            // Rule 1: recognized value (rc.21: the text spellings, sized ones included).
            var parsed = ParseDbColumnType(value);
            if (parsed is null)
            {
                errors.Add(new MetaError(
                    $"field '{field.Name}' @{FIELD_ATTR_DB_COLUMN_TYPE} '{value}' is not a valid value; " +
                    $"allowed: {string.Join(", ", VALID_DB_COLUMN_TYPES.Concat(DB_COLUMN_TYPE_SIZED_SPELLINGS))}",
                    ErrorCode.ERR_BAD_ATTR_VALUE,
                    Envelope: field.Source));
            }
            else if (field.SubType != FIELD_SUBTYPE_STRING)
            {
                // Rule 2: legal (subtype × value) pairing — every value is field.string's.
                errors.Add(new MetaError(
                    $"field '{field.Name}' @{FIELD_ATTR_DB_COLUMN_TYPE} '{value}' is not valid on " +
                    $"field.{field.SubType} (requires field.{FIELD_SUBTYPE_STRING}); every @{FIELD_ATTR_DB_COLUMN_TYPE} value is a field.{FIELD_SUBTYPE_STRING}'s",
                    ErrorCode.ERR_BAD_ATTR_VALUE,
                    Envelope: field.Source));
            }
            else if (parsed.Length is { } n && field.Attr(FIELD_ATTR_MAX_LENGTH) is { } maxObj
                && Convert.ToInt64(maxObj, System.Globalization.CultureInfo.InvariantCulture) > n)
            {
                // Rule 3 (rc.21): a sized spelling holds n characters; a longer @maxLength (resolving)
                // would let the app accept a value the column refuses.
                errors.Add(new MetaError(
                    $"field.string '{field.Name}' declares @{FIELD_ATTR_MAX_LENGTH}: {maxObj} over '@{FIELD_ATTR_DB_COLUMN_TYPE}: {value}', " +
                    $"which holds {n}; a value the field accepts would not fit the column.",
                    ErrorCode.ERR_BAD_ATTR_VALUE,
                    Envelope: field.Source));
            }
        }

        foreach (var child in node.OwnChildren())
            WalkDbColumnType(child, errors);
    }

    // =========================================================================
    // Pass 8: ValidateFieldObjectStorage
    //   Cross-attribute validation for field.object + @storage (ADR-0013):
    //     - A field.object ALWAYS requires @objectRef → ERR_OBJECT_FIELD_WITHOUT_OBJECT_REF.
    //       A field.object models a typed nested value; without @objectRef it is
    //       "an oxymoron at the logical layer". The MESSAGE states the whole ladder,
    //       not just the last rung: a known key set is an object.value the field
    //       @objectRefs; dynamic keys over a known value type are a field.map; only
    //       a bag no reader pins a key in is @dbColumnType: jsonb on a field.string.
    //       Naming the escape hatch alone — which this error did until now — is what
    //       taught adopters to reach for the bag by default.
    //       This rule subsumes the legacy @storage-without-@objectRef check
    //       (@storage is only meaningful on a field.object), so missing-@objectRef
    //       now always reports this single, clearer error — one error per node
    //       (the flattened/array check is skipped when @objectRef is absent).
    //       (Previously C# SILENTLY DROPPED a bare field.object in codegen — it is
    //       now a clear load-time error.)
    //     - @storage "flattened" requires isArray=false (cannot flatten a
    //       variable-length array) → ERR_STORAGE_FLATTENED_ARRAY
    //     - @flattenedColumnPrefix requires @storage "flattened" (no other storage gives the
    //       members columns of their own to prefix) → ERR_FLATTENED_COLUMN_PREFIX_WITHOUT_FLATTENED_STORAGE
    //
    // Ported from validateFieldObjectStorage in
    // typescript/packages/metadata/src/loader/validation-passes.ts.
    // =========================================================================

    public static IReadOnlyList<MetaError> ValidateFieldObjectStorage(MetaData root)
    {
        var errors = new List<MetaError>();

        foreach (var obj in root.OwnChildren().Where(c => c.Type == TYPE_OBJECT))
        {
            foreach (var field in obj.OwnChildren().Where(c => c.Type == TYPE_FIELD))
            {
                // ADR-0039: resolving — a concrete field.object may inherit @objectRef
                // from an abstract base via extends; reading own-only would wrongly reject it.
                var objectRef = field.Attr(FIELD_ATTR_OBJECT_REF);
                var hasObjectRef = objectRef is string refStr && refStr.Length > 0;

                if (field.SubType == FIELD_SUBTYPE_OBJECT && !hasObjectRef)
                {
                    errors.Add(new MetaError(
                        $"field.object \"{obj.Name}.{field.Name}\" has no @objectRef; " +
                        "a field.object models a typed nested value and requires one. " +
                        "Take the first of these that fits: a known key set → declare an " +
                        "object.value and point @objectRef at it; dynamic keys over a known value " +
                        "type → field.map with @objectRef (a value object) or @valueType (a " +
                        "scalar); a genuinely open bag no reader pins a key in → " +
                        "@dbColumnType: jsonb on a field.string.",
                        ErrorCode.ERR_OBJECT_FIELD_WITHOUT_OBJECT_REF,
                        Envelope: field.Source));
                    continue;
                }

                // ADR-0039: resolving — @storage and array-ness may be inherited via extends.
                var storage = field.Attr(FIELD_ATTR_STORAGE);
                // @flattenedColumnPrefix names the columns a flattened value object adds to the owning
                // table; under any other storage it would change nothing, so it is refused
                // rather than silently ignored.
                if (field.Attr(MetaObjects.Persistence.Db.DbConstants.FIELD_ATTR_FLATTENED_COLUMN_PREFIX) is not null
                    && !(storage is string sp && sp == STORAGE_FLATTENED))
                {
                    var storageText = storage is null ? "not set (jsonb)" : $"\"{storage}\"";
                    errors.Add(new MetaError(
                        $"field.object \"{obj.Name}.{field.Name}\" sets @flattenedColumnPrefix, but its @storage is {storageText}; " +
                        "only a @storage \"flattened\" value object puts its members' columns in the owning table. " +
                        "Set @storage \"flattened\", or remove @flattenedColumnPrefix.",
                        ErrorCode.ERR_FLATTENED_COLUMN_PREFIX_WITHOUT_FLATTENED_STORAGE,
                        Envelope: field.Source));
                }
                if (storage is null) continue;

                if (storage is string st && st == STORAGE_FLATTENED && field.ResolvedIsArray())
                {
                    errors.Add(new MetaError(
                        $"field \"{obj.Name}.{field.Name}\" sets @storage \"flattened\" with isArray=true; " +
                        "flattened storage requires a single nested value",
                        ErrorCode.ERR_STORAGE_FLATTENED_ARRAY,
                        Envelope: field.Source));
                }
            }
        }

        return errors.AsReadOnly();
    }

    // =========================================================================
    // Pass 8b: ValidateFieldMap
    //   field.map is an open-keyed map (IDictionary<string,V>) stored in a single
    //   jsonb column. Keys are always strings. The value type is set by EXACTLY ONE
    //   of @valueType (a scalar value subtype) or @objectRef (a value-object). This
    //   pass enforces that exactly-one-of rule and that @valueType (when set) names a
    //   known scalar subtype. Cross-port parity: TS validateFieldMap, Java
    //   validateFieldMap, Python _validate_field_map.
    //
    // Ported from validateFieldMap in
    // typescript/packages/metadata/src/loader/validation-passes.ts.
    // =========================================================================

    /// <summary>The scalar value subtypes a field.map's @valueType may name.</summary>
    private static readonly HashSet<string> MapScalarValueSubtypes = new(StringComparer.Ordinal)
    {
        FIELD_SUBTYPE_STRING,
        FIELD_SUBTYPE_INT,
        FIELD_SUBTYPE_LONG,
        FIELD_SUBTYPE_DOUBLE,
        FIELD_SUBTYPE_FLOAT,
        FIELD_SUBTYPE_DECIMAL,
        FIELD_SUBTYPE_BOOLEAN,
        FIELD_SUBTYPE_DATE,
        FIELD_SUBTYPE_TIME,
        FIELD_SUBTYPE_TIMESTAMP,
        FIELD_SUBTYPE_UUID,
    };

    public static IReadOnlyList<MetaError> ValidateFieldMap(MetaData root)
    {
        var errors = new List<MetaError>();

        foreach (var obj in root.OwnChildren().Where(c => c.Type == TYPE_OBJECT))
        {
            foreach (var field in obj.OwnChildren().Where(c => c.Type == TYPE_FIELD))
            {
                if (field.SubType != FIELD_SUBTYPE_MAP) continue;

                // ADR-0039: resolving — @valueType / @objectRef may be inherited via extends.
                var valueType = field.Attr(FIELD_ATTR_VALUE_TYPE);
                var hasValueType = valueType is string vt && vt.Length > 0;
                var objectRef = field.Attr(FIELD_ATTR_OBJECT_REF);
                var hasObjectRef = objectRef is string refStr && refStr.Length > 0;

                if (hasValueType == hasObjectRef)
                {
                    errors.Add(new MetaError(
                        $"field.map \"{obj.Name}.{field.Name}\" must set exactly one of @valueType " +
                        "(a scalar value subtype) or @objectRef (a value-object); " +
                        (hasValueType ? "both are set" : "neither is set"),
                        ErrorCode.ERR_BAD_ATTR_VALUE,
                        Envelope: field.Source));
                    continue;
                }

                if (hasValueType && !MapScalarValueSubtypes.Contains((string)valueType!))
                {
                    errors.Add(new MetaError(
                        $"field.map \"{obj.Name}.{field.Name}\" has @valueType \"{valueType}\" which is not " +
                        "a scalar value subtype (string/int/long/double/float/decimal/boolean/date/time/" +
                        "timestamp/uuid). For a value-object-valued map use @objectRef instead.",
                        ErrorCode.ERR_BAD_ATTR_VALUE,
                        Envelope: field.Source));
                }
            }
        }

        return errors.AsReadOnly();
    }

    // =========================================================================
    // Pass 14 (FR-017): ValidateRelationships — M:N slim-vocabulary rules.
    //
    // Deferred-resolution validation (runs after all files load + extends:
    // resolution, like origin paths), enforcing the cross-port M:N contract:
    //
    //   (a) @symmetric:true is valid only on a self-join (@objectRef == declaring
    //       entity). Otherwise ERR_BAD_ATTR_VALUE.
    //   (b) @symmetric and @sourceRefField are mutually exclusive -> ERR_BAD_ATTR_VALUE.
    //   (c) When @through is present (and the relationship is M:N): the named entity
    //       must exist and declare exactly two identity.reference children;
    //       @sourceRefField (if present) must match one of those references' FK
    //       fields -> ERR_INVALID_RELATIONSHIP.
    //   (d) @through / @symmetric are invalid on a non-M:N relationship
    //       (@cardinality != "many", or no @through) -> ERR_INVALID_RELATIONSHIP.
    //       @sourceRefField is also invalid there, EXCEPT on @cardinality: "one"
    //       (#368: it then names which of several identity.reference nodes onto
    //       the same target the relationship navigates).
    //
    // ADR-0039: resolving, not own-only (#368) — every rule above validates a
    // property of the relationship's OWN declaration (its attrs, plus for rule
    // (c) the @through target resolved against the root), so a relationship
    // inherited via extends must be validated wherever it's visible, or a child
    // entity that only SEES the relationship through inheritance could carry a
    // violation no pass ever examines. That makes an inherited, UNMODIFIED
    // relationship visited once per inheriting entity — checked once below
    // (keyed on the relationship node's own identity), not once per entity,
    // using the DECLARING entity (rel.Parent) rather than whichever entity's
    // effective view got there first for every piece of context a rule reads
    // (message text, @through's package per ADR-0042, rule (a)'s self-join
    // comparison). That keeps each check's result independent of which entity
    // triggered it, which is what makes "checked once" both sufficient and
    // correct. An override replaces the node in place (effective-children), so
    // it is never the same object as what it overrides and is never skipped
    // against it — a genuinely different declaration is always independently
    // checked.
    //
    // Ported from validateRelationships in
    // typescript/packages/metadata/src/loader/validation-passes.ts.
    // =========================================================================

    // ADR-0039: the junction's reference view uses the EFFECTIVE identities (own +
    // inherited via extends) via ReferenceIdentities() — the validator and the
    // runtime/codegen FK derivation (M2MDerivation) MUST agree on which references
    // count, so a junction defined through extends is treated identically here and
    // at resolution time. Mirrors TS _junctionReferences (validation-passes.ts:1293-1294),
    // which reads (junction as MetaObject).referenceIdentities().
    private static IReadOnlyList<MetaReferenceIdentity> JunctionReferences(MetaData junction) =>
        junction is MetaObject mo
            ? mo.ReferenceIdentities()
            : [];

    private static int CountJunctionReferences(MetaData junction) =>
        JunctionReferences(junction).Count;

    public static IReadOnlyList<MetaError> ValidateRelationships(MetaData root)
    {
        var errors = new List<MetaError>();

        // #368 — the inner loop below iterates the EFFECTIVE relationship set
        // (obj.Relationships(), resolving), so a relationship inherited unmodified
        // by N entities is reached N times. Its own attrs never change based on
        // who inherits it, so re-validating it more than once would report the
        // identical finding N times — pure noise. `checkedRels` is keyed on the
        // relationship NODE's own object identity: effective-children reuses the
        // super's child object in place for an unmodified inherited child, so the
        // same physical declaration IS the same object everywhere it's visible,
        // while an override replaces it with a genuinely different object
        // (correctly NOT deduped — a distinct declaration is a distinct finding).
        // Explicit ReferenceEqualityComparer — MetaData carries no Equals/
        // GetHashCode override today, but identity-keyed dedupe must not
        // silently degrade to value equality if one is added later.
        var checkedRels = new HashSet<MetaData>(ReferenceEqualityComparer.Instance);

        // ADR-0039: root has no super; OwnChildren()==Children(), but resolving
        // is still the correct default (mirrors the TS/Python root.children()).
        foreach (var obj in root.OwnChildren().Where(c => c.Type == TYPE_OBJECT).Cast<MetaObject>())
        {
            // ADR-0039: resolving — rule (d) (like rule (e)) must see a
            // relationship inherited via extends, not just this entity's own
            // declarations. `checkedRels` absorbs the resulting revisits.
            foreach (var rel in obj.Relationships())
            {
                if (!checkedRels.Add(rel)) continue;

                // Every rule below validates a property of the relationship's OWN
                // declaration (its attrs, plus for rule (c) the @through target), so
                // context — the entity name in messages, the package a bare @through
                // resolves in (ADR-0042), and rule (a)'s self-join comparison — is
                // always the entity that DECLARES `rel` (rel.Parent), never `obj`
                // (the entity whose effective view happened to reach it first). This
                // keeps the check's result independent of iteration order/
                // inheritance depth, which is what makes checking each node exactly
                // once correct.
                var declaringEntity = rel.Parent ?? obj;
                string referrerPkg = NamingRefs.EffectivePackage(declaringEntity);

                // ADR-0039: resolving — a relationship may inherit its M:N attrs via extends.
                var through = rel.Attr(RELATIONSHIP_ATTR_THROUGH);
                var sourceRefField = rel.Attr(RELATIONSHIP_ATTR_SOURCE_REF_FIELD);
                bool symmetric = rel.Attr(RELATIONSHIP_ATTR_SYMMETRIC) is true;
                var cardinality = rel.Attr(RELATIONSHIP_ATTR_CARDINALITY);
                var objectRef = rel.Attr(RELATIONSHIP_ATTR_OBJECT_REF);

                bool hasThrough = through is string ts && ts.Length > 0;
                bool hasSourceRefField = sourceRefField is string srs && srs.Length > 0;
                bool isMany = cardinality is string cs && cs == CARDINALITY_MANY;
                bool isM2M = hasThrough && isMany;
                bool isCardinalityOne = cardinality is string co && co == CARDINALITY_ONE;

                // NOTE: @objectRef existence resolution moved to the validation registry
                // (a declarative ReferenceDescriptor on relationship.* TypeDefinitions,
                // resolved by RegisteredValidation). The M:N rules below stay here for now.

                // Rule (d): M:N-only attrs on a non-M:N relationship.
                if (!isM2M)
                {
                    if (hasThrough)
                    {
                        errors.Add(new MetaError(
                            $"relationship \"{declaringEntity.Name}.{rel.Name}\" sets @{RELATIONSHIP_ATTR_THROUGH} but is not a M:N " +
                            $"relationship (requires @{RELATIONSHIP_ATTR_CARDINALITY}: \"{CARDINALITY_MANY}\").",
                            ErrorCode.ERR_INVALID_RELATIONSHIP,
                            Envelope: rel.Source));
                    }
                    // #368: @sourceRefField also disambiguates a `@cardinality: one`
                    // relationship when the entity holds more than one
                    // identity.reference onto the same target. Only the M:N
                    // *junction* reading is rejected here; rule (e) —
                    // ValidateOneSideReferenceResolution, below in this file —
                    // checks that it names a real local reference.
                    if (hasSourceRefField && !isCardinalityOne)
                    {
                        errors.Add(new MetaError(
                            $"relationship \"{declaringEntity.Name}.{rel.Name}\" sets @{RELATIONSHIP_ATTR_SOURCE_REF_FIELD} but is neither a M:N " +
                            $"relationship (requires @{RELATIONSHIP_ATTR_THROUGH} with @{RELATIONSHIP_ATTR_CARDINALITY}: \"{CARDINALITY_MANY}\") " +
                            $"nor a @{RELATIONSHIP_ATTR_CARDINALITY}: \"{CARDINALITY_ONE}\" relationship.",
                            ErrorCode.ERR_INVALID_RELATIONSHIP,
                            Envelope: rel.Source));
                    }
                    if (symmetric)
                    {
                        errors.Add(new MetaError(
                            $"relationship \"{declaringEntity.Name}.{rel.Name}\" sets @{RELATIONSHIP_ATTR_SYMMETRIC} but is not a M:N relationship.",
                            ErrorCode.ERR_INVALID_RELATIONSHIP,
                            Envelope: rel.Source));
                    }
                    continue;
                }

                // Rule (b): @symmetric and @sourceRefField are mutually exclusive.
                if (symmetric && hasSourceRefField)
                {
                    errors.Add(new MetaError(
                        $"relationship \"{declaringEntity.Name}.{rel.Name}\" sets both @{RELATIONSHIP_ATTR_SYMMETRIC} and " +
                        $"@{RELATIONSHIP_ATTR_SOURCE_REF_FIELD}; they are mutually exclusive.",
                        ErrorCode.ERR_BAD_ATTR_VALUE,
                        Envelope: rel.Source));
                }

                // Rule (a): @symmetric is valid only on a self-join (@objectRef == declaring entity).
                // ADR-0042: resolve @objectRef and compare NODE IDENTITY — a bare "Widget" in this
                // package is self, but an FQN "other::Widget" (a different same-short-name entity)
                // is NOT (comparing stripped short names would misclassify it).
                bool isSelfJoin = ReferenceEquals(NamingRefs.RefTarget(rel, RELATIONSHIP_ATTR_OBJECT_REF), declaringEntity);
                if (symmetric && !isSelfJoin)
                {
                    errors.Add(new MetaError(
                        $"relationship \"{declaringEntity.Name}.{rel.Name}\" sets @{RELATIONSHIP_ATTR_SYMMETRIC} but @{RELATIONSHIP_ATTR_OBJECT_REF} " +
                        $"\"{objectRef}\" is not the declaring entity \"{declaringEntity.Name}\"; @{RELATIONSHIP_ATTR_SYMMETRIC} is self-join-only.",
                        ErrorCode.ERR_BAD_ATTR_VALUE,
                        Envelope: rel.Source));
                }

                // Rule (c): @through must name an entity declaring exactly two identity.reference children.
                var junction = NamingRefs.RefTarget(rel, RELATIONSHIP_ATTR_THROUGH);
                if (junction is null)
                {
                    errors.Add(new MetaError(
                        $"relationship \"{declaringEntity.Name}.{rel.Name}\" @{RELATIONSHIP_ATTR_THROUGH} \"{through}\" does not resolve to an entity.",
                        ErrorCode.ERR_INVALID_RELATIONSHIP,
                        Envelope: ResolvedSource.From(rel.Source, $"{declaringEntity.Fqn()}::{rel.Name}", (string)through!)));
                    continue;
                }
                // A junction is a physical join table — it MUST be an object.entity. ADR-0046
                // lets a value carry navigation-only references, so value-purity no longer
                // implicitly guarantees a two-reference junction is an entity; assert it here.
                // (A value/projection has no table to join through.)
                if (junction.SubType != OBJECT_SUBTYPE_ENTITY)
                {
                    errors.Add(new MetaError(
                        $"relationship \"{declaringEntity.Name}.{rel.Name}\" @{RELATIONSHIP_ATTR_THROUGH} \"{through}\" resolves to " +
                        $"{junction.Type}.{junction.SubType}, not an entity — a junction is a persisted join table " +
                        "and must be object.entity.",
                        ErrorCode.ERR_INVALID_RELATIONSHIP,
                        Envelope: rel.Source));
                    continue;
                }
                int refCount = CountJunctionReferences(junction);
                if (refCount != 2)
                {
                    errors.Add(new MetaError(
                        $"relationship \"{declaringEntity.Name}.{rel.Name}\" @{RELATIONSHIP_ATTR_THROUGH} \"{through}\" must declare exactly two " +
                        $"identity.reference children (one per FK side); found {refCount}.",
                        ErrorCode.ERR_INVALID_RELATIONSHIP,
                        Envelope: rel.Source));
                    continue;
                }
                // @sourceRefField (if present) must identify exactly one of the junction's references.
                if (hasSourceRefField)
                {
                    var refs = JunctionReferences(junction);
                    var match = RelationshipReferences.MatchReferenceBySourceRefField(refs, (string)sourceRefField!);
                    if (match.Kind == RelationshipReferences.SourceRefFieldMatchKind.Ambiguous)
                    {
                        errors.Add(new MetaError(
                            $"relationship \"{declaringEntity.Name}.{rel.Name}\" @{RELATIONSHIP_ATTR_SOURCE_REF_FIELD} \"{sourceRefField}\" matches " +
                            $"multiple identity.reference nodes on junction \"{through}\" and cannot tell them apart. " +
                            $"Candidates: {RelationshipReferences.FormatReferenceCandidates(refs)}. Name a column only one of them has.",
                            ErrorCode.ERR_INVALID_RELATIONSHIP,
                            Envelope: rel.Source));
                    }
                    else if (match.Kind == RelationshipReferences.SourceRefFieldMatchKind.None)
                    {
                        errors.Add(new MetaError(
                            $"relationship \"{declaringEntity.Name}.{rel.Name}\" @{RELATIONSHIP_ATTR_SOURCE_REF_FIELD} \"{sourceRefField}\" does not match " +
                            $"any identity.reference FK field on junction \"{through}\". " +
                            $"Candidates: {RelationshipReferences.FormatReferenceCandidates(refs)}. Name a column only one of them has.",
                            ErrorCode.ERR_INVALID_RELATIONSHIP,
                            Envelope: rel.Source));
                    }
                }
            }
        }

        return errors.AsReadOnly();
    }

    // ---------------------------------------------------------------------------
    // Rule (e) — #368: a `@cardinality: one` relationship must resolve to exactly
    // one identity.reference. Two references onto the same target are
    // indistinguishable from the relationship's @objectRef alone, so the resolver
    // would silently emit the first one's FK column. ADR-0029 §5: ambiguity is a
    // load error naming the candidates.
    //
    // Registered alongside ValidateRelationships (the M:N slim-vocabulary pass,
    // above) — same deferred-resolution timing (after all files load + extends
    // resolution).
    //
    // Scope differs deliberately from rule (d) — in SUBJECT, not in which
    // relationships each pass walks (both walk the EFFECTIVE set; rule (d) is
    // no longer own-scoped, or an M:N declaration reached only via extends
    // would go unchecked). Rule (d) validates attrs that travel with the
    // relationship's OWN declaration (@through/@symmetric/@sourceRefField), so
    // it checks each declaration EXACTLY ONCE — deduped by node identity, and
    // reported against the entity that declares it — because those attrs don't
    // change meaning depending on who inherits the relationship. Rule (e)
    // instead validates whether THIS entity's reference set resolves the
    // relationship uniquely, which is a property of the EFFECTIVE entity, not of
    // wherever the relationship happens to be declared. A child entity that
    // extends a clean parent and adds a second identity.reference onto the same
    // target makes an INHERITED relationship ambiguous on the child even though
    // the parent (and the relationship's own declaration) are untouched — own-
    // scoping this pass would leave that case unchecked, and codegen/runtime
    // (which resolve against the effective entity) would silently drop the
    // relation. If a parent and a child are both genuinely ambiguous, both are
    // reported — two entities are broken, not one error duplicated. (No dedupe
    // here, unlike rule (d): rule (e)'s candidate set genuinely differs per entity.)
    // ---------------------------------------------------------------------------

    public static IReadOnlyList<MetaError> ValidateOneSideReferenceResolution(MetaRoot root)
    {
        var errors = new List<MetaError>();
        foreach (var obj in root.Objects())
        {
            // ADR-0039: resolving — see the scope note above: rule (e) checks THIS
            // entity's effective reference set against every relationship it can see,
            // including one only inherited via extends.
            foreach (var rel in obj.Relationships())
            {
                // ADR-0039: resolving — @cardinality/@objectRef may be inherited via extends.
                if (rel.Attr(RELATIONSHIP_ATTR_CARDINALITY) is not string cardinality || cardinality != CARDINALITY_ONE) continue;
                if (rel.Attr(RELATIONSHIP_ATTR_OBJECT_REF) is not string objectRef || objectRef.Length == 0) continue;

                var objectRefTarget = NamingRefs.RefTarget(rel, RELATIONSHIP_ATTR_OBJECT_REF);
                if (objectRefTarget is null) continue;
                var candidates = RelationshipReferences.ReferenceCandidatesFor(obj, objectRefTarget);

                var sourceRefField = rel.Attr(RELATIONSHIP_ATTR_SOURCE_REF_FIELD);
                string? declared = sourceRefField is string srf && srf.Length > 0 ? srf : null;

                if (declared is not null)
                {
                    // A declared @sourceRefField short-circuits the ladder at ANY
                    // candidate count — checked independently of
                    // RelationshipReferences.ResolveRelationshipReference, whose step 1
                    // ("exactly one candidate -> that one") would otherwise silently
                    // return the lone candidate even when it disagrees with the
                    // declared field. The author named a specific FK; it must pick
                    // exactly one candidate, never fall through to name pairing.
                    var match = RelationshipReferences.MatchReferenceBySourceRefField(candidates, declared);
                    if (match.Kind == RelationshipReferences.SourceRefFieldMatchKind.Matched) continue;
                    string msg = match.Kind == RelationshipReferences.SourceRefFieldMatchKind.Ambiguous
                        ? $"relationship \"{obj.Name}.{rel.Name}\" sets @{RELATIONSHIP_ATTR_SOURCE_REF_FIELD} " +
                          $"\"{declared}\", which matches {match.MatchCount} identity.reference nodes targeting " +
                          $"\"{objectRef}\" and cannot tell them apart. Candidates: " +
                          $"{RelationshipReferences.FormatReferenceCandidates(candidates)}. Name a column only one of them has."
                        : $"relationship \"{obj.Name}.{rel.Name}\" sets @{RELATIONSHIP_ATTR_SOURCE_REF_FIELD} " +
                          $"\"{declared}\", which names no identity.reference targeting \"{objectRef}\". " +
                          $"Candidates: {RelationshipReferences.FormatReferenceCandidates(candidates)}." +
                          (candidates.Count > 1 ? " Name a column only one of them has." : "");
                    errors.Add(new MetaError(
                        msg,
                        ErrorCode.ERR_INVALID_RELATIONSHIP,
                        Envelope: rel.Source));
                    continue;
                }

                // No @sourceRefField declared: ambiguity only exists with 2+
                // candidates — ResolveRelationshipReference's name-pairing step
                // (ladder step 3) decides.
                if (candidates.Count <= 1) continue;
                var resolved = RelationshipReferences.ResolveRelationshipReference(obj, rel.Name, objectRefTarget);
                if (resolved is not null) continue;

                errors.Add(new MetaError(
                    $"relationship \"{obj.Name}.{rel.Name}\" is ambiguous: \"{obj.Name}\" declares " +
                    $"{candidates.Count} identity.reference nodes targeting \"{objectRef}\" and the " +
                    "relationship name does not pair with exactly one. Candidates: " +
                    $"{RelationshipReferences.FormatReferenceCandidates(candidates)}. Set @{RELATIONSHIP_ATTR_SOURCE_REF_FIELD} to the FK field this " +
                    "relationship navigates.",
                    ErrorCode.ERR_INVALID_RELATIONSHIP,
                    Envelope: rel.Source));
            }
        }
        return errors.AsReadOnly();
    }

    // ---------------------------------------------------------------------------
    // Rule (f) — a M:N junction must PAIR: one identity.reference resolving to the
    // navigating entity, one to the @objectRef target.
    //
    // Rule (d) already checks that the junction declares exactly TWO references. It
    // never checked WHAT they point at, so a junction whose two references name some
    // other pair of entities loaded perfectly clean and then failed — differently —
    // in every port's codegen: TypeScript and C# warned and emitted no traversal
    // route (the endpoint simply 404s, with nothing in the build output a CI gate
    // would fail on), while Java, Kotlin and Python threw and failed the build. One
    // input, five contracts, and the quiet arm is the dangerous one.
    //
    // The check belongs HERE because the model is what is wrong, and because a
    // loader error is the only answer every port already agrees on. Both codegen
    // branches become unreachable for a model that loaded — see
    // M2MNavigationBuilder.Build's catch, whose comment now names this rule as the
    // real gate.
    //
    // It runs the REAL derivation (M2MDerivation.DeriveM2MFields) rather than
    // reimplementing the pairing, so the loader and the FK derivation cannot drift
    // apart — the same reason JunctionReferences above shares ReferenceIdentities()
    // with codegen. A parallel check would be a second opinion, and the defect
    // class being closed here is precisely "two parts of the pipeline disagree".
    //
    // Ported from validateM2MJunctionPairing in
    // typescript/packages/metadata/src/loader/validation-passes.ts.
    //
    // SCOPE mirrors codegen's own iteration exactly (M2MNavigationBuilder.For):
    // every CONCRETE, non-projection object crossed with its EFFECTIVE relationships.
    // That is not incidental —
    //   * per (entity, relationship), NOT deduped by declaration like rule (d):
    //     pairing is a property of the NAVIGATING entity. M2MDerivation accepts a
    //     junction reference naming either the declaring entity or the navigating
    //     one, so an inherited M:N can pair from one subtype and not another, and
    //     checking the declaration alone would both miss that and reject models
    //     codegen accepts.
    //   * abstract levels are skipped because their own declarations do not file —
    //     an abstract base's FK reaches a table only through a concrete descendant,
    //     whose own walk reaches this same relationship.
    //   * read-only projections are skipped because they never emit a navigation
    //     collection (IsReadOnlyProjection — own read-only source, no writable
    //     source; mirrors TS codegen-ts's isProjection, which the loader package
    //     cannot reach and so reproduces by source-kind rather than subType).
    // Widening past that set would fail builds codegen never had a problem with.
    // ---------------------------------------------------------------------------

    public static IReadOnlyList<MetaError> ValidateM2MJunctionPairing(MetaRoot root)
    {
        var errors = new List<MetaError>();
        foreach (var obj in root.Objects())
        {
            if (obj.IsAbstract) continue;
            if (obj.IsReadOnlyProjection()) continue;
            // ADR-0039: resolving — an M:N relationship may be reached only via extends.
            foreach (var rel in obj.Relationships())
            {
                if (rel.Attr(RELATIONSHIP_ATTR_CARDINALITY) is not string cardinality || cardinality != CARDINALITY_MANY) continue;
                if (rel.Attr(RELATIONSHIP_ATTR_THROUGH) is null) continue;
                try
                {
                    M2MDerivation.DeriveM2MFields(rel, obj, root);
                }
                catch (M2MDerivationException ex)
                {
                    // Rule (d) reports the malformed-junction cases it owns (missing
                    // @through, unresolvable @through, junction is not an entity,
                    // reference count != 2, an @sourceRefField matching no FK) against
                    // the DECLARING entity, and the derivation re-checks them. Reporting
                    // them again here — once per concrete subtype — would bury the
                    // pairing finding under duplicates of a diagnosis the author already
                    // has, so those are left to rule (d) and this rule speaks only where
                    // it is the sole witness.
                    if (IsJunctionShapeErrorOwnedByRuleD(rel, root)) continue;
                    errors.Add(new MetaError(
                        $"relationship \"{obj.Name}.{rel.Name}\" cannot be resolved through its " +
                        $"@{RELATIONSHIP_ATTR_THROUGH} junction: {ex.Message}. Without a reference to " +
                        $"\"{obj.Name}\" the junction rows cannot be filtered to this entity, so no " +
                        "traversal is derivable.",
                        ErrorCode.ERR_INVALID_RELATIONSHIP,
                        Envelope: rel.Source));
                }
            }
        }
        return errors.AsReadOnly();
    }

    /// <summary>
    /// True when the derivation's failure is one rule (d) already reports — a junction
    /// that is missing, unresolvable, or does not declare exactly two identity.reference
    /// children. Keyed on the SHAPE rather than on the message text: matching strings
    /// would make this silently stop de-duplicating the first time a message is
    /// reworded, and a gate keyed to prose breaks on the rewrite.
    /// </summary>
    private static bool IsJunctionShapeErrorOwnedByRuleD(MetaRelationship rel, MetaRoot root)
    {
        if (rel.Attr(RELATIONSHIP_ATTR_THROUGH) is not string through || through.Length == 0) return true;
        // Resolve exactly as rule (d) and M2MDerivation do — ADR-0042 via the single
        // NamingRefs.ResolveObjectRef matcher, referred from the DECLARING entity's
        // package. A second resolution rule here is what made this helper disagree
        // with the derivation and emit rule (d)'s finding a second time.
        var junction = NamingRefs.RefTarget(rel, RELATIONSHIP_ATTR_THROUGH) as MetaObject;
        if (junction is null) return true;
        if (junction.SubType != OBJECT_SUBTYPE_ENTITY) return true;
        if (CountJunctionReferences(junction) != 2) return true;
        if (rel.Attr(RELATIONSHIP_ATTR_SOURCE_REF_FIELD) is string sourceRefField && sourceRefField.Length > 0)
        {
            if (RelationshipReferences.MatchReferenceBySourceRefField(JunctionReferences(junction), sourceRefField).Kind
                != RelationshipReferences.SourceRefFieldMatchKind.Matched)
                return true;
        }
        return false;
    }

    // NOTE: identity.reference @references resolution moved to the validation registry
    // (a declarative ReferenceDescriptor with dottedFieldPath on the identity.reference
    // TypeDefinition, resolved by RegisteredValidation).

    // =========================================================================
    // Pass 9: ValidateTemplatePayloadRefs
    //   - @payloadRef must resolve to a known object in the model -> ERR_INVALID_TEMPLATE
    //   - every @requiredSlots entry must be a field on that payload -> ERR_INVALID_TEMPLATE
    //
    // Pure metadata cross-references (no provider, no I/O) — the load-time half of
    // the prompt drift guarantee (FR-004). Ported from validateTemplatePayloadRefs
    // in typescript/packages/metadata/src/loader/validation-passes.ts.
    // =========================================================================

    public static IReadOnlyList<MetaError> ValidateTemplatePayloadRefs(MetaData root)
    {
        var errors = new List<MetaError>();

        // #210 — one visited set for the whole pass: a payload shared by N templates
        // is walked (and any bad nested target reported) exactly once.
        var nestedVisited = new HashSet<MetaData>();
        foreach (var tmpl in root.OwnChildren().Where(c => c.Type == TYPE_TEMPLATE))
        {
            // --- @kind / textRef / email part-ref cross-field rules ---
            // template.output is either a document (@kind absent/"document" → @textRef
            // required) or an email (@kind="email" → @subjectRef + @htmlBodyRef required,
            // @textRef unused). template.prompt always requires @textRef (the renderable
            // body). Closed-enum membership of @kind is enforced by the AllowedValues
            // schema pass (ERR_BAD_ATTR_VALUE); here we only enforce conditional ref
            // presence. Mirrors TS validateTemplatePayloadRefs / Java validateTemplateNode.
            // ADR-0039: resolving — a template may inherit its refs/attrs (@kind /
            // @textRef / @subjectRef / @htmlBodyRef / @payloadRef / @requiredSlots)
            // from an abstract base via extends (TS validation-passes.ts:169-253).
            // Consistent with the merged codegen template-extends decision.
            if (tmpl.SubType == TEMPLATE_SUBTYPE_OUTPUT)
            {
                if (tmpl.Attr(TEMPLATE_ATTR_KIND) as string == TEMPLATE_KIND_EMAIL)
                {
                    if (tmpl.Attr(TEMPLATE_ATTR_SUBJECT_REF) is not string)
                        errors.Add(new MetaError(
                            $"template \"{tmpl.Name}\" @kind \"email\" requires @subjectRef",
                            ErrorCode.ERR_INVALID_TEMPLATE, Envelope: tmpl.Source));
                    if (tmpl.Attr(TEMPLATE_ATTR_HTML_BODY_REF) is not string)
                        errors.Add(new MetaError(
                            $"template \"{tmpl.Name}\" @kind \"email\" requires @htmlBodyRef",
                            ErrorCode.ERR_INVALID_TEMPLATE, Envelope: tmpl.Source));
                }
                else
                {
                    // @kind absent or "document" → require @textRef so a document is
                    // never bodyless. (An out-of-enum @kind is separately flagged by
                    // the AllowedValues schema pass.)
                    if (tmpl.Attr(TEMPLATE_ATTR_TEXT_REF) is not string)
                        errors.Add(new MetaError(
                            $"template \"{tmpl.Name}\" @kind \"document\" requires @textRef",
                            ErrorCode.ERR_INVALID_TEMPLATE, Envelope: tmpl.Source));
                }
            }
            else if (tmpl.SubType == TEMPLATE_SUBTYPE_PROMPT)
            {
                // template.prompt always carries a renderable body via @textRef.
                if (tmpl.Attr(TEMPLATE_ATTR_TEXT_REF) is not string)
                    errors.Add(new MetaError(
                        $"template \"{tmpl.Name}\" requires @textRef",
                        ErrorCode.ERR_INVALID_TEMPLATE, Envelope: tmpl.Source));
            }

            if (tmpl.Attr(TEMPLATE_ATTR_PAYLOAD_REF) is not string payloadRef) continue;

            // ADR-0042 — a bare @payloadRef resolves in the template's package (else root-level);
            // an FQN resolves exactly. Shares the single NamingRefs.ResolveObjectRef matcher.
            // #210 — a template-level payload target widened to object.value OR a
            // sourceless object.projection (a SOURCED projection stays illegal).
            var payload = NamingRefs.RefTarget(tmpl, TEMPLATE_ATTR_PAYLOAD_REF);
            if (payload is null || !IsLegalPayloadTarget(payload))
            {
                // FR5d — @payloadRef is a reference; emit format=resolved with
                // referrer = template FQN, target = the unresolved payloadRef.
                errors.Add(new MetaError(
                    $"template \"{tmpl.Name}\" @payloadRef \"{payloadRef}\" does not resolve to an object.value or sourceless object.projection at root",
                    ErrorCode.ERR_INVALID_TEMPLATE,
                    Envelope: ResolvedSource.From(tmpl.Source, tmpl.Fqn(), payloadRef)));
                continue;
            }

            // #210 — nested payload targets stay value-only (see the helper's doctrine).
            CheckNestedPayloadRefsValueOnly(payload, root, errors, nestedVisited);

            // A prompt sends its payload to an LLM: no field of it may be, or be copied from, a credential.
            if (tmpl.SubType == TEMPLATE_SUBTYPE_PROMPT)
            {
                foreach (var (path, credential) in CredentialsReachedBy(payload, root))
                    errors.Add(new MetaError(
                        $"template \"{tmpl.Name}\" @payloadRef \"{payloadRef}\" reaches the credential field \"{credential}\" " +
                        $"at \"{path}\": a secret field cannot be sent to an LLM in a declared prompt. " +
                        $"Take \"{path}\" out of the payload.",
                        ErrorCode.ERR_PROMPT_PAYLOAD_CREDENTIAL,
                        Envelope: ResolvedSource.From(tmpl.Source, tmpl.Fqn(), $"{payloadRef}.{path}")));
            }

            // ADR-0052 — @responseRef obeys the SAME target rule as @payloadRef. It had no
            // check at all in this port while TypeScript validated it, so a @responseRef naming
            // an object.entity loaded clean here and failed there — and, once ADR-0052 made the
            // inbound codegen tier key on it, produced a parser bound to a record the payload
            // tier would not emit (uncompilable generated C#). Codegen now also fails closed,
            // but a mistake this cheap to make belongs at the loader, where every port sees it.
            // ADR-0039: resolving — a template may inherit @responseRef via extends.
            if (tmpl.Attr(TEMPLATE_ATTR_RESPONSE_REF) is string responseRef)
            {
                var resVo = NamingRefs.RefTarget(tmpl, TEMPLATE_ATTR_RESPONSE_REF);
                if (resVo is null || !IsLegalPayloadTarget(resVo))
                {
                    errors.Add(new MetaError(
                        $"template \"{tmpl.Name}\" @responseRef \"{responseRef}\" does not resolve to an object.value or sourceless object.projection at root",
                        ErrorCode.ERR_INVALID_TEMPLATE,
                        Envelope: ResolvedSource.From(tmpl.Source, tmpl.Fqn(), responseRef)));
                }
                else
                {
                    // #210 — the response closure's nested targets stay value-only too.
                    CheckNestedPayloadRefsValueOnly(resVo, root, errors, nestedVisited);
                }
            }

            // Use Children() (effective) so inherited payload fields are visible.
            var fieldNames = new HashSet<string>(
                payload.Children().Where(c => c.Type == TYPE_FIELD).Select(f => f.Name),
                StringComparer.Ordinal);

            // ADR-0039: resolving — @requiredSlots may be inherited via extends (TS validation-passes.ts:253).
            IEnumerable<string> slotList = tmpl.Attr(TEMPLATE_ATTR_REQUIRED_SLOTS) switch
            {
                IReadOnlyList<string> ss => ss,
                IReadOnlyList<object?> os => os.OfType<string>(),
                string s => [s],
                _ => [],
            };
            foreach (var slot in slotList)
            {
                if (!fieldNames.Contains(slot))
                    // FR5d — @requiredSlots is a field-on-payload reference;
                    // emit format=resolved with referrer = template FQN,
                    // target = `payloadRef.slot` (the dotted ref that did not
                    // resolve to a payload field).
                    errors.Add(new MetaError(
                        $"template \"{tmpl.Name}\" @requiredSlots \"{slot}\" is not a field on payload " +
                        $"\"{payloadRef}\". Available fields: {string.Join(", ", fieldNames)}",
                        ErrorCode.ERR_INVALID_TEMPLATE,
                        Envelope: ResolvedSource.From(tmpl.Source, tmpl.Fqn(), $"{payloadRef}.{slot}")));
            }
        }

        return errors.AsReadOnly();
    }

    /// <summary>
    /// #210 — a template-level payload target (@payloadRef / @responseRef) is an
    /// object.value OR a SOURCELESS object.projection. "Sourceless" is the #248
    /// persistability contract: no declared/inherited source.rdb child (a concrete
    /// projection cannot inherit one — ERR_PROJECTION_INHERITED_SOURCE — so for a
    /// concrete projection this is simply "no own source"). Mirrors the TS
    /// _isLegalPayloadTarget.
    /// </summary>
    private static bool IsLegalPayloadTarget(MetaData obj)
    {
        if (obj.SubType == OBJECT_SUBTYPE_VALUE) return true;
        if (obj.SubType != OBJECT_SUBTYPE_PROJECTION) return false;
        // ADR-0039: resolving — a source.rdb anywhere in the extends chain binds the
        // projection to a backing store, which disqualifies it as a payload shape.
        return !obj.Children().Any(c => c is MetaSource { IsRdb: true });
    }

    /// <summary>
    /// #210 (carried forward from the #219/ADR-0044 adjudication) — NESTED payload
    /// targets stay value-only: every field.object @objectRef reachable from a
    /// template-level payload target must resolve to an object.value. The
    /// template-level widen (sourceless projections) deliberately does NOT extend
    /// to nested targets. Dangling refs are NOT reported here — the registry-derived
    /// @objectRef resolution check already owns that failure. Mirrors the TS
    /// _checkNestedPayloadRefsValueOnly. <paramref name="visited"/> is shared across
    /// the WHOLE pass (all templates), so a bad nested target reachable from two
    /// templates reports ONCE — matching Java's throw-on-first single-error behavior.
    /// </summary>
    private static void CheckNestedPayloadRefsValueOnly(
        MetaData payload, MetaData root, List<MetaError> errors, HashSet<MetaData> visited)
    {
        if (!visited.Add(payload)) return;
        // ADR-0039: resolving — a payload shape may inherit fields via extends.
        foreach (var field in payload.Children().Where(c => c.Type == TYPE_FIELD))
        {
            if (field.SubType != FIELD_SUBTYPE_OBJECT) continue;
            // ADR-0039: resolving — @objectRef may be inherited via extends.
            if (field.Attr(FIELD_ATTR_OBJECT_REF) is not string @ref || @ref == "") continue;
            // ADR-0042: a bare ref resolves in the DECLARING owner's package (an
            // inherited field resolves in the package that declared it).
            var target = NamingRefs.RefTarget(field, FIELD_ATTR_OBJECT_REF);
            if (target is null) continue; // dangling — reported by the @objectRef resolution check
            if (target.SubType != OBJECT_SUBTYPE_VALUE)
            {
                errors.Add(new MetaError(
                    $"payload '{payload.Fqn()}' field '{field.Name}' @objectRef '{@ref}' resolves to " +
                    $"{TYPE_OBJECT}.{target.SubType} — a nested payload target must be an object.value " +
                    "(template-level refs may also target a sourceless object.projection, nested refs " +
                    "may not) (#210, ADR-0028, ADR-0044)",
                    ErrorCode.ERR_SUBTYPE_RULE_VIOLATION, Envelope: field.Source));
                continue;
            }
            CheckNestedPayloadRefsValueOnly(target, root, errors, visited);
        }
    }

    // =========================================================================
    // Authoring guard — enum vocabularies ambiguous under @normalize: strip.
    //   WARN_ENUM_NORMALIZE_AMBIGUOUS
    // Mirrors TS core/field/validate-enum-normalize-ambiguity.ts.
    //
    // `strip` (the DEFAULT) upper-cases and keeps only [A-Z0-9], erasing every
    // separator. That is what makes "SOCIAL-ATTACK" match SOCIAL_ATTACK — desired.
    // But it also collapses a DELIMITED value into one token, and if that token
    // equals another member the extract engine coerces it SUCCESSFULLY:
    //   values = {READ, WRITE, READWRITE};  input "read|write"  ->  READWRITE
    // reported EXTRACTED, not MALFORMED — a plausible wrong value.
    //
    // WARNING, not error: such a vocabulary is legal and unambiguous for exact
    // matching. `collapse` folds only [\s_-]+ and `none` folds nothing, so neither
    // can merge tokens across a delimiter like "|" — both are skipped.
    // =========================================================================

    /// <summary>
    /// `strip` normalization: ASCII fold (a-z -> A-Z), then keep only [A-Z0-9].
    /// Mirrors Normalize.STRIP exactly — note the manual ASCII fold rather than
    /// ToUpperInvariant(): the engine's Normalize.asciiUpper is deliberately ASCII-only,
    /// and locale uppercasing diverges on non-ASCII input (C# leaves "ß" alone where
    /// JS/Python/Java expand it to "SS"). Unreachable for legal metadata (enum members
    /// are ASCII identifiers), but an identical fold is what makes "mirrors STRIP" true.
    /// </summary>
    private static string StripNormalize(string s)
    {
        var sb = new System.Text.StringBuilder(s.Length);
        foreach (var ch in s)
        {
            if (ch >= 'a' && ch <= 'z') sb.Append((char)(ch - 32));
            else if ((ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9')) sb.Append(ch);
        }
        return sb.ToString();
    }

    /// <summary>
    /// Word-break: can <paramref name="target"/> be segmented into two or more dictionary
    /// entries? Returns the member names in order, or null. Word-break rather than a pairwise
    /// scan so a three-way collision (A + B + C == ABC) is caught too.
    /// </summary>
    private static List<string>? SegmentInto(string target, List<(string Member, string Stripped)> dict)
    {
        int n = target.Length;
        var best = new List<string>?[n + 1];
        best[0] = new List<string>();
        for (int i = 0; i < n; i++)
        {
            var prefix = best[i];
            if (prefix is null) continue;
            foreach (var (member, stripped) in dict)
            {
                int end = i + stripped.Length;
                if (end > n || string.CompareOrdinal(target, i, stripped, 0, stripped.Length) != 0) continue;
                var cand = new List<string>(prefix) { member };
                var cur = best[end];
                if (cur is null || cand.Count < cur.Count) best[end] = cand;
            }
        }
        var full = best[n];
        // Two or more segments: a single-segment match is just another member that strips
        // to the same string — a different (duplicate) concern.
        return (full is not null && full.Count >= 2) ? full : null;
    }

    /// <summary>
    /// Effective @normalize for an enum field: own/inherited → owning object → default.
    /// The bool says whether the mode was AUTHORED, so the warning does not tell an
    /// author "(the default)" about a value they set deliberately.
    /// </summary>
    private static (string Mode, bool Explicit) EffectiveNormalizeMode(MetaData field)
    {
        // ADR-0039: resolving accessor — an enum extending an abstract enum must see the
        // super's @normalize.
        if (field.Attr(FIELD_ATTR_NORMALIZE) is string own) return (own, true);
        var parent = field.Parent;
        if (parent is not null && parent.Type == TYPE_OBJECT
            && parent.Attr(FIELD_ATTR_NORMALIZE) is string objMode)
        {
            return (objMode, true);
        }
        return (NORMALIZE_DEFAULT, false);
    }

    public static IReadOnlyList<LoaderWarning> ValidateEnumNormalizeAmbiguity(MetaData root)
    {
        var warnings = new List<LoaderWarning>();
        VisitEnumNormalizeAmbiguity(root, warnings);
        return warnings;
    }

    private static void VisitEnumNormalizeAmbiguity(MetaData node, List<LoaderWarning> warnings)
    {
        if (node.Type == TYPE_FIELD && node.SubType == FIELD_SUBTYPE_ENUM)
        {
            // ADR-0039 sanctioned own: check the vocabulary DECLARED here. A concrete enum
            // inheriting @values shares the super's member set, already checked at the super —
            // one hazard yields one warning, not one per referring field.
            var ownValues = node.OwnAttr(FIELD_ATTR_VALUES);
            if (ownValues is System.Collections.IEnumerable rawEnum && ownValues is not string)
            {
                var members = new List<string>();
                foreach (var o in rawEnum) members.Add(o?.ToString() ?? string.Empty);
                var normalize = EffectiveNormalizeMode(node);
                if (members.Count > 1 && normalize.Mode == NORMALIZE_DEFAULT)
                {
                    var entries = members.Select(m => (Member: m, Stripped: StripNormalize(m))).ToList();
                    for (int i = 0; i < entries.Count; i++)
                    {
                        var self = entries[i];
                        if (self.Stripped.Length == 0) continue; // e.g. "_" — nothing to collide with
                        // Exclude self BY INDEX, not by value: two distinct members can strip
                        // to the same string, which is a separate (duplicate) concern.
                        var others = entries.Where((_, j) => j != i)
                                            .Where(e => e.Stripped.Length > 0).ToList();
                        var seg = SegmentInto(self.Stripped, others);
                        if (seg is not null)
                        {
                            var plus = string.Join(" + ", seg.Select(s => $"'{s}'"));
                            var delimited = string.Join("|", seg.Select(s => s.ToLowerInvariant()));
                            warnings.Add(new LoaderWarning(
                                Code: WarningCodes.WARN_ENUM_NORMALIZE_AMBIGUOUS,
                                Message:
                                    $"field.enum \"{node.Name}\" member '{self.Member}' is the " +
                                    $"concatenation of {plus} under @{FIELD_ATTR_NORMALIZE}: " +
                                    $"'{NORMALIZE_DEFAULT}'{(normalize.Explicit ? "" : " (the default)")}, which erases " +
                                    $"separators. A delimited value such as \"{delimited}\" would coerce " +
                                    $"silently to '{self.Member}' and be reported as extracted rather " +
                                    $"than malformed. Set @{FIELD_ATTR_NORMALIZE}: " +
                                    "'collapse' on this field if it can receive delimited input.",
                                Source: node.Source));
                            break; // one warning per declaring node
                        }
                    }
                }
            }
        }
        // ADR-0039 sanctioned own: structural walk of what each node declares.
        foreach (var child in node.OwnChildren()) VisitEnumNormalizeAmbiguity(child, warnings);
    }

    /// <summary>
    /// ERR_ENUM_NORMALIZE_COLLISION — two declared members of one enum fold to the SAME key
    /// under <c>@normalize: strip</c> (e.g. READ_ONLY and READONLY), so one is unreachable and a
    /// reply naming it coerces to the other. An ERROR (the vocabulary itself is ambiguous);
    /// <c>collapse</c> / <c>none</c> are not gated. Mirrors the TS reference.
    /// </summary>
    public static IReadOnlyList<MetaError> ValidateEnumNormalizeCollision(MetaData root)
    {
        var errors = new List<MetaError>();
        VisitEnumNormalizeCollision(root, errors);
        return errors;
    }

    private static void VisitEnumNormalizeCollision(MetaData node, List<MetaError> errors)
    {
        if (node.Type == TYPE_FIELD && node.SubType == FIELD_SUBTYPE_ENUM)
        {
            // ADR-0039 sanctioned own: the vocabulary DECLARED here; an inheriting enum
            // shares the super's set, already checked there.
            var ownValues = node.OwnAttr(FIELD_ATTR_VALUES);
            if (ownValues is System.Collections.IEnumerable rawEnum && ownValues is not string)
            {
                var members = new List<string>();
                foreach (var o in rawEnum) members.Add(o?.ToString() ?? string.Empty);
                var normalize = EffectiveNormalizeMode(node);
                if (members.Count > 1 && normalize.Mode == NORMALIZE_DEFAULT)
                {
                    var byKey = new Dictionary<string, List<string>>();
                    var order = new List<string>();
                    foreach (var m in members)
                    {
                        var key = StripNormalize(m);
                        if (key.Length == 0) continue;
                        if (!byKey.TryGetValue(key, out var list))
                        {
                            byKey[key] = list = new List<string>();
                            order.Add(key);
                        }
                        // Distinct members only: an exact duplicate is ERR_BAD_ATTR_VALUE's job.
                        if (!list.Contains(m)) list.Add(m);
                    }
                    foreach (var key in order)
                    {
                        var distinct = byKey[key];
                        if (distinct.Count < 2) continue;
                        var listed = string.Join(", ", distinct.Select(d => $"'{d}'"));
                        errors.Add(new MetaError(
                            $"field.enum \"{node.Name}\" members {listed} all normalize to '{key}' under " +
                            $"@{FIELD_ATTR_NORMALIZE}: '{NORMALIZE_DEFAULT}'{(normalize.Explicit ? "" : " (the default)")}, " +
                            "which upper-cases and deletes everything outside A-Z0-9, so a reply naming one of " +
                            "them is indistinguishable from the others. Rename the members so they differ after " +
                            $"that fold, or set @{FIELD_ATTR_NORMALIZE}: 'collapse' (keeps '_' distinct) or " +
                            "'none' (exact match) on this field.",
                            ErrorCode.ERR_ENUM_NORMALIZE_COLLISION,
                            Envelope: node.Source));
                        break; // one error per declaring node
                    }
                }
            }
        }
        // ADR-0039 sanctioned own: structural walk of what each node declares.
        foreach (var child in node.OwnChildren()) VisitEnumNormalizeCollision(child, errors);
    }

    // =========================================================================
    // FR-037 R1 — field-level @mutability cross-attribute rules.
    //   ERR_MUTABILITY_AUTOSET_CONFLICT / ERR_MUTABILITY_DOWNGRADE /
    //   ERR_READONLY_ASSIGNED_PRIMARY / WARN_MUTABILITY_VALUE_OBJECT /
    //   WARN_MUTABILITY_READONLY_HOST
    // Mirrors TS core/field/validate-field-mutability.ts.
    // =========================================================================

    /// <summary>Result of the FR-037 R1 @mutability validation pass.</summary>
    public sealed record MutabilityValidationResult(
        IReadOnlyList<MetaError> Errors,
        IReadOnlyList<LoaderWarning> Warnings);

    /// <summary>
    /// A field's EFFECTIVE mutability mode — RESOLVING (ADR-0039), so a concrete
    /// field inheriting from an abstract parent sees the parent's declaration.
    /// Absent =&gt; readWrite. THE accessor every consumer should use.
    /// </summary>
    public static string FieldMutability(MetaField field)
    {
        var v = field.Attr(FIELD_ATTR_MUTABILITY) as string;
        return v != null && MUTABILITY_MODES.Contains(v)
            ? v
            : MUTABILITY_READ_WRITE;
    }

    /// <summary>True when nothing may write this field.</summary>
    public static bool IsReadOnlyMutability(MetaField field) =>
        FieldMutability(field) == MUTABILITY_READ_ONLY;

    /// <summary>True when the field is settable on create but frozen thereafter.</summary>
    public static bool IsWriteOnceMutability(MetaField field) =>
        FieldMutability(field) == MUTABILITY_WRITE_ONCE;

    /// <summary>The mode a node DECLARED (own), or null when it declared none.</summary>
    private static string? DeclaredMutability(MetaField field)
    {
        // ADR-0039 sanctioned own: the downgrade rule needs the EXPLICIT mode on THIS
        // node — resolving would report a child's own value back at itself, and would
        // warn on a value object that merely INHERITED the mode.
        var v = field.OwnAttr(FIELD_ATTR_MUTABILITY) as string;
        return v != null && MUTABILITY_MODES.Contains(v) ? v : null;
    }

    /// <summary>Rank on the tightening order. Declaration order IS the order, so
    /// "may only tighten" is an index comparison rather than a lookup table.</summary>
    private static int MutabilityRank(string mode) =>
        Array.IndexOf(MUTABILITY_MODES, mode);

    public static MutabilityValidationResult ValidateFieldMutability(MetaData root)
    {
        var errors = new List<MetaError>();
        var warnings = new List<LoaderWarning>();

        foreach (var obj in root.OwnChildren().Where(c => c.Type == TYPE_OBJECT))
        {
            bool isValueObject = obj.SubType == OBJECT_SUBTYPE_VALUE;
            bool hostNeverWritten = IsWriteHostReadOnly(obj);
            var ownFields = obj.OwnChildren().Where(c => c.Type == TYPE_FIELD).Cast<MetaField>().ToList();
            // ADR-0039: resolving — the coherence rules read the EFFECTIVE tree, since
            // an inherited mode binds exactly as hard as a declared one.
            var allFields = obj.Children().Where(c => c.Type == TYPE_FIELD).Cast<MetaField>().ToList();

            foreach (var ownField in ownFields)
            {
                var ownMode = DeclaredMutability(ownField);

                // 1) WARN_MUTABILITY_VALUE_OBJECT — a non-default mode DECLARED on a
                //    value's own field. Advisory: a value has no persistence semantics.
                if (isValueObject && ownMode != null && ownMode != MUTABILITY_READ_WRITE)
                {
                    warnings.Add(new LoaderWarning(
                        Code: WarningCodes.WARN_MUTABILITY_VALUE_OBJECT,
                        Message:
                            $"field \"{ownField.Name}\" on object.value \"{obj.Name}\" declares " +
                            $"@mutability: \"{ownMode}\"; value objects have no persistence semantics, " +
                            "so the write contract is advisory (codegen may use it for record/struct " +
                            "treatment).",
                        Source: ownField.Source));
                }

                // 2) ERR_MUTABILITY_DOWNGRADE — a subtype may TIGHTEN an inherited mode,
                //    never loosen it. Rank comparison over the declaration order.
                if (ownMode != null)
                {
                    var inherited = InheritedMutabilityField(obj, ownField.Name);
                    var inheritedMode = inherited != null ? DeclaredMutability(inherited) : null;
                    if (inheritedMode != null && MutabilityRank(ownMode) < MutabilityRank(inheritedMode))
                    {
                        errors.Add(new MetaError(
                            $"field \"{ownField.Name}\" on \"{obj.Name}\" sets @mutability: " +
                            $"\"{ownMode}\", but its extends-chain parent declares " +
                            $"\"{inheritedMode}\". A subtype may only TIGHTEN an inherited mode " +
                            $"({string.Join(" < ", MUTABILITY_MODES)}), never loosen " +
                            "it (FR-037 R1).",
                            ErrorCode.ERR_MUTABILITY_DOWNGRADE,
                            Envelope: ownField.Source));
                    }
                }
            }

            foreach (var f in allFields)
            {
                var mode = FieldMutability(f);

                // 3) ERR_MUTABILITY_AUTOSET_CONFLICT — @autoSet with a non-readWrite mode.
                //    Both arms: readOnly (representable-but-unvalidated in the boolean era)
                //    and writeOnce (new). @autoSet means the SERVER supplies the value, so
                //    constraining who ELSE may write it is contradictory, not additive.
                if (mode != MUTABILITY_READ_WRITE
                    && f.Attr(FIELD_ATTR_AUTO_SET) != null)
                {
                    errors.Add(new MetaError(
                        $"field \"{f.Name}\" on \"{obj.Name}\" declares @autoSet together with " +
                        $"@mutability: \"{mode}\". @autoSet already means the SERVER supplies the " +
                        "value; @mutability says who may write it. Drop @mutability (an @autoSet " +
                        "field is already excluded from every input shape) or drop @autoSet " +
                        "(FR-037 R1).",
                        ErrorCode.ERR_MUTABILITY_AUTOSET_CONFLICT,
                        Envelope: f.Source));
                }

                // 5) WARN_MUTABILITY_READONLY_HOST — writeOnce on a host nothing writes.
                //    Benign: the declaration is inert, not wrong, and a projection may
                //    legitimately inherit it from the entity it extends.
                if (mode == MUTABILITY_WRITE_ONCE && hostNeverWritten)
                {
                    warnings.Add(new LoaderWarning(
                        Code: WarningCodes.WARN_MUTABILITY_READONLY_HOST,
                        Message:
                            $"field \"{f.Name}\" on \"{obj.Name}\" declares @mutability: " +
                            "\"writeOnce\", but its host is never written (a projection, or a " +
                            "read-only source @kind). The declaration is inert — nothing creates a " +
                            "row here for it to be settable on.",
                        Source: f.Source));
                }
            }

            // 4) ERR_READONLY_ASSIGNED_PRIMARY — readOnly on an ASSIGNED primary key.
            //    Note what is NOT here: writeOnce on an assigned key is legal, and is the
            //    natural declaration for one. That asymmetry is why this code keeps its
            //    readOnly-specific name.
            if (!isValueObject)
            {
                var assigned = PrimaryAssignedFieldNames(obj);
                if (assigned.Count > 0)
                {
                    foreach (var f in allFields)
                    {
                        if (!assigned.Contains(f.Name)) continue;
                        if (!IsReadOnlyMutability(f)) continue;
                        errors.Add(new MetaError(
                            $"field \"{f.Name}\" on \"{obj.Name}\" is @mutability: \"readOnly\" " +
                            "AND the target of identity.primary with @generation: \"assigned\"; the " +
                            "application has no path to populate the identity value. Use " +
                            "@mutability: \"writeOnce\" if the intent is \"set once on create, never " +
                            "changed\" (FR-037 R1).",
                            ErrorCode.ERR_READONLY_ASSIGNED_PRIMARY,
                            Envelope: f.Source));
                    }
                }
            }
        }

        return new MutabilityValidationResult(errors.AsReadOnly(), warnings.AsReadOnly());
    }

    /// <summary>True when no write path reaches this object: an object.projection, or
    /// an object whose every relational (source.rdb) source is a read-only @kind.</summary>
    private static bool IsWriteHostReadOnly(MetaData obj)
    {
        if (obj.SubType == OBJECT_SUBTYPE_PROJECTION) return true;
        // ADR-0039: resolving — a source may be inherited via extends.
        var sources = obj.Children().OfType<MetaSource>().Where(s => s.SubType == SOURCE_SUBTYPE_RDB).ToList();
        return sources.Count > 0 && sources.All(src => src.IsReadOnly());
    }

    private static MetaField? InheritedMutabilityField(MetaData obj, string name)
    {
        var cursor = obj.SuperData;
        while (cursor != null)
        {
            // ADR-0039 sanctioned own: super-chain walk reading each level's OWN fields
            // to find the DECLARING node (the comparison needs its own mode).
            var f = cursor.OwnChildren()
                .FirstOrDefault(c => c.Type == TYPE_FIELD && c.Name == name) as MetaField;
            if (f != null) return f;
            cursor = cursor.SuperData;
        }
        return null;
    }

    private static HashSet<string> PrimaryAssignedFieldNames(MetaData obj)
    {
        var outNames = new HashSet<string>();
        foreach (var id in obj.Children().OfType<MetaIdentity>())
        {
            if (!id.IsPrimary()) continue;
            // ADR-0039: resolving — an identity may inherit @generation / @fields via extends.
            if (id.Attr(IDENTITY_ATTR_GENERATION) as string != GENERATION_ASSIGNED) continue;
            foreach (var fn in id.Fields) outNames.Add(fn);
        }
        return outNames;
    }

    // =========================================================================
    // FR-014 — TPH discriminator cross-attribute rules.
    //   ERR_DISCRIMINATOR_FIELD_NOT_FOUND / _VALUE_DUPLICATE / _VALUE_MISSING /
    //   _VALUE_TYPE_MISMATCH. Mirrors TS core/object/validate-discriminator.ts.
    // =========================================================================

    private static readonly HashSet<string> NumericDiscriminatorSubtypes = new()
    {
        FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG,
    };

    public static IReadOnlyList<MetaError> ValidateDiscriminator(MetaData root)
    {
        var errors = new List<MetaError>();
        var entities = root.OwnChildren()
            .Where(c => c.Type == TYPE_OBJECT && c.SubType == OBJECT_SUBTYPE_ENTITY)
            .ToList();

        // Pass 1: @discriminator name resolution (own + inherited fields).
        foreach (var obj in entities)
        {
            if (obj.OwnAttr(OBJECT_ATTR_DISCRIMINATOR) is not string disc || disc.Length == 0) continue;
            if (FindFieldOnEntity(obj, disc) == null)
            {
                errors.Add(new MetaError(
                    $"object.entity \"{obj.Name}\" @discriminator: \"{disc}\" does not name a field on " +
                    "this entity (checked own children and the extends chain)",
                    ErrorCode.ERR_DISCRIMINATOR_FIELD_NOT_FOUND,
                    Envelope: obj.Source));
            }
        }

        // Pass 2: @discriminatorValue type-check + collect bindings per root.
        var bindingsByRoot = new Dictionary<MetaData, List<(MetaData Subtype, string Value)>>();
        var order = new List<MetaData>();
        foreach (var obj in entities)
        {
            if (obj.OwnAttr(OBJECT_ATTR_DISCRIMINATOR_VALUE) is not string value || value.Length == 0) continue;
            var discRoot = FindDiscriminatorRoot(obj);
            if (discRoot == null) continue;
            if (discRoot.OwnAttr(OBJECT_ATTR_DISCRIMINATOR) is not string fieldName) continue;
            var field = FindFieldOnEntity(discRoot, fieldName);
            if (field == null) continue; // root's own field-not-found already fires

            if (field.SubType == FIELD_SUBTYPE_ENUM)
            {
                var members = field.EffectiveEnumValues ?? new List<string>();
                if (!members.Contains(value))
                {
                    errors.Add(new MetaError(
                        $"object.entity \"{obj.Name}\" @discriminatorValue: \"{value}\" is not a member of " +
                        $"the discriminator enum field \"{fieldName}\" @values [{string.Join(", ", members)}]",
                        ErrorCode.ERR_DISCRIMINATOR_VALUE_TYPE_MISMATCH,
                        Envelope: obj.Source));
                }
            }
            else if (NumericDiscriminatorSubtypes.Contains(field.SubType))
            {
                if (!IsAsciiInteger(value))
                {
                    errors.Add(new MetaError(
                        $"object.entity \"{obj.Name}\" @discriminatorValue: \"{value}\" does not coerce to " +
                        $"numeric discriminator field \"{fieldName}\" (field.{field.SubType})",
                        ErrorCode.ERR_DISCRIMINATOR_VALUE_TYPE_MISMATCH,
                        Envelope: obj.Source));
                }
            }
            // string (and other) discriminator types accept any value.

            if (!bindingsByRoot.TryGetValue(discRoot, out var list))
            {
                list = new List<(MetaData, string)>();
                bindingsByRoot[discRoot] = list;
                order.Add(discRoot);
            }
            list.Add((obj, value));
        }

        // Pass 3: ERR_DISCRIMINATOR_VALUE_DUPLICATE within each root's subtypes.
        foreach (var discRoot in order)
        {
            var seen = new Dictionary<string, MetaData>();
            var rootField = discRoot.OwnAttr(OBJECT_ATTR_DISCRIMINATOR) is string rootFieldName
                ? FindFieldOnEntity(discRoot, rootFieldName) : null;
            var numericRoot = rootField != null && NumericDiscriminatorSubtypes.Contains(rootField.SubType);
            foreach (var (subtype, value) in bindingsByRoot[discRoot])
            {
                // "1" and "01" are one value to a numeric column, so they are one claim.
                var key = numericRoot && IsAsciiInteger(value) ? CanonicalInteger(value) : value;
                if (seen.TryGetValue(key, out var prev))
                {
                    errors.Add(new MetaError(
                        $"object.entity \"{subtype.Name}\" @discriminatorValue: \"{value}\" duplicates the " +
                        $"value already claimed by \"{prev.Name}\"",
                        ErrorCode.ERR_DISCRIMINATOR_VALUE_DUPLICATE,
                        Envelope: subtype.Source));
                }
                else
                {
                    seen[key] = subtype;
                }
            }
        }

        // Pass 4: ERR_DISCRIMINATOR_VALUE_MISSING on concrete subtypes.
        foreach (var obj in entities)
        {
            if (obj.IsAbstract) continue;
            if (obj.OwnAttr(OBJECT_ATTR_DISCRIMINATOR_VALUE) is string) continue;
            if (obj.OwnAttr(OBJECT_ATTR_DISCRIMINATOR) is string) continue; // a root
            var discRoot = FindDiscriminatorRoot(obj);
            if (discRoot == null || ReferenceEquals(discRoot, obj)) continue;
            errors.Add(new MetaError(
                $"object.entity \"{obj.Name}\" extends the @discriminator-bearing root \"{discRoot.Name}\" " +
                "but is missing @discriminatorValue (required on every concrete subtype)",
                ErrorCode.ERR_DISCRIMINATOR_VALUE_MISSING,
                Envelope: obj.Source));
        }

        return errors.AsReadOnly();
    }

    /// <summary>An optional minus sign and ASCII digits only. Not <c>\d</c> (which matches every Unicode
    /// decimal digit) and not <c>$</c> (which matches before a trailing newline).</summary>
    private static bool IsAsciiInteger(string value)
    {
        var start = value.Length > 0 && value[0] == '-' ? 1 : 0;
        if (value.Length == start) return false;
        for (var i = start; i < value.Length; i++)
            if (value[i] < '0' || value[i] > '9') return false;
        return true;
    }

    /// <summary>The integer's canonical decimal spelling: no leading zeros, and no sign on zero.</summary>
    private static string CanonicalInteger(string value) =>
        System.Numerics.BigInteger.Parse(value, System.Globalization.CultureInfo.InvariantCulture).ToString(System.Globalization.CultureInfo.InvariantCulture);

    private static MetaField? FindFieldOnEntity(MetaData entity, string name)
    {
        var f = entity.OwnChildren().FirstOrDefault(c => c.Type == TYPE_FIELD && c.Name == name) as MetaField;
        if (f != null) return f;
        var cursor = entity.SuperData;
        while (cursor != null)
        {
            f = cursor.OwnChildren().FirstOrDefault(c => c.Type == TYPE_FIELD && c.Name == name) as MetaField;
            if (f != null) return f;
            cursor = cursor.SuperData;
        }
        return null;
    }

    private static MetaData? FindDiscriminatorRoot(MetaData entity)
    {
        var cursor = entity;
        while (cursor != null)
        {
            if (cursor.OwnAttr(OBJECT_ATTR_DISCRIMINATOR) is string v && v.Length > 0) return cursor;
            cursor = cursor.SuperData;
        }
        return null;
    }

    // =========================================================================
    // FR-015 — source.rdb @parameterRef typed-input rules.
    //   ERR_PARAMETER_REF_ON_NON_CALLABLE_KIND / _UNRESOLVED / _NOT_VALUE_OBJECT.
    //   Passthrough type-matching on parameter fields is the universal
    //   ERR_PASSTHROUGH_TYPE_MISMATCH (retired the narrow parameter-ref code, #185).
    //   Mirrors TS persistence/source/validate-source-parameter-ref.ts.
    // =========================================================================

    private static readonly HashSet<string> CallableKinds = new()
    {
        SOURCE_KIND_STORED_PROC, SOURCE_KIND_TABLE_FUNCTION,
    };

    public static IReadOnlyList<MetaError> ValidateSourceParameterRef(MetaData root)
    {
        var errors = new List<MetaError>();

        foreach (var obj in root.OwnChildren().Where(c => c.Type == TYPE_OBJECT))
        {
            // ADR-0042 — a bare @parameterRef resolves package-local (this object's package,
            // else root-level); an FQN resolves exactly. Shares the single
            // NamingRefs.ResolveObjectRef matcher — NO bare-name-anywhere fallback (which would
            // silently bind a same-named value-object in another package).
            foreach (var source in obj.OwnChildren()
                .Where(c => c.Type == TYPE_SOURCE && c.SubType == SOURCE_SUBTYPE_RDB && c is MetaSource)
                .Cast<MetaSource>())
            {
                // ADR-0039: resolving — a source may inherit @parameterRef via extends (TS validate-source-parameter-ref.ts:76).
                if (source.Attr(SOURCE_ATTR_PARAMETER_REF) is not string refName || refName.Length == 0) continue;

                // ERR_PARAMETER_REF_ON_NON_CALLABLE_KIND — before resolution.
                if (!CallableKinds.Contains(source.EffectiveKind))
                {
                    errors.Add(new MetaError(
                        $"source.rdb on object \"{obj.Name}\" has @parameterRef but @kind is " +
                        $"\"{source.EffectiveKind}\"; only \"storedProc\" or \"tableFunction\" accept parameters",
                        ErrorCode.ERR_PARAMETER_REF_ON_NON_CALLABLE_KIND,
                        Envelope: source.Source));
                    continue;
                }

                var target = NamingRefs.RefTarget(source, SOURCE_ATTR_PARAMETER_REF);
                if (target is null)
                {
                    errors.Add(new MetaError(
                        $"source.rdb on object \"{obj.Name}\" @parameterRef = \"{refName}\" does not resolve " +
                        "to any known object",
                        ErrorCode.ERR_PARAMETER_REF_UNRESOLVED,
                        Envelope: source.Source));
                    continue;
                }

                if (target.SubType != OBJECT_SUBTYPE_VALUE)
                {
                    string reason = target.SubType == OBJECT_SUBTYPE_ENTITY
                        ? "an object.entity (entities have identity; parameter shapes are value-objects)"
                        : $"an object.{target.SubType}";
                    errors.Add(new MetaError(
                        $"source.rdb on object \"{obj.Name}\" @parameterRef = \"{refName}\" resolves to " +
                        $"{reason}; use an object.value",
                        ErrorCode.ERR_PARAMETER_REF_NOT_VALUE_OBJECT,
                        Envelope: source.Source));
                    continue;
                }

                // #185 — passthrough type-preservation (parameter fields forwarding an
                // entity field via origin.passthrough must match its type) is enforced
                // UNIVERSALLY by CheckPassthroughType in ValidateOriginPaths (which runs
                // over every object incl. these parameter-ref value-objects), emitting
                // ERR_PASSTHROUGH_TYPE_MISMATCH. The narrow, subtype-only
                // ERR_PARAMETER_REF_PASSTHROUGH_TYPE_MISMATCH that used to live here was
                // retired in favour of that single invariant (which also gates array-ness
                // and honours the @convert opt-out).
            }
        }

        return errors.AsReadOnly();
    }

    // =========================================================================
    // ValidateIndexLookupFields — index-key resolution for index.lookup AND
    // identity.secondary (#342)
    //
    // The key is @fields XOR @expr: exactly one must be DECLARED, and whichever is
    // declared must actually supply a key. Every named field must exist in the
    // entity's EFFECTIVE (resolved) field set. @expr has no @fields to resolve — it
    // is raw SQL over the physical columns and is deliberately not parsed.
    //
    // identity.secondary is covered because per ADR-0040 uniqueness lives in the
    // TYPE — it IS a unique index and keys itself identically.
    //
    // ADR-0039: use Children() / MetaIndex.Fields — never own* — so that a
    // field inherited via extends still resolves correctly.
    //
    // Ported from typescript/packages/metadata/src/loader/validation-passes.ts
    // validateIndexLookupFields.
    // =========================================================================

    /// <summary>
    /// FR-039 — a retired requirement's link vocabulary. Two rules, and the first is the
    /// structural point of the FR.
    ///
    /// <para>1. <c>@status: retired</c> may NOT carry <c>@implementedBy</c>. Not exempt from
    /// the dangling-reference check — REFUSED. 0.24.0 removed the previous retired vocabulary
    /// because <c>verify</c> was SILENT on dangling refs for it, hiding 29 unresolvable
    /// references across 14 entries in one estate while reporting zero. Forbidding the
    /// attribute makes the bug class UNREACHABLE instead: a retired capability has no
    /// implementation by definition, so its references cannot dangle because they cannot
    /// exist.</para>
    ///
    /// <para>2. <c>@supersededBy</c> is legal ONLY on <c>retired</c>. Resolution of the
    /// reference is verify's job; the loader owns the shape.</para>
    ///
    /// <para>ADR-0039: Children()/Attr() throughout — never Own* — so a requirement that
    /// inherits its status through <c>extends</c> is judged on its EFFECTIVE status.</para>
    /// </summary>
    public static IReadOnlyList<MetaError> ValidateRetiredRequirementLinks(MetaData root)
    {
        var errors = new List<MetaError>();

        void Walk(MetaData node)
        {
            foreach (var child in node.Children())
            {
                if (child.Type == TYPE_REQUIREMENT)
                {
                    var status = child.Attr(RequirementConstants.REQUIREMENT_ATTR_STATUS) as string;
                    var isRetired = status == RequirementConstants.REQUIREMENT_STATUS_RETIRED;

                    if (isRetired
                        && child.Attr(RequirementConstants.REQUIREMENT_ATTR_IMPLEMENTED_BY) is not null)
                    {
                        errors.Add(new MetaError(
                            $"requirement.{child.SubType} \"{child.Name}\" is @status: " +
                            $"{RequirementConstants.REQUIREMENT_STATUS_RETIRED} and declares " +
                            "@implementedBy. A retired capability has no implementation — that is " +
                            "what retiring it means. Delete the attribute; if the nodes are still " +
                            "there, the capability is not retired. What used to implement it belongs " +
                            "in `notes`, and what REPLACED it in @supersededBy.",
                            ErrorCode.ERR_REQUIREMENT_RETIRED_HAS_IMPLEMENTORS,
                            Envelope: child.Source));
                    }

                    if (!isRetired
                        && child.Attr(RequirementConstants.REQUIREMENT_ATTR_SUPERSEDED_BY) is not null)
                    {
                        errors.Add(new MetaError(
                            $"requirement.{child.SubType} \"{child.Name}\" declares @supersededBy " +
                            $"but its @status is \"{status ?? "(absent)"}\". That attribute names the " +
                            "requirement which REPLACED a withdrawn one, so it is legal only on " +
                            $"@status: {RequirementConstants.REQUIREMENT_STATUS_RETIRED}.",
                            ErrorCode.ERR_REQUIREMENT_SUPERSEDED_BY_NOT_RETIRED,
                            Envelope: child.Source));
                    }
                }
                // Hierarchy IS nesting, so a retired requirement can sit at any depth.
                Walk(child);
            }
        }

        Walk(root);
        return errors;
    }

    // ValidateColumnNameCollisions — ERR_COLUMN_NAME_COLLISION: two fields of one stored
    // object resolving to the SAME physical column (userId + userID both snake_case to
    // user_id, or two fields sharing an explicit @column). Only the RESOLVED name is
    // compared (PhysicalNaming.ResolveColumnName), so an explicit @column, an inherited
    // field and the project's column strategy are honoured. Scope: a concrete object
    // declaring at least one source (a source-less object generates nothing); derived
    // fields are skipped. A flattened field.object contributes one column per member of its
    // value object (PhysicalColumnsOf below); any other field.object is one jsonb column.
    // ADR-0039: effective children, so an inherited field collides like an own one.
    // Only relational (source.rdb) sources count: a document or search source has no columns,
    // so an object with none is not checked.
    // Exempt: an object whose every relational source is read-only and at least one is a
    // source.rdb @kind: view with an @sql body. The author's SQL defines that view's columns
    // and the fields only READ them, so two fields on one column create no duplicate column
    // and nothing can be written. A derived view (no @sql) emits a select list from its
    // fields, and an object with a writable source has a real table whose columns
    // MetaObjects creates; both stay checked.
    private static bool ReadsThroughSqlView(MetaData obj)
    {
        var sources = obj.Children().OfType<MetaSource>().Where(s => s.SubType == SOURCE_SUBTYPE_RDB).ToList();
        return sources.All(s => s.IsReadOnly()) &&
            sources.Any(s => s.EffectiveKind == SourceConstants.SOURCE_KIND_VIEW && s.SqlBody is not null);
    }

    /// <summary>One physical column a field contributes to its object's table.</summary>
    private sealed record PhysicalColumn(string Column, string Label, MetaField Named, bool Embedded);

    // A field.object whose RESOLVED @storage is flattened has no column of its own: each member
    // of its value object is one, named by PhysicalNaming.ResolveFlattenedColumnName exactly as
    // migrate creates it. Any other field is one column under its own resolved name.
    private static IEnumerable<PhysicalColumn> PhysicalColumnsOf(MetaField field)
    {
        if (field.SubType == FIELD_SUBTYPE_OBJECT && field.Storage == STORAGE_FLATTENED)
        {
            if (NamingRefs.RefTarget(field, FIELD_ATTR_OBJECT_REF) is not MetaObject target) yield break;
            foreach (var member in target.Fields())
                yield return new PhysicalColumn(
                    PhysicalNaming.ResolveFlattenedColumnName(field, member),
                    $"{field.Name}.{member.Name}", member, true);
            yield break;
        }
        yield return new PhysicalColumn(PhysicalNaming.ResolveColumnName(field), field.Name, field, false);
    }

    private static string CollisionHint(PhysicalColumn a, PhysicalColumn b)
    {
        if (a.Embedded || b.Embedded)
            return "Give one flattened field a different @flattenedColumnPrefix, or rename one field.";
        return a.Named.DbColumn is { Length: > 0 } && b.Named.DbColumn is { Length: > 0 }
            ? "Rename one field, or point one @column at a different column."
            : "Rename one field, or give one an explicit @column so the two columns differ.";
    }

    public static IReadOnlyList<MetaError> ValidateColumnNameCollisions(MetaData root)
    {
        var errors = new List<MetaError>();
        foreach (var obj in root.OwnChildren().Where(c => c.Type == TYPE_OBJECT))
        {
            if (obj.IsAbstract) continue;
            if (!obj.Children().Any(c => c.Type == TYPE_SOURCE && c.SubType == SOURCE_SUBTYPE_RDB)) continue;
            if (ReadsThroughSqlView(obj)) continue;
            var seen = new Dictionary<string, PhysicalColumn>(StringComparer.Ordinal);
            foreach (var field in obj.Children().OfType<MetaField>())
            {
                if (field.IsDerived()) continue;
                foreach (var col in PhysicalColumnsOf(field))
                {
                    if (!seen.TryGetValue(col.Column, out var first))
                    {
                        seen[col.Column] = col;
                        continue;
                    }
                    errors.Add(new MetaError(
                        $"fields \"{first.Label}\" and \"{col.Label}\" on \"{obj.Name}\" both resolve to " +
                        $"physical column \"{col.Column}\". " + CollisionHint(first, col),
                        ErrorCode.ERR_COLUMN_NAME_COLLISION,
                        Envelope: field.Source));
                }
            }
        }
        return errors;
    }

    // ADR-0079 — non-blank @jsonName and per-object JSON name uniqueness (ERR_JSON_NAME_COLLISION).
    public static IReadOnlyList<MetaError> ValidateJsonNameCollisions(MetaData root)
    {
        var errors = new List<MetaError>();

        void CheckBlank(MetaData node)
        {
            if (node is MetaField mf)
            {
                // ADR-0039 sanctioned own: report blank @jsonName at the field that declared it.
                if (mf.OwnAttrs().TryGetValue(FIELD_ATTR_JSON_NAME, out var own)
                    && own is string s && string.IsNullOrWhiteSpace(s))
                {
                    errors.Add(new MetaError(
                        $"field \"{mf.Name}\": @jsonName must be a non-empty string.",
                        ErrorCode.ERR_BAD_ATTR_VALUE,
                        Envelope: mf.Source));
                }
            }
            // ADR-0039 sanctioned own: walk declared tree once so inherited nodes are not checked twice.
            foreach (var child in node.OwnChildren()) CheckBlank(child);
        }

        CheckBlank(root);

        foreach (var obj in root.OwnChildren().Where(c => c.Type == TYPE_OBJECT))
        {
            var seen = new Dictionary<string, MetaField>(StringComparer.Ordinal);
            foreach (var field in obj.Children().OfType<MetaField>())
            {
                var jsonName = field.EffectiveJsonName;
                if (!seen.TryGetValue(jsonName, out var first))
                {
                    seen[jsonName] = field;
                    continue;
                }
                bool firstOwn = ReferenceEquals(first.Parent, obj);
                bool fieldOwn = ReferenceEquals(field.Parent, obj);
                if (!firstOwn && !fieldOwn) continue;
                var blame = fieldOwn ? field : first;
                var (firstName, secondName) = fieldOwn ? (first.Name, field.Name) : (field.Name, first.Name);
                errors.Add(new MetaError(
                    $"fields \"{firstName}\" and \"{secondName}\" on \"{obj.Name}\" both map to JSON name \"{jsonName}\". " +
                    "Give one field a different @jsonName or rename it.",
                    ErrorCode.ERR_JSON_NAME_COLLISION,
                    Envelope: blame.Source));
            }
        }
        return errors;
    }

    public static IReadOnlyList<MetaError> ValidateIndexLookupFields(MetaData root)
    {
        var errors = new List<MetaError>();

        // ADR-0039: root has no super; Children()==OwnChildren() but resolving is the default.
        foreach (var obj in root.OwnChildren().Where(c => c.Type == TYPE_OBJECT))
        {
            // Effective (resolved) field names — includes inherited fields via extends.
            var effectiveFieldNames = new HashSet<string>(
                obj.Children().Where(c => c.Type == TYPE_FIELD).Select(f => f.Name),
                StringComparer.Ordinal);

            // #342 — the index key is @fields XOR @expr, on index.lookup AND
            // identity.secondary. @expr has always been registered as "used INSTEAD of
            // @fields" and migrate-ts has always keyed off it, but the loader required
            // @fields unconditionally, making an expression index undeclarable; the one
            // spelling that DID load (@fields AND @expr) had its @fields silently
            // discarded downstream. identity.secondary is included because per ADR-0040
            // uniqueness lives in the TYPE — it IS a unique index and keys itself the
            // same way, carrying @expr from the same db provider.
            foreach (var node in obj.Children().Where(
                c => (c.Type == TYPE_INDEX && c.SubType == INDEX_SUBTYPE_LOOKUP)
                  || (c.Type == TYPE_IDENTITY && c.SubType == IDENTITY_SUBTYPE_SECONDARY)))
            {
                string label = $"{node.Type}.{node.SubType}";
                // PRESENCE vs CONTENT are two different questions, and conflating them is
                // a bug in both directions. The CONTRADICTION check needs PRESENCE — an
                // explicit `@fields: []` beside @expr is still a declaration of both, and
                // keying it on non-emptiness let that spelling load clean while
                // `@fields: ["x"]` + @expr was refused. The KEY-RESOLUTION check needs
                // normalized CONTENT, which folds absent/scalar/empty together — the
                // normalization is the fix for one and the obstacle for the other, so the
                // two are asked separately. Both reads resolve per ADR-0039.
                bool hasFieldsAttr = node.Attr(IDENTITY_ATTR_FIELDS) is not null;
                // MetaIndex.Fields / MetaIdentity.Fields are the SAME guarded read
                // (`f is IReadOnlyList<string> list ? list : []`). Hand-rolling it here
                // with a different type test let the validator and the rest of the port
                // disagree about whether an index has a key.
                IReadOnlyList<string> fields = node is MetaIndex mi ? mi.Fields : ((MetaIdentity)node).Fields;
                var exprRaw = node.Attr(IDENTITY_ATTR_EXPR) as string;
                bool hasExpr = !string.IsNullOrWhiteSpace(exprRaw);

                // Rule 1a: exactly one of @fields / @expr may be DECLARED.
                if (hasFieldsAttr && hasExpr)
                {
                    errors.Add(new MetaError(
                        $"{label} \"{node.Name}\" on \"{obj.Name}\" declares BOTH " +
                        $"@{INDEX_ATTR_FIELDS} and @{IDENTITY_ATTR_EXPR}; they are the two " +
                        $"mutually exclusive ways to key an index. @{IDENTITY_ATTR_EXPR} is used " +
                        $"INSTEAD of @{INDEX_ATTR_FIELDS} — drop one. (Declaring both previously " +
                        $"loaded but silently discarded @{INDEX_ATTR_FIELDS}.)",
                        ErrorCode.ERR_INVALID_INDEX,
                        Envelope: node.Source));
                    continue;
                }

                // Rule 1b: whichever is declared must actually supply a key.
                if (fields.Count == 0 && !hasExpr)
                {
                    errors.Add(new MetaError(
                        $"{label} \"{node.Name}\" on \"{obj.Name}\" declares no key: it must have " +
                        $"@{INDEX_ATTR_FIELDS} (one or more columns) or @{IDENTITY_ATTR_EXPR} " +
                        "(a key expression)",
                        ErrorCode.ERR_INVALID_INDEX,
                        Envelope: node.Source));
                    continue;
                }

                // Rule 2: every named field must resolve against the entity's effective field
                // set. An @expr index has no @fields to resolve — @expr is raw SQL over the
                // physical columns, deliberately not parsed here.
                foreach (var fieldName in fields)
                {
                    if (!effectiveFieldNames.Contains(fieldName))
                    {
                        string available = effectiveFieldNames.Count > 0
                            ? string.Join(", ", effectiveFieldNames)
                            : "(none)";
                        errors.Add(new MetaError(
                            $"{label} \"{node.Name}\" on \"{obj.Name}\" references field \"{fieldName}\" " +
                            $"which does not exist on \"{obj.Name}\". " +
                            $"Available fields: {available}",
                            ErrorCode.ERR_INVALID_INDEX,
                            Envelope: node.Source));
                    }
                }
            }
        }

        return errors.AsReadOnly();
    }
}
