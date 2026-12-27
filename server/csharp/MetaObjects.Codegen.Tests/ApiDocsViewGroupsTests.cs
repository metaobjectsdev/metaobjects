using MetaObjects.Codegen.ApiDocs;
using MetaObjects.Loader;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public sealed class ApiDocsViewGroupsTests
{
    private static string FixtureFile(string caseName, string fileName) =>
        Path.Combine(CorpusPaths.RepoRoot(), "fixtures", "docs-page-conformance", "cases", caseName, "input", fileName);

    private static CSharpApiModel BuildFrom(string path)
    {
        var load = new MetaDataLoader().Load([new InMemoryStringSource(File.ReadAllText(path), id: Path.GetFileName(path))]);
        Assert.Empty(load.Errors.Select(e => e.Code + ": " + e.Message));
        return new CSharpApiModelBuilder(new GenConfig { OutDir = "." }).Build(load.Root, "shop");
    }

    [Fact]
    public void Api_docs_list_written_inherited_replaced_and_extended_view_groups()
    {
        var model = BuildFrom(FixtureFile("schema-view-groups", "meta.shop.json"));
        var renderer = new CSharpApiDocsRenderer();

        var order = model.Units.Single(u => u.Node == "Order");
        var orderPage = renderer.RenderUnitPage(order, null);
        Assert.Contains("## View groups", orderPage);
        Assert.Contains("- `stamps` · views: `createdAt`, `updatedAt`", orderPage);
        Assert.Contains(
            "- `list` · views: `id`, `id.link`, `orderNumber`, `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)",
            orderPage);
        Assert.Contains(
            "- `create` · views: `id`, `orderNumber`, `customerId`, `email.entry`, `notes`, `secretToken` · accepts: `orderNumber`, `customerId`, `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)",
            orderPage);
        Assert.Contains(
            "- `update` · views: `orderNumber`, `email.entry`, `updatedAt` · accepts: `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)",
            orderPage);
        Assert.DoesNotContain("- `view` ·", orderPage);
        Assert.DoesNotContain("- `choice` ·", orderPage);

        var priority = model.Units.Single(u => u.Node == "PriorityOrder");
        var priorityPage = renderer.RenderUnitPage(priority, null);
        Assert.Contains(
            "- `update` · views: `email.entry`, `expediteCode` · accepts: `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)",
            priorityPage);
        Assert.Contains(
            "- `brief` · views: `id`, `id.link`, `orderNumber`, `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)",
            priorityPage);

        var tag = model.Units.Single(u => u.Node == "Tag");
        Assert.DoesNotContain("## View groups", renderer.RenderUnitPage(tag, null));

        var agent = renderer.RenderAgentApi(model);
        Assert.Contains("View groups:", agent);
        Assert.Contains(
            "- `update` · views: `orderNumber`, `email.entry`, `updatedAt` · accepts: `email` · view validators: `email.entry` (`looksLikeEmail` `validator.regex`)",
            agent);
        var tagSection = agent[agent.IndexOf("## Tag", StringComparison.Ordinal)..];
        Assert.DoesNotContain("View groups:", tagSection);
    }

    [Fact]
    public void Model_without_groups_emits_no_view_groups_section()
    {
        var model = BuildFrom(FixtureFile("schema-model", "meta.fleet.json"));
        var renderer = new CSharpApiDocsRenderer();
        foreach (var u in model.Units)
            Assert.DoesNotContain("View groups", renderer.RenderUnitPage(u, null));
        Assert.DoesNotContain("View groups", renderer.RenderAgentApi(model));
    }
}
