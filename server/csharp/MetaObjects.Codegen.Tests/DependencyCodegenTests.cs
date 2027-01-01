using System.Text.Json;
using System.Text.Json.Nodes;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using MetaObjects.Config;
using MetaObjects.Codegen.Generators;
using MetaObjects.Meta;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Xunit;

namespace MetaObjects.Codegen.Tests;

/// <summary>
/// FR-023: metadata a project IMPORTS loads so its own model resolves against it, but is not the
/// project's to generate. Every registered generator must leave an imported node out of its output;
/// the one exception is a value object a generated entity holds, whose POCO the entity's property type
/// needs to compile. The corpus (fixtures/dependency-conformance/) pins the predicates; this pins that
/// the generators honour them.
/// </summary>
public sealed class DependencyCodegenTests : IDisposable
{
    private readonly string _tmp = Path.Combine(Path.GetTempPath(), "meta-dep-codegen-" + Guid.NewGuid().ToString("N"));
    private string OutDir => Path.Combine(_tmp, "generated");

    // render-helper needs a template root for its drift gate; template is a primitive configured by its caller.
    // shared-model publishes the files its options name and writes no code; a bare fixture names none.
    // metamodel-docs documents the built-in vocabulary, not the model, so it reads no node at all
    // (its pages name vocabulary words such as "address" that the imported fixture also uses).
    // docs-site documents the WHOLE loaded model, imported packages included (the docs view marks
    // each node's package; fixtures/explorer-conformance/ pins that), so naming an imported node is
    // its contract, not a leak.
    private static readonly string[] Excluded = ["render-helper", "template", "shared-model", "metamodel-docs", "docs-site"];

    public void Dispose() { try { Directory.Delete(_tmp, recursive: true); } catch { } }

    private static JsonElement Case(string name)
    {
        var path = Path.Combine(CorpusPaths.RepoRoot(), "fixtures", "dependency-conformance", "cases.json");
        using var doc = JsonDocument.Parse(File.ReadAllText(path));
        return doc.RootElement.GetProperty("cases").EnumerateArray()
            .Single(c => c.GetProperty("name").GetString() == name).Clone();
    }

    /// <summary>
    /// Lays out the corpus's one-dependency project (a local <c>app::Order</c>, an imported
    /// <c>acme::common</c> with Address / Audited / Customer), plus an optional extra local file.
    /// </summary>
    private void Project(string? extraLocalFile = null) =>
        Project(Case("a-dependency-adds-its-artifact-to-the-resolved-set"), extraLocalFile);

    private void Project(JsonElement c, string? extraLocalFile = null)
    {
        foreach (var f in c.GetProperty("tree").EnumerateObject())
            Write(f.Name, f.Value.GetString()!);
        foreach (var f in c.GetProperty("treeFiles").EnumerateObject())
        {
            var dest = Path.Combine(_tmp, f.Name);
            Directory.CreateDirectory(Path.GetDirectoryName(dest)!);
            File.Copy(Path.Combine(CorpusPaths.RepoRoot(), "fixtures", "dependency-conformance", f.Value.GetString()!), dest);
        }
        Write(".metaobjects/config.json", c.GetProperty("config").GetRawText());
        Write(".metaobjects/deps.lock.json", c.GetProperty("lock").GetRawText());
        if (extraLocalFile is not null) Write("metaobjects/meta.extra.json", extraLocalFile);
    }

