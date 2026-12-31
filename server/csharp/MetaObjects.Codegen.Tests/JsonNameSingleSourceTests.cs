// JsonNameSingleSourceTests — structural guard (ADR-0079):
// only MetaField.cs (core accessor) and ValidationPasses.cs (own-attr blank check)
// may read FIELD_ATTR_JSON_NAME / "jsonName" across the C# packages.
// Constant/schema definitions in FieldConstants.cs and FieldSchema.cs are the only other sites.

using System.Text.RegularExpressions;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class JsonNameSingleSourceTests
{
    private static readonly string CSharpRoot = Path.Combine(CorpusPaths.RepoRoot(), "server", "csharp");

    private static readonly string[] ScannedProjects =
    [
        "MetaObjects",
        "MetaObjects.Codegen",
        "MetaObjects.AspNetCore",
        "MetaObjects.Render",
    ];

    private static readonly HashSet<string> AllowedFiles = new(StringComparer.OrdinalIgnoreCase)
    {
        "MetaObjects/Meta/MetaField.cs",
        "MetaObjects/Loader/ValidationPasses.cs",
        "MetaObjects/Core/Field/FieldConstants.cs",
        "MetaObjects/Core/Field/FieldSchema.cs",
    };

    private static readonly Regex JsonNameAttrPattern = new(
        @"\bFIELD_ATTR_JSON_NAME\b|""jsonName""",
        RegexOptions.Compiled);

    private static readonly Regex ValidationPassesAttrReadPattern = new(
        @"\.\s*Attr\s*\(\s*FIELD_ATTR_JSON_NAME\s*\)",
        RegexOptions.Compiled);

    [Fact]
    public void Only_MetaField_and_ValidationPasses_own_check_read_jsonName_attribute()
    {
        var violations = new List<string>();

        foreach (var project in ScannedProjects)
        {
            var projectDir = Path.Combine(CSharpRoot, project);
            Assert.True(Directory.Exists(projectDir), $"Expected directory not found: {projectDir}");

            foreach (var file in Directory.EnumerateFiles(projectDir, "*.cs", SearchOption.AllDirectories))
            {
                var rel = Path.GetRelativePath(CSharpRoot, file).Replace('\\', '/');
                if (rel.Contains("/bin/", StringComparison.OrdinalIgnoreCase)
                    || rel.Contains("/obj/", StringComparison.OrdinalIgnoreCase))
                    continue;

                var lines = File.ReadAllLines(file);
                for (var i = 0; i < lines.Length; i++)
                {
                    var line = lines[i];
                    var trimmed = line.TrimStart();
                    if (trimmed.StartsWith("//", StringComparison.Ordinal)) continue;

                    if (rel.Equals("MetaObjects/Loader/ValidationPasses.cs", StringComparison.OrdinalIgnoreCase))
                    {
                        if (ValidationPassesAttrReadPattern.IsMatch(line))
                            violations.Add($"{rel}:{i + 1}: must use MetaField.EffectiveJsonName instead of Attr(FIELD_ATTR_JSON_NAME): {trimmed}");
                        continue;
                    }

                    if (AllowedFiles.Contains(rel)) continue;

                    if (JsonNameAttrPattern.IsMatch(line))
                        violations.Add($"{rel}:{i + 1}: raw jsonName attr reference outside MetaField.EffectiveJsonName: {trimmed}");
                }
            }
        }

        Assert.True(violations.Count == 0,
            "Only MetaField.cs (and ValidationPasses.cs own-attr blank check) may reference FIELD_ATTR_JSON_NAME / \"jsonName\":\n"
            + string.Join('\n', violations));
    }
}
