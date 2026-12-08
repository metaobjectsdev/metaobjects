// The symbol table every reference check resolves against — built once per load (the binder
// analogue). Two lookups:
//
//   Resolve(type, ref, pkg) — a top-level node of one type, by ADR-0059 R2 form.
//   Lookup(referrer, value, facet, pkg) — the reference facet's lookup
//     (spec/metamodel-definitions.md, "How a reference is looked up"): the final segment is
//     typed by the facet, a dotted value walks `System.child` (or `pkg::System.child`) through
//     children by name, and a bare value is looked for in the referrer's own containers,
//     nearest first, before the top level. When the typed lookup finds nothing, an untyped one
//     along the same order tells a value that names the wrong kind of node from one that names
//     nothing.
//
// Mirrors typescript/packages/metadata/src/loader/symbol-table.ts.

using MetaObjects.Meta;

namespace MetaObjects.Validation;

internal sealed class SymbolTable : ISymbolTable
{
    private readonly MetaData _root;

    /// <summary>Top-level nodes per type, keyed by resolution key. Indexed PER TYPE so a reference
    /// can target a non-<c>object</c> node kind and so a template and an object sharing
    /// <c>pkg::Name</c> never collide.</summary>
    private readonly Dictionary<string, Dictionary<string, MetaData>> _byType = new(StringComparer.Ordinal);

    /// <summary>Every top-level node by resolution key, of any type: the owner of a dotted path
    /// matches by name of any type, and two of different types under one key are ambiguous.</summary>
    private readonly Dictionary<string, List<MetaData>> _byKey = new(StringComparer.Ordinal);

    /// <summary>Per-node child index, built the first time a lookup steps into the node.</summary>
    private readonly Dictionary<MetaData, Dictionary<string, List<MetaData>>> _childIndexes =
        new(ReferenceEqualityComparer.Instance);

    private SymbolTable(MetaData root) => _root = root;

    public static SymbolTable Build(MetaData root)
    {
        var t = new SymbolTable(root);
        // ADR-0039: root has no super; Children()==OwnChildren() but resolving is the default.
        foreach (var child in root.Children())
        {
            if (!t._byType.TryGetValue(child.Type, out var bucket))
            {
                bucket = new Dictionary<string, MetaData>(StringComparer.Ordinal);
                t._byType[child.Type] = bucket;
            }
            // ADR-0042: key by the canonical resolution key ONLY (the FQN, or the bare name for a
            // root-level/empty-package node) — NO bare-name fallback, so a bare ref never binds a
            // same-named node in another package.
            string key = child.ResolutionKey();
            bucket[key] = child;
            if (t._byKey.TryGetValue(key, out var all)) all.Add(child);
            else t._byKey[key] = [child];
        }
        return t;
    }

    /// <summary>ADR-0059 R2 resolution within the <paramref name="type"/> bucket: <c>::Rest</c>
    /// root-absolute, <c>..::Rest</c> parent-relative, <c>pkg::Name</c> exact, bare <c>Name</c> in the
    /// referrer's own package then root-level. Exact keys only. An over-dropping <c>..::</c> resolves
    /// to nothing here; the walk reports it as ERR_BAD_ATTR_VALUE.</summary>
    public MetaData? Resolve(string type, string reference, string referrerPkg)
    {
        if (!_byType.TryGetValue(type, out var bucket)) return null;
        IReadOnlyList<string> keys;
        try { keys = NamingRefs.OwnerCandidateKeys(reference, referrerPkg); }
        catch (RefOverDropException) { return null; }
        foreach (string key in keys)
            if (bucket.TryGetValue(key, out var hit)) return hit;
        return null;
    }

    public MetaData? ResolveObject(string reference, string referrerPkg) => Resolve(TYPE_OBJECT, reference, referrerPkg);

    public ReferenceMatch Lookup(MetaData referrer, string value, ReferenceFacet facet, string referrerPkg)
    {
        // A `fieldPath` value is `Target.field`: only the top-level `Target` is resolved.
        string reference = facet.FieldPath ? NamingRefs.SplitChildTail(value).Owner : value;
        try { NamingRefs.OwnerCandidateKeys(NamingRefs.SplitChildTail(reference).Owner, referrerPkg); }
        catch (RefOverDropException) { return new ReferenceMatch(OverDrop: true); }
        // A `fieldPath` target is top-level: the referrer's containers are not searched.
        MetaData? from = facet.FieldPath ? null : referrer;
        var found = Find(from, reference, facet.TargetTypes, referrerPkg);
        if (found.Ambiguous is not null) return new ReferenceMatch(Ambiguous: found.Ambiguous);
        if (found.Path is not null) return new ReferenceMatch(Path: found.Path);
        // Rule 6: the untyped lookup, along the same order, only picks the error code.
        var wrongKind = Find(from, reference, null, referrerPkg).Path;
        return wrongKind is not null ? new ReferenceMatch(WrongKind: wrongKind[^1]) : new ReferenceMatch();
    }

    /// <summary>The outcome of one lookup step: the path, or the nodes of two or more listed types that share the name.</summary>
    private readonly record struct Found(IReadOnlyList<MetaData>? Path = null, IReadOnlyList<MetaData>? Ambiguous = null);

    private static readonly Found NotFound = new();

