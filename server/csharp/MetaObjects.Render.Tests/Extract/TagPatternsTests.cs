using System.Globalization;
using MetaObjects.Render.Extract;
using Xunit;

namespace MetaObjects.Render.Tests.Extract;

/// <summary>
/// Replies share the patterns that find their tags. These tests hold the shared patterns to what a
/// pattern built for one call finds.
/// </summary>
public class TagPatternsTests
{
    [Fact]
    public void APatternIsBuiltOncePerNameAndCaseRule()
    {
        Assert.Same(TagPatterns.For(false).Close("reused"), TagPatterns.For(false).Close("reused"));
        Assert.NotSame(TagPatterns.For(false).Close("reused"), TagPatterns.For(true).Close("reused"));
        for (int round = 0; round < 2; round++)
        {
            Assert.Null(Locate.Xml("<Reply>a</Reply>", "reply", caseInsensitive: false));
            Assert.Equal("<Reply>a</Reply>", Locate.Xml("<Reply>a</Reply>", "reply", caseInsensitive: true));
        }
    }

    [Fact]
    public void NamesFromAReplyCannotGrowTheCaches()
    {
        for (int i = 0; i < BoundedCache<string, string>.Limit * 3; i++)
        {
            string name = "name" + i;
            Assert.Equal($"<{name}>v</{name}>", Locate.Xml($"x <{name}>v</{name}> y", name, caseInsensitive: false));
            Assert.InRange(TagPatterns.For(false).Held, 0, BoundedCache<string, string>.Limit);
        }
    }

    [Fact]
    public void ACallersCultureDoesNotReachACallerInAnother()
    {
        // In Turkish the capital of "i" is not "I", so there <TITLE> does not close <title>.
        var before = CultureInfo.CurrentCulture;
        try
        {
            foreach (var (culture, found) in new[] { ("tr-TR", false), ("en-US", true), ("tr-TR", false), ("", true) })
            {
                CultureInfo.CurrentCulture = new CultureInfo(culture);
                Assert.Equal(found, Locate.Xml("<TITLE>a</TITLE>", "title", caseInsensitive: true) is not null);
            }
        }
        finally { CultureInfo.CurrentCulture = before; }
    }

    [Fact]
    public void TheSharedCorpusReadsTheSameInAnyOrderAndFromSeveralThreads()
    {
        var corpus = new ExtractConformanceTests();
        string[] names = ExtractConformanceTests.Cases().Select(c => (string)c[0]).ToArray();
        foreach (string name in names.Reverse()) corpus.ClassificationAndCanonicalValueMatch(name);
        RendererReuseTests.InParallel(t =>
        {
            for (int i = 0; i < names.Length * 3; i++)
                corpus.ClassificationAndCanonicalValueMatch(names[(i + t) % names.Length]);
        });
    }
}
