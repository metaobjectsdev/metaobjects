using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Extensions.DependencyInjection;
using MetaObjects.AspNetCore;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class TimersEndpointTests
{
    private static async Task<(WebApplication App, HttpClient Client)> StartAppAsync(
        string keyEnv, Func<string, string?> env, TimersQueryOptions opts, string prefix = "")
    {
        var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions());
        builder.WebHost.UseKestrelCore();
        builder.WebHost.ConfigureKestrel(o => o.Listen(IPAddress.Loopback, 0));
        builder.Services.AddRouting();
        var app = builder.Build();
        app.MapTimersRoute(keyEnv, prefix: prefix, options: opts, env: env);
        await app.StartAsync();
        var addr = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.First();
        return (app, new HttpClient { BaseAddress = new Uri(addr) });
    }

    private static async Task StopAppAsync(WebApplication app, HttpClient client)
    {
        client.Dispose();
        try { await app.StopAsync(); } catch { }
        try { await app.DisposeAsync(); } catch { }
    }

    [Fact]
    public async Task CSharp_endpoint_matches_every_shared_conformance_case()
    {
        var fixturePath = Path.Combine(CorpusPaths.RepoRoot(), "fixtures", "timers-endpoint-conformance", "cases.json");
        using var doc = JsonDocument.Parse(File.ReadAllText(fixturePath));
        var root = doc.RootElement;

        var startedAt = DateTimeOffset.Parse(root.GetProperty("startedAt").GetString()!).ToUnixTimeMilliseconds();
        var nowMs = DateTimeOffset.Parse(root.GetProperty("now").GetString()!).ToUnixTimeMilliseconds();
        var copyId = root.GetProperty("copyId").GetString()!;
        var keyEnv = root.GetProperty("keyEnv").GetString()!;
        var key = root.GetProperty("key").GetString()!;

        var reg = new TimerRegistry(clock: () => startedAt);
        foreach (var rec in root.GetProperty("recorded").EnumerateArray())
        {
            var at = DateTimeOffset.Parse(rec.GetProperty("at").GetString()!).ToUnixTimeMilliseconds();
            reg.RecordAt(
                rec.GetProperty("name").GetString()!,
                rec.GetProperty("kind").GetString()!,
                rec.GetProperty("durationMs").GetDouble(),
                rec.GetProperty("failed").GetBoolean(),
                at);
        }

        var known = root.GetProperty("known").EnumerateArray()
            .Select(k => new KnownTimer(k.GetProperty("name").GetString()!, k.GetProperty("kind").GetString()!))
            .ToList();
        var opts = new TimersQueryOptions(reg, known, copyId, () => nowMs);

        var (app, client) = await StartAppAsync(keyEnv, k => k == keyEnv ? key : null, opts);
        var (unsetApp, unsetClient) = await StartAppAsync(keyEnv, _ => null, opts);
        try
        {
            var unknownResp = await client.GetAsync("/no-such-route");
            var unknownBody = await unknownResp.Content.ReadAsStringAsync();

            var count = 0;
            foreach (var c in root.GetProperty("cases").EnumerateArray())
            {
                count++;
                var name = c.GetProperty("name").GetString()!;
                var query = c.GetProperty("query").GetString()!;
                var accept = c.GetProperty("accept").ValueKind == JsonValueKind.String ? c.GetProperty("accept").GetString() : null;
                var auth = c.GetProperty("authorization").ValueKind == JsonValueKind.String ? c.GetProperty("authorization").GetString() : null;
                var unset = c.TryGetProperty("unsetKey", out var u) && u.GetBoolean();
                var expect = c.GetProperty("expect");
                var expectedStatus = expect.GetProperty("status").GetInt32();

                var url = string.IsNullOrEmpty(query) ? "/timers" : $"/timers?{query}";
                using var req = new HttpRequestMessage(HttpMethod.Get, url);
                if (auth is not null) req.Headers.TryAddWithoutValidation("Authorization", auth);
                if (accept is not null) req.Headers.TryAddWithoutValidation("Accept", accept);

                var res = await (unset ? unsetClient : client).SendAsync(req);
                var body = await res.Content.ReadAsStringAsync();

                Assert.True((int)res.StatusCode == expectedStatus, $"{name}: expected {expectedStatus}, got {(int)res.StatusCode}: {body}");
                if (expectedStatus == 404)
                {
                    Assert.Equal(unknownBody, body);
                    Assert.Equal(unknownResp.Content.Headers.ContentType?.ToString(), res.Content.Headers.ContentType?.ToString());
                    Assert.False(res.Headers.Contains("Cache-Control"), $"{name}: 404 must not send Cache-Control");
                }
                if (expect.TryGetProperty("contentType", out var ct))
                {
                    Assert.Equal(ct.GetString(), res.Content.Headers.ContentType?.ToString());
                    Assert.Equal("no-store", res.Headers.CacheControl?.ToString());
                }
                if (expect.TryGetProperty("text", out var expectedText))
                {
                    Assert.Equal(expectedText.GetString(), body);
                }
                if (expect.TryGetProperty("json", out var expectedJson))
                {
                    using var actualDoc = JsonDocument.Parse(body);
                    AssertJsonRows(name, expectedJson, actualDoc.RootElement);
                }
                if (expect.TryGetProperty("envelope", out var expectedEnvelope))
                {
                    using var actualDoc = JsonDocument.Parse(body);
                    var actualObj = actualDoc.RootElement;
                    Assert.Equal(JsonValueKind.Object, actualObj.ValueKind);
                    Assert.Equal(3, actualObj.EnumerateObject().Count());
                    Assert.Equal(expectedEnvelope.GetProperty("startedAt").GetString(), actualObj.GetProperty("startedAt").GetString());
                    Assert.Equal(expectedEnvelope.GetProperty("copyId").GetString(), actualObj.GetProperty("copyId").GetString());
                    AssertJsonRows(name, expectedEnvelope.GetProperty("rows"), actualObj.GetProperty("rows"));
                }
                if (expect.TryGetProperty("error", out var expectedError))
                {
                    using var actualDoc = JsonDocument.Parse(body);
                    Assert.Equal(expectedError.GetProperty("error").GetString(), actualDoc.RootElement.GetProperty("error").GetString());
                    Assert.Equal(expectedError.GetProperty("field").GetString(), actualDoc.RootElement.GetProperty("field").GetString());
                    if (expectedError.TryGetProperty("expected", out var expVal))
                        Assert.Equal(expVal.GetString(), actualDoc.RootElement.GetProperty("expected").GetString());
                    else
                        Assert.False(actualDoc.RootElement.TryGetProperty("expected", out _));
                }
            }
            Assert.Equal(35, count);

            // Non-GET probes also return 404 (never 405 leaking existence).
            var postResp = await client.PostAsync("/timers", null);
            Assert.Equal(HttpStatusCode.NotFound, postResp.StatusCode);

            // Empty env value is treated the same as unset.
            Assert.False(TimersEndpoint.CreateGuard(keyEnv, _ => "").Enabled);
            // Guard string representation never leaks the secret.
            Assert.DoesNotContain(key, TimersEndpoint.CreateGuard(keyEnv, _ => key).ToString(), StringComparison.Ordinal);
            foreach (var c in root.GetProperty("cases").EnumerateArray())
                Proof.Case($"timers-endpoint-conformance/cases#{c.GetProperty("name").GetString()}");
        }
        finally
        {
            await StopAppAsync(app, client);
            await StopAppAsync(unsetApp, unsetClient);
        }
    }

    [Theory]
    [InlineData("slowerThanMs=5%0A")]
    [InlineData("minCalls=5%0A")]
    [InlineData("top=5%0A")]
    [InlineData("changedSince=13:57%0A")]
    [InlineData("changedSince=2026-12-27T13:55:00Z%0A")]
    [InlineData("changedSince=1%D9%A3:57")]
    [InlineData("changedSince=202%D9%A6-12-27")]
    public void Query_values_outside_the_exact_ascii_grammar_are_refused(string query)
    {
        Assert.Equal("invalid_filter_value", TimersEndpoint.ParseQuery(query, 0).Error?.Error);
    }

    [Fact]
    public void Bearer_header_with_a_trailing_newline_is_refused()
    {
        var guard = TimersEndpoint.CreateGuard("TIMERS_KEY", _ => "secret-123");
        Assert.False(guard.VerifyHeader("Bearer secret-123\n"));
    }

    [Theory]
    [InlineData("/", "/timers")]
    [InlineData("/api/", "/api/timers")]
    public async Task Prefix_with_a_trailing_slash_mounts_one_slash(string prefix, string path)
    {
        var (app, client) = await StartAppAsync("TIMERS_KEY", _ => "secret-123", new TimersQueryOptions(new TimerRegistry()), prefix);
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, path);
            req.Headers.TryAddWithoutValidation("Authorization", "Bearer secret-123");
            Assert.Equal(HttpStatusCode.OK, (await client.SendAsync(req)).StatusCode);
        }
        finally
        {
            await StopAppAsync(app, client);
        }
    }

    [Fact]
    public async Task Endpoint_supports_prefix_and_never_resets_counters_across_reads()
    {
        var reg = new TimerRegistry();
        reg.Record("acme::orders::Order", "create", 42.0, false);
        var opts = new TimersQueryOptions(reg, CopyId: "abcd");
        var (app, client) = await StartAppAsync("TIMERS_KEY", _ => "secret-123", opts, prefix: "/api");
        try
        {
            using var req1 = new HttpRequestMessage(HttpMethod.Get, "/api/timers");
            req1.Headers.TryAddWithoutValidation("Authorization", "Bearer secret-123");
            req1.Headers.TryAddWithoutValidation("Accept", "application/json");
            var body1 = await (await client.SendAsync(req1)).Content.ReadAsStringAsync();

            using var req2 = new HttpRequestMessage(HttpMethod.Get, "/api/timers");
            req2.Headers.TryAddWithoutValidation("Authorization", "Bearer secret-123");
            req2.Headers.TryAddWithoutValidation("Accept", "application/json");
            var body2 = await (await client.SendAsync(req2)).Content.ReadAsStringAsync();

            Assert.Equal(body1, body2);
            Assert.Contains("acme::orders::Order", body1);
        }
        finally
        {
            await StopAppAsync(app, client);
        }
    }

    private static void AssertJsonRows(string name, JsonElement expectedArr, JsonElement actualArr)
    {
        Assert.Equal(expectedArr.GetArrayLength(), actualArr.GetArrayLength());
        for (var i = 0; i < expectedArr.GetArrayLength(); i++)
        {
            var a = actualArr[i];
            var e = expectedArr[i];
            Assert.Equal(e.GetProperty("name").GetString(), a.GetProperty("name").GetString());
            Assert.Equal(e.GetProperty("kind").GetString(), a.GetProperty("kind").GetString());
            Assert.Equal(e.GetProperty("calls").GetInt64(), a.GetProperty("calls").GetInt64());
            Assert.Equal(e.GetProperty("failed").GetInt64(), a.GetProperty("failed").GetInt64());
            Assert.Equal(e.GetProperty("totalMs").GetDouble(), a.GetProperty("totalMs").GetDouble());
            Assert.Equal(e.GetProperty("maxMs").GetDouble(), a.GetProperty("maxMs").GetDouble());
            var expP50 = e.GetProperty("p50Ms").GetDouble();
            var expP95 = e.GetProperty("p95Ms").GetDouble();
            Assert.True(Math.Abs(a.GetProperty("p50Ms").GetDouble() - expP50) / Math.Max(1.0, expP50) < 0.09, $"{name}[{i}].p50Ms");
            Assert.True(Math.Abs(a.GetProperty("p95Ms").GetDouble() - expP95) / Math.Max(1.0, expP95) < 0.09, $"{name}[{i}].p95Ms");
        }
    }

    [Fact]
    public void Envelope_formats_startedAt_to_the_second_and_negotiates_ties()
    {
        var startMs = DateTimeOffset.Parse("2026-12-27T12:04:37.987Z").ToUnixTimeMilliseconds();
        var reg = new TimerRegistry(clock: () => startMs);
        var q = TimersEndpoint.ParseQuery("", startMs).Question!;
        var res = TimersEndpoint.Query(q, new TimersQueryOptions(reg, CopyId: "7c1e"));
        using var doc = JsonDocument.Parse(TimersEndpoint.FormatEnvelope(res));
        Assert.Equal("2026-12-27T12:04:37Z", doc.RootElement.GetProperty("startedAt").GetString());
        Assert.Equal("7c1e", doc.RootElement.GetProperty("copyId").GetString());
        Assert.Equal(0, doc.RootElement.GetProperty("rows").GetArrayLength());

        Assert.Equal(TimersResponseFormat.Envelope, TimersEndpoint.NegotiateFormat("application/vnd.metaobjects.timers+json, application/json"));
        Assert.Equal(TimersResponseFormat.Envelope, TimersEndpoint.NegotiateFormat("application/vnd.metaobjects.timers+json, text/plain"));
        Assert.Equal(TimersResponseFormat.Json, TimersEndpoint.NegotiateFormat("application/vnd.metaobjects.timers+json;q=0, application/json;q=0.5"));
    }
}
