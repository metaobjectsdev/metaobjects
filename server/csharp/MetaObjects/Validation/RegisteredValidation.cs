using MetaObjects.Loader;
using MetaObjects.Meta;
using static MetaObjects.Shared.BaseTypes;

namespace MetaObjects.Validation;

/// <summary>
/// The recursive validation walk, DERIVED FROM THE TYPE REGISTRY: each node's TypeDefinition
/// carries its reference descriptors + imperative validator, so a downstream provider's type
/// validates itself just by being registered. Per node: apply the type's declared references
/// (resolve against the symbol table), invoke its validator, recurse. Mirrors TS/Java.
/// </summary>
/// <remarks>
/// ADR-0039: the walk DESCENDS via <c>OwnChildren()</c> — a declaration-structure walk that
/// visits each physically-declared node exactly once (an inherited child is validated on its
/// declaring parent; resolving would double-visit). But a visited node's reference attr
/// (e.g. <c>@objectRef</c> / <c>@through</c>) may itself be INHERITED from an abstract base via
/// <c>extends</c>, so the attr is read via the RESOLVING <c>Attr</c> accessor. Matches the
/// cross-port reference 1:1 (TS <c>loader/validation-registry.ts:66</c> reads <c>node.attr(...)</c>
/// while descending via <c>ownChildren()</c>).
/// </remarks>
public static class RegisteredValidation
{
    public static IReadOnlyList<MetaError> Run(MetaData root, TypeRegistry registry)
    {
        var ctx = new ValidationContext(SymbolTable.Build(root));
        var descriptorCache = new Dictionary<TypeDefinition, IReadOnlyList<ReferenceDescriptor>>(ReferenceEqualityComparer.Instance);
        Walk(root, root, registry, ctx, descriptorCache);
        return ctx.Errors;
    }

    private static void Walk(
        MetaData root,
        MetaData node,
        TypeRegistry registry,
        ValidationContext ctx,
        Dictionary<TypeDefinition, IReadOnlyList<ReferenceDescriptor>> descriptorCache)
    {
        var def = registry.Find(node.Type, node.SubType);
        if (def is not null)
        {
            if (!descriptorCache.TryGetValue(def, out var descriptors))
            {
                descriptors = [.. def.References, .. ReferenceAttrDescriptors(def, registry)];
                descriptorCache[def] = descriptors;
            }
            foreach (var desc in descriptors) CheckReference(root, node, desc, ctx);
            def.Validate?.Invoke(node, ctx);
        }
        foreach (var child in node.OwnChildren()) Walk(root, child, registry, ctx, descriptorCache);
    }

