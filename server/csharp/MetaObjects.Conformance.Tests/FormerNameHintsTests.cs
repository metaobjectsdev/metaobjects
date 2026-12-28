using System.Text.Json.Nodes;
using MetaObjects.Core.Renames;
using MetaObjects.Loader;
using Xunit;

namespace MetaObjects.Conformance.Tests;

/// <summary>Mirrors TypeScript <c>describe("formerNameHints")</c>.</summary>
public class FormerNameHintsTests
{
    private static JsonObject? Renamed(string? was) =>
        was is null ? null : new JsonObject { ["name"] = was };

    private static JsonNode Field(string name, string? was = null)
    {
        var body = new JsonObject { ["name"] = name };
        if (Renamed(was) is { } map) body["@renamedFrom"] = map;
        return new JsonObject { ["field.string"] = body };
    }

    private static JsonNode Value(string name, string? was, string? extends, params JsonNode[] children)
    {
        var body = new JsonObject { ["name"] = name };
        if (extends is not null) body["extends"] = extends;
        if (Renamed(was) is { } map) body["@renamedFrom"] = map;
        body["children"] = new JsonArray(children);
        return new JsonObject { ["object.value"] = body };
    }

    private static string Root(string pkg, params JsonNode[] children) =>
        new JsonObject { ["metadata.root"] = new JsonObject { ["package"] = pkg, ["children"] = new JsonArray(children) } }.ToJsonString();

    private static string Crm() => Root("acme::crm",
        Value("Client", "acme::crm::Customer", null, Field("workEmail", "acme::crm::Client.email"), Field("phone")),
        Value("Lead", null, "Client", Field("score")),
        Value("Order", null, null, Field("total")));

    private static Func<string, string> HintsFor(params string[] files)
    {
        var registry = Provider.ComposeRegistry([.. CoreTypes.LibraryProviders]);
        var load = new MetaDataLoader(registry, strict: true).Load(
            [.. files.Select((f, i) => (IMetaDataSource)new InMemoryStringSource(f, $"meta.{i}.json"))]);
        Assert.Empty(load.Errors.Select(e => e.Message));
        return RenamedFrom.FormerNameHints(load.Root);
    }

    [Theory]
    // an object by its short name, then with a relative package
    [InlineData("\"Customer\" does not resolve.", " 'Customer' is an old name: it was renamed to 'acme::crm::Client'.")]
    [InlineData("'..::crm::Customer' does not resolve.", " 'Customer' is an old name: it was renamed to 'acme::crm::Client'.")]
    // an unchanged member of a renamed object, and the renamed step of a longer path
    [InlineData("\"Customer.phone\" does not resolve.", " 'Customer.phone' is an old name: it was renamed to 'acme::crm::Client.phone'.")]
    [InlineData("\"Client.email.size\" does not resolve.", " 'Client.email' is an old name: it was renamed to 'acme::crm::Client.workEmail'.")]
    // a member alone: its owner named, an extending object, another object
    [InlineData("\"Client\" has no field \"email\"", ". 'email' is an old name: it was renamed to 'acme::crm::Client.workEmail'.")]
    [InlineData("\"Lead\" has no field \"email\".", " 'email' is an old name: it was renamed to 'acme::crm::Lead.workEmail'.")]
    [InlineData("\"Order\" has no field \"email\".", "")]
    // a name nobody had, a name in prose, a message about the entry itself
    [InlineData("\"Client\" has no field \"fax\".", "")]
    [InlineData("Client has no email.", "")]
    [InlineData("'@renamedFrom' key 'name' names 'acme::crm::Client.email'.", "")]
    public void Hint(string message, string hint) => Assert.Equal(hint, HintsFor(Crm())(message));

    [Fact]
    public void A_name_another_package_uses_now_is_not_called_old()
    {
        var hint = HintsFor(Crm(), Root("acme::shop", Value("Customer", null, null, Field("nick"))));
        Assert.Equal("", hint("\"Customer\" is an object.value."));
        Assert.Contains("'acme::crm::Client'", hint("\"acme::crm::Customer\" does not resolve."));
    }

    [Fact]
    public void A_model_with_no_rename_says_nothing() =>
        Assert.Equal("", HintsFor(Root("acme", Value("A", null, null, Field("b"))))("\"A\" has no field \"c\"."));
}
