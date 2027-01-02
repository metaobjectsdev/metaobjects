// RequirementCheck — the requirement (capability) gate `dotnet meta verify` runs.
//
// Requirements are METADATA: `requirement.functional` / `requirement.architectural` are
// registered metamodel types. So this file parses NOTHING. It reads `requirement.*` nodes
// off the already-loaded model and checks the things the loader cannot (ADR-0057).
//
// Division of labour:
//
//   LOADER (unconditional)   the `@status` enum, required attrs, child rules, levels
//                            being integers.
//   VERIFY  (conditional)    `@implementedBy` resolution, whose SEVERITY DEPENDS ON
//                            `@status`: a `planned` requirement names nodes that do not
//                            exist YET, so a loader reference descriptor, which always
//                            errors, would make every recorded intention fail to load.
//
// Ported 1:1 from the TypeScript reference, server/typescript/packages/cli/src/lib/
// requirement-check.ts. The codes, their conditions, their ORDER and their message text are
// copied from it, and fixtures/requirement-check-conformance/ holds this port to it.
//
// What a clean run proves is referential integrity. It never proves that a status is true,
// or that a claimed node implements the requirement claiming it.

using System.Globalization;
using MetaObjects.Config;
using MetaObjects.Core.Documentation;
using MetaObjects.Library;
using MetaObjects.Meta;

namespace MetaObjects.Core.Requirement;

/// <summary>One finding of the requirement gate.</summary>
/// <param name="Severity"><c>error</c> or <c>warn</c>.</param>
/// <param name="Code">The diagnostic code.</param>
/// <param name="Path">
/// The subject's ADDRESS, the dotted chain of requirement names with no package. Two branches of
/// a ledger may reuse a NAME, so a bare name does not locate the node. Null when the subject is
/// an entity (object coverage names the entity in its message instead).
/// </param>
/// <param name="Message">The message text.</param>
public sealed record RequirementDiagnostic(string Severity, string Code, string? Path, string Message);

/// <summary>A requirement paired with its ADDRESS: the dotted chain of requirement names from the root.</summary>
public sealed record AddressedRequirement(MetaRequirement Node, string Path);

public enum RequirementVerificationStatus
{
    Verified,
    Failed,
    Skipped,
    Missing,
}

public sealed record RequirementVerificationState(
    RequirementVerificationStatus Status,
    IReadOnlyList<string> Ids,
    IReadOnlyList<KeyValuePair<string, IReadOnlyList<string>>> SharedKeys);

/// <summary>
/// What one run computes once and both the gate and the summary read, so the printed summary
/// cannot disagree with the diagnostics beneath it.
/// </summary>
public sealed record RequirementScan(
    IReadOnlyList<AddressedRequirement> Addressed,
    IReadOnlySet<string> ClaimedObjects,
    bool MeasureCoverage,
    bool RequireImplementers,
    string RequirementsMissing = "warn",
    IReadOnlyDictionary<MetaRequirement, int>? EstateLinks = null,
    IReadOnlyDictionary<string, TestOutcome>? TestResults = null,
    bool RequireVerified = false,
    IReadOnlyDictionary<MetaRequirement, RequirementVerificationState>? VerificationByReq = null)
{
    /// <summary><c>verify.requirements.levels</c>, <c>levelOne</c> and <c>answered</c> (ADR-0057
    /// Amendment 3). At their defaults they ask nothing.</summary>
    public RulesSettings Settings { get; init; } = RulesSettings.Default;

    /// <summary>The requirements that are the PROJECT's: not a shipped library's and not a
    /// dependency's. The level settings look at these only.</summary>
    public IReadOnlySet<MetaRequirement> ProjectOwned { get; init; } =
        new HashSet<MetaRequirement>(ReferenceEqualityComparer.Instance);
}

/// <summary>
/// Counts behind the summary line printed on every run, clean or not. <c>EntitiesTotal</c> and
/// <c>EntitiesClaimed</c> are null when coverage was not measured: absence is the honest reading
/// of "this project authored no requirement of its own, so it asked to be held to none".
/// </summary>
public sealed record RequirementSummary(
    int Total,
    int Functional,
    int Architectural,
    IReadOnlyDictionary<string, int> ByStatus,
    int Undecided,
    int DeferredUntracked,
    int? EntitiesClaimed,
    int? EntitiesTotal,
    int LiveLinked = 0,
    bool VerificationMeasured = false,
    int UntouchedStubs = 0,
    int? LiveVerified = null,
    int? LiveNotVerified = null,
    int? LiveFailed = null,
    int? LiveSkipped = null,
    int? LiveMissing = null);

/// <summary>The requirement gate: the walk, the scan, the checks and the summary.</summary>
public static class RequirementCheck
{
    public const string SeverityError = "error";
    public const string SeverityWarn = "warn";

    public const string ERR_REQUIREMENT_LINK_ABOVE_FLOOR = "ERR_REQUIREMENT_LINK_ABOVE_FLOOR";
    public const string ERR_REQUIREMENT_DANGLING_REF = "ERR_REQUIREMENT_DANGLING_REF";
    public const string ERR_REQUIREMENT_BAD_LEVEL = "ERR_REQUIREMENT_BAD_LEVEL";
    public const string ERR_REQUIREMENT_LEVEL_NESTING = "ERR_REQUIREMENT_LEVEL_NESTING";
    public const string ERR_REQUIREMENT_NO_LEVEL = "ERR_REQUIREMENT_NO_LEVEL";
    public const string ERR_REQUIREMENT_NO_LEVEL_ONE = "ERR_REQUIREMENT_NO_LEVEL_ONE";
    public const string ERR_REQUIREMENT_L5_WITHOUT_L4 = "ERR_REQUIREMENT_L5_WITHOUT_L4";
    public const string ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE = "ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE";
    public const string ERR_REQUIREMENT_UNANSWERED = "ERR_REQUIREMENT_UNANSWERED";
    public const string ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS = "ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS";
    public const string WARN_REQUIREMENT_OBJECT_UNCLAIMED = "WARN_REQUIREMENT_OBJECT_UNCLAIMED";
    public const string WARN_REQUIREMENT_DISPOSITION_NOT_APPLICABLE = "WARN_REQUIREMENT_DISPOSITION_NOT_APPLICABLE";
    public const string WARN_REQUIREMENT_DEFERRED_UNTRACKED = "WARN_REQUIREMENT_DEFERRED_UNTRACKED";
    public const string WARN_REQUIREMENT_LEDGER_EMPTY = "WARN_REQUIREMENT_LEDGER_EMPTY";
    public const string WARN_REQUIREMENT_NOTHING_IMPLEMENTS = "WARN_REQUIREMENT_NOTHING_IMPLEMENTS";
    public const string WARN_REQUIREMENT_LIVE_NOT_VERIFIED = "WARN_REQUIREMENT_LIVE_NOT_VERIFIED";

