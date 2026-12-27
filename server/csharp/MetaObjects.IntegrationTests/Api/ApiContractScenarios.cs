// ApiContractScenarios — typed records + YAML loader for the
// api-contract-conformance corpus. Mirrors the Java reference runner's
// ApiContractScenarios + ApiContractScenarioLoader pair; the YAML wire shape
// is the cross-port contract documented at
// fixtures/api-contract-conformance/README.md.

using MetaObjects.IntegrationTests.Runner;
using YamlDotNet.RepresentationModel;

namespace MetaObjects.IntegrationTests.Api;

/// <summary>A single HTTP request inside a scenario.</summary>
public sealed record ApiRequest(
    string Id,
    string Method,                                 // GET | POST | PATCH | PUT | DELETE
    string Path,                                   // includes query string
    object? Body,                                  // JSON-shaped (Dictionary | List | scalar) or null
    int ExpectStatus,
    Dictionary<string, object?>? ExpectBody,       // assertion vocabulary keys
    // Report export (docs/features/api-contract.md, "Report export"): headers SENT with the request,
    // and `expect.headers` — lower-cased name -> exact value, null = the header is absent.
    IReadOnlyDictionary<string, string>? Headers = null,
    IReadOnlyDictionary<string, string?>? ExpectHeaders = null,
    // `rawBody`: sent byte-for-byte as application/json (how a scenario sends a body that is not JSON).
    string? RawBody = null,
    // `capture`: response JSON key -> variable name substituted into later request paths as `{{var}}`.
    IReadOnlyDictionary<string, string>? Capture = null);

/// <summary>Optional M:N bulk seed block (<c>setup.extraPostTags</c>).</summary>
public sealed record ExtraPostTagsSetup(long PostId, int Count);

/// <summary>A scenario file (one <c>*.yaml</c> under <c>scenarios/</c>).</summary>
public sealed record ApiScenario(
    string Name,
    string Description,
    string SourcePath,
    bool Truncate,                                  // true when setup.truncate is set
    IReadOnlyList<ApiRequest> Requests,
    IReadOnlyList<string>? Engines = null,          // `engines:` — EXACT when present; null = every engine the lane has
    ExtraPostTagsSetup? ExtraPostTags = null)       // optional bulk M:N seed for pagination/ceiling scenarios
{
    /// <summary>The engine names a scenario file may list.</summary>
    public static readonly IReadOnlyList<string> KnownEngines = ["postgres", "mysql", "sqlite", "d1"];

    /// <summary>Whether <paramref name="engine"/> runs this scenario: the <c>engines:</c> list is exact; absent means all.</summary>
    public bool RunsOn(MetaObjects.IntegrationTests.Runner.ScenarioEngine engine) =>
        Engines is null || Engines.Contains(engine.Name(), StringComparer.Ordinal);
}

/// <summary>
/// Builds the request URI for a scenario path so the path reaches the server EXACTLY as the
/// corpus spells it. A plain <c>new HttpRequestMessage(method, path)</c> goes through
/// <see cref="Uri"/> canonicalization, which rewrites a raw <c>%</c> that does not start a
/// valid escape to <c>%25</c> — so a scenario sending <c>like=A%</c> would never put the
/// raw form on the wire, and would pass whatever the server does with it.
/// </summary>
public static class ApiContractWire
{
    public static Uri VerbatimUri(HttpClient client, string path) =>
        new(client.BaseAddress!.ToString().TrimEnd('/') + path,
            new UriCreationOptions { DangerousDisablePathAndQueryCanonicalization = true });
}

public static class ApiContractScenarioLoader
{
    public static IReadOnlyList<ApiScenario> LoadScenarios(string dir) =>
        Directory.EnumerateFiles(dir, "*.yaml", SearchOption.TopDirectoryOnly)
            .OrderBy(p => p, StringComparer.Ordinal)
            .Select(LoadScenario)
            .ToList();

