// SecurityTestsWalk — cross-port HTTP security-test plan (ADR-0066 Amendment 1).
//
// Engine, not emit: `SecurityTestsGenerator` renders these records into an xUnit suite, and
// `fixtures/security-tests-conformance/` gates this walk against the TypeScript reference across
// every port.
//
// Every nested type lives inside `SecurityTestsWalk`, so an owned copy of `SecurityTestsGenerator`
// references a single engine-surface type (`MetaObjects.Codegen.SecurityTestsWalk`).

using System.Text.Json;
using System.Text.RegularExpressions;
using MetaObjects.Codegen.Generators;
using MetaObjects.Core.Field;
using MetaObjects.Core.Object;
using MetaObjects.Core.Transition;
using MetaObjects.Meta;
using static MetaObjects.Core.Api.ApiConstants;
using static MetaObjects.Core.Field.FieldConstants;
using static MetaObjects.Core.Object.ObjectConstants;
using static MetaObjects.Core.Relationship.RelationshipConstants;
using static MetaObjects.Shared.BaseTypes;

namespace MetaObjects.Codegen;

/// <summary>Derives the deterministic HTTP security test plan for a <see cref="MetaRoot"/>.</summary>
public static class SecurityTestsWalk
{
    public static readonly IReadOnlyList<string> CrudVerbs = ["list", "get", "create", "update", "delete"];
    private static readonly IReadOnlyList<string> AppendOnlyVerbs = ["list", "get", "create"];
    private static readonly IReadOnlyList<string> TphPolymorphicVerbs = ["list", "get"];

    private static readonly IReadOnlyDictionary<string, int> MethodRank = new Dictionary<string, int>(StringComparer.Ordinal)
    {
        ["GET"] = 0,
        ["POST"] = 1,
        ["PATCH"] = 2,
        ["PUT"] = 3,
        ["DELETE"] = 4,
    };

    private static readonly Regex ColonParam = new(@":([A-Za-z_][A-Za-z0-9_]*)", RegexOptions.Compiled);
    private static readonly Regex BraceParam = new(@"\{([^}]+)\}", RegexOptions.Compiled);

    /// <summary>Which route surface to enumerate.</summary>
    public enum Surface
    {
        /// <summary>Canonical cross-port model surface (verified by <c>fixtures/security-tests-conformance/</c>).</summary>
        All,
        /// <summary>Exact routes mounted by C#'s <c>routes</c> + <c>service-routes</c> generators
        /// (e.g. composite-key entities mount only collection GET, and <c>@transitions</c> operations are omitted).</summary>
        Routes,
    }

    /// <summary>Options controlling <see cref="PlanOf"/>.</summary>
    public sealed record PlanOptions(
        string ApiPrefix = "",
        IReadOnlyList<string>? Expose = null,
        Surface Surface = Surface.All,
        Func<MetaObject, bool>? Filter = null);

    /// <summary>One generated HTTP route in the security test plan.</summary>
    public sealed record Route(
        string Method,
        string Path,
        string? Permission,
        bool Paginated,
        bool ReadOnlyRefusal,
        string? EntityName,
        IReadOnlyDictionary<string, string>? SampleParams,
        string? SampleBodyJson,
        IReadOnlyDictionary<string, string>? SampleQuery);

    /// <summary>One test case derived from the model.</summary>
    public sealed record Case(
        string? Method,
        string? Path,
        string CaseKind,
        string? Permission,
        int? Limit = null);

    /// <summary>Full deterministic security test plan for one model.</summary>
    public sealed record Plan(
        bool Guarded,
        int MaxLimit,
        IReadOnlyList<Route> Routes,
        IReadOnlyList<Case> Cases);

