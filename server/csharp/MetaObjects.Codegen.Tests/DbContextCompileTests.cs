// EF Core compile-check for generated AppDbContext.
//
// Compiles the generated entity POCOs + AppDbContext TOGETHER against real
// EF Core 8 assemblies (in-memory Roslyn, same pattern as EntityGeneratorTests).
// This catches API mismatches that pure string-contains checks can't find —
// e.g. calling .ToJson() on a PrimitiveCollectionBuilder<List<T>>, which EF Core 8
// does not expose (CS1929: that extension method's receiver must be an
// OwnedNavigationBuilder), even though the string appears valid.
//
// The fixture exercises the full EF surface in one model:
//   - object.value Address (owned type target) carrying a string-backed AND an int-backed
//     field.enum, so the FLATTENED owner's per-member `.HasColumnName(...).HasConversion(...)`
//     chain — on an OwnedNavigationBuilder's PropertyBuilder<TEnum?>, naming the VO-nested
//     enum type and the UnmappedEnumValue<T> helper — is proven to resolve, not just to read
//     It ALSO carries a field.map `hints`, so the flattened owner pins that member to its
//     `<prefix>_<col>` jsonb column through the same MapJsonb converter/comparer pair — on an
//     OwnedNavigationBuilder's PropertyBuilder<Dictionary<string,string>>, a different receiver
//     from the entity-level one, which only a compile can prove resolves
//   - object.entity Order with:
//       scalar enum "status"             → .HasConversion<string>()
//       array enum  "statuses" (isArray) → .PrimitiveCollection().ElementType().HasConversion<string>()
//       array string "tags"   (isArray)  → .PrimitiveCollection()
//       field.object homeAddress @storage flattened → OwnsOne(...) per-property column names
//       field.object config (default storage)       → OwnsOne(...).ToJson(...)
//       field.map    labels (@valueType)             → .HasColumnType("jsonb").HasConversion(
//                                                       MapJsonb.Converter<T>(), MapJsonb.Comparer<T>())
//       field.map    sites (@objectRef)              → the same, typed by the value object.
//         These prove the EF API surface actually RESOLVES: the two-arg
//         HasConversion(ValueConverter, ValueComparer) overload, and a generic helper
//         returning ValueConverter<Dictionary<string,T>,string>. A string-contains test
//         cannot tell a real overload from a plausible-looking one.
//   - object.projection ProgramSummary (view-kind source, keyless) → .ToView(...).HasNoKey(),
//     carrying a field.map so the PROJECTION arm of the map config compiles too — its emitter
//     is a separate call site from the entity one, and the property is emitted either way
//   - object.entity Invoice — a #214 WRITE-THROUGH entity (table invoices + replica view
//     v_invoice_with_client + a derived origin.passthrough clientName): the derived-free
//     write entity, the view-mapped InvoiceView read model (.ToView), the InvoiceView DbSet,
//     and the reverse-FK finders (returning InvoiceView) must all compile against EF Core.
//     It ALSO carries a field.uri docUrl (a per-field TYPE converter) AND a non-derived
//     field.object @storage:jsonb billingAddress (a value-object jsonb column). The #214
//     read model must carry BOTH on InvoiceView, and the DbContext must register the SAME
//     uri HasConversion + owned-VO OwnsOne config over InvoiceView (not just the write
//     entity) — else the model references a missing property / fails EF finalization. This
//     is the compile gate that would have caught review defects [0] (dropped read-model
//     type converters) and [1] (read model omitting the jsonb VO column).
//
// The test DOES NOT include RoutesGenerator output: routes import ASP.NET Core
// shared-framework types that are not available in the TRUSTED_PLATFORM_ASSEMBLIES
// sandbox used by in-memory Roslyn tests.

using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using MetaObjects.Codegen;
using MetaObjects.Codegen.Generators;
using MetaObjects.Loader;
using MetaObjects.Meta;
using System.Reflection;
using Xunit;

namespace MetaObjects.Codegen.Tests;

