// `dotnet meta gen` in a project without the metadata folder names the folder's full path
// and how to make it, and still exits with an error. Before the repair the run reached the
// codegen project and answered either a bare `ERR_UNKNOWN` (an explicit <metadataDir> that
// is not there) or the ladder's message without the folder's full path — the first-run trap
// `dotnet meta init` used to leave in place by not making the folder.

using MetaObjects.Cli;
using Xunit;

namespace MetaObjects.Cli.Tests;

public sealed class GenMissingMetadataFolderTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "meta-gen-missing-" + Guid.NewGuid().ToString("N"));
    private string MetaDir => Path.Combine(_root, "metaobjects");
    private string OutDir => Path.Combine(_root, "generated");

    public GenMissingMetadataFolderTests() => Directory.CreateDirectory(_root);
    public void Dispose() { try { Directory.Delete(_root, recursive: true); } catch { } }

    /// <summary>A scaffolded project whose metadata folder is absent — the state a new
    /// person reached before `init` made the folder. One generator is declared (the C#
    /// page's step 4 does the same): an empty list would answer "nothing written" and
    /// never reach the metadata, hiding the missing folder.</summary>
    private void ScaffoldWithoutTheMetadataFolder()
    {
        InitCommand.Run(_root);
        var list = Path.Combine(_root, "codegen", "Generators.cs");
        File.WriteAllText(list, File.ReadAllText(list).Replace(
            "    [\n    ];",
            "    [\n            new MetaObjects.Codegen.Generators.EntityGenerator(),\n    ];"));
        if (Directory.Exists(MetaDir)) Directory.Delete(MetaDir, recursive: true);
    }

    [Fact]
    public void Gen_in_a_project_without_the_metadata_folder_names_the_missing_folder_and_how_to_make_it()
    {
        ScaffoldWithoutTheMetadataFolder();

        var (exit, _, stderr) = CliProcess.Run(_root, "gen", "--out", OutDir, "--namespace", "Acme");

        Assert.NotEqual(0, exit);
        Assert.Contains(MetaDir, stderr);
        Assert.Contains("meta init", stderr);
    }

    [Fact]
    public void Gen_with_an_explicit_missing_metadata_directory_names_it_too()
    {
        ScaffoldWithoutTheMetadataFolder();

        var (exit, _, stderr) = CliProcess.Run(_root, "gen", MetaDir, "--out", OutDir, "--namespace", "Acme");

        Assert.NotEqual(0, exit);
        Assert.Contains(MetaDir, stderr);
        Assert.Contains("meta init", stderr);
    }
}
