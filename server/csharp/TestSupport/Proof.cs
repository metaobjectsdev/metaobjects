// The proof line a shared test case leaves when it passed. Call it after the case's last
// assertion, and never for a case that was skipped or is on a list of known failures.
// Linked into each test project; not shipped.
using System.Text;

internal static class Proof
{
    private const string DirVariable = "MO_CI_PROOF_DIR"; // unset: nothing is written
    private const string Language = "csharp";
    private const string Fixtures = "/fixtures/";

    /// <param name="sharedCase">its path under <c>fixtures/</c> without the extension</param>
    public static void Case(string sharedCase) =>
        Write(Environment.GetEnvironmentVariable(DirVariable), sharedCase);

    /// <summary>The same for a case known by its file or folder on disk.</summary>
    public static void File(string path) => Case(NameOf(path));

    /// <summary>For one case several tests assert together: each calls the result last.</summary>
    public static Action Together(string sharedCase, int tests)
    {
        var passed = 0;
        return () =>
        {
            if (Interlocked.Increment(ref passed) == tests) Case(sharedCase);
        };
    }

    internal static string NameOf(string path)
    {
        var full = Path.GetFullPath(path).Replace('\\', '/').TrimEnd('/');
        var name = full[(full.LastIndexOf(Fixtures, StringComparison.Ordinal) + Fixtures.Length)..];
        return Path.GetExtension(name) is ".json" or ".yaml" or ".yml"
            ? name[..name.LastIndexOf('.')]
            : name;
    }

    internal static void Write(string? dir, string sharedCase)
    {
        if (string.IsNullOrEmpty(dir)) return;
        Directory.CreateDirectory(dir);
        var line = Encoding.UTF8.GetBytes($"{Language}\t{sharedCase}\n");
        // .NET does not open with O_APPEND, so a named mutex keeps side-by-side writers apart.
        using var gate = new Mutex(false, "metaobjects-proof-" + Language);
        try { gate.WaitOne(); }
        catch (AbandonedMutexException) { /* the holder died; the mutex is ours now */ }
        try
        {
            using var stream = new FileStream(
                Path.Combine(dir, Language + ".tsv"), FileMode.Append, FileAccess.Write, FileShare.ReadWrite);
            stream.Write(line);
        }
        finally { gate.ReleaseMutex(); }
    }
}
