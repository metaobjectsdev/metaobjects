// OperationWalk — which declared operations the C# service generators cover, and how (ADR-0066 §1,
// ADR-0067 layers 4 and 5): the C# twin of the JVM OperationWalk, of Python's operation_walk and of
// the operation half of TypeScript's service-walk.ts.
//
// Engine, not emit: the `service` and `service-routes` generators render these records, and an owned
// copy of either keeps calling this walk, so which operations are covered, what they are named and
// where they are mounted stays in the package.
//
// Covered: every operation.command and operation.query of the model's api.operational nodes, once per
// package and name (one operation declared by two versions of an API is one operation), whose target is
// absent or is an entity the REST routes serve by a single key. The method and path are binding.rest's,
// else GET for a query and POST for a command at /<collection>/{key}/<name> (keyed),
// /<collection>/<name> (targeted) or /<name>, as in TypeScript.
//
// Refused, because the C# port has no service layer yet (no row lock, state check or guarded update; the
// TypeScript and Rust services do it): a command with @transitions, and a command that answers its
// target's row, which the shell would read back after the body. The refusal names the operation and the
// follow-up, so the model is never generated into a shell that silently skips a rule.
//
// ADR-0039: every attribute read here resolves (Attr()).

using System.Text.RegularExpressions;
using MetaObjects.Codegen.Generators;
using static MetaObjects.Core.Relationship.RelationshipConstants;
using MetaObjects.Core.Object;
using MetaObjects.Core.Systems;
using MetaObjects.Core.Transition;
using MetaObjects.Meta;
using static MetaObjects.Core.Api.ApiConstants;
using static MetaObjects.Core.Object.ObjectConstants;
using static MetaObjects.Shared.BaseTypes;

namespace MetaObjects.Codegen;

/// <summary>One declared operation a shell serves.</summary>
/// <param name="Node">The <c>operation.*</c> node.</param>
/// <param name="Name">Its name, which is its body's.</param>
/// <param name="Kind"><c>command</c> or <c>query</c>.</param>
/// <param name="Target">The entity it acts on, or null.</param>
/// <param name="Keyed">Whether it addresses one row of <paramref name="Target"/> by the key in its path.</param>
/// <param name="KeyField">The target's single key field (keyed only).</param>
/// <param name="Input">The <c>@inputRef</c> value object, or null.</param>
/// <param name="InputKeyField">The input member that borrows the target's key (keyed only), or null.</param>
/// <param name="Output">The <c>@outputRef</c> object, or null.</param>
/// <param name="Many">A <c>@many</c> query: it answers a list and takes the list query.</param>
/// <param name="Errors">The business errors its body may refuse with (<c>@errors</c>, commands only).</param>
/// <param name="Permission">The permission it asks the policy about; null when <c>@public</c>.</param>
/// <param name="Method">GET, POST, PUT, PATCH or DELETE.</param>
/// <param name="Path">The path before the API prefix, path variables as <c>{name}</c>.</param>
public sealed record DeclaredOperation(
    MetaData Node, string Name, string Kind, MetaObject? Target, bool Keyed, MetaField? KeyField,
    MetaObject? Input, string? InputKeyField, MetaObject? Output, bool Many, IReadOnlyList<string> Errors,
    string? Permission, string Method, string Path)
{
    /// <summary>True when the input is read from the query string: a GET or DELETE has no body.</summary>
    public bool InputFromQuery => Method is "GET" or "DELETE";

    /// <summary>A command with no <c>@outputRef</c> answers 204 with no body.</summary>
    public bool AnswersNothing => Kind == OPERATION_SUBTYPE_COMMAND && Output is null;

    /// <summary>The C# member an operation's body and service method are named by: <c>postMessage</c> →
    /// <c>PostMessage</c> (the methods add <c>Async</c>).</summary>
    public string MemberName => CSharpNaming.PascalToken(Name);

    /// <summary>The CLR type of a keyed operation's key: its target's key field's, spelled in full.</summary>
    public string KeyType
    {
        get
        {
            var clr = CSharpNaming.ScalarFor(KeyField!.SubType)
                ?? throw new ModelRefusedException($"operation \"{Name}\": the key field {Target!.Name}.{KeyField.Name} has no C# key type");
            return clr == "Guid" ? "global::System.Guid" : clr;
        }
    }
}

