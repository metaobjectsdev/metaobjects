using MetaObjects.Codegen;
using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public sealed class WriteGroupsTests
{
    private static GenContext LoadContext(string json)
    {
        var result = new MetaDataLoader().Load([new InMemoryStringSource(json, id: "groups-test.json")]);
        Assert.Empty(result.Errors);
        return new GenContext
        {
            Entities = result.Root.Objects(),
            Root = result.Root,
            Config = new GenConfig { OutDir = "/unused", Namespace = "TestGen" },
        };
    }

    [Fact]
    public void Refuses_required_field_omitted_from_explicit_create_group()
    {
        var ctx = LoadContext("""
        {
          "metadata": {
            "package": "acme::grp",
            "children": [
              {
                "object.entity": {
                  "name": "Broken",
                  "children": [
                    { "source.rdb": { "name": "broken", "@table": "broken" } },
                    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
                    { "field.long": { "name": "id" } },
                    { "field.string": { "name": "title", "@required": true } },
                    { "field.string": { "name": "owner", "@required": true } },
                    { "group.views": { "name": "create", "@views": ["title"] } }
                  ]
                }
              }
            ]
          }
        }
        """);

        var ex1 = Assert.Throws<InvalidOperationException>(() => new RoutesGenerator().Generate(ctx).ToList());
        Assert.Contains("Broken", ex1.Message);
        Assert.Contains("owner", ex1.Message);
        Assert.Contains("create", ex1.Message);

        var ex2 = Assert.Throws<InvalidOperationException>(() => new ContractTypesGenerator().Generate(ctx).ToList());
        Assert.Contains("Broken", ex2.Message);
        Assert.Contains("owner", ex2.Message);
        Assert.Contains("create", ex2.Message);
    }

    [Fact]
    public void Allows_omitting_required_fields_with_default_autoset_readonly_or_secret()
    {
        var ctx = LoadContext("""
        {
          "metadata": {
            "package": "acme::grp",
            "children": [
              {
                "object.entity": {
                  "name": "Covered",
                  "children": [
                    { "source.rdb": { "name": "covered", "@table": "covered" } },
                    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
                    { "field.long": { "name": "id" } },
                    { "field.string": { "name": "title", "@required": true } },
                    { "field.string": { "name": "status", "@required": true, "@default": "draft" } },
                    { "field.timestamp": { "name": "createdAt", "@required": true, "@autoSet": "onCreate" } },
                    { "field.string": { "name": "secretToken", "@required": true, "@secret": true } },
                    { "field.string": { "name": "systemFlag", "@required": true, "@mutability": "readOnly" } },
                    { "group.views": { "name": "create", "@views": ["title"] } }
                  ]
                }
              }
            ]
          }
        }
        """);

        Assert.NotEmpty(new RoutesGenerator().Generate(ctx).ToList());
        Assert.NotEmpty(new ContractTypesGenerator().Generate(ctx).ToList());
    }
}