public class DbContextCompileTests
{
    // One model that exercises every EF-surface code-path in DbContextGenerator
    // (see the file-header comment for the field-by-field breakdown).
    private const string Model = """
    { "metadata.root": { "package": "acme", "children": [
      { "field.enum": { "name": "Priority", "abstract": true,
        "@values": ["LOW", "HIGH"],
        "@intValueMap": { "LOW": 1, "HIGH": 9 } } },
      { "object.value": { "name": "Address", "children": [
        { "field.string": { "name": "street", "@required": true, "@maxLength": 120 } },
        { "field.string": { "name": "city",   "@maxLength": 80 } },
        { "field.enum":   { "name": "kind",   "@values": ["HOME", "WORK"] } },
        { "field.enum":   { "name": "tier",   "@values": ["A", "B"], "@intValueMap": { "A": 1, "B": 2 } } },
        { "field.map":    { "name": "hints",  "@valueType": "string" } }
      ]}},
      { "object.entity": { "name": "Order", "children": [
        { "source.rdb": { "@table": "orders" } },
        { "field.long":   { "name": "id" } },
        { "field.enum":   { "name": "status",   "@values": ["DRAFT", "PUBLISHED", "ARCHIVED"] } },
        { "field.enum":   { "name": "statuses", "isArray": true, "@values": ["DRAFT", "PUBLISHED", "ARCHIVED"] } },
        { "field.enum":   { "name": "priority",  "extends": "Priority" } },
        { "field.enum":   { "name": "rank",      "@values": ["A", "B"], "@intValueMap": { "A": 0, "B": 7 } } },
        { "field.string": { "name": "tags",     "isArray": true } },
        { "field.object": { "name": "homeAddress", "@objectRef": "Address", "@storage": "flattened" } },
        { "field.object": { "name": "config",      "@objectRef": "Address" } },
        { "field.map":    { "name": "labels",  "@valueType": "string" } },
        { "field.map":    { "name": "sites",   "@objectRef": "Address" } },
        { "identity.primary": { "@fields": "id" } }
      ]}},
      { "object.projection": { "name": "ProgramSummary", "children": [
        { "source.rdb": { "@kind": "view", "@table": "v_program_summary" } },
        { "field.long": { "name": "id" } },
        { "field.int":  { "name": "weekCount" } },
        { "field.map":  { "name": "tallies", "@valueType": "int" } }
      ]}},
      { "object.entity": { "name": "Client", "children": [
        { "source.rdb": { "@kind": "table", "@table": "clients" } },
        { "field.long":   { "name": "id" } },
        { "field.string": { "name": "name", "@required": true } },
        { "identity.primary": { "name": "pk", "@fields": "id" } }
      ]}},
      { "object.entity": { "name": "Invoice", "children": [
        { "source.rdb": { "@role": "primary", "@kind": "table", "@table": "invoices" } },
        { "source.rdb": { "@role": "replica", "@kind": "view", "@view": "v_invoice_with_client" } },
        { "field.long":   { "name": "id" } },
        { "field.long":   { "name": "clientId", "@required": true } },
        { "field.uri":    { "name": "docUrl" } },
        { "field.object": { "name": "billingAddress", "@objectRef": "Address", "@storage": "jsonb" } },
        { "field.string": { "name": "clientName", "extends": "Client.name", "children": [
          { "origin.passthrough": { "@from": "Client.name" } }
        ]}},
        { "relationship.association": { "name": "client", "@cardinality": "one", "@objectRef": "Client" } },
        { "identity.primary":   { "name": "pk", "@fields": "id" } },
        { "identity.reference": { "name": "refClient", "@fields": "clientId", "@references": "Client" } }
      ]}}
    ]}}
    """;

    private static MetaRoot Load()
    {
        var r = new MetaDataLoader().Load([new InMemoryStringSource(Model, id: "ef-compile.json")]);
        Assert.Empty(r.Errors);
        return r.Root;
    }