    public static ApiScenario LoadScenario(string yamlPath)
    {
        // YamlStream gives us the full representation model — critical because
        // YamlDotNet's higher-level Deserialize<object> collapses every scalar
        // to a CLR string, losing the YAML 1.2 scalar inference (id: 3 →
        // long, not "3") the cross-port assertion engine depends on. Walk the
        // AST and use ScalarStyle.Plain (unquoted) vs Quoted to gate the
        // inference: plain scalars infer; quoted scalars stay string.
        var stream = new YamlStream();
        using (var rdr = new StreamReader(yamlPath))
            stream.Load(rdr);
        if (stream.Documents.Count == 0)
            throw new InvalidOperationException($"{yamlPath}: empty YAML document");
        if (stream.Documents[0].RootNode is not YamlMappingNode rootNode)
            throw new InvalidOperationException($"{yamlPath}: top-level YAML must be a mapping");
        var root = (Dictionary<string, object?>)YamlToObject(rootNode)!;

        bool truncate = false;
        ExtraPostTagsSetup? extraPostTags = null;
        if (root.TryGetValue("setup", out var setupObj) && setupObj is Dictionary<string, object?> setup)
        {
            if (setup.TryGetValue("truncate", out var t) && t is bool b) truncate = b;
            if (setup.TryGetValue("extraPostTags", out var eptObj) && eptObj is Dictionary<string, object?> ept)
            {
                long postId = Convert.ToInt64(ept["postId"]);
                int count = Convert.ToInt32(ept["count"]);
                extraPostTags = new ExtraPostTagsSetup(postId, count);
            }
        }

        var requests = new List<ApiRequest>();
        if (root.TryGetValue("requests", out var reqObj) && reqObj is List<object?> rawReqs)
        {
            foreach (var r in rawReqs)
            {
                if (r is Dictionary<string, object?> reqMap)
                    requests.Add(ParseRequest(reqMap, yamlPath));
            }
        }

        IReadOnlyList<string>? engines = null;
        if (root.TryGetValue("engines", out var enginesObj))
        {
            var names = (enginesObj as List<object?>)?.Select(e => e as string).ToList()
                ?? throw new InvalidOperationException($"{yamlPath}: 'engines' must be a list of engine names");
            if (names.Count == 0)
                throw new InvalidOperationException($"{yamlPath}: 'engines' is an empty list");
            foreach (var name in names)
                if (name is null || !ApiScenario.KnownEngines.Contains(name, StringComparer.Ordinal))
                    throw new InvalidOperationException(
                        $"{yamlPath}: unknown engine '{name}' in 'engines' (known: {string.Join(", ", ApiScenario.KnownEngines)})");
            engines = names!;
        }

        return new ApiScenario(
            Name: AsString(root, "name", Path.GetFileName(yamlPath)),
            Description: AsString(root, "description", ""),
            SourcePath: yamlPath,
            Truncate: truncate,
            Requests: requests,
            Engines: engines,
            ExtraPostTags: extraPostTags);
    }

    private static ApiRequest ParseRequest(Dictionary<string, object?> r, string yamlPath)
    {
        if (!r.TryGetValue("expect", out var exObj) || exObj is not Dictionary<string, object?> expect)
            throw new InvalidOperationException($"{yamlPath}: request '{r.GetValueOrDefault("id")}' missing 'expect' block");
        if (!expect.TryGetValue("status", out var statusObj) || statusObj is null)
            throw new InvalidOperationException($"{yamlPath}: request '{r.GetValueOrDefault("id")}' missing 'expect.status'");
        int status = Convert.ToInt32(statusObj);

        Dictionary<string, object?>? expectBody = null;
        if (expect.TryGetValue("body", out var bodyObj) && bodyObj is Dictionary<string, object?> bm)
            expectBody = bm;

        if (!r.TryGetValue("method", out var methodObj) || methodObj is not string method)
            throw new InvalidOperationException($"{yamlPath}: request missing 'method'");
        if (!r.TryGetValue("path", out var pathObj) || pathObj is not string path)
            throw new InvalidOperationException($"{yamlPath}: request missing 'path'");

        r.TryGetValue("body", out var reqBody);

        IReadOnlyDictionary<string, string>? sentHeaders = null;
        if (r.TryGetValue("headers", out var hdrObj) && hdrObj is Dictionary<string, object?> hm)
            sentHeaders = hm.ToDictionary(k => k.Key.ToLowerInvariant(), k => k.Value?.ToString() ?? "", StringComparer.Ordinal);
        IReadOnlyDictionary<string, string?>? expectHeaders = null;
        if (expect.TryGetValue("headers", out var ehObj) && ehObj is Dictionary<string, object?> ehm)
            expectHeaders = ehm.ToDictionary(k => k.Key.ToLowerInvariant(), k => k.Value?.ToString(), StringComparer.Ordinal);
        IReadOnlyDictionary<string, string>? capture = null;
        if (r.TryGetValue("capture", out var capObj) && capObj is Dictionary<string, object?> capm)
            capture = capm.ToDictionary(k => k.Key, k => k.Value?.ToString() ?? "", StringComparer.Ordinal);

        return new ApiRequest(
            Id: AsString(r, "id", "?"),
            Method: method.ToUpperInvariant(),
            Path: path,
            Body: reqBody,
            ExpectStatus: status,
            ExpectBody: expectBody,
            Headers: sentHeaders,
            ExpectHeaders: expectHeaders,
            RawBody: r.TryGetValue("rawBody", out var raw) ? raw as string
                ?? throw new InvalidOperationException($"{yamlPath}: 'rawBody' must be a string") : null,
            Capture: capture);
    }