/// <summary>One metadata package's declared operations (and, under <c>api.guard: required</c>, its derived CRUD
/// permissions), in model order.</summary>
/// <param name="Package">The metadata package (<c>""</c> for the root package).</param>
/// <param name="Api">The first <c>api.operational</c> declaring one of them (or the first routed object for a
/// CRUD-only package under <c>api.guard: required</c>): where the package's files are written.</param>
/// <param name="Operations">The declared operations (empty for a CRUD-only package).</param>
/// <param name="CrudPermissions">The derived CRUD permission names under <c>api.guard: required</c>, or null.</param>
public sealed record OperationPackage(
    string Package, MetaData Api, IReadOnlyList<DeclaredOperation> Operations,
    IReadOnlyList<string>? CrudPermissions = null)
{
    /// <summary>The stem the package's files and types are named by (<see cref="OperationWalk.ServiceStem"/>).</summary>
    public string Stem => OperationWalk.ServiceStem(Package);

    /// <summary>The bodies interface the project implements: <c>I&lt;Stem&gt;Bodies</c>.</summary>
    public string BodiesType => $"I{Stem}Bodies";

    /// <summary>The policy interface the project implements: <c>I&lt;Stem&gt;Policy</c>.</summary>
    public string PolicyType => $"I{Stem}Policy";

    /// <summary>The service class: <c>&lt;Stem&gt;Service</c>.</summary>
    public string ServiceType => $"{Stem}Service";

    /// <summary>The permissions the package's declared operations ask, in declaration order.</summary>
    public IReadOnlyList<string> OperationPermissions =>
        Operations.Select(o => o.Permission).OfType<string>().Distinct(StringComparer.Ordinal).ToList();

    /// <summary>All permissions the package asks: declared operations first, then derived CRUD permissions under
    /// <c>api.guard: required</c>, distinct in order.</summary>
    public IReadOnlyList<string> Permissions =>
        Operations.Select(o => o.Permission).OfType<string>()
            .Concat(CrudPermissions ?? [])
            .Distinct(StringComparer.Ordinal)
            .ToList();
}

/// <summary>The declared operations the C# service generators serve (see the file header).</summary>
public static class OperationWalk
{
    private static readonly Regex PathVariable = new(@"\{([^}]*)\}", RegexOptions.Compiled);

    /// <summary>Members of the generated service class an operation's method would hide.</summary>
    private static readonly HashSet<string> ReservedMembers = new(StringComparer.Ordinal) { "Check" };

    /// <summary>Every <c>operation.command</c> / <c>operation.query</c> of the model's <c>api.operational</c>
    /// nodes, in model order.</summary>
    public static IReadOnlyList<MetaData> ModelOperations(MetaRoot root) =>
        root.Children()
            .Where(api => api.Type == TYPE_API && api.SubType == API_SUBTYPE_OPERATIONAL
                && !root.IsReference(api))
            .SelectMany(api => api.Children())
            .Where(op => op.Type == TYPE_OPERATION && op.SubType is OPERATION_SUBTYPE_COMMAND or OPERATION_SUBTYPE_QUERY)
            .ToList();

    /// <summary>
    /// Every <c>api.operational</c> in <paramref name="root"/> that this project only calls, never serves:
    /// (1) declared in an imported dependency or a shipped library package,
    /// (2) no app in own sources names it in <c>@provides</c>, AND
    /// (3) at least one app in own sources runs as a role holding <c>grant.api</c> on it
    /// (directly or through <c>@memberOf</c> groups).
    /// </summary>
    public static IReadOnlyList<MetaData> CallOnlyApisOf(MetaRoot root) =>
        SystemsRules.CallOnlyApisOf(root);

