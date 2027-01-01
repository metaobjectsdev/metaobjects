// The systems vocabulary's model rules (ADR-0070 Amendment 5; round 2 design section 4.2):
// whole-model checks over core vocabulary that `dotnet meta verify` runs and the loader never
// does. The systems provider registers them, so every project that loads the core providers runs
// them; a model that declares no system finds nothing.
//
// apis       An API declared in this repository's own sources has exactly one
//            provider: no app's @provides names it, or two do. Runs only when the
//            own sources declare a system, so a model that uses the declared-API
//            vocabulary without systems (ADR-0066) is unchanged.              ERR_API_NO_PROVIDER
//                                                                             ERR_API_TWO_PROVIDERS
//            An eventing or batch API an own app provides is carried by
//            exactly one resource of that app's system (@carries). A system
//            that declares no resource is known only by its contract, and is
//            not judged.                                                      ERR_API_NOT_CARRIED
// extracts   The extract chain of a job with @extracts: its role (or a group it
//            belongs to through @memberOf) holds a grant on the resource (and
//            schema) the extracted object's source names; a materialized view it
//            extracts is one its role may refresh (maintain: true, or access:
//            owner); every field an export of an API the job provides promises is
//            on the extracted object, with the same subtype and array-ness.  ERR_EXTRACT_NOT_GRANTED
//                                                                             WARN_MATVIEW_NEVER_REFRESHED
//                                                                             ERR_EXTRACT_SHAPE_MISMATCH
// schedules  A scheduled job's cron line can keep the promise of each export and
//            import of a batch API it provides: it runs in every calendar period
//            of the @frequency (UTC; a week starts on Monday), and, for an export
//            with @availableBy, at or before that time within the period.     ERR_SCHEDULE_BREAKS_PROMISE
// security   A browser or device client (app.client) holds no direct resource
//            grant (database, bucket, cache, queue, stream, document, search),
//            directly or through a @memberOf group.                           ERR_CLIENT_STORE_GRANT
//            A running service (app.service) does not run as a role holding
//            grant.rdb @access: owner (advisory; keep owner on migrations).   WARN_SERVICE_RUNS_AS_OWNER
//            A declared credential is not presented by two or more distinct
//            roles of the system (advisory).                                  WARN_CREDENTIAL_SHARED
//            A grant.api on an API with more than one operation lists the
//            operations it needs in @operations rather than granting all of
//            them (advisory).                                                 WARN_GRANT_ALL_OPERATIONS
//
// "Own sources" is every top-level node whose package no dependency owns and that no reference
// source alone declares (the root's ImportScope and ReferenceNodes). A dependency's nodes are its
// owner's to check.
//
// TypeScript is the reference (server/typescript/packages/metadata/src/core/systems/systems-rules.ts);
// this port reports the same codes, severities, nodes and message text. The adopted-key advisory of
// the same design section reads deployments, so it is a delivery-pack rule in TypeScript, not one of these.

using System.Runtime.CompilerServices;
using MetaObjects.Meta;
using MetaObjects.Validation;
using static MetaObjects.Core.Systems.SystemsConstants;

namespace MetaObjects.Core.Systems;

/// <summary>The systems provider's three model rules, and the checks behind them.</summary>
public static class SystemsRules
{
    // -----------------------------------------------------------------------
    // Codes and rule ids
    // -----------------------------------------------------------------------

    /// <summary>An API declared in the own sources that no app provides.</summary>
    public const string ERR_API_NO_PROVIDER = "ERR_API_NO_PROVIDER";
    /// <summary>An API declared in the own sources that two or more apps provide.</summary>
    public const string ERR_API_TWO_PROVIDERS = "ERR_API_TWO_PROVIDERS";
    /// <summary>An eventing or batch API an own app provides that no resource, or several, of its system carry.</summary>
    public const string ERR_API_NOT_CARRIED = "ERR_API_NOT_CARRIED";
    /// <summary>A job extracts an object from a resource its role holds no grant on.</summary>
    public const string ERR_EXTRACT_NOT_GRANTED = "ERR_EXTRACT_NOT_GRANTED";
    /// <summary>A job extracts a materialized view its role may not refresh.</summary>
    public const string WARN_MATVIEW_NEVER_REFRESHED = "WARN_MATVIEW_NEVER_REFRESHED";
    /// <summary>An export of an API a job provides promises a field the extracted object lacks or types otherwise.</summary>
    public const string ERR_EXTRACT_SHAPE_MISMATCH = "ERR_EXTRACT_SHAPE_MISMATCH";
    /// <summary>A job's schedule cannot keep the frequency or the time an export or import of its API promises.</summary>
    public const string ERR_SCHEDULE_BREAKS_PROMISE = "ERR_SCHEDULE_BREAKS_PROMISE";
    /// <summary>An <c>app.client</c> runs as a role that holds a grant on a backing resource (database, bucket, cache, etc.).</summary>
    public const string ERR_CLIENT_STORE_GRANT = "ERR_CLIENT_STORE_GRANT";
    /// <summary>An <c>app.service</c> runs as a role that holds <c>grant.rdb @access: owner</c>.</summary>
    public const string WARN_SERVICE_RUNS_AS_OWNER = "WARN_SERVICE_RUNS_AS_OWNER";
    /// <summary>A declared credential is presented by two or more distinct roles of its system.</summary>
    public const string WARN_CREDENTIAL_SHARED = "WARN_CREDENTIAL_SHARED";
    /// <summary>A <c>grant.api</c> omits <c>@operations</c> on an API that declares more than one operation.</summary>
    public const string WARN_GRANT_ALL_OPERATIONS = "WARN_GRANT_ALL_OPERATIONS";
    /// <summary>A job declares a trigger (@onMessages, @onEvents or @onFiles) without the grant that lets its role consume or read the target.</summary>
    public const string ERR_TRIGGER_NOT_GRANTED = "ERR_TRIGGER_NOT_GRANTED";

