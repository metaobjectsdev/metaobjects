// Core model rule — WARN_APPEND_ONLY_CASCADE_DELETE: a relationship or reference whose
// delete rule would cascade-delete rows of an append-only object (ADR-0074).
// Mirrors TS core/object/append-only-cascade-delete-rule.ts.

using MetaObjects.Core.Systems;
using MetaObjects.Core.Transition;
using MetaObjects.Meta;
using static MetaObjects.Core.Identity.IdentityConstants;
using static MetaObjects.Core.Object.ObjectConstants;
using static MetaObjects.Core.Relationship.RelationshipConstants;
using static MetaObjects.Persistence.Db.DbConstants;
using static MetaObjects.Shared.BaseTypes;

namespace MetaObjects.Core.Object;

/// <summary>
/// Advises <see cref="WARN_APPEND_ONLY_CASCADE_DELETE"/> (never fails <c>verify</c>) when a
/// relationship or foreign-key reference has a delete rule that would delete rows of an
/// append-only entity.
/// </summary>
public sealed class AppendOnlyCascadeDeleteRule : IModelRule
{
    public const string WARN_APPEND_ONLY_CASCADE_DELETE = "WARN_APPEND_ONLY_CASCADE_DELETE";
    public const string RULE_ID = "append-only-cascade-delete";
    private const string Cascade = "cascade";
    private static readonly string[] PairingSuffixes = ["reference", "ref", "id", "key"];

    public static readonly AppendOnlyCascadeDeleteRule Instance = new();

    private AppendOnlyCascadeDeleteRule() { }

    public string Id => RULE_ID;

    public string Description =>
        "Advises when a relationship or reference delete rule would cascade-delete rows of an append-only object.";

    public IEnumerable<ModelRuleFinding> Check(MetaRoot root, ModelRuleContext context)
    {
        var outList = new List<ModelRuleFinding>();
        // ADR-0039: concrete entities hold tables; walk their effective (resolving) references and relationships.
        foreach (var top in root.OwnChildren())
        {
            if (!SystemsRules.IsOwnTopLevel(root, top)) continue;
            if (top is not MetaObject obj || obj.SubType != OBJECT_SUBTYPE_ENTITY || obj.IsAbstract) continue;

            if (AppendOnly.IsAppendOnly(obj, root))
            {
                foreach (var reference in EffectiveReferences(obj))
                    CheckEnforcedReference(obj, reference, outList);
            }
            foreach (var rel in EffectiveRelationships(obj))
                CheckConceptualRelationship(obj, rel, root, outList);
        }
        return outList;
    }

    private static List<MetaData> EffectiveReferences(MetaObject obj) =>
        obj.Children()
            .Where(c => c.Type == TYPE_IDENTITY && c.SubType == IDENTITY_SUBTYPE_REFERENCE)
            .ToList();

    private static List<MetaData> EffectiveRelationships(MetaObject obj) =>
        obj.Children()
            .Where(c => c.Type == TYPE_RELATIONSHIP)
            .ToList();

    private static List<MetaData> AllReferencesTo(MetaObject child, MetaObject parent) =>
        EffectiveReferences(child)
            .Where(c => ReferenceEquals(NamingRefs.RefTarget(c, IDENTITY_REFERENCE_ATTR_REFERENCES), parent))
            .ToList();

    private static List<MetaData> EnforcedReferencesTo(MetaObject child, MetaObject parent) =>
        AllReferencesTo(child, parent)
            .Where(c => c.Attr(IDENTITY_REFERENCE_ATTR_ENFORCE) is not false)
            .ToList();

    private static string? EffectiveOnDelete(MetaData rel)
    {
        if (rel.Attr(RELATIONSHIP_ATTR_ON_DELETE) is string explicitVal && explicitVal.Length > 0)
            return explicitVal;
        return rel.SubType switch
        {
            RELATIONSHIP_SUBTYPE_COMPOSITION => Cascade,
            RELATIONSHIP_SUBTYPE_AGGREGATION => "set-null",
            RELATIONSHIP_SUBTYPE_ASSOCIATION => "restrict",
            _ => null,
        };
    }

    private static string? RefFkField(MetaData reference)
    {
        var raw = reference.Attr(IDENTITY_ATTR_FIELDS);
        if (raw is IEnumerable<string> list)
            return list.FirstOrDefault(s => !string.IsNullOrEmpty(s));
        if (raw is IEnumerable<object?> objs)
            return objs.Select(o => o?.ToString()).FirstOrDefault(s => !string.IsNullOrEmpty(s));
        if (raw is string s)
            return s.Split(',').Select(p => p.Trim()).FirstOrDefault(p => p.Length > 0);
        return null;
    }

