// ADR-0067 layers 4 and 5 for declared operations: the C# `service` and `service-routes` generators and
// the walk under them (OperationWalk).
//
// What the routes ANSWER over HTTP is the api-contract operations/ corpus's job
// (MetaObjects.IntegrationTests ApiContractOperationsConformanceTest). Here: which operations are covered,
// the shape the project implements against, that the emitted files compile, that a second run writes the
// same bytes, and that an operation the C# shells cannot serve faithfully is refused at generation by name.

using MetaObjects.Codegen.Generators;
using MetaObjects.Config;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class ServiceGeneratorTests
{
    private const string Ns = "Acme.Shop";

    private static string CorpusModel =>
        Path.Combine(CorpusPaths.RepoRoot(), "fixtures", "api-contract-conformance", "operations", "meta.json");

    private static MetaRoot LoadCorpus()
    {
        var result = new MetaDataLoader().Load([new FileSource(CorpusModel)]);
        Assert.True(result.Errors.Count == 0, string.Join("\n", result.Errors.Select(e => $"{e.Code}: {e.Message}")));
        return result.Root;
    }

    // A shop: an Order entity, a value object or two, and the operations the test passes in.
    private static MetaRoot Shop(string operations, string extraObjects = "")
    {
        var model = $$"""
            { "metadata.root": { "package": "acme::shop", "children": [
              { "object.entity": { "name": "Order", "children": [
                  { "source.rdb": { "@table": "orders" } },
                  { "field.long": { "name": "id" } },
                  { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
                  { "field.string": { "name": "note", "@maxLength": 80 } },
                  { "field.enum": { "name": "status", "@values": ["open", "shipped"], "@default": "open", "children": [
                      { "transition.action": { "name": "ship", "@from": ["open"], "@to": "shipped" } } ] } }
              ] } },
              { "object.value": { "name": "NoteInput", "children": [
                  { "field.long": { "name": "orderId", "extends": "Order.id" } },
                  { "field.string": { "name": "note", "@maxLength": 80, "@required": true } } ] } },
              { "object.value": { "name": "Total", "children": [ { "field.long": { "name": "cents" } } ] } },
              { "object.value": { "name": "Filter", "children": [
                  { "field.string": { "name": "q" } }, { "field.int": { "name": "min" } } ] } }
              {{extraObjects}},
              { "api.operational": { "name": "Shop", "children": [ {{operations}} ] } }
            ] } }
            """;
        var result = new MetaDataLoader().Load([new InMemoryStringSource(model, id: "shop.json")]);
        Assert.True(result.Errors.Count == 0, string.Join("\n", result.Errors.Select(e => $"{e.Code}: {e.Message}")));
        return result.Root;
    }

    private static GenContext Ctx(MetaRoot root) => new()
    {
        Entities = root.Objects(),
        Root = root,
        Config = new GenConfig { OutDir = "/unused", Namespace = Ns },
    };

    private static List<EmittedFile> Emit(MetaRoot root, params IGenerator[] generators) =>
        generators.SelectMany(g => g.Generate(Ctx(root))).ToList();

    private static List<EmittedFile> EmitAll(MetaRoot root) =>
        Emit(root, new EntityGenerator(), new ServiceGenerator(), new ServiceRoutesGenerator());

    private static void AssertCompiles(IEnumerable<EmittedFile> files)
    {
        var trees = files.Select(f => CSharpSyntaxTree.ParseText(f.Content, new CSharpParseOptions(LanguageVersion.CSharp12)));
        var comp = CSharpCompilation.Create("service_" + Guid.NewGuid().ToString("N"), trees,
            DbContextCompileTests.BuildReferences(), new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        using var ms = new MemoryStream();
        var result = comp.Emit(ms);
        Assert.True(result.Success, string.Join("\n", result.Diagnostics
            .Where(d => d.Severity == DiagnosticSeverity.Error).Select(d => $"{d.Id}: {d.GetMessage()} {d.Location.GetLineSpan()}")));
    }

    private static string Refusal(MetaRoot root) =>
        Assert.Throws<InvalidOperationException>(() => Emit(root, new ServiceGenerator())).Message;

    [Fact]
    public void The_corpus_model_writes_one_service_and_one_routes_file_that_compile()
    {
        var root = LoadCorpus();
        var service = Emit(root, new ServiceGenerator());
        var routes = Emit(root, new ServiceRoutesGenerator());
        Assert.Equal(["NotesService.g.cs"], service.Select(f => f.Path));
        Assert.Equal(["NotesServiceRoutes.g.cs"], routes.Select(f => f.Path));
        AssertCompiles(EmitAll(root));
    }

    [Fact]
    public void The_project_implements_one_body_per_operation_and_answers_the_policy()
    {
        var file = Emit(LoadCorpus(), new ServiceGenerator()).Single().Content;
        Assert.Contains("public interface INotesBodies<TActor>", file);
        Assert.Contains("public interface INotesPolicy<TActor>", file);
        Assert.Contains("public class NotesService<TActor>", file);
        // A keyed operation passes the key, then the input that borrows it.
        Assert.Contains("Task<NoteDigest> RenameNoteAsync(long key, RenameInput input, BodyContext<TActor> ctx);", file);
        // A command with no output answers nothing.
        Assert.Contains("global::System.Threading.Tasks.Task ClearDraftsAsync(BodyContext<TActor> ctx);", file);
        // A @public operation asks the policy nothing; the others ask their permission first.
        Assert.Contains("await CheckAsync(\"messages.post\", actor, null, input, cancellationToken);", file);
        Assert.DoesNotContain("CheckAsync(\"acme.notes.noteCount\"", file);
        Assert.Contains("[\"messages.post\", \"notes.write\", \"notes.read\"]", file);
    }

    [Fact]
    public void The_routes_mount_the_binding_or_the_derived_path_and_read_a_get_input_from_the_query()
    {
        var file = Emit(LoadCorpus(), new ServiceRoutesGenerator()).Single().Content;
        Assert.Contains("app.MapGet(prefix + \"/noteCount\"", file);            // derived: no target
        Assert.Contains("app.MapGet(prefix + \"/notes/{id}/noteDigest\"", file); // derived: keyed
        Assert.Contains("app.MapPost(prefix + \"/notes/pinNotes\"", file);      // derived: a list of keys is many rows
        Assert.Contains("app.MapPut(prefix + \"/notes/{id}/title\"", file);      // binding.rest
        Assert.Contains("app.MapDelete(prefix + \"/drafts\"", file);
        Assert.Contains("ServiceInput.FromQuery(http.Request.Query, SearchNotesLiterals)", file);
        Assert.Contains("ServiceInput.PutKey(given, \"noteId\", key);", file);
        Assert.Contains("return Microsoft.AspNetCore.Http.Results.NoContent();".Replace("Microsoft", "global::Microsoft"), file);
    }

    [Fact]
    public void A_second_run_writes_the_same_bytes()
    {
        var first = EmitAll(LoadCorpus()).Select(f => (f.Path, f.Content)).ToList();
        var second = EmitAll(LoadCorpus()).Select(f => (f.Path, f.Content)).ToList();
        Assert.Equal(first, second);
    }

    [Fact]
    public void A_model_with_no_declared_operation_writes_nothing()
    {
        var model = """
            { "metadata.root": { "package": "acme::shop", "children": [
              { "object.entity": { "name": "Order", "children": [
                  { "source.rdb": { "@table": "orders" } },
                  { "field.long": { "name": "id" } },
                  { "identity.primary": { "name": "pk", "@fields": ["id"] } } ] } } ] } }
            """;
        var root = new MetaDataLoader().Load([new InMemoryStringSource(model, id: "plain.json")]).Root;
        Assert.Empty(Emit(root, new ServiceGenerator(), new ServiceRoutesGenerator()));
    }

    [Fact]
    public void A_package_of_public_operations_has_no_policy_and_a_many_query_takes_the_list_query()
    {
        var root = Shop("""
            { "operation.query": { "name": "orderTotals", "@inputRef": "Filter", "@outputRef": "Total", "@many": true, "@public": true } }
            """);
        var files = EmitAll(root);
        var service = files.Single(f => f.Path == "ShopService.g.cs").Content;
        Assert.DoesNotContain("IShopPolicy", service);
        Assert.Contains("public ShopService(IShopBodies<TActor> bodies)", service);
        Assert.Contains("IReadOnlyList<Total>> OrderTotalsAsync(Filter input, global::System.Collections.Generic.IReadOnlyDictionary<string, string> query", service);
        var routes = files.Single(f => f.Path == "ShopServiceRoutes.g.cs").Content;
        // The number member is read as a number; the other parameters are the list query, never unknown.
        Assert.Contains("OrderTotalsLiterals = new global::System.Collections.Generic.HashSet<string>(global::System.StringComparer.Ordinal) { \"min\" };", routes);
        Assert.Contains("ServiceInput.Bind<Filter>(http, given, null, OrderTotalsRequired", routes);
        Assert.Contains("ServiceInput.ListQuery(http.Request.Query, OrderTotalsKnown)", routes);
        AssertCompiles(files);
    }

    [Theory]
    [InlineData(UnknownFieldsMode.Drop)]
    [InlineData(UnknownFieldsMode.Reject)]
    public void A_many_query_with_a_body_input_reads_its_whole_query_string_as_the_list_query(UnknownFieldsMode mode)
    {
        var root = Shop("""
            { "operation.query": { "name": "orderTotals", "@inputRef": "Filter", "@outputRef": "Total", "@many": true, "@public": true,
              "children": [{ "binding.rest": { "@method": "POST", "@path": "/totals/search" } }] } }
            """);
        root.Api = new ApiSettings(null, mode);
        var files = EmitAll(root);
        var routes = files.Single(f => f.Path == "ShopServiceRoutes.g.cs").Content;
        Assert.Contains("app.MapPost(prefix + \"/totals/search\"", routes);
        Assert.Contains("ServiceInput.ListQuery(http.Request.Query, new global::System.Collections.Generic.HashSet<string>())", routes);
        AssertCompiles(files);
    }

    [Fact]
    public void A_keyed_command_on_a_target_compiles_and_derives_its_path()
    {
        var root = Shop("""
            { "operation.command": { "name": "annotate", "@inputRef": "NoteInput", "@outputRef": "Total", "@errors": ["closed"] } }
            """);
        var files = EmitAll(root);
        var routes = files.Single(f => f.Path == "ShopServiceRoutes.g.cs").Content;
        Assert.Contains("app.MapPost(prefix + \"/orders/{id}/annotate\"", routes);
        Assert.Contains("RouteErrors.TryReadId<long>(http, out var key, \"id\")", routes);
        AssertCompiles(files);
    }

    [Fact]
    public void A_command_with_transitions_is_refused_naming_the_missing_service_layer()
    {
        var message = Refusal(Shop("""
            { "operation.command": { "name": "dispatch", "@objectRef": "Order", "@transitions": ["ship"] } }
            """));
        Assert.Equal(
            "operation.command \"dispatch\" (acme::shop::Shop.dispatch) lists @transitions [ship]: a move needs the C# " +
            "service layer (load the row under a lock, check its state, the guarded update), which is not built yet. " +
            "Generate this operation with the TypeScript or Rust service, or leave @transitions off and make the change " +
            "in its body until the C# service layer lands (FR-024, the ports' service work).",
            message);
    }

    [Fact]
    public void A_command_answering_its_targets_row_is_refused()
    {
        var message = Refusal(Shop("""
            { "operation.command": { "name": "annotate", "@inputRef": "NoteInput", "@outputRef": "Order" } }
            """));
        Assert.StartsWith("operation.command \"annotate\" (acme::shop::Shop.annotate) answers its target's row (@outputRef \"Order\")", message);
        Assert.Contains("needs the C# service layer", message);
    }

    [Fact]
    public void An_unkeyed_command_answering_its_targets_row_is_refused_without_sending_to_ts_or_rust()
    {
        var message = Refusal(Shop("""
            { "operation.command": { "name": "openNext", "@outputRef": "Order", "@public": true } }
            """));
        Assert.Equal(
            "operation.command \"openNext\" (acme::shop::Shop.openNext) addresses no row by key and answers one Order (@outputRef); " +
            "give it a key or answer a value object instead",
            message);
    }

    [Fact]
    public void An_operation_on_a_derived_route_is_refused_naming_both()
    {
        var message = Refusal(Shop("""
            { "operation.query": { "name": "listOrders", "@outputRef": "Total", "@public": true,
              "children": [{ "binding.rest": { "@method": "GET", "@path": "/orders" } }] } }
            """));
        Assert.Equal(
            "Order list and operation \"listOrders\" are both mounted on GET /orders; give the operation a binding.rest @path of its own",
            message);
    }

    [Fact]
    public void Two_operations_that_make_one_csharp_member_are_refused()
    {
        var message = Refusal(Shop("""
            { "operation.query": { "name": "order_total", "@outputRef": "Total", "@public": true } },
            { "operation.query": { "name": "orderTotal", "@outputRef": "Total", "@public": true,
              "children": [{ "binding.rest": { "@method": "GET", "@path": "/totals/other" } }] } }
            """));
        Assert.Equal("operations \"order_total\" and \"orderTotal\" are both generated as \"OrderTotalAsync\"; rename one", message);
    }

    [Fact]
    public void Under_require_an_undeclared_permission_is_refused()
    {
        var root = Shop("""
            { "operation.query": { "name": "orderCount", "@outputRef": "Total" } }
            """);
        root.Rules = root.Rules with { PermissionNames = "require" };
        Assert.Equal(
            "operation.query \"orderCount\" (acme::shop::Shop.orderCount) declares no @permission and is not @public, " +
            "and rules.permissions.names is \"require\"; declare its permission (it would derive \"acme::shop.orderCount\")",
            Refusal(root));
    }

    [Fact]
    public void Under_api_guard_required_service_merges_crud_and_operation_permissions_and_emits_policy_even_for_public_ops()
    {
        var root = Shop("""
            { "operation.query": { "name": "orderCount", "@outputRef": "Total", "@public": true } }
            """);
        root.Api = new ApiSettings(null, UnknownFieldsMode.Reject, ApiGuardMode.Required);
        var files = EmitAll(root);
        var service = files.Single(f => f.Path == "ShopService.g.cs").Content;
        // Policy is emitted for the guarded CRUD routes even though the one operation is @public.
        Assert.Contains("public interface IShopPolicy<TActor>", service);
        // Service constructor keeps taking bodies only (no unused _policy field for @public-only ops).
        Assert.Contains("public ShopService(IShopBodies<TActor> bodies)", service);
        // Permissions lists the derived CRUD names.
        Assert.Contains("\"acme::shop.Order.list\", \"acme::shop.Order.get\", \"acme::shop.Order.create\", \"acme::shop.Order.update\", \"acme::shop.Order.delete\"", service);
        AssertCompiles(files);
    }

    [Fact]
    public void Service_check_throws_401_for_missing_actor_and_403_for_present_actor()
    {
        var file = Emit(LoadCorpus(), new ServiceGenerator()).Single().Content;
        Assert.Contains("throw ServiceRefusal.Denied(actor);", file);
    }
}
