using Xunit;

namespace MetaObjects.Render.Tests;

/// <summary>
/// Core render-engine unit tests, mirroring the engine block of
/// typescript/packages/render/test/render.test.ts. (The verify-on-resolve guard
/// tests are deferred to Phase 3 with the verify port.)
/// </summary>
public class RenderTests
{
    private static InMemoryProvider P(Dictionary<string, string>? m = null) =>
        new(m ?? new Dictionary<string, string>(StringComparer.Ordinal));

    private static string Render(string format, object? payload, IProvider provider,
        string? template = null, string? @ref = null, int? maxChars = null) =>
        Renderer.Render(new RenderRequest
        {
            Template = template,
            Ref = @ref,
            Payload = payload,
            Provider = provider,
            Format = format,
            MaxChars = maxChars,
        });

    private static Dictionary<string, object> Obj(params (string k, object? v)[] kv)
    {
        var d = new Dictionary<string, object>(StringComparer.Ordinal);
        foreach (var (k, v) in kv) d[k] = v!;
        return d;
    }

    [Fact]
    public void Renders_a_variable_text_raw() =>
        Assert.Equal("Hi Ada.", Render("text", Obj(("name", "Ada")), P(), template: "Hi {{name}}."));

    [Fact]
    public void Resolves_a_template_by_2layer_ref() =>
        Assert.Equal("Hi Ada.", Render("text", Obj(("name", "Ada")),
            P(new() { ["g/main"] = "Hi {{name}}." }), @ref: "g/main"));

    [Fact]
    public void A_delimiter_change_in_a_root_template_resolved_by_ref_with_no_partials_renders() =>
        Assert.Equal("Hi Ada.", Render("text", Obj(("name", "Ada")),
            P(new() { ["g/main"] = "{{=<% %>=}}Hi <% name %>." }), @ref: "g/main"));

    [Fact]
    public void A_delimiter_change_in_a_partial_body_is_refused() =>
        Assert.Throws<RenderException>(() => Render("text", Obj(("name", "Ada")),
            P(new() { ["g/main"] = "{{> g/leaf }} {{name}}", ["g/leaf"] = "{{=<% %>=}}hi" }), @ref: "g/main"));

    [Fact]
    public void Iterates_arrays_in_order() =>
        Assert.Equal("a,b,c,", Render("text", Obj(("xs", new List<object> { "a", "b", "c" })), P(),
            template: "{{#xs}}{{.}},{{/xs}}"));

    [Fact]
    public void Inverted_section_when_empty() =>
        Assert.Equal("none", Render("text", Obj(("xs", new List<object>())), P(),
            template: "{{^xs}}none{{/xs}}"));

    [Fact]
    public void Resolves_partials_through_the_provider() =>
        Assert.Equal("A [z] B", Render("text", Obj(("x", "z")),
            P(new() { ["g/main"] = "A {{> g/frag }} B", ["g/frag"] = "[{{x}}]" }), @ref: "g/main"));

    [Fact]
    public void Renders_a_partial_once_per_loop_iteration_in_item_context() =>
        Assert.Equal("<1><2>", Render("text",
            Obj(("items", new List<object> { Obj(("n", 1L)), Obj(("n", 2L)) })),
            P(new() { ["g/main"] = "{{#items}}{{> g/row }}{{/items}}", ["g/row"] = "<{{n}}>" }),
            @ref: "g/main"));

