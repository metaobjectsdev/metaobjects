// Association -> identity.reference resolution (issue #368).
//
// An entity may declare more than one identity.reference onto the SAME target
// entity (Match.homeTeamRef and Match.awayTeamRef both -> Team). A
// `@cardinality: one` relationship names only its target, so when two
// references match, the target alone cannot say which FK the navigation uses.
// Taking the first match emits a join on the wrong column that typechecks, has
// correct DDL and passes verify — so the ladder below resolves it explicitly or
// not at all. ADR-0029 §5: ambiguity is a load error naming the candidates.
//
// Ported 1:1 from
// typescript/packages/metadata/src/core/relationship/resolve-relationship-reference.ts
// (see also the Python port, relationship_references.py) — that file is the
// authoritative spec; this module mirrors it exactly (same suffix list, same
// order, same "candidate side only" stripping).

using MetaObjects.Meta;

namespace MetaObjects.Core.Relationship;

/// <summary>
/// Which identity.reference does a <c>@cardinality: one</c> relationship
/// navigate through, when its target entity carries more than one
/// identity.reference candidate onto the same target? See
/// <see cref="ResolveRelationshipReference"/> for the four-step ladder.
/// </summary>
public static class RelationshipReferences
{
    /// <summary>
    /// Trailing suffixes stripped from a CANDIDATE's name/FK field when building its
    /// pairing keys. Ordered — first match wins, so "reference" is tested before
    /// "ref". Never applied to the relationship name (see ReferencePairingKeys).
    /// </summary>
    private static readonly string[] PairingSuffixes = ["reference", "ref", "id", "key"];

    private static string StripOneSuffix(string value)
    {
        foreach (var suffix in PairingSuffixes)
        {
            if (value.Length > suffix.Length && value.EndsWith(suffix, StringComparison.Ordinal))
            {
                return value[..^suffix.Length];
            }
        }
        return value;
    }

    /// <summary>The FK field a reference is anchored on (first column).</summary>
    internal static string? RefFkField(MetaReferenceIdentity reference)
    {
        var fields = reference.Fields;
        return fields.Count > 0 ? fields[0] : null;
    }

    /// <summary>Result of matching <c>@sourceRefField</c> against candidate references.</summary>
    public enum SourceRefFieldMatchKind { Matched, Ambiguous, None }

    /// <summary>Outcome of matching <c>@sourceRefField</c> against candidate references.</summary>
    public readonly record struct SourceRefFieldMatch(
        SourceRefFieldMatchKind Kind,
        MetaReferenceIdentity? Reference,
        int MatchCount);

    /// <summary>
    /// Render candidate references as <c>name(fkField)</c> or <c>name(fieldA, fieldB, ...)</c>
    /// so composite references sharing a prefix column print distinguishably.
    /// </summary>
    public static string FormatReferenceCandidates(IReadOnlyList<MetaReferenceIdentity> candidates) =>
        string.Join(", ", candidates.Select(c => $"{c.Name}({string.Join(", ", c.Fields)})"));

    /// <summary>
    /// Pick one candidate reference by <c>@sourceRefField</c>:
    /// (1) candidates whose first column is <paramref name="declared"/>: exactly one -> take it;
    /// (2) otherwise candidates that have <paramref name="declared"/> as any column: exactly one -> take it;
    /// (3) otherwise ambiguous (&gt; 1) or none (0).
    /// </summary>
    public static SourceRefFieldMatch MatchReferenceBySourceRefField(
        IReadOnlyList<MetaReferenceIdentity> candidates, string declared)
    {
        var firstMatches = candidates
            .Where(c => c.Fields.Count > 0 && string.Equals(c.Fields[0], declared, StringComparison.Ordinal))
            .ToList();
        if (firstMatches.Count == 1)
            return new(SourceRefFieldMatchKind.Matched, firstMatches[0], 1);

        var anyMatches = candidates
            .Where(c => c.Fields.Contains(declared, StringComparer.Ordinal))
            .ToList();
        if (anyMatches.Count == 1)
            return new(SourceRefFieldMatchKind.Matched, anyMatches[0], 1);
        if (anyMatches.Count > 1)
            return new(SourceRefFieldMatchKind.Ambiguous, null, anyMatches.Count);
        return new(SourceRefFieldMatchKind.None, null, 0);
    }

