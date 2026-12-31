using MetaObjects;
using MetaObjects.Loader;
using Xunit;

namespace MetaObjects.Conformance.Tests;

public class LoaderTests
{
    private static string Corpus
    {
        get
        {
            string root = System.AppContext.BaseDirectory;
            while (!System.IO.Directory.Exists(System.IO.Path.Combine(root, "fixtures", "conformance")))
            {
                var parent = System.IO.Directory.GetParent(root)?.FullName;
                if (parent is null || parent == root)
                    throw new System.InvalidOperationException("fixtures/conformance not found");
                root = parent;
            }
            return System.IO.Path.Combine(root, "fixtures", "conformance");
        }
    }

    [Fact]
    public void Core_loader_consumes_MetaDataSource_units()
    {
        // The base pipeline takes sources directly — no filesystem knowledge.
        const string json = "{\"metadata.root\":{\"children\":[{\"object.entity\":{\"name\":\"W\"}}]}}";
        var src = new InMemoryStringSource(json, id: "inline.json");
        var result = new MetaDataLoader().Load([src]);
        Assert.Empty(result.Errors);
        Assert.NotNull(result.Root.OwnChildByName("W"));
    }

    [Fact]
    public void FromDirectory_discovers_and_merges_a_directory()
    {
        var result = MetaDataLoader.FromDirectory(
            System.IO.Path.Combine(Corpus, "loader-basic-single-entity", "input"));
        Assert.Empty(result.Errors);
        Assert.NotNull(result.Root);
    }

    [Fact]
    public void FromDirectory_read_failure_collects_error_on_synthetic_root()
    {
        var result = MetaDataLoader.FromDirectory("/nonexistent/path/that/does/not/exist");
        Assert.NotEmpty(result.Errors);
        Assert.NotNull(result.Root);
        Assert.Equal("error", result.State);
    }

    [Fact]
    public void Root_wrapper_must_be_metadata_in_single_and_multi_file_loads()
    {
        // Valid bare metadata and metadata.root in JSON and YAML continue to load.
        foreach (var (id, fmt, body) in new[]
        {
            ("meta.bare.json", MetaDataFormat.Json, "{\"metadata\":{\"package\":\"acme\",\"children\":[]}}"),
            ("meta.root.json", MetaDataFormat.Json, "{\"metadata.root\":{\"package\":\"acme\",\"children\":[]}}"),
            ("meta.bare.yaml", MetaDataFormat.Yaml, "metadata:\n  package: acme\n  children: []\n"),
            ("meta.root.yaml", MetaDataFormat.Yaml, "metadata.root:\n  package: acme\n  children: []\n"),
        })
        {
            var ok = new MetaDataLoader().Load([new InMemoryStringSource(body, id, fmt)]);
            Assert.Empty(ok.Errors);
        }

        // Unknown subtype of metadata stays ERR_UNKNOWN_SUBTYPE.
        var badSub = new MetaDataLoader().Load([
            new InMemoryStringSource("{\"metadata.bogus\":{}}", "meta.bad.json", MetaDataFormat.Json),
        ]);
        var subErr = Assert.Single(badSub.Errors);
        Assert.Equal(ErrorCode.ERR_UNKNOWN_SUBTYPE, subErr.Code);

        // Multi-file: file 1 valid, file 2 missing metadata: wrapper.
        var multi = new MetaDataLoader().Load([
            new InMemoryStringSource(
                "{\"metadata.root\":{\"package\":\"acme\",\"children\":[{\"object.entity\":{\"name\":\"Order\",\"children\":[{\"field.long\":{\"name\":\"id\"}},{\"identity.primary\":{\"name\":\"id\",\"@fields\":[\"id\"]}}]}}]}}",
                "meta.order.json", MetaDataFormat.Json),
            new InMemoryStringSource(
                "object.entity:\n  name: Customer\n  children:\n    - field.long:\n        name: id\n",
                "meta.customer.yaml", MetaDataFormat.Yaml),
        ]);
        var err = Assert.Single(multi.Errors);
        Assert.Equal(ErrorCode.ERR_ROOT_NOT_METADATA, err.Code);
        Assert.Contains("meta.customer.yaml", err.Message);
        Assert.Contains("object.entity", err.Message);
        Assert.Contains("metadata:", err.Message);
        Assert.Single(multi.Root.Objects());
        Assert.Equal("Order", multi.Root.Objects()[0].Name);
    }
}