    private void Write(string rel, string content)
    {
        var path = Path.Combine(_tmp, rel);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, content);
    }

    private Dictionary<string, string> GenerateAll(string? ns = "Acme.Generated")
    {
        var load = MetadataLocation.Resolve(null, _tmp).Load();
        Assert.Empty(load.Errors);
        // The import is on the loaded root: that is what the generators read.
        Assert.NotNull(load.Root.ImportScope);
        var config = ns is null ? new GenConfig { OutDir = OutDir } : new GenConfig { OutDir = OutDir, Namespace = ns };
        var names = GeneratorRegistry.Entries.Keys.Where(n => !Excluded.Contains(n)).ToList();
        CodegenRunner.Run(config, load.Root, GeneratorRegistry.Resolve(names));
        return Directory.EnumerateFiles(OutDir, "*", SearchOption.AllDirectories)
            .ToDictionary(p => Path.GetRelativePath(OutDir, p).Replace('\\', '/'), File.ReadAllText);
    }

    private static bool DeclaresClass(Dictionary<string, string> output, string name) =>
        output.Any(kv => kv.Key.EndsWith(".cs", StringComparison.Ordinal) && Regex.IsMatch(kv.Value, $@"\bclass {name}\b"));

    [Fact]
    public void An_imported_node_emits_nothing_from_any_registered_generator()
    {
        Project();
        var output = GenerateAll();

        // The project's own entity IS generated, so the run is not vacuous.
        Assert.Contains(output, kv => kv.Key.Contains("Order"));
        Assert.Contains(output, kv => kv.Value.Contains("Order"));

        foreach (var (path, text) in output)
        {
            Assert.DoesNotContain("Customer", path);
            Assert.DoesNotContain("Address", path);
            Assert.DoesNotContain("Audited", path);
            Assert.False(Regex.IsMatch(text, @"\b(Customer|Address)\b") || text.Contains("acme.common", StringComparison.OrdinalIgnoreCase),
                $"{path} mentions an imported node");
        }
    }

    [Fact]
    public void With_no_namespace_configured_an_imported_package_does_not_decide_the_home_namespace()
    {
        Project();
        var output = GenerateAll(ns: null);

        // The project's own package `app` and the imported `acme::common` share no root; only the
        // project's own package is generated, so only it names the home namespace.
        Assert.Contains("namespace App;", output["AppDbContext.g.cs"]);
        Assert.Contains("namespace App;", output["Order.g.cs"]);
    }

    [Fact]
    public void An_imported_value_object_a_local_entity_holds_is_still_emitted()
    {
        Project("""
        { "metadata.root": { "package": "app", "children": [
          { "object.entity": { "name": "Invoice", "children": [
            { "source.rdb": { "@table": "invoices" } },
            { "field.long": { "name": "id" } },
            { "field.object": { "name": "billTo", "@objectRef": "acme::common::Address", "@storage": "jsonb" } },
            { "identity.primary": { "name": "pk", "@fields": ["id"] } }
          ]}}
        ]}}
        """);
        var output = GenerateAll();

        // The entity's property type needs the POCO to compile, so it is the one imported shape emitted.
        Assert.True(DeclaresClass(output, "Address"));
        // The imported ENTITY that nothing local holds is still not emitted.
        Assert.DoesNotContain(output, kv => kv.Key.Contains("Customer") || kv.Value.Contains("Customer"));
    }

    [Fact]
    public void An_imported_value_object_a_local_value_object_holds_is_still_emitted()
    {
        Project("""
        { "metadata.root": { "package": "app", "children": [
          { "object.value": { "name": "InvoicePrompt", "children": [
            { "field.string": { "name": "note" } },
            { "field.object": { "name": "billTo", "@objectRef": "acme::common::Address" } }
          ]}}
        ]}}
        """);
        var output = GenerateAll();

        // No entity holds Address: the local value object's property type alone needs its POCO.
        Assert.True(DeclaresClass(output, "InvoicePrompt"));
        Assert.True(DeclaresClass(output, "Address"));
        Assert.DoesNotContain(output, kv => kv.Key.Contains("Customer") || kv.Value.Contains("Customer"));
    }

    [Fact]
    public void An_imported_value_object_a_local_prompt_names_is_still_emitted()
    {
        Project("""
        { "metadata.root": { "package": "app", "children": [
          { "template.prompt": { "name": "AddressCheck", "@payloadRef": "acme::common::Address",
            "@responseRef": "acme::common::Address", "@textRef": "address-check.mustache", "@format": "json" } }
        ]}}
        """);
        var output = GenerateAll();

        // The template tier types its payload and its reply by the value object's POCO and declares none of its own.
        Assert.True(DeclaresClass(output, "Address"));
        Assert.Contains(output, kv => kv.Key.Contains("AddressCheck"));
        Assert.DoesNotContain(output, kv => kv.Key.Contains("Customer") || kv.Value.Contains("Customer"));
    }

    [Fact]
    public void A_dependency_prompt_emits_nothing_and_reaches_no_value_object()
    {
        Project();
        var artifactPath = Path.Combine(_tmp, ".metaobjects", "deps", "acme-common", "acme-common.metaobjects.json");
        var artifact = JsonNode.Parse(File.ReadAllText(artifactPath))!;
        artifact["metadata.root"]!["children"]!.AsArray().Add(JsonNode.Parse("""
        { "template.prompt": { "name": "AddressCheck", "package": "acme::common", "@payloadRef": "acme::common::Address",
          "@responseRef": "acme::common::Address", "@textRef": "address-check.mustache", "@format": "json" } }
        """));
        File.WriteAllText(artifactPath, artifact.ToJsonString());
        var lockPath = Path.Combine(_tmp, ".metaobjects", "deps.lock.json");
        var depsLock = JsonNode.Parse(File.ReadAllText(lockPath))!;
        var entry = depsLock["dependencies"]!["acme-common"]!;
        entry["integrity"] = "sha256-" + Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(artifactPath))).ToLowerInvariant();
        entry["nodes"]!.AsArray().Insert(1, "acme::common::AddressCheck");
        File.WriteAllText(lockPath, depsLock.ToJsonString());

        var output = GenerateAll();

        Assert.Contains(output, kv => kv.Key.Contains("Order"));
        Assert.False(DeclaresClass(output, "Address"));
        Assert.DoesNotContain(output, kv => kv.Key.Contains("AddressCheck") || kv.Value.Contains("AddressCheck"));
    }

    [Fact]
    public void Naming_the_package_in_scope_include_generates_it()
    {
        Project();
        var cfgPath = Path.Combine(_tmp, ".metaobjects", "config.json");
        var cfg = JsonDocument.Parse(File.ReadAllText(cfgPath)).RootElement;
        Write(".metaobjects/config.json", cfg.GetRawText().TrimEnd('}') + ",\"scope\":{\"include\":[\"acme::common::**\",\"app::**\"]}}");

        var output = GenerateAll();
        Assert.Contains(output, kv => kv.Key.Contains("Customer"));
    }

    private static string Short(string fqn) => fqn[(fqn.LastIndexOf(':') + 1)..];

    /// <summary>The corpus cases that carry <c>expectGenerated</c>: which types a run writes, and that they compile.</summary>
    [Theory]
    [InlineData("a-dependency-value-object-an-own-entity-reaches-is-generated")]
    [InlineData("a-scope-include-naming-the-package-still-generates-all-of-it")]
    public void A_reached_dependency_value_object_is_generated_and_compiles(string name)
    {
        var c = Case(name);
        Project(c);
        var output = GenerateAll();

        bool Declares(string fqn) => output.Any(kv => kv.Key.EndsWith(".cs", StringComparison.Ordinal)
            && Regex.IsMatch(kv.Value, $@"\b(class|enum) {Short(fqn)}\b"));
        foreach (var n in c.GetProperty("expectGenerated").EnumerateArray())
            Assert.True(Declares(n.GetString()!), $"{n} is generated; saw {string.Join(", ", output.Keys)}");
        if (c.TryGetProperty("expectNotGenerated", out var absent))
            foreach (var n in absent.EnumerateArray())
                Assert.DoesNotContain(output, kv => kv.Key.Contains(Short(n.GetString()!)) || kv.Value.Contains(Short(n.GetString()!)));

        // The routes need the ASP.NET shared framework, which this in-memory compile has not (CodegenCompileConformanceTests).
        var load = MetadataLocation.Resolve(null, _tmp).Load();
        var ctx = new GenContext
        {
            Entities = load.Root.Objects().Where(load.Root.InScope).ToList(),
            Root = load.Root,
            Config = new GenConfig { OutDir = OutDir, Namespace = "Acme.Generated", IncludeNames = true },
        };
        IGenerator[] generators = [new EntityGenerator(), new DbContextGenerator(), new FilterAllowlistGenerator(), new NamesGenerator()];
        var comp = CSharpCompilation.Create(
            "dep_vo_" + Guid.NewGuid().ToString("N"),
            generators.SelectMany(g => g.Generate(ctx)).Select(f => CSharpSyntaxTree.ParseText(f.Content, new CSharpParseOptions(LanguageVersion.CSharp12))),
            DbContextCompileTests.BuildReferences(),
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        Assert.Empty(comp.GetDiagnostics().Where(d => d.Severity == DiagnosticSeverity.Error).Select(d => d.ToString()));
        Proof.Case($"dependency-conformance/cases#{name}");
    }

    [Fact]
    public void A_reached_dependency_value_object_that_scope_excludes_stops_generation()
    {
        var c = Case("a-reached-dependency-value-object-that-scope-excludes-stops-generation");
        Project(c);
        var want = c.GetProperty("expectGenerateError");
        var ex = Record.Exception(() => GenerateAll());
        Assert.True(ex is not null, "generation should stop, but wrote " + (Directory.Exists(OutDir) ? string.Join(", ", Directory.EnumerateFiles(OutDir).Select(Path.GetFileName)) : "nothing"));
        foreach (var part in want.EnumerateObject())
            Assert.Contains(part.Value.GetString()!, ex!.Message);
        Proof.Case("dependency-conformance/cases#a-reached-dependency-value-object-that-scope-excludes-stops-generation");
    }
}
