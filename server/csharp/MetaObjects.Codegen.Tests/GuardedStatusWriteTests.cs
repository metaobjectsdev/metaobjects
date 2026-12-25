// The guarded status write the agent skills teach (agent-context/skills/metaobjects-runtime-ui),
// compiled against generated output, so the example cannot go stale unnoticed.

using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using MetaObjects.Codegen;
using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class GuardedStatusWriteTests
{
    private const string Model = """
    { "metadata.root": { "package": "acme", "children": [
      { "object.entity": { "name": "Order", "children": [
        { "source.rdb": { "@table": "orders" } },
        { "field.long": { "name": "id" } },
        { "field.enum": { "name": "status", "@values": ["PENDING", "PAID"], "@required": true } },
        { "identity.primary": { "@fields": "id" } }
      ]}}
    ]}}
    """;

    private const string Example = """
    using Microsoft.EntityFrameworkCore;
    using Acme.Generated;

    public static class Payments
    {
        public static async Task<bool> MarkPaid(AppDbContext db, long id)
        {
            var moved = await db.Orders
                .Where(o => o.Id == id && o.Status == Order.OrderStatus.PENDING)
                .ExecuteUpdateAsync(s => s.SetProperty(o => o.Status, Order.OrderStatus.PAID));
            return moved > 0;
        }
    }
    """;

    [Fact]
    public void The_taught_guarded_write_compiles_against_the_generated_context()
    {
        var r = new MetaDataLoader().Load([new InMemoryStringSource(Model, id: "guarded-write.json")]);
        Assert.Empty(r.Errors);
        var ctx = new GenContext
        {
            Entities = r.Root.Objects(), Root = r.Root,
            Config = new GenConfig { OutDir = "/tmp", Namespace = "Acme.Generated" },
        };
        const string implicitUsings =
            "global using System; global using System.Linq; global using System.Threading.Tasks;";
        var trees = new EntityGenerator().Generate(ctx).Concat(new DbContextGenerator().Generate(ctx))
            .Select(f => f.Content).Append(Example).Append(implicitUsings)
            .Select(c => CSharpSyntaxTree.ParseText(c, new CSharpParseOptions(LanguageVersion.CSharp12)));
        var errors = CSharpCompilation.Create("guarded_write_" + Guid.NewGuid().ToString("N"), trees,
                DbContextCompileTests.BuildReferences(), new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary))
            .GetDiagnostics().Where(d => d.Severity == DiagnosticSeverity.Error).Select(d => d.ToString()).ToList();
        Assert.Empty(errors);
    }
}