    /// <summary>
    /// The packages with a covered operation, sorted by package. Throws <see cref="InvalidOperationException"/>
    /// for an operation the C# shells cannot serve faithfully (see the file header), for a name that does not
    /// make a usable C# member, and for two routes on one method and path.
    /// </summary>
    public static IReadOnlyList<OperationPackage> PackagesOf(MetaRoot root, Action<string>? warn = null)
    {
        var byPackage = new SortedDictionary<string, (MetaData Api, List<DeclaredOperation> Ops)>(StringComparer.Ordinal);
        var seen = new HashSet<(string, string)>();
        var requireNames = root.Rules.PermissionNames == "require";
        var callOnly = new HashSet<MetaData>(CallOnlyApisOf(root), ReferenceEqualityComparer.Instance);
        var warnedApis = new HashSet<MetaData>(ReferenceEqualityComparer.Instance);
        foreach (var op in ModelOperations(root))
        {
            var api = op.Parent;
            if (api is not null && callOnly.Contains(api))
            {
                if (warn is not null && warnedApis.Add(api))
                {
                    warn($"Skipping routes and service for call-only API \"{api.ResolutionKey()}\": " +
                         "declared in an imported or library package, called via grant.api, " +
                         "and not in any own app's @provides.");
                }
                continue;
            }
            // As in TypeScript: an operation on an object the routes do not serve by a single key (a composite
            // key, a read-only or sourceless object, a declared @objectRef that is no entity) has no shell either.
            var targetNode = TargetNode(op);
            var target = targetNode as MetaObject;
            if (targetNode is not null && (target is null || !Covered(target, root))) continue;
            var pkg = PackageBindingResolver.EffectivePackage(op) ?? "";
            if (!seen.Add((pkg, op.Name.ToLowerInvariant()))) continue;
            if (!byPackage.TryGetValue(pkg, out var entry))
                byPackage[pkg] = entry = (op.Parent!, []);
            entry.Ops.Add(OperationOf(op, target, requireNames));
        }
        var packages = byPackage.Select(kv => new OperationPackage(kv.Key, kv.Value.Api, kv.Value.Ops)).ToList();
        foreach (var p in packages) RefuseUnusableNames(p);
        RefuseRouteCollisions(root, packages.SelectMany(p => p.Operations).ToList());
        return packages;
    }

    /// <summary>
    /// Derived CRUD permission name for <paramref name="entity"/> and <paramref name="verb"/>
    /// (<c>&lt;package&gt;.&lt;Entity&gt;.&lt;verb&gt;</c>, dropping <c>&lt;package&gt;.</c> for the root
    /// package; ADR-0066 Amendment 1).
    /// </summary>
    public static string CrudPermission(MetaObject entity, string verb)
    {
        var pkg = PackageBindingResolver.EffectivePackage(entity) ?? "";
        return pkg.Length == 0 ? $"{entity.Name}.{verb}" : $"{pkg}.{entity.Name}.{verb}";
    }

    /// <summary>
    /// The packages <c>service</c> emits for <paramref name="root"/>: <see cref="PackagesOf"/> when
    /// <c>api.guard</c> is not <c>"required"</c>; under <c>"required"</c>, every package with a covered
    /// declared operation OR a served CRUD route, carrying the package's derived CRUD permission names so
    /// <c>I&lt;Stem&gt;Policy&lt;TActor&gt;</c> and <c>Permissions</c> are emitted even with no declared
    /// operation (ADR-0066 Amendment 1).
    /// </summary>
    public static IReadOnlyList<OperationPackage> ServicePackagesOf(MetaRoot root, Action<string>? warn = null)
    {
        var opPackages = PackagesOf(root, warn);
        if (!root.Api.IsGuarded) return opPackages;

        var crudByPkg = new SortedDictionary<string, (MetaData Anchor, List<string> Perms)>(StringComparer.Ordinal);
        void Add(MetaObject obj, params string[] verbs)
        {
            var pkg = PackageBindingResolver.EffectivePackage(obj) ?? "";
            if (!crudByPkg.TryGetValue(pkg, out var entry))
                crudByPkg[pkg] = entry = (obj, []);
            foreach (var verb in verbs)
                entry.Perms.Add(CrudPermission(obj, verb));
        }

        foreach (var obj in root.Objects().Where(o => root.InScope(o) && RoutesGenerator.AppliesTo(o, root)))
        {
            if (obj.IsReport())
            {
                Add(obj, "list");
                continue;
            }
            var hasItem = HasSinglePk(obj);
            if (TphPlanBuilder.For(obj, root) is { } tph)
            {
                Add(obj, hasItem ? ["list", "get"] : ["list"]);
                if (hasItem)
                    foreach (var st in tph.Subtypes)
                        if (AppendOnly.IsAppendOnly(st.Entity, root))
                            Add(st.Entity, "list", "get", "create");
                        else
                            Add(st.Entity, "list", "get", "create", "update", "delete");
                continue;
            }
            if (!hasItem)
                Add(obj, "list");
            else if (obj.IsReadOnlyProjection())
                Add(obj, "list", "get");
            else if (AppendOnly.IsAppendOnly(obj, root))
                Add(obj, "list", "get", "create");
            else
                Add(obj, "list", "get", "create", "update", "delete");
        }

        var merged = new SortedDictionary<string, OperationPackage>(StringComparer.Ordinal);
        foreach (var p in opPackages)
        {
            var crud = crudByPkg.TryGetValue(p.Package, out var entry)
                ? entry.Perms.Distinct(StringComparer.Ordinal).ToList()
                : null;
            merged[p.Package] = crud is { Count: > 0 } ? p with { CrudPermissions = crud } : p;
        }
        foreach (var (pkg, (anchor, perms)) in crudByPkg)
        {
            if (merged.ContainsKey(pkg)) continue;
            merged[pkg] = new OperationPackage(pkg, anchor, [], perms.Distinct(StringComparer.Ordinal).ToList());
        }
        return merged.Values.ToList();
    }

