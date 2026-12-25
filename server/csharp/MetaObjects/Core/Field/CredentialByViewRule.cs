// Core model rule — WARN_CREDENTIAL_BY_VIEW: a field declares view.password without
// @secret: true. Mirrors TS core/field/credential-by-view-rule.ts.

using MetaObjects.Core.Systems;
using MetaObjects.Meta;
using static MetaObjects.Core.Field.FieldConstants;
using static MetaObjects.Core.Object.ObjectConstants;
using static MetaObjects.Presentation.View.ViewConstants;
using static MetaObjects.Shared.BaseTypes;

namespace MetaObjects.Core.Field;

/// <summary>
/// Advises <see cref="WARN_CREDENTIAL_BY_VIEW"/> when a field declares <c>view.password</c>
/// without an effective <c>@secret: true</c>. Registered under <c>metaobjects-core-types</c>
/// so <c>dotnet meta verify</c> runs it through the model-rules gate.
/// </summary>
public sealed class CredentialByViewRule : IModelRule
{
    public const string WARN_CREDENTIAL_BY_VIEW = "WARN_CREDENTIAL_BY_VIEW";
    public const string RULE_ID = "credential-by-view";

    public static readonly CredentialByViewRule Instance = new();

    private CredentialByViewRule() { }

    public string Id => RULE_ID;

    public string Description => "Advises when a field declares view.password without @secret: true.";

    public IEnumerable<ModelRuleFinding> Check(MetaRoot root, ModelRuleContext context)
    {
        var outList = new List<ModelRuleFinding>();
        // ADR-0039 sanctioned own: the root has no super chain, and an object's own children are
        // its declared fields (so an inherited field is reported once on its declaring base).
        foreach (var top in root.OwnChildren())
        {
            if (!SystemsRules.IsOwnTopLevel(root, top)) continue;
            if (top.Type == TYPE_FIELD)
            {
                CheckField(top, outList);
            }
            else if (top.Type == TYPE_OBJECT)
            {
                foreach (var child in top.OwnChildren())
                {
                    if (child.Type != TYPE_FIELD) continue;
                    if (top.SubType == OBJECT_SUBTYPE_VALUE) CheckValueMember(top, child, outList);
                    else CheckField(child, outList);
                }
            }
        }
        return outList;
    }

    // A value object goes into an answer whole, so a form view there hides nothing.
    private static void CheckValueMember(MetaData value, MetaData field, List<ModelRuleFinding> outList)
    {
        // ADR-0039: both reads resolve — an inherited view or mark counts for the member that is sent.
        if (field.Attr(FIELD_ATTR_SECRET) is true) return;
        if (!field.Children().Any(c => c.Type == TYPE_VIEW && c.SubType == VIEW_SUBTYPE_PASSWORD)) return;
        outList.Add(new ModelRuleFinding(
            ModelRuleSeverity.Warn,
            WARN_CREDENTIAL_BY_VIEW,
            $"field \"{field.Name}\" of value object \"{value.Name}\" uses view.password, but its value IS sent: a value " +
            "object goes into an answer whole, and view.password only masks the form input. Move the secret to the " +
            "entity, as a field of its own, and mark it @secret: true.",
            Node: field));
    }

    private static bool OwnsPasswordView(MetaData field) =>
        // ADR-0039 sanctioned own: report the declaration once, on the field that declares
        // view.password, rather than repeating it on every extending field or subtype.
        field.OwnChildren().Any(c => c.Type == TYPE_VIEW && c.SubType == VIEW_SUBTYPE_PASSWORD);

    private static void CheckField(MetaData field, List<ModelRuleFinding> outList)
    {
        if (!OwnsPasswordView(field)) return;
        // ADR-0039: resolving — @secret: true inherited via extends satisfies the check.
        if (field.Attr(FIELD_ATTR_SECRET) is true) return;
        outList.Add(new ModelRuleFinding(
            ModelRuleSeverity.Warn,
            WARN_CREDENTIAL_BY_VIEW,
            $"field \"{field.Name}\" uses view.password without @secret: true. Marking a credential " +
            "through a UI view is deprecated and will stop hiding the field at the next major; " +
            "add @secret: true (or run `meta upgrade --apply`).",
            Node: field));
    }
}
