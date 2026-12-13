using System.Collections.Concurrent;
using Xunit;

namespace MetaObjects.Render.Tests;

/// <summary>
/// Every render of one format shares one engine, its parsed templates and each text's tags. These
/// tests hold that sharing to the output one render alone gives: any order, any mix of formats,
/// partials and payloads, and any number of threads.
/// </summary>
public class RendererReuseTests
{
    private static readonly string[] Corpus =
        RenderConformanceTests.Fixtures().Select(f => (string)f[0]).ToArray();

    private static string Render(string template, object? payload, string format = "text", IProvider? provider = null) =>
        Renderer.Render(new RenderRequest
        {
            Template = template,
            Payload = payload,
            Provider = provider ?? new InMemoryProvider(new Dictionary<string, string>()),
            Format = format,
        });

    private static Dictionary<string, object?> Map(params (string Key, object? Value)[] entries) =>
        entries.ToDictionary(e => e.Key, e => e.Value);

    /// <summary>Runs the work on 8 threads at once and fails with the first failure any of them met.</summary>
    internal static void InParallel(Action<int> work)
    {
        var failures = new ConcurrentQueue<Exception>();
        using var start = new Barrier(8);
        var threads = Enumerable.Range(0, 8).Select(t => new Thread(() =>
        {
            start.SignalAndWait();
            try { work(t); }
            catch (Exception e) { failures.Enqueue(e); }
        })).ToList();
        threads.ForEach(t => t.Start());
        threads.ForEach(t => t.Join());
        Assert.Empty(failures);
    }

    [Fact]
    public void TheSharedCorpusRendersTheSameInAnyOrder()
    {
        var corpus = new RenderConformanceTests();
        foreach (var order in new[] { Corpus, Corpus.Reverse().ToArray(), Corpus })
            foreach (var name in order) corpus.RenderMatchesExpected(name);
    }

    [Fact]
    public void RendersFromSeveralThreadsMatchTheSharedCorpus()
    {
        var corpus = new RenderConformanceTests();
        InParallel(t =>
        {
            for (int i = 0; i < Corpus.Length * 5; i++) corpus.RenderMatchesExpected(Corpus[(i + t) % Corpus.Length]);
        });
    }

    [Fact]
    public void OneTemplateKeepsEachFormatsOwnEscaping()
    {
        var payload = Map(("v", "=<a> \"b\""));
        var expected = new Dictionary<string, string>
        {
            ["text"] = "=<a> \"b\"",
            ["markdown"] = "=<a> \"b\"",
            ["html"] = "=&lt;a&gt; &quot;b&quot;",
            ["xml"] = "=&lt;a&gt; &quot;b&quot;",
            ["json"] = "=<a> \\\"b\\\"",
            ["csv"] = "\"'=<a> \"\"b\"\"\"",
            ["spreadsheet"] = "'=&lt;a&gt; &quot;b&quot;",
        };
        var formats = expected.Keys.ToArray();
        InParallel(t =>
        {
            for (int i = 0; i < 200; i++)
            {
                string format = formats[(i + t) % formats.Length];
                Assert.Equal(expected[format], Render("{{v}}", payload, format));
            }
        });
        Assert.Throws<ArgumentException>(() => Render("{{v}}", payload, "no-such-format"));
        Assert.Equal(0, Renderer.ParsedTemplateCount("no-such-format"));
    }

    [Fact]
    public void ATemplateTakesItsPartialsFromItsOwnProvider()
    {
        // The same entry text and the same partial name, with a different text behind the name.
        IProvider With(string partial) =>
            new InMemoryProvider(new Dictionary<string, string> { ["p/one"] = partial });
        for (int round = 0; round < 3; round++)
        {
            Assert.Equal("[A v]", Render("[{{> p/one}}]", Map(("n", "v")), provider: With("A {{n}}")));
            Assert.Equal("[B]", Render("[{{> p/one}}]", Map(("n", "v")), provider: With("B")));
            Assert.Throws<RenderException>(() => Render("[{{> p/one}}]", Map(("n", "v"))));
        }
    }

    [Fact]
    public void PayloadsOfDifferentShapesDoNotAnswerForEachOther()
    {
        const string section = "{{#on}}{{name}};{{/on}}{{^on}}off{{/on}}";
        var cases = new (object? On, string Want)[]
        {
            (true, "outer;"), (false, "off"), (new List<object?>(), "off"),
            (Map(("name", "inner")), "inner;"), (Map(("other", 1)), "outer;"),
            (new List<object?> { Map(("name", "a")), Map(("name", "b")) }, "a;b;"),
        };
        for (int round = 0; round < 3; round++)
            foreach (var (on, want) in cases)
                Assert.Equal(want, Render(section, Map(("name", "outer"), ("on", on))));
    }

    [Fact]
    public void AMissingVariableRaisesOnEveryRenderAndLeavesTheNextPayloadAlone()
    {
        for (int round = 0; round < 3; round++)
        {
            var error = Assert.Throws<RenderException>(() => Render("{{a.b}}", Map(("other", 1))));
            Assert.Contains("ERR_VAR_NOT_ON_PAYLOAD", error.Message);
            Assert.Equal("v", Render("{{a.b}}", Map(("a", Map(("b", "v"))))));
            Assert.Throws<RenderException>(() => Render("{{#open}}", Map(("open", true))));
        }
    }

    [Fact]
    public void AnEngineHoldsABoundedNumberOfTemplates()
    {
        InParallel(t =>
        {
            for (int i = 0; i < BoundedCache<string, string>.Limit; i++)
            {
                Assert.Equal($"v{t}-{i}", Render("{{a}}" + $"{t}-{i}", Map(("a", "v")), "spreadsheet"));
                Assert.InRange(Renderer.ParsedTemplateCount("spreadsheet"), 0, BoundedCache<string, string>.Limit);
            }
        });
    }

    [Fact]
    public void ATemplateIsParsedOncePerTextDelimiterAndIndent()
    {
        var parser = new ParsedTemplates();
        var first = parser.Parse("{{a}} <%a%>");
        Assert.Same(first, parser.Parse("{{a}} <%a%>"));
        Assert.NotSame(first, parser.Parse("{{a}} <%a%>", new Stubble.Core.Classes.Tags("<%", "%>")));
        Assert.NotSame(first, parser.Parse("{{a}} <%a%>", lineIndent: 2));
        Assert.Equal(3, parser.Count);
    }
}
