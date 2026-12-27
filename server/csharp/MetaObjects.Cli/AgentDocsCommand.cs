// AgentDocsCommand — `dotnet meta agent-docs`: write the shipped agent files into a project,
// with no Node on the path.
//
// The C# side of Python's `metaobjects.agent_context.agent_docs` (the reference). The files
// are the repo-root `agent-context-shipped/` tree, embedded in this tool; its README is the
// contract a port follows: find the stack, pin the guide links to the release tag, write each
// file at its path. Around that, the same scaffolder rules as every other port: the stack
// comes from --server/--client, else the stack the last run recorded in the sidecar manifest,
// else `csharp`; a re-run writes nothing for a file that is already right, parks fresh text
// at `<path>.new` beside a hand-edited file, deletes only orphans it wrote and nobody touched,
// and rewrites the manifest only when its text changed. `fixtures/agent-context-conformance/`
// and `fixtures/agent-pages-pointer/` pin the output across the ports.

using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using MetaObjects.AgentContext;

namespace MetaObjects.Cli;

/// <summary>The shipped tree cannot serve the request (unknown stack, unknown schema, bad flag).</summary>
public sealed class ShippedContextException(string message) : Exception(message);

/// <summary>`dotnet meta agent-docs`: the shipped agent files for a stack, written natively.</summary>
public static class AgentDocsCommand
{
    /// <summary>Server language of a project that names none and has no earlier manifest.</summary>
    public const string DefaultServer = "csharp";

    /// <summary>The manifest shape this port understands.</summary>
    public const int ShippedSchema = 2;

    /// <summary>Canonical order of server languages inside a stack id.</summary>
    public static readonly string[] ServerLangs = ["typescript", "java", "kotlin", "csharp", "python", "rust"];

    /// <summary>Canonical order of client frameworks inside a stack id.</summary>
    public static readonly string[] ClientFrameworks = ["react", "tanstack", "angular"];

    /// <summary>The ref a prerelease or an unresolvable version keeps.</summary>
    public const string DocsDefaultRef = "main";

    /// <summary>The id suffix of a stack shipped with the reference migration helper's steps.</summary>
    public const string MigrationSuffix = "-migrate";

    /// <summary>The always-on file, relative to the project root.</summary>
    public const string AlwaysOnPath = ".metaobjects/AGENTS.md";

    /// <summary>The heading the agent-pages section is inserted above.</summary>
    public const string AgentPagesAnchor = "\n## Rules\n";

    private const string RootImportLine = "@.metaobjects/AGENTS.md";
    private const string RootImportBlock =
        "Read `.metaobjects/AGENTS.md` before changing this project's metadata, generated code "
        + "or schema.\n" + RootImportLine + "\n";
    private const string NewRootBody = "# Project memory\n\n" + RootImportBlock;
    private const string ResourcePrefix = "agent-context-shipped/";

    private static readonly Dictionary<string, string> ServerAliases = new()
    {
        ["node"] = "typescript", ["nodejs"] = "typescript", ["ts"] = "typescript",
        ["c#"] = "csharp", ["dotnet"] = "csharp", ["py"] = "python", ["rs"] = "rust",
    };

    private static readonly Dictionary<string, string> ClientAliases = new()
    {
        ["reactjs"] = "react", ["react-query"] = "tanstack",
    };

    private static readonly Regex ReleaseVersion = new(@"^\d+\.\d+\.\d+$", RegexOptions.CultureInvariant);

    /// <summary>Each agent page, by the path it ends with, and when to read it. In list order.</summary>
    public static readonly (string Suffix, string When)[] AgentPages =
    [
        ("agent/schema.md", "before you touch persistence: tables, columns, keys and views"),
        ("agent/ui.md", "before you touch a form or a grid"),
        ("agent/requirements.md", "before you add or change a capability"),
        ("AGENT-API.md", "before you call or change the generated API"),
        ("requirements.toon", "the requirement ledger, in the form a tool reads"),
    ];

    private static readonly UTF8Encoding Utf8 = new(encoderShouldEmitUTF8Identifier: false);