    /// <summary>The path, top-level owner first, to the node <paramref name="reference"/> names whose
    /// final segment is of one of <paramref name="types"/> (any type when null), or the nodes
    /// of two or more of them that share the name at the step that finds it (rule 1). With no
    /// <paramref name="referrer"/>, no container is searched.</summary>
    private Found Find(MetaData? referrer, string reference, IReadOnlyList<string>? types, string referrerPkg)
    {
        var (owner, tail) = NamingRefs.SplitChildTail(reference);
        if (tail.Length == 0)
        {
            // Rule 4: a bare value is looked for among the children of each container of the
            // referrer, nearest first, up to and including its top-level node.
            if (referrer is not null && !owner.Contains(PACKAGE_SEPARATOR, StringComparison.Ordinal))
            {
                for (var c = referrer.Parent; c is not null && !ReferenceEquals(c, _root); c = c.Parent)
                {
                    var hit = ChildNamed(c, owner, types);
                    if (hit is { Count: 1 }) return new Found(Path: [.. ContainersTo(c), hit[0]]);
                    if (hit is not null) return new Found(Ambiguous: hit);
                }
            }
            if (types is null)
            {
                var top = FirstOrNull(TopLevelNamed(owner, referrerPkg));
                return top is not null ? new Found(Path: [top]) : NotFound;
            }
            return ResolveTyped(types, owner, referrerPkg);
        }
        // Rule 3: `Owner.child[.grand]` — the owner by its form, then each segment by name.
        string[] segments = tail[CHILD_REF_SEPARATOR.Length..].Split(CHILD_REF_SEPARATOR);
        if (segments.Any(p => p.Length == 0)) return NotFound;
        var owners = TopLevelNamed(owner, referrerPkg);
        if (owners.Count != 1) return NotFound;
        var walked = new List<MetaData> { owners[0] };
        // Rule 2: an intermediate segment matches a child by name, of any type; two children
        // sharing the name make the step ambiguous.
        for (int i = 0; i < segments.Length - 1; i++)
        {
            if (!ChildIndex(walked[^1]).TryGetValue(segments[i], out var named) || named.Count != 1) return NotFound;
            walked.Add(named[0]);
        }
        // Rule 1: the final segment is typed.
        var last = ChildNamed(walked[^1], segments[^1], types);
        if (last is null) return NotFound;
        if (last.Count > 1) return new Found(Ambiguous: last);
        walked.Add(last[0]);
        return new Found(Path: walked);
    }

    /// <summary>A top-level node of one of <paramref name="types"/> by ADR-0059 R2 form: the first
    /// candidate key that holds any, ambiguous when it holds nodes of two of them.</summary>
    private Found ResolveTyped(IReadOnlyList<string> types, string reference, string referrerPkg)
    {
        IReadOnlyList<string> keys;
        try { keys = NamingRefs.OwnerCandidateKeys(reference, referrerPkg); }
        catch (RefOverDropException) { return NotFound; }
        foreach (string key in keys)
        {
            var hits = new List<MetaData>();
            foreach (string t in types)
                if (_byType.TryGetValue(t, out var bucket) && bucket.TryGetValue(key, out var hit)) hits.Add(hit);
            if (hits.Count == 1) return new Found(Path: hits);
            if (hits.Count > 1) return new Found(Ambiguous: hits);
        }
        return NotFound;
    }

    private static MetaData? FirstOrNull(IReadOnlyList<MetaData> nodes) => nodes.Count > 0 ? nodes[0] : null;

    /// <summary>The physical containers from the top-level node down to <paramref name="container"/>, inclusive.</summary>
    private List<MetaData> ContainersTo(MetaData container)
    {
        var path = new List<MetaData>();
        for (MetaData? c = container; c is not null && !ReferenceEquals(c, _root); c = c.Parent) path.Insert(0, c);
        return path;
    }

    /// <summary>The top-level nodes of any type under the first key, by ADR-0059 R2 form, that has any.</summary>
    private IReadOnlyList<MetaData> TopLevelNamed(string owner, string referrerPkg)
    {
        IReadOnlyList<string> keys;
        try { keys = NamingRefs.OwnerCandidateKeys(owner, referrerPkg); }
        catch (RefOverDropException) { return []; }
        foreach (string key in keys)
            if (_byKey.TryGetValue(key, out var hits)) return hits;
        return [];
    }

    /// <summary>The first child of <paramref name="parent"/> named <paramref name="name"/>, of one
    /// of <paramref name="types"/> when given (a one-element list), or the children of two or more
    /// of <paramref name="types"/> sharing the name.</summary>
    private IReadOnlyList<MetaData>? ChildNamed(MetaData parent, string name, IReadOnlyList<string>? types)
    {
        if (!ChildIndex(parent).TryGetValue(name, out var named)) return null;
        if (types is null) return [named[0]];
        // Names are unique per type within one parent, so each listed type has at most one.
        var hits = new List<MetaData>();
        foreach (string t in types)
        {
            var hit = named.FirstOrDefault(c => c.Type == t);
            if (hit is not null) hits.Add(hit);
        }
        return hits.Count == 0 ? null : hits;
    }

    private Dictionary<string, List<MetaData>> ChildIndex(MetaData parent)
    {
        if (_childIndexes.TryGetValue(parent, out var index)) return index;
        index = new Dictionary<string, List<MetaData>>(StringComparer.Ordinal);
        // ADR-0039: resolving — a child inherited through `extends` is addressable too.
        foreach (var child in parent.Children())
        {
            if (index.TryGetValue(child.Name, out var list)) list.Add(child);
            else index[child.Name] = [child];
        }
        _childIndexes[parent] = index;
        return index;
    }
}
