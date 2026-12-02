// Lists the public surface of .NET assemblies: every public type (a nested type only when every
// type enclosing it is public too), keyed by its namespace-qualified name with nested types joined
// by '.' and the generic arity dropped, with the names of its public and protected members
// (methods by name with overloads collapsed, a constructor as the type's simple name, properties,
// fields, events). Protected members count because an adopter's own generator subclasses ours.
// Compiler-made names (anything carrying '<') and property/event accessor methods are not surface.
//
//   dotnet run --project scripts/export-surface/csharp -- <assembly.dll>...
//
// Prints JSON { "entries": { "<type>": [members] }, "unimportable": {} }.
using System.Reflection;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Text.Json;

var entries = new SortedDictionary<string, SortedSet<string>>(StringComparer.Ordinal);
foreach (var path in args)
{
    using var stream = File.OpenRead(path);
    using var pe = new PEReader(stream);
    var md = pe.GetMetadataReader();
    foreach (var handle in md.TypeDefinitions)
    {
        var type = md.GetTypeDefinition(handle);
        var name = TypeName(md, type);
        if (name is null) continue;
        var members = entries.TryGetValue(name, out var existing) ? existing : entries[name] = new(StringComparer.Ordinal);
        var simple = name[(name.LastIndexOf('.') + 1)..];
        foreach (var mh in type.GetMethods())
        {
            var m = md.GetMethodDefinition(mh);
            if (!Visible(m.Attributes & MethodAttributes.MemberAccessMask)) continue;
            var n = md.GetString(m.Name);
            if (n is ".ctor") { members.Add(simple); continue; }
            if (n is ".cctor" || n.Contains('<')) continue;
            if ((m.Attributes & MethodAttributes.SpecialName) != 0 && !n.StartsWith("op_", StringComparison.Ordinal)) continue;
            members.Add(n);
        }
        foreach (var ph in type.GetProperties())
        {
            var p = md.GetPropertyDefinition(ph);
            var acc = p.GetAccessors();
            if (Accessor(md, acc.Getter) || Accessor(md, acc.Setter)) Add(members, md.GetString(p.Name));
        }
        foreach (var eh in type.GetEvents())
        {
            var e = md.GetEventDefinition(eh);
            var acc = e.GetAccessors();
            if (Accessor(md, acc.Adder) || Accessor(md, acc.Remover)) Add(members, md.GetString(e.Name));
        }
        foreach (var fh in type.GetFields())
        {
            var f = md.GetFieldDefinition(fh);
            if ((f.Attributes & FieldAttributes.SpecialName) != 0) continue;  // an enum's value__
            if (Visible((MethodAttributes)(int)(f.Attributes & FieldAttributes.FieldAccessMask))) Add(members, md.GetString(f.Name));
        }
    }
}
var json = new SortedDictionary<string, object>(StringComparer.Ordinal)
{
    ["entries"] = entries.ToDictionary(kv => kv.Key, kv => kv.Value.ToArray()),
    ["unimportable"] = new Dictionary<string, string>(),
};
Console.WriteLine(JsonSerializer.Serialize(json, new JsonSerializerOptions { WriteIndented = true }));
return 0;

static void Add(SortedSet<string> set, string name) { if (!name.Contains('<')) set.Add(name); }

// Public, protected, or protected-internal: what code outside the assembly can reach.
static bool Visible(MethodAttributes access) =>
    access is MethodAttributes.Public or MethodAttributes.Family or MethodAttributes.FamORAssem;

static bool Accessor(MetadataReader md, MethodDefinitionHandle h) =>
    !h.IsNil && Visible(md.GetMethodDefinition(h).Attributes & MethodAttributes.MemberAccessMask);

static string? TypeName(MetadataReader md, TypeDefinition type)
{
    var raw = md.GetString(type.Name);
    if (raw.Contains('<') || raw == "<Module>") return null;
    var simple = raw.Split('`')[0];
    var visibility = type.Attributes & TypeAttributes.VisibilityMask;
    if (!type.GetDeclaringType().IsNil)
    {
        if (visibility is not (TypeAttributes.NestedPublic or TypeAttributes.NestedFamily or TypeAttributes.NestedFamORAssem)) return null;
        var outer = TypeName(md, md.GetTypeDefinition(type.GetDeclaringType()));
        return outer is null ? null : $"{outer}.{simple}";
    }
    if (visibility != TypeAttributes.Public) return null;
    var ns = md.GetString(type.Namespace);
    return ns.Length == 0 ? simple : $"{ns}.{simple}";
}
