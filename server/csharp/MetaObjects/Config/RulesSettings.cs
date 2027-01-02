// ADR-0066 — the project settings the business-rules vocabulary reads, from the `rules`
// and `verify` blocks of `.metaobjects/config.json`. Every port reads the same keys with
// the same defaults. A key that is absent takes its default, which is always the
// behaviour a project had before the setting existed. Mirrors
// server/typescript/packages/metadata/src/rules-settings.ts.

namespace MetaObjects.Config;

/// <summary>The resolved settings, every absent key at its default. Each value is the
/// lower-case spelling the config uses.</summary>
/// <param name="PermissionNames"><c>rules.permissions.names</c>: <c>derive</c> (default), <c>advise</c>, <c>require</c>.</param>
/// <param name="LifecycleCreate"><c>rules.lifecycle.create</c>: <c>initial</c> (default) or <c>any</c>. Read and validated; changes nothing yet.</param>
/// <param name="LifecycleCommands"><c>rules.lifecycle.commands</c>: <c>unclaimed</c> (default), <c>all</c>, <c>none</c>.</param>
/// <param name="LifecycleUnreachable"><c>verify.lifecycle.unreachable</c>: <c>warn</c> (default), <c>error</c>, <c>off</c>.</param>
/// <param name="RequirementsMissing"><c>verify.requirements.missing</c>: <c>warn</c> (default) or <c>off</c>. Never <c>error</c>.</param>
/// <param name="RequirementsVerified"><c>verify.requirements.verified</c>: <c>warn</c> (default) or <c>required</c>.</param>
public sealed record RulesSettings(
    string PermissionNames = "derive",
    string LifecycleCreate = "initial",
    string LifecycleCommands = "unclaimed",
    string LifecycleUnreachable = "warn",
    string RequirementsMissing = "warn",
    string RequirementsVerified = "warn")
{
    public static readonly string[] PermissionNameValues = ["derive", "advise", "require"];
    public static readonly string[] LifecycleCreateValues = ["initial", "any"];
    public static readonly string[] LifecycleCommandsValues = ["unclaimed", "all", "none"];
    public static readonly string[] LifecycleUnreachableValues = ["warn", "error", "off"];

    public static readonly string[] RequirementsMissingValues = ["warn", "off"];
    public static readonly string[] RequirementsVerifiedValues = ["warn", "required"];

    public const string RequirementsLevelsOptional = "optional";
    public const string RequirementsLevelsRequired = "required";
    public static readonly string[] RequirementsLevelsValues = [RequirementsLevelsOptional, RequirementsLevelsRequired];

    /// <summary><c>verify.requirements.levels</c>: whether every requirement of the project's own needs a
    /// place in the tree. <c>optional</c> (default) asks nothing new; <c>required</c> refuses a requirement
    /// with no level, a tree that does not start at level 1, and a functional level 5 with no level 4
    /// directly above it.</summary>
    public string RequirementsLevels { get; init; } = RequirementsLevelsOptional;

    /// <summary><c>verify.requirements.levelOne</c>: how many functional level 1 requirements the project
    /// has of its own. Null (default) counts nothing.</summary>
    public long? RequirementsLevelOne { get; init; }

    /// <summary><c>verify.requirements.answered</c>: the packages whose non-functional requirements with no
    /// level, or at level 3 or deeper, each need an answer. Empty (default) asks nothing.</summary>
    public IReadOnlyList<string> RequirementsAnswered { get; init; } = [];

    /// <summary>Has the project switched on any of <c>levels</c>, <c>levelOne</c> or <c>answered</c>? Then
    /// code generation writes nothing while the requirement gate reports an error (ADR-0057
    /// Amendment 3).</summary>
    public bool RefusesBeforeGenerating =>
        RequirementsLevels == RequirementsLevelsRequired || RequirementsLevelOne is not null || RequirementsAnswered.Count > 0;

    /// <summary>Every key at its default.</summary>
    public static readonly RulesSettings Default = new();
}
