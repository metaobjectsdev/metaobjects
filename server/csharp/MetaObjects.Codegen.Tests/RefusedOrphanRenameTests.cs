using MetaObjects.Codegen;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Codegen.Tests;

/// <summary>A model that records the rename names the new object in the refused stale-file message.</summary>
public class RefusedOrphanRenameTests
{
    private const string Client = " 'acme::crm::Customer' was renamed to 'acme::crm::Client': its files are now generated under that name.";
    private const string Order = " 'acme::shop::CustomerOrder' was renamed to 'acme::crm::SalesOrder': its files are now generated under that name.";

    private static MetaRoot Load()
    {
        static string Value(string name, string? was = null) =>
            $$"""{ "object.value": { "name": "{{name}}",{{(was is null ? "" : $" \"@renamedFrom\": {{ \"name\": \"{was}\" }},")}} "children": [ { "field.string": { "name": "label" } } ] } }""";
        var json = $$"""
            { "metadata.root": { "package": "acme::crm", "children": [
              {{Value("Client", "acme::crm::Customer")}}, {{Value("SalesOrder", "acme::shop::CustomerOrder")}}, {{Value("Label")}} ] } }
            """;
        var registry = Provider.ComposeRegistry([.. CoreTypes.LibraryProviders]);
        var load = new MetaDataLoader(registry, strict: true).Load([new InMemoryStringSource(json, "meta.crm.json")]);
        Assert.Empty(load.Errors.Select(e => e.Message));
        return load.Root;
    }

    private static string Message(MetaRoot? root, params string[] paths) => OrphanSweep.RefusedMessage(paths, "g", root);

    [Theory]
    [InlineData("Crm/Customer.g.cs")]
    [InlineData("crm/customer_queries.cs")]
    [InlineData("Customers/CustomerApi.cs")]
    public void A_file_with_the_old_name_in_it(string file) => Assert.EndsWith($"follow a rename).{Client}", Message(Load(), file));

    [Fact]
    public void The_more_exact_old_name_wins_and_each_object_is_named_once()
    {
        var root = Load();
        Assert.EndsWith($"follow a rename).{Order}", Message(root, "CustomerOrder.g.cs", "CustomerOrder.Routes.g.cs"));
        Assert.EndsWith(Client + Order, Message(root, "Customer.g.cs", "CustomerOrder.g.cs"));
    }

    [Fact]
    public void A_file_with_no_old_name_in_it_adds_nothing() =>
        Assert.Equal(Message(null, "Customer/Label.cs", "Customerless.cs"), Message(Load(), "Customer/Label.cs", "Customerless.cs"));
}
