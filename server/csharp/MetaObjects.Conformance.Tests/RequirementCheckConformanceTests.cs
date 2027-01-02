using System.Text.Json;
using System.Text.RegularExpressions;
using MetaObjects.Config;
using MetaObjects.Core.Requirement;
using MetaObjects.Loader;
using MetaObjects.Meta;
using MetaObjects.Registry;
using MetaObjects.Registry.Spec;
using static MetaObjects.Shared.BaseTypes;
using Xunit;

namespace MetaObjects.Conformance.Tests;

/// <summary>
/// Cross-port requirement-gate conformance corpus: <c>fixtures/requirement-check-conformance/</c>.
/// See that directory's README.md for the fixture format. Every case is LOADED strict first, so
/// "this model loads today" is proven by the fixture, and only then checked. Mirrors the TypeScript
/// reference (<c>requirement-check-conformance.test.ts</c>); a mismatch here is a bug in THIS
/// port's gate, never in the fixture, and a committed <c>expected.json</c> is never edited to make
/// this port pass.
/// </summary>
public class RequirementCheckConformanceTests
{
    private static readonly string CorpusDir = ResolveCorpusDir();

    /// <summary>
    /// The whole of <c>options.json</c>. A key outside this list, or a value of the wrong type, is
    /// refused rather than ignored: a misspelt <c>requireImplementers</c>, or one written as the
    /// string "true", would otherwise run the case without the strict switch and pin the wrong
    /// severity.
    /// </summary>
    private static readonly string[] OptionKeys = ["libraries", "providers", "requireImplementers", "results", "requireVerified", "imported", "verify"];

    /// <summary>A case whose <c>input/</c> must be, file for file and byte for byte, another case's.</summary>
    private static readonly Dictionary<string, string> SameInputAs = new()
    {
        ["require-implementers"] = "nothing-implements-subtree",
        ["results-require-verified"] = "results-failed-skipped-missing",
        ["results-verified-config-required"] = "results-failed-skipped-missing",
        ["level-one-exact"] = "level-one-too-many",
    };

    private sealed class EstateNode(TypeId typeId, string name) : MetaData(typeId, name);

    private sealed class EstateLinksProvider : IMetaDataTypeProvider
    {
        private const string Definition = """
            {
              "provider": "estate-links",
              "extends": [
                {
                  "type": "constant",
                  "subType": "int",
                  "children": [
                    {
                      "type": "attr",
                      "subType": "int",
                      "name": "literal",
                      "min": 0,
                      "max": 1,
                      "description": "Integer value."
                    }
                  ]
                },
                {
                  "type": "tool",
                  "subType": "command",
                  "children": [
                    {
                      "type": "attr",
                      "subType": "string",
                      "name": "claims",
                      "isArray": true,
                      "min": 0,
                      "max": 1,
                      "description": "Requirements this tool links to.",
                      "ref": { "targetType": "requirement" }
                    }
                  ]
                },
                {
                  "type": "requirement",
                  "subType": "functional",
                  "children": [
                    {
                      "type": "attr",
                      "subType": "string",
                      "name": "dependsOnValue",
                      "isArray": true,
                      "min": 0,
                      "max": 1,
                      "description": "Constants this requirement depends on.",
                      "ref": { "targetType": "constant" }
                    },
                    {
                      "type": "attr",
                      "subType": "string",
                      "name": "relatesTo",
                      "min": 0,
                      "max": 1,
                      "description": "Another requirement this requirement relates to.",
                      "ref": { "targetType": "requirement" }
                    }
                  ]
                },
                {
                  "type": "requirement",
                  "subType": "architectural",
                  "children": [
                    {
                      "type": "attr",
                      "subType": "string",
                      "name": "dependsOnValue",
                      "isArray": true,
                      "min": 0,
                      "max": 1,
                      "description": "Constants this requirement depends on.",
                      "ref": { "targetType": "constant" }
                    },
                    {
                      "type": "attr",
                      "subType": "string",
                      "name": "relatesTo",
                      "min": 0,
                      "max": 1,
                      "description": "Another requirement this requirement relates to.",
                      "ref": { "targetType": "requirement" }
                    }
                  ]
                }
              ]
            }
            """;

