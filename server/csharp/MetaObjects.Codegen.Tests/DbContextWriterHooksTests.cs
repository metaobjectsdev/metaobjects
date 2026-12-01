// DbContextWriterHooksTests — the CsWriter overloads of DbContextGenerator's text hooks.
//
// Every text hook (OwnedTypeConfig, FieldTypeConfig, DbColumnTypeConfig, DefaultValueConfig,
// ReferenceConfig, TphSubtypeFieldConfig, EntityConfigTrailer, EmitCheckConfig, DbSetLine,
// ContextMemberLines, ContextPreambleLines, ContextTrailerLines) has an overload that takes the
// writer, so an override writes a nested block with Braced instead of building text with embedded
// newlines. Three properties:
//
//   * an override that calls base writes exactly what the text hook would (byte-identical);
//   * a block written through the writer lands at its place, indented by the writer;
//   * what one writer overload writes is ONE model entry, never split across ConfigureModelNN,
//     while a generator that overrides no writer overload keeps its entries (and splits) as before.

using MetaObjects.Codegen.Generators;
using MetaObjects.Codegen.Writer;
using MetaObjects.Loader;
using MetaObjects.Meta;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class DbContextWriterHooksTests
{
    private const string Model = """
    { "metadata.root": { "package": "acme", "children": [
      { "object.value": { "name": "Address", "children": [
        { "field.string": { "name": "street", "@required": true, "@maxLength": 120 } },
        { "field.enum":   { "name": "kind",   "@values": ["HOME", "WORK"] } }
      ]}},
      { "object.entity": { "name": "Auth", "@discriminator": "type", "children": [
        { "source.rdb": { "@table": "auths" } },
        { "field.long":   { "name": "id" } },
        { "field.enum":   { "name": "type", "@values": ["Bridge", "Plain"] } },
        { "field.string": { "name": "note", "@maxLength": 80 } },
        { "field.string": { "name": "uid", "@dbColumnType": "uuid" } },
        { "field.boolean": { "name": "active", "@default": true } },
        { "field.decimal": { "name": "amount", "@precision": 10, "@scale": 2 } },
        { "field.enum":   { "name": "statuses", "isArray": true, "@values": ["DRAFT", "LIVE"] } },
        { "field.object": { "name": "home", "@objectRef": "Address", "@storage": "flattened" } },
        { "field.object": { "name": "config", "@objectRef": "Address", "@storage": "jsonb" } },
        { "field.long":   { "name": "parentId" } },
        { "identity.primary": { "@fields": "id" } },
        { "identity.reference": { "name": "refParent", "@fields": "parentId", "@references": "Auth" } }
      ]}},
      { "object.entity": { "name": "BridgeAuth", "extends": "Auth", "@discriminatorValue": "Bridge", "children": [
        { "field.int":  { "name": "quantity", "@required": true, "@default": 3 } }
      ]}}
    ]}}
    """;

    private static MetaRoot Load()
    {
        var r = new MetaDataLoader().Load([new InMemoryStringSource(Model, id: "writer-hooks.json")]);
        Assert.Empty(r.Errors);
        return r.Root;
    }

    private static GenContext Ctx(MetaRoot root) => new()
    {
        Entities = root.Objects(), Root = root,
        Config = new GenConfig { OutDir = "/tmp", Namespace = "Acme.Generated", Dialect = "postgres" },
    };

    private static string Db(DbContextGenerator g, MetaRoot root) =>
        g.Generate(Ctx(root)).Single(f => f.Path == "AppDbContext.g.cs").Content;

    // Every writer overload overridden, each calling base.
    private sealed class BaseCallingDb : DbContextGenerator
    {
        public BaseCallingDb(int chunk = 200) { ModelConfigChunkSize = chunk; }
        protected override void OwnedTypeConfig(CsWriter w, string owner, MetaObject entity, MetaField field, GenContext ctx) => base.OwnedTypeConfig(w, owner, entity, field, ctx);
        protected override void FieldTypeConfig(CsWriter w, string owner, MetaObject entity, MetaField f, GenContext ctx) => base.FieldTypeConfig(w, owner, entity, f, ctx);
        protected override void DbColumnTypeConfig(CsWriter w, string owner, MetaField f) => base.DbColumnTypeConfig(w, owner, f);
        protected override void DefaultValueConfig(CsWriter w, MetaObject entity, MetaField f, GenContext ctx) => base.DefaultValueConfig(w, entity, f, ctx);
        protected override void ReferenceConfig(CsWriter w, MetaObject entity, MetaReferenceIdentity reference, GenContext ctx) => base.ReferenceConfig(w, entity, reference, ctx);
        protected override void TphSubtypeFieldConfig(CsWriter w, MetaObject root, MetaObject subtype, GenContext ctx) => base.TphSubtypeFieldConfig(w, root, subtype, ctx);
        protected override void EntityConfigTrailer(CsWriter w, MetaObject entity, GenContext ctx) => base.EntityConfigTrailer(w, entity, ctx);
        protected override void EmitCheckConfig(CsWriter w, string owner, MetaObject entity, GenContext ctx) => base.EmitCheckConfig(w, owner, entity, ctx);
        protected override void DbSetLine(CsWriter w, MetaObject entity, GenContext ctx) => base.DbSetLine(w, entity, ctx);
        protected override void ContextMemberLines(CsWriter w, GenContext ctx) => base.ContextMemberLines(w, ctx);
        protected override void ContextPreambleLines(CsWriter w, GenContext ctx) => base.ContextPreambleLines(w, ctx);
        protected override void ContextTrailerLines(CsWriter w, GenContext ctx) => base.ContextTrailerLines(w, ctx);
    }

    [Fact]
    public void A_writer_overload_that_calls_base_writes_what_the_text_hook_would()
    {
        var root = Load();
        Assert.Equal(Db(new DbContextGenerator(), root), Db(new BaseCallingDb(), root));
    }

    // Finding 9: a nested OwnsOne block, written with Braced, not built as text.
    private sealed class NestedOwnedDb : DbContextGenerator
    {
        protected override void OwnedTypeConfig(CsWriter w, string owner, MetaObject entity, MetaField field, GenContext ctx)
        {
            if (field.Name != "config")
            {
                base.OwnedTypeConfig(w, owner, entity, field, ctx);
                return;
            }
            using (w.Braced($"modelBuilder.Entity<{owner}>().OwnsOne(x => x.Config, b =>", "});"))
            {
                w.Line("b.ToJson(\"config\");");
                using (w.Braced("if (Database.IsNpgsql())"))
                    w.Line("b.Property(x => x.Street).HasMaxLength(120);");
            }
        }
    }

    [Fact]
    public void An_owned_type_block_written_through_the_writer_is_indented_at_its_place()
    {
        var src = Db(new NestedOwnedDb(), Load());
        Assert.Contains(
            "        modelBuilder.Entity<Auth>().OwnsOne(x => x.Config, b =>\n" +
            "        {\n" +
            "            b.ToJson(\"config\");\n" +
            "            if (Database.IsNpgsql())\n" +
            "            {\n" +
            "                b.Property(x => x.Street).HasMaxLength(120);\n" +
            "            }\n" +
            "        });\n", src);
        // The flattened value object keeps its default configuration.
        Assert.Contains("OwnsOne(x => x.Home", src);
    }

    [Fact]
    public void An_owned_type_override_that_writes_nothing_leaves_the_field_unconfigured()
    {
        var src = Db(new SkipOwnedDb(), Load());
        Assert.DoesNotContain("OwnsOne(x => x.Config", src);
        Assert.Contains("OwnsOne(x => x.Home", src);
    }

    private sealed class SkipOwnedDb : DbContextGenerator
    {
        protected override void OwnedTypeConfig(CsWriter w, string owner, MetaObject entity, MetaField field, GenContext ctx)
        {
            if (field.Name != "config") base.OwnedTypeConfig(w, owner, entity, field, ctx);
        }
    }

    // Finding 10: several statements from one hook, written as statements, not one string.
    private sealed class TrailerBlockDb : DbContextGenerator
    {
        public TrailerBlockDb(int chunk) { ModelConfigChunkSize = chunk; }
        protected override void EntityConfigTrailer(CsWriter w, MetaObject entity, GenContext ctx)
        {
            using (w.Braced("if (Database.IsNpgsql())"))
            {
                w.Line($"modelBuilder.Entity<{entity.Name}>().HasIndex(x => x.Id);");
                w.Line($"modelBuilder.Entity<{entity.Name}>().HasComment(\"t\");");
            }
        }
        protected override void ContextPreambleLines(CsWriter w, GenContext ctx)
        {
            w.Line("base.OnModelCreating(modelBuilder);");
            w.Line("OnModelCreatingFirst(modelBuilder);");
        }
        protected override void DbSetLine(CsWriter w, MetaObject entity, GenContext ctx)
        {
            w.Line("[System.ComponentModel.Browsable(false)]");
            base.DbSetLine(w, entity, ctx);
        }
    }

    [Fact]
    public void A_writer_entry_of_several_statements_is_written_whole()
    {
        var src = Db(new TrailerBlockDb(chunk: 200), Load());
        Assert.Contains(
            "        if (Database.IsNpgsql())\n" +
            "        {\n" +
            "            modelBuilder.Entity<Auth>().HasIndex(x => x.Id);\n" +
            "            modelBuilder.Entity<Auth>().HasComment(\"t\");\n" +
            "        }\n", src);
        Assert.Contains(
            "    {\n        base.OnModelCreating(modelBuilder);\n        OnModelCreatingFirst(modelBuilder);\n", src);
        Assert.Contains(
            "    [System.ComponentModel.Browsable(false)]\n    public DbSet<Auth> Auths { get; set; } = default!;\n", src);
    }

    [Fact]
    public void A_writer_entry_is_never_split_across_ConfigureModel_methods()
    {
        // A chunk of one entry: the trailer block is its own ConfigureModelNN, whole.
        var src = Db(new TrailerBlockDb(chunk: 1), Load());
        var at = src.IndexOf("if (Database.IsNpgsql())", StringComparison.Ordinal);
        Assert.True(at > 0);
        var method = src.LastIndexOf("private void ConfigureModel", at, StringComparison.Ordinal);
        var next = src.IndexOf("private void ConfigureModel", at, StringComparison.Ordinal);
        var body = next < 0 ? src[method..] : src[method..next];
        Assert.Contains("HasIndex(x => x.Id);", body);
        Assert.Contains("HasComment(\"t\");", body);
    }

    [Fact]
    public void Text_hook_entries_and_split_points_are_unchanged_while_no_writer_overload_is_overridden()
    {
        // One entry per chunk: each text-hook line is still its own ConfigureModelNN, so a project
        // that overrides no writer overload gets the same split it always had.
        var root = Load();
        var stock = new DbContextGenerator { ModelConfigChunkSize = 1 };
        var src = Db(stock, root);
        var methods = src.Split("private void ConfigureModel").Length - 1;
        var oneChunk = Db(new DbContextGenerator(), root);
        var open = oneChunk.IndexOf("protected override void OnModelCreating", StringComparison.Ordinal);
        var statements = oneChunk[open..].Split('\n').Count(l => l.StartsWith("        modelBuilder.", StringComparison.Ordinal));
        Assert.True(statements > 1);
        // Every entry of the stock model here is a single statement line, so one method per statement.
        Assert.Equal(statements, methods);
    }

    private sealed class UsingFragmentDb : DbContextGenerator
    {
        protected override void ContextPreambleLines(CsWriter w, GenContext ctx)
        {
            w.Using("Fragment.Only.Ns");
            w.Line("var fragmentMarker = 1;");
        }
    }

    [Fact]
    public void A_writer_overload_that_calls_Using_puts_no_using_line_in_the_method_body()
    {
        var src = Db(new UsingFragmentDb(), Load());
        Assert.Contains("var fragmentMarker = 1;", src);
        Assert.DoesNotContain("Fragment.Only.Ns", src);
    }
}
