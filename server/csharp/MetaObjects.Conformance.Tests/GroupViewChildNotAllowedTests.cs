// A view.* child directly under group.views is refused with ERR_CHILD_NOT_ALLOWED
// in both default (non-strict) and strict loads, naming the view, group and object
// and telling the author to declare the view under its field and name it in @views.
// A view declared under its field keeps working in both modes.

using System.IO;
using System.Linq;
using System.Text.Json;
using MetaObjects;
using MetaObjects.Loader;
using MetaObjects.Meta;
using MetaObjects.Source;
using Xunit;

namespace MetaObjects.Conformance.Tests;

public sealed class GroupViewChildNotAllowedTests
{
    private static readonly string Fixture =
        Path.Combine(CorpusRoot.Path, "error-group-view-child-not-allowed");

    private const string ValidViewUnderField = """
    {
      "metadata.root": {
        "package": "demo",
        "children": [
          {
            "object.entity": {
              "name": "Order",
              "children": [
                { "field.long": { "name": "id" } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
                { "field.string": { "name": "code", "children": [{ "view.text": { "name": "summary" } }] } },
                { "group.views": { "name": "list", "@views": ["code.summary"] } }
              ]
            }
          }
        ]
      }
    }
    """;

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void View_under_group_views_is_refused_once_with_fix_guidance(bool strict)
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(Path.Combine(Fixture, "expected-errors.json")));
        var expectedErrors = doc.RootElement.GetProperty("errors").EnumerateArray().ToList();
        var expected = expectedErrors
            .Select(e => (e.GetProperty("code").GetString(), e.GetProperty("source").GetProperty("jsonPath").GetString()))
            .ToList();
        var needles = expectedErrors[0].GetProperty("messageIncludes").EnumerateArray()
            .Select(e => e.GetString()!)
            .ToList();

        var sources = Directory.GetFiles(Path.Combine(Fixture, "input"), "*.json")
            .OrderBy(f => f, StringComparer.Ordinal)
            .Select(f => (IMetaDataSource)new FileSource(f))
            .ToList();
        var result = new MetaDataLoader(Provider.ComposeRegistry(CoreTypes.LibraryProviders), strict: strict).Load(sources);

        var actual = result.Errors
            .Select(e => ((string?)e.Code.ToString(), (e.Envelope as JsonSource)?.JsonPath))
            .ToList();
        Assert.Equal(expected, actual);
        foreach (var needle in needles)
        {
            Assert.Contains(needle, result.Errors[0].Message);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void View_under_field_still_loads(bool strict)
    {
        var result = new MetaDataLoader(Provider.ComposeRegistry(CoreTypes.LibraryProviders), strict: strict)
            .Load(new IMetaDataSource[]
            {
                new InMemoryStringSource(ValidViewUnderField, format: MetaDataFormat.Json, id: "valid.json"),
            });
        Assert.Empty(result.Errors);
    }
}
