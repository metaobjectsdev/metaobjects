// API settings — `api` in .metaobjects/config.json, read by every port's codegen: the page size of
// a generated list route (`api.pagination`), what a generated create/PUT/PATCH route does with a
// body key the entity does not declare (`api.unknownFields`), and whether generated CRUD routes
// require a policy and actor resolver (`api.guard`, ADR-0066 Amendment 1). `api.rowCheck` (ADR-0073)
// asks that policy again with the loaded row; this port does not generate the check, so while it is on
// codegen refuses the generators that read and write rows. Carried on the loaded root, like WireFormat.

namespace MetaObjects.Meta;

/// <summary>What a generated write route does with an undeclared body key (<c>api.unknownFields</c>).</summary>
public enum UnknownFieldsMode
{
    /// <summary>The default: <c>400 { "error": "unknown_fields", "fields": [...] }</c>, nothing written.</summary>
    Reject,
    /// <summary>The behaviour before 1.3: undeclared keys are silently ignored.</summary>
    Drop,
}

/// <summary>Whether generated CRUD routes enforce derived permission points (<c>api.guard</c>, ADR-0066 Amendment 1).</summary>
public enum ApiGuardMode
{
    /// <summary>Derived CRUD routes stay unguarded (explicit <c>"open"</c>, silent in verify).</summary>
    Open,
    /// <summary>Every derived CRUD verb asks the package's policy and requires an actor resolver at mount.</summary>
    Required,
}

/// <summary><c>api.pagination</c>: a list route with no <c>limit</c> returns <paramref name="DefaultLimit"/> rows,
/// and a <c>limit</c> above <paramref name="MaxLimit"/> is <c>400 { "error": "limit_too_large", "maxLimit": N }</c>.</summary>
public sealed record ApiPagination(int DefaultLimit, int MaxLimit);

/// <summary>The project's <c>api</c> block. A project that sets nothing pages at <see cref="DefaultPageLimit"/> with a ceiling of <see cref="DefaultMaxPageLimit"/>, rejects unknown fields, and leaves <see cref="Guard"/> unset (open, with a verify advisory).</summary>
public sealed record ApiSettings(
    ApiPagination? Pagination,
    UnknownFieldsMode UnknownFields = UnknownFieldsMode.Reject,
    ApiGuardMode? Guard = null,
    bool RowCheck = false)
{
    /// <summary>What a tree loaded with no project carries.</summary>
    public static readonly ApiSettings Default = new(null, UnknownFieldsMode.Reject, null);

    /// <summary>True iff <c>api.guard</c> is <c>"required"</c>.</summary>
    public bool IsGuarded => Guard == ApiGuardMode.Required;

    /// <summary>The rows a list with no <c>limit</c> answers when the project sets no <c>api.pagination</c>:
    /// the same 50 in every port.</summary>
    public const int DefaultPageLimit = 50;

    /// <summary>The largest <c>limit</c> a list accepts when the project sets no <c>api.pagination</c>:
    /// the same 1000 in every port. A larger <c>limit</c> is refused with <c>400 limit_too_large</c>.</summary>
    public const int DefaultMaxPageLimit = 1000;

    /// <summary>What <c>dotnet meta init</c> writes for a new project.</summary>
    public const int InitDefaultLimit = DefaultPageLimit;
    /// <summary>What <c>dotnet meta init</c> writes for a new project.</summary>
    public const int InitMaxLimit = DefaultMaxPageLimit;

    /// <summary>The setting the tree <paramref name="node"/> belongs to carries, else <see cref="Default"/>.</summary>
    public static ApiSettings Of(MetaData node) =>
        node.Root() is MetaRoot root ? root.Api : Default;
}
