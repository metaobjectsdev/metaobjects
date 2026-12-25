// An object inside an answer, and a value object an operation answers, is sent whole: a @secret member
// there refuses the generator that would send it, and only that one. An entity's own credential is left
// out of every answer and of the text of the generated records.

using System.Text.Json;
using MetaObjects.AspNetCore;
using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Microsoft.AspNetCore.Http;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class SecretAnswersTests
{
    private const string Contact = """
        { "object.value": { "name": "Contact", "children": [
            { "field.string": { "name": "city" } }, { "field.string": { "name": "pin", "@secret": true } } ] } }
        """;

    private static string Entity(string name, string fields = "") => $$"""
        { "object.entity": { "name": "{{name}}", "children": [
            { "source.rdb": { "@table": "t_{{name.ToLowerInvariant()}}" } },
            { "field.long": { "name": "id" } }, {{(fields.Length == 0 ? "" : fields + ",")}}
            { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } } ] } }
        """;

    private static string Held(string name, string target, string more = "") =>
        $$"""{ "field.object": { "name": "{{name}}", "@objectRef": "{{target}}", "@storage": "jsonb"{{more}} } }""";

    private static string Operation(string name, string path, string output, bool many = false) => $$"""
        { "api.operational": { "name": "Ops{{name}}", "children": [
            { "operation.query": { "name": "{{name}}", "@outputRef": "{{output}}", "@many": {{(many ? "true" : "false")}}, "@public": true,
              "children": [ { "binding.rest": { "@method": "GET", "@path": "{{path}}" } } ] } } ] } }
        """;

    private static GenContext Load(params string[] objects)
    {
        var model = "{ \"metadata.root\": { \"package\": \"acme::secrets\", \"children\": [" + string.Join(",\n", objects) + "] } }";
        var r = new MetaDataLoader().Load([new InMemoryStringSource(model, id: "secrets.json")]);
        Assert.True(r.Errors.Count == 0, string.Join("\n", r.Errors.Select(e => $"{e.Code}: {e.Message}")));
        return new GenContext { Entities = r.Root.Objects(), Root = r.Root, Config = new GenConfig { OutDir = "/unused", Namespace = "Acme.Generated" } };
    }

    private static void Refuses(IGenerator generator, string subject, string member, string owner, string path, params string[] objects)
    {
        var ctx = Load(objects);
        var e = Assert.Throws<InvalidOperationException>(() => generator.Generate(ctx).ToList());
        Assert.Equal($"{subject} would send the @secret member \"{member}\" of \"{owner}\" ({path}): an object inside an answer, " +
            "or a value object, is sent whole. Move the secret to the entity, as a field of its own, where the generated " +
            "routes leave it out.", e.Message);
    }

    private const string Box = """
        { "object.value": { "name": "Box", "children": [ { "field.object": { "name": "contact", "@objectRef": "Contact" } } ] } }
        """;
    private const string Node = """
        { "object.value": { "name": "Node", "children": [
            { "field.object": { "name": "next", "@objectRef": "Node" } }, { "field.string": { "name": "pin", "@secret": true } } ] } }
        """;

    [Fact]
    public void Rows_holding_a_secret_member_are_refused_at_any_depth()
    {
        var g = new RoutesGenerator();
        Refuses(g, "\"Account\"", "pin", "Contact", "Account.contact.pin", Contact, Entity("Account", Held("contact", "Contact")));
        Refuses(g, "\"Account\"", "pin", "Contact", "Account.contacts.pin", Contact, Entity("Account", Held("contacts", "Contact", ", \"isArray\": true")));
        Refuses(g, "\"Account\"", "pin", "Contact", "Account.contacts.pin", Contact,
            Entity("Account", "{ \"field.map\": { \"name\": \"contacts\", \"@objectRef\": \"Contact\" } }"));
        Refuses(g, "\"Account\"", "pin", "Contact", "Account.box.contact.pin", Contact, Box, Entity("Account", Held("box", "Box")));
        Refuses(g, "\"Account\"", "pin", "Node", "Account.node.pin", Node, Entity("Account", Held("node", "Node")));
    }

    [Fact]
    public void A_relation_is_refused_for_its_targets_rows() =>
        Refuses(new RoutesGenerator(), "\"Team.accounts\"", "pin", "Contact", "Account.contact.pin", Contact,
            Entity("Team", """{ "relationship.association": { "name": "accounts", "@cardinality": "many", "@objectRef": "Account", "@through": "Membership" } }"""),
            """
            { "object.entity": { "name": "Membership", "children": [
                { "source.rdb": { "@table": "memberships" } },
                { "field.long": { "name": "teamId" } }, { "field.long": { "name": "accountId" } },
                { "identity.primary": { "name": "pk", "@fields": ["teamId", "accountId"] } },
                { "identity.reference": { "name": "team", "@fields": ["teamId"], "@references": "Team" } },
                { "identity.reference": { "name": "account", "@fields": ["accountId"], "@references": "Account" } } ] } }
            """,
            Entity("Account", Held("contact", "Contact")));

    [Fact]
    public void Generating_what_sends_nothing_stays_allowed_and_a_stripped_object_is_not_refused()
    {
        Assert.NotEmpty(new EntityGenerator().Generate(Load(Contact, Entity("Account", Held("contact", "Contact")))).ToList());
        var routes = new RoutesGenerator().Generate(Load(Contact, Entity("Account", Held("contact", "Contact", ", \"@secret\": true")))).Single().Content;
        Assert.Contains("new string[] { \"Contact\" }", routes);
    }

    [Fact]
    public void An_operation_refuses_a_value_objects_secret_and_leaves_an_entitys_out()
    {
        Refuses(new ServiceRoutesGenerator(), "operation \"getGrant\"", "pin", "Grant", "Grant.pin",
            Contact.Replace("Contact", "Grant"), Operation("getGrant", "/grant", "Grant"));

        var ctx = Load(Entity("Account", """{ "field.string": { "name": "pinHash", "@secret": true } }"""),
            Operation("current", "/current/{id}", "Account"), Operation("recent", "/recent", "Account", many: true));
        var files = new IGenerator[] { new EntityGenerator(), new ServiceGenerator(), new ServiceRoutesGenerator() }
            .SelectMany(g => g.Generate(ctx)).ToList();
        var routes = files.Single(f => f.Path.EndsWith("ServiceRoutes.g.cs", StringComparison.Ordinal)).Content;
        Assert.Contains("ServiceInput.Ok(http, await service.CurrentAsync(key, actorOf(http), http.RequestAborted), [\"PinHash\"]);", routes);
        Assert.Contains("ServiceInput.Ok(http, await service.RecentAsync(query, actorOf(http), http.RequestAborted), [\"PinHash\"]);", routes);
        Compile(files);
    }

    private sealed class Row { public long Id { get; init; } public string? PinHash { get; init; } }

    [Fact]
    public async Task The_answer_helper_leaves_the_named_properties_out_of_a_row_and_of_each_row()
    {
        var row = new Row { Id = 1, PinHash = "s3cret" };
        Assert.Equal("{\"id\":1}", await Body(http => ServiceInput.Ok(http, row, ["PinHash"])));
        Assert.Equal("[{\"id\":1}]", await Body(http => ServiceInput.Ok<IReadOnlyList<Row>>(http, [row], ["PinHash"])));
        Assert.Equal("", await Body(http => ServiceInput.Ok<Row?>(http, null, ["PinHash"])));
    }

    private static async Task<string> Body(Func<HttpContext, IResult> answer)
    {
        var services = new ServiceCollection().AddLogging();
        services.ConfigureHttpJsonOptions(_ => { });
        var http = new DefaultHttpContext { RequestServices = services.BuildServiceProvider() };
        http.Response.Body = new MemoryStream();
        await answer(http).ExecuteAsync(http);
        return System.Text.Encoding.UTF8.GetString(((MemoryStream)http.Response.Body).ToArray());
    }

    [Fact]
    public void A_generated_records_text_leaves_the_credential_out()
    {
        var ctx = Load(Entity("Account", """
            { "field.string": { "name": "email", "@required": true } }, { "field.string": { "name": "pinHash", "@secret": true } }
            """), Contact, """
            { "object.value": { "name": "Question", "children": [ { "field.string": { "name": "topic" } } ] } }
            """, """
            { "template.prompt": { "name": "Ask", "@payloadRef": "Question", "@textRef": "ask", "@responseRef": "Contact", "@format": "json" } }
            """);
        var contracts = new ContractTypesGenerator().Generate(ctx).ToList();
        var mirror = ExtractDelegateEmitter.MirrorFile(ctx.Root.FindObject("Contact")!, ctx.Root, ctx.Config);
        var asm = Compile([.. contracts, mirror]);
        foreach (var type in asm.GetTypes().Where(t => t.Name is "AccountCreate" or "AccountUpdate" or "ContactExtracted"))
        {
            var record = Activator.CreateInstance(type)!;
            foreach (var p in type.GetProperties().Where(p => p.PropertyType == typeof(string) && p.CanWrite)) p.SetValue(record, "v-" + p.Name);
            var text = record.ToString()!;
            Assert.DoesNotContain("pin", text, StringComparison.OrdinalIgnoreCase);
            Assert.Contains(type.Name == "ContactExtracted" ? "city = v-city" : "Email = v-Email", text);
        }
        Assert.True(asm.GetTypes().Any(t => t.Name == "ContactExtracted"));
    }

    private static System.Reflection.Assembly Compile(IEnumerable<EmittedFile> files)
    {
        var comp = CSharpCompilation.Create("secret_" + Guid.NewGuid().ToString("N"),
            files.Select(f => CSharpSyntaxTree.ParseText(f.Content, new CSharpParseOptions(LanguageVersion.CSharp12))),
            DbContextCompileTests.BuildReferences(), new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        using var ms = new MemoryStream();
        var result = comp.Emit(ms);
        Assert.True(result.Success, string.Join("\n", result.Diagnostics.Where(d => d.Severity == DiagnosticSeverity.Error)));
        return System.Reflection.Assembly.Load(ms.ToArray());
    }
}
