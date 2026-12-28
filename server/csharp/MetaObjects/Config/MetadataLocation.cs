// Where a command's metadata comes from: the one ladder every C# entry point uses.
//
// `dotnet meta gen`/`verify`/`docs` and an ejected codegen/Program.cs (via
// MetaObjects.Codegen.CodegenCli) all resolve metadata through Resolve below. It lives in
// the core package because an ejected project references only MetaObjects.Codegen, never
// MetaObjects.Cli; while the ladder lived in the CLI, the owned runner loaded a bare
// directory and lost `.metaobjects/config.json`'s `libraries`, so a project that opts
// into a library could not regenerate at all once it ejected a generator.

using MetaObjects.Loader;
using MetaObjects.Meta;

namespace MetaObjects.Config;

/// <summary>
/// The metadata-location ladder's result: always a directory (the explicit argument, or
/// the single declared source), and — when resolution went through
/// <c>.metaobjects/config.json</c> rather than an explicit argument — the ladder's own
/// already-resolved, <c>_pending</c>-excluded file list too. <see cref="Load"/> uses that
/// list when present: <c>FromDirectory</c> would re-walk the tree AND include
/// <c>_pending</c> drafts, since only <see cref="SourceResolver"/> turns that exclusion on.
/// </summary>
/// <param name="Naming">
/// ADR-0058 — the project's physical-naming rules, read from the SAME
/// <c>.metaobjects/config.json</c> this location came from (or the default when there is
/// none). <see cref="Load"/> sets it on the loaded root, so every resolver (codegen, the
/// runtime, verify) agrees with the project's config without being passed a strategy value.
/// </param>
/// <param name="Wire">
/// ADR-0019 Amendment 2 — the project's wire-format setting from the same file (null: the
/// native default). <see cref="Load"/> sets it on the loaded root for codegen.
/// </param>
/// <param name="OutDir">
/// The generated-code directory the project declared (<c>csharp.outDir</c> in the same
/// file), absolute; null when it declared none. An explicit <c>--out</c> takes precedence.
/// </param>
/// <param name="Providers">
/// <c>csharp.providers</c>, already instantiated (null/empty: the core vocabulary only). Every
/// loader entry point composes its registry from these via <see cref="Registry"/>.
/// </param>
/// <param name="Imports">
/// FR-023 — the project's resolved metadata dependencies, read from the same file at EVERY rung of
/// the ladder (the explicit directory included). Their committed snapshots load FIRST, ahead of
/// <see cref="Directory"/>'s own files; <see cref="Load"/> records what was imported on the loaded root.
/// Null for a caller that builds a location by hand and names no project.
/// </param>
public sealed record ResolvedMetadata(
    string Directory, IReadOnlyList<string>? Files, IReadOnlyList<string> Libraries, PhysicalNaming Naming,
    WireFormat? Wire = null, string? OutDir = null, ImportScope? Imports = null, string? Namespace = null,
    IReadOnlyList<IMetaDataTypeProvider>? Providers = null)
{
    /// <summary>The registry this metadata loads against: the core providers plus the project's
    /// <c>csharp.providers</c>. Hosts that load by hand can pass it to <c>MetaDataLoader.FromDirectory</c>.</summary>
    public TypeRegistry Registry() => Provider.ComposeRegistry(ProviderLoader.Compose(Providers));

    /// <summary>The project's enum storage defaults (<c>enums</c> in config.json), set on the loaded
    /// root by <see cref="Load"/>. An init property, not a positional parameter, so the record's
    /// constructor and <c>Deconstruct</c> keep the signatures they had.</summary>
    public EnumDefaults? Enums { get; init; }

    /// <summary>The absolute paths of the project's reference files (<c>{ "path": ..., "reference": true }</c>
    /// sources), a subset of <see cref="Files"/>. <see cref="Load"/> records the nodes only they declare on
    /// the root (<see cref="MetaRoot.ReferenceNodes"/>), which every generator skips.</summary>
    public IReadOnlySet<string>? ReferenceFiles { get; init; }

    /// <summary>ADR-0066 — the project's business-rules settings (<c>rules</c> and <c>verify</c> in config.json); null when no config was read.</summary>
    public RulesSettings? Rules { get; init; }

    /// <summary>The project's <c>api</c> block, set on the loaded root by <see cref="Load"/>.</summary>
    public ApiSettings? Api { get; init; }

    /// <summary>The project's <c>timers</c> block, set on the loaded root by <see cref="Load"/>.</summary>
    public TimersSettings? Timers { get; init; }

    /// <summary>ADR-0072 — whether the project sets <c>tenancy</c>, set on the loaded root by <see cref="Load"/>.</summary>
    public bool TenancySet { get; init; }

    /// <summary>Load this metadata, with the project's <c>libraries</c>, and set the loaded
    /// root's <see cref="MetaRoot.PhysicalNaming"/> from <see cref="Naming"/> (ADR-0058) and its
    /// <see cref="MetaRoot.WireFormat"/> from <see cref="Wire"/>.</summary>
    public LoadResult Load(bool strict = false)
    {
        if (Imports is { ImportedPackages.Count: > 0 })
        {
            IReadOnlyList<IMetaDataSource> localSources = [];
            if (Files is { } ownFiles) localSources = ownFiles.Select(f => (IMetaDataSource)new FileSource(f)).ToList();
            else { try { localSources = new DirectorySource(Directory).Expand().Cast<IMetaDataSource>().ToList(); } catch { } }
            if (Imports.FindUnownedPackage(localSources, Registry()) is { } refusal)
            {
                var emptyRoot = new MetaRoot(new TypeId(MetaObjects.Shared.BaseTypes.TYPE_METADATA, MetaObjects.Shared.BaseTypes.SUBTYPE_ROOT), "") { ImportScope = Imports };
                return new LoadResult(emptyRoot, Array.Empty<string>(), new[] { refusal }, "error");
            }
        }

        var leading = Imports?.Sources();
        var result = Files is { } files
            ? MetaDataLoader.FromUris(
                files.Select(f => new Uri(f)).ToList(), Registry(), Libraries, leading, strict)
            : MetaDataLoader.FromDirectory(
                Directory, Registry(), Libraries, leading, strict: strict);
        result.Root.PhysicalNaming = Naming;
        result.Root.WireFormat = Wire ?? WireFormat.Default;
        result.Root.Api = Api ?? ApiSettings.Default;
        result.Root.Timers = Timers ?? TimersSettings.Default;
        result.Root.TenancySet = TenancySet;
        result.Root.EnumDefaults = Enums ?? EnumDefaults.Default;
        result.Root.Rules = Rules ?? RulesSettings.Default;
        if (ReferenceFiles is { Count: > 0 } referenceFiles && result.Errors.Count == 0)
        {
            result.Root.ReferenceNodes = ReferenceSources.NodesOf(result.Root, referenceFiles, out var referenceRefusal);
            if (referenceRefusal is not null) return result with { Errors = [referenceRefusal], State = "error" };
        }
        if (Imports is null) return result;

        result.Root.ImportScope = Imports;
        return result;
    }
}