    private static string StripOneSuffix(string value)
    {
        foreach (var suffix in PairingSuffixes)
        {
            if (value.Length > suffix.Length && value.EndsWith(suffix, StringComparison.Ordinal))
                return value[..^suffix.Length];
        }
        return value;
    }

    private static HashSet<string> ReferencePairingKeys(MetaData reference)
    {
        var keys = new HashSet<string>(StringComparer.Ordinal);
        void Add(string? val)
        {
            if (string.IsNullOrEmpty(val)) return;
            var lower = val.ToLowerInvariant();
            keys.Add(lower);
            keys.Add(StripOneSuffix(lower));
        }
        Add(reference.Name);
        Add(RefFkField(reference));
        return keys;
    }

    private static MetaData? ResolveRelationshipReference(
        MetaObject holder,
        string relationshipName,
        MetaObject targetEntity,
        string? sourceRefField)
    {
        var candidates = EffectiveReferences(holder)
            .Where(r => RefFkField(r) is not null
                        && ReferenceEquals(NamingRefs.RefTarget(r, IDENTITY_REFERENCE_ATTR_REFERENCES), targetEntity))
            .ToList();
        if (candidates.Count == 0) return null;
        if (candidates.Count == 1) return candidates[0];

        if (!string.IsNullOrEmpty(sourceRefField))
            return candidates.FirstOrDefault(r => RefFkField(r) == sourceRefField);

        var wanted = relationshipName.ToLowerInvariant();
        var paired = candidates.Where(r => ReferencePairingKeys(r).Contains(wanted)).ToList();
        return paired.Count == 1 ? paired[0] : null;
    }

    private static MetaData? FindSiblingRelationship(MetaObject child, MetaData reference, MetaObject parent) =>
        EffectiveRelationships(child).FirstOrDefault(r =>
            r.Attr(RELATIONSHIP_ATTR_THROUGH) is null
            && ReferenceEquals(NamingRefs.RefTarget(r, RELATIONSHIP_ATTR_OBJECT_REF), parent)
            && ReferenceEquals(
                ResolveRelationshipReference(child, r.Name, parent, r.Attr(RELATIONSHIP_ATTR_SOURCE_REF_FIELD) as string),
                reference));

    private static MetaData? FindReverseRelationship(MetaObject child, MetaData reference, MetaObject parent)
    {
        var enforced = EnforcedReferencesTo(child, parent);
        if (enforced.Count != 1 || !ReferenceEquals(enforced[0], reference)) return null;
        var reverse = EffectiveRelationships(parent)
            .Where(r => r.Attr(RELATIONSHIP_ATTR_THROUGH) is null
                        && ReferenceEquals(NamingRefs.RefTarget(r, RELATIONSHIP_ATTR_OBJECT_REF), child))
            .ToList();
        return reverse.Count == 1 ? reverse[0] : null;
    }

    private static bool HasNonThroughRelationshipTo(MetaObject owner, MetaObject target) =>
        EffectiveRelationships(owner).Any(r =>
            r.Attr(RELATIONSHIP_ATTR_THROUGH) is null
            && ReferenceEquals(NamingRefs.RefTarget(r, RELATIONSHIP_ATTR_OBJECT_REF), target));

    private static bool IsToOne(string? card) =>
        card is not null && card.ToLowerInvariant() is "one" or "many-to-one" or "one-to-one";

    private static bool IsToMany(string? card) =>
        card is not null && card.ToLowerInvariant() is "many" or "one-to-many";

    private static ModelRuleFinding FindingFor(MetaObject owner, MetaData member, string message)
    {
        if (ReferenceEquals(member.Parent, owner))
            return new ModelRuleFinding(ModelRuleSeverity.Warn, WARN_APPEND_ONLY_CASCADE_DELETE, message, Node: member);
        return new ModelRuleFinding(
            ModelRuleSeverity.Warn,
            WARN_APPEND_ONLY_CASCADE_DELETE,
            message,
            Path: $"{RulesCheck.Address(owner)}.{member.Name}");
    }

