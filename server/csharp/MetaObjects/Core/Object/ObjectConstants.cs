// Object concern constants — object subtypes + object-level attrs.
//
// Colocated per ADR-0003. Mirrors typescript/packages/metadata/src/core/object/object-constants.ts.

using MetaObjects.Shared;

namespace MetaObjects.Core.Object;

/// <summary>
/// Object concern constants — the object subtypes (base, entity, value, projection, report).
/// </summary>
public static class ObjectConstants
{
    // -----------------------------------------------------------------------
    // Object subtypes
    //   - base   : abstract template (no runtime semantics)
    //   - entity : persistent record (typically has @primary identity)
    //   - value  : value-object (no identity; equality by content)
    //   - projection : derived read-only representation of entities (FR-024, ADR-0028)
    //   - report : declared dimensions x measures of one entity, compiled to a read-only view (FR-044)
    //
    // No object-level attrs: a Java-runtime materialization strategy enum has no
    // place in a cross-language metamodel core (ADR-0003 §4) and no conformance
    // fixture exercises one. Matches the realized TS object concern (objectAttrs = []).
    // -----------------------------------------------------------------------

    public const string OBJECT_SUBTYPE_ENTITY     = "entity";
    public const string OBJECT_SUBTYPE_VALUE      = "value";
    public const string OBJECT_SUBTYPE_PROJECTION = "projection";
    public const string OBJECT_SUBTYPE_REPORT     = "report";

    // -----------------------------------------------------------------------
    // FR-014 — TPH discriminator attrs (registered on every object subtype).
    // The cross-port registry vocabulary declares these even where a port's
    // discriminator VALIDATION pass has not yet shipped.
    // -----------------------------------------------------------------------

    /// <summary>
    /// FR-014: names the field on this entity (resolvable via extends:) that holds
    /// the subtype-discriminator value. Subtypes declare @discriminatorValue.
    /// </summary>
    public const string OBJECT_ATTR_DISCRIMINATOR = "discriminator";

    /// <summary>
    /// FR-014: on a subtype of a @discriminator-bearing entity — the value that
    /// identifies rows of this subtype in the shared discriminator field.
    /// </summary>
    public const string OBJECT_ATTR_DISCRIMINATOR_VALUE = "discriminatorValue";

    /// <summary>The object's collection name (DbSet, REST segment, TS exports, reverse hop).</summary>
    public const string OBJECT_ATTR_COLLECTION_NAME = "collectionName";

    /// <summary>ADR-0074: rows of this entity are only ever added, never updated or deleted.</summary>
    public const string OBJECT_ATTR_APPEND_ONLY = "appendOnly";

    /// <summary>
    /// ADR-0026: marks an object.value as externally provided — codegen writes no class,
    /// schema type or file for it and references the outside type (resolved via per-port
    /// codegen config bound to the declaring metadata package) wherever the model uses it.
    /// Default false.
    /// </summary>
    public const string OBJECT_ATTR_PROVIDED = "provided";

    /// <summary>
    /// The native class an object binds to (ADR-0001). Cross-port vocabulary only
    /// Java implements so far: C# loads and type-checks it, and does not act on it yet.
    /// </summary>
    public const string OBJECT_ATTR_OBJECT = "object";

    /// <summary>
    /// Java-only (ADR-0005): the ObjectAdapter that takes over value access. C#
    /// loads and type-checks it, and never acts on it.
    /// </summary>
    public const string OBJECT_ATTR_OBJECT_ADAPTER = "objectAdapter";

    // -----------------------------------------------------------------------
    // #207 — projection row-scope @filter (view-level WHERE)
    // -----------------------------------------------------------------------

    /// <summary>
    /// #207: an optional row-scope predicate on an object.projection (an attr.filter
    /// object — the same subType origin.aggregate's @filter uses) selecting which rows
    /// the derived view returns; lowered to an outer SQL WHERE. Mirrors
    /// origin.aggregate's @filter placement (attr.filter subType), optional (min 0 /
    /// max 1). Mirrors TS OBJECT_PROJECTION_ATTR_FILTER.
    /// </summary>
    public const string OBJECT_PROJECTION_ATTR_FILTER = "filter";
    /// <summary>rc.21 part B: a projection UNIONed with others (U15), and one with a row per array element (U14).</summary>
    public const string OBJECT_PROJECTION_ATTR_UNION = "union";
    public const string OBJECT_PROJECTION_ATTR_UNION_ALL = "unionAll";
    public const string OBJECT_PROJECTION_ATTR_GRAIN = "grain";
    public const string OBJECT_PROJECTION_ATTR_GRAIN_ORDINAL = "grainOrdinal";

    // -----------------------------------------------------------------------
    // FR-044 — object.report attrs. Mirrors TS OBJECT_REPORT_ATTR_*.
    // -----------------------------------------------------------------------

    /// <summary>The object.entity whose rows the report aggregates.</summary>
    public const string OBJECT_REPORT_ATTR_FROM = "from";

    /// <summary>Dimension names of @from; a time dimension is written <c>name:grain</c>.</summary>
    public const string OBJECT_REPORT_ATTR_DIMENSIONS = "dimensions";

    /// <summary>Measure names of @from.</summary>
    public const string OBJECT_REPORT_ATTR_MEASURES = "measures";

    /// <summary>Optional segment of @from scoping the rows.</summary>
    public const string OBJECT_REPORT_ATTR_SEGMENT = "segment";

    /// <summary>Optional row scope over @from's fields (an attr.filter).</summary>
    public const string OBJECT_REPORT_ATTR_FILTER = "filter";

    /// <summary>Optional to-one path from @from to the entity whose rows supply the report's rows (R8).</summary>
    public const string OBJECT_REPORT_ATTR_SPINE = "spine";

    public static readonly string[] OBJECT_SUBTYPES =
    [
        BaseTypes.SUBTYPE_BASE,
        OBJECT_SUBTYPE_ENTITY,
        OBJECT_SUBTYPE_VALUE,
        OBJECT_SUBTYPE_PROJECTION,
        OBJECT_SUBTYPE_REPORT,
    ];
}
