// service-generator — ADR-0067 layer 4 for declared operations (ADR-0066 §1): per metadata package
// with a covered operation, one <Stem>Service.g.cs holding three types.
//
//   I<Stem>Bodies<TActor>   the interface the project implements: one async method per operation, given
//                           the key of a keyed operation, the validated input, a @many query's list query
//                           and a BodyContext (the actor, the key, the way to refuse with a declared
//                           @errors code or not_found).
//   I<Stem>Policy<TActor>   the one question the service asks before a body runs: may this actor have
//                           this permission (here, for this key and input)? Written when some operation
//                           asks a permission, or under api.guard: required for every package with
//                           served CRUD routes; a @public operation asks none.
//   <Stem>Service<TActor>   asks the policy (401 with no actor, 403 when it refuses) and then calls the body.
//
// The routes `service-routes` writes call the service; a project may call it from anywhere else too.
// Which operations are covered, their names and paths come from OperationWalk (engine), so an owned copy
// of this generator keeps the package's decisions. An operation that needs the service layer C# does not
// have yet (@transitions; a command answering its target's row) is refused at generation by the walk.
//
// TActor is the project's actor type: the policy reads it, the routes take a way to read it off a request.

using MetaObjects.Codegen.Writer;
using MetaObjects.Meta;

namespace MetaObjects.Codegen.Generators;

/// <summary>Generates the bodies interface, the policy and the service of each package's declared operations.</summary>
public class ServiceGenerator : IGenerator
{
    private const string HelperRuntimeNamespace = "MetaObjects.AspNetCore";

    public virtual string Name => "service";

    /// <summary>
    /// Scope this entry to some objects (set on the entry in <c>codegen/Generators.cs</c>): a package's file
    /// is written when the entry accepts at least one object of the package. <c>null</c> accepts everything.
    /// </summary>
    public Func<MetaObject, bool>? Include { get; init; }

    /// <summary>The C# names the file spells in full, so no model type (an entity named <c>Task</c>) can capture them.</summary>
    protected const string TaskType = "global::System.Threading.Tasks.Task";
    protected const string CancellationType = "global::System.Threading.CancellationToken";

    public virtual IEnumerable<EmittedFile> Generate(GenContext ctx)
    {
        var packages = OperationWalk.ServicePackagesOf(ctx.Root, ctx.Warn);
        var accepted = Include is null
            ? null
            : ctx.Root.Objects().Where(Include).Select(o => PackageBindingResolver.EffectivePackage(o) ?? "").ToHashSet(StringComparer.Ordinal);
        foreach (var package in packages)
        {
            if (accepted is not null && !accepted.Contains(package.Package)) continue;
            if (Render(package, ctx) is { } file) yield return file;
        }
    }

    /// <summary>The <c>&lt;Stem&gt;Service.g.cs</c> file of one package. Override to adjust it.</summary>
    protected virtual EmittedFile? Render(OperationPackage package, GenContext ctx)
    {
        var stem = package.Stem;
        var ns = Namespace(ctx, package, stem + "Service");
        var w = NewWriter();
        WriteFileHeader(w);
        w.Blank();
        w.Line($"namespace {ns};");
        if (package.Operations.Count > 0)
        {
            w.Blank();
            WriteBodies(w, package, ctx, ns);
            if (package.Permissions.Count > 0)
            {
                w.Blank();
                WritePolicy(w, package);
            }
            w.Blank();
            WriteService(w, package, ctx, ns);
        }
        else if (package.Permissions.Count > 0)
        {
            w.Blank();
            WritePolicy(w, package);
            w.Blank();
            WriteCrudPermissionsService(w, package);
        }
        else
        {
            return null;
        }
        return new EmittedFile(OutputPaths.Of(package.Api, ctx, $"{stem}Service.g.cs"), w.ToString())
        {
            SourceNode = package.Api.ResolutionKey(),
        };
    }

    // ---- the three types --------------------------------------------------------------------------

    /// <summary>The interface the project implements: one body per operation.</summary>
    protected virtual void WriteBodies(CsWriter w, OperationPackage package, GenContext ctx, string ns)
    {
        w.DocSummary(
            $"GENERATED — the bodies of package \"{PackageLabel(package)}\"'s declared operations: implement this and register it.",
            "Each runs after its input is validated and its permission allowed. Refuse with",
            "<c>throw ctx.Refuse(\"code\")</c> (one of the operation's @errors, answered 409) or",
            "<c>throw ctx.NotFound()</c> (404).");
        using (w.Braced($"public interface {package.BodiesType}<TActor>"))
        {
            var first = true;
            foreach (var op in package.Operations)
            {
                if (!first) w.Blank();
                first = false;
                w.DocSummary($"operation.{op.Kind} \"{op.Name}\": {op.Method} {op.Path}.");
                var args = new List<string>();
                if (op.Keyed) args.Add($"{op.KeyType} key");
                if (op.Input is not null) args.Add($"{TypeOf(op.Input, ctx, ns)} input");
                if (op.Many) args.Add("global::System.Collections.Generic.IReadOnlyDictionary<string, string> query");
                args.Add(Runtime("BodyContext<TActor>") + " ctx");
                w.Line($"{ResultType(op, ctx, ns)} {op.MemberName}Async({string.Join(", ", args)});");
            }
        }
    }

