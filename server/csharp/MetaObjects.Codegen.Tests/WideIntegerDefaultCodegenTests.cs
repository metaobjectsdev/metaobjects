using MetaObjects.Codegen;
using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class WideIntegerDefaultCodegenTests
{
    private const string YamlModel = """
    metadata:
      package: acme::limits
      children:
        - object.entity:
            name: Quota
            children:
              - source.rdb:
                  table: quotas
              - field.long:
                  name: id
              - field.double:
                  name: maxScore
                  default: 100000000000000000000
              - field.float:
                  name: softScore
                  default: 100000000000000000000
              - field.decimal:
                  name: maxAmount
                  precision: 24
                  scale: 2
                  default: 100000000000000000000
              - identity.primary:
                  name: pk
                  fields: ["id"]
                  generation: increment
    """;

    [Fact]
    public void Wide_integer_defaults_for_double_float_and_decimal_compile_and_initialize()
    {
        var loaded = new MetaDataLoader().Load([
            new InMemoryStringSource(YamlModel, id: "input.yaml", format: MetaDataFormat.Yaml),
        ]);
        Assert.Empty(loaded.Errors);

        var quota = loaded.Root.Objects().Single(o => o.Name == "Quota");
        var maxScoreField = quota.Fields().Single(f => f.Name == "maxScore");
        Assert.Equal(1e20d, Assert.IsType<double>(maxScoreField.DefaultValue()));

        var ctx = new GenContext
        {
            Entities = loaded.Root.Objects(),
            Root = loaded.Root,
            Config = new GenConfig { OutDir = "/tmp", Namespace = "Acme.Limits" },
        };

        var files = new EntityGenerator().Generate(ctx)
            .Concat(new DbContextGenerator().Generate(ctx))
            .ToList();

        var comp = CSharpCompilation.Create(
            "wide_int_defaults_" + Guid.NewGuid().ToString("N"),
            files.Select(f => CSharpSyntaxTree.ParseText(f.Content, new CSharpParseOptions(LanguageVersion.CSharp12))),
            DbContextCompileTests.BuildReferences(),
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        using var ms = new MemoryStream();
        var emit = comp.Emit(ms);
        Assert.True(emit.Success, string.Join("\n", emit.Diagnostics.Where(d => d.Severity == DiagnosticSeverity.Error)));

        var asm = System.Reflection.Assembly.Load(ms.ToArray());
        var quotaType = asm.GetType("Acme.Limits.Quota")!;
        var instance = Activator.CreateInstance(quotaType)!;
        Assert.Equal(1e20d, (double)quotaType.GetProperty("MaxScore")!.GetValue(instance)!);
        Assert.Equal(1e20f, (float)quotaType.GetProperty("SoftScore")!.GetValue(instance)!);
        Assert.Equal(100000000000000000000m, (decimal)quotaType.GetProperty("MaxAmount")!.GetValue(instance)!);
    }
}