    /// <summary>
    /// Convert a YamlNode tree into Dictionary&lt;string, object?&gt; +
    /// List&lt;object?&gt; + primitive scalars. Applies YAML 1.2 scalar
    /// inference (int / double / bool / null) to <see cref="ScalarStyle.Plain"/>
    /// scalars; quoted scalars stay strings. This matches the shape the live
    /// HTTP response decodes to after JSON parsing — apples-to-apples for the
    /// cross-port {@code equals} / {@code row} / {@code ids} assertions.
    /// </summary>
    internal static object? YamlToObject(YamlNode node)
    {
        switch (node)
        {
            case YamlMappingNode mn:
                var d = new Dictionary<string, object?>(StringComparer.Ordinal);
                foreach (var kvp in mn.Children)
                {
                    string key = ((YamlScalarNode)kvp.Key).Value ?? "";
                    d[key] = YamlToObject(kvp.Value);
                }
                return d;
            case YamlSequenceNode sn:
                var l = new List<object?>(sn.Children.Count);
                foreach (var item in sn.Children) l.Add(YamlToObject(item));
                return l;
            case YamlScalarNode scalar:
                return InferScalar(scalar);
            default:
                throw new InvalidOperationException($"unsupported YAML node kind: {node.GetType().Name}");
        }
    }

    private static object? InferScalar(YamlScalarNode scalar)
    {
        string s = scalar.Value ?? "";
        // Quoted scalars are always strings — short-circuit before inference.
        if (scalar.Style is YamlDotNet.Core.ScalarStyle.SingleQuoted
                          or YamlDotNet.Core.ScalarStyle.DoubleQuoted)
            return s;
        // Block scalars (literal `|`, folded `>`) are also string-typed.
        if (scalar.Style is YamlDotNet.Core.ScalarStyle.Literal
                          or YamlDotNet.Core.ScalarStyle.Folded)
            return s;
        // Plain (unquoted) scalar — apply YAML 1.2 core schema inference.
        if (s.Length == 0) return s;
        if (s == "null" || s == "~" || s == "Null" || s == "NULL") return null;
        if (s == "true" || s == "True" || s == "TRUE") return true;
        if (s == "false" || s == "False" || s == "FALSE") return false;
        if (long.TryParse(s, System.Globalization.NumberStyles.Integer,
                System.Globalization.CultureInfo.InvariantCulture, out var lv)) return lv;
        // Exact, never a double: 0.4 and 0 must differ, and so must 0.4 and "0.4" (ADR-0019
        // Amendment 1). A number outside decimal's range stays a string-typed token.
        if (decimal.TryParse(s, System.Globalization.NumberStyles.Float,
                System.Globalization.CultureInfo.InvariantCulture, out var dv)) return dv;
        return s;
    }

    private static string AsString(Dictionary<string, object?> m, string key, string fallback)
    {
        if (!m.TryGetValue(key, out var v) || v is null) return fallback;
        return v.ToString() ?? fallback;
    }
}