        public string Id => "estate-links";
        public IReadOnlyList<string> Dependencies => ["metaobjects-core-types", "metaobjects-requirements"];

        public void RegisterTypes(TypeRegistry registry)
        {
            registry.Register(new TypeDefinition(
                typeId: new TypeId("constant", "int"),
                description: "Test-only integer constant node.",
                childRules: [new ChildRule(TYPE_ATTR, CHILD_RULE_WILDCARD, CHILD_RULE_WILDCARD)],
                factory: (typeId, name) => new EstateNode(typeId, name),
                attributes: []));
            registry.Register(new TypeDefinition(
                typeId: new TypeId("tool", "command"),
                description: "Test-only tool node that links onto requirements.",
                childRules: [new ChildRule(TYPE_ATTR, CHILD_RULE_WILDCARD, CHILD_RULE_WILDCARD)],
                factory: (typeId, name) => new EstateNode(typeId, name),
                attributes: []));
            registry.Extend(TYPE_METADATA, "root", childRules:
            [
                new ChildRule("constant", CHILD_RULE_WILDCARD, CHILD_RULE_WILDCARD),
                new ChildRule("tool", CHILD_RULE_WILDCARD, CHILD_RULE_WILDCARD),
            ]);
            registry.ApplyProviderExtends(SpecMetamodelReader.FromJson(Definition), Id);
        }
    }

    private static readonly IReadOnlyDictionary<string, IMetaDataTypeProvider> NamedProviders =
        new Dictionary<string, IMetaDataTypeProvider>(StringComparer.Ordinal)
        {
            ["estate-links"] = new EstateLinksProvider(),
        };