/// <summary>A metadata location this port cannot load, stated for the user.</summary>
public sealed class MetadataLocationException(string message) : Exception(message);

public static class MetadataLocation
{
    /// <summary><c>csharp.providers</c> from <paramref name="cfg"/>, instantiated; null when none are declared.</summary>
    internal static IReadOnlyList<IMetaDataTypeProvider>? LoadProviders(NeutralConfig? cfg) =>
        cfg is { Providers.Count: > 0 } ? ProviderLoader.Load(cfg.Providers) : null;

    /// <summary>
    /// The project a metadata directory belongs to: its PARENT, the directory holding
    /// <c>metaobjects/</c> and <c>.metaobjects/</c>.
    /// </summary>
    public static string ProjectRootFor(string metadataDir) =>
        Path.GetDirectoryName(Path.GetFullPath(metadataDir)) ?? System.IO.Directory.GetCurrentDirectory();

    /// <summary>
    /// The <c>.metaobjects/config.json</c> of the project holding an explicit metadata
    /// directory: the nearest ancestor from <see cref="ProjectRootFor"/> up that carries one,
    /// searched no further than the repository root (a directory containing <c>.git</c>), so
    /// <c>dotnet meta gen /repo/model/catalog</c> reads <c>/repo/.metaobjects/config.json</c>,
    /// as the Maven plugin does. Null when no such ancestor exists.
    /// </summary>
    internal static NeutralConfig? ConfigFor(string metadataDir, bool validateNaming = true)
    {
        for (var dir = new DirectoryInfo(ProjectRootFor(metadataDir)); dir is not null; dir = dir.Parent)
        {
            if (NeutralConfig.Read(dir.FullName, validateNaming) is { } cfg) return cfg;
            var git = Path.Combine(dir.FullName, ".git");
            if (System.IO.Directory.Exists(git) || File.Exists(git)) break;
        }
        return null;
    }