    public const string SYSTEMS_RULE_APIS = "apis";
    public const string SYSTEMS_RULE_EXTRACTS = "extracts";
    public const string SYSTEMS_RULE_SCHEDULES = "schedules";
    public const string SYSTEMS_RULE_SECURITY = "security";
    public const string SYSTEMS_RULE_TRIGGERS = "triggers";

    // -----------------------------------------------------------------------
    // Reading the model
    // -----------------------------------------------------------------------

    /// <summary>The string entries of a string or string-array attribute (absent: none).</summary>
    private static List<string> RefList(MetaData node, string attr) =>
        // ADR-0039: resolving, so an inherited value counts.
        node.Attr(attr) switch
        {
            string one => one.Length == 0 ? [] : [one],
            IEnumerable<string> many => many.ToList(),
            IEnumerable<object?> many => many.OfType<string>().ToList(),
            _ => [],
        };

    private static string? StringAttr(MetaData node, string attr) =>
        node.Attr(attr) is string s && s.Length > 0 ? s : null;

    /// <summary>One symbol table per frozen model, built at its first lookup.</summary>
    private static readonly ConditionalWeakTable<MetaData, SymbolTable> Tables = new();

    private static SymbolTable TableFor(MetaData root) =>
        root.IsFrozen() ? Tables.GetValue(root, SymbolTable.Build) : SymbolTable.Build(root);

    /// <summary>The node <paramref name="reference"/>, a value of <paramref name="from"/>'s <paramref name="attr"/>, names among nodes of <paramref name="type"/>; null otherwise.</summary>
    private static MetaData? Resolve(MetaData from, string attr, string reference, string type)
    {
        // ADR-0059 R3: an inherited reference is looked up from the node that declares it, in its package.
        var declarer = NamingRefs.DeclaringNodeFor(from, attr);
        var top = NamingRefs.TopLevelNodeOf(declarer);
        if (top.Parent is not { } root) return null;
        var found = TableFor(root).Lookup(declarer, reference, new ReferenceFacet(type), NamingRefs.EffectivePackageOf(top));
        if (found.Ambiguous is not null) return null;
        return found.Target is { } node && node.Type == type ? node : null;
    }

    /// <summary>The first value of <paramref name="attr"/> on <paramref name="from"/>, resolved to a node of <paramref name="type"/>.</summary>
    private static MetaData? ResolveFirst(MetaData from, string attr, string type) =>
        RefList(from, attr) is { Count: > 0 } refs ? Resolve(from, attr, refs[0], type) : null;

    /// <summary>Every value of <paramref name="attr"/> on <paramref name="from"/> that resolves to a node of <paramref name="type"/>, in order, each once.</summary>
    private static List<MetaData> ResolveAll(MetaData from, string attr, string type)
    {
        var output = new List<MetaData>();
        foreach (var reference in RefList(from, attr))
        {
            var node = Resolve(from, attr, reference, type);
            if (node is not null && !output.Contains(node, ReferenceEqualityComparer.Instance)) output.Add(node);
        }
        return output;
    }

    private static bool Same(MetaData a, MetaData b) => ReferenceEquals(a, b);

    /// <summary>The top-level node <paramref name="node"/> sits under.</summary>
    private static MetaData TopLevelOf(MetaData node)
    {
        var n = node;
        while (n.Parent is { Parent: not null } parent) n = parent;
        return n;
    }

    /// <summary>
    /// Whether a top-level node is the repository's own: its package is owned by no dependency, and
    /// it is not declared only in reference sources.
    /// </summary>
    public static bool IsOwnTopLevel(MetaRoot root, MetaData top)
    {
        var key = top.ResolutionKey();
        var imported = root.ImportScope?.ImportedPackages;
        return !(imported is not null && imported.Contains(MetaObjects.Config.DependencyResolver.PackageOf(key)))
            && !root.ReferenceNodes.Contains(key);
    }

    private static bool IsOwn(MetaRoot root, MetaData node) => IsOwnTopLevel(root, TopLevelOf(node));

    /// <summary>Every top-level node of the model, in load order.</summary>
    private static IReadOnlyList<MetaData> TopLevel(MetaRoot root) =>
        // ADR-0039: own — the metadata root has no super chain, so its own children are its nodes.
        root.OwnChildren();

    /// <summary>Every system of the model, in load order.</summary>
    private static List<MetaData> Systems(MetaRoot root) => TopLevel(root).Where(n => n.Type == TYPE_SYSTEM).ToList();

    /// <summary>A system's children of <paramref name="type"/>. ADR-0039: resolving, the system's effective members.</summary>
    private static List<MetaData> MembersOf(MetaData system, string type) => system.Children().Where(c => c.Type == type).ToList();

    /// <summary>How a node is named in a message: <c>pkg::System.child</c> under a system, else its resolution key.</summary>
    private static string Address(MetaData node)
    {
        var top = TopLevelOf(node);
        return Same(node, top) ? top.ResolutionKey() : $"{top.ResolutionKey()}.{node.Name}";
    }

    private static string Kind(MetaData node) => $"{node.Type}.{node.SubType}";

    private static ModelRuleFinding Finding(string severity, string code, MetaData node, string message) =>
        new(severity, code, message, node);