    /// <summary>Derive the complete security test plan for <paramref name="root"/>.</summary>
    public static Plan PlanOf(MetaRoot root, PlanOptions? options = null)
    {
        var opts = options ?? new PlanOptions();
        var prefix = NormalizePrefix(opts.ApiPrefix);
        var guarded = root.Api.IsGuarded;
        var maxLimit = root.Api.Pagination?.MaxLimit ?? ApiSettings.DefaultMaxPageLimit;
        var expose = opts.Expose;
        var matches = opts.Filter ?? (_ => true);

        var rawRoutes = new List<Route>();
        var entityPaths = new Dictionary<MetaObject, string>(ReferenceEqualityComparer.Instance);

        var servedObjects = root.Objects()
            .Where(o => root.InScope(o) && RoutesGenerator.AppliesTo(o, root) && matches(o))
            .ToList();

        foreach (var obj in servedObjects)
        {
            var basePath = WithPrefix(prefix, "/" + CSharpNaming.RoutePath(obj));
            entityPaths[obj] = basePath;

            if (obj.IsReport())
            {
                AddCrudRoutes(rawRoutes, obj, basePath, VerbsOf(["list"], null), guarded, readOnly: true, isReport: true, keyed: false);
                continue;
            }
            if (obj.IsReadOnlyProjection())
            {
                var keyed = HasSinglePk(obj);
                AddCrudRoutes(rawRoutes, obj, basePath, VerbsOf(keyed ? ["list", "get"] : ["list"], null), guarded, readOnly: true, isReport: false, keyed: keyed);
                continue;
            }

            var tph = TphPlanBuilder.For(obj, root);
            if (opts.Surface == Surface.Routes)
            {
                var hasSinglePk = HasSinglePk(obj);
                if (tph is not null)
                {
                    var baseVerbs = VerbsOf(hasSinglePk ? TphPolymorphicVerbs : ["list"], expose);
                    AddCrudRoutes(rawRoutes, obj, basePath, baseVerbs, guarded, readOnly: false, isReport: false, keyed: hasSinglePk);
                    if (hasSinglePk)
                    {
                        AddM2mRoutes(rawRoutes, obj, basePath, guarded);
                        foreach (var st in tph.Subtypes)
                        {
                            var subPath = $"{basePath}/{st.RouteSegment}";
                            entityPaths[st.Entity] = subPath;
                            var subVerbs = AppendOnly.IsAppendOnly(st.Entity, root) ? AppendOnlyVerbs : CrudVerbs;
                            AddCrudRoutes(rawRoutes, st.Entity, subPath, VerbsOf(subVerbs, expose), guarded, readOnly: false, isReport: false, keyed: true);
                            AddM2mRoutes(rawRoutes, st.Entity, subPath, guarded);
                        }
                    }
                }
                else if (!hasSinglePk)
                {
                    // C# RoutesGenerator mounts only GET collection on composite-/no-PK entities.
                    var listOnly = VerbsOf(["list"], expose);
                    AddCrudRoutes(rawRoutes, obj, basePath, listOnly, guarded, readOnly: false, isReport: false, keyed: false);
                }
                else
                {
                    var entityVerbs = AppendOnly.IsAppendOnly(obj, root) ? AppendOnlyVerbs : CrudVerbs;
                    AddCrudRoutes(rawRoutes, obj, basePath, VerbsOf(entityVerbs, expose), guarded, readOnly: false, isReport: false, keyed: true);
                    AddM2mRoutes(rawRoutes, obj, basePath, guarded);
                }
                continue;
            }

            // Surface.All — canonical cross-port model surface
            var hasItem = obj.PrimaryIdentity()?.Fields is not { Count: > 1 };
            var canonicalVerbs = tph is not null
                ? (hasItem ? TphPolymorphicVerbs : ["list"])
                : (AppendOnly.IsAppendOnly(obj, root) ? AppendOnlyVerbs : CrudVerbs);
            var canonicalBaseVerbs = VerbsOf(canonicalVerbs, expose);
            AddCrudRoutes(rawRoutes, obj, basePath, canonicalBaseVerbs, guarded, readOnly: false, isReport: false, keyed: hasItem);
            if (hasItem) AddM2mRoutes(rawRoutes, obj, basePath, guarded);

            if (tph is not null)
            {
                foreach (var st in tph.Subtypes)
                {
                    var subPath = $"{basePath}/{st.RouteSegment}";
                    entityPaths[st.Entity] = subPath;
                    var subVerbs = AppendOnly.IsAppendOnly(st.Entity, root) ? AppendOnlyVerbs : CrudVerbs;
                    AddCrudRoutes(rawRoutes, st.Entity, subPath, VerbsOf(subVerbs, expose), guarded, readOnly: false, isReport: false, keyed: hasItem);
                    if (hasItem) AddM2mRoutes(rawRoutes, st.Entity, subPath, guarded);
                }
            }
        }

        // Derived lifecycle transition commands (Surface.All only; C# service-routes doesn't mount @transitions yet)
        if (opts.Surface == Surface.All)
        {
            foreach (var (entity, basePath) in entityPaths)
            {
                if (!entity.IsEntity() || entity.IsAbstract || entity.IsReadOnlyProjection() || AppendOnly.IsAppendOnly(entity, root)) continue;
                if (entity.PrimaryIdentity()?.Fields is { Count: > 1 }) continue;
                var transitions = RulesCheck.CommandTransitions(root, root.Rules, entity);
                if (transitions.Count == 0) continue;
                var sampleId = SampleIdForSubtype(KeySubtypeOf(entity), nonDestructive: false);
                foreach (var t in transitions)
                {
                    rawRoutes.Add(new Route(
                        Method: "POST",
                        Path: $"{basePath}/{{id}}/{t.Name}",
                        Permission: RulesCheck.TransitionCommandPermission(entity, t),
                        Paginated: false,
                        ReadOnlyRefusal: false,
                        EntityName: entity.Name,
                        SampleParams: new Dictionary<string, string>(StringComparer.Ordinal) { ["id"] = sampleId },
                        SampleBodyJson: "{}",
                        SampleQuery: null));
                }
            }
        }

        // Declared operations (`api.operational` -> `operation.command` / `operation.query`)
        var seenOps = new HashSet<(string, string)>();
        var callOnly = new HashSet<MetaData>(OperationWalk.CallOnlyApisOf(root), ReferenceEqualityComparer.Instance);
        foreach (var op in OperationWalk.ModelOperations(root))
        {
            if (op.Parent is { } api && callOnly.Contains(api)) continue;
            var targetNode = op.Attr(OPERATION_ATTR_OBJECT_REF) is string declaredRef
                ? Lifecycles.ResolveObjectOn(op, declaredRef)
                : Lifecycles.OperationTarget(op);
            var target = targetNode as MetaObject;
            if (targetNode is not null && (target is null || !entityPaths.ContainsKey(target))) continue;
            if (opts.Surface == Surface.Routes && target is not null && !OperationWalk.Covered(target, root)) continue;

            if (opts.Surface == Surface.Routes)
            {
                // Skip operations that C#'s OperationWalk refuses (e.g. @transitions, command returning target row).
                var opKind = op.SubType == OPERATION_SUBTYPE_COMMAND ? OPERATION_SUBTYPE_COMMAND : OPERATION_SUBTYPE_QUERY;
                var transitions = opKind == OPERATION_SUBTYPE_COMMAND ? Lifecycles.StringList(op, OPERATION_ATTR_TRANSITIONS) : [];
                var output = op.Attr(OPERATION_ATTR_OUTPUT_REF) is string outRef
                    ? Lifecycles.ResolveObjectOn(op, outRef) as MetaObject
                    : null;
                if (transitions.Count > 0) continue;
                if (opKind == OPERATION_SUBTYPE_COMMAND && target is not null && ReferenceEquals(output, target)) continue;
            }

            var pkg = PackageBindingResolver.EffectivePackage(op) ?? "";
            if (!seenOps.Add((pkg, op.Name.ToLowerInvariant()))) continue;

            AddDeclaredOperationRoute(rawRoutes, op, target, target is not null ? entityPaths[target] : null, prefix);
        }

        // Deduplicate and sort by (path in UTF-16 code-unit order, method rank)
        var dedup = new Dictionary<string, Route>(StringComparer.Ordinal);
        foreach (var r in rawRoutes)
        {
            var key = $"{r.Method} {r.Path}";
            dedup.TryAdd(key, r);
        }
        var routes = dedup.Values
            .OrderBy(r => r.Path, StringComparer.Ordinal)
            .ThenBy(r => MethodRank.TryGetValue(r.Method, out var rank) ? rank : 99)
            .ToList();

        var cases = new List<Case>();
        foreach (var r in routes)
        {
            if (r.Permission is not null)
            {
                cases.Add(new Case(r.Method, r.Path, "unauthenticated", null));
                cases.Add(new Case(r.Method, r.Path, "forbidden", null));
                cases.Add(new Case(r.Method, r.Path, "granted", r.Permission));
            }
            if (r.Paginated)
            {
                cases.Add(new Case(r.Method, r.Path, "limit_too_large", r.Permission, maxLimit + 1));
            }
        }
        if (routes.Count > 0)
        {
            cases.Add(new Case(null, null, "route_inventory", null));
        }

        return new Plan(guarded, maxLimit, routes, cases);
    }