    // ---- the shipped tree ----------------------------------------------------------------

    /// <summary>The embedded tree's manifest, parsed once.</summary>
    public sealed record ShippedTree(JsonElement Manifest)
    {
        public string SkillsDir => Manifest.GetProperty("skillsDir").GetString()!;

        public IEnumerable<string> StackIds() =>
            Manifest.GetProperty("stacks").EnumerateArray().Select(s => s.GetProperty("id").GetString()!);

        public JsonElement? StackEntry(string id)
        {
            foreach (var s in Manifest.GetProperty("stacks").EnumerateArray())
                if (s.GetProperty("id").GetString() == id) return s;
            return null;
        }

        /// <summary>A stored file under <c>files/</c>, by its name.</summary>
        public string File(string name) => ReadResource(ResourcePrefix + "files/" + name);
    }

    /// <summary>Read the embedded tree's manifest; refuse a schema this port does not know.</summary>
    public static ShippedTree LoadShipped()
    {
        using var doc = JsonDocument.Parse(ReadResource(ResourcePrefix + "manifest.json"));
        var manifest = doc.RootElement.Clone();
        var schema = manifest.TryGetProperty("schema", out var s) && s.ValueKind == JsonValueKind.Number ? s.GetInt32() : -1;
        if (schema != ShippedSchema)
            throw new ShippedContextException(
                $"agent-context: unknown shipped manifest schema {schema} (this dotnet meta understands {ShippedSchema}); upgrade MetaObjects.Cli");
        return new ShippedTree(manifest);
    }

    private static string ReadResource(string name)
    {
        using var stream = typeof(AgentDocsCommand).Assembly.GetManifestResourceStream(name)
            ?? throw new ShippedContextException($"agent-context: the embedded shipped tree has no {name}");
        using var ms = new MemoryStream();
        stream.CopyTo(ms);
        return Utf8.GetString(ms.ToArray());
    }

    /// <summary><c>v&lt;version&gt;</c> for a release; <c>main</c> for a prerelease, <c>0.0.0</c> or non-version text.</summary>
    public static string DocsRefForVersion(string version)
    {
        var v = version.Trim();
        return ReleaseVersion.IsMatch(v) && v != "0.0.0" ? "v" + v : DocsDefaultRef;
    }

    private static string? Canonical(string raw, string[] valid, Dictionary<string, string> aliases)
    {
        var v = raw.Trim().ToLowerInvariant();
        if (valid.Contains(v)) return v;
        return aliases.TryGetValue(v, out var a) ? a : null;
    }

    /// <summary>Canonicalize --server/--client values; refuse one that names nothing known.</summary>
    public static (List<string> Servers, List<string> Clients) CanonicalStack(
        IEnumerable<string> servers, IEnumerable<string> clients)
    {
        var bad = new List<string>();
        var outServers = new List<string>();
        var outClients = new List<string>();
        foreach (var s in servers)
        {
            var c = Canonical(s, ServerLangs, ServerAliases);
            if (c is null) bad.Add($"--server {s} (known: {string.Join(", ", ServerLangs)})");
            else outServers.Add(c);
        }
        foreach (var s in clients)
        {
            var c = Canonical(s, ClientFrameworks, ClientAliases);
            if (c is null) bad.Add($"--client {s} (known: {string.Join(", ", ClientFrameworks)})");
            else outClients.Add(c);
        }
        if (bad.Count > 0) throw new ShippedContextException("unknown stack value: " + string.Join("; ", bad));
        return (outServers, outClients);
    }

    /// <summary>Server languages then clients, each in canonical order, joined by <c>-</c>; then
    /// <c>-migrate</c> when the project chose a <c>meta migrate</c> dialect.</summary>
    public static string ShippedStackId(IReadOnlyCollection<string> servers, IReadOnlyCollection<string> clients, bool migration = false)
    {
        var parts = ServerLangs.Where(servers.Contains).Concat(ClientFrameworks.Where(clients.Contains));
        var id = string.Join("-", parts);
        return migration ? id + MigrationSuffix : id;
    }

