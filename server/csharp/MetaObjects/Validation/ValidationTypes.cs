using MetaObjects.Meta;

namespace MetaObjects.Validation;

/// <summary>
/// The name facet (spec/metamodel-definitions.md, "The name facet"): the attribute holds a
/// NAME of the item it is written on (a column, a table, a topic), so the item's
/// <c>@renamedFrom</c> may carry an old value of it. A provider definition carries it as
/// <c>names</c> on an attr child; a provider written in C# sets <c>AttrSchema.Names</c>.
/// </summary>
/// <param name="Form">The full form of an old name: labels joined by dots
/// (<c>schema.table.column</c>). An old value has one part per label.</param>
public sealed record NameFacet(string Form);

/// <summary>
/// The reference facet (<c>spec/metamodel-definitions.md</c>, "The reference facet"): what a
/// reference attribute may point at. A provider definition carries it as <c>ref</c> on a
/// <c>type: "attr"</c> child; the spec reader lowers it onto the attribute's
/// <see cref="AttrSchema"/>, and the loader enforces it with no code per provider.
/// Mirrors the TS <c>ReferenceFacet</c>.
/// </summary>
/// <param name="TargetTypes">The types the value may resolve to: one, or two or more distinct
/// ones (a list is the declared shape, and the manifest writes it sorted). Never <c>*</c>.</param>
/// <param name="TargetSubTypes">The subtypes the value may resolve to, whichever listed type it
/// resolves to. Null: any. Never empty.</param>
/// <param name="FieldPath">The value is <c>Target.field</c>: only the top-level <c>Target</c> is resolved.</param>
/// <param name="SameSystem">The target must be in the same system as the node that declares the attribute.</param>
/// <param name="ErrorCode">Raised when the value does not resolve or resolves to the wrong kind.
/// Null: <see cref="UnresolvedCode"/> and <see cref="WrongKindCode"/>.</param>
/// <param name="WrongSystemCode">Raised when <paramref name="SameSystem"/> fails. Present exactly
/// when <paramref name="SameSystem"/> is true.</param>
public sealed record ReferenceFacet(
    IReadOnlyList<string> TargetTypes,
    IReadOnlyList<string>? TargetSubTypes = null,
    bool FieldPath = false,
    bool SameSystem = false,
    string? ErrorCode = null,
    string? WrongSystemCode = null)
{
    /// <summary>A facet that names one target type.</summary>
    public ReferenceFacet(
        string targetType,
        IReadOnlyList<string>? targetSubTypes = null,
        bool fieldPath = false,
        bool sameSystem = false,
        string? errorCode = null,
        string? wrongSystemCode = null)
        : this([targetType], targetSubTypes, fieldPath, sameSystem, errorCode, wrongSystemCode)
    {
    }

    /// <summary>The value names a child of the node another reference attribute of the same node
    /// resolves to: <see cref="Within"/> names that attribute (<c>grant.api @operations</c> within
    /// <c>@api</c>). Never with <see cref="FieldPath"/> or <see cref="SameSystem"/>.</summary>
    public string? Within { get; init; }

    /// <summary>The code a facet with no <see cref="ErrorCode"/> raises when its value names no node.</summary>
    public const string UnresolvedCode = "ERR_REF_UNRESOLVED";

    /// <summary>The code a facet with no <see cref="ErrorCode"/> raises when its value names a node of the wrong kind.</summary>
    public const string WrongKindCode = "ERR_REF_WRONG_KIND";
}

/// <summary>
/// Declares that one attribute on a node is a cross-reference to another node: the attribute
/// name plus its reference facet. A provider either attaches these to its TypeDefinition in
/// code, or (the data form) sets <c>ref</c> on the attribute in its definition file; the
/// registry-derived walk enforces both against the symbol table — so a new reference attr
/// validates for free. Mirrors the TS/Java model.
/// </summary>
public sealed record ReferenceDescriptor(string Attr, ReferenceFacet Facet);

/// <summary>
/// What one reference value names: the path to the target, or the wrong-kind node the untyped
/// lookup found instead, or neither. <see cref="OverDrop"/> marks a <c>..::</c> that climbs above
/// the root package.
/// </summary>
/// <param name="Path">The nodes the lookup walked, from the top-level owner to the target (the last
/// entry). A child inherited through <c>extends</c> is reached through the node it was looked up
/// in, so the path is the address the value used, not the target's physical parents.</param>
/// <param name="Ambiguous">Nodes of two or more listed types that share the name at the step that
/// finds the target: the value is ambiguous and resolves to none of them.</param>
public sealed record ReferenceMatch(
    IReadOnlyList<MetaData>? Path = null,
    MetaData? WrongKind = null,
    bool OverDrop = false,
    IReadOnlyList<MetaData>? Ambiguous = null)
{
    /// <summary>The node the value names, or null.</summary>
    public MetaData? Target => Path is { Count: > 0 } p ? p[^1] : null;
}

/// <summary>Resolve a ref string to a top-level node under the ADR-0042 package-local
/// contract. <c>referrerPkg</c> is the effective package of the node that declares the ref (a
/// bare ref resolves in that package, else root-level).</summary>
public interface ISymbolTable
{
    /// <summary>A top-level node of <paramref name="type"/> by ADR-0059 R2 form.</summary>
    MetaData? Resolve(string type, string reference, string referrerPkg);

    /// <summary>The common case — an <c>object</c>-target reference.</summary>
    MetaData? ResolveObject(string reference, string referrerPkg);

    /// <summary>
    /// Look up one reference value under a facet (<c>spec/metamodel-definitions.md</c>, "How a
    /// reference is looked up"): kind-typed final segment, <c>System.child</c> and
    /// <c>pkg::System.child</c> paths, a bare value found in the referrer's own containers first,
    /// and an untyped second lookup that only tells "wrong kind" from "unresolved".
    /// <paramref name="referrer"/> is the node that declares the attribute; <paramref name="referrerPkg"/>
    /// its R3 package.
    /// </summary>
    ReferenceMatch Lookup(MetaData referrer, string value, ReferenceFacet facet, string referrerPkg);
}

/// <summary>Handed to every validator: the symbol table + an error sink.</summary>
public interface IValidationContext
{
    ISymbolTable Symbols { get; }
    void Error(string code, MetaData node, string message);
}

/// <summary>
/// An imperative validator for a node, carried by its TypeDefinition.
/// INTENTIONALLY UNUSED BY CORE — do not remove as "dead code": it is an extension point
/// (a downstream provider registers a new type with its own validator + error codes — the
/// ADR-0023 thesis) and the escape hatch in the config-driven-validation design (#51) for
/// novel cross-field rules that fit no declarative shape. Core's per-type validation lives
/// in reference descriptors (live) + declarative rule-shapes (#51), not this hook.
/// </summary>
public delegate void NodeValidator(MetaData node, IValidationContext ctx);