    /// <summary>Serialize <paramref name="plan"/> to the cross-port conformance JSON shape.</summary>
    public static string ToConformanceJson(Plan plan)
    {
        using var ms = new MemoryStream();
        using (var jw = new Utf8JsonWriter(ms, new JsonWriterOptions { Indented = true }))
        {
            jw.WriteStartObject();
            jw.WriteBoolean("guarded", plan.Guarded);
            jw.WriteNumber("maxLimit", plan.MaxLimit);

            jw.WriteStartArray("routes");
            foreach (var r in plan.Routes)
            {
                jw.WriteStartObject();
                jw.WriteString("method", r.Method);
                jw.WriteString("path", r.Path);
                if (r.Permission is null) jw.WriteNull("permission");
                else jw.WriteString("permission", r.Permission);
                jw.WriteBoolean("paginated", r.Paginated);
                if (r.ReadOnlyRefusal) jw.WriteBoolean("readOnlyRefusal", true);
                jw.WriteEndObject();
            }
            jw.WriteEndArray();

            jw.WriteStartArray("cases");
            foreach (var c in plan.Cases)
            {
                jw.WriteStartObject();
                if (c.Method is null) jw.WriteNull("method");
                else jw.WriteString("method", c.Method);
                if (c.Path is null) jw.WriteNull("path");
                else jw.WriteString("path", c.Path);
                jw.WriteString("case", c.CaseKind);
                if (c.Permission is null) jw.WriteNull("permission");
                else jw.WriteString("permission", c.Permission);
                if (c.Limit is { } lim) jw.WriteNumber("limit", lim);
                jw.WriteEndObject();
            }
            jw.WriteEndArray();

            jw.WriteEndObject();
        }
        return System.Text.Encoding.UTF8.GetString(ms.ToArray());
    }