    private static GenContext Ctx(MetaRoot root) => new()
    {
        Entities = root.Objects(), Root = root,
        // IncludeNames: true -- Generated_AppDbContext_and_entities_compile_against_EF_Core_8
        // below compiles the entity + db-context output alongside NamesGenerator's own
        // artifact and is meant to prove that trio compiles together; GenConfig.IncludeNames
        // defaults to false.
        Config = new GenConfig { OutDir = "/tmp", Namespace = "Acme.Generated", IncludeNames = true },
    };

    // Build a MetadataReference list = TRUSTED_PLATFORM_ASSEMBLIES + EF Core assemblies.
    // TRUSTED_PLATFORM_ASSEMBLIES already includes the BCL and EF Core may or may not be
    // listed there depending on the test runner; using typeof(...).Assembly.Location and
    // deduplicating by path is the safe approach.
    internal static List<MetadataReference> BuildReferences()
    {
        var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        // BCL + SDK assemblies from the trusted platform.
        var tpa = (string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!;
        foreach (var p in tpa.Split(Path.PathSeparator))
            if (p.Length > 0) paths.Add(p);

        // EF Core 8 assemblies — always add explicitly so the reference is present
        // even if the test runner hasn't put them in TRUSTED_PLATFORM_ASSEMBLIES.
        // The core package supplies DbContext / ModelBuilder / EntityTypeBuilder.
        // The relational package supplies the extension methods used in OnModelCreating:
        //   .ToView(), .HasColumnName(), .ToJson(), .HasConversion(), .PrimitiveCollection().
        paths.Add(typeof(Microsoft.EntityFrameworkCore.DbContext).Assembly.Location);
        paths.Add(typeof(Microsoft.EntityFrameworkCore.ModelBuilder).Assembly.Location);
        paths.Add(typeof(Microsoft.EntityFrameworkCore.RelationalDatabaseFacadeExtensions).Assembly.Location);

        // A field.uri property surfaces as System.Uri, whose type lives in System.Private.Uri —
        // a SEPARATE assembly from System.Private.CoreLib (which supplies DateTimeOffset/decimal).
        // TRUSTED_PLATFORM_ASSEMBLIES may not carry it in the test host, so add it explicitly or
        // the generated entities' `using System;` + `Uri` fail to resolve (CS0246).
        paths.Add(typeof(Uri).Assembly.Location);

        return paths
            .Where(p => File.Exists(p))
            .Select(SharedReferences.FromFile)
            .ToList();
    }

    [Fact]
    public void Generated_AppDbContext_and_entities_compile_against_EF_Core_8()
    {
        var ctx = Ctx(Load());
        var refs = BuildReferences();

        // Generate ALL files: entity POCOs + value-object POCOs + AppDbContext.
        // Routes are excluded — ASP.NET Core types are outside the sandbox.
        var entityFiles = new EntityGenerator().Generate(ctx).ToList();
        var dbContextFiles = new DbContextGenerator().Generate(ctx).ToList();
        // §A6 (task 4) — entity + DbContext now reference the names artifact.
        var namesFiles = new NamesGenerator().Generate(ctx).ToList();

        var allSources = entityFiles.Concat(dbContextFiles).Concat(namesFiles).ToList();
        Assert.NotEmpty(allSources);

        var trees = allSources
            .Select(f => CSharpSyntaxTree.ParseText(
                f.Content,
                new CSharpParseOptions(LanguageVersion.CSharp12)))
            .ToList();

        var comp = CSharpCompilation.Create(
            "efcore_compile_" + Guid.NewGuid().ToString("N"),
            trees,
            refs,
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));

        var errors = comp.GetDiagnostics()
            .Where(d => d.Severity == DiagnosticSeverity.Error)
            .Select(d => $"{d.Id}: {d.GetMessage()}")
            .ToList();

        Assert.True(
            errors.Count == 0,
            "Generated entity + AppDbContext should compile against EF Core 8, but got errors:\n"
                + string.Join("\n", errors));

        // A zero-error compile proves nothing about cross-references specifically -- it
        // would pass identically if IncludeNames were false and namesFiles were dropped
        // from allSources entirely (the names classes would simply not exist, and
        // nothing here would reference them). Assert the entity output actually
        // REFERENCES the names artifact, so this test proves what Ctx()'s
        // IncludeNames: true comment claims: entity + DbContext + names compile
        // together WITH a real cross-reference between them, not merely alongside.
        var orderSrc = entityFiles.Single(f => System.IO.Path.GetFileName(f.Path) == "Order.g.cs").Content;
        Assert.Contains("[Table(OrderNames.SourcePrimaryTable)]", orderSrc);
        Assert.Contains("[Column(OrderNames.StatusColumn)]", orderSrc);
    }