    /// <summary>
    /// Severity of the object-coverage gate. It stays a warning: on a real estate carrying a
    /// single requirement it reports every entity, and at error a project adopting requirements
    /// incrementally would fail its first <c>verify</c> after authoring one entry.
    /// </summary>
    public const string OBJECT_COVERAGE_SEVERITY = SeverityWarn;

    // -- the walk and the address -----------------------------------------------------------

    /// <summary>
    /// Every <c>requirement.*</c> node in the tree, at any nesting depth, each with its dotted
    /// path. Hierarchy IS nesting, so this is a walk. It descends through EVERY node, not only
    /// through requirements: a requirement somewhere the child rules did not anticipate is
    /// still gated, which is the fail-closed direction for a gate. Only a requirement
    /// contributes a path segment.
    /// </summary>
    public static IReadOnlyList<AddressedRequirement> CollectAddressed(MetaData root)
    {
        var output = new List<AddressedRequirement>();
        Walk(root, "", output);
        return output;
    }

    private static void Walk(MetaData node, string prefix, List<AddressedRequirement> output)
    {
        foreach (var c in node.Children())
        {
            // Only a requirement contributes a path segment; an intervening non-requirement
            // node is walked THROUGH, so the address stays the requirement hierarchy.
            var isReq = c.Type == TYPE_REQUIREMENT;
            var path = isReq ? (prefix.Length == 0 ? c.Name : $"{prefix}.{c.Name}") : prefix;
            if (isReq) output.Add(new AddressedRequirement((MetaRequirement)c, path));
            Walk(c, path, output);
        }
    }

    /// <summary>
    /// The package a requirement resolves references in. The node's own declared package, else
    /// that of the nearest enclosing node that declares one, else the file's default package,
    /// else <c>""</c>.
    /// </summary>
    /// <remarks>
    /// Walks the parent chain to the nearest node that declares a <c>package</c>; with none, takes the
    /// file-default package of the top-level node the requirement hangs under, else <c>""</c>
    /// (ADR-0059 D3/D10). A child contributed by a different document than its merge target thereby
    /// resolves like the node it hangs under, never like the document that contributed it. Applies to
    /// requirements only: <c>extends</c> resolution is unchanged.
    /// </remarks>
    public static string EffectivePackage(MetaData node)
    {
        MetaData cur = node;
        while (string.IsNullOrEmpty(cur.Package) && cur.Parent is { Parent: not null } up) cur = up;
        return !string.IsNullOrEmpty(cur.Package) ? cur.Package : cur.FileDefaultPackage ?? "";
    }

    // -- the scan ---------------------------------------------------------------------------

    /// <summary>
    /// Walk the model once and resolve every claim once.
    /// </summary>
    /// <param name="measureCoverage">
    /// Force coverage on or off instead of deriving it from who authored the requirements.
    /// Null derives it: coverage is measured once the project authored a requirement of its own.
    /// </param>
    /// <param name="requireImplementers">
    /// The strict switch: raise <see cref="WARN_REQUIREMENT_NOTHING_IMPLEMENTS"/> to an error.
    /// </param>
    public static RequirementScan Scan(
        MetaData root,
        bool? measureCoverage = null,
        bool requireImplementers = false,
        string requirementsMissing = "warn",
        IReadOnlyDictionary<string, TestOutcome>? testResults = null,
        bool requireVerified = false)
        => Scan(
            root, RulesSettings.Default with { RequirementsMissing = requirementsMissing },
            measureCoverage, requireImplementers, testResults, requireVerified);

    /// <summary>
    /// The same walk under the project's settings, as <c>verify</c> and <c>gen</c> both take them: every
    /// <c>verify.requirements</c> key the gate itself reads comes from <paramref name="settings"/>.
    /// <c>verified</c> is not one: a caller decides it with its flag and its environment.
    /// </summary>
    public static RequirementScan Scan(
        MetaData root,
        RulesSettings settings,
        bool? measureCoverage = null,
        bool requireImplementers = false,
        IReadOnlyDictionary<string, TestOutcome>? testResults = null,
        bool requireVerified = false)
    {
        var addressed = CollectLedger(root);
        var projectOwned = ProjectOwned(addressed, (root as MetaRoot)?.ImportScope);
        var estateLinks = CollectEstateTypedLinkCounts(root);
        var verificationByReq = testResults is not null
            ? VerificationStates(root, testResults)
            : new Dictionary<MetaRequirement, RequirementVerificationState>(ReferenceEqualityComparer.Instance);
        return new RequirementScan(
            addressed,
            ClaimedObjectKeys(root, addressed.Select(a => a.Node)),
            measureCoverage ?? projectOwned.Count > 0,
            requireImplementers,
            settings.RequirementsMissing,
            estateLinks,
            testResults,
            requireVerified,
            verificationByReq)
        {
            Settings = settings,
            ProjectOwned = projectOwned,
        };
    }

    /// <summary>True when a requirement is a live L4/L5 functional requirement subject to test-result verification.</summary>
    public static bool IsVerifiableLiveRequirement(MetaRequirement req) =>
        !req.IsArchitectural()
        && req.Status == REQUIREMENT_STATUS_LIVE
        && req.RawLevel is >= REQUIREMENT_LINK_FLOOR_LEVEL;

    /// <summary>
    /// Collect typed ref-facet links between requirements and non-requirement nodes (outgoing
    /// <c>requirement.* -&gt; non-requirement</c> and incoming <c>non-requirement -&gt; requirement.*</c>).
    /// Requirement-to-requirement links (such as <c>@supersededBy</c>) are excluded.
    /// </summary>
    private static Dictionary<MetaRequirement, int> CollectEstateTypedLinkCounts(MetaData root)
    {
        var counts = new Dictionary<MetaRequirement, int>(ReferenceEqualityComparer.Instance);
        WalkEstateLinks(root, counts);
        return counts;
    }

