// GuardedRoutesCompileTests — Roslyn compile gate under `api.guard: required` (ADR-0066 Amendment 1).
//
// 1. Generates from the shared cross-port fitness corpus (18 entities, projections, reports,
//    M:N traversals, 5-entity TPH hierarchy) under `api.guard: required` in BOTH flat and package
//    layouts, compiles every emitted file — routes and service policy included — with a minimal
//    policy + actor mount, and asserts zero compile errors.
// 2. Negative compile test: calling Map<Entity>Routes() without supplying actorOf under
//    `api.guard: required` MUST fail to compile (proving the compile-time guard guarantee).
// 3. Ejected copy test: ejecting `routes` + `service` + `filter-allowlist` under `api.guard: required`
//    emits guarded routes that compile against the owned Codegen.Runtime with zero MetaObjects references.

using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class GuardedRoutesCompileTests
{
    private const string GeneratedNamespace = "MetaObjects.GuardedCompile.Generated";

    private static MetaRoot LoadFitnessGuarded()
    {
        var result = new MetaDataLoader().Load([new FileSource(CorpusPaths.FitnessMetadata)]);
        Assert.Empty(result.Errors);
        result.Root.PhysicalNaming = CorpusPaths.Naming;
        result.Root.WireFormat = CorpusPaths.Wire;
        result.Root.Api = result.Root.Api with { Guard = ApiGuardMode.Required };
        return result.Root;
    }

    private static List<MetadataReference> AspNetReferences()
    {
        var byFileName = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var r in DbContextCompileTests.BuildReferences().OfType<PortableExecutableReference>())
            if (r.FilePath is { } p) byFileName[Path.GetFileName(p)] = p;
        var aspNetDir = Path.GetDirectoryName(typeof(Microsoft.AspNetCore.Http.IQueryCollection).Assembly.Location)!;
        foreach (var dll in Directory.GetFiles(aspNetDir, "*.dll"))
            byFileName[Path.GetFileName(dll)] = dll;
        byFileName[Path.GetFileName(typeof(Microsoft.AspNetCore.Builder.WebApplication).Assembly.Location)] =
            typeof(Microsoft.AspNetCore.Builder.WebApplication).Assembly.Location;
        return byFileName.Values.Select(p => (MetadataReference)MetadataReference.CreateFromFile(p)).ToList();
    }

    private static List<Diagnostic> Compile(IEnumerable<(string Path, string Content)> sources, IEnumerable<MetadataReference> refs)
    {
        var parse = new CSharpParseOptions(LanguageVersion.CSharp12);
        var trees = sources.Select(s => CSharpSyntaxTree.ParseText(s.Content, parse, path: s.Path)).ToList();
        var comp = CSharpCompilation.Create(
            "guarded_compile_" + Guid.NewGuid().ToString("N"),
            trees, refs,
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, nullableContextOptions: NullableContextOptions.Enable));
        return comp.GetDiagnostics().Where(d => d.Severity == DiagnosticSeverity.Error).ToList();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Fitness_corpus_under_api_guard_required_compiles_with_zero_errors(bool packageLayout)
    {
        var root = LoadFitnessGuarded();
        var generators = new IGenerator[]
        {
            new EntityGenerator(),
            new DbContextGenerator(),
            new FilterAllowlistGenerator(),
            new ServiceGenerator(),
            new RoutesGenerator(),
            new NamesGenerator(),
        };
        var ctx = new GenContext
        {
            Entities = root.Objects(),
            Root = root,
            Generators = generators,
            Config = new GenConfig
            {
                OutDir = "/unused",
                Namespace = GeneratedNamespace,
                ColumnNamingStrategy = CorpusPaths.Naming.Columns,
                IncludeNames = true,
                OutputLayout = packageLayout ? OutputLayout.Package : OutputLayout.Flat,
                PackageNamespacesFromMetadata = packageLayout,
            },
        };
        var files = generators.SelectMany(g => g.Generate(ctx)).ToList();
        Assert.Contains(files, f => f.Path.EndsWith("FitnessService.g.cs", StringComparison.Ordinal));
        Assert.Contains(files, f => f.Path.EndsWith("ProgramRoutes.g.cs", StringComparison.Ordinal));

        var ns = packageLayout ? "Fitness" : GeneratedNamespace;
        var caller = $$"""
            #nullable enable
            using System.Threading;
            using System.Threading.Tasks;
            using Microsoft.AspNetCore.Http;
            using Microsoft.AspNetCore.Routing;
            using MetaObjects.AspNetCore;
            using {{ns}};

            namespace GuardedCaller;

            public sealed record User(string Name);

            public sealed class Policy : IFitnessPolicy<User>
            {
                public Task<bool> AllowsAsync(PermissionRequest<User> request, CancellationToken ct) =>
                    Task.FromResult(request.Actor is not null);
            }

            public static class Mount
            {
                public static void Wire(IEndpointRouteBuilder app) =>
                    app.MapProgramRoutes<User>(_ => null, "/api");
            }
            """;

        var errors = Compile(files.Select(f => (f.Path, f.Content)).Append(("Caller.cs", caller)), AspNetReferences());
        Assert.True(errors.Count == 0,
            $"guarded fitness corpus (packageLayout={packageLayout}) failed to compile ({errors.Count} error(s)):\n" +
            string.Join("\n", errors.Select(e => e.ToString())));
    }

    [Fact]
    public void Calling_guarded_MapRoutes_without_actorOf_fails_to_compile()
    {
        var root = LoadFitnessGuarded();
        var generators = new IGenerator[]
        {
            new EntityGenerator(),
            new DbContextGenerator(),
            new FilterAllowlistGenerator(),
            new ServiceGenerator(),
            new RoutesGenerator(),
            new NamesGenerator(),
        };
        var ctx = new GenContext
        {
            Entities = root.Objects(),
            Root = root,
            Generators = generators,
            Config = new GenConfig
            {
                OutDir = "/unused",
                Namespace = GeneratedNamespace,
                ColumnNamingStrategy = CorpusPaths.Naming.Columns,
                IncludeNames = true,
            },
        };
        var files = generators.SelectMany(g => g.Generate(ctx)).ToList();

        // Missing actorOf argument (old unguarded call shape) MUST fail at compile time.
        var badCaller = $$"""
            #nullable enable
            using Microsoft.AspNetCore.Routing;
            using {{GeneratedNamespace}};

            namespace GuardedCaller;

            public static class BadMount
            {
                public static void Wire(IEndpointRouteBuilder app) => app.MapProgramRoutes("/api");
            }
            """;

        var errors = Compile(files.Select(f => (f.Path, f.Content)).Append(("BadCaller.cs", badCaller)), AspNetReferences());
        Assert.NotEmpty(errors);
        Assert.Contains(errors, d => d.Location.GetLineSpan().Path == "BadCaller.cs" && d.Id is "CS0411" or "CS7036" or "CS1503");
    }

    [Fact]
    public void Ejected_routes_and_service_under_api_guard_required_compile_against_owned_runtime()
    {
        var root = LoadFitnessGuarded();
        var ownedRoutes = EjectedGeneratorsAloneTests.EjectAlone("routes").Generator;
        var ownedService = EjectedGeneratorsAloneTests.EjectAlone("service").Generator;
        var ownedAllowlist = EjectedGeneratorsAloneTests.EjectAlone("filter-allowlist").Generator;
        var generators = new IGenerator[]
        {
            new EntityGenerator(),
            new DbContextGenerator(),
            ownedAllowlist,
            ownedService,
            ownedRoutes,
            new NamesGenerator(),
        };
        var ctx = new GenContext
        {
            Entities = root.Objects(),
            Root = root,
            Generators = generators,
            Config = new GenConfig
            {
                OutDir = "/unused",
                Namespace = GeneratedNamespace,
                ColumnNamingStrategy = CorpusPaths.Naming.Columns,
                IncludeNames = true,
            },
        };
        var files = generators.SelectMany(g => g.Generate(ctx)).ToList();
        const string implicitUsings =
            "global using global::System;\n" +
            "global using global::System.Collections.Generic;\n" +
            "global using global::System.IO;\n" +
            "global using global::System.Linq;\n" +
            "global using global::System.Threading;\n" +
            "global using global::System.Threading.Tasks;\n";
        var ownedRuntime = HelperRuntime.Files.Select(f => ($"codegen/runtime/{f}", HelperRuntime.OwnedReference(f)));

        var errors = Compile(
            files.Select(f => (f.Path, f.Content)).Concat(ownedRuntime).Append(("GlobalUsings.g.cs", implicitUsings)),
            HelperRuntimeTests.ReferencesWithoutMetaObjects());
        Assert.True(errors.Count == 0,
            $"ejected guarded routes + service failed to compile against owned runtime ({errors.Count} error(s)):\n" +
            string.Join("\n", errors.Select(e => e.ToString())));
    }
}
