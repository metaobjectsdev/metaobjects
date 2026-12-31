// ServiceRuntime — the helper runtime of the generated declared-operation shells (ADR-0066 §1,
// ADR-0067 layers 4 and 5): what a hand-written body is given, what a policy is asked, how a
// refusal travels to the generated routes, and how those routes read an operation's input.
//
// Imported by the output of the `service` and `service-routes` generators, and copied into
// codegen/runtime/ with them by `dotnet meta eject`. Mirrors the JVM and Python BodyContext,
// PermissionRequest and ServiceRefusal.
//
//   401 { "error": "unauthenticated" }           the policy refused and no actor was present
//   403 { "error": "forbidden" }                 the policy refused the permission point for an actor
//   404 { "error": "not_found" }                 a keyed body found no row for its key
//   409 { "error": "<code>", ...details }        a body refused with one of the operation's @errors
//   400 { "error": "unknown_fields", ... }       an input key the value object does not declare
//   400 { "error": "validation", "issues": [] }  an input that is missing, mistyped or out of bounds

using System.Diagnostics.CodeAnalysis;
using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace MetaObjects.AspNetCore;

/// <summary>
/// A declared operation refused: the status and the body the generated routes answer with. Raised by the
/// generated service and by <see cref="BodyContext{TActor}"/>; the generated routes answer it.
/// </summary>
public sealed class ServiceRefusal : Exception
{
    /// <summary>The <c>error</c> of a refused permission point with no actor.</summary>
    public const string UnauthenticatedCode = "unauthenticated";

    /// <summary>The <c>error</c> of a refused permission point with an actor.</summary>
    public const string ForbiddenCode = "forbidden";

    /// <summary>The <c>error</c> of a key that names no row.</summary>
    public const string NotFoundCode = "not_found";

    /// <summary>Refuse with <paramref name="status"/> and <paramref name="body"/>; <c>error</c> is written first.</summary>
    public ServiceRefusal(int status, IReadOnlyDictionary<string, object?> body)
        : base(body.TryGetValue("error", out var e) ? e?.ToString() : null)
    {
        Status = status;
        var ordered = new Dictionary<string, object?>(StringComparer.Ordinal) { ["error"] = body.TryGetValue("error", out var code) ? code : null };
        foreach (var (k, v) in body)
            if (k != "error") ordered[k] = v;
        Body = ordered;
    }

    /// <summary>The HTTP status the routes answer.</summary>
    public int Status { get; }

    /// <summary>The JSON body the routes answer.</summary>
    public IReadOnlyDictionary<string, object?> Body { get; }

    /// <summary>401: the policy refused the permission point and no actor was present.</summary>
    public static ServiceRefusal Unauthenticated() => new(401, new Dictionary<string, object?> { ["error"] = UnauthenticatedCode });

    /// <summary>403: the policy refused the permission point.</summary>
    public static ServiceRefusal Forbidden() => new(403, new Dictionary<string, object?> { ["error"] = ForbiddenCode });

    /// <summary>401 when <paramref name="actor"/> is absent, else 403 (ADR-0066 Amendment 1).</summary>
    public static ServiceRefusal Denied<TActor>(TActor? actor) => actor is null ? Unauthenticated() : Forbidden();

    /// <summary>404: the key names no row.</summary>
    public static ServiceRefusal NotFound() => new(404, new Dictionary<string, object?> { ["error"] = NotFoundCode });

    /// <summary>409: a business refusal with <paramref name="code"/> and its details.</summary>
    public static ServiceRefusal Business(string code, IReadOnlyDictionary<string, object?>? details = null)
    {
        var body = new Dictionary<string, object?>(StringComparer.Ordinal) { ["error"] = code };
        if (details is not null)
            foreach (var (k, v) in details)
                if (k != "error") body[k] = v;
        return new ServiceRefusal(409, body);
    }

    /// <summary>The response the generated routes answer with.</summary>
    public IResult ToResult() => Results.Json(Body, statusCode: Status);
}