    /// <summary>
    /// Every <c>api.operational</c> in <paramref name="root"/> that this project only calls, never serves:
    /// (1) declared in an imported dependency or a shipped library package,
    /// (2) no app in own sources names it in <c>@provides</c>, AND
    /// (3) at least one app in own sources runs as a role holding <c>grant.api</c> on it
    /// (directly or through <c>@memberOf</c> groups).
    /// </summary>
    public static IReadOnlyList<MetaData> CallOnlyApisOf(MetaRoot root)
    {
        var libPackages = MetaObjects.Library.LibrarySources.LibraryPackages();
        var topNodes = TopLevel(root);
        var ownSystems = Systems(root).Where(s => IsOwnTopLevel(root, s)).ToList();
        if (ownSystems.Count == 0) return [];

        var provided = new HashSet<MetaData>(ReferenceEqualityComparer.Instance);
        var called = new HashSet<MetaData>(ReferenceEqualityComparer.Instance);

        foreach (var system in ownSystems)
        {
            foreach (var app in MembersOf(system, TYPE_APP))
            {
                foreach (var api in ResolveAll(app, APP_ATTR_PROVIDES, TYPE_API))
                    provided.Add(api);
                foreach (var role in ResolveAll(app, APP_ATTR_RUNS_AS, TYPE_ROLE))
                {
                    var stack = new Stack<MetaData>();
                    var seenRoles = new HashSet<MetaData>(ReferenceEqualityComparer.Instance);
                    stack.Push(role);
                    while (stack.Count > 0)
                    {
                        var cur = stack.Pop();
                        if (!seenRoles.Add(cur)) continue;
                        foreach (var child in cur.Children())
                        {
                            if (child.Type == TYPE_GRANT && child.SubType == GRANT_SUBTYPE_API)
                            {
                                foreach (var api in ResolveAll(child, GRANT_ATTR_API, TYPE_API))
                                    called.Add(api);
                            }
                        }
                        foreach (var grp in ResolveAll(cur, ROLE_ATTR_MEMBER_OF, TYPE_ROLE))
                            stack.Push(grp);
                    }
                }
            }
        }

        var result = new List<MetaData>();
        foreach (var node in topNodes)
        {
            if (node.Type != TYPE_API || node.SubType != MetaObjects.Core.Api.ApiConstants.API_SUBTYPE_OPERATIONAL) continue;
            var pkg = MetaObjects.Config.DependencyResolver.PackageOf(node.ResolutionKey());
            var externalPkg = !IsOwnTopLevel(root, node) || libPackages.Contains(pkg);
            if (externalPkg && called.Contains(node) && !provided.Contains(node))
                result.Add(node);
        }
        return result;
    }

    // -----------------------------------------------------------------------
    // apis
    // -----------------------------------------------------------------------

    /// <summary>The apps of the whole model that provide each API, in load order.</summary>
    private static Dictionary<MetaData, List<MetaData>> ProvidersByApi(MetaRoot root)
    {
        var output = new Dictionary<MetaData, List<MetaData>>(ReferenceEqualityComparer.Instance);
        foreach (var system in Systems(root))
        {
            foreach (var app in MembersOf(system, TYPE_APP))
            {
                foreach (var api in ResolveAll(app, APP_ATTR_PROVIDES, TYPE_API))
                {
                    if (!output.TryGetValue(api, out var apps)) output[api] = apps = [];
                    apps.Add(app);
                }
            }
        }
        return output;
    }

    /// <summary>What carries an API of <paramref name="subType"/>, for a message.</summary>
    private static string CarrierWords(string subType) =>
        subType == API_SUBTYPE_BATCH ? "the resource.objectStore its files sit in" : "the resource.stream or resource.queue its events travel on";

    public static IEnumerable<ModelRuleFinding> ApisFindings(MetaRoot root)
    {
        if (!Systems(root).Any(s => IsOwn(root, s))) yield break;
        var providers = ProvidersByApi(root);
        foreach (var api in TopLevel(root))
        {
            if (api.Type != TYPE_API || !IsOwn(root, api)) continue;
            var apps = providers.TryGetValue(api, out var found) ? found : [];
            if (apps.Count == 0)
            {
                yield return Finding(
                    ModelRuleSeverity.Error,
                    ERR_API_NO_PROVIDER,
                    api,
                    $"{Kind(api)} \"{api.ResolutionKey()}\" has no provider: no app names it in @{APP_ATTR_PROVIDES}. Add it to the @{APP_ATTR_PROVIDES} of the app that serves it.");
            }
            else if (apps.Count > 1)
            {
                yield return Finding(
                    ModelRuleSeverity.Error,
                    ERR_API_TWO_PROVIDERS,
                    api,
                    $"{Kind(api)} \"{api.ResolutionKey()}\" has {apps.Count} providers ({string.Join(", ", apps.Select(Address))}); an API has one. Remove it from the @{APP_ATTR_PROVIDES} of all but one.");
            }
        }
        foreach (var system in Systems(root))
        {
            if (!IsOwn(root, system)) continue;
            var resources = MembersOf(system, TYPE_RESOURCE);
            // A system that declares no resource is known only by its contract (a stub written for a
            // party that publishes no metadata): where it keeps its files and events is not modelled.
            if (resources.Count == 0) continue;
            foreach (var app in MembersOf(system, TYPE_APP))
            {
                foreach (var api in ResolveAll(app, APP_ATTR_PROVIDES, TYPE_API))
                {
                    if (api.SubType != API_SUBTYPE_EVENTING && api.SubType != API_SUBTYPE_BATCH) continue;
                    var carriers = resources.Where(r => ResolveAll(r, RESOURCE_ATTR_CARRIES, TYPE_API).Any(a => Same(a, api))).ToList();
                    if (carriers.Count == 1) continue;
                    var said = carriers.Count == 0
                        ? $"no resource of system \"{system.ResolutionKey()}\" carries it. Name it in the @{RESOURCE_ATTR_CARRIES} of {CarrierWords(api.SubType)}."
                        : $"{carriers.Count} resources of system \"{system.ResolutionKey()}\" carry it ({string.Join(", ", carriers.Select(Address))}); one carries it. Remove it from the @{RESOURCE_ATTR_CARRIES} of all but one.";
                    yield return Finding(ModelRuleSeverity.Error, ERR_API_NOT_CARRIED, app,
                        $"app \"{Address(app)}\" provides {Kind(api)} \"{api.ResolutionKey()}\", and {said}");
                }
            }
        }
    }

    // -----------------------------------------------------------------------
    // extracts
    // -----------------------------------------------------------------------