    private static HashSet<string> PairingKeysFor(MetaReferenceIdentity reference, IEnumerable<string> fields)
    {
        var keys = new HashSet<string>(StringComparer.Ordinal);
        void Add(string? value)
        {
            if (string.IsNullOrEmpty(value)) return;
            string lower = value.ToLowerInvariant();
            keys.Add(lower);
            keys.Add(StripOneSuffix(lower));
        }
        Add(reference.Name);
        foreach (var field in fields) Add(field);
        return keys;
    }

    /// <summary>
    /// The set of lowercased names a candidate reference answers to: its own
    /// name and every FK column in its <c>@fields</c>, each with and without one stripped suffix.
    /// Ordinal, culture-invariant lowercasing — behaviour must not vary by locale.
    /// </summary>
    public static HashSet<string> ReferencePairingKeys(MetaReferenceIdentity reference) =>
        PairingKeysFor(reference, reference.Fields);

    /// <summary>
    /// Every identity.reference on <paramref name="holder"/> whose <c>@references</c> is bound to
    /// <paramref name="target"/> (ADR-0059 R7: identity of the bound target, never a short name).
    /// </summary>
    public static List<MetaReferenceIdentity> ReferenceCandidatesFor(MetaObject holder, MetaData target) =>
        holder.ReferenceIdentities()
            .Where(r => RefFkField(r) is not null)
            .Where(r => ReferenceEquals(NamingRefs.RefTarget(r, IDENTITY_REFERENCE_ATTR_REFERENCES), target))
            .ToList();

    /// <summary>
    /// Which identity.reference does this <c>@cardinality: one</c> relationship
    /// navigate through? The ladder, in order:
    /// <list type="number">
    ///   <item>exactly one candidate -> that one (the common case; unchanged behaviour)</item>
    ///   <item><c>@sourceRefField</c> declared -> unique first-column match, else unique
    ///     any-column match, SHORT-CIRCUITING (does not fall through to name-pairing on a miss)</item>
    ///   <item>exactly one candidate name-pairs (unique match on name + first column, else unique
    ///     match on name + any column) -> that one</item>
    ///   <item>otherwise -> null (caller reports the ambiguity)</item>
    /// </list>
    /// Returns null for "no candidate" and "cannot choose" alike; callers that need to
    /// tell them apart use <see cref="ReferenceCandidatesFor"/>.
    /// Candidates are the references bound to the relationship's target node.
    /// </summary>
    public static MetaReferenceIdentity? ResolveRelationshipReference(
        MetaObject holder, string relationshipName, MetaData target, string? sourceRefField = null) =>
        ResolveFromCandidates(ReferenceCandidatesFor(holder, target), relationshipName, sourceRefField);

    private static MetaReferenceIdentity? ResolveFromCandidates(
        List<MetaReferenceIdentity> candidates, string relationshipName, string? sourceRefField)
    {
        if (candidates.Count == 0) return null;
        if (candidates.Count == 1) return candidates[0];

        if (!string.IsNullOrEmpty(sourceRefField))
        {
            var match = MatchReferenceBySourceRefField(candidates, sourceRefField);
            return match.Kind == SourceRefFieldMatchKind.Matched ? match.Reference : null;
        }

        string wanted = relationshipName.ToLowerInvariant();
        var pairedFirst = candidates
            .Where(r => PairingKeysFor(r, r.Fields.Take(1)).Contains(wanted))
            .ToList();
        if (pairedFirst.Count == 1) return pairedFirst[0];

        var pairedAny = candidates
            .Where(r => ReferencePairingKeys(r).Contains(wanted))
            .ToList();
        return pairedAny.Count == 1 ? pairedAny[0] : null;
    }
}