    private static bool HasSinglePk(MetaObject obj) =>
        obj.PrimaryIdentity()?.Fields is [var pk] && obj.Fields().Any(f => f.Name == pk);

    /// <summary>
    /// The stem the service files of metadata package <paramref name="pkg"/> are named by: its last segment in
    /// PascalCase, <c>Model</c> for the root package (<c>acme::notes</c> gives <c>Notes</c>, so
    /// <c>NotesService</c>), as TypeScript's <c>serviceTypeName</c> names it.
    /// </summary>
    public static string ServiceStem(string pkg)
    {
        var last = string.IsNullOrEmpty(pkg) ? "" : pkg.Split("::")[^1];
        var sb = new System.Text.StringBuilder();
        var upper = true;
        foreach (var c in last)
        {
            if (!char.IsLetterOrDigit(c)) { upper = true; continue; }
            sb.Append(upper ? char.ToUpperInvariant(c) : c);
            upper = false;
        }
        var stem = sb.ToString();
        return stem.Length == 0 || char.IsDigit(stem[0]) ? "Model" + stem : stem;
    }

    /// <summary>Whether <paramref name="obj"/> is an entity the REST routes serve by a single key.</summary>
    public static bool Covered(MetaObject obj, MetaRoot root) =>
        obj.IsEntity() && !obj.IsAbstract && InstanceArtifacts.EmitsInstanceArtifacts(obj)
        && !obj.IsReadOnlyProjection() && Lifecycles.PrimaryKeyFields(obj).Count == 1;

    /// <summary>The names of a path's <c>{variables}</c>, in order.</summary>
    public static IReadOnlyList<string> PathVariables(string path) =>
        PathVariable.Matches(path).Select(m => m.Groups[1].Value).ToList();

    /// <summary>
    /// The REST collection path of <paramref name="entity"/>, leading slash included: a single-table subtype's
    /// is its base's plus its discriminator segment.
    /// </summary>
    public static string CollectionPath(MetaObject entity, MetaRoot root)
    {
        if (TphPlanBuilder.DiscriminatorRoot(entity) is { } discRoot && !ReferenceEquals(discRoot, entity)
            && TphPlanBuilder.For(discRoot, root)?.Subtypes.FirstOrDefault(s => ReferenceEquals(s.Entity, entity)) is { } sub)
            return $"/{CSharpNaming.RoutePath(discRoot)}/{sub.RouteSegment}";
        return "/" + CSharpNaming.RoutePath(entity);
    }

    // The operation's target node: a declared @objectRef as it resolves (an object that is no entity is
    // returned too, so the caller skips the operation), else the derived target.
    private static MetaData? TargetNode(MetaData op) =>
        op.Attr(OPERATION_ATTR_OBJECT_REF) is string declared
            ? Lifecycles.ResolveObjectOn(op, declared)
            : Lifecycles.OperationTarget(op);

    private static string? StringAttr(MetaData? node, string attr) => node?.Attr(attr) as string;