    /// <summary>The jobs of the own systems, in load order.</summary>
    private static List<MetaData> OwnJobs(MetaRoot root) =>
        Systems(root)
            .Where(s => IsOwn(root, s))
            .SelectMany(s => MembersOf(s, TYPE_APP).Where(a => a.SubType == APP_SUBTYPE_JOB))
            .ToList();

    /// <summary>The first source of <paramref name="obj"/> that names a resource, with that resource.</summary>
    private static (MetaData Source, MetaData Resource)? SourceResource(MetaData obj)
    {
        // ADR-0039: resolving, the object's effective sources.
        foreach (var source in obj.Children().Where(c => c.Type == TYPE_SOURCE))
        {
            var resource = ResolveFirst(source, SOURCE_ATTR_RESOURCE, TYPE_RESOURCE);
            if (resource is not null) return (source, resource);
        }
        return null;
    }

    /// <summary><paramref name="role"/> and every group it belongs to, directly or through other groups, each once.</summary>
    private static List<MetaData> RolesHeldBy(MetaData role, List<MetaData>? seen = null)
    {
        seen ??= [];
        if (seen.Contains(role, ReferenceEqualityComparer.Instance)) return seen;
        seen.Add(role);
        foreach (var group in ResolveAll(role, ROLE_ATTR_MEMBER_OF, TYPE_ROLE)) RolesHeldBy(group, seen);
        return seen;
    }

    /// <summary>The grants of <paramref name="role"/> (and of its groups) on <paramref name="resource"/> that cover <paramref name="source"/>'s schema (a grant with no schema covers every one).</summary>
    private static List<MetaData> GrantsCovering(MetaData role, MetaData resource, MetaData source)
    {
        var schema = StringAttr(source, SOURCE_ATTR_SCHEMA);
        // ADR-0039: resolving, the grants each role effectively holds.
        return RolesHeldBy(role).SelectMany(r => r.Children()).Where(g =>
        {
            if (g.Type != TYPE_GRANT || g.SubType == GRANT_SUBTYPE_API) return false;
            if (ResolveFirst(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE) is not { } on || !Same(on, resource)) return false;
            if (g.SubType != GRANT_SUBTYPE_RDB) return true;
            var granted = StringAttr(g, GRANT_ATTR_SCHEMA);
            return granted is null || granted == schema;
        }).ToList();
    }

    /// <summary>A field's shape, for comparison and messages: its subtype, with <c>[]</c> when it is an array.</summary>
    private static string Shape(MetaData field) => $"{field.SubType}{(field.ResolvedIsArray() ? "[]" : "")}";

    /// <summary>The fields of <paramref name="obj"/>, by name. ADR-0039: resolving, so inherited fields count.</summary>
    private static Dictionary<string, MetaData> FieldsByName(MetaData obj)
    {
        var output = new Dictionary<string, MetaData>(StringComparer.Ordinal);
        foreach (var f in obj.Children().Where(c => c.Type == TYPE_FIELD)) output[f.Name] = f;
        return output;
    }

    private static IEnumerable<ModelRuleFinding> CheckGrantAndRefresh(MetaData job, MetaData obj)
    {
        var role = ResolveFirst(job, APP_ATTR_RUNS_AS, TYPE_ROLE);
        var found = SourceResource(obj);
        if (role is null || found is not var (source, resource)) yield break;
        var grants = GrantsCovering(role, resource, source);
        var schema = StringAttr(source, SOURCE_ATTR_SCHEMA);
        var where = $"resource \"{Address(resource)}\"{(schema is null ? "" : $" (schema {schema})")}";
        if (grants.Count == 0)
        {
            yield return Finding(
                ModelRuleSeverity.Error,
                ERR_EXTRACT_NOT_GRANTED,
                job,
                $"job \"{Address(job)}\" extracts \"{obj.ResolutionKey()}\" from {where}, and its role \"{Address(role)}\" holds no grant on it. Add a grant.{resource.SubType} on it to role \"{Address(role)}\".");
            yield break;
        }
        if (source.SubType != SOURCE_SUBTYPE_RDB || StringAttr(source, SOURCE_ATTR_KIND) != SOURCE_KIND_MATERIALIZED_VIEW) yield break;
        var refreshes = grants.Any(g => g.Attr(GRANT_ATTR_MAINTAIN) is true || g.Attr(GRANT_ATTR_ACCESS) is GRANT_ACCESS_OWNER);
        if (!refreshes)
        {
            yield return Finding(
                ModelRuleSeverity.Warn,
                WARN_MATVIEW_NEVER_REFRESHED,
                job,
                $"job \"{Address(job)}\" extracts the materialized view \"{obj.ResolutionKey()}\", and its role \"{Address(role)}\" may not refresh it (no grant on {where} with @{GRANT_ATTR_MAINTAIN}: true or @{GRANT_ATTR_ACCESS}: {GRANT_ACCESS_OWNER}), so the job reads it as last refreshed. Add @{GRANT_ATTR_MAINTAIN}: true to the grant if the job should refresh it first.");
        }
    }

    private static IEnumerable<ModelRuleFinding> CheckShapes(MetaData job, MetaData obj)
    {
        var have = FieldsByName(obj);
        foreach (var api in ResolveAll(job, APP_ATTR_PROVIDES, TYPE_API))
        {
            if (api.SubType != API_SUBTYPE_BATCH) continue;
            // ADR-0039: resolving, the API's effective operations.
            foreach (var op in api.Children().Where(c => c.Type == TYPE_OPERATION && c.SubType == OPERATION_SUBTYPE_EXPORT))
            {
                var promised = ResolveFirst(op, OPERATION_ATTR_OUTPUT_REF, TYPE_OBJECT);
                if (promised is null) continue;
                foreach (var want in FieldsByName(promised).Values)
                {
                    have.TryGetValue(want.Name, out var got);
                    if (got is not null && Shape(got) == Shape(want)) continue;
                    yield return Finding(
                        ModelRuleSeverity.Error,
                        ERR_EXTRACT_SHAPE_MISMATCH,
                        job,
                        $"job \"{Address(job)}\" extracts \"{obj.ResolutionKey()}\" for export \"{api.ResolutionKey()}.{op.Name}\", which promises field \"{want.Name}\" ({Shape(want)}); \"{obj.ResolutionKey()}\" {(got is null ? "has no such field" : $"has it as {Shape(got)}")}.");
                }
            }
        }
    }

