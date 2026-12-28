// M2MNavigation — codegen-side descriptor for a many-to-many relationship (FR-018).
//
// Mirrors the TS codegen relation-resolver's buildM2mEntry: walk a source
// entity's relationships, and for each `@cardinality: "many"` + `@through`
// relationship derive the junction FK columns from the junction entity's two
// identity.reference children (the SSOT) via the shared M2MDerivation helper —
// hetero / directed-self-join / symmetric. Codegen reads these descriptors to
// emit the entity navigation collection (EntityGenerator), the EF UsingEntity
// wiring (DbContextGenerator), and the REST traversal route (RoutesGenerator).
//
// The descriptor carries LOGICAL junction FK field names. The generated EF code
// addresses the junction/target via their PascalCased property names (EF maps each
// property to its physical column through the [Column] attribute), so codegen never
// needs the physical column name — that resolution lives in the entity generator.

using MetaObjects.Core.Relationship;
using MetaObjects.Meta;
using static MetaObjects.Core.Relationship.RelationshipConstants;

namespace MetaObjects.Codegen.Generators;

/// <summary>
/// A resolved many-to-many navigation on a source entity: the target entity, the
/// junction entity, and the source/target junction FK fields (logical + physical),
/// plus the symmetric flag. Derived from metadata at codegen time.
/// </summary>
public sealed record M2MNavigation(
    MetaObject Source,
    MetaRelationship Relationship,
    MetaObject Target,
    MetaObject Junction,
    /// <summary>Logical junction FK field holding the SOURCE key (e.g. "postId").</summary>
    string SourceField,
    /// <summary>Logical junction FK field holding the TARGET key (e.g. "tagId").</summary>
    string TargetField,
    bool Symmetric,
    IReadOnlyList<ReferenceKeyPair>? SourceKeyPairs = null,
    IReadOnlyList<ReferenceKeyPair>? TargetKeyPairs = null)
{
    /// <summary>The navigation member name (the relationship name, e.g. "tags").</summary>
    public string Name => Relationship.Name;

    /// <summary>
    /// The entity that DECLARES the relationship. Under <c>extends</c> that is not
    /// <see cref="Source"/>: the builder walks the RESOLVING <c>Relationships()</c>, so
    /// <see cref="Source"/> is whichever entity INHERITED the relationship, while
    /// <c>Relationship.Parent</c> is the one that declared it.
    /// </summary>
    public MetaObject DeclaringEntity => Relationship.Parent as MetaObject ?? Source;

    /// <summary>
    /// True when the target entity is the relationship's subject (self-join) — matched
    /// against BOTH the navigating <see cref="Source"/> and the
    /// <see cref="DeclaringEntity"/>, the same pair M2MDerivation accepts.
    ///
    /// Compared by OBJECT IDENTITY, never by short name — the same predicate
    /// <c>M2MDerivation</c> uses, so the descriptor cannot disagree with the FK
    /// derivation that produced it. A short-name compare said "self-join" for a
    /// cross-package M:N whose target merely shares a short name with the subject,
    /// while the derivation correctly called it hetero.
    ///
    /// Load-bearing: DbContextGenerator excludes self-joins from the EF
    /// <c>UsingEntity</c> wiring and EntityGenerator marks their navigation
    /// <c>[NotMapped]</c> (it is route-traversed). Before the derivation fix an
    /// inherited self-join threw and the whole navigation was dropped, so this never
    /// ran on one; getting it wrong now turns that silent drop into silently WRONG
    /// EF configuration.
    /// </summary>
    public bool IsSelfJoin =>
        ReferenceEquals(Source, Target) || ReferenceEquals(DeclaringEntity, Target);
}

