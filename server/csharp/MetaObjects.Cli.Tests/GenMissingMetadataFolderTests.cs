// `dotnet meta gen` in a project without the metadata folder names the folder's full path
// and how to make it, and still exits with an error — whether the run takes the default
// folder or an explicit <metadataDir>, and whether the output directory comes from --out or
// from `csharp.outDir`.

using Xunit;

namespace MetaObjects.Cli.Tests;

[Collection(OwnedRunnerCollection.Name)]
public sealed class GenMissingMetadataFolderTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "meta-gen-missing-" + Guid.NewGuid().ToString("N"));
    private string MetaDir => Path.Combine(_root, "metaobjects");
    private string OutDir => Path.Combine(_root, "generated");

    public GenMissingMetadataFolderTests() => Directory.CreateDirectory(_root);
    public void Dispose() { try { Directory.Delete(_root, recursive: true); } catch { } }

    private void AssertNamesTheMissingFolder(params string[] args)
    {
        var (exit, _, stderr) = OwnedRunner.Run(_root, ["entity"], args);

        Assert.Equal(2, exit);
        Assert.Contains("metaobjects does not exist", stderr);
        Assert.Contains("meta init", stderr);
    }

    [Fact]
    public void Gen_in_a_project_without_the_metadata_folder_names_the_missing_folder_and_how_to_make_it() =>
        AssertNamesTheMissingFolder("gen", "--out", OutDir, "--namespace", "Acme");

    [Fact]
    public void Gen_with_an_explicit_missing_metadata_directory_names_it_too() =>
        AssertNamesTheMissingFolder("gen", MetaDir, "--out", OutDir, "--namespace", "Acme");

    [Fact]
    public void Gen_with_a_configured_outDir_names_the_missing_folder_instead_of_printing_usage()
    {
        Directory.CreateDirectory(Path.Combine(_root, ".metaobjects"));
        File.WriteAllText(
            Path.Combine(_root, ".metaobjects", "config.json"),
            """{ "schema_version": 1, "csharp": { "outDir": "generated" } }""");

        AssertNamesTheMissingFolder("gen", "--namespace", "Acme");
    }
}