    /// <summary>The stack's files, in manifest order, with every guide link pinned to <paramref name="docsRef"/>.</summary>
    public static List<KeyValuePair<string, string>> Materialize(
        ShippedTree tree, IReadOnlyCollection<string> servers, IReadOnlyCollection<string> clients,
        string docsRef, bool migration = false)
    {
        var id = ShippedStackId(servers, clients, migration);
        var entry = tree.StackEntry(id) ?? throw new ShippedContextException(
            $"no shipped agent files for the stack \"{id}\" (shipped: {string.Join(", ", tree.StackIds())})");
        var prefix = tree.Manifest.GetProperty("docsLinkPrefix").GetString()!;
        var src = prefix + tree.Manifest.GetProperty("docsRef").GetString() + "/";
        var dst = prefix + docsRef + "/";
        var outFiles = new List<KeyValuePair<string, string>>();
        foreach (var f in entry.GetProperty("files").EnumerateArray())
        {
            var text = tree.File(f.GetProperty("file").GetString()!);
            outFiles.Add(new(f.GetProperty("path").GetString()!, text.Replace(src, dst, StringComparison.Ordinal)));
        }
        return outFiles;
    }

    // ---- the always-on file's pointer at the agent pages ---------------------------------

    private static int PageIndex(string path)
    {
        for (int i = 0; i < AgentPages.Length; i++)
        {
            var suffix = AgentPages[i].Suffix;
            if (path == suffix || path.EndsWith("/" + suffix, StringComparison.Ordinal)) return i;
        }
        return -1;
    }

    /// <summary>The agent pages the project's last <c>gen</c> wrote, read off the committed
    /// <c>.metaobjects/.gen-state/.hashes/</c>, in page order and then by path.</summary>
    public static List<string> WiredAgentPages(string root)
    {
        var dir = Path.Combine(root, ".metaobjects", ".gen-state", ".hashes");
        var found = new HashSet<string>(StringComparer.Ordinal);
        if (Directory.Exists(dir))
        {
            foreach (var file in Directory.GetFiles(dir, "*.json"))
            {
                try
                {
                    using var doc = JsonDocument.Parse(File.ReadAllText(file));
                    if (doc.RootElement.ValueKind != JsonValueKind.Object) continue;
                    foreach (var p in doc.RootElement.EnumerateObject())
                        if (PageIndex(p.Name) >= 0) found.Add(p.Name);
                }
                catch (Exception e) when (e is IOException or JsonException or UnauthorizedAccessException)
                {
                    // An unreadable hashes file is `gen`'s to report, not this pointer's.
                }
            }
        }
        return found.OrderBy(PageIndex).ThenBy(p => p, StringComparer.Ordinal).ToList();
    }

    /// <summary>The section for <paramref name="pages"/>, from <paramref name="template"/>; empty when there are none.</summary>
    public static string RenderAgentPagesSection(string template, IReadOnlyList<string> pages)
    {
        if (pages.Count == 0) return "";
        var lines = string.Join("\n", pages.Select(p => $"- `{p}`: {AgentPages[PageIndex(p)].When}."));
        return template.Replace("{{pageList}}", lines, StringComparison.Ordinal);
    }

    /// <summary><paramref name="alwaysOn"/> with <paramref name="section"/> inserted above its rules.</summary>
    public static string WithAgentPagesSection(string alwaysOn, string section)
    {
        if (section.Length == 0) return alwaysOn;
        var at = alwaysOn.IndexOf(AgentPagesAnchor, StringComparison.Ordinal);
        if (at < 0)
            throw new ShippedContextException(
                $"agent-context: the always-on file has no \"{AgentPagesAnchor.Trim()}\" heading to place the agent pages above");
        return alwaysOn[..(at + 1)] + section + alwaysOn[(at + 1)..];
    }

    // ---- the sidecar manifest and the write plan -----------------------------------------

