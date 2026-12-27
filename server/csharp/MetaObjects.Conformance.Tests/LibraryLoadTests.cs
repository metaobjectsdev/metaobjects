using MetaObjects.Core.Relationship;
using MetaObjects.Library;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Conformance.Tests;

/// <summary>
/// The C# port can load the MetaObjects-shipped library packages, so
/// <c>extends: "metaobjects::ai::LlmCallBase"</c> resolves — port parity with TypeScript,
/// Python and Java (#332 / #333).
///
/// <para>The NEGATIVE arm is the half that proves the opt-in is doing the work: without it the
/// same model must still fail. A positive-only test keeps passing if the library is quietly
/// made unconditional, which would put its top-level nodes into the model — and the generated
/// output, and the docs — of every project that never asked for one.</para>
/// </summary>
public class LibraryLoadTests
{
    private const string Model = """
        {
          "metadata.root": {
            "package": "acme::trace",
            "children": [
              { "object.entity": {
                  "name": "AgentCall",
                  "extends": "metaobjects::ai::LlmCallBase",
                  "children": [
                    { "source.rdb": { "@table": "agent_call" } },
                    { "identity.primary": { "name": "pk", "@fields": ["spanId"] } }
                  ]
              } }
            ]
          }
        }
        """;

    private static string WriteModel()
    {
        var dir = Path.Combine(Path.GetTempPath(), "mo-library-load-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, "trace.json"), Model);
        return dir;
    }

    [Fact]
    public void LibrariesOptInMakesTheShippedBaseResolvable()
    {
        var dir = WriteModel();
        try
        {
            var result = MetaDataLoader.FromDirectory(dir, new[] { "ai" });

            Assert.Empty(result.Errors);
            // The library's own nodes are in the model...
            Assert.NotNull(result.Root.Children()
                .FirstOrDefault(c => c.ResolutionKey() == "metaobjects::ai::LlmCallBase"));
            // ...and the project's entity resolves its super against them, inheriting the fields.
            var agentCall = result.Root.Children()
                .FirstOrDefault(c => c.ResolutionKey() == "acme::trace::AgentCall");
            Assert.NotNull(agentCall);
            // ADR-0039: the RESOLVING accessor — traceId is inherited, never declared here.
            Assert.Contains(agentCall!.Children(), c => c.Name == "traceId");
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public void WithoutTheOptInTheSameModelDoesNotResolve()
    {
        var dir = WriteModel();
        try
        {
            var result = MetaDataLoader.FromDirectory(dir);

            Assert.Null(result.Root.Children()
                .FirstOrDefault(c => c.ResolutionKey() == "metaobjects::ai::LlmCallBase"));
            // Named, not merely non-empty: a bare "it failed" assertion would pass if the model
            // failed for any unrelated reason, which would prove nothing about whether the
            // opt-in is what supplies the base.
            Assert.Contains(result.Errors, e => e.Message.Contains("LlmCallBase"));
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    private static LoadResult LoadIam(string permission, string layer = "iam/db")
    {
        var dir = Path.Combine(Path.GetTempPath(), "mo-library-load-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            File.WriteAllText(Path.Combine(dir, "app.json"), $$"""
                { "metadata.root": { "package": "acme::purchasing", "children": [
                  { "api.operational": { "name": "Purchasing", "children": [
                    { "operation.command": { "name": "approve", "@permission": "{{permission}}" } }
                  ] } }
                ] } }
                """);
            return MetaDataLoader.FromDirectory(dir, new[] { layer });
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public void IamDocumentsAPermissionKeyThatPermissionAccepts()
    {
        var result = LoadIam("purchasing.approve");
        Assert.Empty(result.Errors);
        var key = result.Root.FindObject("Permission")!.FindField("key")!;
        Assert.Contains("such as `purchasing.approve`", key.Attr("description") as string);
        // The colon form is refused, so the clean load above is not vacuous.
        Assert.NotEmpty(LoadIam("purchasing:approve").Errors);
    }

    [Fact]
    public void IamGroupAndRoleKeysBelongToAnOrganisation()
    {
        var root = LoadIam("purchasing.approve").Root;
        string[] Keys(string name) => root.FindObject(name)!.SecondaryIdentities()
            .Select(i => $"{i.Name}({string.Join(",", i.Fields)}) {i.Attr("where")}".Trim()).ToArray();

        Assert.Equal(new[] { "uqGroupKey(organisationId,key)" }, Keys("Group"));
        Assert.Equal(
            new[] { "uqRoleKey(organisationId,key)", "uqBuiltInRoleKey(key) organisation_id IS NULL" },
            Keys("Role"));
    }

    [Fact]
    public void IamMembershipWithStatusAndSourceIsStillAJunction()
    {
        var root = LoadIam("purchasing.approve").Root;
        var member = root.FindObject("GroupMember")!;
        foreach (var (name, dflt) in new[] { ("status", "active"), ("source", "manual") })
        {
            var field = member.FindField(name)!;
            Assert.Equal(true, field.Attr("required"));
            Assert.Equal(dflt, field.Default);
        }
        var user = root.FindObject("User")!;
        var groups = user.Relationships().Single(r => r.Name == "groups");
        Assert.Equal(new M2MFields("userId", "groupId"), M2MDerivation.DeriveM2MFields(groups, user, root));
    }

    [Theory]
    [InlineData("iam", "iam/signin")]
    [InlineData("iam/db", "iam/signin-db")]
    public void IamSignInLayerAddsSixRecordsThatHoldOnlyATokenHash(string @base, string layer)
    {
        Dictionary<string, string[]> Objects(string token)
        {
            var result = LoadIam("purchasing.approve", token);
            Assert.Empty(result.Errors);
            return result.Root.Objects()
                .ToDictionary(o => o.Name, o => o.Children().Select(c => c.Name).ToArray());
        }

        var before = Objects(@base);
        var after = Objects(layer);
        foreach (var (name, members) in before) Assert.Equal(members, after[name]);
        Assert.Equal(
            new[] { "ApiToken", "EmailDomain", "Invitation", "Session", "SignInConnection", "UserIdentity" },
            after.Keys.Except(before.Keys).OrderBy(n => n, StringComparer.Ordinal));
        foreach (var name in new[] { "ApiToken", "Invitation", "Session" })
            Assert.Equal(
                new[] { "tokenHash", "tokenPrefix" },
                after[name].Where(m => m.StartsWith("token", StringComparison.Ordinal)));
    }

    /// <summary><c>audit</c> alone says nothing about storage; <c>audit/db</c> adds one table and
    /// the read-only view over it, and no field of either marks an actor or an organisation as a
    /// reference to another library.</summary>
    [Theory]
    [InlineData("audit", 0)]
    [InlineData("audit/db", 1)]
    public void AuditIsOneTableAndTheViewPeopleReadItThrough(string layer, int sources)
    {
        var result = LoadIam("purchasing.approve", layer);
        Assert.Empty(result.Errors);
        Assert.Equal(new[] { "AuditEntry", "AuditRecord" }, result.Root.Objects().Select(o => o.Name));
        foreach (var obj in result.Root.Objects())
        {
            Assert.Equal(
                new[]
                {
                    "id", "occurredAt", "actorKind", "actorId", "organisationId", "objectName",
                    "recordKey", "action", "operation", "valuesBefore", "valuesAfter", "reason",
                },
                obj.Fields().Select(f => f.Name));
            Assert.Equal(sources, obj.Children().Count(c => c.Type == "source"));
            Assert.DoesNotContain(obj.Children(), c => c.SubType == "reference");
        }
    }

    /// <summary><c>timers</c> declares TimerQuestion, TimerRow and the GET /timers query with
    /// permission <c>timers.read</c>, and declares no storage source.</summary>
    [Fact]
    public void TimersDeclaresQuestionRowAndGuardedReadQuery()
    {
        var result = LoadIam("purchasing.approve", "timers");
        Assert.Empty(result.Errors);
        Assert.Equal(new[] { "TimerQuestion", "TimerRow" }, result.Root.Objects().Select(o => o.Name));
        var question = result.Root.Objects().Single(o => o.Name == "TimerQuestion");
        Assert.Equal(
            new[] { "includeZero", "slowerThanMs", "minCalls", "changedSince", "top" },
            question.Fields().Select(f => f.Name));
        var row = result.Root.Objects().Single(o => o.Name == "TimerRow");
        Assert.Equal(
            new[] { "name", "kind", "calls", "failed", "totalMs", "p50Ms", "p95Ms", "maxMs" },
            row.Fields().Select(f => f.Name));
        foreach (var obj in result.Root.Objects())
            Assert.Equal(0, obj.Children().Count(c => c.Type == "source"));
        var api = Assert.Single(result.Root.Children().Where(c => c.Type == "api" && c.SubType == "operational" && c.Name == "Timers"));
        var op = Assert.Single(api.Children().Where(c => c.Type == "operation" && c.SubType == "query" && c.Name == "timers"));
        Assert.Equal("timers.read", op.Attr("permission"));
        Assert.Equal(true, op.Attr("many"));
    }

    [Fact]
    public void AnUnknownPackageContributesNoSourcesAndIsNotAnError()
    {
        // The cross-port contract for the PROGRAMMATIC door. A caller asking for a package this
        // version does not ship must still be able to load its own metadata; the callers that
        // read the name from a human validate first.
        Assert.Empty(LibrarySources.Resolve(new[] { "nosuchpackage" }));
        Assert.Empty(LibrarySources.Resolve(null));
    }

    [Fact]
    public void KnownPackagesNamesWhatThisBuildShips()
    {
        var known = LibrarySources.KnownPackages();
        Assert.Contains("ai", known);
        Assert.Equal(known.OrderBy(k => k, StringComparer.Ordinal).ToList(), known);
    }

    /// <summary>
    /// <c>LibraryPackages()</c> decides whether a requirement came from a shipped library, and so
    /// whether object coverage is measured at all. It is read from the embedded manifests; this
    /// holds it to exactly the packages of the manifests the repository ships under
    /// <c>library/*/library.json</c>.
    /// </summary>
    [Fact]
    public void LibraryPackagesIsExactlyThePackagesOfTheShippedManifests()
    {
        var libraryDir = RepoLibraryDir();
        var manifests = Directory.GetFiles(libraryDir, "library.json", SearchOption.AllDirectories);
        Assert.NotEmpty(manifests);

        var expected = new SortedSet<string>(StringComparer.Ordinal);
        foreach (var manifest in manifests)
        {
            using var doc = System.Text.Json.JsonDocument.Parse(File.ReadAllText(manifest));
            foreach (var p in doc.RootElement.GetProperty("packages").EnumerateArray()) expected.Add(p.GetString()!);
        }
        Assert.NotEmpty(expected); // a manifest that declares no package would make this vacuous

        Assert.Equal(expected, new SortedSet<string>(LibrarySources.LibraryPackages(), StringComparer.Ordinal));
    }

    private static string RepoLibraryDir()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            if (Directory.Exists(Path.Combine(dir.FullName, "library")) && Directory.Exists(Path.Combine(dir.FullName, "server")))
                return Path.Combine(dir.FullName, "library");
        }
        throw new InvalidOperationException("could not locate the repo-root library/ directory from " + AppContext.BaseDirectory);
    }

    /// <summary>
    /// The freshness gate: the embed must equal the canonical tree byte for byte.
    ///
    /// <para>Skipped per-ref when the repo-root <c>library/</c> tree is unreachable — the
    /// published-package case, where there is nothing to compare against. In a checkout, which
    /// is where this test actually runs, the comparison is live.</para>
    /// </summary>
    [Fact]
    public void TheEmbedIsByteIdenticalToTheCanonicalTree()
    {
        foreach (var (reference, embedded) in EmbeddedLibrary.Content)
        {
            var onDisk = LibrarySources.OnDiskContent(reference);
            if (onDisk is null) continue; // not a checkout — nothing to compare
            Assert.True(onDisk == embedded,
                $"EmbeddedLibrary is stale for ref \"{reference}\" — "
                + "run: bun run scripts/generate-embedded-library.ts");
        }
    }
}
