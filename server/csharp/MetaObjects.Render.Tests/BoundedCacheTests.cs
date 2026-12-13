using Xunit;

namespace MetaObjects.Render.Tests;

public class BoundedCacheTests
{
    private const int Limit = BoundedCache<string, object>.Limit;

    [Fact]
    public void AKeyIsWorkedOutOnce()
    {
        var cache = new BoundedCache<string, object>();
        int computed = 0;
        object Compute(string _) { computed++; return new object(); }
        object first = cache.Get("a", Compute);
        Assert.Same(first, cache.Get("a", Compute));
        Assert.NotSame(first, cache.Get("A", Compute));
        Assert.Equal(2, computed);
    }

    [Fact]
    public void AComputeThatThrowsIsNotKept()
    {
        var cache = new BoundedCache<string, string>();
        Assert.Throws<FormatException>(() => cache.Get("a", _ => throw new FormatException()));
        Assert.Equal(0, cache.Count);
        Assert.Equal("ok", cache.Get("a", _ => "ok"));
    }

    [Fact]
    public void ItNeverHoldsMoreThanItsLimit()
    {
        for (int round = 0; round < 20; round++)
        {
            var cache = new BoundedCache<string, object>();
            RendererReuseTests.InParallel(t =>
            {
                for (int i = 0; i < Limit; i++)
                {
                    string key = $"{t}-{i}";
                    Assert.Equal(key, cache.Get(key, k => k));
                    Assert.InRange(cache.Count, 0, Limit);
                }
            });
            Assert.InRange(cache.Count, 1, Limit);
        }
    }

    [Fact]
    public void ThreadsThatAskAtOnceGetTheSameValue()
    {
        var small = new BoundedCache<string, object>();
        var same = new object[8];
        RendererReuseTests.InParallel(t => same[t] = small.Get("shared", _ => new object()));
        Assert.All(same, s => Assert.Same(same[0], s));
    }
}