    private static void WalkEstateLinks(MetaData node, Dictionary<MetaRequirement, int> counts)
    {
        if (node is not MetaRoot)
        {
            var sourceIsReq = node is MetaRequirement;
            var seenAttrNames = new HashSet<string>(StringComparer.Ordinal);
            var seenSupers = new HashSet<MetaData>(ReferenceEqualityComparer.Instance);
            for (MetaData? cur = node; cur is not null && seenSupers.Add(cur); cur = cur.SuperData)
            {
                // ADR-0039: own — walking the super chain to implement resolving attribute lookup.
                foreach (var attrName in cur.OwnAttrs().Keys)
                {
                    if (!seenAttrNames.Add(attrName)) continue;
                    if (cur.ResolvedTargetOf(attrName) is { } single)
                    {
                        RecordEstateLink(node, sourceIsReq, single, counts);
                    }
                    else if (cur.ResolvedTargetsOf(attrName) is { } list)
                    {
                        foreach (var target in list)
                        {
                            if (target is not null) RecordEstateLink(node, sourceIsReq, target, counts);
                        }
                    }
                }
            }
        }
        foreach (var child in node.Children())
        {
            WalkEstateLinks(child, counts);
        }
    }

    private static void RecordEstateLink(
        MetaData source, bool sourceIsReq, MetaData target, Dictionary<MetaRequirement, int> counts)
    {
        var targetIsReq = target is MetaRequirement;
        if (sourceIsReq && !targetIsReq)
        {
            var req = (MetaRequirement)source;
            counts[req] = counts.GetValueOrDefault(req) + 1;
        }
        else if (!sourceIsReq && targetIsReq)
        {
            var req = (MetaRequirement)target;
            counts[req] = counts.GetValueOrDefault(req) + 1;
        }
    }

    private sealed record GrainIdentities(
        IReadOnlyList<RequirementTestIdentity> Concern,
        IReadOnlyList<RequirementTestIdentity> Member);

    private static GrainIdentities IdentitiesByGrain(WalkedRequirement walked) =>
        new(IdentitiesOf(walked, RequirementTestGrain.Concern), IdentitiesOf(walked, RequirementTestGrain.Member));

    private static IReadOnlyList<RequirementTestIdentity> IdentitiesOf(
        WalkedRequirement walked, RequirementTestGrain grain) =>
        RequirementTestIdentities.Units(walked, grain)
            .Select(unit => RequirementTestIdentities.IdentityOf(walked, unit.Unit))
            .ToList();

    /// <summary>Verification state of every live L4/L5 functional requirement in the ledger.</summary>
    private static Dictionary<MetaRequirement, RequirementVerificationState> VerificationStates(
        MetaData root, IReadOnlyDictionary<string, TestOutcome> testResults)
    {
        var walked = RequirementTestIdentities.Walk(root)
            .Select(w => (
                w.Node,
                Fqn: RequirementTestIdentities.AddressOf(w.View.Package, w.View.Path),
                Grains: IdentitiesByGrain(w)))
            .ToList();
        var keyOwners = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
        foreach (var (_, fqn, grains) in walked)
        {
            foreach (var identity in grains.Concern.Concat(grains.Member))
            {
                if (!keyOwners.TryGetValue(identity.WitnessKey, out var owners))
                    keyOwners[identity.WitnessKey] = owners = new HashSet<string>(StringComparer.Ordinal);
                owners.Add(fqn);
            }
        }
        var states = new Dictionary<MetaRequirement, RequirementVerificationState>(ReferenceEqualityComparer.Instance);
        foreach (var (node, fqn, grains) in walked)
        {
            if (IsVerifiableLiveRequirement(node))
                states[node] = EvaluateRequirementResults(fqn, grains, testResults, keyOwners);
        }
        return states;
    }

    private static RequirementVerificationState EvaluateRequirementResults(
        string fqn,
        GrainIdentities grains,
        IReadOnlyDictionary<string, TestOutcome> testResults,
        IReadOnlyDictionary<string, HashSet<string>> keyOwners)
    {
        bool IsShared(RequirementTestIdentity identity) => keyOwners[identity.WitnessKey].Count > 1;

        TestOutcome? OutcomeOf(RequirementTestIdentity identity)
        {
            TestOutcome? byId = testResults.TryGetValue(identity.Id, out var o1) ? o1 : null;
            if (IsShared(identity) || !testResults.TryGetValue(identity.WitnessKey, out var byKey)) return byId;
            return RequirementResults.Merge(byId, byKey);
        }

        bool AllPassed(IReadOnlyList<RequirementTestIdentity> set) =>
            set.All(identity => OutcomeOf(identity) == TestOutcome.Passed);

        if (AllPassed(grains.Concern) || AllPassed(grains.Member))
        {
            return new RequirementVerificationState(RequirementVerificationStatus.Verified, [], []);
        }

        var reportMember = grains.Member.Any(identity => OutcomeOf(identity) is not null)
            && grains.Concern.All(identity => OutcomeOf(identity) is null);
        var reported = (reportMember ? grains.Member : grains.Concern)
            .OrderBy(identity => identity.Id, StringComparer.Ordinal);

        var failedIds = new List<string>();
        var skippedIds = new List<string>();
        var missingIds = new List<string>();
        var sharedKeys = new List<KeyValuePair<string, IReadOnlyList<string>>>();
        foreach (var identity in reported)
        {
            if (IsShared(identity) && !testResults.ContainsKey(identity.Id)
                && sharedKeys.All(shared => shared.Key != identity.WitnessKey))
            {
                sharedKeys.Add(new(identity.WitnessKey, keyOwners[identity.WitnessKey]
                    .Where(owner => owner != fqn)
                    .Order(StringComparer.Ordinal)
                    .ToList()));
            }
            var outcome = OutcomeOf(identity);
            if (outcome == TestOutcome.Passed) continue;
            if (outcome == TestOutcome.Failed) failedIds.Add(identity.Id);
            else if (outcome == TestOutcome.Skipped) skippedIds.Add(identity.Id);
            else missingIds.Add(identity.Id);
        }
        if (failedIds.Count > 0)
            return new RequirementVerificationState(RequirementVerificationStatus.Failed, failedIds, sharedKeys);
        if (skippedIds.Count > 0)
            return new RequirementVerificationState(RequirementVerificationStatus.Skipped, skippedIds, sharedKeys);
        return new RequirementVerificationState(RequirementVerificationStatus.Missing, missingIds, sharedKeys);
    }

