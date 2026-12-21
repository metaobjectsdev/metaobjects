using MetaObjects.Cli;
using Xunit;

namespace MetaObjects.Cli.Tests;

/// <summary>
/// ADR-0021 D3 (C# contained fix) — `dotnet meta gen --list` discoverability +
/// selection of the previously-unreachable generators by stable name, while the
/// default suite (entity/db-context/routes/output-parser) stays unchanged.
/// </summary>
public sealed class GenListAndSelectionTests : IDisposable
{
    private readonly string _tmp = Path.Combine(Path.GetTempPath(), "meta-list-" + Guid.NewGuid().ToString("N"));
    private string MetaDir => Path.Combine(_tmp, "metaobjects");
    private string OutDir => Path.Combine(_tmp, "generated");

    // A responding template.prompt + its VO — the input the extractor/output-parser
    // generators key off (ADR-0052: the inbound tier emits per template.prompt carrying
    // @responseRef; a template.output is outbound only and emits nothing here).
    private const string TemplateMetadata = """
    { "metadata.root": { "package": "acme::ai", "children": [
      { "object.value": { "name": "AlphaPayload", "children": [ { "field.string": { "name": "name" } } ] } },
      { "template.prompt": { "name": "Alpha", "@payloadRef": "AlphaPayload", "@responseRef": "AlphaPayload",
                             "@textRef": "a/x", "@format": "text", "@responseFormat": "json" } }
    ]}}
    """;

    public GenListAndSelectionTests()
    {
        Directory.CreateDirectory(MetaDir);
        File.WriteAllText(Path.Combine(MetaDir, "meta.acme.json"), TemplateMetadata);
    }

    public void Dispose() { try { Directory.Delete(_tmp, recursive: true); } catch { } }

    [Fact]
    public void ListHeader_says_generators_are_owned_via_eject()
    {
        // ADR-0034 Amendment 3: this port has `dotnet meta eject` now, so the header
        // points at it rather than calling the generators preview.
        Assert.Contains("Reference generators", GenCommand.ListHeader);
        Assert.Contains("eject", GenCommand.ListHeader);
        Assert.DoesNotContain("preview in this port", GenCommand.ListHeader);
    }

    [Fact]
    public void ListLines_prints_all_generators_with_stable_names_and_descriptions()
    {
        var lines = GenCommand.ListLines(_tmp);
        Assert.Equal(25, lines.Count);
        foreach (var name in new[]
        {
            "entity", "db-context", "routes", "output-parser", "extractor",
            "output-prompt", "render-helper", "filter-allowlist", "template",
            // FR-015 — per-entity callable wrapper (storedProc / tableFunction).
            "callable",
            // Program A / §A5 — per-object physical database name constants.
            "names",
            // ADR-0067 layer 0 — the business-rules names (states, transitions, permissions, errors).
            "rules-names",
            // ADR-0067 layer 1 — the per-entity create and update records.
            "contract-types",
            // ADR-0067 layers 4 and 5 — the declared operations' service and its ASP.NET routes.
            "service",
            "service-routes",
            // ADR-0057 — per-requirement xUnit tests calling a project-owned witness.
            "requirement-tests",
            "report-export",
            // ADR-0025 — the api reference, an ordinary entry since ADR-0034 Amendment 9.
            "api-docs",
            "metamodel-docs",
            "requirements",
            "agent-docs",
            // The model explorer, written with no Node.
            "docs-site",
            // The @expr indexes the EF model cannot carry, as SQL.
            "expression-indexes",
            // The generated HTTP security suite (401/403/permission/limit/route inventory).
            "security-tests",
        })
        {
            Assert.Contains(lines, l => l.Contains($" {name} —"));
        }
    }

    [Fact]
    public void ListLines_shows_what_a_generator_requires()
    {
        var lines = GenCommand.ListLines(_tmp);
        Assert.Contains(lines, l => l.Contains(" routes —") && l.Contains("(requires: entity, db-context, filter-allowlist)"));
        Assert.DoesNotContain(lines, l => l.Contains(" entity —") && l.Contains("requires"));
    }

    [Fact]
    public void There_is_no_default_suite()
    {
        // This port used to run NINE generators for a caller who named none, and this
        // test pinned that list. Codegen is opt-in now: what is pinned instead is that
        // the concept is gone, and that the refusal says how to proceed. Java never had
        // a default set and has been right all along.
        Assert.Contains("--generators", GenCommand.NoGeneratorsSelected);
        Assert.Contains("--list", GenCommand.NoGeneratorsSelected);
    }

    [Fact]
    public void Previously_omitted_output_prompt_is_now_selectable_and_emits()
    {
        // output-prompt is one of the five generators the CLI previously could not
        // reach; it emits a response-format fragment per responding template.prompt.
        var outcome = GenCommand.Run(
            MetaDir, OutDir, "Acme.Generated",
            emitAbstractShapes: false, generatorNames: ["output-prompt"], templateRoot: null);

        Assert.True(outcome.Ok, string.Join("; ", outcome.LoadErrors));
        Assert.Contains(outcome.Result!.Files, f => f.Status == "written");
        Assert.True(File.Exists(Path.Combine(OutDir, "Alpha.responseFormat.cs")));
    }

    [Fact]
    public void Selecting_the_docs_generator_writes_its_pages_like_any_other_generator()
    {
        // ADR-0034 Amendment 9: api-docs is an ordinary entry; no run skips it. With no OutDir of
        // its own its pages land under --out, beside the code.
        var outcome = GenCommand.Run(
            MetaDir, OutDir, "Acme.Generated",
            emitAbstractShapes: false, generatorNames: ["entity", "api-docs"], templateRoot: null);

        Assert.True(outcome.Ok, string.Join("; ", outcome.LoadErrors));
        Assert.DoesNotContain(outcome.Result!.Warnings, w => w.Contains("\"api-docs\"", StringComparison.Ordinal));
        Assert.NotEmpty(Directory.GetFiles(OutDir, "*.cs", SearchOption.AllDirectories));
        Assert.True(File.Exists(Path.Combine(OutDir, "api", "csharp", "README.md")));
    }

    [Fact]
    public void Unknown_generator_name_surfaces_as_an_error_not_a_throw()
    {
        var outcome = GenCommand.Run(
            MetaDir, OutDir, "Acme.Generated",
            emitAbstractShapes: false, generatorNames: ["no-such-gen"], templateRoot: null);

        Assert.False(outcome.Ok);
        Assert.Contains(outcome.LoadErrors, e => e.Contains("no-such-gen"));
    }

    [Fact]
    public void Null_generator_names_is_a_usage_error_and_writes_nothing()
    {
        var outcome = GenCommand.Run(
            MetaDir, OutDir, "Acme.Generated",
            emitAbstractShapes: false, generatorNames: null, templateRoot: null);

        Assert.False(outcome.Ok);
        Assert.Contains(outcome.LoadErrors, e => e.Contains("--generators"));
        // Nothing was emitted — a refusal that still wrote half a suite would be worse
        // than the default it replaces.
        Assert.False(Directory.Exists(OutDir) && Directory.GetFiles(OutDir).Length > 0);
    }

    [Fact]
    public void An_explicit_selection_still_emits_exactly_what_it_names()
    {
        var outcome = GenCommand.Run(
            MetaDir, OutDir, "Acme.Generated",
            emitAbstractShapes: false,
            generatorNames: ["entity", "output-parser"], templateRoot: null);

        Assert.True(outcome.Ok, string.Join("; ", outcome.LoadErrors));
        Assert.True(File.Exists(Path.Combine(OutDir, "Alpha.response.cs")));
    }
}
