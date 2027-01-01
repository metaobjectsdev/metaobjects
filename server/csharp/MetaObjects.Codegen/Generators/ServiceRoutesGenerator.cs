// service-routes-generator — ADR-0067 layer 5 for declared operations: per metadata package with a
// covered operation, one <Stem>ServiceRoutes.g.cs with a Map<Stem>ServiceRoutes<TActor> extension that
// mounts each operation as an ASP.NET Core minimal-API route.
//
// A route holds no rules. It mounts at the operation's binding.rest method and path (else the derived
// one, OperationWalk), and in this order:
//
//   1. a keyed operation reads its key from the path (400 invalid_id when it does not parse);
//   2. reads the input: the query string of a GET or DELETE, else the JSON body (an empty body is {});
//      the key replaces the input member that borrows it;
//   3. refuses a key the input does not declare (400 unknown_fields, under api.unknownFields: reject),
//      then binds and validates the input, every issue listed (400 validation);
//   4. calls <Stem>Service, which asks the policy (401 with no actor, 403 forbidden) and calls the body;
//   5. answers the output (200), nothing for a command with no output (204), or the refusal the
//      service or body raised (401, 403, 404 not_found, 409 with a declared @errors code).
//
// The service is read from the request's services (register <Stem>Service<TActor>, the bodies and the
// policy); the actor from the actorOf the project passes, null for an anonymous caller.

using MetaObjects.Codegen.Writer;
using MetaObjects.Config;
using MetaObjects.Meta;
using static MetaObjects.Core.Field.FieldConstants;

namespace MetaObjects.Codegen.Generators;

/// <summary>Generates the ASP.NET Core routes of each package's declared operations.</summary>
public class ServiceRoutesGenerator : IGenerator
{
    private const string HelperRuntimeNamespace = "MetaObjects.AspNetCore";

    public virtual string Name => "service-routes";

    /// <summary>
    /// Scope this entry to some objects (set on the entry in <c>codegen/Generators.cs</c>): a package's file
    /// is written when the entry accepts at least one object of the package. <c>null</c> accepts everything.
    /// </summary>
    public Func<MetaObject, bool>? Include { get; init; }

    private static readonly HashSet<string> LiteralSubtypes = new(StringComparer.Ordinal)
    {
        FIELD_SUBTYPE_INT, FIELD_SUBTYPE_LONG, FIELD_SUBTYPE_DOUBLE, FIELD_SUBTYPE_FLOAT,
        FIELD_SUBTYPE_BOOLEAN, FIELD_SUBTYPE_CURRENCY,
    };

    public virtual IEnumerable<EmittedFile> Generate(GenContext ctx)
    {
        var packages = OperationWalk.PackagesOf(ctx.Root, ctx.Warn);
        var accepted = Include is null
            ? null
            : ctx.Root.Objects().Where(Include).Select(o => PackageBindingResolver.EffectivePackage(o) ?? "").ToHashSet(StringComparer.Ordinal);
        foreach (var package in packages)
        {
            if (accepted is not null && !accepted.Contains(package.Package)) continue;
            if (Render(package, ctx) is { } file) yield return file;
        }
    }

    /// <summary>The <c>&lt;Stem&gt;ServiceRoutes.g.cs</c> file of one package. Override to adjust it.</summary>
    protected virtual EmittedFile? Render(OperationPackage package, GenContext ctx)
    {
        var cls = package.Stem + "ServiceRoutes";
        var ns = Namespace(ctx, package, cls);
        var reject = ctx.Root.Api.UnknownFields == UnknownFieldsMode.Reject;
        var w = NewWriter();
        WriteFileHeader(w);
        w.Blank();
        w.Line($"namespace {ns};");
        w.Blank();
        w.DocSummary(
            $"GENERATED — the routes of package \"{(package.Package.Length == 0 ? "(root)" : package.Package)}\"'s declared operations.",
            "Each reads and validates its input, then calls one operation of",
            $"<see cref=\"{package.ServiceType}{{TActor}}\"/>; it holds no rules. Register the service, the",
            "bodies and the policy in the app's services. NOT AUTHENTICATED by itself: the policy decides.");
        using (w.Braced($"public static class {cls}"))
        {
            foreach (var op in package.Operations.Where(o => o.Input is not null))
                WriteInputSets(w, op, reject);
            w.DocSummary(
                $"Mount the declared operations under <paramref name=\"prefix\"/>. <paramref name=\"actorOf\"/> reads the",
                "calling actor off a request (null for an anonymous caller).");
            using (w.Braced($"public static global::Microsoft.AspNetCore.Routing.IEndpointRouteBuilder Map{package.Stem}ServiceRoutes<TActor>(" +
                            "this global::Microsoft.AspNetCore.Routing.IEndpointRouteBuilder app, " +
                            "global::System.Func<global::Microsoft.AspNetCore.Http.HttpContext, TActor?> actorOf, string prefix = \"/api\")"))
            {
                if (ProvidedJsonNames.Needed(ctx.Root))
                    w.Line(ProvidedJsonNames.InstallStatement(ctx.Config));
                foreach (var op in package.Operations)
                {
                    WriteRoute(w, package, op, ctx, ns, reject);
                    w.Blank();
                }
                w.Line("return app;");
            }
            ProvidedValueObjectValidation.WriteHelpers(
                w,
                package.Operations.Select(o => o.Input).OfType<MetaObject>(),
                ctx.Root, ctx.Config, ns, "global::");
        }
        return new EmittedFile(OutputPaths.Of(package.Api, ctx, $"{cls}.g.cs"), w.ToString())
        {
            SourceNode = package.Api.ResolutionKey(),
        };
    }

