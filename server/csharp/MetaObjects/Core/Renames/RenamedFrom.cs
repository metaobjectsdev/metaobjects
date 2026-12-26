// `@renamedFrom` (ADR-0076): reading the map, and the five load-time checks on it.
// Mirrors TypeScript `core/renames/renamed-from.ts`.
//
// An old name is one string of dot-joined parts; several are separated by commas. A part
// that holds a dot or a comma is written in double quotes, with "" for a double quote.
//
// Whether an old column or table is still in a database is NOT a loader question:
// `meta migrate` decides it. The loader checks only what the model alone can answer.

using System.Text;
using System.Text.RegularExpressions;
using MetaObjects.Meta;
using MetaObjects.Validation;
using static MetaObjects.Core.Renames.RenamesConstants;
using static MetaObjects.Persistence.Db.DbConstants;
using static MetaObjects.Persistence.Source.SourceConstants;
using static MetaObjects.Shared.BaseTypes;
using static MetaObjects.Shared.Structural;

namespace MetaObjects.Core.Renames;

/// <summary>One key of a <c>@renamedFrom</c> map with every old name its value lists, each as its unquoted parts.</summary>
public sealed record RenamedFromEntry(string Key, IReadOnlyList<IReadOnlyList<string>> OldNames);

/// <summary>Reading <c>@renamedFrom</c> (ADR-0076).</summary>
public static class RenamedFrom
{
    /// <summary>
    /// The old names one value lists, or <see langword="null"/> when the text is not a list of
    /// dotted names (an empty part, an unclosed quote, text beside a quoted part).
    /// </summary>
    public static IReadOnlyList<IReadOnlyList<string>>? ParseOldNames(string text)
    {
        var names = new List<IReadOnlyList<string>>();
        var parts = new List<string>();
        var current = new StringBuilder();
        bool quoted = false;
        bool inQuotes = false;
        bool EndPart()
        {
            string part = quoted ? current.ToString() : current.ToString().Trim();
            current.Clear();
            quoted = false;
            if (part.Length == 0) return false;
            parts.Add(part);
            return true;
        }
        for (int i = 0; i < text.Length; i++)
        {
            char ch = text[i];
            if (inQuotes)
            {
                if (ch != '"') current.Append(ch);
                else if (i + 1 < text.Length && text[i + 1] == '"') { current.Append(ch); i++; }
                else inQuotes = false;
            }
            else if (ch == '"')
            {
                if (quoted || !string.IsNullOrWhiteSpace(current.ToString())) return null;
                current.Clear();
                quoted = true;
                inQuotes = true;
            }
            else if (ch is '.' or ',')
            {
                if (!EndPart()) return null;
                if (ch == ',') { names.Add(parts); parts = []; }
            }
            else if (!quoted)
            {
                current.Append(ch);
            }
            else if (!char.IsWhiteSpace(ch))
            {
                return null;
            }
        }
        if (inQuotes || !EndPart()) return null;
        names.Add(parts);
        return names;
    }

