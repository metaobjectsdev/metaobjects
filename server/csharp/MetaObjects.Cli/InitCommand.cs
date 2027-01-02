// `dotnet meta init` — ADR-0034 Amendment 9. Writes the codegen project that holds the
// project's generator list: codegen/Generators.cs (the list), codegen/Program.cs (a two-line
// entry point that runs it) and codegen/Codegen.csproj. `dotnet meta gen` and `dotnet meta
// verify --codegen` run that project, and refuse in a project without the list.
//
// Each file is written only when it is missing. Once it exists it is the project's own
// configuration, exactly like metaobjects.config.ts on the TypeScript side: init and eject
// never edit it again. `dotnet meta eject` writes the same three files when they are missing,
// with the generators it ejected already in the list.

using MetaObjects.Codegen;
using MetaObjects.Config;
using MetaObjects.Meta;

namespace MetaObjects.Cli;

/// <summary>The three files of the codegen project, as init and eject write them.</summary>
public static class CodegenScaffold
{
    /// <summary>The project-relative paths of the three files, in the order they are reported.</summary>
    public static readonly IReadOnlyList<string> Files = ["codegen/Generators.cs", "codegen/Program.cs", "codegen/Codegen.csproj"];

    private const string CsprojTemplate =
        """
        <Project Sdk="Microsoft.NET.Sdk">
          <PropertyGroup>
            <OutputType>Exe</OutputType>
            <TargetFramework>net8.0</TargetFramework>
            <ImplicitUsings>enable</ImplicitUsings>
            <Nullable>enable</Nullable>
          </PropertyGroup>
          <ItemGroup>
            <PackageReference Include="MetaObjects.Codegen" Version="{VERSION}" />
          </ItemGroup>
          <!-- runtime/ is the helper runtime your GENERATED code compiles with (your app
               project includes it); it is not part of this codegen tool. -->
          <ItemGroup>
            <Compile Remove="runtime/**" />
          </ItemGroup>
        </Project>

        """;

    /// <summary>codegen/Codegen.csproj, pinning <c>MetaObjects.Codegen</c> to the tool's own version.</summary>
    public static string Csproj() => CsprojTemplate.Replace("{VERSION}", EjectCommand.ToolVersion());

    /// <summary>codegen/Program.cs: the two-line entry point that runs the list with the project's settings.</summary>
    public const string ProgramCs =
        "// Runs the generator list in Generators.cs. `dotnet meta gen` and `dotnet meta verify --codegen`\n" +
        "// run this project (`dotnet run --project codegen -- <args>`); see MetaObjects.Codegen.CodegenCli.Run.\n" +
        "using MetaObjects.Codegen;\n" +
        "return CodegenCli.Run(args, Generators.All, Generators.Configure);\n";


    /// <summary>
    /// codegen/Generators.cs, the project's generator list, holding <paramref name="entries"/>:
    /// each a C# expression that constructs a generator, such as
    /// <c>new Codegen.Generators.EntityGenerator()</c>.
    /// </summary>
    public static string GeneratorsCs(IEnumerable<string> entries)
    {
        var lines = string.Concat(entries.Select(e => $"            {e},\n"));
        return
            "// The generator list (ADR-0034 Amendment 9). `dotnet meta gen` runs exactly these entries and\n" +
            "// `dotnet meta verify --codegen` regenerates them and compares; nothing else is generated,\n" +
            "// documentation included. Each entry is a generator with its options as init properties.\n" +
            "// `dotnet meta gen --list` is the catalog. `dotnet meta eject <name>` copies a generator into\n" +
            "// codegen/generators/ to own; list the copy (Codegen.Generators.<Name>) in place of the\n" +
            "// packaged one. `dotnet meta gen --generators <names>` narrows a run to the entries named.\n" +
            "// Column and table naming: the \"naming\" setting in .metaobjects/config.json, read by\n" +
            "// every port (ADR-0058) -- not here.\n" +
            "//\n" +
            "// For example:\n" +
            "//   new MetaObjects.Codegen.Generators.EntityGenerator(),\n" +
            "//   new MetaObjects.Codegen.Generators.DbContextGenerator(),\n" +
            "//   new MetaObjects.Codegen.Generators.RenderHelperGenerator(\"prompts\"),   // the template root\n" +
            "//   new MetaObjects.Codegen.Generators.ApiDocsGenerator { OutDir = \"docs/csharp\", ProjectName = \"shop\" },\n" +
            "using MetaObjects.Codegen;\n" +
            "\n" +
            "public static class Generators\n" +
            "{\n" +
            "    public static IReadOnlyList<IGenerator> All { get; } =\n" +
            "    [\n" +
            lines +
            "    ];\n" +
            "\n" +
            "    // The settings every generator in the list shares (MetaObjects.Codegen.GenConfig). `config`\n" +
            "    // arrives filled in from the gen flags and .metaobjects/config.json; return it with the\n" +
            "    // options you want changed. `gen` and `verify --codegen` both apply it. For example:\n" +
            "    //   config with\n" +
            "    //   {\n" +
            "    //       ContextTypeName = \"ShopDbContext\",\n" +
            "    //       ProvidedEnumNamespace = \"Shop.Domain\",\n" +
            "    //       PackageNamespaces = new() { [\"shop::billing\"] = \"Shop.Billing\" },\n" +
            "    //   }\n" +
            "    public static GenConfig Configure(GenConfig config) => config;\n" +
            "}\n";
    }

