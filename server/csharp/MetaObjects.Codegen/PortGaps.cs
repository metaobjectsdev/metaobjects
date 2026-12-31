using System.Text.Json;
using System.Text.Json.Serialization;

namespace MetaObjects.Codegen;

/// <summary>What <c>dotnet meta</c> says to a user who asks for a feature that C# does not have (ADR-0078).
/// Every text is in the embedded <c>port-gaps.json</c>, which is written from the capability list.</summary>
public static class PortGaps
{
    internal sealed record Texts(
        [property: JsonPropertyName("generators")] IReadOnlyDictionary<string, string> Generators,
        [property: JsonPropertyName("commands")] IReadOnlyDictionary<string, string> Commands,
        [property: JsonPropertyName("settings")] IReadOnlyDictionary<string, string> Settings,
        [property: JsonPropertyName("stops")] IReadOnlyDictionary<string, string> Stops,
        [property: JsonPropertyName("words")] IReadOnlyList<JsonElement> Words);

    private static readonly Lazy<Texts> Loaded = new(Read);

    internal static Texts All => Loaded.Value;

    /// <summary>The message about a generator only another language ships, else <c>null</c>.</summary>
    public static string? Generator(string name) => All.Generators.GetValueOrDefault(name);

    /// <summary>The message about a command only another language's tool has, else <c>null</c>.</summary>
    public static string? Command(string name) => All.Commands.GetValueOrDefault(name);

    /// <summary>The first message about one of <paramref name="names"/>, else <paramref name="otherwise"/>.</summary>
    public static string GeneratorOr(IEnumerable<string> names, string otherwise) =>
        names.Select(Generator).FirstOrDefault(m => m is not null) ?? otherwise;

    /// <summary>The error for a setting under which <paramref name="generators"/> must not run.</summary>
    internal static string Stop(string setting, IEnumerable<string> generators) =>
        $"{All.Stops[setting]} Stopped: {string.Join(", ", generators)}.";

    /// <summary>One warning for each setting of the project that asks for something C# does not do.</summary>
    internal static IEnumerable<string> SettingWarnings(string projectRoot)
    {
        var path = Path.Combine(projectRoot, ".metaobjects", "config.json");
        if (!File.Exists(path)) return [];
        using var config = JsonDocument.Parse(File.ReadAllText(path));
        return All.Settings.Where(s => IsSet(config.RootElement, s.Key.Split('.'))).Select(s => s.Value).ToList();
    }

    private static bool IsSet(JsonElement at, string[] keys)
    {
        foreach (var key in keys)
        {
            if (at.ValueKind != JsonValueKind.Object || !at.TryGetProperty(key, out at)) return false;
        }
        return at.ValueKind switch
        {
            JsonValueKind.Null or JsonValueKind.False => false,
            JsonValueKind.String => at.GetString() is not ("" or "off"),
            JsonValueKind.Array => at.GetArrayLength() > 0,
            JsonValueKind.Object => at.EnumerateObject().Any(),
            _ => true,
        };
    }

    private static Texts Read()
    {
        using var stream = typeof(PortGaps).Assembly.GetManifestResourceStream("MetaObjects.Codegen.port-gaps.json")
            ?? throw new InvalidOperationException("MetaObjects.Codegen was built without port-gaps.json");
        return JsonSerializer.Deserialize<Texts>(stream)!;
    }
}
