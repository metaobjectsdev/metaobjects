// FR-019 — shared + externally-provided enum codegen (C# port).
//
// Mirrors the TS reference (codegen-ts enum-shared / enum-import / enums-file):
//   • shared-materialized-once — a ROOT-level abstract field.enum extended by TWO
//     entities is emitted ONCE (its own <package>/<E>.g.cs, namespace-level `public enum E`),
//     and BOTH entity files REFERENCE it (no nested `public enum E`).
//   • @provided — `@provided: true` emits NOTHING for the type; consuming entities
//     reference `<ProvidedEnumNamespace>.E`; a missing namespace config is a clear
//     codegen-time error.
//   • inline unchanged — a normal nested enum still emits `public enum <Entity><Field>`
//     inside the entity (the byte-identical default; the drift gate also enforces this).

using System.Text.RegularExpressions;
using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using MetaObjects.Meta;
using MetaObjects.Source;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class Fr019SharedEnumCodegenTests
{
    private static MetaRoot Load(string json)
    {
        var r = new MetaDataLoader().Load([new InMemoryStringSource(json, id: "fr019.json")]);
        Assert.Empty(r.Errors);
        return r.Root;
    }

    private static MetaRoot LoadMany(params string[] jsons)
    {
        var srcs = jsons.Select((j, i) => (IMetaDataSource)new InMemoryStringSource(j, id: $"fr019-{i}.json")).ToList();
        var r = new MetaDataLoader().Load(srcs);
        Assert.Empty(r.Errors);
        return r.Root;
    }

    private static GenContext Ctx(
        MetaRoot root,
        string? providedNs = null,
        Dictionary<string, string>? packageNamespaces = null) => new()
    {
        Entities = root.Objects(),
        Root = root,
        Config = new GenConfig
        {
            OutDir = "/tmp",
            Namespace = "Acme.Generated",
            OutputLayout = OutputLayout.Package, PackageNamespacesFromMetadata = true,
            ProvidedEnumNamespace = providedNs,
            PackageNamespaces = packageNamespaces ?? new(),
        },
    };

    /// <summary>The header line of a materialized shared enum's own file (item 12).</summary>
    private const string SharedEnumFileMarker = "(FR-019 shared enum)";

    private const string SharedModel = """
    { "metadata.root": { "package": "acme", "children": [
      { "field.enum": { "name": "OrderStatus", "abstract": true, "@values": ["DRAFT", "PUBLISHED"] } },
      { "object.entity": { "name": "Order", "children": [
        { "source.rdb": { "@table": "orders" } },
        { "field.long": { "name": "id" } },
        { "field.enum": { "name": "status", "extends": "OrderStatus" } },
        { "identity.primary": { "@fields": "id" } }
      ]}},
      { "object.entity": { "name": "Shipment", "children": [
        { "source.rdb": { "@table": "shipments" } },
        { "field.long": { "name": "id" } },
        { "field.enum": { "name": "status", "extends": "OrderStatus" } },
        { "identity.primary": { "@fields": "id" } }
      ]}}
    ]}}
    """;

    [Fact]
    public void Shared_enum_materialized_exactly_once_and_referenced_by_both_entities()
    {
        var files = new EntityGenerator().Generate(Ctx(Load(SharedModel))).ToList();

        // The enum's own file is emitted, holding the single materialized enum.
        var enumsFile = Assert.Single(files, f => System.IO.Path.GetFileName(f.Path) == "OrderStatus.g.cs");
        Assert.Contains("public enum OrderStatus { DRAFT, PUBLISHED }", enumsFile.Content);

        // The enum is materialized EXACTLY ONCE across the whole emitted set.
        var totalDecls = files.Sum(f => Regex.Matches(f.Content, @"public enum OrderStatus\b").Count);
        Assert.Equal(1, totalDecls);

        // BOTH entity files reference the shared type (no nested redeclaration).
        var order = Assert.Single(files, f => System.IO.Path.GetFileName(f.Path) == "Order.g.cs");
        var shipment = Assert.Single(files, f => System.IO.Path.GetFileName(f.Path) == "Shipment.g.cs");
        foreach (var ef in new[] { order, shipment })
        {
            Assert.DoesNotContain("public enum OrderStatus", ef.Content);
            Assert.Contains("public global::Acme.OrderStatus? Status { get; set; }", ef.Content);
        }
    }

    /// <summary>Compile the emitted set with the real compiler and fail naming every
    /// diagnostic. A generated tree that parses but does not BUILD is the failure mode
    /// these tests exist for — `gen` exits 0 either way.</summary>
    private static void AssertCompiles(IReadOnlyList<EmittedFile> files, string label)
    {
        var trees = files.Select(f =>
            Microsoft.CodeAnalysis.CSharp.CSharpSyntaxTree.ParseText(
                f.Content,
                new Microsoft.CodeAnalysis.CSharp.CSharpParseOptions(Microsoft.CodeAnalysis.CSharp.LanguageVersion.CSharp12)))
            .ToList();
        var refs = ((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!)
            .Split(Path.PathSeparator).Where(p => p.Length > 0)
            .Select(p => (Microsoft.CodeAnalysis.MetadataReference)Microsoft.CodeAnalysis.MetadataReference.CreateFromFile(p))
            .ToList();
        var comp = Microsoft.CodeAnalysis.CSharp.CSharpCompilation.Create(
            $"fr019{label}_" + Guid.NewGuid().ToString("N"),
            trees, refs,
            new Microsoft.CodeAnalysis.CSharp.CSharpCompilationOptions(Microsoft.CodeAnalysis.OutputKind.DynamicallyLinkedLibrary));
        var errors = comp.GetDiagnostics()
            .Where(d => d.Severity == Microsoft.CodeAnalysis.DiagnosticSeverity.Error)
            .Select(d => $"{d.Id}: {d.GetMessage()}").ToList();
        Assert.True(errors.Count == 0, $"{label} set should compile, got: " + string.Join("; ", errors));
    }

    [Fact]
    public void Shared_enum_set_compiles()
    {
        var ctx = Ctx(Load(SharedModel));
        // §A6 (task 4) — the entities now reference the names artifacts.
        var files = new EntityGenerator().Generate(ctx)
            .Concat(new NamesGenerator().Generate(ctx)).ToList();
        AssertCompiles(files, "shared");
    }

    // ---- a super that is NOT a shared declaration ----
    //
    // `extends` on a field.enum has two very different readings, and only one of them
    // materializes a type. FR-019's shared enum is a ROOT-level ABSTRACT field.enum
    // (ResolveSharedEnumDecl requires both). A field that extends another ENTITY's
    // concrete field — the ordinary way a projection restates a column it reads, e.g.
    // `ShipmentSummary.status extends "Shipment.status"` — resolves a super but shares
    // nothing: no shared-enum file is emitted for it and no type of that name exists.
    //
    // EnumTypeName used to take the super's simple name unconditionally, so such a field
    // nested `public enum Status` inside a class that also declares `public Status Status
    // { get; set; }` — CS0102, a member and a nested type with one name. `meta gen` exits
    // 0 and the adopter's build is the first thing that disagrees.

    private const string ProjectionModel = """
    { "metadata.root": { "package": "acme", "children": [
      { "object.entity": { "name": "Shipment", "children": [
        { "source.rdb": { "@table": "shipments" } },
        { "field.long": { "name": "id" } },
        { "field.enum": { "name": "status", "@values": ["DRAFT", "BOOKED"] } },
        { "identity.primary": { "name": "pk", "@fields": "id" } }
      ]}},
      { "object.projection": { "name": "ShipmentSummary", "children": [
        { "source.rdb": { "@kind": "view", "@view": "v_shipment_summary" } },
        { "field.long": { "name": "id", "extends": "Shipment.id" } },
        { "field.enum": { "name": "status", "extends": "Shipment.status" } },
        { "identity.primary": { "name": "pk", "extends": "Shipment.pk" } }
      ]}}
    ]}}
    """;

    [Fact]
    public void A_field_extending_another_entitys_enum_keeps_the_entity_qualified_type_name()
    {
        var files = new EntityGenerator().Generate(Ctx(Load(ProjectionModel))).ToList();
        var summary = Assert.Single(files, f => System.IO.Path.GetFileName(f.Path) == "ShipmentSummary.g.cs");

        // Entity-qualified, so it cannot collide with the property of the same name.
        Assert.Contains("public enum ShipmentSummaryStatus", summary.Content);
        Assert.Contains("ShipmentSummaryStatus? Status { get; set; }", summary.Content);
        // The bare super name would be BOTH the nested type and the property.
        Assert.DoesNotContain("public enum Status ", summary.Content);

        // Nothing is shared, so nothing is materialized centrally either.
        Assert.DoesNotContain(files, f => f.Content.Contains(SharedEnumFileMarker));
    }

    [Fact]
    public void The_projection_set_compiles()
    {
        var ctx = Ctx(Load(ProjectionModel));
        var files = new EntityGenerator().Generate(ctx)
            .Concat(new NamesGenerator().Generate(ctx)).ToList();
        AssertCompiles(files, "projection");
    }

    private const string ProvidedModel = """
    { "metadata.root": { "package": "acme", "children": [
      { "field.enum": { "name": "ContactMethod", "abstract": true, "@values": ["EMAIL", "PHONE"], "@provided": true } },
      { "object.entity": { "name": "Customer", "children": [
        { "source.rdb": { "@table": "customers" } },
        { "field.long": { "name": "id" } },
        { "field.enum": { "name": "preferred", "extends": "ContactMethod" } },
        { "identity.primary": { "@fields": "id" } }
      ]}}
    ]}}
    """;

    [Fact]
    public void Provided_enum_is_not_materialized_and_referenced_via_configured_namespace()
    {
        var files = new EntityGenerator().Generate(Ctx(Load(ProvidedModel), providedNs: "Acme.External.Enums")).ToList();

        // NOTHING is emitted for the provided type: no shared file, no nested decl.
        Assert.DoesNotContain(files, f => f.Content.Contains(SharedEnumFileMarker));
        Assert.All(files, f => Assert.DoesNotContain("public enum ContactMethod", f.Content));

        // The consuming entity references the externally-provided type at the configured namespace.
        var customer = Assert.Single(files, f => System.IO.Path.GetFileName(f.Path) == "Customer.g.cs");
        Assert.Contains("public Acme.External.Enums.ContactMethod? Preferred { get; set; }", customer.Content);
    }

    [Fact]
    public void Provided_enum_without_configured_namespace_is_a_codegen_error()
    {
        var ex = Assert.Throws<InvalidOperationException>(() =>
            new EntityGenerator().Generate(Ctx(Load(ProvidedModel), providedNs: null)).ToList());

        Assert.Contains("ContactMethod", ex.Message);
        Assert.Contains("ProvidedEnumNamespace", ex.Message);
    }

    // ── FR-019 (package-binding) — a @provided enum's namespace maps to its declaring
    //    metadata package via GenConfig.PackageNamespaces, NOT a single global namespace.
    //    The package is metadata-native (ADR-0001); the package→C# namespace map is
    //    per-port codegen config. This lets one model reference provided enums living in
    //    several namespaces (the multi-namespace adopter shape). ──

    private const string ExtEnumSrc = """
    { "metadata.root": { "package": "acme::ext::auth", "children": [
      { "field.enum": { "name": "ContactMethod", "abstract": true, "@values": ["EMAIL", "PHONE"], "@provided": true } }
    ]}}
    """;
    private const string ExtConsumerSrc = """
    { "metadata.root": { "package": "acme", "children": [
      { "object.entity": { "name": "Customer", "children": [
        { "source.rdb": { "@table": "customers" } },
        { "field.long": { "name": "id" } },
        { "field.enum": { "name": "preferred", "extends": "acme::ext::auth::ContactMethod" } },
        { "identity.primary": { "@fields": "id" } }
      ]}}
    ]}}
    """;

    [Fact]
    public void Provided_enum_namespace_resolves_from_its_declaring_package()
    {
        var root = LoadMany(ExtEnumSrc, ExtConsumerSrc);
        var files = new EntityGenerator().Generate(
            Ctx(root, packageNamespaces: new() { ["acme::ext::auth"] = "Acme.External.Auth" })).ToList();

        Assert.DoesNotContain(files, f => f.Content.Contains(SharedEnumFileMarker));
        var customer = Assert.Single(files, f => System.IO.Path.GetFileName(f.Path) == "Customer.g.cs");
        Assert.Contains("public Acme.External.Auth.ContactMethod? Preferred { get; set; }", customer.Content);
    }

    [Fact]
    public void Package_namespace_map_takes_precedence_over_the_single_fallback()
    {
        var root = LoadMany(ExtEnumSrc, ExtConsumerSrc);
        var files = new EntityGenerator().Generate(
            Ctx(root,
                providedNs: "Acme.Fallback",
                packageNamespaces: new() { ["acme::ext::auth"] = "Acme.External.Auth" })).ToList();

        var customer = Assert.Single(files, f => System.IO.Path.GetFileName(f.Path) == "Customer.g.cs");
        Assert.Contains("public Acme.External.Auth.ContactMethod? Preferred { get; set; }", customer.Content);
        Assert.DoesNotContain("Acme.Fallback", customer.Content);
    }

    [Fact]
    public void Single_namespace_fallback_applies_when_package_is_unmapped()
    {
        var root = LoadMany(ExtEnumSrc, ExtConsumerSrc);
        var files = new EntityGenerator().Generate(
            Ctx(root, providedNs: "Acme.Fallback")).ToList(); // no PackageNamespaces entry

        var customer = Assert.Single(files, f => System.IO.Path.GetFileName(f.Path) == "Customer.g.cs");
        Assert.Contains("public Acme.Fallback.ContactMethod? Preferred { get; set; }", customer.Content);
    }

    [Fact]
    public void Provided_enum_namespace_is_public_and_is_what_the_type_reference_uses()
    {
        var root = LoadMany(ExtEnumSrc, ExtConsumerSrc);
        var shared = root.Objects().SelectMany(o => o.Fields())
            .Select(Fr019SharedEnum.SharedEnumForField).OfType<SharedEnum>().Single();
        var mapped = Ctx(root, providedNs: "Acme.Fallback",
            packageNamespaces: new() { ["acme::ext::auth"] = "Acme.External.Auth" }).Config;
        var fallback = Ctx(root, providedNs: "Acme.Fallback").Config;

        // The namespace alone, from the same resolver chain the type reference walks.
        Assert.Equal("Acme.External.Auth", Fr019SharedEnum.ProvidedEnumNamespace(shared, mapped));
        Assert.Equal("Acme.Fallback", Fr019SharedEnum.ProvidedEnumNamespace(shared, fallback));
        Assert.Equal(Fr019SharedEnum.ProvidedEnumNamespace(shared, mapped) + ".ContactMethod",
            Fr019SharedEnum.SharedEnumTypeReference(shared, mapped));

        // And it refuses with the same error when nothing is configured.
        var ex = Assert.Throws<InvalidOperationException>(() => Fr019SharedEnum.ProvidedEnumNamespace(shared, Ctx(root).Config));
        Assert.Contains("acme::ext::auth", ex.Message);
        Assert.Contains("ProvidedEnumNamespace", ex.Message);
    }

    [Fact]
    public void Provided_enum_with_no_package_mapping_and_no_fallback_names_the_package()
    {
        var root = LoadMany(ExtEnumSrc, ExtConsumerSrc);
        var ex = Assert.Throws<InvalidOperationException>(() =>
            new EntityGenerator().Generate(Ctx(root)).ToList());

        Assert.Contains("ContactMethod", ex.Message);
        Assert.Contains("acme::ext::auth", ex.Message); // the declaring package, to guide the config
    }

    [Fact]
    public void Inline_enum_still_emits_nested_declaration_unchanged()
    {
        const string inlineModel = """
        { "metadata.root": { "package": "acme", "children": [
          { "object.entity": { "name": "Order", "children": [
            { "source.rdb": { "@table": "orders" } },
            { "field.long": { "name": "id" } },
            { "field.enum": { "name": "status", "@values": ["DRAFT", "PUBLISHED", "ARCHIVED"] } },
            { "identity.primary": { "@fields": "id" } }
          ]}}
        ]}}
        """;
        var files = new EntityGenerator().Generate(Ctx(Load(inlineModel))).ToList();

        // No shared file for an inline enum.
        Assert.DoesNotContain(files, f => f.Content.Contains(SharedEnumFileMarker));
        var order = Assert.Single(files, f => System.IO.Path.GetFileName(f.Path) == "Order.g.cs");
        // Nested, per-entity enum type name (<Entity><Field>) — exactly as before FR-019.
        Assert.Contains("public enum OrderStatus { DRAFT, PUBLISHED, ARCHIVED }", order.Content);
        Assert.Contains("public OrderStatus? Status { get; set; }", order.Content);
    }

    // ---- item 12: a shared enum is a type like any other ----
    //
    // One <package>/<Enum>.g.cs per materialized enum (OutputPaths.Of, ruling R39), in the
    // namespace shared enums already land in (Config.Namespace; Q6 leaves namespaces alone).
    // Its members carry their @intValueMap integers, and @enumDoc / @description become XML docs.

    private const string DocumentedModel = """
    { "metadata.root": { "package": "acme::billing", "children": [
      { "field.enum": { "name": "Priority", "abstract": true, "@values": ["LOW", "HIGH"],
          "@intValueMap": { "LOW": 10, "HIGH": 20 },
          "@description": "How urgent a ticket is.",
          "@enumDoc": { "LOW": "Handle when convenient.", "HIGH": "Handle <now> & first." } } },
      { "field.enum": { "name": "Channel", "abstract": true, "@values": ["EMAIL", "PHONE"] } },
      { "object.entity": { "name": "Ticket", "children": [
        { "source.rdb": { "@table": "tickets" } },
        { "field.long": { "name": "id" } },
        { "field.enum": { "name": "priority", "extends": "Priority" } },
        { "field.enum": { "name": "channel", "extends": "Channel" } },
        { "identity.primary": { "@fields": "id" } }
      ]}}
    ]}}
    """;

    [Fact]
    public void Each_shared_enum_is_its_own_file_under_its_package()
    {
        var files = new EntityGenerator().Generate(Ctx(Load(DocumentedModel))).ToList();
        Assert.DoesNotContain(files, f => System.IO.Path.GetFileName(f.Path) == "Enums.g.cs");
        var priority = Assert.Single(files, f => f.Path == "acme/billing/Priority.g.cs");
        var channel = Assert.Single(files, f => f.Path == "acme/billing/Channel.g.cs");
        Assert.Contains("namespace Acme.Billing;", priority.Content);
        Assert.Contains("namespace Acme.Billing;", channel.Content);
        Assert.Contains("public enum Channel { EMAIL, PHONE }", channel.Content);
    }

    [Fact]
    public void A_shared_enum_carries_its_int_values_and_its_docs()
    {
        var files = new EntityGenerator().Generate(Ctx(Load(DocumentedModel))).ToList();
        var priority = Assert.Single(files, f => f.Path == "acme/billing/Priority.g.cs").Content;
        Assert.Contains("/// <summary>How urgent a ticket is.</summary>\npublic enum Priority", priority.Replace("\r\n", "\n"));
        Assert.Contains("    /// <summary>Handle when convenient.</summary>\n    LOW = 10,", priority.Replace("\r\n", "\n"));
        Assert.Contains("    /// <summary>Handle &lt;now&gt; &amp; first.</summary>\n    HIGH = 20,", priority.Replace("\r\n", "\n"));
    }

    [Fact]
    public void The_documented_enum_set_compiles()
    {
        var ctx = Ctx(Load(DocumentedModel));
        var files = new EntityGenerator().Generate(ctx)
            .Concat(new NamesGenerator().Generate(ctx))
            .Concat(new DbContextGenerator().Generate(ctx)).ToList();
        AssertCompiles(files, "documented");
    }
}