    [Fact]
    public void Detects_partial_cycles()
    {
        var ex = Assert.Throws<RenderException>(() =>
            Render("text", Obj(), P(new() { ["g/a"] = "{{> g/b }}", ["g/b"] = "{{> g/a }}" }), @ref: "g/a"));
        Assert.Contains("cycle", ex.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void Html_format_escapes_markup() =>
        Assert.Equal("&lt;b&gt;&amp;", Render("html", Obj(("x", "<b>&")), P(), template: "{{x}}"));

    [Fact]
    public void Text_format_does_not_escape() =>
        Assert.Equal("<b>&", Render("text", Obj(("x", "<b>&")), P(), template: "{{x}}"));

    [Fact]
    public void Triple_mustache_bypasses_escaping() =>
        Assert.Equal("<b>", Render("html", Obj(("x", "<b>")), P(), template: "{{{x}}}"));

    [Fact]
    public void Csv_format_neutralizes_formula_injection() =>
        Assert.Equal("'=cmd()", Render("csv", Obj(("x", "=cmd()")), P(), template: "{{x}}"));

    [Fact]
    public void Csv_format_quotes_values_with_commas() =>
        Assert.Equal("\"a,b\"", Render("csv", Obj(("x", "a,b")), P(), template: "{{x}}"));

    [Fact]
    public void Spreadsheet_format_xml_escapes_and_guards_injection() =>
        Assert.Equal("'=1&lt;2", Render("spreadsheet", Obj(("x", "=1<2")), P(), template: "{{x}}"));

    [Fact]
    public void Throws_on_unresolved_ref()
    {
        var ex = Assert.Throws<RenderException>(() => Render("text", Obj(), P(), @ref: "g/missing"));
        Assert.Contains("unresolved", ex.Message, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void MaxChars_within_budget_returns_normally() =>
        // "Hi Ada." is 7 chars; a budget of 7 is exactly within budget.
        Assert.Equal("Hi Ada.", Render("text", Obj(("name", "Ada")), P(),
            template: "Hi {{name}}.", maxChars: 7));

    [Fact]
    public void MaxChars_over_budget_throws()
    {
        // "Hi Ada." is 7 chars; a budget of 6 is over budget → throw (TS parity).
        var ex = Assert.Throws<RenderException>(() =>
            Render("text", Obj(("name", "Ada")), P(), template: "Hi {{name}}.", maxChars: 6));
        Assert.Contains("maxChars", ex.Message, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("7 > 6", ex.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void MaxChars_null_no_guard() =>
        // No budget set → long output renders without throwing.
        Assert.Equal("Hi Ada.", Render("text", Obj(("name", "Ada")), P(),
            template: "Hi {{name}}.", maxChars: null));

    [Fact]
    public void Deterministic_same_inputs_identical_output()
    {
        var payload = Obj(("xs", new List<object> { 1L, 2L, 3L }));
        var a = Render("text", payload, P(), template: "{{#xs}}{{.}}|{{/xs}}");
        var b = Render("text", payload, P(), template: "{{#xs}}{{.}}|{{/xs}}");
        Assert.Equal(a, b);
        Assert.Equal("1|2|3|", a);
    }

    // A dotted name is tried WHOLE against each context, innermost outward (mustache.js). Where the
    // whole path resolves to a present null, that context wins: it renders empty and is falsy, and
    // the outer value is NOT reached.
    [Fact]
    public void A_dotted_path_resolving_to_a_present_null_stops_at_that_context()
    {
        var payload = Obj(
            ("a", Obj(("b", Obj(("v", 1L))))),
            ("items", new List<object> { Obj(("a", Obj(("b", Obj(("v", null)))))) }));
        Assert.Equal("[]none", Render("text", payload, P(),
            template: "{{#items}}[{{a.b.v}}]{{^a.b.v}}none{{/a.b.v}}{{/items}}"));
    }

    [Fact]
    public void A_shadowed_dotted_prefix_falls_through_in_triple_ampersand_and_changed_delimiters()
    {
        var payload = Obj(
            ("a", Obj(("b", "<1>"))),
            ("items", new List<object> { Obj(("a", Obj(("c", 2L)))) }));
        Assert.Equal("<1>|<1>|&lt;1&gt;", Render("html", payload, P(),
            template: "{{#items}}{{{a.b}}}|{{& a.b}}|{{=<% %>=}}<% a.b %><%={{ }}=%>{{/items}}"));
    }

    // A list index is a property to mustache.js (`"0" in arr`), so a dotted name reads through it;
    // a non-canonical index (`01`) is not a property, so it is a missing variable, as in TS.
    [Fact]
    public void A_dotted_name_reads_a_list_element_by_index()
    {
        var payload = Obj(("items", new List<object> { Obj(("name", "x")) }));
        Assert.Equal("First: x", Render("text", payload, P(),
            template: "{{#items.0}}First: {{name}}{{/items.0}}"));
        Assert.Equal("x", Render("text", payload, P(), template: "{{items.0.name}}"));
        var ex = Assert.Throws<RenderException>(() => Render("text", payload, P(), template: "{{items.01}}"));
        Assert.Equal("render verify failed: ERR_VAR_NOT_ON_PAYLOAD (items.01)", ex.Message);
    }

    private sealed class Dynamic : System.Dynamic.DynamicObject
    {
        public override IEnumerable<string> GetDynamicMemberNames() => ["x"];

        public override bool TryGetMember(System.Dynamic.GetMemberBinder binder, out object? result)
        {
            result = binder.Name == "x" ? "42" : null;
            return binder.Name == "x";
        }
    }

    [Fact]
    public void A_dotted_name_through_a_dynamic_object_reads_its_member() =>
        Assert.Equal("42", Render("text", Obj(("obj", Obj(("dyn", new Dynamic())))), P(),
            template: "{{obj.dyn.x}}"));

    [Fact]
    public void A_null_inner_field_on_a_typed_object_hides_the_outer_value()
    {
        var payload = new
        {
            title = "Outer",
            flag = true,
            owner = new { name = "OuterOwner" },
            items = new object[]
            {
                new { label = "null-inner", title = (string?)null, flag = (bool?)null, owner = (object?)null },
                new { label = "empty-inner", title = "", flag = false, owner = (object?)null },
                new { label = "absent-inner" },
            },
        };
        var actual = Render("text", payload, P(),
            template: "{{#items}}{{label}}:[{{title}}][{{#title}}y{{/title}}][{{^title}}n{{/title}}][{{flag}}][{{#flag}}y{{/flag}}][{{^flag}}n{{/flag}}][{{owner.name}}];{{/items}}");
        Assert.Equal(
            "null-inner:[][][n][][][n][OuterOwner];empty-inner:[][][n][false][][n][OuterOwner];absent-inner:[Outer][y][][true][y][][OuterOwner];",
            actual);
    }

    [Fact]
    public void A_null_element_in_a_list_hides_an_outer_key_of_the_same_index()
    {
        var payload = Obj(
            ("0", "Outer"),
            ("lists", new List<object> { new List<object?> { null } }));
        Assert.Equal("[][][n]", Render("text", payload, P(),
            template: "{{#lists}}[{{0}}][{{#0}}y{{/0}}][{{^0}}n{{/0}}]{{/lists}}"));
    }

    private sealed class WireNamedFlags
    {
        [System.Text.Json.Serialization.JsonPropertyName("isEnabled")]
        public bool IsEnabled { get; init; }
        [System.Text.Json.Serialization.JsonPropertyName("isArchived")]
        public bool? IsArchived { get; init; }
        [System.Text.Json.Serialization.JsonPropertyName("flags")]
        public List<bool> Flags { get; init; } = [];
    }

    [Fact]
    public void Booleans_print_lowercase_across_dictionaries_typed_objects_json_values_and_lists()
    {
        var dict = Obj(
            ("t", true),
            ("f", false),
            ("flags", new List<object> { true, false }));
        Assert.Equal(
            "true|false|true|false|true;false;|[y][n]",
            Render("text", dict, P(),
                template: "{{t}}|{{f}}|{{{t}}}|{{&f}}|{{#flags}}{{.}};{{/flags}}|[{{#t}}y{{/t}}][{{#f}}y{{/f}}{{^f}}n{{/f}}]"));

        var typed = new
        {
            t = true,
            f = false,
            nullableTrue = (bool?)true,
            nullableFalse = (bool?)false,
            flags = new List<bool> { true, false },
            items = new[] { new { active = true }, new { active = false } },
        };
        Assert.Equal(
            "true|false|true|false|true;false;|true;false;",
            Render("text", typed, P(),
                template: "{{t}}|{{f}}|{{nullableTrue}}|{{nullableFalse}}|{{#flags}}{{.}};{{/flags}}|{{#items}}{{active}};{{/items}}"));

        var wireNamed = new WireNamedFlags { IsEnabled = true, IsArchived = false, Flags = [false, true] };
        Assert.Equal(
            "true|false|false;true;",
            Render("text", wireNamed, P(),
                template: "{{isEnabled}}|{{isArchived}}|{{#flags}}{{.}};{{/flags}}"));

        using var doc = System.Text.Json.JsonDocument.Parse("""{"t": true, "f": false}""");
        var jsonValues = Obj(
            ("t", doc.RootElement.GetProperty("t")),
            ("f", doc.RootElement.GetProperty("f")),
            ("flags", new List<object> { doc.RootElement.GetProperty("t"), doc.RootElement.GetProperty("f") }));
        Assert.Equal(
            "true|false|true;false;",
            Render("text", jsonValues, P(),
                template: "{{t}}|{{f}}|{{#flags}}{{.}};{{/flags}}"));
    }

    [Fact]
    public void Boolean_formatting_leaves_numbers_and_dates_unchanged()
    {
        var day = new DateOnly(2026, 9, 21);
        var stamp = new DateTime(2026, 9, 21, 12, 30, 0, DateTimeKind.Utc);
        var payload = Obj(("n", 0), ("count", 42L), ("ratio", 1.5), ("day", day), ("stamp", stamp));
        var expected = string.Create(System.Globalization.CultureInfo.InvariantCulture, $"0|42|1.5|{day}|{stamp}");
        Assert.Equal(expected, Render("text", payload, P(), template: "{{n}}|{{count}}|{{ratio}}|{{day}}|{{stamp}}"));
    }
}