/// <summary>
/// Builds <see cref="M2MNavigation"/> descriptors from metadata — the single place
/// codegen derives M:N junction columns. Shared by the entity / DbContext / routes
/// generators so they agree on the wiring.
/// </summary>
public static class M2MNavigationBuilder
{
    /// <summary>
    /// All M:N navigations VISIBLE on <paramref name="entity"/> — every relationship in
    /// its EFFECTIVE view (<c>Relationships()</c> is resolving: own + inherited via
    /// <c>extends</c>) carrying <c>@cardinality: "many"</c> + <c>@through</c>. NOT own-only:
    /// believing otherwise is what produced the declaring-vs-visiting bug this class's
    /// <see cref="M2MNavigation.DeclaringEntity"/> now guards. Returns an empty list for an
    /// entity with no M:N relationships.
    ///
    /// A relationship whose junction FK columns cannot be derived is skipped, reporting the
    /// derivation's own reason through <paramref name="onWarn"/> when supplied. Owner ruling
    /// 2026-09-20: an un-pairable junction is now a LOAD ERROR in every port
    /// (<c>ValidationPasses.ValidateM2MJunctionPairing</c>, rule (f) — it runs this SAME
    /// derivation, so the two cannot drift apart), so for a root that passed loader
    /// validation this branch is UNREACHABLE — nothing that loads can carry a junction this
    /// walk cannot pair. It stays as defence-in-depth for a root assembled WITHOUT loader
    /// validation (e.g. built programmatically, bypassing <c>MetaDataLoader</c>). Callers
    /// without a channel keep the silent skip (mirrors the TS relation-resolver).
    /// </summary>
    public static IReadOnlyList<M2MNavigation> For(MetaObject entity, MetaRoot root, Action<string>? onWarn = null)
    {
        var result = new List<M2MNavigation>();
        foreach (var rel in entity.Relationships())
        {
            if (rel.Cardinality != CARDINALITY_MANY || rel.Through is null) continue;
            if (Build(entity, rel, root, onWarn) is { } nav) result.Add(nav);
        }
        return result;
    }

    private static M2MNavigation? Build(MetaObject source, MetaRelationship rel, MetaRoot root, Action<string>? onWarn = null)
    {
        if (rel.ObjectRef is not { } targetRef || rel.Through is not { } throughRef) return null;
        var target = global::MetaObjects.NamingRefs.RefTarget(rel, RELATIONSHIP_ATTR_OBJECT_REF) as MetaObject;
        var junction = global::MetaObjects.NamingRefs.RefTarget(rel, RELATIONSHIP_ATTR_THROUGH) as MetaObject;
        if (target is null || junction is null) return null;

        // Owner ruling 2026-09-20: an un-pairable junction is a LOAD ERROR
        // (ValidationPasses.ValidateM2MJunctionPairing, rule (f) — the real gate, and it
        // runs this SAME derivation so the two cannot disagree). A root that came through
        // MetaDataLoader can never reach this catch: it would already have failed to load.
        // This is defence-in-depth ONLY for a root assembled without loader validation.
        M2MReferences refs;
        IReadOnlyList<ReferenceKeyPair>? sourceKeyPairs;
        IReadOnlyList<ReferenceKeyPair>? targetKeyPairs;
        try
        {
            refs = M2MDerivation.DeriveM2MReferences(rel, source, root);
            sourceKeyPairs = MetaReferenceIdentity.CompositeKeyPairs(junction, refs.Source);
            targetKeyPairs = MetaReferenceIdentity.CompositeKeyPairs(junction, refs.Target);
        }
        catch (Exception ex) when (ex is M2MDerivationException or InvalidOperationException)
        {
            onWarn?.Invoke(
                $"M:N relationship \"{rel.Name}\" on entity \"{source.Name}\" gets no traversal route: its " +
                $"@through junction \"{CSharpNaming.StripPkg(throughRef)}\" could not be paired — " +
                $"{ex.Message}.");
            return null;
        }

        return new M2MNavigation(
            Source: source,
            Relationship: rel,
            Target: target,
            Junction: junction,
            SourceField: refs.Source.Fields[0],
            TargetField: refs.Target.Fields[0],
            Symmetric: rel.Symmetric,
            SourceKeyPairs: sourceKeyPairs,
            TargetKeyPairs: targetKeyPairs);
    }
}