    /// <summary>The policy interface: asked once per operation or guarded CRUD route that has a permission.</summary>
    protected virtual void WritePolicy(CsWriter w, OperationPackage package)
    {
        var permsRef = package.Operations.Count > 0
            ? $"{package.ServiceType}{{TActor}}.Permissions"
            : $"{package.ServiceType}.Permissions";
        w.DocSummary(
            $"GENERATED — what package \"{PackageLabel(package)}\"'s routes and operations ask before running: may the actor have the permission?",
            $"Answer false to refuse with 401 <c>unauthenticated</c> (no actor) or 403 <c>forbidden</c>. The permissions asked are <see cref=\"{permsRef}\"/>.");
        using (w.Braced($"public interface {package.PolicyType}<TActor>"))
        {
            w.DocSummary("Whether the request's actor may have its permission.");
            w.Line($"{TaskType}<bool> AllowsAsync({Runtime("PermissionRequest<TActor>")} request, {CancellationType} cancellationToken);");
        }
    }

    /// <summary>The permission list of a CRUD-only package under <c>api.guard: required</c> (no declared operations).</summary>
    protected virtual void WriteCrudPermissionsService(CsWriter w, OperationPackage package)
    {
        w.DocSummary(
            $"GENERATED — the derived CRUD permissions package \"{PackageLabel(package)}\"'s guarded routes ask",
            $"<see cref=\"{package.PolicyType}{{TActor}}\"/> about.");
        using (w.Braced($"public static class {package.ServiceType}"))
        {
            w.DocSummary("The permissions the package's guarded routes ask, in model order.");
            w.Line("public static readonly global::System.Collections.Generic.IReadOnlyList<string> Permissions =");
            using (w.Hanging()) w.Line($"[{string.Join(", ", package.Permissions.Select(Literal))}];");
        }
    }

    /// <summary>The service: asks the policy, then calls the body.</summary>
    protected virtual void WriteService(CsWriter w, OperationPackage package, GenContext ctx, string ns)
    {
        var bodies = package.BodiesType + "<TActor>";
        var policy = package.PolicyType + "<TActor>";
        var hasOpPolicy = package.OperationPermissions.Count > 0;
        w.DocSummary(
            $"GENERATED — package \"{PackageLabel(package)}\"'s declared operations: each asks the policy (401 with no actor, 403 when it refuses),",
            "then calls its body. A @public operation asks nothing.");
        using (w.Braced($"public class {package.ServiceType}<TActor>"))
        {
            w.Line($"private readonly {bodies} _bodies;");
            if (hasOpPolicy) w.Line($"private readonly {policy} _policy;");
            w.Blank();
            w.DocSummary("The permissions the package asks, in declaration order.");
            w.Line("public static readonly global::System.Collections.Generic.IReadOnlyList<string> Permissions =");
            using (w.Hanging()) w.Line($"[{string.Join(", ", package.Permissions.Select(Literal))}];");
            w.Blank();
            foreach (var op in package.Operations)
            {
                w.Line($"private static readonly global::System.Collections.Generic.IReadOnlySet<string> {op.MemberName}Errors =");
                using (w.Hanging()) w.Line($"new global::System.Collections.Generic.HashSet<string>(global::System.StringComparer.Ordinal) {Items(op.Errors)};");
            }
            w.Blank();
            w.DocSummary("The service over the project's bodies" + (hasOpPolicy ? " and policy." : "."));
            using (w.Braced(hasOpPolicy
                ? $"public {package.ServiceType}({bodies} bodies, {policy} policy)"
                : $"public {package.ServiceType}({bodies} bodies)"))
            {
                w.Line("_bodies = bodies;");
                if (hasOpPolicy) w.Line("_policy = policy;");
            }
            foreach (var op in package.Operations)
            {
                w.Blank();
                WriteOperation(w, op, ctx, ns);
            }
            if (hasOpPolicy)
            {
                w.Blank();
                w.DocSummary("Ask the policy; refuse with 401 <c>unauthenticated</c> (no actor) or 403 <c>forbidden</c> when it says no.");
                using (w.Braced($"protected virtual async {TaskType} CheckAsync(string permission, TActor? actor, object? key, object? input, {CancellationType} cancellationToken)"))
                {
                    w.Line($"if (!await _policy.AllowsAsync(new {Runtime("PermissionRequest<TActor>")}(permission, actor, key, input), cancellationToken))");
                    using (w.Hanging()) w.Line($"throw {Runtime("ServiceRefusal")}.Denied(actor);");
                }
            }
        }
    }