    public static IEnumerable<ModelRuleFinding> ExtractsFindings(MetaRoot root)
    {
        foreach (var job in OwnJobs(root))
        {
            var obj = ResolveFirst(job, APP_ATTR_EXTRACTS, TYPE_OBJECT);
            if (obj is null) continue;
            foreach (var f in CheckGrantAndRefresh(job, obj)) yield return f;
            foreach (var f in CheckShapes(job, obj)) yield return f;
        }
    }

    // -----------------------------------------------------------------------
    // schedules
    // -----------------------------------------------------------------------

    /// <summary>The span every period is judged over: two whole years, one of them a leap year, so every
    /// weekday falls on every date and every month length occurs.</summary>
    private static readonly DateTime SpanStart = new(2027, 1, 1, 0, 0, 0, DateTimeKind.Utc);
    private static readonly DateTime SpanEnd = new(2029, 1, 1, 0, 0, 0, DateTimeKind.Utc);
    private static readonly string[] WeekdayNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

    /// <summary>One stretch of one day, in minutes from midnight, both ends included.</summary>
    private readonly record struct Stretch(DateTime Day, int From, int To);

    /// <summary>ISO weekday: 1 (Monday) to 7 (Sunday).</summary>
    private static int IsoWeekday(DateTime day) => day.DayOfWeek == DayOfWeek.Sunday ? 7 : (int)day.DayOfWeek;

    /// <summary>Whether the cron runs on <paramref name="day"/>: both day fields restricted means either may match (cron's rule).</summary>
    private static bool RunsOnDay(Cron c, DateTime day)
    {
        if (c.Month is not null && !c.Month.Contains(day.Month)) return false;
        var byDate = c.Day is null || c.Day.Contains(day.Day);
        var byWeekday = c.Weekday is null || c.Weekday.Contains(IsoWeekday(day));
        return c.Day is not null && c.Weekday is not null ? byDate || byWeekday : byDate && byWeekday;
    }

    private static bool RunsWithin(Cron c, Stretch s)
    {
        if (!RunsOnDay(c, s.Day)) return false;
        for (var h = s.From / 60; h <= s.To / 60; h++)
        {
            if (c.Hour is not null && !c.Hour.Contains(h)) continue;
            for (var m = 0; m < 60; m++)
            {
                if (c.Minute is not null && !c.Minute.Contains(m)) continue;
                var t = h * 60 + m;
                if (t >= s.From && t <= s.To) return true;
            }
        }
        return false;
    }

    /// <summary>Hours and minutes of <c>HH:MM</c>, as minutes from midnight.</summary>
    private static int MinutesOf(string hhmm)
    {
        var parts = hhmm.Split(':');
        return int.Parse(parts[0], System.Globalization.CultureInfo.InvariantCulture) * 60
            + int.Parse(parts[1], System.Globalization.CultureInfo.InvariantCulture);
    }

    /// <summary>
    /// Each period of <paramref name="frequency"/> in the span, as the stretches a run must fall in: the
    /// whole period, or, with <paramref name="by"/>, the period's start up to that time. Hourly and daily
    /// windows lie in one day; weekly and monthly ones may cover several.
    /// </summary>
    private static List<List<Stretch>> Windows(string frequency, string? by)
    {
        var output = new List<List<Stretch>>();
        static List<Stretch> FullDays(DateTime first, int count) =>
            Enumerable.Range(0, count).Select(i => new Stretch(first.AddDays(i), 0, 1439)).ToList();
        for (var day = SpanStart; day < SpanEnd; day = day.AddDays(1))
        {
            if (frequency == FREQUENCY_HOURLY)
            {
                var minute = by is null ? 59 : int.Parse(by[1..], System.Globalization.CultureInfo.InvariantCulture);
                for (var h = 0; h < 24; h++) output.Add([new Stretch(day, h * 60, h * 60 + minute)]);
            }
            else if (frequency == FREQUENCY_DAILY)
            {
                output.Add([new Stretch(day, 0, by is null ? 1439 : MinutesOf(by))]);
            }
            else if (frequency == FREQUENCY_WEEKLY)
            {
                if (IsoWeekday(day) != 1 || day.AddDays(7) > SpanEnd) continue;
                if (by is null)
                {
                    output.Add(FullDays(day, 7));
                }
                else
                {
                    var parts = by.Split(' ');
                    var offset = Array.IndexOf(WeekdayNames, parts[0]);
                    output.Add([.. FullDays(day, offset), new Stretch(day.AddDays(offset), 0, MinutesOf(parts[1]))]);
                }
            }
            else if (frequency == FREQUENCY_MONTHLY)
            {
                if (day.Day != 1) continue;
                var length = DateTime.DaysInMonth(day.Year, day.Month);
                if (by is null)
                {
                    output.Add(FullDays(day, length));
                }
                else
                {
                    var parts = by.Split(' ');
                    var offset = int.Parse(parts[0], System.Globalization.CultureInfo.InvariantCulture) - 1;
                    output.Add([.. FullDays(day, offset), new Stretch(day.AddDays(offset), 0, MinutesOf(parts[1]))]);
                }
            }
        }
        return output;
    }

    /// <summary>A period's name in a message.</summary>
    private static string Period(string frequency) => frequency switch
    {
        FREQUENCY_HOURLY => "hour",
        FREQUENCY_DAILY => "day",
        FREQUENCY_WEEKLY => "week (Monday to Sunday, UTC)",
        _ => "month",
    };

