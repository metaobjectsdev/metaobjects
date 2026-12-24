using MetaObjects.Meta;

namespace MetaObjects.Codegen;

/// <summary>ADR-0072 section 6: a project that sets <c>tenancy</c> gets no unscoped data access from this port.</summary>
internal static class TenancyRefusal
{
    /// The generators whose output reads or writes rows. The others (entities, names, prompts, docs)
    /// keep running, because nothing they emit can cross a tenant. Matched by name, so an owned copy
    /// of one of them is refused too.
    private static readonly HashSet<string> DataAccessGenerators = new(StringComparer.Ordinal)
    {
        "dbcontext-generator", "routes-generator", "callable-generator", "service", "service-routes", "report-export",
    };

    internal static void RefuseDataAccess(MetaRoot root, IReadOnlyList<IGenerator> generators)
    {
        if (!root.TenancySet) return;
        var named = generators.Select(g => g.Name).Where(DataAccessGenerators.Contains).ToList();
        if (named.Count == 0) return;
        throw new InvalidOperationException(
            "`tenancy` is set in .metaobjects/config.json, and the C# port does not scope generated data access " +
            $"to a tenant yet, so it refuses to run: {string.Join(", ", named)}. Generate data access with the " +
            "TypeScript port, or take these generators out of the run.");
    }
}