    // A large model's configuration is split into ordered methods: one OnModelCreating holding every
    // line has a stack frame too big for a thread-pool thread in a Debug build (each converter lambda is
    // an expression tree built from locals), and a test host overflows its stack building the model.
    [Fact]
    public void A_large_model_config_is_split_into_ordered_methods_that_compile()
    {
        var ctx = Ctx(Load());
        var whole = Assert.Single(new DbContextGenerator().Generate(ctx)).Content;
        Assert.DoesNotContain("ConfigureModel01", whole);

        var split = Assert.Single(new DbContextGenerator { ModelConfigChunkSize = 3 }.Generate(ctx)).Content;
        Assert.Contains("        ConfigureModel01(modelBuilder);\n        ConfigureModel02(modelBuilder);", split);
        Assert.Contains("    private void ConfigureModel01(ModelBuilder modelBuilder)", split);

        // The same lines, in the same order, end up in the methods.
        static List<string> ConfigLines(string src) => src.Split('\n')
            .Where(l => l.StartsWith("        modelBuilder.", StringComparison.Ordinal))
            .ToList();
        Assert.Equal(ConfigLines(whole), ConfigLines(split));

        var sources = new EntityGenerator().Generate(ctx)
            .Concat(new NamesGenerator().Generate(ctx))
            .Select(f => f.Content)
            .Append(split);
        var comp = CSharpCompilation.Create(
            "efcore_split_" + Guid.NewGuid().ToString("N"),
            sources.Select(c => CSharpSyntaxTree.ParseText(c, new CSharpParseOptions(LanguageVersion.CSharp12))),
            BuildReferences(),
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        var errors = comp.GetDiagnostics().Where(d => d.Severity == DiagnosticSeverity.Error).Select(d => $"{d.Id}: {d.GetMessage()}").ToList();
        Assert.True(errors.Count == 0, string.Join("\n", errors));
    }

    // Item 8: every model line is one complete statement, so a split at ANY boundary compiles. The
    // @using index method used to be two entries — the provider guard and the statement it guards —
    // and a chunk boundary between them left an `if (…)` closing its method.
    [Fact]
    public void A_guarded_index_method_survives_a_split_at_every_boundary()
    {
        var load = new MetaDataLoader().Load([new InMemoryStringSource("""
            { "metadata.root": { "package": "acme", "children": [
              { "object.entity": { "name": "Ticket", "children": [
                { "source.rdb": { "@table": "tickets" } },
                { "field.long": { "name": "id" } },
                { "field.string": { "name": "email", "@maxLength": 80 } },
                { "identity.primary": { "@fields": "id" } },
                { "index.lookup": { "name": "ix_tickets_email", "@fields": "email", "@using": "gin" } } ] } } ] } }
            """, id: "t.json")]);
        Assert.Empty(load.Errors);
        var ctx = new GenContext
        {
            Entities = load.Root.Objects(), Root = load.Root,
            Config = new GenConfig { OutDir = "/tmp", Namespace = "Acme.Generated", Dialect = "postgres" },
        };
        var split = Assert.Single(new DbContextGenerator { ModelConfigChunkSize = 1 }.Generate(ctx), f => f.Path == "AppDbContext.g.cs").Content;
        Assert.Contains("\") modelBuilder.Entity<Ticket>().HasIndex(", split);
        var comp = CSharpCompilation.Create(
            "efcore_guard_" + Guid.NewGuid().ToString("N"),
            new EntityGenerator().Generate(ctx).Select(f => f.Content).Append(split)
                .Select(c => CSharpSyntaxTree.ParseText(c, new CSharpParseOptions(LanguageVersion.CSharp12))),
            BuildReferences(),
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        var errors = comp.GetDiagnostics().Where(d => d.Severity == DiagnosticSeverity.Error).Select(d => $"{d.Id}: {d.GetMessage()}").ToList();
        Assert.True(errors.Count == 0, string.Join("\n", errors));
    }

    // The map's value object is serialized by the MapJsonb helper's shared JsonSerializerOptions,
    // and System.Text.Json writes enums as NUMBERS by default — so a field.enum member of the
    // map's @objectRef value object persisted as its ORDINAL, while the same member of the same
    // value object reached through a field.object ToJson column persisted as its SYMBOL
    // (JsonEnumConversions: inside a JSON document there is no column, so the symbol is written
    // unconditionally and @intValueMap is deliberately not consulted). TypeScript, Java, Kotlin
    // and Python all write the symbol, so the ordinal form was a silent cross-port wire break.
    // This EXECUTES the emitted code: the generated files are compiled against real EF Core 8,
    // the assembly is loaded, and the emitted Converter<Address>'s own delegates are invoked
    // over a map value carrying BOTH a string-backed enum member (kind) and an int-backed one
    // (tier) — Address here carries exactly those two.
    [Fact]
    public void MapJsonb_converter_persists_enum_members_as_their_symbol()
    {
        var ctx = Ctx(Load());
        var entityFiles = new EntityGenerator().Generate(ctx).ToList();
        var dbContextFiles = new DbContextGenerator().Generate(ctx).ToList();
        var namesFiles = new NamesGenerator().Generate(ctx).ToList();

        var dbctx = Assert.Single(dbContextFiles).Content;
        Assert.Contains("new System.Text.Json.Serialization.JsonStringEnumConverter()", dbctx);

        var allSources = entityFiles.Concat(dbContextFiles).Concat(namesFiles).ToList();
        var trees = allSources.Select(f => CSharpSyntaxTree.ParseText(
            f.Content, new CSharpParseOptions(LanguageVersion.CSharp12))).ToList();
        var comp = CSharpCompilation.Create(
            "mapjsonenum_" + Guid.NewGuid().ToString("N"),
            trees, BuildReferences(),
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));

        var errors = comp.GetDiagnostics()
            .Where(d => d.Severity == DiagnosticSeverity.Error)
            .Select(d => $"{d.Id}: {d.GetMessage()}")
            .ToList();
        Assert.True(
            errors.Count == 0,
            "Generated entity + AppDbContext should compile against EF Core 8, but got errors:\n"
                + string.Join("\n", errors));

        using var pe = new MemoryStream();
        var emit = comp.Emit(pe);
        Assert.True(
            emit.Success,
            string.Join("; ", emit.Diagnostics
                .Where(d => d.Severity == DiagnosticSeverity.Error).Select(d => d.GetMessage())));
        var asm = Assembly.Load(pe.ToArray());

        var appDbContext = asm.GetType("Acme.Generated.AppDbContext");
        Assert.NotNull(appDbContext);
        var helper = appDbContext.GetNestedType("MapJsonb", BindingFlags.NonPublic);
        Assert.NotNull(helper);
        var converterOf = helper.GetMethod("Converter", BindingFlags.NonPublic | BindingFlags.Static);
        Assert.NotNull(converterOf);

        var addressType = asm.GetType("Acme.Generated.Address");
        Assert.NotNull(addressType);
        // A non-required VO enum emits as Nullable<TEnum> — unwrap to the underlying enum
        // before parsing. The stored jsonb keys are the metadata field names, pinned by the
        // POCO's [JsonPropertyName] to the cross-port wire contract (Program D).
        var kind = addressType.GetProperty("Kind");
        Assert.NotNull(kind);
        var tier = addressType.GetProperty("Tier");
        Assert.NotNull(tier);
        var kindEnum = Nullable.GetUnderlyingType(kind.PropertyType) ?? kind.PropertyType;
        var tierEnum = Nullable.GetUnderlyingType(tier.PropertyType) ?? tier.PropertyType;
        Assert.True(kindEnum.IsEnum);
        Assert.True(tierEnum.IsEnum);

        var address = Activator.CreateInstance(addressType)!;
        var homeKind = Enum.Parse(kindEnum, "HOME");
        var tierA = Enum.Parse(tierEnum, "A");
        kind.SetValue(address, homeKind);
        tier.SetValue(address, tierA);
        var map = (System.Collections.IDictionary)Activator.CreateInstance(
            typeof(Dictionary<,>).MakeGenericType(typeof(string), addressType))!;
        map["hq"] = address;

        var converter = converterOf.MakeGenericMethod(addressType).Invoke(null, null)!;
        // DeclaredOnly: ValueConverter<TModel, TProvider> re-declares these properties with
        // `new` over the non-generic base's same-named ones, so a plain GetProperty is ambiguous.
        var toProvider = (Delegate)converter.GetType()
            .GetProperty("ConvertToProvider", BindingFlags.Instance | BindingFlags.Public | BindingFlags.DeclaredOnly)!
            .GetValue(converter)!;
        var json = (string)toProvider.DynamicInvoke(map)!;

        Assert.Contains("\"kind\":\"HOME\"", json);
        Assert.Contains("\"tier\":\"A\"", json);
        Assert.DoesNotContain("\"kind\":0", json);
        Assert.DoesNotContain("\"tier\":0", json);

        var fromProvider = (Delegate)converter.GetType()
            .GetProperty("ConvertFromProvider", BindingFlags.Instance | BindingFlags.Public | BindingFlags.DeclaredOnly)!
            .GetValue(converter)!;
        var roundTripped = (System.Collections.IDictionary)fromProvider.DynamicInvoke(json)!;
        var back = roundTripped["hq"]!;
        Assert.Equal(homeKind, kind.GetValue(back));
        Assert.Equal(tierA, tier.GetValue(back));
    }

    // #214 review defects [0] + [1] — the write-through read model (<Entity>View) must carry
    // BOTH a per-field TYPE-converter column (field.uri docUrl) AND a non-derived jsonb
    // value-object column (field.object @storage:jsonb billingAddress), and the DbContext must
    // register the SAME uri HasConversion + owned-VO OwnsOne config over the read model (not
    // just the write entity). Without [1] the VO column would be write-only (absent from the
    // view reads route to); without [0] EF would fail model finalization on the uri column.
    [Fact]
    public void WriteThrough_read_model_carries_type_converter_and_jsonb_vo_columns()
    {
        var ctx = Ctx(Load());
        var entityFiles = new EntityGenerator().Generate(ctx).ToList();
        var readModel = entityFiles.Single(f => System.IO.Path.GetFileName(f.Path) == "InvoiceView.g.cs").Content;
        var writeEntity = entityFiles.Single(f => System.IO.Path.GetFileName(f.Path) == "Invoice.g.cs").Content;
        var dbctx = Assert.Single(new DbContextGenerator().Generate(ctx)).Content;

        // [0] — the read model class declares the field.uri column (a per-field TYPE binding).
        Assert.Contains("public Uri? DocUrl { get; set; }", readModel);
        // [1] — the read model class declares the non-derived jsonb value-object column.
        Assert.Contains("BillingAddress", readModel);
        Assert.Contains("public Address? BillingAddress { get; set; }", readModel);
        // The derived origin.passthrough field also rides the read model.
        Assert.Contains("ClientName", readModel);

        // [0] — the DbContext registers the uri converter over the READ MODEL (InvoiceView),
        // not just the write entity, or EF Core fails model finalization on the uri column.
        Assert.Contains(
            "modelBuilder.Entity<InvoiceView>().Property(x => x.DocUrl).HasColumnType(\"text\").HasConversion(",
            dbctx);

        // The write entity still gets its own copies of both configs (unchanged behavior).
        Assert.Contains("public Uri? DocUrl { get; set; }", writeEntity);
        Assert.Contains(
            "modelBuilder.Entity<Invoice>().Property(x => x.DocUrl).HasColumnType(\"text\").HasConversion(",
            dbctx);
    }

    // I1 (Important) -- a sourceless CONCRETE object.entity: no source.rdb child
    // anywhere in its own or inherited chain. This loads with ZERO errors --
    // ValidateOnePrimarySource's own-sources-empty branch is a documented no-op, not a
    // load error -- but #248 means NamesGenerator.Filter (CSharpNaming.HasPrimarySource)
    // skips it: no primary source, no LedgerNames.g.cs, under ANY generator selection.
    // EntityGenerator.Generate's `mapped` set is a broader SUBTYPE gate
    // (IsEntity() || DbView != null), which still includes Ledger, so its [Table] line
    // must fall back to the bare literal rather than reference a constant that will
    // never exist for this object -- under the DEFAULT suite, no --generators flag.
    private const string SourcelessEntityModel = """
    { "metadata.root": { "package": "acme", "children": [
      { "object.entity": { "name": "Ledger", "children": [
        { "field.long":   { "name": "id" } },
        { "field.string": { "name": "note" } },
        { "identity.primary": { "@fields": "id" } }
      ]}}
    ]}}
    """;

    [Fact]
    public void Sourceless_concrete_entity_loads_cleanly_and_compiles_under_the_default_suite()
    {
        // Verify the load-bearing claim directly rather than assume it: a concrete
        // object.entity with NO source.rdb anywhere loads with zero errors.
        var r = new MetaDataLoader().Load([new InMemoryStringSource(SourcelessEntityModel, id: "sourceless.json")]);
        Assert.Empty(r.Errors);

        // Default suite: no --generators selection means `names` WOULD run, so this
        // models that suite by setting IncludeNames:true explicitly --
        // GenConfig.IncludeNames itself now defaults to false (a bare GenConfig models
        // no opinion about which generators ran, not the default suite). I1 is about
        // the PER-OBJECT existence gate, not the C1 presence gate, so this test must
        // exercise IncludeNames:true to isolate it: even with names "in the run",
        // Ledger's own lack of a primary source (#248) still forces the literal
        // fallback below.
        var ctx = new GenContext
        {
            Entities = r.Root.Objects(), Root = r.Root,
            Config = new GenConfig { OutDir = "/tmp", Namespace = "Acme.Generated", IncludeNames = true },
        };

        var entityFiles = new EntityGenerator().Generate(ctx).ToList();
        var namesFiles = new NamesGenerator().Generate(ctx).ToList();

        // #248 -- no primary source, so its names artifact has no table or column to bind to.
        var ledgerNames = Assert.Single(namesFiles).Content;
        Assert.DoesNotContain("Source", ledgerNames);
        Assert.DoesNotContain("Column", ledgerNames);

        var ledger = entityFiles.Single(f => System.IO.Path.GetFileName(f.Path) == "Ledger.g.cs").Content;
        Assert.DoesNotContain("LedgerNames", ledger);
        Assert.DoesNotContain("[Table(LedgerNames.SourcePrimaryTable)]", ledger);
        // #248 — a sourceless entity is not in the database, so it carries no [Table] at
        // all. It used to emit [Table("Ledger")]: a fabricated physical name for a table
        // no migration will ever create. Its SHAPE survives as an unmapped POCO.
        Assert.DoesNotContain("[Table(", ledger);
        Assert.Contains("public class Ledger", ledger);

        var refs = BuildReferences();
        var trees = entityFiles
            .Select(f => CSharpSyntaxTree.ParseText(f.Content, new CSharpParseOptions(LanguageVersion.CSharp12)))
            .ToList();
        var comp = CSharpCompilation.Create(
            "sourceless_entity_compile_" + Guid.NewGuid().ToString("N"),
            trees,
            refs,
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));

        var errors = comp.GetDiagnostics()
            .Where(d => d.Severity == DiagnosticSeverity.Error)
            .Select(d => $"{d.Id}: {d.GetMessage()}")
            .ToList();

        Assert.True(
            errors.Count == 0,
            "A sourceless concrete entity's [Table] must not reference a Names constant " +
                "that no generator ever produces for it, but got errors:\n" + string.Join("\n", errors));
    }
}
