using MetaObjects.Loader;
using Xunit;

namespace MetaObjects.Cli.Tests;

/// <summary>End-to-end loader coverage (ADR-0059 §2): `..::` origin @of / @via load, and are resolved before the lint reads them.</summary>
public class ParentRelativeOriginLoadTests
{
    private const string Week = """
        { "metadata.root": { "package": "acme", "children": [
          { "object.entity": { "name": "Week", "children": [
            { "source.rdb": { "@table": "weeks" } },
            { "field.long": { "name": "id" } },
            { "field.int": { "name": "minutes", "@deprecated": "use durationMinutes" } },
            { "identity.primary": { "name": "pk", "@fields": ["id"] } } ] } } ] } }
        """;

    private const string Program = """
        { "metadata.root": { "package": "acme::app", "children": [
          { "object.entity": { "name": "Program", "children": [
            { "source.rdb": { "@table": "programs" } },
            { "source.rdb": { "@kind": "view", "@view": "v_program", "@role": "replica" } },
            { "field.long": { "name": "id" } },
            { "field.int": { "name": "totalMinutes", "children": [
              { "origin.aggregate": { "@agg": "sum", "@of": "..::Week.minutes", "@via": "..::app::Program.weeks" } } ] } },
            { "relationship.composition": { "name": "weeks", "@objectRef": "..::Week", "@cardinality": "many",
              "@deprecated": "replaced by the weeklySchedule relationship" } },
            { "identity.primary": { "name": "pk", "@fields": ["id"] } } ] } } ] } }
        """;

    [Fact]
    public void Parent_relative_of_and_via_load_and_the_lint_reports_the_deprecated_targets_after_resolution()
    {
        var scratch = Environment.GetEnvironmentVariable("DEV_SCRATCH") ?? Path.GetTempPath();
        var dir = Path.Combine(scratch, "mo-dep-lint-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            File.WriteAllText(Path.Combine(dir, "meta.week.json"), Week);
            File.WriteAllText(Path.Combine(dir, "meta.program.json"), Program);
            var load = MetaDataLoader.FromDirectory(dir, strict: true);
            Assert.Empty(load.Errors.Select(e => e.Code + ": " + e.Message));
            var messages = DeprecationLint.Lint(load.Root).Select(f => f.Message).ToList();
            Assert.Contains(messages, m => m.Contains("origin.aggregate @of references deprecated field.int acme::Week.minutes"));
            Assert.Contains(messages, m => m.Contains("origin.aggregate @via references deprecated relationship.composition acme::app::Program.weeks"));
        }
        finally { Directory.Delete(dir, true); }
    }
}