    /// <summary>
    /// Write each of the three files under <paramref name="root"/> that is missing, the list with
    /// <paramref name="entries"/>. Returns the project-relative paths written; an existing file is
    /// never touched.
    /// </summary>
    public static IReadOnlyList<string> WriteMissing(string root, IEnumerable<string> entries)
    {
        var written = new List<string>();
        foreach (var rel in Files)
        {
            var path = Path.Combine(root, rel.Replace('/', Path.DirectorySeparatorChar));
            if (File.Exists(path)) continue;
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, rel switch
            {
                "codegen/Generators.cs" => GeneratorsCs(entries),
                "codegen/Program.cs" => ProgramCs,
                _ => Csproj(),
            });
            written.Add(rel);
        }
        return written;
    }
}

/// <summary>The init command's pure logic: write what is missing and report it.</summary>
public static class InitCommand
{
    /// <summary>The docs directory and the entry <c>init --with-docs</c> lists.</summary>
    public const string DocsOutDir = "docs/csharp";

    private static string DocsEntry(string root) =>
        "new MetaObjects.Codegen.Generators.ApiDocsGenerator { OutDir = \"" + DocsOutDir + "\", ProjectName = \"" +
        (Path.GetFileName(Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)) is { Length: > 0 } n
            ? n.Replace("\\", "").Replace("\"", "") : "project") + "\" }";

    /// <summary>The project config a new project starts with: files written under their metadata
    /// package, each packaged type in its package's namespace, and the new-project settings TypeScript
    /// <c>meta init</c> writes: <c>migrate.foreignKeyIndexes</c> on, <c>verify.handEdits</c> "fail",
    /// <c>verify.requirements.levels</c> "required", a page size on every generated list route,
    /// <c>api.unknownFields</c> written out at its default so the choice is visible, and
    /// <c>api.guard</c> set to <c>"required"</c> (ADR-0066 Amendment 1). An existing config is the
    /// project's and is never edited, so an upgraded project gains none of them.</summary>
    public const string ConfigRel = ".metaobjects/config.json";

    public static readonly string ConfigJson =
        "{\n  \"schema_version\": 1,\n  \"csharp\": {\n    \"outputLayout\": \"package\",\n    \"packageNamespaces\": true\n  },\n" +
        "  \"migrate\": {\n    \"foreignKeyIndexes\": true\n  },\n" +
        "  \"verify\": {\n    \"handEdits\": \"fail\",\n    \"requirements\": {\n      \"levels\": \"required\"\n    }\n  },\n" +
        "  \"api\": {\n    \"pagination\": {\n" +
        $"      \"defaultLimit\": {ApiSettings.InitDefaultLimit},\n      \"maxLimit\": {ApiSettings.InitMaxLimit}\n" +
        "    },\n    \"unknownFields\": \"reject\",\n    \"guard\": \"required\"\n  }\n}\n";

    /// <summary>Ignores what the tool keeps for itself in .gen-state, the end-of-turn check's state
    /// among it, and keeps the hash manifest tracked. A .metaobjects/.gitignore that is already there
    /// is the project's own and is left alone. True when written.</summary>
    public static bool WriteStateIgnore(string root)
    {
        var dir = Path.Combine(root, ".metaobjects");
        var path = Path.Combine(dir, ".gitignore");
        if (!Directory.Exists(dir) || File.Exists(path)) return false;
        File.WriteAllText(path,
            "# State the tool keeps for itself. .hashes/ is the record of what gen wrote: commit it.\n" +
            ".gen-state/*\n" +
            "!.gen-state/.hashes/\n");
        return true;
    }

    /// <summary>The placeholder model a new metadata folder starts with, and the project-relative
    /// path it lives at: the canonical empty root — byte-for-byte what `dotnet meta fmt` leaves, so a
    /// freshly scaffolded project passes `fmt --check` — named as the JVM and Python ports name
    /// theirs. Written only into a folder `init` is creating; a folder that is already there is the
    /// project's and is never touched, so a re-run of init changes nothing in it.</summary>
    public const string MetadataFileRel = "metaobjects/meta.app.json";

    private const string EmptyMetadataJson = "{\n  \"metadata.root\": {}\n}\n";

    /// <summary>The metadata folder to scaffold, or null when the project has named its own:
    /// `.metaobjects/config.json` declaring `sources` says where the metadata lives, and a project
    /// pointing somewhere else gets no second `metaobjects/`. A config init cannot read is no reason
    /// to skip the folder — the next command reports the config, and a project still needs somewhere
    /// to author.</summary>
    private static string? MetadataFolderToScaffold(string root)
    {
        IReadOnlyList<IReadOnlyDictionary<string, string>> sources;
        try
        {
            sources = NeutralConfig.Read(root, validateNaming: false)?.Sources ?? [];
        }
        catch (MetaModelException)
        {
            sources = [];
        }
        if (sources.Count > 0)
        {
            var defaultFull = Path.GetFullPath(Path.Combine(root, NeutralConfig.DefaultMetadataDir));
            if (!sources.Any(sp => sp.TryGetValue("path", out var p) && Path.TrimEndingDirectorySeparator(Path.GetFullPath(Path.Combine(root, p))) == defaultFull))
                return null;
        }
        return Path.Combine(root, NeutralConfig.DefaultMetadataDir);
    }

    public static IReadOnlyList<string> Run(string root, bool withDocs = false)
    {
        var csprojPath = Path.Combine(root, "codegen", "Codegen.csproj");
        var csprojExisted = File.Exists(csprojPath);
        var docsEntry = DocsEntry(root);
        var listExisted = File.Exists(Path.Combine(root, "codegen", "Generators.cs"));
        var written = CodegenScaffold.WriteMissing(root, withDocs ? [docsEntry] : []);
        var lines = new List<string>();
        foreach (var rel in CodegenScaffold.Files)
            lines.Add(written.Contains(rel) ? $"  wrote {rel}" : $"  kept {rel} (already yours)");
        var configPath = Path.Combine(root, ".metaobjects", "config.json");
        if (File.Exists(configPath))
            lines.Add(
                $"  kept {ConfigRel} (already yours). Add \"csharp\": {{ \"outputLayout\": \"package\", " +
                "\"packageNamespaces\": true }} to it to write each file under its metadata package and bind each " +
                "packaged type to its package's namespace; without them gen keeps the flat layout.");
        else
        {
            Directory.CreateDirectory(Path.GetDirectoryName(configPath)!);
            File.WriteAllText(configPath, ConfigJson);
            lines.Add(
                $"  wrote {ConfigRel} (outputLayout \"package\", packageNamespaces true, migrate.foreignKeyIndexes true, verify.handEdits \"fail\", verify.requirements.levels \"required\", api.pagination " +
                $"{ApiSettings.InitDefaultLimit}/{ApiSettings.InitMaxLimit}, api.unknownFields \"reject\", api.guard \"required\")");
        }
        if (WriteStateIgnore(root)) lines.Add("  wrote .metaobjects/.gitignore");
        var metadataDir = MetadataFolderToScaffold(root);
        if (metadataDir is not null && !Directory.Exists(metadataDir))
        {
            Directory.CreateDirectory(metadataDir);
            File.WriteAllText(Path.Combine(metadataDir, Path.GetFileName(MetadataFileRel)), EmptyMetadataJson);
            lines.Add($"  wrote {MetadataFileRel} (an empty model to author into)");
        }
        lines.Add("");
        lines.Add(
            "codegen/Generators.cs is the generator list `dotnet meta gen` runs. It declares nothing yet, " +
            "so gen writes nothing until you add entries: `dotnet meta gen --list` is the catalog.");
        if (withDocs)
        {
            if (listExisted)
            {
                lines.Add("codegen/Generators.cs already exists and is yours — init never edits it. Add:");
                lines.Add($"  {docsEntry},");
                lines.Add("to the list there.");
            }
            else
                lines.Add($"codegen/Generators.cs lists the api-docs generator, which writes {DocsOutDir}/api/csharp/.");
            lines.Add(
                $"`dotnet meta gen` writes {DocsOutDir}/; `dotnet meta verify` drift-checks it once " +
                "\"csharp\": { \"outDir\": \"<dir>\" } is set in .metaobjects/config.json (init does not write that " +
                $"file); keep {DocsOutDir}/ generated files only, verify compares the whole tree.");
        }
        if (csprojExisted) lines.AddRange(EjectCommand.OlderPinWarning(csprojPath, "init"));
        return lines;
    }
}
