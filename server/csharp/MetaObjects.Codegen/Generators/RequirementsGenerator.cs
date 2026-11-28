// requirements — the requirement ledger as requirements.toon, for tools; people read it in the
// explorer (docs-site). The shared templates/requirements/ Mustache page rendered over the docs view
// this port builds from the loaded model (MetaObjects.DocsView), the page data built by
// Docs/DocsViewPages.cs and held to the same bytes by fixtures/docs-page-conformance/.
//
// An ordinary entry in codegen/Generators.cs, run by `dotnet meta gen` (ADR-0034 Amendment 9). A
// model that declares no requirement.* node gets no file. A project's own
// `requirements/requirements.toon.mustache` under TemplateRoot wins over the shipped template.

using MetaObjects.Codegen.Docs;
using MetaObjects.Meta;

namespace MetaObjects.Codegen.Generators;

public sealed class RequirementsGenerator : IGenerator
{
    public string Name => "requirements";

    /// <summary>The docs output root the page is written under; <c>null</c> writes under the run's <c>--out</c>.</summary>
    public string? OutDir { get; init; }

    /// <summary>Where under <see cref="OutDir"/> the page lands; <c>""</c> writes it at its root.</summary>
    public string SubDir { get; init; } = "";

    /// <summary>A project template directory: <c>requirements/requirements.toon.mustache</c> there overrides the shipped one.</summary>
    public string? TemplateRoot { get; init; }

    public bool WholeModel => true;

    public IEnumerable<EmittedFile> Generate(GenContext ctx)
    {
        var imports = ctx.Root.ImportScope;
        var view = DocsView.Build(ctx.Root);
        string prefix = SubDir.TrimEnd('/') is { Length: > 0 } sub ? sub + "/" : "";
        foreach (var (path, content) in DocsViewPages.Render(
                     view, hasMigrate: false, TemplateRoot, fqn => imports?.InLedger(fqn) ?? true,
                     includeRequirements: true, includeAgent: false))
            yield return new EmittedFile(prefix + path, content) { WholeModel = true };
    }
}
