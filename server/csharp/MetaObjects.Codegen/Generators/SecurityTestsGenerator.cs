// security-tests — emits an xUnit HTTP security test suite over your generated ASP.NET Core routes
// (ADR-0066 Amendment 1).
//
// Proves over HTTP (via WebApplicationFactory / HttpClient and EndpointDataSource, with zero
// MetaObjects runtime imports):
//   1. Every guarded route answers 401 when no actor is supplied.
//   2. Every guarded route answers 403 when the actor holds no permissions.
//   3. Every guarded route accepts an actor holding its exact permission (status not 401/403).
//   4. Every paginated list route refuses limit = maxLimit + 1 with 400 { "error": "limit_too_large" }.
//   5. Route inventory: every route served by EndpointDataSource is declared in the model or in
//      harness.Allow (HEAD covered whenever GET is covered).
//
// OPTIONS are public init properties set in codegen/Generators.cs:
//
//     new SecurityTestsGenerator { OutDir = "tests/MyApp.Tests/Generated", HarnessClass = "MyApp.Tests.SecurityHarness" }
//
// Reference helper (ADR-0034 Amendment 3): `dotnet meta eject security-tests` copies this file into
// codegen/generators/ so an owned copy changes the output freely.

using System.Text;
using System.Text.Json;
using MetaObjects.Codegen.Writer;
using MetaObjects.Meta;

namespace MetaObjects.Codegen.Generators;

/// <summary>Generates an xUnit HTTP security test suite over the model's routes (ADR-0066 Amendment 1).</summary>
public class SecurityTestsGenerator : IGenerator
{
    public string Name => "security-tests";

    /// <summary>Optional output directory (normally the test project's generated folder). <c>null</c> writes under <c>--out</c>.</summary>
    public string? OutDir { get; init; }

    /// <summary>Namespace for the generated test class. Default: <c>&lt;run namespace&gt;.Security</c>.</summary>
    public string? TestNamespace { get; init; }

    /// <summary>
    /// Full name of the adopter-owned class implementing <c>ISecurityHarness</c> (parameterless constructor).
    /// Default: <c>&lt;run namespace&gt;.SecurityHarness</c>.
    /// </summary>
    public string? HarnessClass { get; init; }

    /// <summary>Mount prefix prepended to every route path (default <c>"/api"</c>).</summary>
    public string ApiPrefix { get; init; } = "/api";

    /// <summary>Optional subset of CRUD verbs (<c>list|get|create|update|delete</c>).</summary>
    public IReadOnlyList<string>? Expose { get; init; }

    /// <summary>Route surface to emit tests for (default <see cref="SecurityTestsWalk.Surface.Routes"/>).</summary>
    public SecurityTestsWalk.Surface Surface { get; init; } = SecurityTestsWalk.Surface.Routes;

    /// <summary>Optional entity predicate narrowing which objects are tested.</summary>
    public Func<MetaObject, bool>? Include { get; init; }

    public IEnumerable<EmittedFile> Generate(GenContext ctx)
    {
        var plan = SecurityTestsWalk.PlanOf(ctx.Root, new SecurityTestsWalk.PlanOptions(
            ApiPrefix: ApiPrefix,
            Expose: Expose,
            Surface: Surface,
            Filter: Include));
        if (plan.Routes.Count == 0) return [];

        var testNs = TestNamespace ?? ctx.Config.Namespace + ".Security";
        var harnessClass = HarnessClass ?? ctx.Config.Namespace + ".SecurityHarness";
        var harnessQualified = harnessClass.StartsWith("global::", StringComparison.Ordinal)
            ? harnessClass
            : "global::" + harnessClass;

        return [new EmittedFile("SecurityTests.g.cs", Render(plan, testNs, harnessQualified)) { WholeModel = true }];
    }