    /// <summary>Reference descriptors for every attribute of <paramref name="def"/> (and every common
    /// attribute) whose schema carries the reference facet (spec/metamodel-definitions.md).</summary>
    private static List<ReferenceDescriptor> ReferenceAttrDescriptors(TypeDefinition def, TypeRegistry registry)
    {
        var outList = new List<ReferenceDescriptor>();
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var attr in def.Attributes.Concat(registry.GetCommonAttrs()))
        {
            if (!seen.Add(attr.Name) || attr.Ref is null) continue;
            outList.Add(new ReferenceDescriptor(attr.Name, attr.Ref));
        }
        return outList;
    }

    /// <summary>Enforce one reference attribute on <paramref name="node"/>, every value of it when it
    /// is a list (spec/metamodel-definitions.md, "What the loader checks, in order").</summary>
    private static void CheckReference(MetaData root, MetaData node, ReferenceDescriptor desc, ValidationContext ctx)
    {
        var facet = desc.Facet;
        // ADR-0039: resolving — a reference attr (e.g. @objectRef/@through) may be inherited via
        // extends; read the effective value (TS validation-registry.ts).
        IReadOnlyList<string> values = node.Attr(desc.Attr) switch
        {
            string one => [one],
            IEnumerable<string> many => many.ToList(),
            _ => [],
        };
        if (values.Count == 0) return;
        // ADR-0059 R3 and rule 5: an inherited reference is looked up from the node that
        // physically declares it, in that node's package, not from the inheritor.
        var declarer = NamingRefs.DeclaringNodeFor(node, desc.Attr);
        string pkg = NamingRefs.EffectivePackageOf(NamingRefs.TopLevelNodeOf(declarer));
        // Qualify the node name with its owning entity (e.g. "Order.items") so the error is
        // locatable from the message alone, not just the source envelope.
        var qname = string.IsNullOrEmpty(node.Parent?.Name) ? node.Name : $"{node.Parent!.Name}.{node.Name}";
        string Label(string value) => $"{node.Type}.{node.SubType} \"{qname}\" @{desc.Attr} \"{value}\"";
        var targetTypes = facet.TargetTypes;
        static string Article(string t) => $"{(t.Length > 0 && "aeiouAEIOU".Contains(t[0]) ? "an" : "a")} {t}";
        string wantKind = facet.TargetSubTypes is null
            ? string.Join(" or ", targetTypes.Select(Article))
            : targetTypes.Count == 1
                ? string.Join(" or ", facet.TargetSubTypes.Select(s => $"{targetTypes[0]}.{s}"))
                : $"{string.Join(" or ", targetTypes.Select(Article))} of subtype {string.Join(" or ", facet.TargetSubTypes)}";
        foreach (string value in values)
        {
            if (value.Length == 0) continue; // absence is the required-attr pass's job
            var found = ctx.Symbols.Lookup(declarer, value, facet, pkg);
            if (found.OverDrop)
            {
                ctx.Error("ERR_BAD_ATTR_VALUE", node,
                    $"{Label(value)} climbs above the root package — each '..::' drops one segment of the declaring package.");
                continue;
            }
            if (found.Ambiguous is { } both)
            {
                string names = string.Join(" and ", both.Select(n => $"{n.Type}.{n.SubType} \"{n.Name}\""));
                ctx.Error(facet.ErrorCode ?? ReferenceFacet.UnresolvedCode, node,
                    $"{Label(value)} is ambiguous: it names both {names}. Rename one of them.");
                continue;
            }
            if (found.Path is not { Count: > 0 } path)
            {
                // ADR-0042 §5: `did-you-mean` is object-scoped (its candidate scan is over
                // objects), so only append it for object targets.
                string hint = targetTypes.Contains(TYPE_OBJECT) ? NamingRefs.DidYouMeanHint(root, value) : "";
                if (found.WrongKind is { } w)
                {
                    ctx.Error(facet.ErrorCode ?? ReferenceFacet.WrongKindCode, node,
                        $"{Label(value)} names {w.Type}.{w.SubType} \"{w.Name}\", not {wantKind}.{hint}");
                    continue;
                }
                ctx.Error(facet.ErrorCode ?? ReferenceFacet.UnresolvedCode, node,
                    $"{Label(value)} does not resolve to {wantKind}.{hint}");
                continue;
            }
            var target = path[^1];
            // The system the path went through: an inherited child is in the system it was reached through.
            var theirs = path.LastOrDefault(n => n.Type == TYPE_SYSTEM);
            string where = theirs is null ? "no system" : $"system \"{theirs.ResolutionKey()}\"";
            string resolved = $"{Label(value)} resolves to {target.Type}.{target.SubType} \"{target.Name}\" in {where}";
            if (facet.TargetSubTypes is not null && !facet.TargetSubTypes.Contains(target.SubType))
            {
                // The typed lookup already guarantees target.Type is a listed type; only the subType
                // can still mismatch.
                ctx.Error(facet.ErrorCode ?? ReferenceFacet.WrongKindCode, node, $"{resolved}, not {wantKind}.");
                continue;
            }
            if (facet.SameSystem)
            {
                var mine = SystemOf(declarer);
                if (mine is null || !ReferenceEquals(mine, theirs))
                {
                    string from = mine is null ? "a node outside any system" : $"system \"{mine.ResolutionKey()}\"";
                    ctx.Error(facet.WrongSystemCode ?? ReferenceFacet.WrongKindCode, node,
                        $"{resolved}, but it must be in the same system as the node that declares it, which is in {from}.");
                }
            }
        }
    }

    /// <summary>The system of a node: its nearest ancestor, or itself, of type <c>system</c>.</summary>
    private static MetaData? SystemOf(MetaData node)
    {
        for (MetaData? n = node; n is not null; n = n.Parent)
            if (n.Type == TYPE_SYSTEM) return n;
        return null;
    }

    private sealed class ValidationContext(ISymbolTable symbols) : IValidationContext
    {
        public ISymbolTable Symbols { get; } = symbols;
        public List<MetaError> Errors { get; } = [];

        public void Error(string code, MetaData node, string message)
        {
            // The core descriptors use built-in codes; a downstream provider's custom code
            // (not a defined enum member — including a numeric string) maps to ERR_UNKNOWN and
            // keeps its spelling in ProviderCode. Enum.IsDefined guards numeric-string parses
            // so behaviour matches Python's value-lookup mapping exactly.
            bool builtIn = System.Enum.TryParse<ErrorCode>(code, out var parsed)
                && System.Enum.IsDefined(typeof(ErrorCode), parsed);
            Errors.Add(new MetaError(message, builtIn ? parsed : ErrorCode.ERR_UNKNOWN, Envelope: node.Source)
            {
                ProviderCode = builtIn ? null : code,
            });
        }
    }
}