    private static string NormalizePrefix(string? prefix)
    {
        if (string.IsNullOrEmpty(prefix)) return "";
        var trimmed = prefix.TrimEnd('/');
        if (trimmed.Length == 0) return "";
        return trimmed.StartsWith('/') ? trimmed : "/" + trimmed;
    }

    private static string WithPrefix(string prefix, string path)
    {
        var clean = path.StartsWith('/') ? path : "/" + path;
        return prefix + clean;
    }

    private static string CanonicalPath(string path) => ColonParam.Replace(path, "{$1}");

    private static bool HasSinglePk(MetaObject obj) =>
        obj.PrimaryIdentity()?.Fields is [var pk] && obj.Fields().Any(f => f.Name == pk);

    private static string? KeySubtypeOf(MetaObject? obj, string? fieldName = null)
    {
        if (obj is null) return null;
        var target = fieldName ?? (obj.PrimaryIdentity()?.Fields is [var pk] ? pk : null);
        if (target is null) return null;
        return obj.Fields().FirstOrDefault(f => f.Name == target)?.SubType;
    }

    private static string SampleIdForSubtype(string? subType, bool nonDestructive) => subType switch
    {
        FIELD_SUBTYPE_UUID => "00000000-0000-0000-0000-000000000000",
        FIELD_SUBTYPE_STRING => nonDestructive ? "nonexistent" : "sample",
        _ => nonDestructive ? "999999" : "1",
    };

