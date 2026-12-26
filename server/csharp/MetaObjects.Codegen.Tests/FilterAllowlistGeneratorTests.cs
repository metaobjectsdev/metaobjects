// FilterAllowlistGeneratorTests — exercises FR-009 codegen behavior of
// FilterAllowlistGenerator across the three load-bearing cases:
//
//  - Empty allowlist when no field carries @filterable: true.
//  - Per-subtype operator gating (string vs numeric vs boolean).
//  - View-kind / projection entity — filterable like any other read surface.
//  - Every <Cls>FilterAllowlist the ROUTES generator references is actually emitted.

using MetaObjects.Codegen;
using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class FilterAllowlistGeneratorTests
{
    private static GenContext Ctx(MetaRoot root) => new()
    {
        Entities = root.Objects(), Root = root,
        Config = new GenConfig { OutDir = "/tmp", Namespace = "Acme.Generated" },
    };

    private static MetaRoot Load(string model)
    {
        var r = new MetaDataLoader().Load([new InMemoryStringSource(model, id: "gen.json")]);
        Assert.Empty(r.Errors);
        return r.Root;
    }

    [Fact]
    public void Empty_allowlist_when_no_filterable_fields_and_composite_key()
    {
        // Composite PK and no @filterable fields — Fields {} + OpsByField {} so the
        // generated routes can unconditionally call ListQueryParser.Parse.
        const string model = """
        { "metadata.root": { "package": "acme", "children": [
          { "object.entity": { "name": "Membership", "children": [
            { "source.rdb": { "@table": "memberships" } },
            { "field.long":   { "name": "userId" } },
            { "field.long":   { "name": "groupId" } },
            { "field.string": { "name": "role" } },
            { "identity.primary": { "@fields": ["userId", "groupId"] } }
          ]}}
        ]}}
        """;
        var file = Assert.Single(new FilterAllowlistGenerator().Generate(Ctx(Load(model))));
        Assert.Equal("MembershipFilterAllowlist.g.cs", file.Path);
        var src = file.Content;
        // Field set is the empty initializer block.
        Assert.Contains("public static readonly HashSet<string> Fields = new(System.StringComparer.Ordinal)", src);
        Assert.Contains("public static readonly Dictionary<string, HashSet<string>> OpsByField", src);
        // No filter or sort entry; the fields appear only in FieldNames (a bare ?role= is
        // refused as a field that is not filterable).
        Assert.DoesNotContain("[\"role\"]", src);
        Assert.DoesNotContain("[\"userId\"]", src);
        Assert.DoesNotContain("[\"groupId\"]", src);
        Assert.Contains("FieldNames = new HashSet<string>(System.StringComparer.Ordinal)\n    {\n        \"userId\",\n        \"groupId\",\n        \"role\",\n    };", src.ReplaceLineEndings("\n"));
    }

    [Fact]
    public void Unmarked_single_pk_and_to_many_back_reference_get_eq_and_in_only()
    {
        const string model = """
        { "metadata.root": { "package": "acme", "children": [
          { "object.entity": { "name": "Program", "children": [
            { "source.rdb": { "@table": "programs" } },
            { "field.long":   { "name": "id" } },
            { "field.string": { "name": "title" } },
            { "identity.primary": { "name": "pk", "@fields": "id" } },
            { "relationship.composition": { "name": "lessons", "@objectRef": "Lesson", "@cardinality": "many" } }
          ]}},
          { "object.entity": { "name": "Instructor", "children": [
            { "source.rdb": { "@table": "instructors" } },
            { "field.long":   { "name": "id" } },
            { "identity.primary": { "name": "pk", "@fields": "id" } }
          ]}},
          { "object.entity": { "name": "Vault", "children": [
            { "source.rdb": { "@table": "vaults" } },
            { "field.long":   { "name": "id" } },
            { "identity.primary": { "name": "pk", "@fields": "id" } },
            { "relationship.association": { "name": "lessons", "@objectRef": "Lesson", "@cardinality": "many" } }
          ]}},
          { "object.entity": { "name": "Lesson", "children": [
            { "source.rdb": { "@table": "lessons" } },
            { "field.long":   { "name": "id" } },
            { "field.long":   { "name": "programId" } },
            { "field.long":   { "name": "instructorId" } },
            { "field.long":   { "name": "secretVaultId", "@secret": true } },
            { "field.string": { "name": "status", "@filterable": true } },
            { "identity.primary": { "name": "pk", "@fields": "id" } },
            { "identity.reference": { "name": "fkProgram", "@fields": "programId", "@references": "Program" } },
            { "identity.reference": { "name": "fkInstructor", "@fields": "instructorId", "@references": "Instructor" } },
            { "identity.reference": { "name": "fkVault", "@fields": "secretVaultId", "@references": "Vault" } }
          ]}},
          { "object.projection": { "name": "ProgramView", "children": [
            { "source.rdb": { "@kind": "view", "@table": "v_programs" } },
            { "field.long":   { "name": "id", "extends": "Program.id" } },
            { "field.string": { "name": "title", "extends": "Program.title" } },
            { "identity.primary": { "name": "pk", "extends": "Program.pk" } }
          ]}}
        ]}}
        """;
        var files = new FilterAllowlistGenerator().Generate(Ctx(Load(model))).ToList();
        var lesson = Assert.Single(files, f => f.Path == "LessonFilterAllowlist.g.cs").Content;
        Assert.Contains("[\"id\"] = new(System.StringComparer.Ordinal) { \"eq\", \"in\" }", lesson);
        Assert.Contains("[\"programId\"] = new(System.StringComparer.Ordinal) { \"eq\", \"in\" }", lesson);
        Assert.Contains("[\"status\"] = new(System.StringComparer.Ordinal) { \"eq\", \"ne\", \"in\", \"like\", \"isNull\" }", lesson);
        Assert.DoesNotContain("[\"instructorId\"]", lesson);
        Assert.DoesNotContain("[\"secretVaultId\"]", lesson);
        // Unmarked request keys must not become sortable.
        var sortStart = lesson.IndexOf("public static readonly IReadOnlyDictionary<string, SortFieldRule> Sort", StringComparison.Ordinal);
        var sortEnd = lesson.IndexOf("};", sortStart, StringComparison.Ordinal);
        var sortBlock = lesson[sortStart..sortEnd];
        Assert.Contains("[\"status\"]", sortBlock);
        Assert.DoesNotContain("[\"id\"]", sortBlock);
        Assert.DoesNotContain("[\"programId\"]", sortBlock);

        // Projections do not get implicit PK filters.
        var view = Assert.Single(files, f => f.Path == "ProgramViewFilterAllowlist.g.cs").Content;
        Assert.DoesNotContain("[\"id\"]", view);
    }

    [Fact]
    public void Per_subtype_operator_gating_string_vs_numeric()
    {
        // string  → eq, ne, in, like, isNull
        // numeric → eq, ne, gt, gte, lt, lte, in, isNull   (gt/gte/lt/lte absent on string)
        const string model = """
        { "metadata.root": { "package": "acme", "children": [
          { "object.entity": { "name": "Author", "children": [
            { "source.rdb": { "@table": "authors" } },
            { "field.long":   { "name": "id",   "@filterable": true } },
            { "field.string": { "name": "name", "@filterable": true } },
            { "identity.primary": { "@fields": "id" } }
          ]}}
        ]}}
        """;
        var src = Assert.Single(new FilterAllowlistGenerator().Generate(Ctx(Load(model)))).Content;

        // Both fields appear in Fields.
        Assert.Contains("\"id\",", src);
        Assert.Contains("\"name\",", src);

        // String operators on name: eq, ne, in, like, isNull (no gt/gte/lt/lte).
        Assert.Contains("[\"name\"] = new(System.StringComparer.Ordinal) { \"eq\", \"ne\", \"in\", \"like\", \"isNull\" }", src);

        // Numeric operators on id include the four ordering ops.
        Assert.Contains("[\"id\"] = new(System.StringComparer.Ordinal) { \"eq\", \"ne\", \"gt\", \"gte\", \"lt\", \"lte\", \"in\", \"isNull\" }", src);
    }

    [Fact]
    public void Per_subtype_operator_gating_uuid_and_currency()
    {
        // SP-H Unit9 — uuid: eq, ne, in, isNull (no like, no ordering);
        //              currency: numeric band (orderable money in minor units).
        const string model = """
        { "metadata.root": { "package": "acme", "children": [
          { "object.entity": { "name": "Order", "children": [
            { "source.rdb": { "@table": "orders" } },
            { "field.uuid":     { "name": "ref",   "@filterable": true } },
            { "field.currency": { "name": "total", "@currency": "USD", "@filterable": true } },
            { "identity.primary": { "@fields": "ref" } }
          ]}}
        ]}}
        """;
        var src = Assert.Single(new FilterAllowlistGenerator().Generate(Ctx(Load(model)))).Content;

        Assert.Contains("\"ref\",", src);
        Assert.Contains("\"total\",", src);
        // uuid — identity-comparison only, no like.
        Assert.Contains("[\"ref\"] = new(System.StringComparer.Ordinal) { \"eq\", \"ne\", \"in\", \"isNull\" }", src);
        // currency — numeric ops.
        Assert.Contains("[\"total\"] = new(System.StringComparer.Ordinal) { \"eq\", \"ne\", \"gt\", \"gte\", \"lt\", \"lte\", \"in\", \"isNull\" }", src);
    }

    private const string ProjectionModel = """
    { "metadata.root": { "package": "acme", "children": [
      { "object.entity": { "name": "Author", "children": [
        { "source.rdb": { "@table": "authors" } },
        { "field.long":   { "name": "id" } },
        { "field.string": { "name": "name", "@filterable": true } },
        { "identity.primary": { "name": "pk", "@fields": "id" } }
      ]}},
      { "object.projection": { "name": "AuthorView", "children": [
        { "source.rdb": { "@kind": "view", "@table": "v_authors" } },
        { "field.long":   { "name": "id", "extends": "Author.id" } },
        { "field.string": { "name": "name", "extends": "Author.name", "@filterable": true } },
        { "identity.primary": { "name": "pk", "extends": "Author.pk" } }
      ]}}
    ]}}
    """;

    [Fact]
    public void View_kind_projection_entity_gets_an_allowlist()
    {
        // A read-only projection IS a filterable read surface. This test used to assert
        // the opposite, on the rationale that "filtering view-kind queries is out of
        // scope (G3 in the routes-generator gap list)" — which had stopped being true:
        // RoutesGenerator emits the `FilterParser.Parse(qs, <Cls>FilterAllowlist.Fields,
        // …)` line for a projection like any other read, and the cross-port api contract
        // filters a projection collection. Skipping the allowlist did not disable
        // filtering; it left the routes file naming a class nothing emitted, so the
        // generated tree did not COMPILE. The test pinned the defect in place.
        var files = new FilterAllowlistGenerator().Generate(Ctx(Load(ProjectionModel))).ToList();
        Assert.Equal(
            new[] { "AuthorFilterAllowlist.g.cs", "AuthorViewFilterAllowlist.g.cs" },
            files.Select(f => f.Path).OrderBy(p => p, StringComparer.Ordinal).ToArray());

        // The projection's own @filterable field is in its allowlist, not merely an
        // empty stub emitted to satisfy the reference.
        var view = Assert.Single(files, f => f.Path == "AuthorViewFilterAllowlist.g.cs");
        Assert.Contains("\"name\"", view.Content);
    }

    [Fact]
    public void Every_allowlist_the_routes_reference_is_emitted()
    {
        // The invariant the projection skip broke, stated directly rather than
        // per-case: the two generators pick their entities with separate predicates,
        // and nothing made them agree. `gen` exits 0 when they disagree — the adopter's
        // compiler is the first thing that objects.
        var ctx = Ctx(Load(ProjectionModel));
        var routes = new RoutesGenerator().Generate(ctx).ToList();
        var emitted = new FilterAllowlistGenerator().Generate(ctx)
            .Select(f => f.Path).ToHashSet(StringComparer.Ordinal);

        var referenced = routes
            .SelectMany(f => System.Text.RegularExpressions.Regex
                .Matches(f.Content, @"\b(\w+)FilterAllowlist\b")
                .Select(m => m.Groups[1].Value + "FilterAllowlist.g.cs"))
            .ToHashSet(StringComparer.Ordinal);

        Assert.NotEmpty(referenced);
        Assert.Empty(referenced.Except(emitted, StringComparer.Ordinal));
    }
}