    /// <summary>An operation's input's declared members (wire spelling), its required ones and, for a
    /// query-string input, its number and boolean members.</summary>
    protected virtual void WriteInputSets(CsWriter w, DeclaredOperation op, bool reject)
    {
        var input = op.Input!;
        var fields = input.Fields();
        var names = fields.Select(CSharpNaming.JsonName).Distinct(StringComparer.Ordinal).OrderBy(n => n, StringComparer.Ordinal).ToList();
        var required = fields.Where(f => CSharpNaming.IsRequired(input, f)).Select(CSharpNaming.JsonName).Distinct(StringComparer.Ordinal).ToList();
        if (reject || op.InputFromQuery)
            w.Line($"private static readonly global::System.Collections.Generic.IReadOnlySet<string> {op.MemberName}Known = {Set(names)};");
        w.Line($"private static readonly global::System.Collections.Generic.IReadOnlyList<string> {op.MemberName}Required = [{string.Join(", ", required.Select(Literal))}];");
        if (op.InputFromQuery)
        {
            var literals = fields.Where(f => LiteralSubtypes.Contains(f.SubType) && !f.ResolvedIsArray()).Select(CSharpNaming.JsonName).Distinct(StringComparer.Ordinal).OrderBy(n => n, StringComparer.Ordinal);
            w.Line($"private static readonly global::System.Collections.Generic.IReadOnlySet<string> {op.MemberName}Literals = {Set(literals)};");
        }
        w.Blank();
    }