    private static object SampleScalarForField(MetaField field) => field.SubType switch
    {
        FIELD_SUBTYPE_STRING => (field.Attr(FIELD_ATTR_STRING_FORMAT) as string) switch
        {
            "email" => "a@example.com",
            "hostname" => "example.com",
            _ => "a",
        },
        FIELD_SUBTYPE_URI => "https://example.com",
        FIELD_SUBTYPE_INET => "127.0.0.1",
        FIELD_SUBTYPE_INT or FIELD_SUBTYPE_LONG or FIELD_SUBTYPE_DOUBLE or FIELD_SUBTYPE_FLOAT or FIELD_SUBTYPE_CURRENCY => 1,
        FIELD_SUBTYPE_DECIMAL => "1.00",
        FIELD_SUBTYPE_BOOLEAN => true,
        FIELD_SUBTYPE_ENUM => (field.Attr(FIELD_ATTR_VALUES) as IEnumerable<object?>)?.OfType<string>().FirstOrDefault() ?? "a",
        FIELD_SUBTYPE_DATE => "2025-01-01",
        FIELD_SUBTYPE_TIME => "12:00:00",
        FIELD_SUBTYPE_TIMESTAMP => "2025-01-01T00:00:00Z",
        FIELD_SUBTYPE_UUID => "00000000-0000-0000-0000-000000000000",
        FIELD_SUBTYPE_DURATION => "PT1S",
        FIELD_SUBTYPE_OBJECT or FIELD_SUBTYPE_MAP => new Dictionary<string, object>(),
        _ => "a",
    };

    private static Dictionary<string, object> SamplePayloadForInput(MetaObject input, string? excludeKeyField)
    {
        var result = new Dictionary<string, object>(StringComparer.Ordinal);
        foreach (var f in input.Fields())
        {
            if (f.Name == excludeKeyField) continue;
            if (!CSharpNaming.IsRequired(input, f)) continue;
            var scalar = SampleScalarForField(f);
            result[CSharpNaming.JsonName(f)] = f.ResolvedIsArray() && f.SubType != FIELD_SUBTYPE_MAP ? new[] { scalar } : scalar;
        }
        return result;
    }

    private static Dictionary<string, object> SamplePayloadForEntity(MetaObject obj, bool isUpdate)
    {
        var pkGen = obj.PrimaryIdentity()?.Attr("generation") as string;
        var pkFields = pkGen is "increment" or "uuid"
            ? new HashSet<string>(obj.PrimaryIdentity()!.Fields, StringComparer.Ordinal)
            : new HashSet<string>(StringComparer.Ordinal);
        var result = new Dictionary<string, object>(StringComparer.Ordinal);
        foreach (var f in obj.Fields())
        {
            if (!CSharpNaming.IsRequired(obj, f)) continue;
            if (pkFields.Contains(f.Name)) continue;
            if (InstanceArtifacts.IsCredentialField(f) || f.Children().Any(c => c.Type == "origin")) continue;
            if (f.Attr("formExclude") is true || f.Attr("autoSet") is not null) continue;
            var mut = f.Attr("mutability") as string;
            if (mut == "readOnly" || (isUpdate && mut == "writeOnce")) continue;
            var scalar = SampleScalarForField(f);
            result[CSharpNaming.JsonName(f)] = f.ResolvedIsArray() && f.SubType != FIELD_SUBTYPE_MAP ? new[] { scalar } : scalar;
        }
        return result;
    }

