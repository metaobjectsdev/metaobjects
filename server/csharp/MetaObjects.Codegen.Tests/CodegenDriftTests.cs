using MetaObjects.Cli;
using MetaObjects.Codegen;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Codegen.Tests;

/// <summary>
/// `dotnet meta verify --codegen` drift logic (ADR-0021 D2, C# port of the TS
/// codegen-drift reference). Regenerates the default suite IN MEMORY (no temp tree) and
/// diffs it against the committed output under the real out dir. A fresh regen
/// that matches is clean; a mutated / missing / extra committed file is drift.
/// Crucially: the real out dir is never touched, and nothing is written anywhere.
/// </summary>
public sealed class CodegenDriftTests : IDisposable
{
    private readonly string _tmp = Path.Combine(Path.GetTempPath(), "meta-codegen-drift-" + Guid.NewGuid().ToString("N"));
    private string MetaDir => Path.Combine(_tmp, "metaobjects");
    private string OutDir => Path.Combine(_tmp, "generated");

    private const string Metadata = """
    { "metadata.root": { "package": "acme", "children": [
      { "object.entity": { "name": "Subscriber", "children": [
        { "source.rdb": { "@table": "subscribers" } },
        { "field.long":   { "name": "id" } },
        { "field.string": { "name": "email", "@required": true } },
        { "identity.primary": { "@fields": "id" } }
      ]}}
    ]}}
    """;

    public CodegenDriftTests()
    {
        Directory.CreateDirectory(MetaDir);
        File.WriteAllText(Path.Combine(MetaDir, "meta.acme.json"), Metadata);
    }

    public void Dispose() { try { Directory.Delete(_tmp, recursive: true); } catch { } }

    // Was a hand-copied duplicate of the port's default suite, "kept in sync" by a source
    // comment only -- nothing asserted it. A generator added to the real list and
    // forgotten here is silently never drift-tested: a gate that loses coverage fails
    // nothing. So it was derived from that list -- and when opt-in codegen removed the
    // default suite, the anchor had to move rather than become a literal again.
    //
    // It moves UP, not sideways: the whole REGISTRY, which is strictly more coverage than
    // the nine that happened to be default. Two are excluded, each because it cannot run
    // from a bare fixture rather than because it is uninteresting:
    //   render-helper -- requires --template-root for its build-time drift gate
    //   template      -- a PRIMITIVE; real use supplies name/walk/template via config
    //   shared-model  -- publishes the metadata files its options name; a bare fixture names none
    private static readonly IReadOnlyList<string> ExcludedFromDrift = ["render-helper", "template", "shared-model"];

    private static readonly IReadOnlyList<string> DefaultNames =
        [.. GeneratorRegistry.Entries.Keys.Where(n => !ExcludedFromDrift.Contains(n))];

    private static IReadOnlyList<IGenerator> DefaultGenerators() => GeneratorRegistry.Resolve(DefaultNames);

    /// <summary>Generate the committed output exactly as `gen` would.</summary>
    private void Gen()
    {
        var load = MetaDataLoader.FromDirectory(MetaDir);
        Assert.Empty(load.Errors);
        var config = new GenConfig { OutDir = OutDir, Namespace = "Acme.Generated" };
        CodegenRunner.Run(config, load.Root, DefaultGenerators());
    }

    private sealed class Throws(Exception error) : IGenerator
    {
        public string Name => "throws";
        public IEnumerable<EmittedFile> Generate(GenContext ctx) => throw error;
        public static bool AppliesTo(MetaObject entity, MetaRoot root) => true;
    }

    [Fact]
    public void Only_a_refusal_of_the_model_is_marked_as_one()
    {
        CodegenDrift.Result With(Exception error) => CodegenDrift.Compute(
            new GenConfig { OutDir = OutDir, Namespace = "Acme.Generated" },
            MetaDataLoader.FromDirectory(MetaDir).Root, [new Throws(error)]);

        var refused = With(new ModelRefusedException("two objects map to one file"));
        Assert.Contains("two objects map to one file", refused.Error);
        Assert.True(refused.ModelRefused);
        var broken = With(new InvalidOperationException("a setting is missing"));
        Assert.Contains("a setting is missing", broken.Error);
        Assert.False(broken.ModelRefused);
    }

    private CodegenDrift.Result RunDrift()
    {
        var load = MetaDataLoader.FromDirectory(MetaDir);
        Assert.Empty(load.Errors);
        var config = new GenConfig { OutDir = OutDir, Namespace = "Acme.Generated" };
        return CodegenDrift.Compute(config, load.Root, DefaultGenerators());
    }