    /// <summary>An old name as it is written: a part holding a dot, a comma, a quote or outer space is quoted.</summary>
    public static string FormatOldName(IEnumerable<string> parts) =>
        string.Join('.', parts.Select(p =>
            p.IndexOfAny(['.', ',', '"']) >= 0 || p.Trim() != p ? $"\"{p.Replace("\"", "\"\"")}\"" : p));

    /// <summary>The <c>@renamedFrom</c> map written ON this node, or null when it has none or it is not a map.</summary>
    private static IReadOnlyDictionary<string, object?>? OwnMap(MetaData node) =>
        // ADR-0039: own — a rename is a fact about the node that declares it. Read through `extends`,
        // one renamed base would claim its old name once for every child.
        node.OwnAttr(ATTR_RENAMED_FROM) as IReadOnlyDictionary<string, object?>;

    /// <summary>The entries written ON this node, in key order. Keys whose value does not parse are left out.</summary>
    public static IReadOnlyList<RenamedFromEntry> Entries(MetaData node)
    {
        var entries = new List<RenamedFromEntry>();
        if (OwnMap(node) is not { } map) return entries;
        foreach (var (key, value) in map.OrderBy(kv => kv.Key, StringComparer.Ordinal))
        {
            if (value is string s && ParseOldNames(s) is { } oldNames) entries.Add(new RenamedFromEntry(key, oldNames));
        }
        return entries;
    }

    /// <summary>The old names a node lists under one key.</summary>
    public static IReadOnlyList<IReadOnlyList<string>> OldNamesOf(MetaData node, string key) =>
        Entries(node).FirstOrDefault(e => e.Key == key)?.OldNames ?? [];

    /// <summary>True for a node written directly under the root: its name carries its package.</summary>
    private static bool IsTopLevel(MetaData node) => node.Parent is null || node.Parent.Type == TYPE_METADATA;

    /// <summary>A node's present name in full, as parts: <c>["acme::crm::Customer", "email"]</c>.</summary>
    public static IReadOnlyList<string> PresentNamePath(MetaData node) =>
        IsTopLevel(node) ? [node.ResolutionKey()] : [.. PresentNamePath(node.Parent!), node.Name];

    /// <summary>The marked attributes a node may use as a key, with the form each declares.</summary>
    public static IReadOnlyDictionary<string, NameFacet> NameKeys(MetaData node, TypeRegistry registry)
    {
        var keys = new Dictionary<string, NameFacet>(StringComparer.Ordinal);
        foreach (var attr in registry.GetCommonAttrs().Concat(registry.AttrsOf(node.Type, node.SubType)))
        {
            if (attr.Names is not null) keys[attr.Name] = attr.Names;
        }
        return keys;
    }

    // ADR-0039: resolving — an inherited source's @schema lives on the super node.
    private static string SchemaOf(MetaSource source) => source.Schema ?? RENAMED_FROM_DEFAULT_SCHEMA;

    /// <summary>
    /// The present value of a marked attribute in its full form, or <see langword="null"/> when the
    /// model alone does not say (a column of a field on an abstract base: it depends on who extends it).
    /// </summary>
    public static IReadOnlyList<string>? PresentFullName(MetaData node, string key)
    {
        if (node is MetaField field && key == FIELD_ATTR_COLUMN)
        {
            var primary = node.Parent?.Children().OfType<MetaSource>()
                .FirstOrDefault(s => s.IsRdb && s.Role == SOURCE_ROLE_PRIMARY);
            if (primary is null || node.Parent!.IsAbstract) return null;
            return [SchemaOf(primary), primary.PhysicalName, PhysicalNaming.ResolveColumnName(field)];
        }
        // ADR-0039: resolving — the item's present value, wherever it is declared.
        var value = node.Attr(key) as string;
        if (node is MetaSource { IsRdb: true } source && (key == SOURCE_ATTR_TABLE || key == SOURCE_ATTR_VIEW))
        {
            string? name = PHYSICAL_NAME_ATTR_BY_KIND.GetValueOrDefault(source.EffectiveKind) == key
                ? source.PhysicalName
                : value;
            return string.IsNullOrEmpty(name) ? null : [SchemaOf(source), name];
        }
        if (string.IsNullOrEmpty(value)) return null;
        return ParseOldNames(value)?[0] ?? [value];
    }

    private static string Label(MetaData node)
    {
        string head = $"{node.Type}.{node.SubType}";
        if (node.Name != "") return $"{head} '{string.Join('.', PresentNamePath(node))}'";
        // A source is often written without a name: say whose it is.
        var owner = node.Parent;
        return owner is not null && owner.Type != TYPE_METADATA
            ? $"{head} of '{string.Join('.', PresentNamePath(owner))}'"
            : head;
    }

    /// <summary>What a caller must write for the <c>name</c> key on this node: <c>pkg::Object.member</c>.</summary>
    private static string NameForm(MetaData node) =>
        string.Join('.', Enumerable.Repeat("member", PresentNamePath(node).Count - 1).Prepend("pkg::Object"));

    /// <summary>The five checks (ADR-0076), run over every node on the map as written there.</summary>
    public static IReadOnlyList<MetaError> Validate(MetaData root, TypeRegistry registry)
    {
        var errors = new List<MetaError>();
        // An old name may be claimed once: address of the claim -> the first item that claims it.
        var claims = new Dictionary<string, MetaData>(StringComparer.Ordinal);

        void Visit(MetaData node)
        {
            CheckNode(node, root, registry, claims, errors);
            // ADR-0039: own — each node is visited once, where it is declared.
            foreach (var child in node.OwnChildren()) Visit(child);
        }
        Visit(root);
        return errors;
    }

    private delegate void Fail(string message, ErrorCode code = ErrorCode.ERR_BAD_ATTR_VALUE);

    private static void CheckNode(
        MetaData node,
        MetaData root,
        TypeRegistry registry,
        Dictionary<string, MetaData> claims,
        List<MetaError> errors)
    {
        // A value that is not a map is the attribute-schema pass's error already.
        if (OwnMap(node) is not { } map) return;

        void Report(string message, ErrorCode code = ErrorCode.ERR_BAD_ATTR_VALUE) =>
            errors.Add(new MetaError($"{Label(node)} attribute '@{ATTR_RENAMED_FROM}' {message}", code, Envelope: node.Source));

        var marked = NameKeys(node, registry);
        var legal = new List<string>();
        if (node.Name != "" && node.Type != TYPE_METADATA) legal.Add(RENAMED_FROM_KEY_NAME);
        legal.AddRange(marked.Keys.Order(StringComparer.Ordinal));

        foreach (var (key, raw) in map.OrderBy(kv => kv.Key, StringComparer.Ordinal))
        {
            if (!legal.Contains(key))
            {
                Report($"has the key '{key}', which is not a name of this item. Legal keys: {(legal.Count > 0 ? string.Join(", ", legal) : "none")}.");
                continue;
            }
            if (raw is not string value || value.Trim().Length == 0)
            {
                Report($"key '{key}' must be one non-empty string. Write several old names in that string, separated by commas.");
                continue;
            }
            bool isName = key == RENAMED_FROM_KEY_NAME;
            var present = isName ? PresentNamePath(node) : PresentFullName(node, key);
            string form = isName ? NameForm(node) : marked[key].Form;
            int size = form.Split('.').Length;
            var oldNames = ParseOldNames(value);
            if (oldNames is null)
            {
                Report($"key '{key}' cannot be read: '{value}'. Write each old name as {form}, separated by commas, with a part that holds a dot or a comma in double quotes.");
                continue;
            }
            foreach (var old in oldNames)
            {
                string written = FormatOldName(old);
                bool needsPackage = isName && present![0].Contains(PACKAGE_SEPARATOR, StringComparison.Ordinal)
                    && !old[0].Contains(PACKAGE_SEPARATOR, StringComparison.Ordinal);
                if (old.Count != size || needsPackage)
                {
                    string? full = FullSpelling(old, present, size);
                    Report($"key '{key}' must be a full old name, {form}, but is '{written}'.{(full is not null ? $" Write '{full}'." : "")}");
                    continue;
                }
                if (isName) CheckOldName(node, root, old, written, claims, Report);
                else CheckOldValue(node, key, written, present, claims, Report);
            }
        }
    }

    /// <summary>The full name a partial one most likely means: the missing leading parts are the present ones.</summary>
    private static string? FullSpelling(IReadOnlyList<string> old, IReadOnlyList<string>? present, int size)
    {
        if (present is null || present.Count != size || old.Count > size) return null;
        List<string> parts = [.. present.Take(size - old.Count), .. old];
        if (old.Count == size)
        {
            // Every part is there, so what is missing is the first one's package.
            string first = present[0];
            int at = first.LastIndexOf(PACKAGE_SEPARATOR, StringComparison.Ordinal);
            parts[0] = (at < 0 ? "" : first[..(at + PACKAGE_SEPARATOR.Length)]) + old[0];
        }
        return FormatOldName(parts);
    }

    private static void CheckOldName(
        MetaData node,
        MetaData root,
        IReadOnlyList<string> old,
        string written,
        Dictionary<string, MetaData> claims,
        Fail fail)
    {
        string oldName = old[^1];
        IEnumerable<MetaData> siblings;
        string owner = "";
        if (IsTopLevel(node))
        {
            // ADR-0039: own — the root extends nothing; these are the declared top-level items.
            siblings = root.OwnChildren().Where(c => c.ResolutionKey() == oldName);
        }
        else
        {
            var parent = node.Parent!;
            if (!AllNamePaths(parent).Contains(FormatOldName(old.Take(old.Count - 1))))
            {
                fail(
                    $"key '{RENAMED_FROM_KEY_NAME}' names '{written}', a member of another item. A renamed member stays in its own object: " +
                    $"write '{FormatOldName([.. PresentNamePath(parent), oldName])}'. Moving a member to another object is not a rename.",
                    ErrorCode.ERR_RENAMED_FROM_OTHER_OWNER);
                return;
            }
            owner = FormatOldName(PresentNamePath(parent));
            // Resolving: an inherited member of that name is in use too.
            siblings = parent.Children().Where(c => c.Name == oldName);
        }
        if (siblings.Any(c => c.Type == node.Type))
        {
            fail($"key '{RENAMED_FROM_KEY_NAME}' names '{written}', which is in use now. Remove it from the entry.", ErrorCode.ERR_RENAMED_FROM_IN_USE);
            return;
        }
        Claim(node, $"{RENAMED_FROM_KEY_NAME}\n{node.Type}\n{owner}\n{oldName}", RENAMED_FROM_KEY_NAME, written, claims, fail);
    }

    private static void CheckOldValue(
        MetaData node,
        string key,
        string written,
        IReadOnlyList<string>? present,
        Dictionary<string, MetaData> claims,
        Fail fail)
    {
        if (present is not null && FormatOldName(present) == written)
        {
            fail($"key '{key}' names '{written}', which is this item's present value. Remove it from the entry.", ErrorCode.ERR_RENAMED_FROM_IN_USE);
            return;
        }
        Claim(node, $"{key}\n{node.Type}\n{written}", key, written, claims, fail);
    }

    private static void Claim(MetaData node, string address, string key, string written, Dictionary<string, MetaData> claims, Fail fail)
    {
        if (claims.TryGetValue(address, out var first) && !ReferenceEquals(first, node))
        {
            fail($"key '{key}' names '{written}', which {Label(first)} claims too. One item had that name: keep one entry.", ErrorCode.ERR_RENAMED_FROM_IN_USE);
            return;
        }
        claims[address] = node;
    }

    /// <summary>Every full name an item has or had, as written text: its own names under each of its owner's.</summary>
    private static IEnumerable<string> AllNamePaths(MetaData node)
    {
        var own = OldNamesOf(node, RENAMED_FROM_KEY_NAME).Select(n => n[^1]).ToList();
        if (IsTopLevel(node)) return own.Prepend(node.ResolutionKey()).Select(n => FormatOldName([n]));
        var mine = own.Prepend(node.Name).ToList();
        return AllNamePaths(node.Parent!).SelectMany(p => mine.Select(n => $"{p}.{FormatOldName([n])}"));
    }

    // -- What an old name is called now, for any error that quotes one. ------------------

    /// <summary>One quoted reference in a message: <c>"Customer"</c>, <c>'acme::crm::Customer.email'</c>, <c>"..::x::Y"</c>.</summary>
    private static readonly Regex QuotedReference = new(
        @"(['""])((?:\.\.::|::)*)([A-Za-z0-9_$-]+(?:(?:::|\.)[A-Za-z0-9_$-]+)*)\1", RegexOptions.Compiled);

    private static readonly Regex NotWordChars = new(@"[^A-Za-z0-9_$-]+", RegexOptions.Compiled);

    /// <summary>A member's old name alone, with the owner's present short name.</summary>
    private sealed record FormerMember(string Owner, string OldName, string Now);

    /// <summary>The names in use and the old ones, each old one with what it is called now.</summary>
    private sealed class FormerNames
    {
        /// <summary>Old full name, or old name without its package, to the present full name.</summary>
        public Dictionary<string, string> Paths { get; } = new(StringComparer.Ordinal);
        public List<FormerMember> Members { get; } = [];
        public HashSet<string> InUse { get; } = new(StringComparer.Ordinal);
    }

    private static string WithoutPackage(string fullName)
    {
        int dot = fullName.IndexOf('.');
        string head = dot < 0 ? fullName : fullName[..dot];
        int at = head.LastIndexOf(PACKAGE_SEPARATOR, StringComparison.Ordinal);
        return at < 0 ? fullName : fullName[(at + PACKAGE_SEPARATOR.Length)..];
    }

    private static FormerNames CollectFormerNames(MetaData root)
    {
        var former = new FormerNames();

        // `names` holds every full name the node has or had, the present one first.
        void Visit(MetaData node, IReadOnlyList<string> names)
        {
            string now = names[0];
            former.InUse.Add(now);
            former.InUse.Add(WithoutPackage(now));
            foreach (var old in names.Skip(1))
            {
                former.Paths.TryAdd(old, now);
                former.Paths.TryAdd(WithoutPackage(old), now);
            }
            // Resolving: a reference may name an inherited member under any object that has it.
            var children = node.Children().Where(c => c.Name != "").ToList();
            var present = children.Select(c => c.Name).ToHashSet(StringComparer.Ordinal);
            foreach (var child in children)
            {
                var own = OldNamesOf(child, RENAMED_FROM_KEY_NAME).Select(n => n[^1]).ToList();
                foreach (var oldName in own)
                {
                    if (!present.Contains(oldName)) former.Members.Add(new FormerMember(node.Name, oldName, $"{now}.{child.Name}"));
                }
                var mine = own.Prepend(child.Name).ToList();
                Visit(child, names.SelectMany(p => mine.Select(n => $"{p}.{n}")).ToList());
            }
        }
        // ADR-0039: resolving — the root extends nothing, so these are the declared top-level items.
        foreach (var node in root.Children())
        {
            if (node.Name == "") continue;
            var old = OldNamesOf(node, RENAMED_FROM_KEY_NAME).Select(n => n[0]);
            Visit(node, old.Prepend(node.ResolutionKey()).ToList());
        }
        return former;
    }

    /// <summary>The renamed item a quoted reference names: itself, or the nearest owner on its path.</summary>
    private static (string Old, string Now)? RenamedTo(string reference, FormerNames former)
    {
        for (string path = reference; ; path = path[..path.LastIndexOf('.')])
        {
            // A name that exists is not an old one, whatever an item elsewhere was called.
            if (former.InUse.Contains(path)) return null;
            if (former.Paths.TryGetValue(path, out var now)) return (path, now);
            if (!path.Contains('.')) return null;
        }
    }

    /// <summary>
    /// A function giving the sentence to put after a message that quotes a former name, or <c>""</c>
    /// when it quotes none. One rule for every check that reports a name it cannot find, so no check
    /// has to know about renames. A member's old name written alone counts only when the message also
    /// names its owner. A message about <c>@renamedFrom</c> itself gets nothing.
    /// </summary>
    public static Func<string, string> FormerNameHints(MetaData root)
    {
        var former = CollectFormerNames(root);
        if (former.Paths.Count == 0) return _ => "";
        return message =>
        {
            if (message.Contains($"@{ATTR_RENAMED_FROM}", StringComparison.Ordinal)) return "";
            var words = NotWordChars.Split(message).ToHashSet(StringComparer.Ordinal);
            var found = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (Match match in QuotedReference.Matches(message))
            {
                // A relative reference has no full name of its own: look it up without its package.
                string name = match.Groups[3].Value;
                string reference = match.Groups[2].Value.Length == 0 ? name : WithoutPackage(name);
                if (RenamedTo(reference, former) is { } hit) found[hit.Old] = hit.Now;
                else if (!reference.Contains('.') && !reference.Contains(PACKAGE_SEPARATOR, StringComparison.Ordinal)
                    && former.Members.FirstOrDefault(m => m.OldName == reference && words.Contains(m.Owner)) is { } member)
                    found[reference] = member.Now;
            }
            if (found.Count == 0) return "";
            string end = message.Length > 0 && message[^1] is '.' or '!' or '?' ? "" : ".";
            return end + string.Concat(found.Select(f => $" '{f.Key}' is an old name: it was renamed to '{f.Value}'."));
        };
    }
}