    private static string Render(SecurityTestsWalk.Plan plan, string testNs, string harnessQualified)
    {
        var w = new CsWriter();
        w.GeneratedFileHeader("security-tests");
        w.Header(
            "// Generated HTTP security suite (ADR-0066 Amendment 1).",
            "// Proves over HTTP that:",
            "//   1. Every guarded route answers 401 when no actor is supplied.",
            "//   2. Every guarded route answers 403 when the actor holds no permissions.",
            "//   3. Every guarded route accepts an actor holding its exact permission (status not 401/403).",
            $"//   4. Every paginated list route refuses limit={plan.MaxLimit + 1} with 400 limit_too_large.",
            "//   5. Every route the ASP.NET Core host serves (EndpointDataSource) is declared in the model or listed in harness.Allow.");
        if (!plan.Guarded)
        {
            w.Header(
                "//",
                "// Note: api.guard is not \"required\" in .metaobjects/config.json, so derived CRUD routes",
                "// are unguarded and have no 401/403 assertions here. Set \"api\": { \"guard\": \"required\" }",
                "// to guard every generated CRUD route.");
        }
        w.Header(
            "//",
            "// What a green run does NOT prove: that your policy logic is right, or row ownership.",
            $"// Adopter-owned harness (never written by this generator): {harnessQualified}");

        w.Using("System");
        w.Using("System.Collections.Generic");
        w.Using("System.Linq");
        w.Using("System.Net.Http");
        w.Using("System.Text");
        w.Using("System.Text.Json");
        w.Using("System.Text.RegularExpressions");
        w.Using("System.Threading.Tasks");
        w.Using("Microsoft.AspNetCore.Routing");
        w.Using("Xunit");

        w.Line($"namespace {testNs};");
        w.Blank();

        w.Line("public sealed record SecurityTestRoute(string Method, string Path);");
        w.Blank();

        using (w.Braced("public interface ISecurityTestApp : IAsyncDisposable"))
        {
            w.Line("HttpClient Client { get; }");
            w.Line("IReadOnlyList<SecurityTestRoute> Routes();");
        }
        w.Blank();

        using (w.Braced("public interface ISecurityHarness"))
        {
            w.Line("Task<ISecurityTestApp> CreateAppAsync();");
            w.Line("IReadOnlyDictionary<string, string> As(IReadOnlyList<string>? grants);");
            w.Line("IReadOnlyList<string> Allow => Array.Empty<string>();");
            w.Line("string? SampleId(string entity, string param, string method) => null;");
        }
        w.Blank();

        using (w.Braced("public sealed class GeneratedSecurityFixture : IAsyncLifetime"))
        {
            w.Line($"public ISecurityHarness Harness {{ get; }} = new {harnessQualified}();");
            w.Line("public ISecurityTestApp App { get; private set; } = default!;");
            w.Blank();
            w.Line("public async Task InitializeAsync() => App = await Harness.CreateAppAsync();");
            w.Blank();
            using (w.Braced("public async Task DisposeAsync()"))
            {
                w.Line("if (App is not null) await App.DisposeAsync();");
            }
        }
        w.Blank();

        using (w.Braced("public sealed class GeneratedSecurityTests : IClassFixture<GeneratedSecurityFixture>"))
        {
            w.Line("private readonly GeneratedSecurityFixture _fixture;");
            w.Line("private static readonly Regex ColonParam = new(@\":([A-Za-z_][A-Za-z0-9_]*)\", RegexOptions.Compiled);");
            w.Line("private static readonly Regex BraceParam = new(@\"\\{[^}]+\\}\", RegexOptions.Compiled);");
            w.Blank();
            w.Line("public GeneratedSecurityTests(GeneratedSecurityFixture fixture) => _fixture = fixture;");
            w.Blank();

            w.Line("public static readonly IReadOnlyList<SecurityTestRoute> ExpectedRoutes =");
            using (w.Block("[", "];"))
            {
                foreach (var r in plan.Routes)
                {
                    w.Line($"new SecurityTestRoute({Lit(r.Method)}, {Lit(r.Path)}),");
                }
            }
            w.Blank();

            w.DocSummary("Extract every HTTP route from ASP.NET Core's <see cref=\"EndpointDataSource\"/> (for use in <see cref=\"ISecurityTestApp.Routes\"/>).");
            using (w.Braced("public static IReadOnlyList<SecurityTestRoute> ReadEndpointDataSource(EndpointDataSource endpoints)"))
            {
                w.Line("var result = new List<SecurityTestRoute>();");
                using (w.Braced("foreach (var ep in endpoints.Endpoints.OfType<RouteEndpoint>())"))
                {
                    w.Line("var raw = ep.RoutePattern.RawText ?? \"/\";");
                    w.Line("var path = raw.StartsWith('/') ? raw : \"/\" + raw;");
                    w.Line("var meta = ep.Metadata.GetMetadata<IHttpMethodMetadata>();");
                    w.Line("if (meta is null || meta.HttpMethods.Count == 0) continue;");
                    using (w.Braced("foreach (var m in meta.HttpMethods)"))
                    {
                        w.Line("result.Add(new SecurityTestRoute(m.ToUpperInvariant(), path));");
                    }
                }
                w.Line("return result;");
            }
            w.Blank();

            using (w.Braced("private static string NormalizeRoutePath(string path)"))
            {
                w.Line("var normalized = BraceParam.Replace(ColonParam.Replace(path, \"{}\"), \"{}\");");
                w.Line("return normalized.Length > 1 ? normalized.TrimEnd('/') : normalized;");
            }
            w.Blank();

            using (w.Braced("private static string RouteKey(string method, string path)"))
            {
                w.Line("return method.ToUpperInvariant() + \" \" + NormalizeRoutePath(path);");
            }
            w.Blank();

            using (w.Braced("private static SecurityTestRoute ParseAllowEntry(string entry)"))
            {
                w.Line("var trimmed = entry.Trim();");
                w.Line("var space = trimmed.IndexOf(' ');");
                w.Line("if (space <= 0) throw new InvalidOperationException($\"security-tests: harness.Allow entry '{entry}' must be 'METHOD /path'\");");
                w.Line("return new SecurityTestRoute(trimmed[..space], trimmed[(space + 1)..].Trim());");
            }
            w.Blank();

            var needsResolve = plan.Routes.Any(r => r.SampleParams is { Count: > 0 });
            if (needsResolve)
            {
                using (w.Braced("private string ResolvePath(string template, string entity, string method, (string Key, string Value)[] defaults)"))
                {
                    w.Line("var path = template;");
                    using (w.Braced("foreach (var (key, fallback) in defaults)"))
                    {
                        w.Line("var val = _fixture.Harness.SampleId(entity, key, method) ?? fallback;");
                        w.Line("path = path.Replace(\"{\" + key + \"}\", val, StringComparison.Ordinal);");
                    }
                    w.Line("return path;");
                }
                w.Blank();
            }

            var needsQuery = plan.Routes.Any(r => r.Paginated || r.SampleQuery is { Count: > 0 });
            if (needsQuery)
            {
                using (w.Braced("private static string WithQuery(string path, (string Key, string Value)[] pairs)"))
                {
                    w.Line("if (pairs.Length == 0) return path;");
                    w.Line("var q = string.Join('&', pairs.Select(p => Uri.EscapeDataString(p.Key) + \"=\" + Uri.EscapeDataString(p.Value)));");
                    w.Line("return path + (path.Contains('?') ? \"&\" : \"?\") + q;");
                }
                w.Blank();
            }

            using (w.Braced("private async Task<(int Status, string Body)> SendAsync(string method, string url, IReadOnlyList<string>? grants, string? bodyJson)"))
            {
                w.Line("using var req = new HttpRequestMessage(new HttpMethod(method), url);");
                using (w.Braced("foreach (var (k, v) in _fixture.Harness.As(grants))"))
                {
                    w.Line("req.Headers.TryAddWithoutValidation(k, v);");
                }
                using (w.Braced("if (bodyJson is not null)"))
                {
                    w.Line("req.Content = new StringContent(bodyJson, Encoding.UTF8, \"application/json\");");
                }
                w.Line("using var res = await _fixture.App.Client.SendAsync(req);");
                w.Line("var body = await res.Content.ReadAsStringAsync();");
                w.Line("return ((int)res.StatusCode, body);");
            }

            var caseIndex = 0;
            foreach (var r in plan.Routes)
            {
                if (r.Permission is { } perm)
                {
                    var name401 = CaseMethodName(caseIndex++, r.Method, r.Path, "Unauthenticated_Returns401");
                    w.Blank();
                    w.Line("[Fact]");
                    using (w.Braced($"public async Task {name401}()"))
                    {
                        w.Line($"var (status, body) = await SendAsync({Lit(r.Method)}, {UrlExpr(r, null)}, null, {BodyExpr(r)});");
                        w.Line($"Assert.True(status == 401, $\"{EscapeInterp(r.Method + " " + r.Path)} (no actor): expected 401, got {{status}} ({{body}})\");");
                    }

                    var name403 = CaseMethodName(caseIndex++, r.Method, r.Path, "Forbidden_Returns403");
                    w.Blank();
                    w.Line("[Fact]");
                    using (w.Braced($"public async Task {name403}()"))
                    {
                        w.Line($"var (status, body) = await SendAsync({Lit(r.Method)}, {UrlExpr(r, null)}, Array.Empty<string>(), {BodyExpr(r)});");
                        w.Line($"Assert.True(status == 403, $\"{EscapeInterp(r.Method + " " + r.Path)} (no grants): expected 403, got {{status}} ({{body}})\");");
                    }

                    var nameOk = CaseMethodName(caseIndex++, r.Method, r.Path, "Granted_Not401Or403");
                    w.Blank();
                    w.Line("[Fact]");
                    using (w.Braced($"public async Task {nameOk}()"))
                    {
                        w.Line($"var (status, body) = await SendAsync({Lit(r.Method)}, {UrlExpr(r, null)}, new[] {{ {Lit(perm)} }}, {BodyExpr(r)});");
                        w.Line($"Assert.True(status != 401 && status != 403, $\"{EscapeInterp(r.Method + " " + r.Path + " (with " + perm + ")")}: expected non-401/403, got {{status}} ({{body}})\");");
                    }
                }

                if (r.Paginated)
                {
                    var overLimit = plan.MaxLimit + 1;
                    var nameLim = CaseMethodName(caseIndex++, r.Method, r.Path, "LimitTooLarge_Returns400");
                    var grantsExpr = r.Permission is { } p ? $"new[] {{ {Lit(p)} }}" : "null";
                    w.Blank();
                    w.Line("[Fact]");
                    using (w.Braced($"public async Task {nameLim}()"))
                    {
                        w.Line($"var (status, body) = await SendAsync({Lit(r.Method)}, {UrlExpr(r, ("limit", overLimit.ToString()))}, {grantsExpr}, null);");
                        w.Line($"Assert.True(status == 400, $\"{EscapeInterp(r.Method + " " + r.Path + "?limit=" + overLimit)}: expected 400, got {{status}} ({{body}})\");");
                        w.Line("using var doc = JsonDocument.Parse(body);");
                        w.Line("var err = doc.RootElement.TryGetProperty(\"error\", out var prop) ? prop.GetString() : null;");
                        w.Line($"Assert.Equal(\"limit_too_large\", err);");
                    }
                }
            }

            if (plan.Routes.Count > 0)
            {
                w.Blank();
                w.Line("[Fact]");
                using (w.Braced("public void RouteInventory_EveryServedRouteIsDeclaredOrAllowed()"))
                {
                    w.Line("var allowed = new HashSet<string>(StringComparer.Ordinal);");
                    w.Line("foreach (var r in ExpectedRoutes) allowed.Add(RouteKey(r.Method, r.Path));");
                    using (w.Braced("foreach (var entry in _fixture.Harness.Allow)"))
                    {
                        w.Line("var parsed = ParseAllowEntry(entry);");
                        w.Line("allowed.Add(RouteKey(parsed.Method, parsed.Path));");
                    }
                    w.Line("var unexpected = new List<string>();");
                    using (w.Braced("foreach (var route in _fixture.App.Routes())"))
                    {
                        w.Line("var method = route.Method.ToUpperInvariant();");
                        w.Line("var key = RouteKey(method, route.Path);");
                        w.Line("if (allowed.Contains(key)) continue;");
                        w.Line("if (method == \"HEAD\" && allowed.Contains(RouteKey(\"GET\", route.Path))) continue;");
                        w.Line("unexpected.Add(method + \" \" + route.Path);");
                    }
                    w.Line("Assert.True(unexpected.Count == 0, \"route inventory: undeclared route(s) served (declare an operation in the model or add to harness.Allow): \" + string.Join(\", \", unexpected));");
                }
            }
        }

        return w.ToString();
    }