    /// <summary>
    /// The port-neutral config that declares a run's dependencies: that of the project holding an
    /// explicit <paramref name="metadataDir"/>, else <paramref name="cwd"/>'s. Null when there is none, which
    /// declares no dependencies. Unlike <see cref="Resolve"/> it verifies no snapshot, so the upstream check
    /// can report on a project whose snapshot is stale or not yet synced.
    /// </summary>
    public static NeutralConfig? ProjectConfig(string? metadataDir, string cwd) =>
        metadataDir is not null ? ConfigFor(metadataDir) : NeutralConfig.Read(cwd);

    /// <summary>
    /// Resolve where metadata lives. An explicit <paramref name="metadataDir"/> is used as
    /// given; otherwise <paramref name="cwd"/>'s <c>.metaobjects/config.json</c>
    /// <c>sources</c> (or the default directory) decides. <c>libraries</c> and
    /// <c>dependencies</c> are read from the port-neutral config on BOTH paths — for an explicit
    /// directory, from the project that holds it. Throws <see cref="MetaModelException"/> for a malformed config or an
    /// unresolvable source, and <see cref="MetadataLocationException"/> for a source shape
    /// this port's loader cannot take (several sources, or a file).
    /// </summary>
    public static ResolvedMetadata Resolve(string? metadataDir, string cwd) => Resolve(metadataDir, cwd, validateNaming: true);

