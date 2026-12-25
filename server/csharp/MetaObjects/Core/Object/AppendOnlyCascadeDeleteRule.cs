// Core model rule — WARN_APPEND_ONLY_CASCADE_DELETE: a relationship or reference whose
// delete rule would cascade-delete rows of an append-only object (ADR-0074).
// Mirrors TS core/object/append-only-cascade-delete-rule.ts.

using MetaObjects.Core.Systems;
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

    public static readonly AppendOnlyCascadeDeleteRule Instance = new();

    private AppendOnlyCascadeDeleteRule() { }

    public string Id => RULE_ID;

    public string Description =>
        "Advises when a relationship or reference delete rule would cascade-delete rows of an append-only object.";

    public IEnumerable<ModelRuleFinding> Check(MetaRoot root, ModelRuleContext context)
    {
        var outList = new List<ModelRuleFinding>();
        // ADR-0039 sanctioned own: report each cascading relationship once on the declaring object.
        foreach (var top in root.OwnChildren())
        {
            if (!SystemsRules.IsOwnTopLevel(root, top)) continue;
            if (top is not MetaObject obj || obj.SubType != OBJECT_SUBTYPE_ENTITY) continue;
            var objAppendOnly = AppendOnly.IsAppendOnly(obj, root);
            foreach (var child in obj.OwnChildren())
            {
                if (child.Type == TYPE_RELATIONSHIP)
                    CheckRelationship(obj, child, root, outList);
                else if (objAppendOnly && child.Type == TYPE_IDENTITY && child.SubType == IDENTITY_SUBTYPE_REFERENCE)
                    CheckReference(obj, child, outList);
            }
        }
        return outList;
    }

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

    private static List<MetaData> ReferencesTo(MetaObject child, MetaObject parent) =>
        child.Children()
            .Where(c => c.Type == TYPE_IDENTITY && c.SubType == IDENTITY_SUBTYPE_REFERENCE
                        && c.Attr(IDENTITY_REFERENCE_ATTR_ENFORCE) is not false
                        && ReferenceEquals(NamingRefs.RefTarget(c, IDENTITY_REFERENCE_ATTR_REFERENCES), parent))
            .ToList();

    private static bool OverriddenAwayFromCascade(MetaObject child, MetaObject parent)
    {
        var refs = ReferencesTo(child, parent);
        if (refs.Count == 0) return false;
        return refs.All(r => r.Attr(IDENTITY_ATTR_ON_DELETE) is string d && d.Length > 0 && d != Cascade);
    }

    private static bool IsToOne(string? card) =>
        card is not null && card.ToLowerInvariant() is "one" or "many-to-one" or "one-to-one";

    private static bool IsToMany(string? card) =>
        card is not null && card.ToLowerInvariant() is "many" or "one-to-many";

    private static void CheckRelationship(MetaObject owner, MetaData rel, MetaRoot root, List<ModelRuleFinding> outList)
    {
        if (rel.Attr(RELATIONSHIP_ATTR_THROUGH) is not null) return;
        if (EffectiveOnDelete(rel) != Cascade) return;
        if (NamingRefs.RefTarget(rel, RELATIONSHIP_ATTR_OBJECT_REF) is not MetaObject targetObj
            || targetObj.SubType != OBJECT_SUBTYPE_ENTITY) return;

        var card = rel.Attr(RELATIONSHIP_ATTR_CARDINALITY) as string;
        var ownerHoldsFk = ReferencesTo(owner, targetObj).Count > 0;
        var targetHoldsFk = ReferencesTo(targetObj, owner).Count > 0;

        var parentToChild = IsToMany(card) || (targetHoldsFk && !ownerHoldsFk) || (!IsToOne(card) && !ownerHoldsFk);
        if (parentToChild && AppendOnly.IsAppendOnly(targetObj, root) && !OverriddenAwayFromCascade(targetObj, owner))
        {
            outList.Add(new ModelRuleFinding(
                ModelRuleSeverity.Warn,
                WARN_APPEND_ONLY_CASCADE_DELETE,
                $"relationship \"{rel.Name}\" on \"{owner.Name}\" has delete rule \"cascade\" targeting append-only entity \"{targetObj.Name}\", " +
                $"which would delete rows of \"{targetObj.Name}\" when a \"{owner.Name}\" is deleted. Set @onDelete: restrict (or no-action) instead.",
                Node: rel));
            return;
        }

        var childToParent = (IsToOne(card) && (!targetHoldsFk || ownerHoldsFk)) || (ownerHoldsFk && !IsToMany(card));
        if (childToParent && AppendOnly.IsAppendOnly(owner, root) && !OverriddenAwayFromCascade(owner, targetObj))
        {
            outList.Add(new ModelRuleFinding(
                ModelRuleSeverity.Warn,
                WARN_APPEND_ONLY_CASCADE_DELETE,
                $"relationship \"{rel.Name}\" on append-only entity \"{owner.Name}\" has delete rule \"cascade\" to \"{targetObj.Name}\", " +
                $"which would delete rows of \"{owner.Name}\" when a \"{targetObj.Name}\" is deleted. Set @onDelete: restrict (or no-action) instead.",
                Node: rel));
        }
    }

    private static void CheckReference(MetaObject owner, MetaData reference, List<ModelRuleFinding> outList)
    {
        if (reference.Attr(IDENTITY_REFERENCE_ATTR_ENFORCE) is false) return;
        if (reference.Attr(IDENTITY_ATTR_ON_DELETE) as string != Cascade) return;
        var targetName = NamingRefs.RefTarget(reference, IDENTITY_REFERENCE_ATTR_REFERENCES)?.Name
            ?? reference.Attr(IDENTITY_REFERENCE_ATTR_REFERENCES)?.ToString() ?? "";
        outList.Add(new ModelRuleFinding(
            ModelRuleSeverity.Warn,
            WARN_APPEND_ONLY_CASCADE_DELETE,
            $"reference \"{reference.Name}\" on append-only entity \"{owner.Name}\" sets @onDelete: cascade to \"{targetName}\", " +
            $"which would delete rows of \"{owner.Name}\" when a \"{targetName}\" is deleted. Set @onDelete: restrict (or no-action) instead.",
            Node: reference));
    }
}