    private static string ResolveCorpusDir()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null)
        {
            var candidate = Path.Combine(dir.FullName, "fixtures", "requirement-check-conformance");
            if (Directory.Exists(candidate)) return candidate;
            dir = dir.Parent;
        }
        throw new DirectoryNotFoundException(
            "Could not locate fixtures/requirement-check-conformance/ by walking up from " + AppContext.BaseDirectory);
    }

    private static List<string> Cases() =>
        Directory.GetDirectories(CorpusDir).Select(d => Path.GetFileName(d)!).OrderBy(n => n, StringComparer.Ordinal).ToList();

    public static IEnumerable<object[]> Fixtures() => Cases().Select(n => new object[] { n });

    private sealed record Options(
        string[] Libraries,
        string[] Providers,
        bool RequireImplementers,
        string[] Results,
        bool RequireVerified,
        string[] Imported,
        RulesSettings Rules);

    private static Options ReadOptions(string caseDir)
    {
        var file = Path.Combine(caseDir, "options.json");
        if (!File.Exists(file)) return new Options([], [], false, [], false, [], RulesSettings.Default);

        using var doc = JsonDocument.Parse(File.ReadAllText(file));
        Assert.Equal(JsonValueKind.Object, doc.RootElement.ValueKind);
        var unknown = doc.RootElement.EnumerateObject().Select(p => p.Name).Except(OptionKeys).Order().ToList();
        Assert.True(unknown.Count == 0, $"{file}: unknown option(s) {string.Join(", ", unknown)}");

        var libraries = Array.Empty<string>();
        if (doc.RootElement.TryGetProperty("libraries", out var libs))
        {
            Assert.True(
                libs.ValueKind == JsonValueKind.Array && libs.EnumerateArray().All(x => x.ValueKind == JsonValueKind.String),
                $"{file}: 'libraries' must be an array of strings");
            libraries = libs.EnumerateArray().Select(x => x.GetString()!).ToArray();
        }

        var providers = Array.Empty<string>();
        if (doc.RootElement.TryGetProperty("providers", out var provs))
        {
            Assert.True(
                provs.ValueKind == JsonValueKind.Array && provs.EnumerateArray().All(x => x.ValueKind == JsonValueKind.String),
                $"{file}: 'providers' must be an array of strings");
            providers = provs.EnumerateArray().Select(x => x.GetString()!).ToArray();
        }

        var results = Array.Empty<string>();
        if (doc.RootElement.TryGetProperty("results", out var res))
        {
            Assert.True(
                res.ValueKind == JsonValueKind.Array && res.EnumerateArray().All(x => x.ValueKind == JsonValueKind.String),
                $"{file}: 'results' must be an array of strings");
            results = res.EnumerateArray().Select(x => x.GetString()!).ToArray();
        }

        var imported = Array.Empty<string>();
        if (doc.RootElement.TryGetProperty("imported", out var imp))
        {
            Assert.True(
                imp.ValueKind == JsonValueKind.Array && imp.EnumerateArray().All(x => x.ValueKind == JsonValueKind.String),
                $"{file}: 'imported' must be an array of strings");
            imported = imp.EnumerateArray().Select(x => x.GetString()!).ToArray();
        }

        var require = false;
        if (doc.RootElement.TryGetProperty("requireImplementers", out var req))
        {
            Assert.True(
                req.ValueKind is JsonValueKind.True or JsonValueKind.False,
                $"{file}: 'requireImplementers' must be a boolean");
            require = req.GetBoolean();
        }

        var requireVerified = false;
        if (doc.RootElement.TryGetProperty("requireVerified", out var reqVer))
        {
            Assert.True(
                reqVer.ValueKind is JsonValueKind.True or JsonValueKind.False,
                $"{file}: 'requireVerified' must be a boolean");
            requireVerified = reqVer.GetBoolean();
        }

        // `verify` is the config block exactly as a project writes it, run through the port's OWN config
        // reader, so a key that reader does not know fails the case instead of being ignored.
        var rules = RulesSettings.Default;
        if (doc.RootElement.TryGetProperty("verify", out var verify))
        {
            var cfg = Directory.CreateTempSubdirectory("mo-req-verify-opt-").FullName;
            try
            {
                Directory.CreateDirectory(Path.Combine(cfg, ".metaobjects"));
                File.WriteAllText(Path.Combine(cfg, ".metaobjects", "config.json"),
                    "{ \"schema_version\": 1, \"verify\": " + verify.GetRawText() + " }");
                rules = NeutralConfig.Read(cfg)!.Rules;
            }
            finally
            {
                Directory.Delete(cfg, recursive: true);
            }
        }
        return new Options(libraries, providers, require, results, requireVerified, imported, rules);
    }

    private static Dictionary<string, string> InputFiles(string name) =>
        Directory.GetFiles(Path.Combine(CorpusDir, name, "input"))
            .OrderBy(f => f, StringComparer.Ordinal)
            .ToDictionary(f => Path.GetFileName(f)!, File.ReadAllText);

    /// <summary>The corpus's JSON shape: <c>entities*</c> and <c>live*</c> are absent unless measured.</summary>
    private static string SummaryJson(RequirementSummary? summary)
    {
        if (summary is null) return "null";
        var obj = new SortedDictionary<string, object>(StringComparer.Ordinal)
        {
            ["total"] = summary.Total,
            ["functional"] = summary.Functional,
            ["architectural"] = summary.Architectural,
            ["byStatus"] = new SortedDictionary<string, int>(summary.ByStatus.ToDictionary(kv => kv.Key, kv => kv.Value), StringComparer.Ordinal),
            ["undecided"] = summary.Undecided,
            ["deferredUntracked"] = summary.DeferredUntracked,
            ["liveLinked"] = summary.LiveLinked,
            ["verificationMeasured"] = summary.VerificationMeasured,
            ["untouchedStubs"] = summary.UntouchedStubs,
        };
        if (summary.EntitiesTotal is not null)
        {
            obj["entitiesClaimed"] = summary.EntitiesClaimed!.Value;
            obj["entitiesTotal"] = summary.EntitiesTotal.Value;
        }
        if (summary.LiveVerified is not null) obj["liveVerified"] = summary.LiveVerified.Value;
        if (summary.LiveNotVerified is not null) obj["liveNotVerified"] = summary.LiveNotVerified.Value;
        if (summary.LiveFailed is not null) obj["liveFailed"] = summary.LiveFailed.Value;
        if (summary.LiveSkipped is not null) obj["liveSkipped"] = summary.LiveSkipped.Value;
        if (summary.LiveMissing is not null) obj["liveMissing"] = summary.LiveMissing.Value;
        return JsonSerializer.Serialize(obj);
    }

    /// <summary>The expected summary, re-serialized through the same sorted shape so the two compare as text.</summary>
    private static string CanonicalJson(JsonElement element)
    {
        object? Convert(JsonElement e) => e.ValueKind switch
        {
            JsonValueKind.Null => null,
            JsonValueKind.Object => new SortedDictionary<string, object?>(
                e.EnumerateObject().ToDictionary(p => p.Name, p => Convert(p.Value)), StringComparer.Ordinal),
            JsonValueKind.Number => e.GetInt32(),
            JsonValueKind.True => true,
            JsonValueKind.False => false,
            _ => throw new InvalidOperationException($"unexpected {e.ValueKind} in a summary"),
        };
        return JsonSerializer.Serialize(Convert(element));
    }

    private static List<string> DocumentedCases()
    {
        var readme = File.ReadAllText(Path.Combine(CorpusDir, "README.md"));
        var section = Regex.Split(readme, "^## ", RegexOptions.Multiline).FirstOrDefault(s => s.StartsWith("Cases\n", StringComparison.Ordinal));
        Assert.NotNull(section);
        return Regex.Matches(section!, @"^\| `([^`]+)` \|", RegexOptions.Multiline).Select(m => m.Groups[1].Value).ToList();
    }

    [Fact]
    public void Discovers_the_corpus() => Assert.NotEmpty(Cases());

    [Fact]
    public void Every_case_on_disk_is_documented_in_the_readme_and_nothing_else_is() =>
        Assert.Equal(Cases(), DocumentedCases().Order(StringComparer.Ordinal).ToList());

    /// <summary>
    /// Table A: the effective package is the node's own declared package, else the nearest
    /// enclosing node's, else the file's default, else "". A NESTED requirement without a package of
    /// its own takes its PARENT's, not the file's. The corpus's gate cases cannot see a wrong answer
    /// here unless a bare reference happens to resolve differently, so it is asserted directly.
    /// </summary>
    [Fact]
    public void Effective_package_of_a_nested_requirement_is_its_parents_not_the_files()
    {
        const string shop = """
            metadata:
              package: acme::shop
              children:
                - requirement.functional:
                    name: Orders
                    level: 3
                    status: planned
                    statement: Every placed order is kept.
                    counterexample: A placed order that is lost.
                    children:
                      - requirement.functional:
                          name: Recorded
                          level: 4
                          status: planned
                          statement: An order is recorded when it is placed.
                          counterexample: A placed order has no row.
                - requirement.functional:
                    name: Invoiced
                    package: acme::billing
                    level: 3
                    status: planned
                    statement: An invoice is raised for every order.
                    counterexample: An order with no invoice.
                    children:
                      - requirement.functional:
                          name: Numbered
                          level: 4
                          status: planned
                          statement: An invoice carries a number.
                          counterexample: An invoice nobody can quote back.
            """;
        var dir = Directory.CreateTempSubdirectory("mo-req-effective-package-").FullName;
        try
        {
            File.WriteAllText(Path.Combine(dir, "meta.shop.yaml"), shop);
            var load = MetaDataLoader.FromDirectory(dir, strict: true);
            Assert.Empty(load.Errors.Select(e => e.Code + ": " + e.Message));

            var packages = RequirementCheck.CollectAddressed(load.Root)
                .ToDictionary(a => a.Path, a => RequirementCheck.EffectivePackage(a.Node));
            Assert.Equal("acme::shop", packages["Orders"]);
            Assert.Equal("acme::shop", packages["Orders.Recorded"]);
            Assert.Equal("acme::billing", packages["Invoiced"]);
            Assert.Equal("acme::billing", packages["Invoiced.Numbered"]);
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public void Effective_package_of_a_requirement_in_a_packageless_file_is_empty()
    {
        const string bare = """
            metadata:
              children:
                - requirement.functional:
                    name: Orders
                    level: 3
                    status: planned
                    statement: Every placed order is kept.
                    counterexample: A placed order that is lost.
                    children:
                      - requirement.functional:
                          name: Recorded
                          level: 4
                          status: planned
                          statement: An order is recorded when it is placed.
                          counterexample: A placed order has no row.
            """;
        var dir = Directory.CreateTempSubdirectory("mo-req-effective-package-").FullName;
        try
        {
            File.WriteAllText(Path.Combine(dir, "meta.bare.yaml"), bare);
            var load = MetaDataLoader.FromDirectory(dir, strict: true);
            Assert.Empty(load.Errors.Select(e => e.Code + ": " + e.Message));

            Assert.All(RequirementCheck.CollectAddressed(load.Root), a => Assert.Equal("", RequirementCheck.EffectivePackage(a.Node)));
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Theory]
    [MemberData(nameof(Fixtures))]
    public void Fixture(string name)
    {
        var caseDir = Path.Combine(CorpusDir, name);
        using var doc = JsonDocument.Parse(File.ReadAllText(Path.Combine(caseDir, "expected.json")));
        var options = ReadOptions(caseDir);

        if (SameInputAs.TryGetValue(name, out var twin))
            Assert.Equal(InputFiles(twin), InputFiles(name));

        // Strict, with the libraries and providers options.json names; the files load in ascending file-name order.
        TypeRegistry? registry = null;
        if (options.Providers.Length > 0)
        {
            var providers = new List<IMetaDataTypeProvider>(CoreTypes.LibraryProviders);
            foreach (var pid in options.Providers)
            {
                Assert.True(NamedProviders.TryGetValue(pid, out var p), $"{name}: unknown provider {pid}");
                providers.Add(p!);
            }
            registry = Provider.ComposeRegistry(providers);
        }
        var inputDir = Path.Combine(caseDir, "input");
        var load = registry is null
            ? MetaDataLoader.FromDirectory(inputDir, options.Libraries, strict: true)
            : MetaDataLoader.FromDirectory(inputDir, registry, options.Libraries, strict: true);
        Assert.Empty(load.Errors.Select(e => e.Code + ": " + e.Message));

        // No forced coverage answer: the port's default. `imported` names the packages a dependency owns,
        // and the project inherits their requirements, so they are in its ledger and not its own.
        if (options.Imported.Length > 0)
            load.Root.ImportScope = ImportScope.ForImportedPackages(options.Imported, requirementsInherit: options.Imported.Select(p => p + "::**"));
        var testResults = options.Results.Length > 0
            ? RequirementResults.ReadJUnitResults(options.Results, caseDir)
            : null;
        var requireVerified = options.RequireVerified || options.Rules.RequirementsVerified == "required";
        var scan = RequirementCheck.Scan(
            load.Root,
            options.Rules,
            requireImplementers: options.RequireImplementers,
            testResults: testResults,
            requireVerified: requireVerified);

        var actual = RequirementCheck.Check(load.Root, scan)
            .Select(d => (d.Severity, d.Code, d.Path ?? "", d.Message))
            .Order().ToList();
        var wanted = doc.RootElement.GetProperty("diagnostics").EnumerateArray()
            .Select(d => (
                d.GetProperty("severity").GetString()!,
                d.GetProperty("code").GetString()!,
                d.TryGetProperty("path", out var p) ? p.GetString()! : "",
                d.GetProperty("message").GetString()!))
            .Order().ToList();
        Assert.Equal(wanted, actual);

        Assert.Equal(CanonicalJson(doc.RootElement.GetProperty("summary")), SummaryJson(RequirementCheck.Summarise(load.Root, scan)));
        Proof.File(caseDir);
    }
}
