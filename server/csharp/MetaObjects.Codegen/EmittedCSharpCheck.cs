// EmittedCSharpCheck — a syntax check of every emitted .cs file, before anything is written.
//
// `gen` exiting 0 on C# that does not parse leaves the adopter's build as the first thing to
// disagree. Syntax only (CSharpSyntaxTree.ParseText): no compilation and no semantic model, so the
// check costs a parse per file and needs no references. Mirrors the TypeScript and Python
// ports' emitted-code parse checks.

#nullable enable
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;

namespace MetaObjects.Codegen;

internal static class EmittedCSharpCheck
{
    internal const string Code = "ERR_GEN_SYNTAX";

    // Preview, so a file using newer syntax than the tool's own LangVersion is not refused for it.
    private static readonly CSharpParseOptions Options = new(LanguageVersion.Preview);

    /// <summary>Throws <see cref="InvalidOperationException"/> naming every <c>.cs</c> file that does not
    /// parse (path as reported, generator, first error's line:col and message). Other files are not checked.</summary>
    internal static void Assert(IEnumerable<(string Generator, string Path, string Content)> files)
    {
        var broken = new List<string>();
        foreach (var (generator, path, content) in files)
        {
            if (!path.EndsWith(".cs", StringComparison.OrdinalIgnoreCase)) continue;
            var tree = CSharpSyntaxTree.ParseText(content, Options);
            var first = tree.GetDiagnostics().FirstOrDefault(d => d.Severity == DiagnosticSeverity.Error);
            if (first is null) continue;
            var at = first.Location.GetLineSpan().StartLinePosition;
            broken.Add($"{path} (generator \"{generator}\") line {at.Line + 1}:{at.Character + 1}: {first.GetMessage(System.Globalization.CultureInfo.InvariantCulture)}");
        }
        if (broken.Count == 0) return;
        throw new InvalidOperationException(
            $"{Code}: generated C# does not parse, so none of these files were written: {string.Join("; ", broken)}. " +
            "A generator emitted text that is not valid C#; fix the generator (or the owned copy of it) so it writes valid code.");
    }
}
