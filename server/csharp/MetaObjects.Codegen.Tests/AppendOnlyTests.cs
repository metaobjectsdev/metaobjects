// ADR-0074: @appendOnly on object.entity in C# codegen and model rules.
// Drives fixtures/codegen-noop/append-only/ (`without/` vs `with/`) plus TPH shared-table,
// inherited @appendOnly, and the append-only-cascade-delete model rule.

using MetaObjects.Codegen;
using MetaObjects.Codegen.Generators;
using MetaObjects.Core.Object;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public sealed class AppendOnlyTests
{
    private static string RepoRoot => Path.GetFullPath(
        Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", ".."));

    private static string FixtureDir => Path.Combine(RepoRoot, "fixtures", "codegen-noop", "append-only");

    private static Dictionary<string, string> RunAll(MetaRoot root)
    {
        var ctx = new GenContext
        {
            Entities = root.Objects(),
            Root = root,
            Config = new GenConfig { OutDir = "/unused", Namespace = "Acme.Ledger", IncludeNames = true },
        };
        IGenerator[] generators =
        [
            new EntityGenerator(),
            new DbContextGenerator(),
            new FilterAllowlistGenerator(),
            new RoutesGenerator(),
            new NamesGenerator(),
            new ApiDocsGenerator(),
            new SecurityTestsGenerator(),
        ];
        var files = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var g in generators)
            foreach (var f in g.Generate(ctx))
                files[f.Path] = f.Content;
        return files;
    }

    [Fact]
    public void Codegen_noop_fixture_keeps_Note_byte_identical_and_drops_Entry_update_and_delete()
    {
        var without = MetaDataLoader.FromDirectory(Path.Combine(FixtureDir, "without"), strict: true);
        var withWord = MetaDataLoader.FromDirectory(Path.Combine(FixtureDir, "with"), strict: true);
        Assert.Empty(without.Errors);
        Assert.Empty(withWord.Errors);

        var off = RunAll(without.Root);
        var on = RunAll(withWord.Root);

        // Every file for Note (without @appendOnly) is byte-identical.
        foreach (var kv in off.Where(kv => kv.Key.Contains("Note", StringComparison.Ordinal)))
            Assert.Equal(kv.Value, on[kv.Key]);

        // Entry keeps GET + POST, answers 405 on PATCH/PUT/DELETE, and emits no UpdateEntry or Remove.
        var entryRoutes = on["EntryRoutes.g.cs"];
        Assert.Contains("MapPost", entryRoutes, StringComparison.Ordinal);
        Assert.Contains("method_not_allowed", entryRoutes, StringComparison.Ordinal);
        Assert.Contains("statusCode: 405", entryRoutes, StringComparison.Ordinal);
        Assert.DoesNotContain("UpdateEntry", entryRoutes, StringComparison.Ordinal);
        Assert.DoesNotContain(".Remove(existing)", entryRoutes, StringComparison.Ordinal);
        Proof.Case("codegen-noop/append-only");
    }

    [Fact]
    public void Shared_table_tph_and_inherited_append_only_drop_updates_and_deletes()
    {
        const string model = """
            { "metadata.root": { "package": "acme", "children": [
              { "object.entity": { "name": "BaseEvent", "@discriminator": "kind", "children": [
                { "source.rdb": { "@table": "events" } },
                { "field.long": { "name": "id" } },
                { "field.enum": { "name": "kind", "@required": true, "@values": ["LOGIN", "LOGOUT"] } },
                { "identity.primary": { "name": "pk", "@fields": "id", "@generation": "increment" } }
              ]}},
              { "object.entity": { "name": "Login", "extends": "BaseEvent", "@discriminatorValue": "LOGIN", "@appendOnly": true, "children": [
                { "field.string": { "name": "actor", "@required": true } }
              ]}},
              { "object.entity": { "name": "Logout", "extends": "BaseEvent", "@discriminatorValue": "LOGOUT", "children": [
                { "field.string": { "name": "reason" } }
              ]}}
            ]}}
            """;
        var loaded = MetaDataLoader.FromString(model, MetaDataFormat.Json);
        Assert.Empty(loaded.Errors);
        var root = loaded.Root;
        Assert.True(AppendOnly.IsAppendOnly(root.FindObject("acme::BaseEvent")!, root));
        Assert.True(AppendOnly.IsAppendOnly(root.FindObject("acme::Login")!, root));
        Assert.True(AppendOnly.IsAppendOnly(root.FindObject("acme::Logout")!, root));

        var files = RunAll(root);
        var routes = files["BaseEventRoutes.g.cs"];
        Assert.Contains("method_not_allowed", routes, StringComparison.Ordinal);
        Assert.DoesNotContain("UpdateLogin", routes, StringComparison.Ordinal);
        Assert.DoesNotContain("UpdateLogout", routes, StringComparison.Ordinal);
        Assert.DoesNotContain(".Remove(existing)", routes, StringComparison.Ordinal);
    }

    [Fact]
    public void Cascade_delete_rule_advises_without_error()
    {
        const string model = """
            { "metadata.root": { "package": "acme", "children": [
              { "object.entity": { "name": "Account", "children": [
                { "field.long": { "name": "id" } },
                { "identity.primary": { "name": "pk", "@fields": "id" } },
                { "relationship.composition": { "name": "entries", "@objectRef": "AuditEntry", "@cardinality": "many" } }
              ]}},
              { "object.entity": { "name": "AuditEntry", "@appendOnly": true, "children": [
                { "field.long": { "name": "id" } },
                { "field.long": { "name": "accountId", "@required": true } },
                { "identity.primary": { "name": "pk", "@fields": "id" } },
                { "identity.reference": { "name": "accountRef", "@fields": "accountId", "@references": "Account" } }
              ]}}
            ]}}
            """;
        var loaded = MetaDataLoader.FromString(model, MetaDataFormat.Json);
        Assert.Empty(loaded.Errors);
        var findings = AppendOnlyCascadeDeleteRule.Instance.Check(loaded.Root, ModelRuleContext.Empty).ToList();
        Assert.Single(findings);
        Assert.Equal(ModelRuleSeverity.Warn, findings[0].Severity);
        Assert.Equal(AppendOnlyCascadeDeleteRule.WARN_APPEND_ONLY_CASCADE_DELETE, findings[0].Code);
    }

    [Theory]
    [InlineData("Order", "\"@table\": \"orders\", ")]
    [InlineData("OrderListing", "\"@table\": \"orders\", ")]
    [InlineData("Order", "")]
    [InlineData("OrderListing", "")]
    public void An_extension_with_only_a_replica_view_shares_its_bases_table(string markOn, string table)
    {
        string Mark(string name) => name == markOn ? "\"@appendOnly\": true, " : "";
        var model = $$$$"""
            { "metadata.root": { "package": "acme", "children": [
              { "object.entity": { "name": "Order", {{{{Mark("Order")}}}}"children": [
                { "source.rdb": { {{{{table}}}}"name": "store" } },
                { "field.long": { "name": "id" } },
                { "field.string": { "name": "code", "@required": true } },
                { "identity.primary": { "name": "pk", "@fields": "id", "@generation": "increment" } }
              ]}},
              { "object.entity": { "name": "OrderListing", "extends": "Order", {{{{Mark("OrderListing")}}}}"children": [
                { "source.rdb": { "name": "listing", "@role": "replica", "@kind": "view", "@view": "v_order_listing" } }
              ]}}
            ]}}
            """;
        var loaded = MetaDataLoader.FromString(model, MetaDataFormat.Json);
        Assert.Empty(loaded.Errors);
        var root = loaded.Root;
        Assert.True(AppendOnly.IsAppendOnly(root.FindObject("acme::Order")!, root));
        Assert.True(AppendOnly.IsAppendOnly(root.FindObject("acme::OrderListing")!, root));
        Assert.DoesNotContain(".Remove(existing)", RunAll(root)["OrderRoutes.g.cs"], StringComparison.Ordinal);
    }
}
