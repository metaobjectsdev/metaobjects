// Shared conformance gate for call-only API skipping in C# service & service-routes
// codegen (fixtures/call-only-api-conformance/cases.json).

using System.Text.Json;
using MetaObjects.Codegen;
using MetaObjects.Codegen.Generators;
using MetaObjects.Config;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class CallOnlyApiConformanceTests
{
    private static string CorpusDir()
    {
        var cur = AppContext.BaseDirectory;
        while (cur is not null)
        {
            var candidate = Path.Combine(cur, "fixtures", "call-only-api-conformance");
            if (Directory.Exists(candidate)) return candidate;
            cur = Path.GetDirectoryName(cur);
        }
        throw new InvalidOperationException("Could not locate fixtures/call-only-api-conformance");
    }

    [Fact]
    public void SharedCallOnlyApiConformanceCorpus()
    {
        var corpus = CorpusDir();
        using var doc = JsonDocument.Parse(File.ReadAllText(Path.Combine(corpus, "cases.json")));
        var cases = doc.RootElement.GetProperty("cases").EnumerateArray().ToList();
        Assert.True(cases.Count >= 3);

        foreach (var c in cases)
        {
            var name = c.GetProperty("name").GetString()!;
            var files = c.GetProperty("files").EnumerateArray().Select(e => e.GetString()!).ToList();
            var importedPackages = c.GetProperty("importedPackages").EnumerateArray().Select(e => e.GetString()!).ToList();
            var expectedOps = c.GetProperty("expectedOperations").EnumerateArray().Select(e => e.GetString()!).OrderBy(x => x, StringComparer.Ordinal).ToList();
            var expectedSkipped = c.GetProperty("expectedSkippedApis").EnumerateArray().Select(e => e.GetString()!).OrderBy(x => x, StringComparer.Ordinal).ToList();

            var sources = files.Select(rel => (IMetaDataSource)new FileSource(Path.Combine(corpus, rel))).ToList();
            var load = new MetaDataLoader().Load(sources);
            Assert.True(load.Errors.Count == 0, $"{name}: load errors: {string.Join("; ", load.Errors.Select(e => e.Message))}");
            load.Root.ImportScope = ImportScope.ForImportedPackages(importedPackages);

            var skipped = OperationWalk.CallOnlyApisOf(load.Root)
                .Select(a => a.ResolutionKey())
                .OrderBy(x => x, StringComparer.Ordinal)
                .ToList();
            Assert.Equal(expectedSkipped, skipped);

            var warnings = new List<string>();
            var pkgs = OperationWalk.PackagesOf(load.Root, warnings.Add);
            var actualOps = pkgs.SelectMany(p => p.Operations).Select(o => o.Name).OrderBy(x => x, StringComparer.Ordinal).ToList();
            Assert.Equal(expectedOps, actualOps);

            if (expectedSkipped.Count == 0)
            {
                Assert.Empty(warnings);
            }
            else
            {
                Assert.Equal(expectedSkipped.Count, warnings.Count);
                foreach (var apiKey in expectedSkipped)
                    Assert.Contains(warnings, w => w.Contains(apiKey, StringComparison.Ordinal) && w.Contains("grant.api", StringComparison.Ordinal));
            }

            // Full generator check: ServiceGenerator + ServiceRoutesGenerator
            var genWarnings = new List<string>();
            var ctx = new GenContext
            {
                Entities = load.Root.Objects().ToList(),
                Root = load.Root,
                Config = new GenConfig { OutDir = Path.GetTempPath(), Namespace = "Test.Generated" },
                Warn = genWarnings.Add,
            };
            var svcFiles = new ServiceGenerator().Generate(ctx).ToList();
            var routeFiles = new ServiceRoutesGenerator().Generate(ctx).ToList();
            if (expectedOps.Count == 0)
            {
                Assert.Empty(svcFiles);
                Assert.Empty(routeFiles);
            }
            else
            {
                Assert.NotEmpty(svcFiles);
                Assert.NotEmpty(routeFiles);
            }
            foreach (var apiKey in expectedSkipped)
                Assert.Contains(genWarnings, w => w.Contains(apiKey, StringComparison.Ordinal));
        }
        Proof.Case("call-only-api-conformance");
    }
}
