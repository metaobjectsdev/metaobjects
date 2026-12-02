// `gen` and the drift gate refuse emitted C# that does not parse (ERR_GEN_SYNTAX), before any write.

using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public sealed class EmittedCSharpSyntaxTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "meta-syntax-" + Guid.NewGuid().ToString("N"));
    private string Out => Path.Combine(_root, "out");
    public EmittedCSharpSyntaxTests() => Directory.CreateDirectory(_root);
    public void Dispose() { try { Directory.Delete(_root, recursive: true); } catch { } }

    private sealed class Emits(string name, params (string Path, string Content)[] files) : IGenerator
    {
        public string Name => name;
        public IEnumerable<EmittedFile> Generate(GenContext ctx) => files.Select(f => new EmittedFile(f.Path, f.Content));
    }

    private const string Good = "namespace A;\npublic sealed class Ok { public void M(int a, int b) { } }\n";
    private const string Unclosed = "namespace A;\npublic sealed class Bad {\n    public void M() { }\n";
    private const string TrailingComma = "namespace A;\npublic sealed class Bad2 {\n    public void M(int a,) { }\n}\n";

    private static LoadResult Load()
    {
        var result = new MetaDataLoader().Load([new FileSource(CorpusPaths.FitnessMetadata)]);
        Assert.Empty(result.Errors.Select(e => e.Code + ": " + e.Message));
        return result;
    }

    private static IReadOnlyList<string> FilesUnder(string dir) =>
        Directory.Exists(dir) ? [.. Directory.GetFiles(dir, "*", SearchOption.AllDirectories)] : [];

    [Fact]
    public void Gen_refuses_unparseable_csharp_naming_each_file_generator_and_position_and_writes_nothing()
    {
        var outcome = CodegenCli.RunGen(Load(), Out, "Acme.Generated", false,
            [new Emits("first", ("Ok.cs", Good)), new Emits("second", ("sub/Bad.cs", Unclosed), ("Bad2.cs", TrailingComma))], _root);

        Assert.False(outcome.Ok);
        var error = string.Join("\n", outcome.LoadErrors); 
        Assert.Contains("ERR_GEN_SYNTAX", error, StringComparison.Ordinal);
        Assert.Contains("sub/Bad.cs (generator \"second\") line 3:24: } expected", error, StringComparison.Ordinal);
        Assert.Contains("Bad2.cs (generator \"second\") line 3:25: Type expected", error, StringComparison.Ordinal);
        Assert.DoesNotContain("Ok.cs", error, StringComparison.Ordinal);
        // The valid file emitted before the broken ones was not written either.
        Assert.Empty(FilesUnder(Out));
    }

    [Fact]
    public void Valid_csharp_and_non_csharp_files_pass()
    {
        var outcome = CodegenCli.RunGen(Load(), Out, "Acme.Generated", false,
            [new Emits("g", ("Ok.cs", Good), ("notes.md", "namespace {{ not code"))], _root);

        Assert.True(outcome.Ok, string.Join("\n", outcome.LoadErrors));
        Assert.Equal(2, FilesUnder(Out).Count);
    }

    [Fact]
    public void The_drift_check_refuses_unparseable_csharp()
    {
        var load = Load();
        var config = new GenConfig { OutDir = Out, Namespace = "Acme.Generated" };
        CodegenRunner.Run(config, load.Root, [new EntityGenerator()]);

        var drift = CodegenDrift.Compute(config, load.Root, [new EntityGenerator(), new Emits("g", ("Bad.cs", Unclosed))]);

        Assert.False(drift.Clean);
        Assert.Contains("ERR_GEN_SYNTAX", drift.Error ?? string.Join("\n", drift.Lines), StringComparison.Ordinal);
    }
}