    private static HashSet<string> VerbsOf(IReadOnlyList<string> fixedVerbs, IReadOnlyList<string>? expose) =>
        expose is null
            ? new HashSet<string>(fixedVerbs, StringComparer.Ordinal)
            : new HashSet<string>(fixedVerbs.Where(v => expose.Contains(v, StringComparer.Ordinal)), StringComparer.Ordinal);

    private static void AddCrudRoutes(
        List<Route> output, MetaObject obj, string basePath, HashSet<string> verbs,
        bool guarded, bool readOnly, bool isReport, bool keyed)
    {
        var sampleId = SampleIdForSubtype(KeySubtypeOf(obj), nonDestructive: false);
        var itemPath = basePath + "/{id}";
        var idParams = new Dictionary<string, string>(StringComparer.Ordinal) { ["id"] = sampleId };
        string? Perm(string verb) => guarded ? OperationWalk.CrudPermission(obj, verb) : null;

        if (readOnly)
        {
            output.Add(new Route("GET", basePath, Perm("list"), Paginated: !isReport, ReadOnlyRefusal: false, obj.Name, null, null, null));
            output.Add(new Route("POST", basePath, null, Paginated: false, ReadOnlyRefusal: true, obj.Name, null, null, null));
            if (keyed)
            {
                output.Add(new Route("GET", itemPath, Perm("get"), Paginated: false, ReadOnlyRefusal: false, obj.Name, idParams, null, null));
                foreach (var m in new[] { "PATCH", "PUT", "DELETE" })
                    output.Add(new Route(m, itemPath, null, Paginated: false, ReadOnlyRefusal: true, obj.Name, idParams, null, null));
            }
            return;
        }

        if (verbs.Contains("list"))
            output.Add(new Route("GET", basePath, Perm("list"), Paginated: true, ReadOnlyRefusal: false, obj.Name, null, null, null));
        if (verbs.Contains("create"))
            output.Add(new Route("POST", basePath, Perm("create"), Paginated: false, ReadOnlyRefusal: false, obj.Name, null,
                JsonSerializer.Serialize(SamplePayloadForEntity(obj, isUpdate: false)), null));
        if (keyed && verbs.Contains("get"))
            output.Add(new Route("GET", itemPath, Perm("get"), Paginated: false, ReadOnlyRefusal: false, obj.Name, idParams, null, null));
        if (keyed && verbs.Contains("update"))
        {
            foreach (var m in new[] { "PATCH", "PUT" })
                output.Add(new Route(m, itemPath, Perm("update"), Paginated: false, ReadOnlyRefusal: false, obj.Name, idParams,
                    m == "PUT" ? JsonSerializer.Serialize(SamplePayloadForEntity(obj, isUpdate: true)) : "{}", null));
        }
        if (keyed && verbs.Contains("delete"))
        {
            var delParams = new Dictionary<string, string>(StringComparer.Ordinal)
            {
                ["id"] = SampleIdForSubtype(KeySubtypeOf(obj), nonDestructive: true),
            };
            output.Add(new Route("DELETE", itemPath, Perm("delete"), Paginated: false, ReadOnlyRefusal: false, obj.Name, delParams, null, null));
        }
    }

    private static void AddM2mRoutes(List<Route> output, MetaObject source, string basePath, bool guarded)
    {
        var sampleId = SampleIdForSubtype(KeySubtypeOf(source), nonDestructive: false);
        foreach (var rel in source.Relationships())
        {
            if (rel.Attr(RELATIONSHIP_ATTR_CARDINALITY) as string != "many") continue;
            if (rel.Through is null) continue;
            if (NamingRefs.RefTarget(rel, RELATIONSHIP_ATTR_OBJECT_REF) is not MetaObject target) continue;
            output.Add(new Route(
                Method: "GET",
                Path: $"{basePath}/{{id}}/{rel.Name}",
                Permission: guarded ? OperationWalk.CrudPermission(target, "list") : null,
                Paginated: false,
                ReadOnlyRefusal: false,
                EntityName: source.Name,
                SampleParams: new Dictionary<string, string>(StringComparer.Ordinal) { ["id"] = sampleId },
                SampleBodyJson: null,
                SampleQuery: null));
        }
    }

