using System.Collections.Concurrent;
using System.Reflection;
using System.Runtime.CompilerServices;

namespace MetaObjects.Render;

/// <summary>
/// The members of a typed object a template can name. A template name must be a field of the
/// data: a property, a field or a parameterless method the object's own classes declare. What a
/// <c>System</c> type gives an object is not a field, nor is a method the compiler writes for a
/// record. A pair or a tuple is data in itself, so its parts are fields.
/// </summary>
internal static class DeclaredMembers
{
    private const BindingFlags PublicInstance = BindingFlags.Public | BindingFlags.Instance;

    // One resolved member per (class, name). Class shapes are immutable, so no eviction of a hit;
    // a miss is not kept, because its name comes from a template.
    private static readonly ConcurrentDictionary<(Type, string, bool), MemberInfo> Found = new();

    /// <summary>The member <paramref name="name"/> of <paramref name="type"/>, or null when it has none.</summary>
    internal static MemberInfo? Find(Type type, string name, bool ignoreCase = false)
    {
        if (Found.TryGetValue((type, name, ignoreCase), out var known)) return known;
        var flags = ignoreCase ? PublicInstance | BindingFlags.IgnoreCase : PublicInstance;
        var member = type.GetMember(name, flags)
            .Where(m => IsReadable(m) && IsDeclared(m))
            .OrderByDescending(m => Depth(m.DeclaringType!)) // a member hides the one it replaces
            .FirstOrDefault();
        if (member is not null) Found.TryAdd((type, name, ignoreCase), member);
        return member;
    }

    internal static object? Read(MemberInfo member, object target) => member switch
    {
        PropertyInfo property => property.GetValue(target),
        FieldInfo field => field.GetValue(target),
        MethodInfo method => method.Invoke(target, null),
        _ => null,
    };

    private static bool IsReadable(MemberInfo member) => member switch
    {
        PropertyInfo p => p.GetMethod is { IsPublic: true } && p.GetIndexParameters().Length == 0,
        FieldInfo => true,
        MethodInfo m => m.GetParameters().Length == 0 && m.ReturnType != typeof(void) && !m.ContainsGenericParameters,
        _ => false,
    };

    private static bool IsDeclared(MemberInfo member)
    {
        Type declaring = member.DeclaringType!;
        if (member is not MethodInfo) return !IsSystem(declaring) || IsPairOrTuple(declaring);
        return !IsSystem(declaring) && !IsCompilerWritten(member) && !IsCompilerWritten(declaring);
    }

    private static bool IsCompilerWritten(MemberInfo member) =>
        member.IsDefined(typeof(CompilerGeneratedAttribute), inherit: false);

    private static bool IsSystem(Type type) =>
        type.Namespace is { } ns && (ns == "System" || ns.StartsWith("System.", StringComparison.Ordinal));

    private static bool IsPairOrTuple(Type type) =>
        typeof(ITuple).IsAssignableFrom(type)
        || (type.IsGenericType && type.GetGenericTypeDefinition() == typeof(KeyValuePair<,>));

    private static int Depth(Type type)
    {
        int depth = 0;
        for (Type? t = type.BaseType; t is not null; t = t.BaseType) depth++;
        return depth;
    }
}