    private static MetaObject? ObjectRef(MetaData op, string attr) =>
        StringAttr(op, attr) is { } reference ? Lifecycles.ResolveObjectOn(op, reference) as MetaObject : null;

    private static DeclaredOperation OperationOf(MetaData op, MetaObject? target, bool requireNames)
    {
        var kind = op.SubType == OPERATION_SUBTYPE_COMMAND ? OPERATION_SUBTYPE_COMMAND : OPERATION_SUBTYPE_QUERY;
        var what = $"operation.{kind} \"{op.Name}\" ({RulesCheck.Address(op)})";
        var permission = RulesCheck.OperationPermission(op);
        if (requireNames && op.Attr(OPERATION_ATTR_PERMISSION) is null && permission is not null)
            throw new ModelRefusedException(
                $"{what} declares no @permission and is not @public, and rules.permissions.names is \"require\"; " +
                $"declare its permission (it would derive \"{permission}\")");
        var input = ObjectRef(op, OPERATION_ATTR_INPUT_REF);
        var output = ObjectRef(op, OPERATION_ATTR_OUTPUT_REF);
        var keyed = target is not null && Lifecycles.OperationIsKeyed(op);
        var transitions = kind == OPERATION_SUBTYPE_COMMAND ? Lifecycles.StringList(op, OPERATION_ATTR_TRANSITIONS) : [];
        if (transitions.Count > 0)
            throw new ModelRefusedException(
                $"{what} lists @transitions [{string.Join(", ", transitions)}]: a move needs the C# service layer " +
                "(load the row under a lock, check its state, the guarded update), which is not built yet. " +
                "Generate this operation with the TypeScript or Rust service, or leave @transitions off and make the " +
                "change in its body until the C# service layer lands (FR-024, the ports' service work).");
        if (kind == OPERATION_SUBTYPE_COMMAND && target is not null && ReferenceEquals(output, target))
        {
            if (!keyed)
                throw new ModelRefusedException(
                    $"{what} addresses no row by key and answers one {target.Name} (@outputRef); " +
                    "answer a value object instead");
            throw new ModelRefusedException(
                $"{what} answers its target's row (@outputRef \"{target.Name}\"): the shell reads that row back after " +
                "the body, which needs the C# service layer, not built yet. Answer a value object instead, or " +
                "generate it with the TypeScript or Rust service (FR-024, the ports' service work).");
        }
        var keyName = keyed ? Lifecycles.PrimaryKeyFields(target!)[0] : null;
        var keyField = keyName is null ? null : target!.Fields().FirstOrDefault(f => f.Name == keyName);
        if (keyed && keyField is null)
            throw new ModelRefusedException($"{what} is keyed by {target!.Name}.{keyName}, which declares no such field");

        var binding = op.Children().FirstOrDefault(c => c.Type == TYPE_BINDING && c.SubType == BINDING_SUBTYPE_REST);
        var method = StringAttr(binding, BINDING_ATTR_METHOD)?.ToUpperInvariant() ?? (kind == OPERATION_SUBTYPE_QUERY ? "GET" : "POST");
        var root = (MetaRoot)op.Root();
        string path;
        if (StringAttr(binding, BINDING_ATTR_PATH) is { } declared) path = declared;
        else if (target is null) path = "/" + op.Name;
        else
        {
            var basePath = CollectionPath(target, root);
            path = keyed ? $"{basePath}/{{{keyName}}}/{op.Name}" : $"{basePath}/{op.Name}";
        }
        if (keyed && !PathVariables(path).Contains(keyName!))
            throw new ModelRefusedException(
                $"{what} is keyed by {target!.Name}.{keyName}, but its path \"{path}\" has no {{{keyName}}} to read the key from");

        return new DeclaredOperation(
            Node: op, Name: op.Name, Kind: kind, Target: target, Keyed: keyed, KeyField: keyField,
            Input: input,
            InputKeyField: keyed && input is not null ? BorrowedKeyField(input, target!, keyName!) : null,
            Output: output,
            Many: kind == OPERATION_SUBTYPE_QUERY && op.Attr(OPERATION_ATTR_MANY) is true,
            Errors: kind == OPERATION_SUBTYPE_COMMAND ? Lifecycles.StringList(op, OPERATION_ATTR_ERRORS) : [],
            Permission: permission, Method: method, Path: path);
    }