    private static void AddDeclaredOperationRoute(
        List<Route> output, MetaData op, MetaObject? target, string? targetPath, string prefix)
    {
        var kind = op.SubType == OPERATION_SUBTYPE_COMMAND ? OPERATION_SUBTYPE_COMMAND : OPERATION_SUBTYPE_QUERY;
        var binding = op.Children().FirstOrDefault(c => c.Type == TYPE_BINDING && c.SubType == BINDING_SUBTYPE_REST);
        var method = (binding?.Attr(BINDING_ATTR_METHOD) as string)?.ToUpperInvariant()
            ?? (kind == OPERATION_SUBTYPE_QUERY ? "GET" : "POST");
        var keyed = target is not null && Lifecycles.OperationIsKeyed(op);
        var keyName = keyed ? Lifecycles.PrimaryKeyFields(target!)[0] : null;
        string rawPath;
        if (binding?.Attr(BINDING_ATTR_PATH) is string declaredPath)
            rawPath = WithPrefix(prefix, declaredPath);
        else if (targetPath is null)
            rawPath = WithPrefix(prefix, "/" + op.Name);
        else
            rawPath = keyed ? $"{targetPath}/{{{keyName}}}/{op.Name}" : $"{targetPath}/{op.Name}";

        var path = CanonicalPath(rawPath);
        var fromQuery = method is "GET" or "DELETE";

        Dictionary<string, string>? sampleParams = null;
        foreach (Match m in BraceParam.Matches(path))
        {
            var paramName = m.Groups[1].Value;
            sampleParams ??= new Dictionary<string, string>(StringComparer.Ordinal);
            sampleParams[paramName] = SampleIdForSubtype(KeySubtypeOf(target, paramName), nonDestructive: false);
        }

        var input = op.Attr(OPERATION_ATTR_INPUT_REF) is string inRef
            ? Lifecycles.ResolveObjectOn(op, inRef) as MetaObject
            : null;
        string? inputKeyField = null;
        if (keyed && input is not null && target is not null && keyName is not null)
        {
            var lineage = Lifecycles.EntityLineage(target);
            foreach (var f in input.Fields())
            {
                var sup = f.SuperData;
                if (sup is not null && sup.Name == keyName && sup.Parent is not null
                    && lineage.Any(e => ReferenceEquals(sup.Parent, e)))
                {
                    inputKeyField = f.Name;
                    break;
                }
            }
        }

        string? sampleBodyJson = null;
        Dictionary<string, string>? sampleQuery = null;
        if (!fromQuery)
        {
            sampleBodyJson = input is not null
                ? JsonSerializer.Serialize(SamplePayloadForInput(input, inputKeyField))
                : "{}";
        }
        else if (input is not null)
        {
            var payload = SamplePayloadForInput(input, inputKeyField);
            if (payload.Count > 0)
            {
                sampleQuery = new Dictionary<string, string>(StringComparer.Ordinal);
                foreach (var (k, v) in payload)
                {
                    sampleQuery[k] = v is string s ? s
                        : v is bool b ? (b ? "true" : "false")
                        : v is int or long or double or float or decimal ? Convert.ToString(v, System.Globalization.CultureInfo.InvariantCulture)!
                        : JsonSerializer.Serialize(v);
                }
            }
        }

        output.Add(new Route(
            Method: method,
            Path: path,
            Permission: RulesCheck.OperationPermission(op),
            Paginated: false,
            ReadOnlyRefusal: false,
            EntityName: target?.Name,
            SampleParams: sampleParams,
            SampleBodyJson: sampleBodyJson,
            SampleQuery: sampleQuery));
    }
}
