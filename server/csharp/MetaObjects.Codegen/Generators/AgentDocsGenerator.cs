// agent-docs — the pages written for a coding agent working in the project: agent/requirements.md
// (the node index and the embedded ledger) and the model-only agent/schema.md (tables, columns,
// keys, views, relationships and enums, named by this port's own naming helpers). The shared
// templates/agent/ Mustache pages rendered over the docs view this port builds from the loaded model
// (MetaObjects.DocsView), the page data built by Docs/DocsViewPages.cs and held to the same bytes by
// fixtures/docs-page-conformance/. agent/ui.md and the physical schema (SQL types, defaults, indexes)
// stay TypeScript's.
//
// An ordinary entry in codegen/Generators.cs (ADR-0034 Amendment 9). A model with no requirement
// gets no requirements page; a model with no table and no view gets no schema page. A project's own
// `agent/<page>.mustache` (and `requirements/requirements.md.mustache`, the ledger it embeds) under
// TemplateRoot wins over the shipped template.

using MetaObjects.Codegen.Docs;
using MetaObjects.Meta;

namespace MetaObjects.Codegen.Generators;

public sealed class AgentDocsGenerator : IGenerator
{
    public string Name => "agent-docs";

    /// <summary>The docs output root the pages are written under; <c>null</c> writes under the run's <c>--out</c>.</summary>
    public string? OutDir { get; init; }

    /// <summary>The directory under <see cref="OutDir"/> the pages land in, in place of <c>agent</c>; <c>""</c> writes them at its root.</summary>
    public string SubDir { get; init; } = DefaultSubDir;

    /// <summary>Where the pages land when the entry names no <see cref="SubDir"/>.</summary>
    public const string DefaultSubDir = "agent";

    /// <summary>A project template directory: <c>agent/&lt;page&gt;.mustache</c> there overrides the shipped one.</summary>
    public string? TemplateRoot { get; init; }

    public bool WholeModel => true;

    public IEnumerable<EmittedFile> Generate(GenContext ctx)
    {
        var imports = ctx.Root.ImportScope;
        var view = DocsView.Build(ctx.Root);
        // The project chose `meta migrate` (migrate.dialect in .metaobjects/config.json).
        bool hasMigrate = !string.IsNullOrEmpty(ctx.Config.Dialect);
        // An object a dependency brought and the project did not take into scope is left out of the schema.
        var inScope = ctx.Root.Objects().Where(ctx.Root.InScope).Select(o => o.ResolutionKey()).ToHashSet(StringComparer.Ordinal);
        string prefix = SubDir.Trim('/') is { Length: > 0 } sub ? sub + "/" : "";
        foreach (var (path, content) in DocsViewPages.Render(
                     view, hasMigrate, TemplateRoot, fqn => imports?.InLedger(fqn) ?? true,
                     includeRequirements: false, includeAgent: true, inScope.Contains))
            yield return new EmittedFile(prefix + Path.GetFileName(path), content) { WholeModel = true };
    }
}
