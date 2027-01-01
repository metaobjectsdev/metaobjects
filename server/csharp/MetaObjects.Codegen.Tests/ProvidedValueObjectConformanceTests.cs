using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.Loader;
using System.Text.Json;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using MetaObjects.AspNetCore;
using MetaObjects.Codegen;
using MetaObjects.Codegen.ApiDocs;
using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using MetaObjects.Meta;
using MetaObjects.Render;
using static MetaObjects.Core.Object.ObjectConstants;
using Xunit;

namespace MetaObjects.Codegen.Tests;

/// <summary>
/// Cross-port <c>@provided</c> value-object conformance (C#). Loads the shared fixture
/// <c>fixtures/codegen-conformance/provided-value-object/</c> and verifies:
/// <list type="bullet">
///   <item>ADR-0039 own-only <c>@provided</c> detection (<c>Money</c> &amp; <c>Address</c> provided,
///     <c>LineItem</c> &amp; <c>DiscountedMoney extends Money</c> materialized).</item>
///   <item>All C# generators skip emitting files for <c>@provided</c> value objects and route every
///     reference to the configured outside namespace.</item>
///   <item>Missing namespace config fails fast with <see cref="InvalidOperationException"/> naming
///     both the value object and its declaring metadata package.</item>
///   <item>Real Roslyn compilation against hand-written external-assembly <c>Money</c> and
///     <c>Address</c> classes (with NO DataAnnotations attributes) and runtime execution of the
///     generated model-driven validators, prompt render helper, and response parser.</item>
/// </list>
/// </summary>
public class ProvidedValueObjectConformanceTests
{
    private static readonly Action Proven =
        Proof.Together("codegen-conformance/provided-value-object", 6);

    private const string GeneratedNamespace = "Acme.Shop.Generated";
    private const string ExternalCommonNamespace = "Acme.External.Common";
    private const string ExternalGeoNamespace = "Acme.External.Geo";