    /// <summary>
    /// The requirements the ADOPTER authored. A library ships its own ledger, and without this,
    /// opting into a library would switch the unclaimed-entity gate on across a project that has
    /// never written a requirement. Provenance is the library's declared PACKAGE, a manifest fact.
    /// An overlay on a library requirement stays in the library's package, so it neither activates
    /// coverage nor is looked at by the level settings.
    /// </summary>
    private static HashSet<MetaRequirement> ProjectOwned(IReadOnlyList<AddressedRequirement> addressed, ImportScope? imports)
    {
        var libraryPackages = LibrarySources.LibraryPackages();
        // FR-023: a dependency's requirement, inherited or not, is the publisher's design for the same
        // reason a library's is, and cannot switch coverage on either.
        return addressed
            .Where(a =>
            {
                var pkg = EffectivePackage(a.Node);
                return !libraryPackages.Contains(pkg)
                    && !(imports?.Imported(RequirementTestIdentities.AddressOf(pkg, a.Path)) ?? false);
            })
            .Select(a => a.Node)
            .ToHashSet<MetaRequirement>(ReferenceEqualityComparer.Instance);
    }

    /// <summary>
    /// The requirements that are this project's ledger: every loaded requirement but a dependency's
    /// that <c>requirements.inherit</c> does not name (<see cref="ImportScope.InLedger"/>, read from the
    /// root). One left out is still loaded, so an overlay of it resolves, and nothing here or in the
    /// requirement-tests generator addresses it.
    /// </summary>
    public static IReadOnlyList<AddressedRequirement> CollectLedger(MetaData root)
    {
        var imports = (root as MetaRoot)?.ImportScope;
        var all = CollectAddressed(root);
        if (imports is null) return all;
        return all.Where(a => imports.InLedger(RequirementTestIdentities.AddressOf(EffectivePackage(a.Node), a.Path))).ToList();
    }

    /// <summary>
    /// Resolution keys of every object claimed by a requirement. Shared by the gate and the
    /// summary. A PLANNED requirement never contributes, so declaring an intention cannot clear
    /// an unclaimed-entity warning. An ARCHITECTURAL claim also covers every root-level object
    /// whose resolved super chain reaches the owner; a functional claim does not.
    /// </summary>
    private static HashSet<string> ClaimedObjectKeys(MetaData root, IEnumerable<MetaRequirement> requirements)
    {
        var claimed = new HashSet<string>(StringComparer.Ordinal);
        foreach (var req in requirements)
        {
            if (req.IsPlanned()) continue;
            var referrerPkg = EffectivePackage(req);
            foreach (var reference in req.ImplementedBy)
            {
                var split = RequirementClaims.SplitMemberRef(reference);
                var node = RequirementClaims.ResolveClaimTarget(root, split.Owner, referrerPkg);
                if (node is null) continue;
                if (split.Path.Count > 0 && RequirementClaims.ResolveMember(node, split.Path) is null) continue;
                claimed.Add(node.ResolutionKey());
                // ARCHITECTURAL claims propagate DOWN the extends chain; functional ones do not.
                // A policy claimed on an abstract base genuinely holds for everything extending
                // it. A functional claim says an entity exists for a REASON, and inheriting a
                // reason from a shared base would mean adding an entity no longer forces anyone
                // to say what it is for.
                if (req.IsArchitectural())
                {
                    foreach (var sub in SubtypesOf(root, node)) claimed.Add(sub);
                }
            }
        }
        return claimed;
    }

    /// <summary>
    /// Resolution keys of every root-level object whose RESOLVED super chain reaches
    /// <paramref name="ancestor"/>. Walks the resolved super pointer, never the raw
    /// <c>extends</c> string, so a cross-package reference resolves the way the loader resolved
    /// it.
    /// </summary>
    private static List<string> SubtypesOf(MetaData root, MetaData ancestor)
    {
        var output = new List<string>();
        foreach (var cand in root.Children())
        {
            if (cand.Type != TYPE_OBJECT || ReferenceEquals(cand, ancestor)) continue;
            var seen = new HashSet<MetaData>(ReferenceEqualityComparer.Instance);
            var cur = cand.SuperData;
            while (cur is not null && seen.Add(cur))
            {
                if (ReferenceEquals(cur, ancestor))
                {
                    output.Add(cand.ResolutionKey());
                    break;
                }
                cur = cur.SuperData;
            }
        }
        return output;
    }

    /// <summary>
    /// The entities object coverage measures: root-level, non-abstract <c>object.entity</c>.
    /// <c>object.value</c> and <c>object.projection</c> are exempt: a value is a shape, and a
    /// projection is derived from an entity that is itself claimable. An abstract entity is
    /// shape, not data.
    /// </summary>
    private static List<MetaData> CoverableEntities(MetaData root) =>
        // ADR-0039 sanctioned own-only read: abstractness describes THIS declaration and is
        // never inherited, so IsAbstract is read as the node's own flag.
        root.Children()
            .Where(n => n.Type == TYPE_OBJECT && n.SubType == OBJECT_SUBTYPE_ENTITY && !n.IsAbstract)
            // FR-023: an entity a metadata dependency owns is not this project's to claim; a dependency's
            // own coverage is its publisher's gate. MetaRoot.InScope is the rule.
            .Where(n => (root as MetaRoot)?.ImportScope?.InScope(n.ResolutionKey()) ?? true)
            .ToList();

    /// <summary>
    /// Coverable entities that are not a shipped library's and have a writable source among their
    /// RESOLVING children (inherited via extends counts, ADR-0039). The count behind
    /// <see cref="WARN_REQUIREMENT_LEDGER_EMPTY"/>.
    /// </summary>
    private static int WritableProjectEntities(MetaData root)
    {
        var libraryPackages = LibrarySources.LibraryPackages();
        var n = 0;
        foreach (var ent in CoverableEntities(root))
        {
            var key = ent.ResolutionKey();
            var sep = key.LastIndexOf(PACKAGE_SEPARATOR, StringComparison.Ordinal);
            if (libraryPackages.Contains(sep < 0 ? "" : key[..sep])) continue;
            if (ent.Children().Any(c => c is MetaSource ms && ms.IsWritable())) n++;
        }
        return n;
    }

    /// <summary>
    /// True when this requirement, or anything nested beneath it, has a typed link
    /// (<c>@implementedBy</c> or an estate <c>ref</c>-facet link).
    /// </summary>
    private static bool SubtreeHasTypedLink(MetaRequirement req, IReadOnlyDictionary<MetaRequirement, int>? estateLinks)
    {
        if (req.ImplementedBy.Count > 0 || (estateLinks is not null && estateLinks.GetValueOrDefault(req) > 0))
            return true;
        foreach (var child in req.Children())
        {
            if (child.Type != TYPE_REQUIREMENT) continue;
            if (SubtreeHasTypedLink((MetaRequirement)child, estateLinks)) return true;
        }
        return false;
    }

