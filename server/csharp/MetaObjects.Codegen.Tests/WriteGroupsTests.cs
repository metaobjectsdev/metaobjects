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

    // A pattern variable in an `if` leaks into the enclosing block, so a view with two checks, or two
    // validated fields, must not declare the same name twice in the adopter's handler.
    [Fact]
    public void Several_view_validators_on_one_save_compile()
    {
        var ctx = LoadContext("""
        {
          "metadata": {
            "package": "acme::grp",
            "children": [
              {
                "object.entity": {
                  "name": "Entry",
                  "children": [
                    { "source.rdb": { "name": "entry", "@table": "entry" } },
                    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
                    { "field.long": { "name": "id" } },
                    { "field.string": { "name": "code", "children": [
                      { "view.text": { "name": "entry", "children": [
                        { "validator.required": { "name": "req" } },
                        { "validator.length": { "name": "len", "@min": 2, "@max": 8 } },
                        { "validator.regex": { "name": "fmt", "@pattern": "[a-z]+" } }
                      ] } }
                    ] } },
                    { "field.string": { "name": "title", "children": [
                      { "view.text": { "name": "entry", "children": [
                        { "validator.required": { "name": "req" } },
                        { "validator.regex": { "name": "fmt", "@pattern": "[A-Z].*" } }
                      ] } }
                    ] } },
                    { "field.int": { "name": "rank", "children": [
                      { "view.text": { "name": "entry", "children": [
                        { "validator.numeric": { "name": "range", "@min": 1, "@max": 9 } }
                      ] } }
                    ] } },
                    { "field.string": { "name": "tags", "isArray": true, "children": [
                      { "view.text": { "name": "entry", "children": [
                        { "validator.array": { "name": "count", "@min": 1, "@max": 3 } }
                      ] } }
                    ] } },
                    { "group.views": { "name": "create", "@views": ["code.entry", "title.entry", "rank.entry", "tags.entry"] } },
                    { "group.views": { "name": "update", "@views": ["code.entry", "title.entry", "rank.entry", "tags.entry"] } }
                  ]
                }
              }
            ]
          }
        }
        """);
        IGenerator[] generators =
        [
            new EntityGenerator(), new DbContextGenerator(), new FilterAllowlistGenerator(), new RoutesGenerator(),
        ];

        var files = generators.SelectMany(g => g.Generate(ctx)).ToList();
        var routes = files.Single(f => f.Path.EndsWith("EntryRoutes.g.cs", StringComparison.Ordinal)).Content;
        Assert.Contains("code must be at least 2 characters", routes);
        Assert.Contains("title must not be empty", routes);
        Assert.Contains("rank must be at most 9", routes);
        Assert.Contains("tags must have at most 3 items", routes);

        var errors = GuardedRoutesCompileTests.Compile(
            files.Select(f => (f.Path, f.Content)), GuardedRoutesCompileTests.AspNetReferences());
        Assert.True(errors.Count == 0, string.Join("\n", errors));
    }
}
