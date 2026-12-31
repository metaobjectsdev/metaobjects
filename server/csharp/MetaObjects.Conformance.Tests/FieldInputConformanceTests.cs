using System.Text.Json;
using MetaObjects.Core.Field;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Conformance.Tests;

/// <summary>
/// The shared <c>fixtures/field-input-conformance/</c> corpus: which fields take caller input
/// on create and on update.
/// </summary>
public class FieldInputConformanceTests
{
    private static readonly string CorpusDir = ResolveCorpusDir();

    private static string ResolveCorpusDir()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null)
        {
            var candidate = Path.Combine(dir.FullName, "fixtures", "field-input-conformance");
            if (Directory.Exists(candidate)) return candidate;
            dir = dir.Parent;
        }
        throw new DirectoryNotFoundException(
            "Could not locate fixtures/field-input-conformance/ by walking up from " + AppContext.BaseDirectory);
    }

    [Fact]
    public void Every_field_matches_expected()
    {
        var expected = JsonDocument.Parse(File.ReadAllText(Path.Combine(CorpusDir, "expected.json"))).RootElement;
        var result = new MetaDataLoader().Load(
            [new InMemoryStringSource(File.ReadAllText(Path.Combine(CorpusDir, "model.json")), id: "model.json")]);
        Assert.Empty(result.Errors);
        var root = result.Root;

        foreach (var row in expected.GetProperty("cases").EnumerateArray())
        {
            var objName = row.GetProperty("object").GetString()!;
            var fieldName = row.GetProperty("field").GetString()!;
            var obj = root.Objects().Single(o => o.Name == objName);
            var field = obj.Fields().Single(f => f.Name == fieldName);
            var label = $"{objName}.{fieldName}";
            Assert.Equal((label, row.GetProperty("create").GetBoolean()), (label, FieldInput.TakesInput(field, InputMode.Create)));
            Assert.Equal((label, row.GetProperty("update").GetBoolean()), (label, FieldInput.TakesInput(field, InputMode.Update)));
            Assert.Equal((label, row.GetProperty("create").GetBoolean()), (label, FieldInput.TakesInput(field, InputMode.Create, obj)));
            Assert.Equal((label, row.GetProperty("update").GetBoolean()), (label, FieldInput.TakesInput(field, InputMode.Update, obj)));
        }
        Proof.Case("field-input-conformance/expected");
    }
}