/// <summary>
/// One permission point a declared operation asks the project's policy about: the permission, the actor,
/// the key of the addressed row (keyed operations) and the validated input. Built by the generated
/// service, never by the project: the C# service layer adds the loaded row here when it lands, and a
/// policy written against this one keeps working.
/// </summary>
/// <param name="Permission">The permission name (<c>@permission</c>, else <c>&lt;package&gt;.&lt;operation&gt;</c>).</param>
/// <param name="Actor">The actor, or default when the request carries none.</param>
/// <param name="Key">The key of the addressed row, or null.</param>
/// <param name="Input">The validated input, or null.</param>
public sealed record PermissionRequest<TActor>(string Permission, TActor? Actor, object? Key, object? Input);

/// <summary>
/// What a declared operation's hand-written body is given beside its input: the actor, the key of the
/// row a keyed operation addresses, the request's cancellation, and the way to refuse. A class, not an
/// interface the project implements: the C# service layer (a row loaded under a lock, the transaction)
/// adds members here when it lands, and a body written against this one keeps working.
/// </summary>
public sealed class BodyContext<TActor>
{
    private readonly IReadOnlySet<string> _errors;

    /// <summary>Built by the generated service.</summary>
    public BodyContext(TActor? actor, object? key, IReadOnlySet<string> errors, CancellationToken cancellationToken = default)
    {
        Actor = actor;
        Key = key;
        _errors = errors;
        CancellationToken = cancellationToken;
    }

    /// <summary>The actor, or default when the request carries none.</summary>
    public TActor? Actor { get; }

    /// <summary>The key of the row a keyed operation addresses, as its path gave it; null otherwise.</summary>
    public object? Key { get; }

    /// <summary>The request's cancellation.</summary>
    public CancellationToken CancellationToken { get; }

    /// <summary><see cref="Key"/> as <typeparamref name="TKey"/>, the type of the target's key.</summary>
    public TKey KeyAs<TKey>() => Key is TKey key
        ? key
        : throw new InvalidOperationException($"the operation's key is {(Key is null ? "absent" : Key.GetType().Name)}, not {typeof(TKey).Name}");

    /// <summary>
    /// The refusal for one of the operation's declared <c>@errors</c>: <c>throw ctx.Refuse("code")</c>
    /// answers <c>409 {"error": code, ...details}</c>.
    /// </summary>
    /// <exception cref="ArgumentException"><paramref name="code"/> is not one the operation declares, or a
    /// detail is named <c>error</c>.</exception>
    public ServiceRefusal Refuse(string code, IReadOnlyDictionary<string, object?>? details = null)
    {
        if (!_errors.Contains(code))
        {
            var declared = _errors.Count == 0
                ? "it declares none"
                : "it declares [" + string.Join(", ", _errors.OrderBy(e => e, StringComparer.Ordinal)) + "]";
            throw new ArgumentException($"Refuse(\"{code}\"): the operation declares no such error; {declared} (add it to @errors)", nameof(code));
        }
        if (details is not null && details.ContainsKey("error"))
            throw new ArgumentException($"Refuse(\"{code}\"): a detail may not be named \"error\"", nameof(details));
        return ServiceRefusal.Business(code, details);
    }

    /// <summary>
    /// The refusal for a key that names no row: <c>throw ctx.NotFound()</c> answers
    /// <c>404 {"error": "not_found"}</c>. A keyed body reads its own row until the C# service layer loads it.
    /// </summary>
    public ServiceRefusal NotFound() => ServiceRefusal.NotFound();
}