    /// <summary>As <see cref="Resolve(string?, string)"/>, leaving a <c>naming</c> value this
    /// process has no strategy for to resolution when <paramref name="validateNaming"/> is false
    /// (see <see cref="NeutralConfig.Read(string, bool)"/>).</summary>
    public static ResolvedMetadata Resolve(string? metadataDir, string cwd, bool validateNaming)
    {
        if (metadataDir is not null)
        {
            var explicitCfg = ConfigFor(metadataDir, validateNaming);
            var explicitLibs = explicitCfg?.Libraries ?? Array.Empty<string>();
            var explicitNaming = explicitCfg?.Naming ?? PhysicalNaming.Default;
            // No config found means no project to read a lock from: nothing is imported.
            var explicitImports = explicitCfg is null ? ImportScope.None : ImportScope.Resolve(explicitCfg.ConfigDir, explicitCfg);
            return new ResolvedMetadata(
                metadataDir, null, explicitLibs, explicitNaming, explicitCfg?.Wire, explicitCfg?.OutDir, explicitImports, explicitCfg?.Namespace, LoadProviders(explicitCfg)) { Enums = explicitCfg?.Enums, Rules = explicitCfg?.Rules, Api = explicitCfg?.Api, Timers = explicitCfg?.Timers, TenancySet = explicitCfg?.TenancySet ?? false };
        }

        var cfg = NeutralConfig.Read(cwd, validateNaming);
        var specs = cfg?.Sources ?? Array.Empty<IReadOnlyDictionary<string, string>>();
        var libraries = cfg?.Libraries ?? Array.Empty<string>();
        var naming = cfg?.Naming ?? PhysicalNaming.Default;
        var wire = cfg?.Wire;
        var imports = ImportScope.Resolve(cwd, cfg);

        if (specs.Count == 0)
        {
            // No declared sources: resolve the DEFAULT directory through the same ladder
            // the shared conformance corpus gates (ERR_COLLECTION_NOT_FOUND when absent).
            var defaultFiles = SourceResolver.ResolveCollection(cwd);
            return new ResolvedMetadata(Path.Combine(cwd, NeutralConfig.DefaultMetadataDir), defaultFiles, libraries, naming, wire, cfg?.OutDir, imports, cfg?.Namespace, LoadProviders(cfg)) { Enums = cfg?.Enums, Rules = cfg?.Rules, Api = cfg?.Api, Timers = cfg?.Timers, TenancySet = cfg?.TenancySet ?? false };
        }

        var hasReference = specs.Any(sp => sp.ContainsKey(SourceResolver.SourceKeyReference));
        if (specs.Count > 1 && hasReference)
        {
            // Reference sources load through the resolved FILE list into the one root, so several
            // sources are fine here; the directory is the first ordinary source (what a Files-less
            // caller would have walked), and only the ordinary sources' files are the project's own.
            var resolvedFiles = SourceResolver.ResolveSourceFiles(cwd, specs);
            var firstOrdinary = specs.FirstOrDefault(sp => !sp.ContainsKey(SourceResolver.SourceKeyReference) && sp.ContainsKey("path"));
            var dir = firstOrdinary is null ? cwd : Path.GetFullPath(Path.Combine(cwd, firstOrdinary["path"]));
            return new ResolvedMetadata(dir, resolvedFiles.Select(f => f.Path).ToList(), libraries, naming, wire, cfg?.OutDir, imports, cfg?.Namespace, LoadProviders(cfg))
            {
                Enums = cfg?.Enums, Rules = cfg?.Rules, Api = cfg?.Api, Timers = cfg?.Timers, TenancySet = cfg?.TenancySet ?? false,
                ReferenceFiles = resolvedFiles.Where(f => f.Reference).Select(f => f.Path).ToHashSet(StringComparer.Ordinal),
            };
        }

        if (specs.Count > 1)
        {
            // MetaDataLoader.FromDirectory takes ONE directory; refuse rather than load
            // just one of the declared sources. MetaDataLoader.Load(IReadOnlyList<IMetaDataSource>)
            // is the documented follow-up that lifts this.
            throw new MetadataLocationException(
                $"{cwd}: .metaobjects/config.json declares {specs.Count} metadata sources, but " +
                "this CLI's loader accepts only one directory at a time. Pass <metadataDir> explicitly, " +
                "or reduce \"sources\" to a single entry.");
        }

        // Exactly one declared source. ResolveSources validates it (ERR_SOURCE_KIND_UNSUPPORTED /
        // ERR_SOURCE_UNRESOLVED) and returns the `_pending`-excluded file list to load.
        var sourceFiles = SourceResolver.ResolveSourceFiles(cwd, specs);
        var files = sourceFiles.Select(f => f.Path).ToList();
        var rawPath = specs[0]["path"]; // present: ResolveSources would have thrown otherwise
        var resolved = Path.IsPathRooted(rawPath) ? rawPath : Path.GetFullPath(Path.Combine(cwd, rawPath));

        if (!System.IO.Directory.Exists(resolved))
        {
            // ResolveSources proved `resolved` exists, so it is a FILE, which
            // FromDirectory would fail on with an opaque ERR_UNKNOWN.
            throw new MetadataLocationException(
                $"{cwd}: .metaobjects/config.json's single \"sources\" entry (\"{rawPath}\") is a FILE, " +
                "but this CLI's loader only accepts a directory source. Pass <metadataDir> explicitly, or point " +
                "\"sources\" at the file's containing directory.");
        }

        return new ResolvedMetadata(resolved, files, libraries, naming, wire, cfg?.OutDir, imports, cfg?.Namespace, LoadProviders(cfg))
        {
            Enums = cfg?.Enums, Rules = cfg?.Rules, Api = cfg?.Api, Timers = cfg?.Timers, TenancySet = cfg?.TenancySet ?? false,
            ReferenceFiles = sourceFiles.Any(f => f.Reference) ? sourceFiles.Where(f => f.Reference).Select(f => f.Path).ToHashSet(StringComparer.Ordinal) : null,
        };
    }
}