    /// <summary>What the scaffolder last wrote: the stack, and a sha256 per path, in order.</summary>
    public sealed record Manifest(
        int Version,
        string? GeneratedBy,
        List<string> Servers,
        List<string> Clients,
        List<KeyValuePair<string, string>> Files,
        string? SkillsDir = null)
    {
        public string? HashOf(string path)
        {
            foreach (var kv in Files) if (kv.Key == path) return kv.Value;
            return null;
        }

        /// <summary>The manifest's text, as every port writes it (two-space JSON, trailing newline).</summary>
        public string ToJson()
        {
            var sb = new StringBuilder();
            sb.Append("{\n  \"version\": ").Append(Version);
            if (GeneratedBy is not null) sb.Append(",\n  \"generatedBy\": ").Append(Quote(GeneratedBy));
            sb.Append(",\n  \"servers\": ").Append(Array(Servers));
            sb.Append(",\n  \"clients\": ").Append(Array(Clients));
            sb.Append(",\n  \"files\": ");
            if (Files.Count == 0) sb.Append("{}");
            else
            {
                sb.Append("{\n");
                sb.Append(string.Join(",\n", Files.Select(kv => $"    {Quote(kv.Key)}: {Quote(kv.Value)}")));
                sb.Append("\n  }");
            }
            if (SkillsDir is not null) sb.Append(",\n  \"skillsDir\": ").Append(Quote(SkillsDir));
            sb.Append("\n}\n");
            return sb.ToString();
        }

        private static string Array(List<string> items) =>
            items.Count == 0 ? "[]" : "[\n" + string.Join(",\n", items.Select(i => "    " + Quote(i))) + "\n  ]";

        public static Manifest? Parse(string text)
        {
            JsonDocument doc;
            try { doc = JsonDocument.Parse(text); }
            catch (JsonException) { return null; }
            using (doc)
            {
                var r = doc.RootElement;
                if (r.ValueKind != JsonValueKind.Object) return null;
                var files = new List<KeyValuePair<string, string>>();
                if (r.TryGetProperty("files", out var f) && f.ValueKind == JsonValueKind.Object)
                    foreach (var p in f.EnumerateObject()) files.Add(new(p.Name, Str(p.Value)));
                return new Manifest(
                    r.TryGetProperty("version", out var v) && v.ValueKind == JsonValueKind.Number ? v.GetInt32() : 1,
                    r.TryGetProperty("generatedBy", out var g) && g.ValueKind != JsonValueKind.Null ? Str(g) : null,
                    StrList(r, "servers"),
                    StrList(r, "clients"),
                    files,
                    r.TryGetProperty("skillsDir", out var s) && s.ValueKind != JsonValueKind.Null ? Str(s) : null);
            }
        }

        private static string Str(JsonElement e) => e.ValueKind == JsonValueKind.String ? e.GetString()! : e.GetRawText();

        private static List<string> StrList(JsonElement r, string name) =>
            r.TryGetProperty(name, out var a) && a.ValueKind == JsonValueKind.Array
                ? a.EnumerateArray().Select(Str).ToList()
                : [];
    }

    /// <summary>A JSON string literal, escaped as Python's <c>json.dumps(ensure_ascii=False)</c> escapes it.</summary>
    internal static string Quote(string s)
    {
        var sb = new StringBuilder(s.Length + 2).Append('"');
        foreach (var c in s)
        {
            switch (c)
            {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                case '\b': sb.Append("\\b"); break;
                case '\f': sb.Append("\\f"); break;
                default:
                    if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
                    else sb.Append(c);
                    break;
            }
        }
        return sb.Append('"').ToString();
    }

    /// <summary>sha256 hex of a file's text, as every scaffolder records it.</summary>
    public static string HashContents(string text) =>
        Convert.ToHexString(SHA256.HashData(Utf8.GetBytes(text))).ToLowerInvariant();

    /// <summary>What a (re-)scaffold does, decided before anything is written.</summary>
    public sealed class ScaffoldDecision
    {
        public List<KeyValuePair<string, string>> Writes { get; } = [];
        public List<KeyValuePair<string, string>> Conflicts { get; } = [];
        public List<string> Prunes { get; } = [];
        public List<string> Removed { get; } = [];
        public Manifest Manifest { get; set; } = null!;
    }