/// <summary>
/// How a generated declared-operation route reads its input: from the query string of a GET or DELETE,
/// else from the JSON body; then the undeclared keys are refused and the value object is bound and
/// validated, every issue listed, before the permission point.
/// </summary>
public static class ServiceInput
{
    /// <summary>
    /// The query string as a JSON object. A member named in <paramref name="literals"/> (a number or a
    /// boolean) is read as that JSON literal when its text is one, so it binds to its type; any other value
    /// is a string, and a literal member whose text is not a literal fails to bind as an
    /// <c>invalid_type</c> issue. A name given twice keeps its first value. With <paramref name="only"/>,
    /// the members it names alone: a <c>@many</c> query's other parameters are its list query.
    /// </summary>
    public static JsonObject FromQuery(IQueryCollection query, IReadOnlySet<string> literals, IReadOnlySet<string>? only = null)
    {
        var given = new JsonObject();
        foreach (var (name, values) in query)
        {
            if (only is not null && !only.Contains(name)) continue;
            var text = values.Count > 0 ? values[0] ?? "" : "";
            given[name] = literals.Contains(name) && ParseLiteral(text) is { } literal ? literal : JsonValue.Create(text);
        }
        return given;
    }

    /// <summary>The query parameters not in <paramref name="known"/>: a <c>@many</c> query's list query.</summary>
    public static IReadOnlyDictionary<string, string> ListQuery(IQueryCollection query, IReadOnlySet<string> known)
    {
        var rest = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var (name, values) in query)
            if (!known.Contains(name) && !rest.ContainsKey(name))
                rest[name] = values.Count > 0 ? values[0] ?? "" : "";
        return rest;
    }

    private static JsonNode? ParseLiteral(string text)
    {
        if (text is "true" or "false") return JsonValue.Create(text == "true");
        if (text.Length == 0 || !(char.IsAsciiDigit(text[0]) || text[0] == '-')) return null;
        try
        {
            return JsonNode.Parse(text) is JsonValue v && v.GetValueKind() == JsonValueKind.Number ? v : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>
    /// The request body as a JSON object: an empty body is <c>{}</c>. Answers the refusal instead when the
    /// body is not JSON (<c>400 invalid_json</c>) or not an object (<c>400 validation</c>).
    /// </summary>
    public static async Task<(JsonObject? Given, IResult? Refused)> ReadBodyAsync(HttpRequest request)
    {
        using var reader = new StreamReader(request.Body);
        var text = await reader.ReadToEndAsync(request.HttpContext.RequestAborted);
        if (string.IsNullOrWhiteSpace(text)) return (new JsonObject(), null);
        JsonNode? node;
        try
        {
            node = JsonNode.Parse(text);
        }
        catch (JsonException)
        {
            return (null, RouteErrors.InvalidJson());
        }
        return node is JsonObject obj ? (obj, null) : (null, ValidationIssues.Unreadable());
    }

    /// <summary>
    /// Put a keyed operation's key, read from its path, into the input member that borrows it: the key is
    /// the path's, and it replaces any the input names.
    /// </summary>
    public static void PutKey<TKey>(JsonObject given, string member, TKey key) =>
        given[member] = JsonSerializer.SerializeToNode(key);

    /// <summary>
    /// Refuse an undeclared key (<c>400 unknown_fields</c>; <paramref name="known"/> null under
    /// <c>api.unknownFields: drop</c>, which binds past one), then bind <paramref name="given"/> to
    /// <typeparamref name="T"/> with the app's JSON options and validate it: a <paramref name="required"/>
    /// member absent or null, a value that cannot be read, and every DataAnnotations rule, nested value
    /// objects included, each listed (<c>400 validation</c>). Answers the refusal, or null with the bound
    /// <paramref name="input"/>.
    /// </summary>
    public static IResult? Bind<T>(HttpContext http, JsonObject given, IReadOnlySet<string>? known,
        IReadOnlyList<string> required, [NotNullWhen(false)] out T? input) where T : class
    {
        input = null;
        var options = JsonOptions(http);
        var element = JsonSerializer.SerializeToElement(given);
        if (known is not null && UnknownFieldCheck.Reject(element, known, http) is { } unknown) return unknown;

        var issues = new ValidationIssues();
        var comparer = options.PropertyNameCaseInsensitive ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;
        var present = new HashSet<string>(comparer);
        foreach (var (name, value) in given)
            if (value is not null) present.Add(name);
        foreach (var member in required)
            if (!present.Contains(member)) issues.AddRequired(member);
        T? bound = null;
        try
        {
            bound = element.Deserialize<T>(options);
        }
        catch (Exception e)
        {
            issues.AddReadFailure(e, typeof(T), options);
        }
        if (bound is null) return issues.Any ? issues.ToResult() : ValidationIssues.Unreadable();
        ValueObjectValidator.Collect(bound, issues, options);
        if (issues.Any) return issues.ToResult();
        input = bound;
        return null;
    }

    /// <summary>The app's configured JSON options, the ones the routes bind and answer with.</summary>
    public static JsonSerializerOptions JsonOptions(HttpContext http) =>
        (http.RequestServices.GetService(typeof(IOptions<Microsoft.AspNetCore.Http.Json.JsonOptions>))
            as IOptions<Microsoft.AspNetCore.Http.Json.JsonOptions>)?.Value.SerializerOptions
        ?? new JsonSerializerOptions(JsonSerializerDefaults.Web);

    /// <summary>The 200 answer: <paramref name="output"/> written with the app's JSON options.</summary>
    public static IResult Ok<T>(HttpContext http, T output) => Results.Json(output, JsonOptions(http));

    /// <summary>The 200 answer without its credentials: the CLR properties named <paramref name="omit"/> are
    /// left out of the row, or of each row of a list. An answer that cannot be stripped throws
    /// (<see cref="SerializerKeys"/>) and is never sent.</summary>
    public static IResult Ok<T>(HttpContext http, T output, IReadOnlyCollection<string> omit)
    {
        var options = JsonOptions(http);
        if (output is null) return Results.Json(output, options);
        var node = JsonSerializer.SerializeToNode(output, output.GetType(), options);
        SerializerKeys.StripBody(node, output, envelope: false, options, omit);
        return Results.Json(node, options);
    }
}

/// <summary>
/// Derived CRUD route guard helpers under <c>api.guard: required</c> (ADR-0066 Amendment 1, ADR-0067 §7):
/// fail at startup when the package's policy is not registered, and ask the policy per verb with no row,
/// answering 401 <c>unauthenticated</c> when no actor is present and 403 <c>forbidden</c> when an actor is.
/// </summary>
public static class RouteGuard
{
    /// <summary>
    /// Verify at startup (when routes are mapped) that <typeparamref name="TPolicy"/> is registered in
    /// <paramref name="services"/>, throwing <see cref="InvalidOperationException"/> when missing. Supports
    /// singleton, scoped and transient registrations without activating the service when
    /// <see cref="IServiceProviderIsService"/> is available.
    /// </summary>
    public static void EnsurePolicyRegistered<TPolicy>(IServiceProvider services) where TPolicy : class
    {
        if (services.GetService(typeof(IServiceProviderIsService)) is IServiceProviderIsService probe)
        {
            if (!probe.IsService(typeof(TPolicy)))
                throw new InvalidOperationException(
                    $"api.guard is \"required\": no service for type '{typeof(TPolicy)}' has been registered. " +
                    $"Register an implementation of {typeof(TPolicy).Name} before mapping routes.");
            return;
        }
        using var scope = services.CreateScope();
        _ = scope.ServiceProvider.GetRequiredService<TPolicy>();
    }

    /// <summary>
    /// Ask <paramref name="allowsAsync"/> about <paramref name="permission"/> for <paramref name="actor"/>
    /// (never a row). Returns <c>null</c> when allowed, else 401 <c>unauthenticated</c> (no actor) or
    /// 403 <c>forbidden</c> (actor present).
    /// </summary>
    public static async Task<IResult?> CheckAsync<TActor>(
        Func<PermissionRequest<TActor>, CancellationToken, Task<bool>> allowsAsync,
        string permission, TActor? actor, CancellationToken cancellationToken)
    {
        if (await allowsAsync(new PermissionRequest<TActor>(permission, actor, null, null), cancellationToken))
            return null;
        return ServiceRefusal.Denied(actor).ToResult();
    }
}
