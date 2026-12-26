// JUnit XML test-results reader for `dotnet meta verify --requirement-results`.
//
// Reads one or more JUnit XML files (root <testsuites> or <testsuite>) and produces a map from
// exact <testcase name="..."> string to TestOutcome (Passed | Failed | Skipped). Missing files,
// unreadable files, malformed XML, DTDs and non-JUnit root elements throw
// RequirementResultsException naming the offending file.

using System.Xml;
using System.Xml.Linq;

namespace MetaObjects.Core.Requirement;

public enum TestOutcome
{
    Passed,
    Failed,
    Skipped,
}

public sealed class RequirementResultsException : Exception
{
    public string File { get; }

    public RequirementResultsException(string file, string detail, Exception? inner = null)
        : base($"requirement results file '{file}' {detail}", inner)
    {
        File = file;
    }
}

public static class RequirementResults
{
    /// <summary>Combine two outcomes for the same test name: Failed beats Passed beats Skipped.</summary>
    public static TestOutcome Merge(TestOutcome? existing, TestOutcome incoming)
    {
        if (existing is null) return incoming;
        if (existing == TestOutcome.Failed || incoming == TestOutcome.Failed) return TestOutcome.Failed;
        if (existing == TestOutcome.Passed || incoming == TestOutcome.Passed) return TestOutcome.Passed;
        return TestOutcome.Skipped;
    }

    /// <summary>Parse one JUnit XML document into testcaseName -> TestOutcome.</summary>
    public static Dictionary<string, TestOutcome> ParseJUnitXml(string xml, string file)
    {
        if (string.IsNullOrWhiteSpace(xml))
            throw new RequirementResultsException(file, "is not valid JUnit XML: document is empty");

        var content = xml.Length > 0 && xml[0] == '\uFEFF' ? xml[1..] : xml;
        XDocument doc;
        try
        {
            var settings = new XmlReaderSettings
            {
                DtdProcessing = DtdProcessing.Prohibit,
                XmlResolver = null,
            };
            using var sr = new StringReader(content);
            using var reader = XmlReader.Create(sr, settings);
            doc = XDocument.Load(reader, LoadOptions.None);
        }
        catch (Exception ex) when (ex is XmlException or InvalidOperationException)
        {
            throw new RequirementResultsException(file, $"is not valid JUnit XML: {ex.Message}", ex);
        }

        var root = doc.Root;
        if (root is null)
            throw new RequirementResultsException(file, "is not valid JUnit XML: document is empty");

        var rootName = root.Name.LocalName;
        if (rootName is not ("testsuites" or "testsuite"))
            throw new RequirementResultsException(
                file,
                $"is not valid JUnit XML: root element must be <testsuites> or <testsuite>, got <{rootName}>");

        var results = new Dictionary<string, TestOutcome>(StringComparer.Ordinal);
        foreach (var tc in root.DescendantsAndSelf().Where(e => e.Name.LocalName == "testcase"))
        {
            var name = (string?)tc.Attribute("name");
            if (string.IsNullOrEmpty(name)) continue;

            var hasFailure = false;
            var hasSkipped = false;
            foreach (var child in tc.Elements())
            {
                var ctag = child.Name.LocalName;
                if (ctag is "failure" or "error") hasFailure = true;
                else if (ctag == "skipped") hasSkipped = true;
            }
            var outcome = hasFailure
                ? TestOutcome.Failed
                : (hasSkipped ? TestOutcome.Skipped : TestOutcome.Passed);
            results[name] = results.TryGetValue(name, out var prev) ? Merge(prev, outcome) : outcome;
        }
        return results;
    }

    /// <summary>Read and merge one or more JUnit XML files.</summary>
    public static Dictionary<string, TestOutcome> ReadJUnitResults(IEnumerable<string> files, string? cwd = null)
    {
        var merged = new Dictionary<string, TestOutcome>(StringComparer.Ordinal);
        foreach (var file in files)
        {
            var resolved = cwd is not null && !Path.IsPathRooted(file)
                ? Path.GetFullPath(Path.Combine(cwd, file))
                : file;
            string xml;
            try
            {
                xml = File.ReadAllText(resolved);
            }
            catch (FileNotFoundException ex)
            {
                throw new RequirementResultsException(file, "does not exist", ex);
            }
            catch (DirectoryNotFoundException ex)
            {
                throw new RequirementResultsException(file, "does not exist", ex);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                throw new RequirementResultsException(file, $"could not be read ({ex.Message})", ex);
            }
            foreach (var (name, outcome) in ParseJUnitXml(xml, file))
            {
                merged[name] = merged.TryGetValue(name, out var prev) ? Merge(prev, outcome) : outcome;
            }
        }
        return merged;
    }
}