    /// <summary>One operation's service method.</summary>
    protected virtual void WriteOperation(CsWriter w, DeclaredOperation op, GenContext ctx, string ns)
    {
        var args = new List<string>();
        var bodyArgs = new List<string>();
        if (op.Keyed) { args.Add($"{op.KeyType} key"); bodyArgs.Add("key"); }
        if (op.Input is not null) { args.Add($"{TypeOf(op.Input, ctx, ns)} input"); bodyArgs.Add("input"); }
        if (op.Many) { args.Add("global::System.Collections.Generic.IReadOnlyDictionary<string, string> query"); bodyArgs.Add("query"); }
        args.Add("TActor? actor");
        args.Add($"{CancellationType} cancellationToken = default");
        var key = op.Keyed ? "key" : "null";
        bodyArgs.Add($"new {Runtime("BodyContext<TActor>")}(actor, {key}, {op.MemberName}Errors, cancellationToken)");

        w.DocSummary(op.Permission is null
            ? $"operation.{op.Kind} \"{op.Name}\" (@public): calls its body."
            : $"operation.{op.Kind} \"{op.Name}\": asks the policy for \"{op.Permission}\", then calls its body.");
        using (w.Braced($"public virtual async {ResultType(op, ctx, ns)} {op.MemberName}Async({string.Join(", ", args)})"))
        {
            if (TimersSettings.Of(ctx.Root).Generate)
            {
                var owner = op.Target?.ResolutionKey() ?? op.Node.Parent?.ResolutionKey() ?? op.Node.ResolutionKey();
                w.Line($"using var __t = {Runtime("CallTimers")}.OpenLayer({Literal(owner)}, {Literal(op.Name)});");
                w.Line("try");
                using (w.Braced(""))
                {
                    if (op.Permission is not null)
                        w.Line($"await CheckAsync({Literal(op.Permission)}, actor, {key}, {(op.Input is not null ? "input" : "null")}, cancellationToken);");
                    var call = $"_bodies.{op.MemberName}Async({string.Join(", ", bodyArgs)})";
                    w.Line(HasResult(op) ? $"return await {call};" : $"await {call};");
                }
                w.Line("catch (global::System.Exception __e)");
                using (w.Braced(""))
                {
                    w.Line($"if (__e is not {Runtime("ServiceRefusal")} {{ Status: < 500 }}) __t.Fail();");
                    w.Line("throw;");
                }
            }
            else
            {
                if (op.Permission is not null)
                    w.Line($"await CheckAsync({Literal(op.Permission)}, actor, {key}, {(op.Input is not null ? "input" : "null")}, cancellationToken);");
                var call = $"_bodies.{op.MemberName}Async({string.Join(", ", bodyArgs)})";
                w.Line(HasResult(op) ? $"return await {call};" : $"await {call};");
            }
        }
    }

    // ---- pieces -----------------------------------------------------------------------------------
    // One overridable method each (ADR-0063 item 7). Not a stability contract.

    /// <summary>The writer the file is written on.</summary>
    protected virtual CsWriter NewWriter() => new();

    /// <summary>The generated-file marker, the nullable context and the helper runtime's using.</summary>
    protected virtual void WriteFileHeader(CsWriter w)
    {
        w.GeneratedFileHeader("service-generator");
        w.Using(HelperRuntimeNamespace);
    }

    /// <summary>The namespace a package's file is written in: its package's binding, claimed for the service class.</summary>
    protected virtual string Namespace(GenContext ctx, OperationPackage package, string cls)
    {
        var ns = PackageBindingResolver.Resolve(ctx.Config, package.Package.Length == 0 ? null : package.Package, cls, fallbackContext: package.Api.Name);
        ctx.Claim($"the C# namespace {ns}", cls, package.Api.ResolutionKey(),
            "map the packages to distinct namespaces (csharp.packageNamespaces, or GenConfig.PackageNamespaces), or rename one");
        return ns;
    }

    /// <summary>A helper-runtime type: named bare, through the file's using of the helper runtime.</summary>
    protected static string Runtime(string type) => type;

    /// <summary>How the file names a model type: bare in its own namespace, else <c>global::</c>-qualified.</summary>
    protected static string TypeOf(MetaData obj, GenContext ctx, string ns) =>
        ValueObjectNames.TypeRef(obj, ctx.Root, ctx.Config, ns);

    /// <summary>Whether the operation answers a value (else 204).</summary>
    protected static bool HasResult(DeclaredOperation op) => !op.AnswersNothing;

    /// <summary>The awaited type of a body and service method.</summary>
    protected static string ResultType(DeclaredOperation op, GenContext ctx, string ns)
    {
        if (op.Output is null) return op.AnswersNothing ? TaskType : $"{TaskType}<object?>";
        var output = TypeOf(op.Output, ctx, ns);
        return op.Many
            ? $"{TaskType}<global::System.Collections.Generic.IReadOnlyList<{output}>>"
            : $"{TaskType}<{output}>";
    }

    private static string PackageLabel(OperationPackage package) => package.Package.Length == 0 ? "(root)" : package.Package;

    // A collection initializer: { "a", "b" }, or { } when empty.
    private static string Items(IReadOnlyList<string> values) =>
        values.Count == 0 ? "{ }" : "{ " + string.Join(", ", values.Select(Literal)) + " }";

    private static string Literal(string value) => $"\"{CSharpNaming.CSharpStringLiteral(value)}\"";
}