    /// <summary>Decide what to write. A file is safe to overwrite iff it is absent, or its
    /// on-disk hash still equals the hash the prior manifest recorded. The manifest records
    /// what was WRITTEN: a declined path keeps its prior hash.</summary>
    public static ScaffoldDecision PlanScaffold(
        List<KeyValuePair<string, string>> assembled, Manifest? prior, Func<string, string?> readCurrent,
        string generatedBy, List<string> servers, List<string> clients)
    {
        var d = new ScaffoldDecision();
        var files = new List<KeyValuePair<string, string>>();
        foreach (var (path, contents) in assembled)
        {
            var current = readCurrent(path);
            if (current is null)
            {
                files.Add(new(path, HashContents(contents)));
                d.Writes.Add(new(path, contents));
                continue;
            }
            if (current == contents)
            {
                files.Add(new(path, HashContents(contents)));
                continue;
            }
            var priorHash = prior?.HashOf(path);
            if (priorHash is not null && HashContents(current) == priorHash)
            {
                files.Add(new(path, HashContents(contents)));
                d.Writes.Add(new(path, contents));
            }
            else
            {
                if (priorHash is not null) files.Add(new(path, priorHash));
                d.Conflicts.Add(new(path, contents));
            }
        }
        var assembledPaths = assembled.Select(kv => kv.Key).ToHashSet(StringComparer.Ordinal);
        foreach (var (path, hash) in prior?.Files ?? [])
        {
            if (assembledPaths.Contains(path)) continue;
            var current = readCurrent(path);
            if (current is null) continue;
            if (HashContents(current) == hash) d.Prunes.Add(path);
            else d.Removed.Add(path);
        }
        d.Manifest = new Manifest(1, generatedBy, servers, clients, files);
        return d;
    }

    // ---- the command ---------------------------------------------------------------------

    private static string? Read(string root, string rel)
    {
        var p = Path.Combine(root, rel);
        return File.Exists(p) ? Utf8.GetString(File.ReadAllBytes(p)) : null;
    }

    private static void Write(string root, string rel, string text)
    {
        var p = Path.Combine(root, rel);
        Directory.CreateDirectory(Path.GetDirectoryName(p)!);
        File.WriteAllBytes(p, Utf8.GetBytes(text));
    }

    /// <summary>Whether the project chose a <c>meta migrate</c> dialect: <c>migrate.dialect</c> is
    /// set in its <c>.metaobjects/config.json</c>. A config that does not parse is refused, so a
    /// typo never reads as "no dialect" and quietly drops the migrate steps.</summary>
    public static bool ChoseMigrateDialect(string root)
    {
        var path = Path.Combine(root, ".metaobjects", "config.json");
        if (!File.Exists(path)) return false;
        try
        {
            using var doc = JsonDocument.Parse(File.ReadAllText(path));
            return doc.RootElement.ValueKind == JsonValueKind.Object
                && doc.RootElement.TryGetProperty("migrate", out var m)
                && m.ValueKind == JsonValueKind.Object
                && m.TryGetProperty("dialect", out var dialect)
                && dialect.ValueKind != JsonValueKind.Null;
        }
        catch (JsonException e)
        {
            throw new ShippedContextException($"{path}: not valid JSON ({e.Message})");
        }
    }