    private static string Lit(string value) => JsonSerializer.Serialize(value);

    private static string EscapeInterp(string value) =>
        value.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("{", "{{").Replace("}", "}}");

    private static string BodyExpr(SecurityTestsWalk.Route route) =>
        route.SampleBodyJson is null ? "null" : Lit(route.SampleBodyJson);

    private static string UrlExpr(SecurityTestsWalk.Route route, (string Key, string Value)? extraQuery)
    {
        string pathExpr;
        if (route.SampleParams is { Count: > 0 })
        {
            var pairs = string.Join(", ", route.SampleParams.Select(kv => $"({Lit(kv.Key)}, {Lit(kv.Value)})"));
            pathExpr = $"ResolvePath({Lit(route.Path)}, {Lit(route.EntityName ?? "")}, {Lit(route.Method)}, new[] {{ {pairs} }})";
        }
        else
        {
            pathExpr = Lit(route.Path);
        }

        var merged = new List<(string Key, string Value)>();
        if (route.SampleQuery is { Count: > 0 })
            foreach (var kv in route.SampleQuery)
                merged.Add((kv.Key, kv.Value));
        if (extraQuery is { } eq)
            merged.Add(eq);

        if (merged.Count == 0) return pathExpr;
        var qPairs = string.Join(", ", merged.Select(p => $"({Lit(p.Key)}, {Lit(p.Value)})"));
        return $"WithQuery({pathExpr}, new[] {{ {qPairs} }})";
    }

    private static string CaseMethodName(int index, string method, string path, string suffix) =>
        $"Case_{index:D3}_{SanitizeIdent(method)}_{SanitizeIdent(path)}_{suffix}";

    private static string SanitizeIdent(string text)
    {
        var sb = new StringBuilder();
        var upper = true;
        foreach (var ch in text)
        {
            if (char.IsLetterOrDigit(ch))
            {
                sb.Append(upper ? char.ToUpperInvariant(ch) : ch);
                upper = false;
            }
            else
            {
                upper = true;
            }
        }
        return sb.Length == 0 ? "Root" : sb.ToString();
    }
}