    private static string FixtureRoot()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !Directory.Exists(Path.Combine(dir.FullName, "fixtures")))
            dir = dir.Parent;
        Assert.NotNull(dir);
        return Path.Combine(dir!.FullName, "fixtures", "codegen-conformance", "provided-value-object");
    }

    private static MetaRoot LoadFixture()
    {
        var inputDir = Path.Combine(FixtureRoot(), "input");
        var load = MetaDataLoader.FromDirectory(inputDir);
        Assert.Empty(load.Errors);
        return load.Root;
    }

    private static GenConfig ConfiguredConfig(bool packageLayout = false) => new()
    {
        OutDir = Path.Combine(Path.GetTempPath(), "unused-provided-vo"),
        Namespace = GeneratedNamespace,
        IncludeNames = true,
        OutputLayout = packageLayout ? OutputLayout.Package : OutputLayout.Flat,
        PackageNamespacesFromMetadata = packageLayout,
        PackageNamespaces = new Dictionary<string, string>
        {
            ["acme::common"] = ExternalCommonNamespace,
            ["acme::geo"] = ExternalGeoNamespace,
        },
    };

    private static GenContext Ctx(MetaRoot root, GenConfig config) => new()
    {
        Entities = root.Objects(),
        Root = root,
        Config = config,
    };

    private static string Leaf(string path) => path[(path.LastIndexOf('/') + 1)..];

    // -------------------------------------------------------------------------
    // (a) Shared decision table: expected-value-objects.json
    // -------------------------------------------------------------------------

    [Fact]
    public void Decision_table_matches_expected_value_objects_json()
    {
        var root = LoadFixture();
        var expectedPath = Path.Combine(FixtureRoot(), "expected-value-objects.json");
        using var doc = JsonDocument.Parse(File.ReadAllText(expectedPath));
        var expectedVos = doc.RootElement.GetProperty("valueObjects");

        var actualVos = root.Objects()
            .Where(o => o.SubType == OBJECT_SUBTYPE_VALUE)
            .ToDictionary(o => o.ResolutionKey(), o => o, StringComparer.Ordinal);

        var entityFiles = new EntityGenerator().Generate(Ctx(root, ConfiguredConfig())).ToList();
        var emittedLeaves = entityFiles.Select(f => Leaf(f.Path)).ToHashSet(StringComparer.Ordinal);

        var expectedKeys = expectedVos.EnumerateObject().Select(p => p.Name).ToHashSet(StringComparer.Ordinal);
        Assert.Empty(expectedKeys.Except(actualVos.Keys));
        Assert.Empty(actualVos.Keys.Except(expectedKeys));

        foreach (var prop in expectedVos.EnumerateObject())
        {
            var obj = actualVos[prop.Name];
            var expectedPkg = prop.Value.GetProperty("package").GetString()!;
            var expectedName = prop.Value.GetProperty("name").GetString()!;
            var expectedProvided = prop.Value.GetProperty("provided").GetBoolean();
            var expectedMaterialized = prop.Value.GetProperty("materialized").GetBoolean();

            Assert.Equal(expectedPkg, PackageBindingResolver.EffectivePackage(obj));
            Assert.Equal(expectedName, obj.Name);
            // ADR-0039 own-only: DiscountedMoney extends @provided Money is NOT provided.
            Assert.Equal(expectedProvided, ValueObjectNames.IsProvided(obj));
            Assert.Equal(expectedMaterialized, emittedLeaves.Contains($"{CSharpNaming.Pascal(obj.Name)}.g.cs"));
        }
        Proven();
    }

    // -------------------------------------------------------------------------
    // (b) Every C# generator skips provided VOs & points references outside
    // -------------------------------------------------------------------------

    [Fact]
    public void Generators_skip_provided_VOs_and_point_all_references_to_outside_namespaces()
    {
        var root = LoadFixture();
        var ctx = Ctx(root, ConfiguredConfig());
        var promptsDir = Path.Combine(FixtureRoot(), "prompts");

        var entityFiles = new EntityGenerator().Generate(ctx).ToList();
        var dbContextFiles = new DbContextGenerator().Generate(ctx).ToList();
        var routesFiles = new RoutesGenerator().Generate(ctx).ToList();
        var contractFiles = new ContractTypesGenerator().Generate(ctx).ToList();
        var renderFiles = new RenderHelperGenerator(promptsDir).Generate(ctx).ToList();
        var parserFiles = new OutputParserGenerator().Generate(ctx).ToList();
        var promptFiles = new OutputPromptGenerator().Generate(ctx).ToList();
        var allFiles = entityFiles
            .Concat(dbContextFiles)
            .Concat(routesFiles)
            .Concat(contractFiles)
            .Concat(renderFiles)
            .Concat(parserFiles)
            .Concat(promptFiles)
            .ToList();

        // NO Money.g.cs or Address.g.cs emitted anywhere.
        Assert.DoesNotContain(allFiles, f => Leaf(f.Path) == "Money.g.cs");
        Assert.DoesNotContain(allFiles, f => Leaf(f.Path) == "Address.g.cs");
        Assert.All(allFiles, f => Assert.DoesNotContain("public class Money", f.Content));
        Assert.All(allFiles, f => Assert.DoesNotContain("public class Address", f.Content));

        // Materialized VOs ARE emitted.
        var lineItem = Assert.Single(entityFiles, f => Leaf(f.Path) == "LineItem.g.cs").Content;
        var discounted = Assert.Single(entityFiles, f => Leaf(f.Path) == "DiscountedMoney.g.cs").Content;
        Assert.Contains("public class LineItem", lineItem);
        Assert.Contains($"using {ExternalCommonNamespace};", lineItem);
        Assert.Contains($"public global::{ExternalCommonNamespace}.Money Price {{ get; set; }} = new global::{ExternalCommonNamespace}.Money();", lineItem);
        Assert.Contains("public class DiscountedMoney", discounted);
        Assert.Contains("public long Amount", discounted);
        Assert.Contains("public string Currency", discounted);
        Assert.Contains("public int DiscountBps", discounted);

        // Order: single jsonb, array jsonb, map jsonb, and nested LineItem array.
        var order = Assert.Single(entityFiles, f => Leaf(f.Path) == "Order.g.cs").Content;
        Assert.Contains($"using {ExternalCommonNamespace};", order);
        Assert.Contains($"public global::{ExternalCommonNamespace}.Money Total", order);
        Assert.Contains($"public ICollection<global::{ExternalCommonNamespace}.Money>? Adjustments", order);
        Assert.Contains($"public Dictionary<string, global::{ExternalCommonNamespace}.Money>? Breakdown", order);
        Assert.Contains("public ICollection<LineItem>? Items", order);

        // Shipment: flattened Address.
        var shipment = Assert.Single(entityFiles, f => Leaf(f.Path) == "Shipment.g.cs").Content;
        Assert.Contains($"using {ExternalGeoNamespace};", shipment);
        Assert.Contains($"public global::{ExternalGeoNamespace}.Address Destination", shipment);

        // OrderSummary projection: generated cleanly (no local Money type).
        var summary = Assert.Single(entityFiles, f => Leaf(f.Path) == "OrderSummary.g.cs").Content;
        Assert.Contains("public class OrderSummary", summary);

        // AppDbContext: map converter references outside Money, OwnsOne/OwnsMany + flattened Address columns.
        var dbCtx = Assert.Single(dbContextFiles).Content;
        Assert.Contains($"MapJsonb.Converter<global::{ExternalCommonNamespace}.Money>()", dbCtx);
        Assert.Contains($"MapJsonb.Comparer<global::{ExternalCommonNamespace}.Money>()", dbCtx);
        Assert.Contains("OwnsOne(x => x.Destination, b =>", dbCtx);
        Assert.Contains("b.Property(p => p.Street).HasColumnName(\"destination_street\")", dbCtx);
        Assert.Contains("b.Property(p => p.City).HasColumnName(\"destination_city\")", dbCtx);

        // Routes: outside namespaces + model-driven ValidateProvided helpers.
        var orderRoutes = Assert.Single(routesFiles, f => Leaf(f.Path) == "OrderRoutes.g.cs").Content;
        Assert.Contains($"using {ExternalCommonNamespace};", orderRoutes);
        Assert.Contains($"Deserialize<global::{ExternalCommonNamespace}.Money>", orderRoutes);
        Assert.Contains($"Deserialize<System.Collections.Generic.List<global::{ExternalCommonNamespace}.Money>>", orderRoutes);
        Assert.Contains($"Deserialize<System.Collections.Generic.Dictionary<string, global::{ExternalCommonNamespace}.Money>>", orderRoutes);
        Assert.Contains("ValidateProvidedMoney", orderRoutes);
        Assert.Contains("ValidateProvidedLineItem", orderRoutes);

        var shipmentRoutes = Assert.Single(routesFiles, f => Leaf(f.Path) == "ShipmentRoutes.g.cs").Content;
        Assert.Contains($"using {ExternalGeoNamespace};", shipmentRoutes);
        Assert.Contains($"Deserialize<global::{ExternalGeoNamespace}.Address>", shipmentRoutes);
        Assert.Contains("ValidateProvidedAddress", shipmentRoutes);

        // ContractTypes: outside namespaces on create/update records.
        var orderContracts = Assert.Single(contractFiles, f => Leaf(f.Path) == "OrderContracts.g.cs").Content;
        Assert.Contains($"global::{ExternalCommonNamespace}.Money Total", orderContracts);
        var shipmentContracts = Assert.Single(contractFiles, f => Leaf(f.Path) == "ShipmentContracts.g.cs").Content;
        Assert.Contains($"global::{ExternalGeoNamespace}.Address Destination", shipmentContracts);

        // RenderHelper + OutputParser: reference outside Money.
        var renderHelper = Assert.Single(renderFiles, f => Leaf(f.Path) == "SummarizeOrder.render.cs").Content;
        Assert.Contains($"Render(global::{ExternalCommonNamespace}.Money payload", renderHelper);

        var parser = Assert.Single(parserFiles, f => Leaf(f.Path) == "SummarizeOrder.response.cs").Content;
        Assert.Contains($"public static global::{ExternalCommonNamespace}.Money Parse(string text)", parser);
        Assert.Contains($"out global::{ExternalCommonNamespace}.Money? value", parser);
        Assert.Contains($"info.Type == typeof(global::{ExternalCommonNamespace}.Money)", parser);

        // ApiDocs: does not emit a generated MODEL unit for @provided Money / Address.
        var apiModel = new CSharpApiModelBuilder(ctx.Config).Build(root, "shop");
        Assert.DoesNotContain(apiModel.Units, u => u.Kind == "value" && (u.Node == "Money" || u.Node == "Address"));
        Assert.Contains(apiModel.Units, u => u.Kind == "value" && u.Node == "LineItem");
        Assert.Contains(apiModel.Units, u => u.Kind == "value" && u.Node == "DiscountedMoney");
        Proven();
    }

    // -------------------------------------------------------------------------
    // (c) Missing namespace config throws InvalidOperationException naming VO + package
    // -------------------------------------------------------------------------

    [Fact]
    public void Missing_namespace_config_throws_naming_value_object_and_declaring_package()
    {
        var root = LoadFixture();

        // Neither PackageNamespaces, TypeOverrides, Convention.ProvidedEnumPrepend, nor ProvidedEnumNamespace set.
        var unconfigured = new GenConfig
        {
            OutDir = "/tmp",
            Namespace = GeneratedNamespace,
            // Even with PackageNamespacesFromMetadata = true, @provided VOs MUST NOT fall back to DefaultConvention!
            PackageNamespacesFromMetadata = true,
        };

        var exMoney = Assert.Throws<InvalidOperationException>(() =>
            new EntityGenerator().Generate(Ctx(root, unconfigured)).ToList());
        Assert.Contains("Money", exMoney.Message);
        Assert.Contains("acme::common", exMoney.Message);

        // Map acme::common ONLY -> now acme::geo::Address must fail naming both Address and acme::geo.
        var onlyCommon = unconfigured with
        {
            PackageNamespaces = new Dictionary<string, string> { ["acme::common"] = ExternalCommonNamespace },
        };
        var exAddress = Assert.Throws<InvalidOperationException>(() =>
            new EntityGenerator().Generate(Ctx(root, onlyCommon)).ToList());
        Assert.Contains("Address", exAddress.Message);
        Assert.Contains("acme::geo", exAddress.Message);

        // DbContextGenerator, RoutesGenerator, RenderHelperGenerator, OutputParserGenerator all enforce it too.
        var exDb = Assert.Throws<InvalidOperationException>(() =>
            new DbContextGenerator().Generate(Ctx(root, unconfigured)).ToList());
        Assert.Contains("acme::common", exDb.Message);

        var exRoutes = Assert.Throws<InvalidOperationException>(() =>
            new RoutesGenerator().Generate(Ctx(root, unconfigured)).ToList());
        Assert.Contains("acme::common", exRoutes.Message);

        var exRender = Assert.Throws<InvalidOperationException>(() =>
            new RenderHelperGenerator(Path.Combine(FixtureRoot(), "prompts")).Generate(Ctx(root, unconfigured)).ToList());
        Assert.Contains("Money", exRender.Message);
        Assert.Contains("acme::common", exRender.Message);

        var exParser = Assert.Throws<InvalidOperationException>(() =>
            new OutputParserGenerator().Generate(Ctx(root, unconfigured)).ToList());
        Assert.Contains("Money", exParser.Message);
        Assert.Contains("acme::common", exParser.Message);
        Proven();
    }

    [Fact]
    public void Resolution_order_matches_provided_enums_TypeOverrides_PackageNamespaces_ProvidedEnumPrepend_Fallback()
    {
        var root = LoadFixture();
        var money = root.Objects().Single(o => o.ResolutionKey() == "acme::common::Money");
        var address = root.Objects().Single(o => o.ResolutionKey() == "acme::geo::Address");

        // 1. Legacy single-string ProvidedEnumNamespace fallback
        var fallbackCfg = new GenConfig { OutDir = "/tmp", Namespace = GeneratedNamespace, ProvidedEnumNamespace = "Acme.Legacy" };
        Assert.Equal("Acme.Legacy", ValueObjectNames.Namespace(money, fallbackCfg));
        Assert.Equal("Acme.Legacy", ValueObjectNames.Namespace(address, fallbackCfg));

        // 2. Convention.ProvidedEnumPrepend beats fallback
        var convCfg = fallbackCfg with
        {
            Convention = new PackageBindingConvention
            {
                Strip = "acme::",
                Prepend = "Acme.Entities",
                ProvidedEnumPrepend = "Acme.Shared",
            },
        };
        Assert.Equal("Acme.Shared.Common", ValueObjectNames.Namespace(money, convCfg));
        Assert.Equal("Acme.Shared.Geo", ValueObjectNames.Namespace(address, convCfg));

        // 3. PackageNamespaces beats Convention.ProvidedEnumPrepend
        var pkgCfg = convCfg with
        {
            PackageNamespaces = new Dictionary<string, string> { ["acme::common"] = "Acme.PkgCommon" },
        };
        Assert.Equal("Acme.PkgCommon", ValueObjectNames.Namespace(money, pkgCfg));
        Assert.Equal("Acme.Shared.Geo", ValueObjectNames.Namespace(address, pkgCfg));

        // 4. TypeOverrides beats PackageNamespaces
        var typeCfg = pkgCfg with
        {
            TypeOverrides = new Dictionary<string, string> { ["acme::common::Money"] = "Acme.ExactMoney" },
        };
        Assert.Equal("Acme.ExactMoney", ValueObjectNames.Namespace(money, typeCfg));
        Proven();
    }

    // -------------------------------------------------------------------------
    // (d) Real Roslyn compile (external assembly with NO DataAnnotations!) +
    //     runtime execution of validation, render helper, and output parser
    // -------------------------------------------------------------------------

    private const string HandWrittenExternalClasses = """
        #nullable enable
        namespace Acme.External.Common
        {
            // Deliberately ZERO DataAnnotations and ZERO [JsonPropertyName] attributes!
            public class Money
            {
                public long Amount { get; set; }
                public string Currency { get; set; } = "";
            }
        }

        namespace Acme.External.Geo
        {
            // Deliberately ZERO DataAnnotations and ZERO [JsonPropertyName] attributes!
            public class Address
            {
                public string Street { get; set; } = "";
                public string City { get; set; } = "";
            }
        }
        """;

    private static (AssemblyLoadContext Context, Assembly ExternalAsm, Assembly GeneratedAsm) CompileExternalAndGenerated(bool packageLayout)
    {
        var baseRefs = DbContextCompileTests.BuildReferences();

        // Step 1: Compile the hand-written Money and Address into a SEPARATE assembly so
        // ValueObjectValidator's same-assembly guard skips them — proving model-driven
        // validation carries the full guarantee across assembly boundaries!
        var externalName = "provided_vo_external_" + Guid.NewGuid().ToString("N");
        var externalComp = CSharpCompilation.Create(
            externalName,
            [CSharpSyntaxTree.ParseText(HandWrittenExternalClasses, new CSharpParseOptions(LanguageVersion.CSharp12), path: "ExternalTypes.cs")],
            baseRefs,
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));

        using var extPe = new MemoryStream();
        var extEmit = externalComp.Emit(extPe);
        Assert.True(extEmit.Success, string.Join("\n", extEmit.Diagnostics.Where(d => d.Severity == DiagnosticSeverity.Error)));
        var extBytes = extPe.ToArray();
        var externalRef = MetadataReference.CreateFromImage(extBytes);

        // Step 2: Generate ALL C# code (entities, DbContext, routes, filter allowlists, names,
        // contracts, render helper, output prompt, output parser) and compile against the
        // external assembly + EF Core + ASP.NET Core + MetaObjects.AspNetCore!
        var root = LoadFixture();
        var ctx = Ctx(root, ConfiguredConfig(packageLayout));
        var promptsDir = Path.Combine(FixtureRoot(), "prompts");

        var generators = new IGenerator[]
        {
            new EntityGenerator(),
            new DbContextGenerator(),
            new RoutesGenerator(),
            new FilterAllowlistGenerator(),
            new NamesGenerator(),
            new ContractTypesGenerator(),
            new RenderHelperGenerator(promptsDir),
            new OutputPromptGenerator(),
            new OutputParserGenerator(),
        };
        var files = generators.SelectMany(g => g.Generate(ctx)).ToList();
        Assert.NotEmpty(files);
        Assert.DoesNotContain(files, f => Leaf(f.Path) == "Money.g.cs");
        Assert.DoesNotContain(files, f => Leaf(f.Path) == "Address.g.cs");

        var allRefs = new List<MetadataReference>(baseRefs)
        {
            externalRef,
            MetadataReference.CreateFromFile(typeof(ValidationIssues).Assembly.Location),
            MetadataReference.CreateFromFile(typeof(Renderer).Assembly.Location),
            MetadataReference.CreateFromFile(typeof(MetaObject).Assembly.Location),
            MetadataReference.CreateFromFile(typeof(ValueObjectNames).Assembly.Location),
        };

        var trees = files
            .Select(f => CSharpSyntaxTree.ParseText(f.Content, new CSharpParseOptions(LanguageVersion.CSharp12), path: f.Path))
            .ToList();

        var genComp = CSharpCompilation.Create(
            "provided_vo_generated_" + Guid.NewGuid().ToString("N"),
            trees,
            allRefs,
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));

        var errors = genComp.GetDiagnostics()
            .Where(d => d.Severity == DiagnosticSeverity.Error)
            .Select(d =>
            {
                var span = d.Location.GetLineSpan();
                return $"{span.Path}:{span.StartLinePosition.Line + 1} {d.Id}: {d.GetMessage()}";
            })
            .ToList();
        Assert.True(errors.Count == 0, "Generated C# failed to compile:\n" + string.Join("\n", errors));

        using var genPe = new MemoryStream();
        var genEmit = genComp.Emit(genPe);
        Assert.True(genEmit.Success, string.Join("\n", genEmit.Diagnostics.Where(d => d.Severity == DiagnosticSeverity.Error)));

        // Load both assemblies into ONE shared collectible AssemblyLoadContext so generatedAsm
        // resolves references to externalAsm while still remaining two distinct Assembly instances.
        var alc = new AssemblyLoadContext("provided_vo_test_" + Guid.NewGuid().ToString("N"), isCollectible: true);
        var externalAsm = alc.LoadFromStream(new MemoryStream(extBytes));
        var generatedAsm = alc.LoadFromStream(new MemoryStream(genPe.ToArray()));
        Assert.NotEqual(externalAsm, generatedAsm);

        return (alc, externalAsm, generatedAsm);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Generated_code_compiles_with_external_assembly_and_runtime_validation_executes(bool packageLayout)
    {
        var (alc, externalAsm, generatedAsm) = CompileExternalAndGenerated(packageLayout);
        try
        {

        var moneyType = externalAsm.GetType($"{ExternalCommonNamespace}.Money")!;
        var addressType = externalAsm.GetType($"{ExternalGeoNamespace}.Address")!;
        var routesNs = packageLayout ? "Acme.Shop" : GeneratedNamespace;
        var orderRoutes = generatedAsm.GetType($"{routesNs}.OrderRoutes")!;
        var shipmentRoutes = generatedAsm.GetType($"{routesNs}.ShipmentRoutes")!;
        var lineItemType = generatedAsm.GetType($"{routesNs}.LineItem")!;

        Assert.NotNull(moneyType);
        Assert.NotNull(addressType);
        Assert.NotNull(orderRoutes);
        Assert.NotNull(shipmentRoutes);
        Assert.NotNull(lineItemType);

        var validateMoney = orderRoutes.GetMethod("ValidateProvidedMoney", BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public)!;
        var validateLineItem = orderRoutes.GetMethod("ValidateProvidedLineItem", BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public)!;
        var validateAddress = shipmentRoutes.GetMethod("ValidateProvidedAddress", BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public)!;
        Assert.NotNull(validateMoney);
        Assert.NotNull(validateLineItem);
        Assert.NotNull(validateAddress);

        object MakeMoney(long amount, string? currency)
        {
            var m = Activator.CreateInstance(moneyType)!;
            moneyType.GetProperty("Amount")!.SetValue(m, amount);
            moneyType.GetProperty("Currency")!.SetValue(m, currency);
            return m;
        }

        object MakeAddress(string? street, string? city)
        {
            var a = Activator.CreateInstance(addressType)!;
            addressType.GetProperty("Street")!.SetValue(a, street);
            addressType.GetProperty("City")!.SetValue(a, city);
            return a;
        }

        // 1. Invalid Money (Amount = -1 < 0, Currency = "US" len 2 < 3) -> 2 validation issues.
        var badMoneyIssues = new ValidationIssues();
        validateMoney.Invoke(null, [MakeMoney(-1, "US"), badMoneyIssues, null, new object[] { "total" }]);
        Assert.Equal(2, badMoneyIssues.Count);
        Assert.Contains(badMoneyIssues.Issues, i =>
            (string)i["code"]! == "too_small" && ((List<object>)i["path"]!).SequenceEqual(["total", "amount"]));
        Assert.Contains(badMoneyIssues.Issues, i =>
            (string)i["code"]! == "too_small" && ((List<object>)i["path"]!).SequenceEqual(["total", "currency"]));

        // 2. Invalid Money with currency too long ("USDD" len 4 > 3) -> too_big.
        var tooLongCurrencyIssues = new ValidationIssues();
        validateMoney.Invoke(null, [MakeMoney(50, "USDD"), tooLongCurrencyIssues, null, new object[] { "total" }]);
        var tooLongIssue = Assert.Single(tooLongCurrencyIssues.Issues);
        Assert.Equal("too_big", tooLongIssue["code"]);
        Assert.Equal(new object[] { "total", "currency" }, (List<object>)tooLongIssue["path"]!);

        // 3. Invalid Money with null required currency -> invalid_type.
        var nullCurrencyIssues = new ValidationIssues();
        validateMoney.Invoke(null, [MakeMoney(50, null), nullCurrencyIssues, null, new object[] { "total" }]);
        var nullIssue = Assert.Single(nullCurrencyIssues.Issues);
        Assert.Equal("invalid_type", nullIssue["code"]);
        Assert.Equal(new object[] { "total", "currency" }, (List<object>)nullIssue["path"]!);

        // 4. Valid Money (Amount = 100, Currency = "USD") -> 0 issues!
        var goodMoneyIssues = new ValidationIssues();
        validateMoney.Invoke(null, [MakeMoney(100, "USD"), goodMoneyIssues, null, new object[] { "total" }]);
        Assert.False(goodMoneyIssues.Any);

        // 5. Generated LineItem nesting @provided Money -> validates LineItem.Price at ["items", 0, "price", ...].
        var badLineItem = Activator.CreateInstance(lineItemType)!;
        lineItemType.GetProperty("Sku")!.SetValue(badLineItem, "SKU-1");
        lineItemType.GetProperty("Price")!.SetValue(badLineItem, MakeMoney(-5, "U"));
        var nestedIssues = new ValidationIssues();
        // Prove ValueObjectValidator alone skips external Money (cross-assembly, no DataAnnotations):
        ValueObjectValidator.Collect(badLineItem, nestedIssues, null, "items", 0);
        Assert.False(nestedIssues.Any);
        // Now our generated ValidateProvidedLineItem catches the nested Money violations!
        validateLineItem.Invoke(null, [badLineItem, nestedIssues, null, new object[] { "items", 0 }]);
        Assert.Equal(2, nestedIssues.Count);
        Assert.Contains(nestedIssues.Issues, i =>
            (string)i["code"]! == "too_small" && ((List<object>)i["path"]!).SequenceEqual(["items", 0, "price", "amount"]));
        Assert.Contains(nestedIssues.Issues, i =>
            (string)i["code"]! == "too_small" && ((List<object>)i["path"]!).SequenceEqual(["items", 0, "price", "currency"]));

        // 6. Address: Pin 1 required non-empty string + maxLength.
        var badAddressIssues = new ValidationIssues();
        validateAddress.Invoke(null, [MakeAddress("", new string('x', 81)), badAddressIssues, null, new object[] { "destination" }]);
        Assert.Equal(2, badAddressIssues.Count);
        Assert.Contains(badAddressIssues.Issues, i =>
            (string)i["code"]! == "too_small" && ((List<object>)i["path"]!).SequenceEqual(["destination", "street"]));
        Assert.Contains(badAddressIssues.Issues, i =>
            (string)i["code"]! == "too_big" && ((List<object>)i["path"]!).SequenceEqual(["destination", "city"]));

        var goodAddressIssues = new ValidationIssues();
        validateAddress.Invoke(null, [MakeAddress("123 Main St", "Boston"), goodAddressIssues, null, new object[] { "destination" }]);
        Assert.False(goodAddressIssues.Any);

        // 7. Prompt RenderHelper + OutputParser work at runtime against the external Money class!
        var renderHelper = generatedAsm.GetType($"{GeneratedNamespace}.SummarizeOrderRenderHelper")!;
        var renderMethod = renderHelper.GetMethod("Render", BindingFlags.Static | BindingFlags.Public)!;
        var provider = new FilesystemProvider(Path.Combine(FixtureRoot(), "prompts"));
        var rendered = (string)renderMethod.Invoke(null, [MakeMoney(250, "EUR"), provider])!;
        Assert.Equal("Amount: 250 EUR", rendered.TrimEnd('\r', '\n'));

        var parserType = generatedAsm.GetType($"{GeneratedNamespace}.SummarizeOrderParser")!;
        var parseMethod = parserType.GetMethod("Parse", BindingFlags.Static | BindingFlags.Public)!;
        var parsed = parseMethod.Invoke(null, ["""{"amount": 420, "currency": "JPY"}"""])!;
        Assert.Equal(moneyType, parsed.GetType());
        Assert.Equal(420L, moneyType.GetProperty("Amount")!.GetValue(parsed));
        Assert.Equal("JPY", moneyType.GetProperty("Currency")!.GetValue(parsed));

        var tryParseMethod = parserType.GetMethod("TryParse", BindingFlags.Static | BindingFlags.Public)!;
        var tryArgs = new object?[] { """{"amount": 420}""", null, null };
        Assert.False((bool)tryParseMethod.Invoke(null, tryArgs)!);
        }
        finally
        {
            alc.Unload();
        }
        Proven();
    }

    // -------------------------------------------------------------------------
    // Shared bad values: provided-value-object-rules/cases.json
    // -------------------------------------------------------------------------

    [Fact]
    public void Shared_bad_values_are_refused()
    {
        const string hand = """
            #nullable enable
            namespace Acme.External.Rules
            {
                public class Ticket
                {
                    public string Code { get; set; } = "";
                    public string Status { get; set; } = "";
                    public int Weight { get; set; }
                    public System.Collections.Generic.List<Ticket>? Replies { get; set; }
                }
            }
            """;
        var fixture = Path.Combine(FixtureRoot(), "..", "provided-value-object-rules");
        var load = MetaDataLoader.FromDirectory(Path.Combine(fixture, "input"));
        Assert.Empty(load.Errors);
        var ctx = Ctx(load.Root, new GenConfig
        {
            OutDir = "/tmp",
            Namespace = GeneratedNamespace,
            IncludeNames = true,
            PackageNamespaces = new Dictionary<string, string> { ["acme::rules"] = "Acme.External.Rules" },
        });
        var sources = new IGenerator[]
            {
                new EntityGenerator(), new DbContextGenerator(), new RoutesGenerator(),
                new FilterAllowlistGenerator(), new NamesGenerator(),
            }
            .SelectMany(g => g.Generate(ctx))
            .Select(f => f.Content)
            .Append(hand);
        var compilation = CSharpCompilation.Create(
            "provided_rules_" + Guid.NewGuid().ToString("N"),
            sources.Select(c => CSharpSyntaxTree.ParseText(c, new CSharpParseOptions(LanguageVersion.CSharp12))),
            new List<MetadataReference>(DbContextCompileTests.BuildReferences())
            {
                MetadataReference.CreateFromFile(typeof(ValidationIssues).Assembly.Location),
                MetadataReference.CreateFromFile(typeof(Renderer).Assembly.Location),
                MetadataReference.CreateFromFile(typeof(MetaObject).Assembly.Location),
                MetadataReference.CreateFromFile(typeof(ValueObjectNames).Assembly.Location),
            },
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        using var pe = new MemoryStream();
        var emitted = compilation.Emit(pe);
        Assert.True(emitted.Success, string.Join("\n", emitted.Diagnostics.Where(d => d.Severity == DiagnosticSeverity.Error)));
        pe.Position = 0;
        var asm = new AssemblyLoadContext(null, isCollectible: true).LoadFromStream(pe);
        var ticket = asm.GetType("Acme.External.Rules.Ticket")!;
        var validate = asm.GetType($"{GeneratedNamespace}.DeskRoutes")!
            .GetMethod("ValidateProvidedTicket", BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public)!;

        bool Accepts(JsonElement value)
        {
            var issues = new ValidationIssues();
            validate.Invoke(null, [value.Deserialize(ticket, new JsonSerializerOptions(JsonSerializerDefaults.Web)), issues, null, new object[] { "ticket" }]);
            return !issues.Any;
        }

        using var cases = JsonDocument.Parse(File.ReadAllText(Path.Combine(fixture, "cases.json")));
        Assert.True(Accepts(cases.RootElement.GetProperty("valid")));
        foreach (var bad in cases.RootElement.GetProperty("invalid").EnumerateObject())
            Assert.False(Accepts(bad.Value), bad.Name);
        Proof.Case("codegen-conformance/provided-value-object-rules");
    }

    // -------------------------------------------------------------------------
    // Stored rows: a document written before the class was marked @provided reads back
    // -------------------------------------------------------------------------

    [Fact]
    public void Row_written_before_marking_provided_reads_back_into_the_provided_class()
    {
        const string hand = """
            #nullable enable
            namespace Acme.External
            {
                public class Spot { public string Street_name { get; set; } = ""; }
                public class Profile
                {
                    public string First_name { get; set; } = "";
                    public Spot Home_spot { get; set; } = new();
                    public System.Collections.Generic.List<string> Nick_names { get; set; } = new();
                }
            }
            """;
        static string Model(string mark) => $$$"""
            { "metadata.root": { "package": "acme::shop", "children": [
              { "object.value": { "name": "Spot", {{{mark}}} "children": [
                { "field.string": { "name": "street_name", "@required": true } }
              ]}},
              { "object.value": { "name": "Profile", {{{mark}}} "children": [
                { "field.string": { "name": "first_name", "@required": true } },
                { "field.object": { "name": "home_spot", "@objectRef": "Spot", "@required": true } },
                { "field.string": { "name": "nick_names", "isArray": true, "@required": true } }
              ]}},
              { "object.entity": { "name": "Person", "children": [
                { "source.rdb": { "@table": "people" } },
                { "field.long": { "name": "id", "@required": true } },
                { "field.object": { "name": "profile", "@objectRef": "Profile", "@storage": "jsonb", "@required": true } },
                { "field.map": { "name": "spots", "@objectRef": "Spot", "@required": true } },
                { "identity.primary": { "name": "pk", "@fields": ["id"] } }
              ]}}
            ]}}
            """;

        Assembly Build(AssemblyLoadContext alc, string mark)
        {
            var load = new MetaDataLoader().Load([new InMemoryStringSource(Model(mark), id: "shop.json")]);
            Assert.Empty(load.Errors);
            var ctx = Ctx(load.Root, new GenConfig
            {
                OutDir = "/tmp",
                Namespace = GeneratedNamespace,
                PackageNamespaces = new Dictionary<string, string> { ["acme::shop"] = "Acme.External" },
            });
            var sources = new EntityGenerator().Generate(ctx).Concat(new DbContextGenerator().Generate(ctx))
                .Select(f => f.Content)
                .ToList();
            if (mark.Length > 0) sources.Add(hand);
            var compilation = CSharpCompilation.Create(
                "provided_rows_" + Guid.NewGuid().ToString("N"),
                sources.Select(c => CSharpSyntaxTree.ParseText(c, new CSharpParseOptions(LanguageVersion.CSharp12))),
                DbContextCompileTests.BuildReferences(),
                new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
            using var pe = new MemoryStream();
            var emitted = compilation.Emit(pe);
            Assert.True(emitted.Success, string.Join("\n", emitted.Diagnostics.Where(d => d.Severity == DiagnosticSeverity.Error)));
            pe.Position = 0;
            return alc.LoadFromStream(pe);
        }

        static DbContext Open(Assembly asm, SqliteConnection connection)
        {
            var type = asm.GetType($"{GeneratedNamespace}.AppDbContext")!;
            var builder = (DbContextOptionsBuilder)Activator.CreateInstance(typeof(DbContextOptionsBuilder<>).MakeGenericType(type))!;
            builder.UseSqlite(connection);
            return (DbContext)Activator.CreateInstance(type, builder.Options)!;
        }

        using var connection = new SqliteConnection("Data Source=:memory:");
        connection.Open();

        var generated = Build(new AssemblyLoadContext(null, isCollectible: true), mark: "");
        using (var before = Open(generated, connection))
        {
            before.Database.EnsureCreated();
            var personType = generated.GetType("Acme.External.Person")!;
            var person = JsonSerializer.Deserialize(
                """
                { "id": 1,
                  "profile": { "first_name": "Ada", "home_spot": { "street_name": "Main" }, "nick_names": ["a", "b"] },
                  "spots": { "work": { "street_name": "High" } } }
                """,
                personType, new JsonSerializerOptions(JsonSerializerDefaults.Web))!;
            before.Add(person);
            before.SaveChanges();
        }

        var provided = Build(new AssemblyLoadContext(null, isCollectible: true), mark: "\"@provided\": true,");
        using var after = Open(provided, connection);
        var type = provided.GetType("Acme.External.Person")!;
        var row = after.Find(type, 1L)!;

        Assert.Equal(
            """{"First_name":"Ada","Home_spot":{"Street_name":"Main"},"Nick_names":["a","b"]}""",
            JsonSerializer.Serialize(type.GetProperty("Profile")!.GetValue(row)));
        Assert.Equal(
            """{"work":{"Street_name":"High"}}""",
            JsonSerializer.Serialize(type.GetProperty("Spots")!.GetValue(row)));
    }

    [Fact]
    public void Generated_nested_value_objects_in_ToJson_roundtrip_on_sqlite_without_provided()
    {
        const string model = """
            { "metadata.root": { "package": "acme::shop", "children": [
              { "object.value": { "name": "GeoPoint", "children": [
                { "field.string": { "name": "zone_code", "@required": true } }
              ]}},
              { "object.value": { "name": "Stop", "children": [
                { "field.string": { "name": "label", "@required": true } },
                { "field.enum": { "name": "status", "@values": ["OPEN", "CLOSED"], "@required": true } },
                { "field.decimal": { "name": "price", "@precision": 10, "@scale": 2, "@required": true } },
                { "field.duration": { "name": "wait", "@required": true } },
                { "field.object": { "name": "geo", "@objectRef": "GeoPoint", "@required": true } }
              ]}},
              { "object.value": { "name": "RouteDoc", "children": [
                { "field.object": { "name": "origin", "@objectRef": "Stop", "@required": true } },
                { "field.object": { "name": "waypoints", "@objectRef": "Stop", "isArray": true, "@required": true } }
              ]}},
              { "object.entity": { "name": "Delivery", "children": [
                { "source.rdb": { "@table": "deliveries" } },
                { "field.long": { "name": "id", "@required": true } },
                { "field.object": { "name": "route", "@objectRef": "RouteDoc", "@storage": "jsonb", "@required": true } },
                { "identity.primary": { "name": "pk", "@fields": ["id"] } }
              ]}}
            ]}}
            """;

        var load = new MetaDataLoader().Load([new InMemoryStringSource(model, id: "nested.json")]);
        Assert.Empty(load.Errors);
        var ctx = Ctx(load.Root, new GenConfig { OutDir = "/tmp", Namespace = GeneratedNamespace });
        var sources = new EntityGenerator().Generate(ctx).Concat(new DbContextGenerator().Generate(ctx))
            .Select(f => f.Content)
            .ToList();

        var compilation = CSharpCompilation.Create(
            "nested_tojson_" + Guid.NewGuid().ToString("N"),
            sources.Select(c => CSharpSyntaxTree.ParseText(c, new CSharpParseOptions(LanguageVersion.CSharp12))),
            DbContextCompileTests.BuildReferences(),
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        using var pe = new MemoryStream();
        var emitted = compilation.Emit(pe);
        Assert.True(emitted.Success, string.Join("\n", emitted.Diagnostics.Where(d => d.Severity == DiagnosticSeverity.Error)));
        pe.Position = 0;

        var alc = new AssemblyLoadContext(null, isCollectible: true);
        var asm = alc.LoadFromStream(pe);
        var dbType = asm.GetType($"{GeneratedNamespace}.AppDbContext")!;
        var deliveryType = asm.GetType($"{GeneratedNamespace}.Delivery")!;

        using var connection = new SqliteConnection("Data Source=:memory:");
        connection.Open();

        DbContext Open()
        {
            var builder = (DbContextOptionsBuilder)Activator.CreateInstance(typeof(DbContextOptionsBuilder<>).MakeGenericType(dbType))!;
            builder.UseSqlite(connection);
            return (DbContext)Activator.CreateInstance(dbType, builder.Options)!;
        }

        using (var writeCtx = Open())
        {
            writeCtx.Database.EnsureCreated();
            var delivery = JsonSerializer.Deserialize(
                """
                { "id": 1,
                  "route": {
                    "origin": { "label": "Hub", "status": "CLOSED", "price": "12.5", "wait": "01:30:00", "geo": { "zone_code": "Z1" } },
                    "waypoints": [
                      { "label": "DropA", "status": "OPEN", "price": "1", "wait": "00:00:05", "geo": { "zone_code": "Z2" } },
                      { "label": "DropB", "status": "CLOSED", "price": "0.25", "wait": "1.00:00:00", "geo": { "zone_code": "Z3" } }
                    ]
                  }
                }
                """,
                deliveryType, new JsonSerializerOptions(JsonSerializerDefaults.Web)
                {
                    Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() },
                })!;
            writeCtx.Add(delivery);
            writeCtx.SaveChanges();
        }

        using var raw = connection.CreateCommand();
        raw.CommandText = "SELECT route FROM deliveries";
        var stored = (string)raw.ExecuteScalar()!;
        Assert.Contains("\"CLOSED\"", stored);
        Assert.Contains("\"12.5\"", stored);
        Assert.Contains("\"PT1H30M\"", stored);

        using var readCtx = Open();
        var row = readCtx.Find(deliveryType, 1L)!;
        var routeJson = JsonSerializer.Serialize(deliveryType.GetProperty("Route")!.GetValue(row), new JsonSerializerOptions
        {
            Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() },
        });
        Assert.Equal(
            """{"origin":{"label":"Hub","status":"CLOSED","price":12.5,"wait":"01:30:00","geo":{"zone_code":"Z1"}},"waypoints":[{"label":"DropA","status":"OPEN","price":1,"wait":"00:00:05","geo":{"zone_code":"Z2"}},{"label":"DropB","status":"CLOSED","price":0.25,"wait":"1.00:00:00","geo":{"zone_code":"Z3"}}]}""",
            routeJson);
    }

    [Fact]
    public void DbContext_handles_direct_and_indirect_cyclic_value_objects_without_infinite_recursion()
    {
        const string model = """
            { "metadata.root": { "package": "acme::shop", "children": [
              { "object.value": { "name": "SelfNode", "children": [
                { "field.string": { "name": "title", "@required": true } },
                { "field.object": { "name": "children", "@objectRef": "SelfNode", "isArray": true } }
              ]}},
              { "object.value": { "name": "NodeA", "children": [
                { "field.object": { "name": "b", "@objectRef": "NodeB" } }
              ]}},
              { "object.value": { "name": "NodeB", "children": [
                { "field.object": { "name": "a", "@objectRef": "NodeA" } }
              ]}},
              { "object.entity": { "name": "TreeDoc", "children": [
                { "source.rdb": { "@table": "tree_docs" } },
                { "field.long": { "name": "id", "@required": true } },
                { "field.object": { "name": "root", "@objectRef": "SelfNode", "@storage": "jsonb" } },
                { "field.object": { "name": "cycle", "@objectRef": "NodeA", "@storage": "jsonb" } },
                { "identity.primary": { "name": "pk", "@fields": ["id"] } }
              ]}}
            ]}}
            """;

        var load = new MetaDataLoader().Load([new InMemoryStringSource(model, id: "cycle.json")]);
        Assert.Empty(load.Errors);
        var ctx = Ctx(load.Root, new GenConfig { OutDir = "/tmp", Namespace = GeneratedNamespace });
        var dbCtx = Assert.Single(new DbContextGenerator().Generate(ctx)).Content;
        Assert.Contains("OwnsOne(x => x.Root, b => b.ToJson(\"root\"));", dbCtx);
        Assert.Contains("b.OwnsOne(p => p.B);", dbCtx);
    }

    // -------------------------------------------------------------------------
    // ServiceGenerator + ServiceRoutesGenerator with @provided VO input
    // -------------------------------------------------------------------------

    [Fact]
    public void Service_and_service_routes_handle_provided_value_object_input_with_validation()
    {
        const string commonModel = """
        { "metadata.root": { "package": "acme::common", "children": [
          { "object.value": { "name": "Money", "@provided": true, "children": [
            { "field.long": { "name": "amount", "@required": true, "children": [
              { "validator.numeric": { "name": "nonNegative", "@min": 0 } }
            ]}},
            { "field.string": { "name": "currency", "@required": true, "@maxLength": 3, "children": [
              { "validator.length": { "name": "iso", "@min": 3, "@max": 3 } }
            ]}}
          ]}}
        ]}}
        """;
        const string shopModel = """
        { "metadata.root": { "package": "acme::shop", "children": [
          { "object.entity": { "name": "Order", "children": [
            { "source.rdb": { "@table": "orders" } },
            { "field.long": { "name": "id", "@required": true } },
            { "identity.primary": { "name": "pk", "@fields": ["id"] } }
          ]}},
          { "api.operational": { "name": "Shop", "children": [
            { "operation.command": { "name": "charge", "@objectRef": "Order", "@inputRef": "acme::common::Money", "@public": true } }
          ]}}
        ]}}
        """;

        var load = new MetaDataLoader().Load([
            new InMemoryStringSource(commonModel, id: "common.json"),
            new InMemoryStringSource(shopModel, id: "shop.json"),
        ]);
        Assert.Empty(load.Errors);

        var ctx = new GenContext
        {
            Entities = load.Root.Objects(),
            Root = load.Root,
            Config = new GenConfig
            {
                OutDir = "/tmp",
                Namespace = GeneratedNamespace,
                PackageNamespaces = new Dictionary<string, string> { ["acme::common"] = ExternalCommonNamespace },
            },
        };

        var svcFile = Assert.Single(new ServiceGenerator().Generate(ctx)).Content;
        Assert.Contains($"global::{ExternalCommonNamespace}.Money input", svcFile);

        var svcRoutesFile = Assert.Single(new ServiceRoutesGenerator().Generate(ctx)).Content;
        Assert.Contains($"ServiceInput.Bind<global::{ExternalCommonNamespace}.Money>", svcRoutesFile);
        Assert.Contains("ValidateProvidedMoney(input, __providedIssues", svcRoutesFile);
        Assert.Contains($"internal static void ValidateProvidedMoney(global::{ExternalCommonNamespace}.Money? value", svcRoutesFile);
        Assert.Contains("value.Amount < 0L", svcRoutesFile);
        Assert.Contains("value.Currency.Length < 3", svcRoutesFile);
    }

    [Fact]
    public void ProvidedJsonNames_lists_only_provided_value_objects_reached_by_emitted_code()
    {
        const string unusedOnlyModel = """
            { "metadata.root": { "package": "acme::shop", "children": [
              { "object.value": { "name": "UnusedTag", "@provided": true, "children": [
                { "field.string": { "name": "tag_code", "@required": true } }
              ]}},
              { "object.entity": { "name": "PlainOrder", "children": [
                { "source.rdb": { "@table": "plain_orders" } },
                { "field.long": { "name": "id", "@required": true } },
                { "identity.primary": { "name": "pk", "@fields": ["id"] } }
              ]}}
            ]}}
            """;

        var unusedLoad = new MetaDataLoader().Load([new InMemoryStringSource(unusedOnlyModel, id: "unused.json")]);
        Assert.Empty(unusedLoad.Errors);
        Assert.False(ProvidedJsonNames.Needed(unusedLoad.Root));
        var unusedCtx = Ctx(unusedLoad.Root, new GenConfig { OutDir = "/tmp", Namespace = GeneratedNamespace });
        var unusedEntityFiles = new EntityGenerator().Generate(unusedCtx).ToList();
        Assert.DoesNotContain(unusedEntityFiles, f => Leaf(f.Path) == "ProvidedJsonNames.g.cs");
        var unusedDb = Assert.Single(new DbContextGenerator().Generate(unusedCtx)).Content;
        Assert.DoesNotContain("ProvidedJsonNames", unusedDb);

        const string mixedModel = """
            { "metadata.root": { "package": "acme::shop", "children": [
              { "object.value": { "name": "NestedNote", "@provided": true, "children": [
                { "field.string": { "name": "note_text", "@required": true } }
              ]}},
              { "object.value": { "name": "UsedMoney", "@provided": true, "children": [
                { "field.long": { "name": "minor_units", "@required": true } },
                { "field.object": { "name": "note", "@objectRef": "NestedNote" } }
              ]}},
              { "object.value": { "name": "PromptReply", "@provided": true, "children": [
                { "field.string": { "name": "reply_code", "@required": true } }
              ]}},
              { "object.value": { "name": "OpArg", "@provided": true, "children": [
                { "field.string": { "name": "arg_key", "@required": true } }
              ]}},
              { "object.entity": { "name": "Order", "children": [
                { "source.rdb": { "@table": "orders" } },
                { "field.long": { "name": "id", "@required": true } },
                { "field.object": { "name": "total", "@objectRef": "UsedMoney", "@storage": "jsonb", "@required": true } },
                { "identity.primary": { "name": "pk", "@fields": ["id"] } }
              ]}},
              { "template.prompt": { "name": "Classify", "@payloadRef": "PromptReply", "@responseRef": "PromptReply",
                "@textRef": "classify", "@format": "text" } },
              { "api.operational": { "name": "Shop", "children": [
                { "operation.command": { "name": "run", "@objectRef": "Order", "@inputRef": "OpArg", "@public": true } }
              ]}}
            ]}}
            """;
        const string unmappedUnusedPkg = """
            { "metadata.root": { "package": "acme::unused", "children": [
              { "object.value": { "name": "UnreferencedVo", "@provided": true, "children": [
                { "field.string": { "name": "label", "@required": true } }
              ]}}
            ]}}
            """;

        var mixedLoad = new MetaDataLoader().Load([
            new InMemoryStringSource(mixedModel, id: "mixed.json"),
            new InMemoryStringSource(unmappedUnusedPkg, id: "unmapped.json"),
        ]);
        Assert.Empty(mixedLoad.Errors);
        Assert.True(ProvidedJsonNames.Needed(mixedLoad.Root));

        var mixedCtx = Ctx(mixedLoad.Root, new GenConfig
        {
            OutDir = "/tmp",
            Namespace = GeneratedNamespace,
            PackageNamespaces = new Dictionary<string, string> { ["acme::shop"] = ExternalCommonNamespace },
        });
        var namesFile = ProvidedJsonNames.File(mixedCtx).Content;
        Assert.Contains($"typeof(global::{ExternalCommonNamespace}.UsedMoney)", namesFile);
        Assert.Contains($"typeof(global::{ExternalCommonNamespace}.NestedNote)", namesFile);
        Assert.Contains($"typeof(global::{ExternalCommonNamespace}.PromptReply)", namesFile);
        Assert.Contains($"typeof(global::{ExternalCommonNamespace}.OpArg)", namesFile);
        Assert.DoesNotContain("UnreferencedVo", namesFile);
    }
}