    /// <summary>One operation's route.</summary>
    protected virtual void WriteRoute(CsWriter w, OperationPackage package, DeclaredOperation op, GenContext ctx, string ns, bool reject)
    {
        if (op.Output is not null) SentSecrets.Refuse($"operation \"{op.Name}\"", op.Output, ctx.Root);
        w.Line($"// operation.{op.Kind} \"{op.Name}\"{(op.Permission is null ? " (@public)" : $", permission \"{op.Permission}\"")}.");
        using (w.Braced($"app.{MapMethod(op.Method)}(prefix + {Literal(op.Path)}, async (global::Microsoft.AspNetCore.Http.HttpContext http) =>", "});"))
        {
            var args = new List<string>();
            if (op.Keyed)
            {
                w.Line($"if (!{Runtime("RouteErrors")}.TryReadId<{op.KeyType}>(http, out var key, {Literal(op.KeyField!.Name)})) return {Runtime("RouteErrors")}.InvalidId();");
                args.Add("key");
            }
            if (op.Input is not null)
            {
                var inputType = ValueObjectNames.TypeRef(op.Input, ctx.Root, ctx.Config, ns);
                if (op.InputFromQuery)
                    w.Line(op.Many
                        ? $"var given = {Runtime("ServiceInput")}.FromQuery(http.Request.Query, {op.MemberName}Literals, {op.MemberName}Known);"
                        : $"var given = {Runtime("ServiceInput")}.FromQuery(http.Request.Query, {op.MemberName}Literals);");
                else
                {
                    w.Line($"var (given, refused) = await {Runtime("ServiceInput")}.ReadBodyAsync(http.Request);");
                    w.Line("if (given is null) return refused!;");
                }
                if (op.InputKeyField is { } member)
                    w.Line($"{Runtime("ServiceInput")}.PutKey(given, {Literal(member)}, key);");
                // A @many query's other parameters are its list query, never refused as unknown.
                var known = reject && !op.Many ? $"{op.MemberName}Known" : "null";
                w.Line($"if ({Runtime("ServiceInput")}.Bind<{inputType}>(http, given, {known}, {op.MemberName}Required, out var input) is {{ }} invalid) return invalid;");
                if (ProvidedValueObjectValidation.NeedsProvidedValidation(op.Input, ctx.Root))
                {
                    w.Line("var __providedIssues = new ValidationIssues();");
                    w.Line($"{ProvidedValueObjectValidation.MethodName(op.Input, ctx.Root)}(input, __providedIssues, {Runtime("ServiceInput")}.JsonOptions(http));");
                    w.Line("if (__providedIssues.Any) return __providedIssues.ToResult();");
                }
                args.Add("input");
            }
            if (op.Many)
            {
                w.Line(op.Input is not null && op.InputFromQuery
                    ? $"var query = {Runtime("ServiceInput")}.ListQuery(http.Request.Query, {op.MemberName}Known);"
                    : $"var query = {Runtime("ServiceInput")}.ListQuery(http.Request.Query, new global::System.Collections.Generic.HashSet<string>());");
                args.Add("query");
            }
            args.Add("actorOf(http)");
            args.Add("http.RequestAborted");
            var service = $"{package.ServiceType}<TActor>";
            w.Line($"var service = global::Microsoft.Extensions.DependencyInjection.ServiceProviderServiceExtensions.GetRequiredService<{service}>(http.RequestServices);");
            w.Line("try");
            using (w.Braced(""))
            {
                var call = $"service.{op.MemberName}Async({string.Join(", ", args)})";
                if (op.AnswersNothing)
                {
                    w.Line($"await {call};");
                    w.Line("return global::Microsoft.AspNetCore.Http.Results.NoContent();");
                }
                else w.Line($"return {Runtime("ServiceInput")}.Ok(http, await {call}{Omitted(op, ctx)});");
            }
            w.Line($"catch ({Runtime("ServiceRefusal")} refusal)");
            using (w.Braced(""))
            {
                w.Line("return refusal.ToResult();");
            }
        }
    }

    /// <summary>The answer's credential properties, as the argument that leaves them out: an entity or
    /// projection answered here strips what its own routes strip. Empty when there are none.</summary>
    protected virtual string Omitted(DeclaredOperation op, GenContext ctx)
    {
        // The CLR property (what SerializerKeys.KeysOfType matches in the serializer contract);
        // when @jsonName is absent, keep both CLR property and wire name (equal ignoring case unless renamed).
        var names = op.Output is null ? [] : SentSecrets.HiddenFields(op.Output, ctx.Root)
            .SelectMany(f => f.JsonName is not null
                ? new[] { CSharpNaming.PropertyName(f, ctx.Config) }
                : new[] { CSharpNaming.PropertyName(f, ctx.Config), CSharpNaming.JsonName(f) })
            .Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        return names.Count == 0 ? "" : $", [{string.Join(", ", names.Select(Literal))}]";
    }

    // ---- pieces -----------------------------------------------------------------------------------
    // One overridable method each (ADR-0063 item 7). Not a stability contract.

    /// <summary>The writer the file is written on.</summary>
    protected virtual CsWriter NewWriter() => new();

    /// <summary>The generated-file marker, the nullable context and two usings: the namespace of the
    /// <c>MapGet</c>/<c>MapPost</c>/… extensions and the helper runtime (every other name is spelled in full).</summary>
    protected virtual void WriteFileHeader(CsWriter w)
    {
        w.GeneratedFileHeader("service-routes-generator");
        w.Using("Microsoft.AspNetCore.Builder");
        w.Using(HelperRuntimeNamespace);
    }

    /// <summary>The namespace a package's file is written in: its package's binding, claimed for the routes class.</summary>
    protected virtual string Namespace(GenContext ctx, OperationPackage package, string cls)
    {
        var ns = PackageBindingResolver.Resolve(ctx.Config, package.Package.Length == 0 ? null : package.Package, cls, fallbackContext: package.Api.Name);
        ctx.Claim($"the C# namespace {ns}", cls, package.Api.ResolutionKey(),
            "map the packages to distinct namespaces (csharp.packageNamespaces, or GenConfig.PackageNamespaces), or rename one");
        return ns;
    }

    /// <summary>The endpoint-route-builder method that mounts <paramref name="method"/>.</summary>
    protected static string MapMethod(string method) => method switch
    {
        "GET" => "MapGet",
        "POST" => "MapPost",
        "PUT" => "MapPut",
        "PATCH" => "MapPatch",
        "DELETE" => "MapDelete",
        _ => throw new ModelRefusedException($"binding.rest @method \"{method}\" is not one the C# routes mount (GET, POST, PUT, PATCH, DELETE)"),
    };

    private static string Runtime(string type) => type;

    private static string Set(IEnumerable<string> names)
    {
        var items = string.Join(", ", names.Select(Literal));
        return "new global::System.Collections.Generic.HashSet<string>(global::System.StringComparer.Ordinal) " +
               (items.Length == 0 ? "{ }" : "{ " + items + " }");
    }

    private static string Literal(string value) => $"\"{CSharpNaming.CSharpStringLiteral(value)}\"";
}
