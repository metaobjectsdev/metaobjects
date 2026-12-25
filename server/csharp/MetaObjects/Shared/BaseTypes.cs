// Base type vocabulary — the registered base types + universal/metadata subtypes.
//
// Colocated per ADR-0003 (metamodel constants live with the concern that owns
// them; no god constants file). Mirrors typescript/packages/metadata/src/shared/base-types.ts.
// SCREAMING_SNAKE names are intentional: cross-language grep parity with TS + Java.

namespace MetaObjects.Shared;

/// <summary>
/// Base type discriminators — the registered base types (Java metaobjects-core
/// vocabulary) plus the universal/metadata subtypes. Wire-format identifiers; do not rename.
/// </summary>
public static class BaseTypes
{
    // -----------------------------------------------------------------------
    // Base type names
    // -----------------------------------------------------------------------

    public const string TYPE_METADATA     = "metadata";
    public const string TYPE_OBJECT       = "object";
    public const string TYPE_FIELD        = "field";
    public const string TYPE_ATTR         = "attr";
    public const string TYPE_VALIDATOR    = "validator";
    public const string TYPE_VIEW         = "view";
    public const string TYPE_IDENTITY     = "identity";
    public const string TYPE_RELATIONSHIP = "relationship";
    public const string TYPE_LAYOUT       = "layout";
    public const string TYPE_SOURCE       = "source";
    public const string TYPE_ORIGIN       = "origin";
    /// <summary>The fourth-pillar metatype: a renderable text artifact (FR-004).</summary>
    public const string TYPE_TEMPLATE     = "template";
    /// <summary>Non-unique lookup indexes — <c>index.lookup</c> is the only registered subtype.</summary>
    public const string TYPE_INDEX        = "index";
    /// <summary>
    /// The capability ledger metatype: a violable claim about the model, declared beside
    /// the entities it describes. Two subtypes, split on CHECK POLARITY —
    /// <c>requirement.functional</c> (EXISTENCE) and <c>requirement.architectural</c>
    /// (UNIVERSALITY).
    /// </summary>
    public const string TYPE_REQUIREMENT  = "requirement";
    /// <summary>
    /// FR-044 reporting vocabulary — a named group-by attribute (<c>dimension.attribute</c>,
    /// <c>dimension.time</c>), a named aggregate (<c>measure.aggregate</c>, <c>measure.ratio</c>)
    /// and a named row filter (<c>segment.filter</c>), all declared on an <c>object.entity</c>.
    /// </summary>
    public const string TYPE_DIMENSION    = "dimension";
    public const string TYPE_MEASURE      = "measure";
    public const string TYPE_SEGMENT      = "segment";
    /// <summary>
    /// ADR-0030 / ADR-0066 — the declared API surface: <c>api.operational</c> holds
    /// <c>operation.command</c> / <c>operation.query</c>, each optionally carrying a <c>binding.rest</c>.
    /// </summary>
    public const string TYPE_API          = "api";
    public const string TYPE_OPERATION    = "operation";
    public const string TYPE_BINDING      = "binding";
    /// <summary>ADR-0066 — an allowed move between two members of a <c>field.enum</c> (<c>transition.action</c>).</summary>
    public const string TYPE_TRANSITION   = "transition";
    /// <summary>
    /// ADR-0070 — the systems vocabulary (<c>metaobjects-systems-core</c>): organization, system,
    /// app, build, resource, role, grant and credential. The reference facet's <c>sameSystem</c> check reads
    /// <see cref="TYPE_SYSTEM"/> to find a node's system, its nearest ancestor of this type.
    /// </summary>
    public const string TYPE_ORGANIZATION = "organization";
    public const string TYPE_SYSTEM = "system";
    public const string TYPE_APP = "app";
    public const string TYPE_BUILD = "build";
    public const string TYPE_RESOURCE = "resource";
    public const string TYPE_ROLE = "role";
    public const string TYPE_GRANT = "grant";
    public const string TYPE_CREDENTIAL = "credential";
    /// <summary>ADR-0075 — screens field groups (<c>group.members</c>) and field entries (<c>member.field</c>).</summary>
    public const string TYPE_GROUP = "group";
    public const string TYPE_MEMBER = "member";

    public static readonly string[] BASE_TYPES =
    [
        TYPE_METADATA,
        TYPE_OBJECT,
        TYPE_FIELD,
        TYPE_ATTR,
        TYPE_VALIDATOR,
        TYPE_VIEW,
        TYPE_IDENTITY,
        TYPE_RELATIONSHIP,
        TYPE_LAYOUT,
        TYPE_SOURCE,
        TYPE_ORIGIN,
        TYPE_TEMPLATE,
        TYPE_INDEX,
        TYPE_REQUIREMENT,
        TYPE_DIMENSION,
        TYPE_MEASURE,
        TYPE_SEGMENT,
        TYPE_API,
        TYPE_OPERATION,
        TYPE_BINDING,
        TYPE_TRANSITION,
        TYPE_ORGANIZATION,
        TYPE_SYSTEM,
        TYPE_APP,
        TYPE_BUILD,
        TYPE_RESOURCE,
        TYPE_ROLE,
        TYPE_GRANT,
        TYPE_CREDENTIAL,
        TYPE_GROUP,
        TYPE_MEMBER,
    ];

    // -----------------------------------------------------------------------
    // Universal subtype
    // -----------------------------------------------------------------------

    /// <summary>The universal subtype name (every base type may register a <c>.base</c> subtype).</summary>
    public const string SUBTYPE_BASE = "base";

    // -----------------------------------------------------------------------
    // Metadata subtypes (1)
    // -----------------------------------------------------------------------

    /// <summary>
    /// The metadata document root subtype. The root node is <c>metadata.root</c> in the
    /// canonical format. (Distinct from the universal SUBTYPE_BASE — the redesigned
    /// format spec confirms the root subtype is <c>root</c>, not <c>base</c>.)
    /// </summary>
    public const string SUBTYPE_ROOT = "root";

    public static readonly string[] METADATA_SUBTYPES = [SUBTYPE_ROOT];
}