    [Fact]
    public void Committed_output_matching_fresh_regen_is_clean()
    {
        Gen();

        var drift = RunDrift();
        Assert.True(drift.Clean, string.Join("; ", drift.Lines));
        Assert.Empty(drift.DriftedFiles);
        Assert.Null(drift.Error);
    }

    [Fact]
    public void Mutated_committed_file_is_drift_and_named()
    {
        Gen();

        // Hand-edit a committed generated file — must surface as content drift.
        var entity = Path.Combine(OutDir, "Subscriber.g.cs");
        File.AppendAllText(entity, "\n// hand edit\n");

        var drift = RunDrift();
        Assert.False(drift.Clean);
        Assert.Contains(drift.DriftedFiles, f => f.EndsWith("Subscriber.g.cs"));
        Assert.Contains(drift.Lines, l => l.Contains("Subscriber.g.cs"));
    }

    [Fact]
    public void Missing_committed_file_is_drift()
    {
        Gen();
        File.Delete(Path.Combine(OutDir, "Subscriber.g.cs"));

        var drift = RunDrift();
        Assert.False(drift.Clean);
        Assert.Contains(drift.DriftedFiles, f => f.EndsWith("Subscriber.g.cs"));
    }

    [Fact]
    public void Extra_committed_file_is_drift()
    {
        Gen();
        // A stray generated-looking file the regen would not emit.
        File.WriteAllText(Path.Combine(OutDir, "Stray.g.cs"), "// <auto-generated/>\n");

        var drift = RunDrift();
        Assert.False(drift.Clean);
        Assert.Contains(drift.DriftedFiles, f => f.EndsWith("Stray.g.cs"));
    }

    [Fact]
    public void No_committed_output_dir_reports_every_file_a_regen_would_emit()
    {
        var drift = RunDrift();
        Assert.Null(drift.Error);
        Assert.False(drift.Clean);
        Assert.NotEmpty(drift.Lines);
        Assert.All(drift.Lines, l => Assert.StartsWith("+ ", l));
    }

    [Fact]
    public void Drift_run_never_writes_to_the_real_out_dir()
    {
        Gen();

        // Snapshot the committed out dir (relative path + content hash).
        var before = SnapshotDir(OutDir);

        // A drift run (with a mutation present) must touch ONLY temp, never OutDir.
        File.AppendAllText(Path.Combine(OutDir, "Subscriber.g.cs"), "\n// edit\n");
        var afterMutation = SnapshotDir(OutDir);
        RunDrift();
        var afterDrift = SnapshotDir(OutDir);

        // The drift computation itself changed nothing on disk under OutDir.
        Assert.Equal(afterMutation, afterDrift);
        // (sanity: our own mutation is the only delta vs the pristine snapshot)
        Assert.NotEqual(before, afterMutation);
    }

    [Fact]
    public void Verify_renders_in_memory_and_leaves_no_temp_files_behind()
    {
        // ADR-0064 / drive wear: the drift gate compares rendered bytes with disk in memory. It must
        // never create a rendered tree (or any meta-verify-codegen-* directory) under the temp dir.
        Gen();
        var tempRoot = Path.GetTempPath();
        // The temp dir is shared with every other process on the machine (an older Node `meta` CLI
        // also makes `meta-verify-codegen-<6 chars>` entries there). Only this port's own naming
        // (CodegenDrift: "meta-verify-codegen-" + Guid "N", 32 lowercase hex) is under test.
        var before = OwnVerifyTempEntries(tempRoot).ToHashSet();
        var result = RunDrift();
        var after = OwnVerifyTempEntries(tempRoot).ToHashSet();
        Assert.True(result.Clean);
        Assert.Equal(before, after);
        Assert.Empty(OwnVerifyTempEntries(tempRoot).Except(before));
    }

    private static IEnumerable<string> OwnVerifyTempEntries(string tempRoot) =>
        Directory.EnumerateFileSystemEntries(tempRoot, "meta-verify-codegen-*")
            .Where(p => System.Text.RegularExpressions.Regex.IsMatch(
                Path.GetFileName(p), "^meta-verify-codegen-[0-9a-f]{32}$"));

    private static Dictionary<string, string> SnapshotDir(string dir)
    {
        var snap = new Dictionary<string, string>(StringComparer.Ordinal);
        if (!Directory.Exists(dir)) return snap;
        foreach (var f in Directory.EnumerateFiles(dir, "*", SearchOption.AllDirectories))
            snap[Path.GetRelativePath(dir, f)] = File.ReadAllText(f);
        return snap;
    }
}
