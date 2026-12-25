// `api` in .metaobjects/config.json: the config reader's rules, and what the routes generator emits
// for each setting. The behaviour itself (status and body over HTTP) is proven by the api-contract
// lanes in MetaObjects.IntegrationTests (core, tph, api-settings).

using MetaObjects.Codegen;
using MetaObjects.Codegen.Generators;
using MetaObjects.AspNetCore;
using Microsoft.AspNetCore.Http;
using System.Text.Json;
using MetaObjects.Config;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class ApiSettingsTests
{
    private static ApiSettings Read(string configJson)
    {
        var dir = Directory.CreateTempSubdirectory("mo-api-settings-").FullName;
        try
        {
            Directory.CreateDirectory(Path.Combine(dir, ".metaobjects"));
            File.WriteAllText(Path.Combine(dir, ".metaobjects", "config.json"), configJson);
            return NeutralConfig.Read(dir)!.Api;
        }
        finally { Directory.Delete(dir, recursive: true); }
    }

    [Fact]
    public void No_api_block_is_no_page_size_and_reject()
    {
        var api = Read("""{ "schema_version": 1 }""");
        Assert.Null(api.Pagination);
        Assert.Equal(UnknownFieldsMode.Reject, api.UnknownFields);
        Assert.Null(api.Guard);
        Assert.False(api.IsGuarded);
    }

    [Fact]
    public void A_full_block_is_read()
    {
        var api = Read("""{ "schema_version": 1, "api": { "pagination": { "defaultLimit": 50, "maxLimit": 1000 }, "unknownFields": "drop", "guard": "required" } }""");
        Assert.Equal(new ApiPagination(50, 1000), api.Pagination);
        Assert.Equal(UnknownFieldsMode.Drop, api.UnknownFields);
        Assert.Equal(ApiGuardMode.Required, api.Guard);
        Assert.True(api.IsGuarded);
    }

    [Fact]
    public void The_row_check_is_off_unless_set()
    {
        Assert.False(Read("""{ "schema_version": 1, "api": { "guard": "required" } }""").RowCheck);
        Assert.False(Read("""{ "schema_version": 1, "api": { "rowCheck": "off" } }""").RowCheck);
        Assert.True(Read("""{ "schema_version": 1, "api": { "rowCheck": "on", "guard": "required" } }""").RowCheck);
    }

    [Fact]
    public void Explicit_open_guard_is_distinguished_from_absent()
    {
        var open = Read("""{ "schema_version": 1, "api": { "guard": "open" } }""");
        Assert.Equal(ApiGuardMode.Open, open.Guard);
        Assert.False(open.IsGuarded);
    }

    [Theory]
    [InlineData("""{ "schema_version": 1, "api": { "pagination": { "defaultLimit": 0, "maxLimit": 10 } } }""", "\"api.pagination.defaultLimit\" must be a positive integer")]
    [InlineData("""{ "schema_version": 1, "api": { "pagination": { "defaultLimit": 5, "maxLimit": 2.5 } } }""", "\"api.pagination.maxLimit\" must be a positive integer")]
    [InlineData("""{ "schema_version": 1, "api": { "pagination": { "defaultLimit": 5 } } }""", "\"api.pagination.maxLimit\" must be a positive integer")]
    [InlineData("""{ "schema_version": 1, "api": { "pagination": { "defaultLimit": 20, "maxLimit": 10 } } }""", "\"api.pagination.defaultLimit\" must not exceed \"api.pagination.maxLimit\"")]
    [InlineData("""{ "schema_version": 1, "api": { "unknownFields": "ignore" } }""", "\"api.unknownFields\" must be \"reject\" or \"drop\"")]
    [InlineData("""{ "schema_version": 1, "api": { "guard": "strict" } }""", "\"api.guard\" must be \"required\" or \"open\"")]
    [InlineData("""{ "schema_version": 1, "api": { "guard": true } }""", "\"api.guard\" must be \"required\" or \"open\"")]
    [InlineData("""{ "schema_version": 1, "api": { "guard": null } }""", "\"api.guard\" must be \"required\" or \"open\"")]
    [InlineData("""{ "schema_version": 1, "api": { "guard": 1 } }""", "\"api.guard\" must be \"required\" or \"open\"")]
    [InlineData("""{ "schema_version": 1, "api": { "guard": "required", "rowCheck": true } }""", "\"api.rowCheck\" must be \"on\" or \"off\"")]
    [InlineData("""{ "schema_version": 1, "api": { "rowCheck": "on" } }""", "\"api.rowCheck\": \"on\" needs \"api.guard\": \"required\"")]
    [InlineData("""{ "schema_version": 1, "api": { "guard": "open", "rowCheck": "on" } }""", "\"api.rowCheck\": \"on\" needs \"api.guard\": \"required\"")]
    public void A_bad_block_is_a_load_error_naming_the_key(string config, string message)
    {
        var e = Assert.Throws<MetaModelException>(() => Read(config));
        Assert.True(e.Message.Contains(message), e.Message);
    }

    private const string Model = """
    { "metadata.root": { "package": "acme", "children": [
      { "object.entity": { "name": "Post", "children": [
        { "source.rdb": { "@table": "posts" } },
        { "field.long":   { "name": "id" } },
        { "field.string": { "name": "title", "@required": true } },
        { "identity.primary": { "@fields": "id" } }
      ]}}
    ]}}
    """;

    private static string Routes(ApiSettings? api)
    {
        var load = new MetaDataLoader().Load([new InMemoryStringSource(Model, id: "model.json")]);
        Assert.Empty(load.Errors);
        if (api is not null) load.Root.Api = api;
        var ctx = new GenContext
        {
            Entities = load.Root.Objects(),
            Root = load.Root,
            Config = new GenConfig { OutDir = "/unused", Namespace = "Acme" },
        };
        return Assert.Single(new RoutesGenerator().Generate(ctx)).Content;
    }

    [Fact]
    public void Absent_settings_emit_the_unknown_field_check_and_default_page_ceiling()
    {
        var src = Routes(null);
        Assert.Contains("UnknownFieldCheck.Reject(", src);
        Assert.Contains("limit_too_large", src);
        Assert.Contains("maxLimit = 1000", src);
        Assert.Contains("var __take = 50;", src);
    }

    [Fact]
    public void Drop_emits_no_unknown_field_check_and_a_page_size_is_emitted_when_set()
    {
        var src = Routes(new ApiSettings(new ApiPagination(2, 4), UnknownFieldsMode.Drop));
        Assert.DoesNotContain("UnknownFieldCheck", src);
        Assert.DoesNotContain("KnownFields", src);
        Assert.Contains("limit_too_large", src);
        Assert.Contains("var __take = 2;", src);
    }

    [Fact]
    public void Unknown_keys_are_listed_once_each_in_code_point_order()
    {
        // U+FF5E < U+1F600 by code point; StringComparer.Ordinal (UTF-16 units) puts the emoji first.
        using var doc = JsonDocument.Parse("{\"\\ud83d\\ude00\": 1, \"\\uff5e\": 2, \"a\": 3, \"title\": 4}");
        var result = UnknownFieldCheck.Reject(doc.RootElement, new HashSet<string> { "title" });
        var value = Assert.IsAssignableFrom<IValueHttpResult>(result).Value;
        var body = JsonSerializer.SerializeToElement(value);
        Assert.Equal("unknown_fields", body.GetProperty("error").GetString());
        Assert.Equal(
            new[] { "a", "\uff5e", "\ud83d\ude00" },
            body.GetProperty("fields").EnumerateArray().Select(e => e.GetString()).ToArray());
        Assert.Equal(400, Assert.IsAssignableFrom<IStatusCodeHttpResult>(result).StatusCode);
    }

    [Fact]
    public void A_body_that_is_not_an_object_or_has_only_declared_keys_is_not_refused()
    {
        var known = new HashSet<string> { "id", "title" };
        using var array = JsonDocument.Parse("[1, 2]");
        using var declared = JsonDocument.Parse("{\"id\": 9, \"title\": \"x\"}");
        Assert.Null(UnknownFieldCheck.Reject(array.RootElement, known));
        Assert.Null(UnknownFieldCheck.Reject(declared.RootElement, known));
    }

    [Fact]
    public void A_key_differing_only_in_case_is_declared_when_the_binder_ignores_case()
    {
        // ASP.NET's web JSON defaults bind `Title` to `title`, so refusing it would refuse a body the
        // route then binds. With case-sensitive options it is an undeclared key, as in the other ports.
        var known = new HashSet<string> { "title" };
        using var doc = JsonDocument.Parse("{\"Title\": \"x\"}");
        Assert.Null(UnknownFieldCheck.Reject(doc.RootElement, known, caseInsensitive: true));
        Assert.NotNull(UnknownFieldCheck.Reject(doc.RootElement, known, caseInsensitive: false));
    }

    [Fact]
    public void Guard_required_emits_generic_routes_with_policy_and_requires_service_in_the_run()
    {
        var load = new MetaDataLoader().Load([new InMemoryStringSource(Model, id: "model.json")]);
        Assert.Empty(load.Errors);
        load.Root.Api = new ApiSettings(null, UnknownFieldsMode.Reject, ApiGuardMode.Required);

        // Running routes without service in the same run refuses with a message naming service.
        var routesOnly = new IGenerator[] { new RoutesGenerator() };
        var ctxNoService = new GenContext
        {
            Entities = load.Root.Objects(),
            Root = load.Root,
            Generators = routesOnly,
            Config = new GenConfig { OutDir = "/unused", Namespace = "Acme" },
        };
        var ex = Assert.Throws<InvalidOperationException>(() => new RoutesGenerator().Generate(ctxNoService).ToList());
        Assert.Contains("service", ex.Message, StringComparison.OrdinalIgnoreCase);

        // With service in the same run, service emits IAcmePolicy<TActor> + AcmeService.Permissions and
        // routes emits MapPostRoutes<TActor>(actorOf, prefix) asking every CRUD verb.
        var withService = new IGenerator[] { new ServiceGenerator(), new RoutesGenerator() };
        var ctx = new GenContext
        {
            Entities = load.Root.Objects(),
            Root = load.Root,
            Generators = withService,
            Config = new GenConfig { OutDir = "/unused", Namespace = "Acme" },
        };
        var svc = Assert.Single(new ServiceGenerator().Generate(ctx)).Content;
        Assert.Contains("public interface IAcmePolicy<TActor>", svc);
        Assert.Contains("public static class AcmeService", svc);
        Assert.Contains("\"acme.Post.list\", \"acme.Post.get\", \"acme.Post.create\", \"acme.Post.update\", \"acme.Post.delete\"", svc);

        var routes = Assert.Single(new RoutesGenerator().Generate(ctx)).Content;
        Assert.Contains("MapPostRoutes<TActor>(this IEndpointRouteBuilder app, global::System.Func<HttpContext, TActor?> actorOf, string prefix = \"/api\")", routes);
        Assert.Contains("RouteGuard.EnsurePolicyRegistered<IAcmePolicy<TActor>>(app.ServiceProvider);", routes);
        Assert.Contains("\"acme.Post.list\"", routes);
        Assert.Contains("\"acme.Post.get\"", routes);
        Assert.Contains("\"acme.Post.create\"", routes);
        Assert.Contains("\"acme.Post.update\"", routes);
        Assert.Contains("\"acme.Post.delete\"", routes);
    }

    [Fact]
    public void Derived_crud_permissions_are_exempt_from_require_permission_names_rule()
    {
        var load = new MetaDataLoader().Load([new InMemoryStringSource(Model, id: "model.json")]);
        Assert.Empty(load.Errors);
        load.Root.Api = new ApiSettings(null, UnknownFieldsMode.Reject, ApiGuardMode.Required);
        load.Root.Rules = load.Root.Rules with { PermissionNames = "require" };

        var ctx = new GenContext
        {
            Entities = load.Root.Objects(),
            Root = load.Root,
            Generators = [new ServiceGenerator(), new RoutesGenerator()],
            Config = new GenConfig { OutDir = "/unused", Namespace = "Acme" },
        };
        Assert.Single(new ServiceGenerator().Generate(ctx));
        Assert.Single(new RoutesGenerator().Generate(ctx));
        var check = MetaObjects.Core.Transition.RulesCheck.Check(load.Root, load.Root.Rules);
        Assert.Empty(check.Diagnostics);
    }

    [Fact]
    public void ServiceRefusal_Denied_answers_401_without_actor_and_403_with_actor()
    {
        var noActor = ServiceRefusal.Denied<string>(null);
        Assert.Equal(401, noActor.Status);
        Assert.Equal("unauthenticated", noActor.Body["error"]);

        var withActor = ServiceRefusal.Denied("ann");
        Assert.Equal(403, withActor.Status);
        Assert.Equal("forbidden", withActor.Body["error"]);
    }
}