    /// <summary>Why <paramref name="cron"/> cannot keep <paramref name="frequency"/> (by <paramref name="by"/>), or null when it can.</summary>
    private static string? Breach(Cron cron, string frequency, string? by)
    {
        bool Keeps(List<List<Stretch>> ws) => ws.All(w => w.Any(s => RunsWithin(cron, s)));
        if (!Keeps(Windows(frequency, null))) return $"it does not run every {Period(frequency)}";
        if (by is not null && !Keeps(Windows(frequency, by))) return $"it does not run by {by} every {Period(frequency)}";
        return null;
    }

    private const string UtcTimeZone = "UTC";

    public static IEnumerable<ModelRuleFinding> SchedulesFindings(MetaRoot root)
    {
        foreach (var job in OwnJobs(root))
        {
            var schedule = StringAttr(job, APP_ATTR_SCHEDULE);
            if (schedule is null) continue;
            // A schedule with no one meaning is not judged: the platform packs refuse it with the reason.
            if (CronReader.Read(schedule).Cron is not { } cron) continue;
            var zone = StringAttr(job, APP_ATTR_TIME_ZONE);
            // An export's @availableBy is a UTC time and is not judged against a schedule in another zone (ADR-0070).
            var utc = zone is null || zone == UtcTimeZone;
            foreach (var api in ResolveAll(job, APP_ATTR_PROVIDES, TYPE_API))
            {
                if (api.SubType != API_SUBTYPE_BATCH) continue;
                // ADR-0039: resolving, the API's effective operations.
                foreach (var op in api.Children().Where(c => c.Type == TYPE_OPERATION))
                {
                    if (op.SubType != OPERATION_SUBTYPE_EXPORT && op.SubType != OPERATION_SUBTYPE_IMPORT) continue;
                    var frequency = StringAttr(op, OPERATION_ATTR_FREQUENCY);
                    if (frequency is null || !FREQUENCIES.Contains(frequency)) continue;
                    var raw = op.SubType == OPERATION_SUBTYPE_EXPORT ? StringAttr(op, OPERATION_ATTR_AVAILABLE_BY) : null;
                    // A malformed @availableBy is the loader's to refuse; here it is read only in its own form.
                    var by = utc && raw is not null && AVAILABLE_BY_PATTERNS[frequency].IsMatch(raw) ? raw : null;
                    var why = Breach(cron, frequency, by);
                    if (why is null) continue;
                    var promise = op.SubType == OPERATION_SUBTYPE_EXPORT
                        ? $"export \"{api.ResolutionKey()}.{op.Name}\" promises a file {frequency}{(by is null ? "" : $", by {by} UTC")}"
                        : $"import \"{api.ResolutionKey()}.{op.Name}\" expects a file {frequency}";
                    yield return Finding(
                        ModelRuleSeverity.Error,
                        ERR_SCHEDULE_BREAKS_PROMISE,
                        job,
                        $"job \"{Address(job)}\" runs on \"{schedule}\", and {promise}: {why}. Change the schedule or the promise.");
                }
            }
        }
    }

    // -----------------------------------------------------------------------
    // security
    // -----------------------------------------------------------------------

    /// <summary>Every grant (resolving, ADR-0039) held by <paramref name="role"/> or any group it belongs to via <c>@memberOf</c>.</summary>
    private static List<MetaData> HeldGrants(MetaData role) =>
        RolesHeldBy(role).SelectMany(r => r.Children().Where(c => c.Type == TYPE_GRANT)).ToList();

    /// <summary>Distinct declared credentials <paramref name="role"/> presents directly (<c>role @credential</c>) or on any grant (<c>grant.* @credential</c>).</summary>
    private static List<MetaData> PresentedCredentials(MetaData role)
    {
        var output = new List<MetaData>();
        void Add(MetaData? cred)
        {
            if (cred is not null && !output.Contains(cred, ReferenceEqualityComparer.Instance)) output.Add(cred);
        }
        Add(ResolveFirst(role, ROLE_ATTR_CREDENTIAL, TYPE_CREDENTIAL));
        // ADR-0039: resolving, the grants the role effectively holds.
        foreach (var g in role.Children())
        {
            if (g.Type == TYPE_GRANT)
            {
                Add(ResolveFirst(g, GRANT_ATTR_CREDENTIAL, TYPE_CREDENTIAL));
            }
        }
        return output;
    }