    private static void CheckEnforcedReference(MetaObject child, MetaData reference, List<ModelRuleFinding> outList)
    {
        if (reference.Attr(IDENTITY_REFERENCE_ATTR_ENFORCE) is false) return;

        // Tier 1: explicit @onDelete directly on the identity.reference governs.
        if (reference.Attr(IDENTITY_ATTR_ON_DELETE) is string refOnDelete && refOnDelete.Length > 0)
        {
            if (refOnDelete == Cascade)
            {
                var targetName = NamingRefs.RefTarget(reference, IDENTITY_REFERENCE_ATTR_REFERENCES)?.Name
                    ?? reference.Attr(IDENTITY_REFERENCE_ATTR_REFERENCES)?.ToString() ?? "";
                outList.Add(FindingFor(
                    child,
                    reference,
                    $"reference \"{reference.Name}\" on append-only entity \"{child.Name}\" sets @onDelete: cascade to \"{targetName}\", " +
                    $"which would delete rows of \"{child.Name}\" when a \"{targetName}\" is deleted. Set @onDelete: restrict (or no-action) instead."));
            }
            return;
        }

        if (NamingRefs.RefTarget(reference, IDENTITY_REFERENCE_ATTR_REFERENCES) is not MetaObject parent
            || parent.SubType != OBJECT_SUBTYPE_ENTITY) return;

        // Tier 2: correlated sibling relationship on `child` governs over any parent-side relationship.
        var sibling = FindSiblingRelationship(child, reference, parent);
        if (sibling is not null)
        {
            if (EffectiveOnDelete(sibling) == Cascade)
            {
                outList.Add(FindingFor(
                    child,
                    sibling,
                    $"relationship \"{sibling.Name}\" on append-only entity \"{child.Name}\" has delete rule \"cascade\" to \"{parent.Name}\", " +
                    $"which would delete rows of \"{child.Name}\" when a \"{parent.Name}\" is deleted. Set @onDelete: restrict (or no-action) instead."));
            }
            return;
        }

        // Tier 3: correlated reverse relationship on `parent`.
        var reverse = FindReverseRelationship(child, reference, parent);
        if (reverse is not null && EffectiveOnDelete(reverse) == Cascade)
        {
            outList.Add(FindingFor(
                parent,
                reverse,
                $"relationship \"{reverse.Name}\" on \"{parent.Name}\" has delete rule \"cascade\" targeting append-only entity \"{child.Name}\", " +
                $"which would delete rows of \"{child.Name}\" when a \"{parent.Name}\" is deleted. Set @onDelete: restrict (or no-action) instead."));
        }
    }

    private static void CheckConceptualRelationship(MetaObject owner, MetaData rel, MetaRoot root, List<ModelRuleFinding> outList)
    {
        if (rel.Attr(RELATIONSHIP_ATTR_THROUGH) is not null) return;
        if (EffectiveOnDelete(rel) != Cascade) return;
        if (NamingRefs.RefTarget(rel, RELATIONSHIP_ATTR_OBJECT_REF) is not MetaObject targetObj
            || targetObj.SubType != OBJECT_SUBTYPE_ENTITY
            || targetObj.IsAbstract) return;

        // Pairs with any identity.reference are governed solely by the FK pass above.
        if (AllReferencesTo(owner, targetObj).Count > 0 || AllReferencesTo(targetObj, owner).Count > 0) return;

        var card = rel.Attr(RELATIONSHIP_ATTR_CARDINALITY) as string;
        if ((IsToMany(card) || !IsToOne(card)) && AppendOnly.IsAppendOnly(targetObj, root))
        {
            if (HasNonThroughRelationshipTo(targetObj, owner)) return;
            outList.Add(FindingFor(
                owner,
                rel,
                $"relationship \"{rel.Name}\" on \"{owner.Name}\" has delete rule \"cascade\" targeting append-only entity \"{targetObj.Name}\", " +
                $"which would delete rows of \"{targetObj.Name}\" when a \"{owner.Name}\" is deleted. Set @onDelete: restrict (or no-action) instead."));
            return;
        }

        if (IsToOne(card) && AppendOnly.IsAppendOnly(owner, root))
        {
            outList.Add(FindingFor(
                owner,
                rel,
                $"relationship \"{rel.Name}\" on append-only entity \"{owner.Name}\" has delete rule \"cascade\" to \"{targetObj.Name}\", " +
                $"which would delete rows of \"{owner.Name}\" when a \"{targetObj.Name}\" is deleted. Set @onDelete: restrict (or no-action) instead."));
        }
    }
}