    private static bool IsCleanlyLinked(
        MetaData root, MetaRequirement req, IReadOnlyDictionary<MetaRequirement, int>? estateLinks)
    {
        var refs = req.ImplementedBy;
        var estateCount = estateLinks is not null ? estateLinks.GetValueOrDefault(req) : 0;
        if (refs.Count == 0 && estateCount == 0) return false;
        var referrerPkg = EffectivePackage(req);
        foreach (var reference in refs)
        {
            if (RequirementClaims.ResolveClaim(root, reference, referrerPkg) is null) return false;
        }
        return true;
    }

    // -- the ledger -------------------------------------------------------------------------

    /// <summary>
    /// Resolve a <c>@supersededBy</c> reference to a requirement in the same ledger (FR-039).
    ///
    /// <para>Resolves against the LEDGER, not the model: a capability is replaced by another
    /// capability. Pointing this at an entity would be <c>@implementedBy</c> wearing a
    /// different name, and <c>@implementedBy</c> is exactly what a retired entry may not have.
    /// A bare path is looked up across every package, and the first requirement in walk order
    /// wins.</para>
    /// </summary>
    public static MetaRequirement? ResolveRequirementRef(
        IReadOnlyList<AddressedRequirement> addressed, string reference, string referrerPkg)
    {
        var keyed = new Dictionary<string, MetaRequirement>(StringComparer.Ordinal);
        foreach (var (node, path) in addressed)
        {
            var pkg = EffectivePackage(node);
            if (pkg.Length > 0) keyed[$"{pkg}{PACKAGE_SEPARATOR}{path}"] = node;
            // The bare path is registered too, so a single-package ledger can reference without
            // repeating its own package on every line.
            keyed.TryAdd(path, node);
        }
        // An FQN binds exactly; a bare ref prefers the referrer's own package.
        if (keyed.TryGetValue(reference, out var exact)) return exact;
        if (referrerPkg.Length > 0 && keyed.TryGetValue($"{referrerPkg}{PACKAGE_SEPARATOR}{reference}", out var local))
            return local;
        return null;
    }

    // -- the project's own rules (ADR-0057 Amendment 3) --------------------------------------

    /// <summary>
    /// What <c>verify.requirements.levels: required</c> refuses about one requirement. A requirement
    /// with no level has nothing to place, so it gets that one error; a functional one already has
    /// <see cref="ERR_REQUIREMENT_BAD_LEVEL"/> for it, as has a level outside 1 to 5. Nesting is checked
    /// on every run, so only the top entry is asked for the level 1 above it.
    /// </summary>
    private static IEnumerable<RequirementDiagnostic> PlaceErrors(MetaRequirement req, string path)
    {
        if (req.RawLevel is not { } level)
        {
            if (req.IsArchitectural())
            {
                yield return Error(ERR_REQUIREMENT_NO_LEVEL, path,
                    "has no level. This project sets verify.requirements.levels to \"required\": nest it under " +
                    "the quality it belongs to and give it a level below its parent.");
            }
            yield break;
        }
        if (level is < REQUIREMENT_MIN_LEVEL or > REQUIREMENT_MAX_LEVEL) yield break;

        var parent = req.Parent is { Type: TYPE_REQUIREMENT } up ? (MetaRequirement)up : null;
        if (parent is null && level > REQUIREMENT_LEVEL_SOLUTION)
        {
            yield return Error(ERR_REQUIREMENT_NO_LEVEL_ONE, path, Invariant(
                $"is level {level} and has no parent. Nest it under the level {REQUIREMENT_LEVEL_SOLUTION} it belongs to."));
        }
        if (!req.IsArchitectural() && level == REQUIREMENT_LEVEL_MEMBER && parent?.RawLevel != REQUIREMENT_LINK_FLOOR_LEVEL)
        {
            yield return Error(ERR_REQUIREMENT_L5_WITHOUT_L4, path,
                "says how something works, but no level 4 above it says what. Nest it under the level 4 it " +
                "explains, or make it level 4 if it is a feature of its own.");
        }
    }

    /// <summary>
    /// Why a default from a package in <c>verify.requirements.answered</c> has no answer yet, or null
    /// when it has one. It reads THAT there is an answer, never whether the answer is true.
    /// <c>deferred</c> is an answer (an untracked one keeps its own warning), and so is <c>retired</c>.
    /// </summary>
    private static string? UnansweredMessage(
        MetaRequirement req, IReadOnlyDictionary<MetaRequirement, int>? estateLinks)
    {
        // ADR-0039: resolving, since a requirement may take its notes through `extends`.
        var hasNotes = !string.IsNullOrWhiteSpace(req.Attr(DocumentationConstants.DOC_ATTR_NOTES) as string);
        if (req.HasOutstandingWork())
        {
            if (req.Disposition is not { } disposition)
            {
                return "nobody has answered this default. Set status live with the claim that makes it true, or " +
                    "disposition deferred with a ticket, or, when it does not apply, disposition accepted with the " +
                    "reason in notes.";
            }
            return disposition == REQUIREMENT_DISPOSITION_ACCEPTED && !hasNotes
                ? "is accepted without a reason. Say in notes why this default does not apply here, or why the " +
                  "gap stays open."
                : null;
        }
        return req.Status == REQUIREMENT_STATUS_LIVE && !hasNotes && !SubtreeHasTypedLink(req, estateLinks)
            ? "is live, and nothing says what makes it true. Nest the claim that makes it true under it, with " +
              "its implementedBy, or name the tool or the person that checks it in notes."
            : null;
    }

