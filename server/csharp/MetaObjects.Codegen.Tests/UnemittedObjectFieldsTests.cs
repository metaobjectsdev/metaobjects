// The object-typed fields the entity generator leaves off a view-mapped class are reported ONCE, by
// `dotnet meta verify`, with the fix; `gen` says nothing about them, so a clean regen prints nothing.

using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class UnemittedObjectFieldsTests
{
    private const string Model = """
    { "metadata.root": { "package": "acme", "children": [
      { "object.value": { "name": "Address", "children": [
        { "field.string": { "name": "street", "@maxLength": 120 } }
      ]}},
      { "object.entity": { "name": "Order", "children": [
        { "source.rdb": { "@table": "orders" } },
        { "field.long":   { "name": "id" } },
        { "field.object": { "name": "shipTo", "@objectRef": "Address", "@storage": "jsonb" } },
        { "identity.primary": { "name": "pk", "@fields": "id" } }
      ]}},
      { "object.projection": { "name": "OrderSummary", "children": [
        { "source.rdb": { "@kind": "view", "@view": "v_order_summary" } },
        { "field.long":   { "name": "id", "extends": "Order.id" } },
        { "field.object": { "name": "shipTo", "extends": "Order.shipTo" } },
        { "identity.primary": { "name": "pk", "extends": "Order.pk" } }
      ]}},
      { "object.entity": { "name": "Invoice", "children": [
        { "source.rdb": { "@role": "primary", "@kind": "table", "@table": "invoices" } },
        { "source.rdb": { "@role": "replica", "@kind": "view", "@view": "v_invoice" } },
        { "field.long":   { "name": "id" } },
        { "field.object": { "name": "billTo", "@objectRef": "Address", "@storage": "flattened" } },
        { "field.object": { "name": "payTo", "@objectRef": "Address", "@storage": "jsonb" } },
        { "identity.primary": { "name": "pk", "@fields": "id" } }
      ]}}
    ]}}
    """;

    private static MetaRoot Load()
    {
        var r = new MetaDataLoader().Load([new InMemoryStringSource(Model, id: "unemitted.json")]);
        Assert.Empty(r.Errors);
        return r.Root;
    }

    [Fact]
    public void Gen_prints_nothing_for_an_object_field_on_a_projection()
    {
        var root = Load();
        var warnings = new List<string>();
        var files = new EntityGenerator().Generate(new GenContext
        {
            Entities = root.Objects(), Root = root, Warn = warnings.Add,
            Config = new GenConfig { OutDir = "/tmp", Namespace = "Acme.Generated" },
        }).ToList();
        Assert.Empty(warnings);
        // The field is still left off the view class, as before.
        var summary = Assert.Single(files, f => Path.GetFileName(f.Path) == "OrderSummary.g.cs");
        Assert.DoesNotContain("ShipTo", summary.Content);
    }

    [Fact]
    public void Verify_reports_each_unemitted_field_once_with_its_fix()
    {
        var lines = EntityGenerator.UnemittedObjectFields(Load(), [new EntityGenerator()]);
        Assert.Equal(2, lines.Count);
        Assert.Contains("\"Invoice.billTo\"", lines[0]);
        Assert.Contains("InvoiceView", lines[0]);
        Assert.Contains("@storage: jsonb", lines[0]);
        Assert.Contains("\"OrderSummary.shipTo\"", lines[1]);
        Assert.Contains("Remove the field from the projection", lines[1]);
        // A jsonb value object on a write-through read model IS emitted: not reported.
        Assert.DoesNotContain(lines, l => l.Contains("payTo"));
    }

    [Fact]
    public void Verify_says_nothing_when_no_entity_generator_runs()
    {
        Assert.Empty(EntityGenerator.UnemittedObjectFields(Load(), [new DbContextGenerator()]));
    }

    [Fact]
    public void Verify_reports_through_an_entity_generator_wrapped_by_WithHandEdits()
    {
        var lines = EntityGenerator.UnemittedObjectFields(Load(), [new EntityGenerator().WithHandEdits(HandEdits.Overwrite).Unwrap()]);
        Assert.Equal(2, lines.Count);
    }

    [Fact]
    public void Verify_skips_an_object_the_entity_generators_include_excludes()
    {
        var lines = EntityGenerator.UnemittedObjectFields(Load(),
            [new EntityGenerator { Include = o => o.Name != "OrderSummary" }.WithHandEdits(HandEdits.Overwrite).Unwrap()]);
        var line = Assert.Single(lines);
        Assert.Contains("\"Invoice.billTo\"", line);
    }

    [Fact]
    public void Verify_reports_an_object_when_any_entity_generator_accepts_it()
    {
        var lines = EntityGenerator.UnemittedObjectFields(Load(),
            [new EntityGenerator { Include = o => o.Name == "Invoice" }, new EntityGenerator { Include = o => o.Name == "OrderSummary" }]);
        Assert.Equal(2, lines.Count);
    }
}
