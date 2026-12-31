// AgentDocsCommandTests — `dotnet meta agent-docs` writes the shipped agent files itself.
//
// The contract is agent-context-shipped/README.md; the reference is Python's
// tests/unit/test_agent_docs.py. Every case of fixtures/agent-context-conformance/ (any port can
// write any stack) and of fixtures/agent-pages-pointer/ is reproduced byte for byte.

using System.Text;
using System.Text.Json;
using MetaObjects.AgentContext;
using MetaObjects.Cli;
using Xunit;

namespace MetaObjects.Cli.Tests;

public sealed class AgentDocsCommandTests : IDisposable
{
    private const string Release = "1.3.0";
    private readonly string _tmp = Path.Combine(
        Environment.GetEnvironmentVariable("DEV_SCRATCH") is { Length: > 0 } s ? s : Path.GetTempPath(),
        "mo-agent-docs-cs-" + Guid.NewGuid().ToString("N"));

    public AgentDocsCommandTests() => Directory.CreateDirectory(_tmp);

    public void Dispose()
    {
        if (Directory.Exists(_tmp)) Directory.Delete(_tmp, recursive: true);
    }

    private static string RepoRoot()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null && !Directory.Exists(Path.Combine(dir.FullName, "agent-context-shipped")))
            dir = dir.Parent;
        return dir?.FullName ?? throw new InvalidOperationException("repo root not found");
    }

    private static readonly string Shipped = Path.Combine(RepoRoot(), "agent-context-shipped");

    private static SortedDictionary<string, string> Tree(string root)
    {
        var outTree = new SortedDictionary<string, string>(StringComparer.Ordinal);
        if (!Directory.Exists(root)) return outTree;
        foreach (var f in Directory.GetFiles(root, "*", SearchOption.AllDirectories))
            outTree[Path.GetRelativePath(root, f).Replace('\\', '/')] = File.ReadAllText(f, Encoding.UTF8);
        return outTree;
    }

    private static SortedDictionary<string, string> WithoutManifest(SortedDictionary<string, string> t)
    {
        t.Remove(AgentContextScaffold.ManifestPath);
        t.Remove(".metaobjects/config.json");
        return t;
    }

    private string Dir(string name)
    {
        var d = Path.Combine(_tmp, name);
        Directory.CreateDirectory(d);
        return d;
    }

    private static void ChooseMigrate(string root)
    {
        Directory.CreateDirectory(Path.Combine(root, ".metaobjects"));
        File.WriteAllText(Path.Combine(root, ".metaobjects", "config.json"),
            "{\"schema_version\": 1, \"migrate\": {\"dialect\": \"postgres\"}}\n");
    }

    public static IEnumerable<object[]> CorpusCases() =>
        Directory.GetDirectories(Path.Combine(RepoRoot(), "fixtures", "agent-context-conformance"))
            .Where(d => File.Exists(Path.Combine(d, "stack.json")))
            .Select(d => new object[] { Path.GetFileName(d) })
            .OrderBy(a => (string)a[0], StringComparer.Ordinal);

    [Theory]
    [MemberData(nameof(CorpusCases))]
    public void Every_corpus_case_is_reproduced_byte_for_byte(string name)
    {
        var caseDir = Path.Combine(RepoRoot(), "fixtures", "agent-context-conformance", name);
        using var stack = JsonDocument.Parse(File.ReadAllText(Path.Combine(caseDir, "stack.json")));
        var r = stack.RootElement;
        var outDir = Dir(name);
        if (r.TryGetProperty("migrate", out var m) && m.GetBoolean()) ChooseMigrate(outDir);
        // The goldens are written by a prerelease-or-main build, so their links stay on main.
        AgentDocsCommand.Run(
            r.GetProperty("servers").EnumerateArray().Select(e => e.GetString()!),
            r.GetProperty("clients").EnumerateArray().Select(e => e.GetString()!),
            outDir, wireRoot: false, version: "1.3.0-rc.1");
        Assert.Equal(Tree(Path.Combine(caseDir, "expected")), WithoutManifest(Tree(outDir)));
        Proof.File(caseDir);
    }

    [Fact]
    public void Every_csharp_stack_equals_the_tree_after_link_pinning()
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(Path.Combine(Shipped, "manifest.json")));
        var prefix = doc.RootElement.GetProperty("docsLinkPrefix").GetString();
        var docsRef = doc.RootElement.GetProperty("docsRef").GetString();
        var count = 0;
        foreach (var s in doc.RootElement.GetProperty("stacks").EnumerateArray())
        {
            var servers = s.GetProperty("servers").EnumerateArray().Select(e => e.GetString()!).ToList();
            if (!servers.Contains("csharp")) continue;
            var outDir = Dir(s.GetProperty("id").GetString()!);
            if (s.GetProperty("migration").GetBoolean()) ChooseMigrate(outDir);
            AgentDocsCommand.Run(servers, s.GetProperty("clients").EnumerateArray().Select(e => e.GetString()!),
                outDir, wireRoot: false, version: Release);
            var expected = new SortedDictionary<string, string>(StringComparer.Ordinal);
            foreach (var f in s.GetProperty("files").EnumerateArray())
                expected[f.GetProperty("path").GetString()!] =
                    File.ReadAllText(Path.Combine(Shipped, "files", f.GetProperty("file").GetString()!))
                        .Replace($"{prefix}{docsRef}/", $"{prefix}v{Release}/");
            Assert.Equal(expected, WithoutManifest(Tree(outDir)));
            count++;
        }
        Assert.Equal(8, count);
    }

    [Fact]
    public void A_prerelease_or_unresolvable_version_keeps_main()
    {
        Assert.Equal("v1.3.0", AgentDocsCommand.DocsRefForVersion("1.3.0"));
        foreach (var v in new[] { "1.3.0rc1", "1.3.0-rc.1", "0.0.0", "dev", "" })
            Assert.Equal("main", AgentDocsCommand.DocsRefForVersion(v));
    }

    [Fact]
    public void Stack_id_orders_servers_then_clients_canonically()
    {
        Assert.Equal("java-kotlin-react-tanstack",
            AgentDocsCommand.ShippedStackId(["kotlin", "java"], ["tanstack", "react"]));
    }

    [Fact]
    public void An_unknown_stack_is_refused_naming_the_shipped_ids()
    {
        var outDir = Dir("refused");
        var e = Assert.Throws<ShippedContextException>(() =>
            AgentDocsCommand.Run(["csharp"], ["tanstack"], outDir, version: Release));
        Assert.Contains("csharp-tanstack", e.Message);
        Assert.Contains("csharp-react-tanstack", e.Message);
        Assert.Empty(Directory.EnumerateFileSystemEntries(outDir));
        var bad = Assert.Throws<ShippedContextException>(() =>
            AgentDocsCommand.Run(["cobol"], [], outDir, version: Release));
        Assert.Contains("--server cobol", bad.Message);
    }

    [Fact]
    public void The_default_server_is_csharp_and_the_manifest_is_stamped()
    {
        var outDir = Dir("default");
        AgentDocsCommand.Run([], [], outDir, wireRoot: false, version: Release);
        var text = File.ReadAllText(Path.Combine(outDir, AgentContextScaffold.ManifestPath));
        using var doc = JsonDocument.Parse(text);
        Assert.Equal("csharp", doc.RootElement.GetProperty("servers")[0].GetString());
        Assert.Equal(0, doc.RootElement.GetProperty("clients").GetArrayLength());
        Assert.Equal(Release, doc.RootElement.GetProperty("generatedBy").GetString());
        Assert.StartsWith("{\n  \"version\": 1,\n  \"generatedBy\": \"1.3.0\",\n  \"servers\": [\n    \"csharp\"\n  ],\n  \"clients\": [],\n  \"files\": {\n", text);
        // The native stamp satisfies the staleness check of this same build.
        var manifest = new AgentContextScaffold.Manifest(1, Release, [], [], new Dictionary<string, string>());
        Assert.Null(AgentContextScaffold.AgentContextStaleness(manifest, Release));
    }

    [Fact]
    public void A_client_alone_takes_the_recorded_server_else_csharp()
    {
        static string Stack(string dir)
        {
            using var doc = JsonDocument.Parse(File.ReadAllText(Path.Combine(dir, AgentContextScaffold.ManifestPath)));
            string Names(string key) => string.Join(",", doc.RootElement.GetProperty(key).EnumerateArray().Select(e => e.GetString()));
            return Names("servers") + "|" + Names("clients");
        }
        var fresh = Dir("client-fresh");
        AgentDocsCommand.Run([], ["react"], fresh, wireRoot: false, version: Release);
        Assert.Equal("csharp|react", Stack(fresh));
        var recorded = Dir("client-recorded");
        AgentDocsCommand.Run(["java"], [], recorded, wireRoot: false, version: Release);
        AgentDocsCommand.Run([], ["react"], recorded, wireRoot: false, version: Release);
        Assert.Equal("java|react", Stack(recorded));
    }

    [Fact]
    public void A_rerun_writes_nothing_and_keeps_the_recorded_stack()
    {
        var outDir = Dir("rerun");
        AgentDocsCommand.Run(["csharp"], ["react"], outDir, version: Release);
        var stamp = new DateTime(2001, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        var files = Directory.GetFiles(outDir, "*", SearchOption.AllDirectories);
        foreach (var f in files) File.SetLastWriteTimeUtc(f, stamp);
        var (created, notes) = AgentDocsCommand.Run([], [], outDir, version: Release);
        Assert.Empty(created);
        Assert.Empty(notes);
        Assert.All(files, f => Assert.Equal(stamp, File.GetLastWriteTimeUtc(f)));
    }

    [Fact]
    public void A_project_with_its_own_skills_dir_is_refused_untouched()
    {
        var outDir = Dir("skills");
        AgentDocsCommand.Run(["csharp"], [], outDir, wireRoot: false, version: Release);
        var mPath = Path.Combine(outDir, AgentContextScaffold.ManifestPath);
        File.WriteAllText(mPath, File.ReadAllText(mPath).TrimEnd().TrimEnd('}') + ",\n  \"skillsDir\": \".agents/skills\"\n}\n");
        var before = Tree(outDir);
        var e = Assert.Throws<ShippedContextException>(() =>
            AgentDocsCommand.Run([], [], outDir, wireRoot: false, version: Release));
        Assert.Contains("npx meta agent-docs --skills-dir .agents/skills", e.Message);
        Assert.Equal(before, Tree(outDir));
    }

    [Fact]
    public void A_hand_edited_file_is_kept_and_the_fresh_text_goes_beside_it()
    {
        var outDir = Dir("edited");
        AgentDocsCommand.Run(["csharp"], [], outDir, wireRoot: false, version: Release);
        var agents = Path.Combine(outDir, ".metaobjects", "AGENTS.md");
        var pristine = File.ReadAllText(agents);
        File.WriteAllText(agents, pristine + "\nmine\n");
        var (created, notes) = AgentDocsCommand.Run(["csharp"], [], outDir, wireRoot: false, version: Release);
        Assert.EndsWith("mine\n", File.ReadAllText(agents));
        Assert.Equal(pristine, File.ReadAllText(agents + ".new"));
        Assert.Equal([".metaobjects/AGENTS.md.new"], created);
        Assert.Contains(notes, n => n.Contains("hand-edited"));
        File.WriteAllText(agents, pristine);
        var (again, _) = AgentDocsCommand.Run(["csharp"], [], outDir, wireRoot: false, version: Release);
        Assert.Empty(again);
    }

    [Fact]
    public void An_unedited_file_is_refreshed_when_the_release_moves()
    {
        var outDir = Dir("moved");
        AgentDocsCommand.Run(["csharp"], [], outDir, wireRoot: false, version: "1.2.0");
        var (created, _) = AgentDocsCommand.Run(["csharp"], [], outDir, wireRoot: false, version: Release);
        Assert.NotEmpty(created);
        Assert.DoesNotContain(created, c => c.EndsWith(".new"));
        var pinned = string.Concat(Directory.GetFiles(outDir, "*.md", SearchOption.AllDirectories).Select(File.ReadAllText));
        Assert.Contains("/blob/v1.3.0/", pinned);
        Assert.DoesNotContain("/blob/v1.2.0/", pinned);
    }

    [Fact]
    public void A_changed_stack_prunes_untouched_orphans_and_keeps_edited_ones()
    {
        var outDir = Dir("prune");
        AgentDocsCommand.Run(["csharp"], ["react", "tanstack"], outDir, wireRoot: false, version: Release);
        var alone = AgentDocsCommand.Materialize(AgentDocsCommand.LoadShipped(), ["csharp"], [], "main")
            .Select(kv => kv.Key).ToHashSet();
        var reactOnly = Tree(outDir).Keys.Where(k => !alone.Contains(k) && k != AgentContextScaffold.ManifestPath).ToList();
        Assert.True(reactOnly.Count > 1);
        var edited = reactOnly.Order(StringComparer.Ordinal).First();
        File.WriteAllText(Path.Combine(outDir, edited), "mine");
        AgentDocsCommand.Run([], [], outDir, wireRoot: false, version: Release);
        Assert.All(reactOnly, p => Assert.True(File.Exists(Path.Combine(outDir, p))));
        var (_, notes) = AgentDocsCommand.Run(["csharp"], [], outDir, wireRoot: false, version: Release);
        Assert.Equal("mine", File.ReadAllText(Path.Combine(outDir, edited)));
        Assert.Contains(notes, n => n.Contains(edited) && n.Contains("hand-edited"));
        Assert.All(reactOnly.Where(p => p != edited), p => Assert.False(File.Exists(Path.Combine(outDir, p))));
    }

    [Fact]
    public void Root_files_are_wired_once()
    {
        var outDir = Path.Combine(_tmp, "proj");
        AgentDocsCommand.Run(["csharp"], [], outDir, version: Release);
        AgentDocsCommand.Run(["csharp"], [], outDir, version: Release);
        foreach (var name in new[] { "AGENTS.md", "CLAUDE.md" })
        {
            var body = File.ReadAllText(Path.Combine(outDir, name));
            Assert.Equal(1, body.Split("@.metaobjects/AGENTS.md").Length - 1);
        }
    }

    [Fact]
    public void The_command_writes_into_out_and_refuses_an_unknown_stack()
    {
        var outDir = Path.Combine(_tmp, "ctx");
        var stdout = new StringWriter();
        var stderr = new StringWriter();
        Assert.Equal(0, AgentDocsCommand.Execute(["--server", "dotnet", "--client", "react", "--out", outDir, "--no-wire-root"], stdout, stderr));
        Assert.True(File.Exists(Path.Combine(outDir, ".metaobjects", "AGENTS.md")));
        Assert.False(File.Exists(Path.Combine(outDir, "AGENTS.md")));
        var no = Path.Combine(_tmp, "no");
        Assert.Equal(2, AgentDocsCommand.Execute(["--server", "csharp", "--client", "tanstack", "--out", no], stdout, stderr));
        Assert.Contains("csharp-react-tanstack", stderr.ToString());
        Assert.False(Directory.Exists(no));
        Assert.Equal(2, AgentDocsCommand.Execute(["--bogus"], stdout, stderr));
    }

    // ---- the always-on pointer at the agent pages (fixtures/agent-pages-pointer/) --------

    private static readonly string PointerCases = Path.Combine(RepoRoot(), "fixtures", "agent-pages-pointer", "cases");

    public static IEnumerable<object[]> PointerCaseNames() =>
        Directory.GetDirectories(PointerCases).Select(d => new object[] { Path.GetFileName(d) });

    private static string PagesTemplate()
    {
        var tree = AgentDocsCommand.LoadShipped();
        return tree.File(tree.Manifest.GetProperty("agentPagesTemplate").GetString()!);
    }

    [Theory]
    [MemberData(nameof(PointerCaseNames))]
    public void Agent_pages_section_matches_the_corpus(string name)
    {
        var expected = File.ReadAllText(Path.Combine(PointerCases, name, "expected-section.md"));
        Assert.Equal(expected, AgentDocsCommand.RenderAgentPagesSection(
            PagesTemplate(), AgentDocsCommand.WiredAgentPages(Path.Combine(PointerCases, name))));
        Proof.File(Path.Combine(PointerCases, name));
    }

    [Fact]
    public void The_pointer_lands_above_the_rules()
    {
        var plain = Dir("plain");
        AgentDocsCommand.Run(["csharp"], [], plain, version: Release);
        var wired = Dir("wired");
        CopyTree(Path.Combine(PointerCases, "wired", ".metaobjects"), Path.Combine(wired, ".metaobjects"));
        AgentDocsCommand.Run(["csharp"], [], wired, version: Release);
        var before = File.ReadAllText(Path.Combine(plain, ".metaobjects", "AGENTS.md"));
        var after = File.ReadAllText(Path.Combine(wired, ".metaobjects", "AGENTS.md"));
        var section = File.ReadAllText(Path.Combine(PointerCases, "wired", "expected-section.md"));
        var at = before.IndexOf("\n## Rules\n", StringComparison.Ordinal) + 1;
        Assert.Equal(before[..at] + section + before[at..], after);
    }

    private static void CopyTree(string src, string dst)
    {
        foreach (var f in Directory.GetFiles(src, "*", SearchOption.AllDirectories))
        {
            var target = Path.Combine(dst, Path.GetRelativePath(src, f));
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            File.Copy(f, target);
        }
    }
}