    private static void WireRoot(string root, List<string> created, List<string> notes, bool refresh)
    {
        var claude = Path.Combine(root, "CLAUDE.md");
        var agents = Path.Combine(root, "AGENTS.md");
        if (!File.Exists(claude) && !File.Exists(agents))
        {
            foreach (var name in new[] { "AGENTS.md", "CLAUDE.md" })
            {
                Write(root, name, NewRootBody);
                created.Add($"{name} (created with MetaObjects @import)");
            }
            return;
        }
        if (File.Exists(claude) && !File.Exists(agents))
        {
            if (!refresh)
            {
                Write(root, "AGENTS.md", NewRootBody);
                created.Add("AGENTS.md (created with MetaObjects @import)");
            }
            else
            {
                notes.Add("no root AGENTS.md: assistants other than Claude Code will not load "
                    + ".metaobjects/AGENTS.md; add a root AGENTS.md containing @.metaobjects/AGENTS.md");
            }
        }
        foreach (var name in new[] { "CLAUDE.md", "AGENTS.md" })
        {
            if (!File.Exists(Path.Combine(root, name))) continue;
            var body = Read(root, name) ?? "";
            if (body.Contains(RootImportLine, StringComparison.Ordinal)) continue;
            Write(root, name, body.TrimEnd('\n') + "\n\n" + RootImportBlock);
            notes.Add($"wired {RootImportLine} into {name} so the MetaObjects context loads");
        }
    }

    /// <summary>Write the stack's files under <paramref name="outDir"/>; return the created paths and notes.</summary>
    /// <exception cref="ShippedContextException">An unknown stack value or stack.</exception>
    public static (List<string> Created, List<string> Notes) Run(
        IEnumerable<string> servers, IEnumerable<string> clients, string outDir,
        bool wireRoot = true, string? version = null)
    {
        version ??= EjectCommand.ToolVersion();
        var (srv, cli) = CanonicalStack(servers, clients);
        var prior = Read(outDir, AgentContextScaffold.ManifestPath) is { } priorText ? Manifest.Parse(priorText) : null;
        if (srv.Count == 0)
        {
            // No --server: reuse the recorded stack, so a refresh keeps it without repeating it.
            if (cli.Count == 0 && prior is not null) cli = [.. prior.Clients];
            srv = prior is not null && prior.Servers.Count > 0 ? [.. prior.Servers] : [DefaultServer];
        }
        var tree = LoadShipped();
        var shippedSkills = tree.SkillsDir;
        if (prior?.SkillsDir is { } own && own != shippedSkills)
            throw new ShippedContextException(
                $"agent-context: this project keeps its skills under '{own}' (meta init --skills-dir); "
                + $"dotnet meta agent-docs writes only '{shippedSkills}'. Refresh with: npx meta agent-docs --skills-dir {own}");
        var migration = ChoseMigrateDialect(outDir);
        var assembled = Materialize(tree, srv, cli, DocsRefForVersion(version), migration);
        var alwaysOn = assembled.FindIndex(kv => kv.Key == AlwaysOnPath);
        if (alwaysOn >= 0)
        {
            // The always-on file points at the agent pages only when the project's last `gen` wrote one.
            var template = tree.File(tree.Manifest.GetProperty("agentPagesTemplate").GetString()!);
            var section = RenderAgentPagesSection(template, WiredAgentPages(outDir));
            assembled[alwaysOn] = new(AlwaysOnPath, WithAgentPagesSection(assembled[alwaysOn].Value, section));
        }
        var decision = PlanScaffold(assembled, prior, p => Read(outDir, p), version, srv, cli);
        var created = new List<string>();
        var notes = new List<string>();
        foreach (var (path, text) in decision.Writes)
        {
            Write(outDir, path, text);
            created.Add(path);
        }
        foreach (var (path, text) in decision.Conflicts)
        {
            Write(outDir, path + ".new", text);
            created.Add(path + ".new");
            notes.Add($"{path} appears hand-edited; refreshed version written to {path}.new");
        }
        var manifestText = decision.Manifest.ToJson();
        if (Read(outDir, AgentContextScaffold.ManifestPath) != manifestText)
        {
            Write(outDir, AgentContextScaffold.ManifestPath, manifestText);
            created.Add(AgentContextScaffold.ManifestPath);
        }
        var skills = Path.GetFullPath(Path.Combine(outDir, shippedSkills));
        var top = Path.GetFullPath(outDir);
        foreach (var orphan in decision.Prunes)
        {
            var full = Path.GetFullPath(Path.Combine(outDir, orphan));
            File.Delete(full);
            // Drop a skill directory this just emptied, never the skills directory itself.
            var parent = Path.GetDirectoryName(full);
            while (parent is not null && parent != skills && parent != top
                && Directory.Exists(parent) && !Directory.EnumerateFileSystemEntries(parent).Any())
            {
                Directory.Delete(parent);
                parent = Path.GetDirectoryName(parent);
            }
        }
        foreach (var orphan in decision.Removed)
            notes.Add($"{orphan} is no longer part of this stack but appears hand-edited, so it was "
                + "kept; delete it yourself once you have salvaged anything you want from it.");
        if (wireRoot) WireRoot(outDir, created, notes, refresh: prior is not null);
        return (created, notes);
    }