    // The input member that extends the target's key field (the borrowed key, ADR-0066 §3).
    private static string? BorrowedKeyField(MetaObject input, MetaObject target, string keyField)
    {
        var lineage = Lifecycles.EntityLineage(target);
        foreach (var f in input.Fields())
        {
            var sup = f.SuperData;
            if (sup is null || sup.Name != keyField || sup.Parent is null) continue;
            if (lineage.Any(e => ReferenceEquals(sup.Parent, e))) return CSharpNaming.JsonName(f);
        }
        return null;
    }

    // The generated bodies and service methods of an operation are named PascalToken(name) + "Async", so the
    // name must make a legal, unique C# member that hides nothing the service class declares.
    private static void RefuseUnusableNames(OperationPackage package)
    {
        var seen = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var o in package.Operations)
        {
            var member = o.MemberName;
            if (member.Length == 0 || !(char.IsLetter(member[0]) || member[0] == '_')
                || !member.All(c => char.IsLetterOrDigit(c) || c == '_'))
                throw new ModelRefusedException($"operation \"{o.Name}\" does not make a C# member name (\"{member}\"); rename it");
            if (ReservedMembers.Contains(member))
                throw new ModelRefusedException(
                    $"operation \"{o.Name}\" would be generated as \"{member}Async\", a member the generated service already declares; rename it");
            if (seen.TryGetValue(member, out var first))
                throw new ModelRefusedException(
                    $"operations \"{first}\" and \"{o.Name}\" are both generated as \"{member}Async\"; rename one");
            seen[member] = o.Name;
        }
    }

    // Two routes on one method and path never both answer: a declared operation on another, or on a route the
    // derived routes mount for an object (the collection, the item, a single-table subtype's, an M:N traversal).
    // Refused at generation by name, across packages, as TypeScript's transport does for the routes it mounts.
    private static void RefuseRouteCollisions(MetaRoot root, IReadOnlyList<DeclaredOperation> ops)
    {
        var mounted = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var c in root.Objects())
        {
            if (!RoutesGenerator.AppliesTo(c, root)) continue;
            MountObject(mounted, root, c, "/" + CSharpNaming.RoutePath(c));
            if (TphPlanBuilder.For(c, root) is { } tph)
                foreach (var sub in tph.Subtypes)
                    MountObject(mounted, root, sub.Entity, $"/{CSharpNaming.RoutePath(c)}/{sub.RouteSegment}");
        }
        foreach (var o in ops)
            if (Mount(mounted, o.Method, o.Path, $"operation \"{o.Name}\"") is { } prior)
                throw new ModelRefusedException(
                    $"{prior} and operation \"{o.Name}\" are both mounted on {o.Method} {o.Path}; " +
                    "give the operation a binding.rest @path of its own");
    }

    private static void MountObject(Dictionary<string, string> mounted, MetaRoot root, MetaObject c, string basePath)
    {
        Mount(mounted, "GET", basePath, $"{c.Name} list");
        Mount(mounted, "POST", basePath, $"{c.Name} create");
        if (Lifecycles.PrimaryKeyFields(c).Count != 1) return;
        var item = basePath + "/{id}";
        Mount(mounted, "GET", item, $"{c.Name} get");
        Mount(mounted, "PATCH", item, $"{c.Name} update");
        Mount(mounted, "PUT", item, $"{c.Name} update");
        Mount(mounted, "DELETE", item, $"{c.Name} delete");
        // The M:N traversals: every to-many relationship with a @through junction (a model that loaded pairs
        // each one, ValidateM2MJunctionPairing), read here and not through the routes' companion.
        foreach (var rel in c.Relationships())
            if (rel.Cardinality == CARDINALITY_MANY && rel.Through is not null)
                Mount(mounted, "GET", $"{item}/{rel.Name}", $"{c.Name}.{rel.Name} traversal");
    }

    // Record one mounted route; answer what already holds that method and path, or null.
    private static string? Mount(Dictionary<string, string> mounted, string method, string path, string what)
    {
        var key = method + " " + PathVariable.Replace(path, "{}");
        if (mounted.TryGetValue(key, out var prior)) return prior;
        mounted[key] = what;
        return null;
    }
}
