// Unit and shared-corpus tests for the screens places/flows vocabulary in C#.

using System.Text.Json;
using MetaObjects.Loader;
using MetaObjects.Meta;
using MetaObjects.Presentation.Screens;
using Xunit;
using static MetaObjects.Core.Attr.AttrConstants;
using static MetaObjects.Shared.BaseTypes;
using static MetaObjects.Shared.Structural;

namespace MetaObjects.Conformance.Tests;

public sealed class PlacesTests
{
    private static readonly JsonSerializerOptions JsonOpts = new()
    {
        PropertyNameCaseInsensitive = true,
    };

    private static string FindRepoRoot()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null)
        {
            if (Directory.Exists(System.IO.Path.Combine(dir.FullName, "fixtures", "screen-map-conformance")))
                return dir.FullName;
            dir = dir.Parent;
        }
        throw new InvalidOperationException("Could not locate repo root containing fixtures/screen-map-conformance");
    }

    private static LoadResult LoadYaml(string yaml, params IMetaDataTypeProvider[] extraProviders)
    {
        var registry = Provider.ComposeRegistry([.. CoreTypes.LibraryProviders, .. extraProviders]);
        var loader = new MetaDataLoader(registry, strict: true);
        return loader.Load([new InMemoryStringSource(yaml, id: "model.yaml", format: MetaDataFormat.Yaml)]);
    }

    [Fact]
    public void SharedScreenMapConformanceFixture_MatchesExpectedExactly()
    {
        string dir = System.IO.Path.Combine(FindRepoRoot(), "fixtures", "screen-map-conformance");
        string modelJson = File.ReadAllText(System.IO.Path.Combine(dir, "model.json"));
        string expectedJson = File.ReadAllText(System.IO.Path.Combine(dir, "expected.json"));
        var expected = JsonSerializer.Deserialize<ScreenMap>(expectedJson, JsonOpts)!;

        var loader = new MetaDataLoader(Provider.ComposeRegistry(CoreTypes.LibraryProviders), strict: true);
        var res = loader.Load([new InMemoryStringSource(modelJson, id: "model.json", format: MetaDataFormat.Json)]);
        Assert.Empty(res.Errors);

        var actual = ScreenMaps.ScreenMap(res.Root);
        Assert.Equal(expected.Places, actual.Places);
        Assert.Equal(expected.Arrows, actual.Arrows);
        Proof.Case("screen-map-conformance/expected");
    }

    [Fact]
    public void ErrPlaceUnresolved_MissingAbstractUnstoredProjectionAndSection()
    {
        var res = LoadYaml("""
            metadata.root:
              package: demo
              children:
                - object.entity:
                    name: Base
                    abstract: true
                    children:
                      - field.long: id
                      - identity.primary: { name: pk, fields: [id], generation: increment }
                - object.entity:
                    name: NoStore
                    children:
                      - field.long: id
                      - identity.primary: { name: pk, fields: [id], generation: increment }
                - object.entity:
                    name: Order
                    extends: Base
                    children:
                      - source.rdb: { table: orders }
                      - field.string:
                          name: code
                          children:
                            - view.hotlink: { name: bad, opens: missingLink }
                      - group: { name: stamps, views: [id] }
                - object.projection:
                    name: OrderSummary
                    children:
                      - source.rdb: { kind: view, view: v_orders }
                      - field.long: { name: id, extends: Order.id }
                      - identity.primary: { name: pk, extends: Order.pk }
                - place:
                    name: today
                    opens: [nowhere, Base.list, NoStore.list, OrderSummary.update, Order.stamps]
            """);

        Assert.Equal(6, res.Errors.Count);
        Assert.All(res.Errors, e => Assert.Equal(ErrorCode.ERR_PLACE_UNRESOLVED, e.Code));
        Assert.Equal("place \"today\" opens \"nowhere\", which does not resolve to any place", res.Errors[0].Message);
        Assert.Equal("place \"today\" opens \"Base.list\", which does not resolve — \"Base\" is abstract and has no places", res.Errors[1].Message);
        Assert.Equal("place \"today\" opens \"NoStore.list\", which does not resolve — \"NoStore\" has no store and has no places", res.Errors[2].Message);
        Assert.Equal("place \"today\" opens \"OrderSummary.update\", which does not resolve — \"OrderSummary\" has no place \"update\"", res.Errors[3].Message);
        Assert.Equal("place \"today\" opens \"Order.stamps\", which does not resolve — \"Order\" has no place \"stamps\"", res.Errors[4].Message);
        Assert.Equal("view \"code.bad\" on \"Order\" opens \"missingLink\", which does not resolve to any place", res.Errors[5].Message);
    }

    [Fact]
    public void GroupPlaceEntry_ObjectMembersWinOverWrittenPlace()
    {
        var res = LoadYaml("""
            metadata.root:
              package: demo
              children:
                - object.entity:
                    name: Order
                    children:
                      - source.rdb: { table: orders }
                      - field.long: id
                      - identity.primary: { name: pk, fields: [id], generation: increment }
                      - field.string: summary
                      - group: { name: list, views: [id, summary, importOrders] }
                - place: { name: summary, opens: [Order.list] }
                - place: { name: importOrders, opens: [Order.list] }
            """);
        Assert.Empty(res.Errors);
        var map = ScreenMaps.ScreenMap(res.Root);
        Assert.DoesNotContain(map.Arrows, a => a.From == "Order.list" && a.To == "summary");
        Assert.Contains(map.Arrows, a => a.From == "Order.list" && a.To == "importOrders" && a.Kind == "written");
    }

    private sealed class AppOwnPageNode(TypeId typeId, string name) : MetaData(typeId, name);

    private sealed class AppOwnPageProvider : IMetaDataTypeProvider
    {
        public string Id => "test-app-own-page";
        public IReadOnlyList<string> Dependencies => ["metaobjects-core-types"];
        public void RegisterTypes(TypeRegistry registry)
        {
            registry.Register(new TypeDefinition(
                typeId: new TypeId("page", "summary"),
                description: "App-owned board page.",
                childRules: [new ChildRule(TYPE_ATTR, CHILD_RULE_WILDCARD, CHILD_RULE_WILDCARD)],
                factory: (tid, n) => new AppOwnPageNode(tid, n),
                attributes: [new AttrSchema("layout", ATTR_SUBTYPE_STRING, Required: false)]));
            registry.Extend(TYPE_METADATA, SUBTYPE_ROOT, childRules: [
                new ChildRule("page", CHILD_RULE_WILDCARD, CHILD_RULE_WILDCARD, Min: 0, Max: null, MaxIsNull: true),
            ]);
        }
    }

    [Fact]
    public void AppOwnPageVocabulary_LoadsUntouchedBesidePlacePage()
    {
        var res = LoadYaml("""
            metadata.root:
              package: app
              children:
                - page.summary: { name: board, layout: grid }
                - place: { name: board, title: Today board }
            """, new AppOwnPageProvider());
        Assert.Empty(res.Errors);
        Assert.Single(res.Root.OwnChildren(), c => c.Type == "page");
        Assert.Single(res.Root.OwnChildren(), c => c.Type == "place");
    }
}