    /// <summary>The usage line `dotnet meta agent-docs --help` prints.</summary>
    public const string Usage =
        "usage: dotnet meta agent-docs [--server <lang>]... [--client <fw>]... [--out <dir>] [--no-wire-root] [--end-of-turn-check on|off]\n" +
        "  write .metaobjects/AGENTS.md and the metaobjects-* skills for this stack (default --server csharp);\n" +
        "  needs no Node. --server: typescript|java|kotlin|csharp|python|rust (repeatable);\n" +
        "  --client: react|tanstack|angular (repeatable); with neither, the stack the last run recorded.\n" +
        "  --out: the project directory (default: the current one); --no-wire-root: do not add the\n" +
        "  @import to the root AGENTS.md / CLAUDE.md\n" +
        "  --end-of-turn-check: add (on) or remove (off) the Claude Code Stop hook in .claude/settings.json that\n" +
        "  runs `dotnet meta agent-check` as the agent finishes; without the flag that file is not read";

    /// <summary>The command line: parse, run, report. 0 written, 2 refused.</summary>
    public static int Execute(string[] args, TextWriter stdout, TextWriter stderr)
    {
        var servers = new List<string>();
        var clients = new List<string>();
        string? outDir = null;
        var wireRoot = true;
        string? endOfTurnCheck = null;
        for (int i = 0; i < args.Length; i++)
        {
            var a = args[i];
            if (a is "--server" or "--client" or "--out" or "--end-of-turn-check")
            {
                if (i + 1 >= args.Length || args[i + 1].StartsWith("--", StringComparison.Ordinal))
                {
                    stderr.WriteLine($"dotnet meta agent-docs: {a} needs a value\n{Usage}");
                    return 2;
                }
                var value = args[++i];
                if (a == "--server") servers.Add(value);
                else if (a == "--client") clients.Add(value);
                else if (a == "--out") outDir = value;
                else if (value is "on" or "off") endOfTurnCheck = value;
                else
                {
                    stderr.WriteLine($"dotnet meta agent-docs: --end-of-turn-check must be on or off (got '{value}')\n{Usage}");
                    return 2;
                }
            }
            else if (a == "--no-wire-root") wireRoot = false;
            else
            {
                stderr.WriteLine($"unknown flag {a} for `dotnet meta agent-docs`. Valid flags: --client, --end-of-turn-check, --no-wire-root, --out, --server (also accepted everywhere: --help)");
                return 2;
            }
        }
        try
        {
            var dir = Path.GetFullPath(outDir ?? Directory.GetCurrentDirectory());
            var (created, notes) = Run(servers, clients, dir, wireRoot);
            stdout.WriteLine($"Wrote the MetaObjects agent context ({created.Count} files changed): "
                + ".metaobjects/AGENTS.md + the metaobjects-* skills.");
            foreach (var n in notes) stdout.WriteLine($"  {n}");
            stdout.WriteLine("Re-run agent-docs to update; --no-wire-root skips the root AGENTS.md/CLAUDE.md @import.");
            return endOfTurnCheck is null ? 0 : AgentCheckCommand.Switch(dir, endOfTurnCheck == "on", stdout, stderr);
        }
        catch (ShippedContextException e)
        {
            stderr.WriteLine($"dotnet meta agent-docs: {e.Message}");
            return 2;
        }
    }
}