    public static IEnumerable<ModelRuleFinding> SecurityFindings(MetaRoot root)
    {
        foreach (var system in Systems(root))
        {
            if (!IsOwn(root, system)) continue;
            var apps = MembersOf(system, TYPE_APP);
            var roles = MembersOf(system, TYPE_ROLE);

            // 1. A browser/device client must not hold a direct grant on a backing resource.
            foreach (var app in apps)
            {
                if (app.SubType != APP_SUBTYPE_CLIENT) continue;
                var role = ResolveFirst(app, APP_ATTR_RUNS_AS, TYPE_ROLE);
                if (role is null) continue;
                foreach (var g in HeldGrants(role))
                {
                    if (g.SubType == GRANT_SUBTYPE_API) continue;
                    var resource = ResolveFirst(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE);
                    if (resource is null) continue;
                    yield return Finding(
                        ModelRuleSeverity.Error,
                        ERR_CLIENT_STORE_GRANT,
                        app,
                        $"client app \"{Address(app)}\" runs as role \"{Address(role)}\", which holds a {Kind(g)} on resource \"{Address(resource)}\". A browser or device client cannot safely hold a store credential; remove the resource grant and call a service API with grant.api instead.");
                }
            }

            // 2. A long-running service should not run as a schema owner.
            foreach (var app in apps)
            {
                if (app.SubType != APP_SUBTYPE_SERVICE) continue;
                var role = ResolveFirst(app, APP_ATTR_RUNS_AS, TYPE_ROLE);
                if (role is null) continue;
                foreach (var g in HeldGrants(role))
                {
                    if (g.SubType != GRANT_SUBTYPE_RDB || g.Attr(GRANT_ATTR_ACCESS) is not GRANT_ACCESS_OWNER) continue;
                    var resource = ResolveFirst(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE);
                    if (resource is null) continue;
                    var schema = StringAttr(g, GRANT_ATTR_SCHEMA);
                    var where = $"resource \"{Address(resource)}\"{(schema is null ? "" : $" (schema {schema})")}";
                    yield return Finding(
                        ModelRuleSeverity.Warn,
                        WARN_SERVICE_RUNS_AS_OWNER,
                        app,
                        $"service \"{Address(app)}\" runs as role \"{Address(role)}\", which holds @{GRANT_ATTR_ACCESS}: {GRANT_ACCESS_OWNER} on {where}. A running service should hold readWrite or read; keep @{GRANT_ATTR_ACCESS}: {GRANT_ACCESS_OWNER} on a separate migration role.");
                }
            }

            // 3. A declared credential shared by two or more distinct roles.
            var holdersByCredential = new Dictionary<MetaData, List<MetaData>>(ReferenceEqualityComparer.Instance);
            foreach (var role in roles)
            {
                foreach (var cred in PresentedCredentials(role))
                {
                    if (!holdersByCredential.TryGetValue(cred, out var list)) holdersByCredential[cred] = list = [];
                    list.Add(role);
                }
            }
            foreach (var cred in MembersOf(system, TYPE_CREDENTIAL))
            {
                var holders = holdersByCredential.TryGetValue(cred, out var list) ? list : [];
                if (holders.Count <= 1) continue;
                yield return Finding(
                    ModelRuleSeverity.Warn,
                    WARN_CREDENTIAL_SHARED,
                    cred,
                    $"credential \"{Address(cred)}\" is shared by {holders.Count} roles ({string.Join(", ", holders.Select(Address))}). Give each identity its own credential so one can be rotated or revoked without affecting the others.");
            }

            // 4. A grant.api omitting @operations on an API with more than one operation.
            foreach (var role in roles)
            {
                // ADR-0039: resolving, the grants the role effectively holds.
                foreach (var g in role.Children())
                {
                    if (g.Type != TYPE_GRANT || g.SubType != GRANT_SUBTYPE_API) continue;
                    if (RefList(g, GRANT_ATTR_OPERATIONS).Count > 0) continue;
                    var api = ResolveFirst(g, GRANT_ATTR_API, TYPE_API);
                    if (api is null) continue;
                    // ADR-0039: resolving, the API's effective operations.
                    var ops = api.Children().Where(c => c.Type == TYPE_OPERATION).ToList();
                    if (ops.Count <= 1) continue;
                    yield return Finding(
                        ModelRuleSeverity.Warn,
                        WARN_GRANT_ALL_OPERATIONS,
                        role,
                        $"role \"{Address(role)}\" holds a grant.api on \"{api.ResolutionKey()}\" with no @{GRANT_ATTR_OPERATIONS}, granting all {ops.Count} operations. List the operations this role needs in @{GRANT_ATTR_OPERATIONS}.");
                }
            }
        }
    }

    // -----------------------------------------------------------------------
    // triggers
    // -----------------------------------------------------------------------

    private static readonly string[] ObjectStoreReadAccesses = [GRANT_ACCESS_READ, GRANT_ACCESS_READ_WRITE, GRANT_ACCESS_MANAGE];

    private static List<(MetaData Api, MetaData Event)> ResolveOnEvents(MetaData job)
    {
        var output = new List<(MetaData Api, MetaData Event)>();
        var declarer = NamingRefs.DeclaringNodeFor(job, APP_ATTR_ON_EVENTS);
        var top = NamingRefs.TopLevelNodeOf(declarer);
        if (top.Parent is not { } root) return output;
        var table = TableFor(root);
        var pkg = NamingRefs.EffectivePackageOf(top);
        var facet = new ReferenceFacet(TYPE_OPERATION);
        foreach (var reference in RefList(job, APP_ATTR_ON_EVENTS))
        {
            var found = table.Lookup(declarer, reference, facet, pkg);
            if (found.Ambiguous is not null || found.Path is null || found.Path.Count < 2) continue;
            var api = found.Path[^2];
            var ev = found.Path[^1];
            if (api.Type != TYPE_API || ev.Type != TYPE_OPERATION) continue;
            if (!output.Any(e => Same(e.Api, api) && Same(e.Event, ev))) output.Add((api, ev));
        }
        return output;
    }

