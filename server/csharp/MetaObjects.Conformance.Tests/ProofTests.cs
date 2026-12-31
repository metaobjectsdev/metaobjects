using Xunit;

namespace MetaObjects.Conformance.Tests;

// Passes the folder in: setting MO_CI_PROOF_DIR here would redirect the lines of tests
// running at the same time.
public sealed class ProofTests
{
    [Fact]
    public void One_passing_case_leaves_exactly_one_line()
    {
        var dir = Directory.CreateTempSubdirectory("proof-").FullName;
        try
        {
            Proof.Write(dir, "render-conformance/loop");
            Assert.Equal("csharp\trender-conformance/loop\n",
                System.IO.File.ReadAllText(Path.Combine(dir, "csharp.tsv")));
        }
        finally { Directory.Delete(dir, recursive: true); }
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    public void Nothing_is_written_when_unset(string? dir)
    {
        Proof.Write(dir, "render-conformance/loop");
        Assert.False(System.IO.File.Exists("csharp.tsv"));
    }

    [Fact]
    public void A_path_on_disk_becomes_its_case_name() =>
        Assert.Equal("persistence-conformance/queries/a",
            Proof.NameOf("/r/fixtures/persistence-conformance/queries/a.yaml"));
}
