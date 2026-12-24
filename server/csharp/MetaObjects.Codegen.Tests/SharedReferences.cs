using System.Collections.Concurrent;
using Microsoft.CodeAnalysis;

namespace MetaObjects.Codegen.Tests;

/// <summary>
/// The one place in this test project that opens an assembly file to compile generated code against. A
/// <see cref="MetadataReference"/> keeps its whole file image, and the symbols read from it, in
/// memory, so opening the trusted platform assemblies again for each compile cost gigabytes per run.
/// Only the references are shared: each caller still decides which assemblies are in its set, because
/// some tests prove that generated code compiles WITHOUT a certain package.
/// </summary>
internal static class SharedReferences
{
    private static readonly ConcurrentDictionary<string, MetadataReference> ByPath = new(StringComparer.Ordinal);

    /// <summary>The reference for one assembly file, opened on first use.</summary>
    internal static MetadataReference FromFile(string path) =>
        ByPath.GetOrAdd(path, static p => MetadataReference.CreateFromFile(p));

    /// <summary>Every assembly the test host itself runs on. A new list each call, so a caller may add to it.</summary>
    internal static List<MetadataReference> TrustedPlatform() =>
        ((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!)
            .Split(Path.PathSeparator).Where(p => p.Length > 0)
            .Select(FromFile).ToList();
}
