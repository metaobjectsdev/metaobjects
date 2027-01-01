// `dotnet meta init` makes the metadata folder every other port's init makes, so a new
// project goes from `init` to `gen` without a folder made by hand (the C# page used to tell
// readers to `mkdir metaobjects` themselves). A project that declares its own sources in
// .metaobjects/config.json has named where the metadata lives and gets no second folder; a
// folder that is already there is the project's and is never touched, so a re-run of init
// changes nothing in it.

using MetaObjects.Cli;
using Xunit;

namespace MetaObjects.Cli.Tests;

public sealed class InitMetadataFolderTests : IDisposable
{
    private readonly string _root = Path.Combine(Path.GetTempPath(), "meta-init-folder-" + Guid.NewGuid().ToString("N"));
    private string MetaDir => Path.Combine(_root, "metaobjects");

    public InitMetadataFolderTests() => Directory.CreateDirectory(_root);
    public void Dispose() { try { Directory.Delete(_root, recursive: true); } catch { } }

    [Fact]
    public void Init_makes_the_metadata_folder_a_new_project_can_author_into()
    {
        InitCommand.Run(_root);

        Assert.True(Directory.Exists(MetaDir), "dotnet meta init must create the metaobjects/ folder");
    }

    [Fact]
    public void Init_rerun_over_a_project_that_has_the_folder_changes_nothing_in_it()
    {
        // The folder is already the project's: init writes nothing into it, not even a
        // placeholder alongside a model the project authored itself.
        Directory.CreateDirectory(MetaDir);
        const string model = "{ \"metadata.root\": { \"children\": [] } }";
        File.WriteAllText(Path.Combine(MetaDir, "meta.acme.json"), model);

        InitCommand.Run(_root);

        Assert.Equal([model], Directory.GetFiles(MetaDir).OrderBy(p => p, StringComparer.Ordinal).Select(File.ReadAllText));
    }

    [Fact]
    public void A_config_naming_the_default_folder_with_a_trailing_slash_still_gets_the_folder()
    {
        Directory.CreateDirectory(Path.Combine(_root, ".metaobjects"));
        File.WriteAllText(
            Path.Combine(_root, ".metaobjects", "config.json"),
            """{ "schema_version": 1, "sources": [ { "path": "metaobjects/" } ] }""");

        InitCommand.Run(_root);

        Assert.True(Directory.Exists(MetaDir), "metaobjects/ is the default folder, so init must create it");
    }

    [Fact]
    public void A_project_whose_config_names_another_metadata_folder_gets_no_second_folder()
    {
        Directory.CreateDirectory(Path.Combine(_root, ".metaobjects"));
        File.WriteAllText(
            Path.Combine(_root, ".metaobjects", "config.json"),
            """{ "schema_version": 1, "sources": [ { "path": "model" } ] }""");

        InitCommand.Run(_root);

        Assert.False(Directory.Exists(MetaDir), "the config names model/, so init must not also create metaobjects/");
    }
}