    public static IEnumerable<ModelRuleFinding> TriggersFindings(MetaRoot root)
    {
        foreach (var job in OwnJobs(root))
        {
            var queues = ResolveAll(job, APP_ATTR_ON_MESSAGES, TYPE_RESOURCE);
            var events = ResolveOnEvents(job);
            var stores = ResolveAll(job, APP_ATTR_ON_FILES, TYPE_RESOURCE);
            if (queues.Count == 0 && events.Count == 0 && stores.Count == 0) continue;

            var role = ResolveFirst(job, APP_ATTR_RUNS_AS, TYPE_ROLE);
            var grants = role is null ? [] : HeldGrants(role);

            foreach (var queue in queues)
            {
                var allowed = grants.Any(g =>
                    g.SubType == GRANT_SUBTYPE_QUEUE &&
                    ResolveFirst(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE) is { } res && Same(res, queue) &&
                    StringAttr(g, GRANT_ATTR_ACCESS) == GRANT_ACCESS_CONSUME);
                if (allowed) continue;
                yield return Finding(
                    ModelRuleSeverity.Error,
                    ERR_TRIGGER_NOT_GRANTED,
                    job,
                    role is null
                        ? $"job \"{Address(job)}\" triggers on queue \"{Address(queue)}\" (@{APP_ATTR_ON_MESSAGES}), and declares no @{APP_ATTR_RUNS_AS} role to consume it. Give the job a @{APP_ATTR_RUNS_AS} role holding grant.queue @{GRANT_ATTR_ACCESS}: {GRANT_ACCESS_CONSUME} on \"{Address(queue)}\"."
                        : $"job \"{Address(job)}\" triggers on queue \"{Address(queue)}\" (@{APP_ATTR_ON_MESSAGES}), and its role \"{Address(role)}\" holds no grant.queue with @{GRANT_ATTR_ACCESS}: {GRANT_ACCESS_CONSUME} on it. Add grant.queue @{GRANT_ATTR_ACCESS}: {GRANT_ACCESS_CONSUME} on \"{Address(queue)}\" to role \"{Address(role)}\".");
            }

            foreach (var (api, ev) in events)
            {
                var eventAddress = $"{api.ResolutionKey()}.{ev.Name}";
                var viaApi = grants.Any(g =>
                {
                    if (g.SubType != GRANT_SUBTYPE_API) return false;
                    if (ResolveFirst(g, GRANT_ATTR_API, TYPE_API) is not { } grantedApi || !Same(grantedApi, api)) return false;
                    var ops = RefList(g, GRANT_ATTR_OPERATIONS);
                    return ops.Count == 0 || ops.Contains(ev.Name);
                });
                var viaCarrier = grants.Any(g =>
                {
                    if (g.SubType != GRANT_SUBTYPE_STREAM && g.SubType != GRANT_SUBTYPE_QUEUE) return false;
                    if (StringAttr(g, GRANT_ATTR_ACCESS) != GRANT_ACCESS_CONSUME) return false;
                    var res = ResolveFirst(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE);
                    return res is not null && ResolveAll(res, RESOURCE_ATTR_CARRIES, TYPE_API).Any(a => Same(a, api));
                });
                if (viaApi || viaCarrier) continue;
                yield return Finding(
                    ModelRuleSeverity.Error,
                    ERR_TRIGGER_NOT_GRANTED,
                    job,
                    role is null
                        ? $"job \"{Address(job)}\" triggers on event \"{eventAddress}\" (@{APP_ATTR_ON_EVENTS}), and declares no @{APP_ATTR_RUNS_AS} role to consume it. Give the job a @{APP_ATTR_RUNS_AS} role holding a grant.api covering \"{eventAddress}\" or a consuming grant.stream / grant.queue on the resource carrying \"{api.ResolutionKey()}\"."
                        : $"job \"{Address(job)}\" triggers on event \"{eventAddress}\" (@{APP_ATTR_ON_EVENTS}), and its role \"{Address(role)}\" holds no grant that consumes it. Add a grant.api covering \"{eventAddress}\" (or a grant.stream / grant.queue with @{GRANT_ATTR_ACCESS}: {GRANT_ACCESS_CONSUME} on its carrying resource) to role \"{Address(role)}\".");
            }

            foreach (var store in stores)
            {
                var allowed = grants.Any(g =>
                    g.SubType == GRANT_SUBTYPE_OBJECT_STORE &&
                    ResolveFirst(g, GRANT_ATTR_RESOURCE, TYPE_RESOURCE) is { } res && Same(res, store) &&
                    StringAttr(g, GRANT_ATTR_ACCESS) is { } access && ObjectStoreReadAccesses.Contains(access));
                if (allowed) continue;
                yield return Finding(
                    ModelRuleSeverity.Error,
                    ERR_TRIGGER_NOT_GRANTED,
                    job,
                    role is null
                        ? $"job \"{Address(job)}\" triggers on object store \"{Address(store)}\" (@{APP_ATTR_ON_FILES}), and declares no @{APP_ATTR_RUNS_AS} role to read it. Give the job a @{APP_ATTR_RUNS_AS} role holding grant.objectStore with read access on \"{Address(store)}\"."
                        : $"job \"{Address(job)}\" triggers on object store \"{Address(store)}\" (@{APP_ATTR_ON_FILES}), and its role \"{Address(role)}\" holds no grant.objectStore with read access ({string.Join(", ", ObjectStoreReadAccesses)}) on it. Add a reading grant.objectStore on \"{Address(store)}\" to role \"{Address(role)}\".");
            }
        }
    }

    // -----------------------------------------------------------------------
    // The rules the systems provider registers, in order
    // -----------------------------------------------------------------------

    private sealed class Rule(string id, string description, Func<MetaRoot, IEnumerable<ModelRuleFinding>> check) : IModelRule
    {
        public string Id => id;
        public string? Description => description;
        public IEnumerable<ModelRuleFinding> Check(MetaRoot root, ModelRuleContext context) => check(root).ToList();
    }

    public static readonly IModelRule ApisRule = new Rule(
        SYSTEMS_RULE_APIS,
        "ADR-0070: an API declared in this repository's own sources has exactly one provider, and an eventing or batch API an own app provides is carried by exactly one resource of its system.",
        ApisFindings);

    public static readonly IModelRule ExtractsRule = new Rule(
        SYSTEMS_RULE_EXTRACTS,
        "ADR-0070: a job that extracts an object may read it, may refresh a materialized view it reads, and finds on it every field the exports of its API promise.",
        ExtractsFindings);

    public static readonly IModelRule SchedulesRule = new Rule(
        SYSTEMS_RULE_SCHEDULES,
        "ADR-0070: a scheduled job runs often enough, and early enough, to keep each export and import of the batch APIs it provides.",
        SchedulesFindings);

    public static readonly IModelRule SecurityRule = new Rule(
        SYSTEMS_RULE_SECURITY,
        "ADR-0070: a client app holds no backing-store grant, a running service does not own a database schema, a declared credential is not shared by two roles, and a grant.api over a multi-operation API names its operations.",
        SecurityFindings);

    public static readonly IModelRule TriggersRule = new Rule(
        SYSTEMS_RULE_TRIGGERS,
        "ADR-0070 Amendment 9: a job with @onMessages, @onEvents or @onFiles runs as a role holding the grant that lets it consume or read each trigger target.",
        TriggersFindings);
}