    /// <summary>The two findings about the ledger as a whole, which name no one requirement.</summary>
    private static IEnumerable<RequirementDiagnostic> LedgerErrors(RequirementScan scan)
    {
        var settings = scan.Settings;
        var packages = scan.Addressed.Select(a => EffectivePackage(a.Node)).ToHashSet(StringComparer.Ordinal);
        foreach (var pkg in settings.RequirementsAnswered.Distinct(StringComparer.Ordinal))
        {
            if (packages.Contains(pkg)) continue;
            yield return new RequirementDiagnostic(SeverityError, ERR_REQUIREMENT_UNANSWERED, null,
                $"verify.requirements.answered lists package '{pkg}', and this project's ledger holds no " +
                "requirement of it. Check the name and that the package is loaded; a dependency's package " +
                "must also be named in requirements.inherit.");
        }
        if (settings.RequirementsLevelOne is not { } declared) yield break;
        var levelOnes = scan.Addressed
            .Where(a => scan.ProjectOwned.Contains(a.Node)
                && !a.Node.IsArchitectural()
                && a.Node.RawLevel == REQUIREMENT_LEVEL_SOLUTION
                && !a.Node.IsRetired())
            .Select(a => a.Path)
            .Order(StringComparer.Ordinal)
            .ToList();
        if (levelOnes.Count <= declared) yield break;
        yield return new RequirementDiagnostic(SeverityError, ERR_REQUIREMENT_TOO_MANY_LEVEL_ONE, null, Invariant(
            $"{levelOnes.Count} functional requirements at level {REQUIREMENT_LEVEL_SOLUTION}, and this project declares ") +
            Invariant($"{declared} (verify.requirements.levelOne): {string.Join(", ", levelOnes)}. ") +
            "Move what belongs under another one to level 2, " +
            "or raise the number if the application has more.");
    }

    // -- the gate ---------------------------------------------------------------------------

    /// <summary>One finding as <c>verify</c> and <c>gen</c> both print it, with no command prefix:
    /// <c>  &lt;code&gt; [&lt;path&gt;]: &lt;message&gt;</c>.</summary>
    public static string Format(RequirementDiagnostic d) =>
        $"  {d.Code}{(d.Path is null ? "" : $" [{d.Path}]")}: {d.Message}";

