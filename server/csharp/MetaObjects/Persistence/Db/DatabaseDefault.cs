// Which of a field's two defaults applies, and is it a value or a SQL expression?
//
// @default is a plain value. @dbDefault is a SQL expression the database works out. The one overlap
// is the list below: before @dbDefault existed, @default carried these spellings, and models written
// that way keep working. The list is matched whole and is the same in every port
// (fixtures/default-expression-conformance/expected.json). Nothing else is read as SQL, so
// `Untitled()` is text. Mirrors TypeScript's default-expression.ts.

using MetaObjects.Core.Systems;
using MetaObjects.Meta;
using static MetaObjects.Core.Field.FieldConstants;
using static MetaObjects.Persistence.Db.DbConstants;
using static MetaObjects.Shared.BaseTypes;

namespace MetaObjects.Persistence.Db;

/// <summary>Reads a field's starting value: the plain <c>@default</c>, or the expression the database works out.</summary>
public static class DatabaseDefault
{
    /// <summary>
    /// The <c>@default</c> spellings still read as a database expression, lower-cased. Closed: a new
    /// expression is written as <c>@dbDefault</c>.
    /// </summary>
    public static readonly IReadOnlyList<string> Spellings =
    [
        "now",
        "now()",
        "current_timestamp",
        "current_date",
        "current_time",
        "gen_random_uuid()",
    ];

    /// <summary>
    /// The SQL a listed <c>@default</c> spelling stands for, or null when the value is plain. Bare
    /// <c>now</c> is not SQL, so it reads as <c>now()</c>; every other spelling is kept as written.
    /// </summary>
    public static string? Spelling(object? value)
    {
        if (value is not string text || !Spellings.Contains(text, StringComparer.OrdinalIgnoreCase)) return null;
        return text.Equals("now", StringComparison.OrdinalIgnoreCase) ? "now()" : text;
    }

    /// <summary>The field's <c>@dbDefault</c>, or null when it sets none. ADR-0039: resolving, inherited through extends.</summary>
    public static string? Declared(MetaData field) => field.Attr(FIELD_ATTR_DB_DEFAULT) as string;

    /// <summary>The SQL expression the database fills this field with, or null when it has none.</summary>
    public static string? Expression(MetaData field)
    {
        if (Declared(field) is { } declared) return declared;
        // An enum's @default names a member, so a member called `now` is a value.
        // ADR-0039: resolving, as Declared.
        return field.SubType == FIELD_SUBTYPE_ENUM ? null : Spelling(field.Attr(FIELD_ATTR_DEFAULT));
    }

    /// <summary>The field's <c>@default</c> when it is a plain value; null when the database fills it.</summary>
    public static object? Plain(MetaData field) =>
        Expression(field) is null ? field.Attr(FIELD_ATTR_DEFAULT) : null;

    /// <summary>Whether either attribute gives the field a starting value.</summary>
    public static bool HasStartingValue(MetaData field) =>
        field.Attr(FIELD_ATTR_DEFAULT) is not null || Declared(field) is not null;
}

/// <summary>
/// Advises <see cref="WARN_DEFAULT_IS_EXPRESSION"/> when <c>@default</c> holds a database expression
/// that belongs in <c>@dbDefault</c>. Registered under <c>metaobjects-db</c>.
/// </summary>
public sealed class DefaultIsExpressionRule : IModelRule
{
    /// <summary>A <c>@default</c> holds one of the old database-expression spellings.</summary>
    public const string WARN_DEFAULT_IS_EXPRESSION = "WARN_DEFAULT_IS_EXPRESSION";

    /// <summary>The rule's id.</summary>
    public const string RULE_ID = "default-is-expression";

    /// <summary>The shared singleton.</summary>
    public static readonly DefaultIsExpressionRule Instance = new();

    private DefaultIsExpressionRule() { }

    /// <inheritdoc/>
    public string Id => RULE_ID;

    /// <inheritdoc/>
    public string Description => "Advises when @default holds a database expression that belongs in @dbDefault.";

    /// <inheritdoc/>
    public IEnumerable<ModelRuleFinding> Check(MetaRoot root, ModelRuleContext context)
    {
        // ADR-0039 sanctioned own: the root has no super chain, and an inherited field is reported
        // once, on the base that declares it.
        foreach (var top in root.OwnChildren())
        {
            if (!SystemsRules.IsOwnTopLevel(root, top)) continue;
            if (top.Type == TYPE_FIELD)
            {
                if (CheckField(null, top) is { } finding) yield return finding;
                continue;
            }
            foreach (var child in top.OwnChildren())
                if (child.Type == TYPE_FIELD && CheckField(top.Name, child) is { } finding)
                    yield return finding;
        }
    }

    private static ModelRuleFinding? CheckField(string? owner, MetaData field)
    {
        if (field.SubType == FIELD_SUBTYPE_ENUM) return null;
        // ADR-0039 sanctioned own: reported once, on the field that declares the value.
        var value = field.OwnAttr(FIELD_ATTR_DEFAULT);
        if (DatabaseDefault.Spelling(value) is not { } expression) return null;
        var name = owner is null ? field.Name : $"{owner}.{field.Name}";
        return new ModelRuleFinding(
            ModelRuleSeverity.Warn,
            WARN_DEFAULT_IS_EXPRESSION,
            $"field \"{name}\" sets @default: \"{value}\", which is read as a database expression. " +
            $"@default is for a plain value; write @dbDefault: \"{expression}\" (or run `meta upgrade --apply`).",
            Node: field);
    }
}