    /// <summary>
    /// Check the requirement tree against the loaded model. No requirements: at most the absent-ledger advisory.
    /// Rows are evaluated per requirement in the order of the reference's code table; object
    /// coverage runs once, after every requirement.
    /// </summary>
    public static IReadOnlyList<RequirementDiagnostic> Check(MetaData root, RequirementScan scan)
    {
        var output = new List<RequirementDiagnostic>();

        // The one finding about an ABSENT ledger: a project with writable entities and no requirement
        // of its own gets ONE advisory, never an error. Evaluated before the early exit so it fires
        // with zero requirements. A forced MeasureCoverage (the standalone library gate) is the
        // library's own ledger, so no advice.
        if (!scan.MeasureCoverage && scan.RequirementsMissing != "off")
        {
            var n = WritableProjectEntities(root);
            if (n > 0)
            {
                output.Add(new RequirementDiagnostic(
                    SeverityWarn, WARN_REQUIREMENT_LEDGER_EMPTY, null,
                    Invariant($"{n} writable {(n == 1 ? "entity" : "entities")} and no requirement of the project's own, ") +
                    "so nothing records what the software is for. Declare a requirement.functional for each " +
                    "feature, or set \"verify\": { \"requirements\": { \"missing\": \"off\" } } in .metaobjects/config.json."));
            }
        }
        // Before the early return: a listed package that is not in the ledger is refused, and never
        // read as "nothing to answer", above all when no requirement loaded at all.
        output.AddRange(LedgerErrors(scan));
        if (scan.Addressed.Count == 0) return output; // opt-in by declaration

        var placed = scan.Settings.RequirementsLevels == RulesSettings.RequirementsLevelsRequired;
        var answered = scan.Settings.RequirementsAnswered;
        var formerNameHint = Renames.RenamedFrom.FormerNameHints(root);
        foreach (var (req, reqPath) in scan.Addressed)
        {
            var architectural = req.IsArchitectural();
            // The number as authored: an integer beyond `int` must be reported as itself, not wrapped.
            var level = req.RawLevel;
            var refs = req.ImplementedBy;

            // -- the level rules ------------------------------------------------------------
            // A functional requirement MUST be levelled. An architectural one MAY be, and
            // levelling is the OPT-IN: unlevelled it is a flat policy these rules must not touch.
            var levelled = level is not null;
            if (!architectural || levelled)
            {
                if (level is null || level < REQUIREMENT_MIN_LEVEL || level > REQUIREMENT_MAX_LEVEL)
                {
                    output.Add(Error(ERR_REQUIREMENT_BAD_LEVEL, reqPath, Invariant(
                        $"level must be an integer {REQUIREMENT_MIN_LEVEL}-{REQUIREMENT_MAX_LEVEL} (got {Show(level)}). ") +
                        "L1 solution, L2 segment (app/library), L3 service, L4 what it does, L5 how it does it." +
                        (architectural
                            ? " On an architectural requirement the level is optional — omit it for a flat policy."
                            : "")));
                }
                // Nesting IS the hierarchy, so a child must sit strictly below its parent.
                if (req.Parent is { Type: TYPE_REQUIREMENT } parent)
                {
                    var parentLevel = ((MetaRequirement)parent).RawLevel;
                    if (parentLevel is not null && level is not null && level <= parentLevel)
                    {
                        output.Add(Error(ERR_REQUIREMENT_LEVEL_NESTING, reqPath, Invariant(
                            $"nested under \"{parent.Name}\" (level {parentLevel}) but declares level {level}. ") +
                            "Nesting is the hierarchy — a child sits strictly below its parent."));
                    }
                }
            }

            // -- a place in the tree (verify.requirements.levels: required) -----------------
            if (placed && scan.ProjectOwned.Contains(req)) output.AddRange(PlaceErrors(req, reqPath));

            // -- an answer to every default (verify.requirements.answered) ------------------
            if (architectural
                && (level is null || level >= REQUIREMENT_LEVEL_SERVICE)
                && answered.Contains(EffectivePackage(req), StringComparer.Ordinal)
                && UnansweredMessage(req, scan.EstateLinks) is { } unanswered)
            {
                output.Add(Error(ERR_REQUIREMENT_UNANSWERED, reqPath, unanswered));
            }

            // -- the link boundary ----------------------------------------------------------
            if (refs.Count > 0 && !req.MayReferenceModel())
            {
                output.Add(Error(ERR_REQUIREMENT_LINK_ABOVE_FLOOR, reqPath,
                    $"'implementedBy' is legal at L{REQUIREMENT_LINK_FLOOR_LEVEL} and " +
                    $"L{REQUIREMENT_MAX_LEVEL} only. L1-L3 are organisational and never reference " +
                    $"the model — move the links to a nested L{REQUIREMENT_LINK_FLOOR_LEVEL} child."));
                continue;
            }

            var referrerPkg = EffectivePackage(req);
            foreach (var reference in refs)
            {
                var split = RequirementClaims.SplitMemberRef(reference);
                var node = RequirementClaims.ResolveClaimTarget(root, split.Owner, referrerPkg);
                var isObjectRef = split.Path.Count == 0;

                var resolved = node is not null
                    && (isObjectRef || RequirementClaims.ResolveMember(node, split.Path) is not null);
                // Severity is CONDITIONAL ON STATUS. On `planned` the nodes do not exist YET:
                // that is the entry doing its job, and the reason this check cannot live in the
                // loader.
                if (!resolved && req.RequiresLiveNodes())
                {
                    // The did-you-mean hint answers an OBJECT that failed to resolve. When the
                    // object resolved and only the member is gone, name the member instead.
                    // The hint builder is given the OWNER alone: it cuts a reference at the first
                    // `.` of the whole string, which is right only once the reference is split.
                    // A name the model says was renamed has one answer, so it replaces the guesses.
                    var renamed = formerNameHint($"'{reference}'.");
                    var hint = renamed.Length > 0 ? renamed
                        : node is null ? NamingRefs.DidYouMeanHint(root, split.Owner)
                        : MissingMemberHint(node, split.Path);
                    output.Add(Error(ERR_REQUIREMENT_DANGLING_REF, reqPath,
                        $"'{reference}' does not resolve in the loaded model (status '{Show(req.Status)}' — " +
                        "the model moved and the requirement is stale)." + hint));
                }
            }

            // -- @supersededBy resolution (FR-039) ------------------------------------------
            // Resolution is what makes a supersession CHAIN survive: a prose note points one
            // hop and rots when that hop is itself retired, while a resolved reference does not.
            var superseded = req.SupersededBy;
            if (superseded is not null
                && ResolveRequirementRef(scan.Addressed, superseded, referrerPkg) is null)
            {
                output.Add(Error(ERR_REQUIREMENT_DANGLING_REF, reqPath,
                    $"@supersededBy '{superseded}' does not name a requirement in the loaded " +
                    "ledger. It must name the requirement that REPLACED this one — if nothing did, " +
                    "drop the attribute and let `notes` carry why the capability went."));
            }

            // -- architectural universality, v1: claim-set arithmetic -----------------------
            // A live policy claimed by nothing is declared and applied to nothing. Two
            // exemptions, both structural: `planned` is SUPPOSED to be applied to nothing yet,
            // and an ORGANISATIONAL node of a levelled architectural tree names nothing, exactly
            // as an L1 functional node does (MayReferenceModel encodes "is this tier allowed to
            // name the model at all"). And in a package `verify.requirements.answered` lists, the
            // answer decides.
            var status = req.Status;
            var live = req.RequiresLiveNodes();
            if (architectural && live && refs.Count == 0 && req.MayReferenceModel()
                && !answered.Contains(EffectivePackage(req), StringComparer.Ordinal))
            {
                output.Add(Error(ERR_REQUIREMENT_ARCH_NO_IMPLEMENTERS, reqPath,
                    $"architectural requirement is '{Show(status)}' but nothing implements it. " +
                    "Its check is universality — a claim set of zero means the policy is declared and unapplied."));
            }

            // -- disposition: the decision, not the state -----------------------------------
            var disposition = req.Disposition;
            if (disposition is not null && !req.HasOutstandingWork())
            {
                output.Add(Warn(WARN_REQUIREMENT_DISPOSITION_NOT_APPLICABLE, reqPath,
                    $"carries @disposition '{disposition}' but its status is '{Show(status)}', which has no " +
                    "outstanding work to decide about. A disposition is meaningful on 'planned' and 'partial' only — " +
                    "on any other status the decision IS the status."));
            }

            // -- functional existence, SUBTREE-scoped ---------------------------------------
            // Counts @implementedBy and estate ref-facet links. The strict switch raises the
            // SEVERITY only; the code keeps its WARN_ name on purpose.
            if (!architectural && live && !SubtreeHasTypedLink(req, scan.EstateLinks))
            {
                output.Add(new RequirementDiagnostic(
                    scan.RequireImplementers ? SeverityError : SeverityWarn,
                    WARN_REQUIREMENT_NOTHING_IMPLEMENTS, reqPath,
                    $"is '{Show(status)}' but neither it nor anything nested under it has a " +
                    "typed link. A functional requirement's check is existence — a subtree with " +
                    "no typed link is connected to nothing in the model."));
            }

            // -- test-result verification for live L4/L5 functional requirements ------------
            if (IsVerifiableLiveRequirement(req))
            {
                if (scan.TestResults is not null)
                {
                    if (scan.VerificationByReq is not null
                        && scan.VerificationByReq.TryGetValue(req, out var state)
                        && state.Status != RequirementVerificationStatus.Verified)
                    {
                        var idsText = string.Join(", ", state.Ids.Select(i => $"'{i}'"));
                        var reason = state.Status switch
                        {
                            RequirementVerificationStatus.Failed => $"failed ({idsText})",
                            RequirementVerificationStatus.Skipped => $"was skipped ({idsText})",
                            _ => $"is not in the results ({idsText})",
                        };
                        var shared = string.Concat(state.SharedKeys.Select(pair =>
                            $" Witness key '{pair.Key}' is shared with "
                            + string.Join(", ", pair.Value.Select(o => $"'{o}'"))
                            + ", so only the full id counts."));
                        output.Add(new RequirementDiagnostic(
                            scan.RequireVerified ? SeverityError : SeverityWarn,
                            WARN_REQUIREMENT_LIVE_NOT_VERIFIED, reqPath,
                            $"is 'live' but its requirement test {reason}.{shared}"));
                    }
                }
                else if (scan.RequireVerified)
                {
                    output.Add(new RequirementDiagnostic(
                        SeverityError,
                        WARN_REQUIREMENT_LIVE_NOT_VERIFIED, reqPath,
                        "is 'live' and verification is required, but no test results file was supplied."));
                }
            }

            if (disposition == REQUIREMENT_DISPOSITION_DEFERRED && req.TrackedBy.Count == 0)
            {
                output.Add(Warn(WARN_REQUIREMENT_DEFERRED_UNTRACKED, reqPath,
                    "is deferred but names no @trackedBy issue. Deferring without a ticket is how a known gap " +
                    "becomes an unknown one — nothing will raise it again."));
            }
        }

        // -- object coverage: adding an entity forces a requirement --------------------------
        // Binary per entity, never a ratio. Entities only, object grain only, and ADOPTER-
        // AUTHORED requirements only: a library's ledger is counted and checked, but it cannot
        // volunteer you for coverage.
        if (scan.MeasureCoverage)
        {
            foreach (var ent in CoverableEntities(root))
            {
                var key = ent.ResolutionKey();
                if (scan.ClaimedObjects.Contains(key)) continue;
                output.Add(new RequirementDiagnostic(
                    OBJECT_COVERAGE_SEVERITY, WARN_REQUIREMENT_OBJECT_UNCLAIMED, null,
                    $"no requirement claims '{key}'. Add it to an L{REQUIREMENT_LINK_FLOOR_LEVEL} requirement's 'implementedBy'."));
            }
        }

        return output;
    }

    private static RequirementDiagnostic Error(string code, string path, string message) =>
        new(SeverityError, code, path, message);

    private static RequirementDiagnostic Warn(string code, string path, string message) =>
        new(SeverityWarn, code, path, message);

    /// <summary>The reference prints a missing value as <c>undefined</c>.</summary>
    private static string Show(object? value) => value switch
    {
        null => "undefined",
        // Invariant: a message is bytes the other ports reproduce, whatever the machine's culture.
        IFormattable f => f.ToString(null, CultureInfo.InvariantCulture),
        _ => value.ToString() ?? "undefined",
    };

    private static string Invariant(FormattableString text) => text.ToString(CultureInfo.InvariantCulture);

    /// <summary>
    /// Names the FIRST segment of a non-empty, unresolvable <paramref name="path"/> under
    /// <paramref name="obj"/>, and the node it was looked for under:
    /// <c>acme::shop::Order.reference.display</c> with <c>reference</c> still present reads
    /// "'acme::shop::Order.reference' has no member 'display'", not the whole tail.
    /// </summary>
    private static string MissingMemberHint(MetaData obj, IReadOnlyList<string> path)
    {
        var found = 0;
        while (found < path.Count - 1 && RequirementClaims.ResolveMember(obj, path.Take(found + 1).ToList()) is not null)
            found++;
        var parent = string.Join(CHILD_REF_SEPARATOR, new[] { obj.ResolutionKey() }.Concat(path.Take(found)));
        return $" '{parent}' has no member '{path[found]}'.";
    }

    // -- the summary ------------------------------------------------------------------------

    /// <summary>
    /// Count what the ledger contains, for the line <c>verify</c> prints on EVERY run, clean or
    /// not. Silence is ambiguous: a run that prints nothing cannot be told apart from a run that
    /// checked nothing. Null when the model declares no requirement.
    /// </summary>
    public static RequirementSummary? Summarise(MetaData root, RequirementScan scan)
    {
        var reqs = scan.Addressed;
        if (reqs.Count == 0) return null; // opt-in by declaration

        int functional = 0, architectural = 0, undecided = 0, deferredUntracked = 0;
        int liveLinked = 0;
        var measured = scan.TestResults is not null;
        int liveVerified = 0, liveNotVerified = 0, liveFailed = 0, liveSkipped = 0, liveMissing = 0;
        var byStatus = new Dictionary<string, int>(StringComparer.Ordinal);

        // `undecided` counts only the requirements a `@disposition` could actually SETTLE. A
        // parent is `partial` because a descendant is, so a disposition on it would settle
        // nothing and name no work. EVERY ancestor of a node with outstanding work is excluded
        // (real ledgers are five deep), and it marks its ancestors whether or not it is itself
        // DISPOSED: once the only outstanding leaf under a parent has been ruled on, nothing
        // beneath that parent is owed, so the parent must not be resurrected as a fresh
        // decision by the roll-up status the ruled-on child gave it. Ancestry comes from the
        // scan's own dotted PATHS, so it cannot disagree with how every other check addresses
        // a node; `::` carries no dot, so splitting on "." keeps a package-qualified segment.
        var rollUpAncestors = new HashSet<string>(StringComparer.Ordinal);
        foreach (var (node, path) in reqs)
        {
            if (!node.HasOutstandingWork()) continue;
            var segments = path.Split('.');
            for (var i = 1; i < segments.Length; i++)
                rollUpAncestors.Add(string.Join('.', segments.Take(i)));
        }

        foreach (var (req, path) in reqs)
        {
            if (req.IsArchitectural()) architectural++; else functional++;

            // byStatus is UNCHANGED by the roll-up on purpose: a roll-up parent is still
            // genuinely `partial`. Only the "decisions owed" count narrows.
            if (req.Status is { } status) byStatus[status] = byStatus.GetValueOrDefault(status) + 1;

            if (req.HasOutstandingWork() && req.Disposition is null && !rollUpAncestors.Contains(path))
                undecided++;
            if (req.Disposition == REQUIREMENT_DISPOSITION_DEFERRED && req.TrackedBy.Count == 0)
                deferredUntracked++;
            if (req.Status == REQUIREMENT_STATUS_LIVE && IsCleanlyLinked(root, req, scan.EstateLinks))
                liveLinked++;
            if (measured && IsVerifiableLiveRequirement(req))
            {
                if (scan.VerificationByReq is not null
                    && scan.VerificationByReq.TryGetValue(req, out var state)
                    && state.Status == RequirementVerificationStatus.Verified)
                {
                    liveVerified++;
                }
                else
                {
                    liveNotVerified++;
                    if (scan.VerificationByReq is not null
                        && scan.VerificationByReq.TryGetValue(req, out var st))
                    {
                        if (st.Status == RequirementVerificationStatus.Failed) liveFailed++;
                        else if (st.Status == RequirementVerificationStatus.Skipped) liveSkipped++;
                        else liveMissing++;
                    }
                    else
                    {
                        liveMissing++;
                    }
                }
            }
        }

        // Both sides of the ratio come from the SAME scan the gate read.
        int? entitiesClaimed = null, entitiesTotal = null;
        if (scan.MeasureCoverage)
        {
            var entities = CoverableEntities(root);
            entitiesTotal = entities.Count;
            entitiesClaimed = entities.Count(e => scan.ClaimedObjects.Contains(e.ResolutionKey()));
        }

        return new RequirementSummary(
            reqs.Count, functional, architectural, byStatus, undecided, deferredUntracked,
            entitiesClaimed, entitiesTotal,
            LiveLinked: liveLinked,
            VerificationMeasured: measured,
            UntouchedStubs: 0,
            LiveVerified: measured ? liveVerified : null,
            LiveNotVerified: measured ? liveNotVerified : null,
            LiveFailed: measured ? liveFailed : null,
            LiveSkipped: measured ? liveSkipped : null,
            LiveMissing: measured ? liveMissing : null);
    }
}
