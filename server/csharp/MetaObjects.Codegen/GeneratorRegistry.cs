// ADR-0021 D3 — stable-name generator registry (C# port of the TS reference
// server/typescript/packages/codegen-ts/src/generator-registry.ts).
//
// Generators are identified by a STABLE string id (e.g. `entity`, `routes`,
// `render-helper`) rather than by a language-specific class import / hardcoded
// suite. The id is the cross-port contract: the same logical generator carries
// the same stable name in every port. This is the discoverability + identity
// surface behind `dotnet meta gen --list`.
//
// It is the ONLY door. ADR-0034 Amendment 2 made codegen opt-in and DELETED the
// default suite this note used to name (GenCommand.DefaultGenerators): a run that
// selects no generator generates nothing and says so (GenCommand.NoGeneratorsSelected).
// So the registry powers `--list`, a stable identity, and the selection-by-name every
// run now goes through — including the once-unreachable generators (render-helper,
// extractor, output-prompt, filter-allowlist, template) — without changing what any
// generator EMITS.
//
// Stable names mirror the TS registry exactly where the concept matches
// (cross-port contract): entity, db-context, routes, output-parser, extractor,
// output-prompt, render-helper, filter-allowlist, template.

using MetaObjects.Codegen.Generators;
using MetaObjects.Meta;
using MetaObjects.Render;

namespace MetaObjects.Codegen;

/// <summary>Tier of a registered generator (ADR-0020 / ADR-0021 D1).</summary>
public enum GeneratorTier
{
    /// <summary>Recommended Tier-1 `gen` suite (idiomatic emission).</summary>
    Native,
    /// <summary>Tier-2 artifact owned by the neutral docs engine.</summary>
    Neutral,
}

/// <summary>
/// The seven layers a generator can belong to — the axis an adopter SELECTS BY, gated
/// cross-port against <c>fixtures/generator-registry-conformance/registry.json</c>
/// exactly as <see cref="GeneratorTier"/> is.
/// </summary>
/// <remarks>
/// Seven, not ten: the six below plus <c>Service</c>, the shells of ADR-0067 layer 4. An earlier draft split <c>Capability</c> four ways, each with ONE
/// member — a layer with one member does no grouping work. The first four layers are
/// app-shape decisions a builder makes; <c>Capability</c> holds the ones the MODEL has
/// already made (you declared a <c>template.prompt</c>), which is why they are found by
/// probing a real model rather than by browsing a taxonomy.
/// </remarks>
public enum GeneratorLayer
{
    /// <summary>Entity/DTO/value-object modules and the constants beside them.</summary>
    Model,
    /// <summary>Query helpers, DbContext, repositories, table objects.</summary>
    Persistence,
    /// <summary>The service shells that enforce the declared rules (ADR-0067 layer 4).</summary>
    Service,
    /// <summary>HTTP surface: routes, filter allowlists, validators, wiring.</summary>
    Api,
    /// <summary>Browser tier: forms, hooks, grids.</summary>
    Client,
    /// <summary>Documentation artifacts (on by default; owned by the docs door).</summary>
    Docs,
    /// <summary>Chosen by the model, not by browsing — prompts, parsers, payloads, traces.</summary>
    Capability,
}

/// <summary>
/// Extra inputs a factory may need to construct a generator. Today only the
/// on-disk template root (required by <c>render-helper</c>'s build-time drift
/// gate and the <c>template</c> primitive). Optional so <c>--list</c> can
/// construct every entry without supplying one (factories must never throw).
/// </summary>
public sealed record GeneratorBuildContext(string? TemplateRoot = null);

/// <summary>One registry entry: stable id + description + tier + factory.</summary>
public sealed record GeneratorRegistryEntry
{
    /// <summary>Stable, cross-port-consistent id. Equals the registry map key.</summary>
    public required string Name { get; init; }
    /// <summary>One-line (no newline) human description for <c>--list</c>.</summary>
    public required string Description { get; init; }
    /// <summary>Native = recommended `gen` suite; Neutral = `docs`-owned.</summary>
    public required GeneratorTier Tier { get; init; }
    /// <summary>The selection axis — see <see cref="GeneratorLayer"/>. Gated cross-port.</summary>
    public required GeneratorLayer Layer { get; init; }
    /// <summary>
    /// Constructs the generator with sensible defaults. Calling it (even with an
    /// empty <see cref="GeneratorBuildContext"/>) must NOT throw — <c>--list</c>
    /// relies on that.
    /// </summary>
    public required Func<GeneratorBuildContext, IGenerator> Factory { get; init; }
    /// <summary>Optional one-line options summary for <c>--list</c>.</summary>
    public string? Options { get; init; }
    /// <summary>
    /// The C# expression that lists this generator in <c>codegen/Generators.cs</c>, when the
    /// class name and a parameterless constructor are not the whole story (a constructor
    /// argument, or a factory method). <c>null</c> derives it: <c>new &lt;full class name&gt;()</c>.
    /// Read it through <see cref="GeneratorRegistry.ListEntry"/>.
    /// </summary>
    public string? Entry { get; init; }
    /// <summary>Optional note — e.g. pointing neutral entries at their door.</summary>
    public string? Note { get; init; }
    /// <summary>
    /// The <c>Generators/&lt;file&gt;</c> source file <c>dotnet meta eject</c> copies for
    /// this entry (ADR-0034 Amendment 3) — also its embedded-resource file name (see
    /// <c>MetaObjects.Codegen.csproj</c>'s <c>EmbeddedResource</c> item group) and the
    /// name the copy is written under in the adopter's <c>codegen/generators/</c>.
    /// <c>null</c> = not ejectable. Only the <c>template</c> primitive has no source of
    /// its own to own — every other Native entry names its file here.
    /// </summary>
    public string? SourceFileName { get; init; }
    /// <summary>
    /// The emitter source files <c>dotnet meta eject</c> hands over WITH this generator, as
    /// package-relative paths (<c>Generators/Fr019SharedEnum.cs</c>, <c>Docs/XmlDocBuilder.cs</c>) —
    /// each also an embedded resource of the same name (see <c>MetaObjects.Codegen.csproj</c>).
    /// A generator that calls an emitter writes part of the output through it, so an owned copy
    /// that left the emitter in the package would own a shell: a defect in that part of the output
    /// would still wait for a MetaObjects release. The list is the CLOSURE — what the generator
    /// calls, and what those call in turn — never anything the copy could not compile without,
    /// and never the engine (naming and type-mapping tables, the model walks, the generator
    /// base), which stays packaged and public. EjectedGeneratorsAloneTests ejects each generator
    /// alone into an empty project and fails on a missing entry, and on one nothing calls.
    /// Files shared by several generators are copied once and never overwritten.
    /// </summary>
    public IReadOnlyList<string> Companions { get; init; } = [];
    /// <summary>
    /// Stable names of the generators whose output this one's output references. A run
    /// that selects this entry without them gets a warning from <c>gen</c> (see
    /// <see cref="GeneratorRegistry.UnsatisfiedRequires"/>) and <c>--list</c> shows them.
    /// Advisory, never an error: an adopter may keep a hand-written file at that path.
    /// </summary>
    public IReadOnlyList<string> Requires { get; init; } = [];
}

/// <summary>
/// The stable-name generator registry. Registers every C# generator that exists
/// so all are discoverable (<c>--list</c>) and selectable by stable name.
/// </summary>
public static class GeneratorRegistry
{
    // The `template` generator is a PRIMITIVE: real use supplies name/walk/template
    // via config. For registry identity + `--list` we construct a benign no-op
    // instance so the factory yields a valid IGenerator without throwing — mirrors
    // the TS templatePrimitive().
    private static IGenerator TemplatePrimitive(GeneratorBuildContext _) =>
        TemplateGenerator.Create(
            name: "template",
            template: string.Empty,
            walk: (MetaRoot _) => Enumerable.Empty<TemplateWalkResult>(),
            provider: new InMemoryProvider(new Dictionary<string, string>()));

    // render-helper requires an on-disk template root for its build-time drift
    // gate. For `--list` (no root) we hand it a harmless temp dir so construction
    // never throws; real selection passes --template-root.
    private static IGenerator RenderHelper(GeneratorBuildContext ctx) =>
        new RenderHelperGenerator(
            string.IsNullOrEmpty(ctx.TemplateRoot) ? Path.GetTempPath() : ctx.TemplateRoot);

    /// <summary>Stable-name → entry. Insertion order is the default-suite order.</summary>
    public static readonly IReadOnlyDictionary<string, GeneratorRegistryEntry> Entries =
        new Dictionary<string, GeneratorRegistryEntry>(StringComparer.Ordinal)
        {
            ["entity"] = new()
            {
                Name = "entity",
                Description = "Per-entity EF Core entity class (the entity module).",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Model,
                Factory = _ => new EntityGenerator(),
                SourceFileName = "EntityGenerator.cs",
                Companions = ["Generators/ProvidedJsonNames.cs", "Generators/ContractMembers.cs", "Generators/Fr019SharedEnum.cs", "Generators/M2MNavigation.cs", "Generators/ReverseFinders.cs", "Docs/XmlDocBuilder.cs"],
            },
            ["db-context"] = new()
            {
                Name = "db-context",
                Description = "Single EF Core DbContext binding every generated entity.",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Persistence,
                Factory = _ => new DbContextGenerator(),
                SourceFileName = "DbContextGenerator.cs",
                Companions = ["Generators/ProvidedJsonNames.cs", "Generators/Fr019SharedEnum.cs", "Generators/M2MNavigation.cs", "Docs/XmlDocBuilder.cs"],
                // DbSet<Entity> for every entity class EntityGenerator emits.
                Requires = ["entity"],
            },
            ["routes"] = new()
            {
                Name = "routes",
                Description = "Per-entity ASP.NET Core CRUD route handlers.",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Api,
                Factory = _ => new RoutesGenerator(),
                Options = "Sort (AllScalars | Declared; default AllScalars): init property on the entry in codegen/Generators.cs",
                SourceFileName = "RoutesGenerator.cs",
                Companions = ["Generators/ProvidedJsonNames.cs", "Generators/M2MNavigation.cs", "Generators/ProvidedValueObjectValidation.cs"],
                // The handlers take AppDbContext, read <Entity>FilterAllowlist and bind the
                // entity classes; without any of the three the output does not compile.
                Requires = ["entity", "db-context", "filter-allowlist"],
            },
            ["output-parser"] = new()
            {
                Name = "output-parser",
                Description = "Per-template response parser: a strict Parse/TryParse that rejects a reply not matching the @responseRef shape, plus a tolerant, never-throwing ExtractLenient.",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Capability,
                Factory = _ => new OutputParserGenerator(),
                Note = "Needs `entity` in the same run: it references each value object's own POCO (ADR-0056).",
                SourceFileName = "OutputParserGenerator.cs",
                Companions = ["Generators/ProvidedJsonNames.cs", "Generators/ExtractDelegateEmitter.cs", "Generators/Fr010FieldMapping.cs"],
                // ADR-0056: the value object's own POCO, which EntityGenerator emits.
                Requires = ["entity"],
            },
            ["extractor"] = new()
            {
                Name = "extractor",
                Description = "Per-template typed Extract<Name> helper: tolerant recovery of the typed response from dirty model text; throws only when a @required field is lost.",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Capability,
                Factory = _ => new ExtractorGenerator(),
                Note = "Needs `entity` in the same run: it references each value object's own POCO (ADR-0056).",
                SourceFileName = "ExtractorGenerator.cs",
                Companions = ["Generators/ExtractDelegateEmitter.cs", "Generators/Fr010FieldMapping.cs", "Generators/Fr019SharedEnum.cs"],
                // ADR-0056: the value object's own POCO, which EntityGenerator emits.
                Requires = ["entity"],
            },
            ["output-prompt"] = new()
            {
                Name = "output-prompt",
                Description = "Per-template output-format prompt fragment generator.",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Capability,
                Factory = _ => new OutputPromptGenerator(),
                SourceFileName = "OutputPromptGenerator.cs",
                Companions = ["Generators/OutputFormatSpecEmitter.cs", "Generators/Fr010FieldMapping.cs"],
            },
            ["render-helper"] = new()
            {
                Name = "render-helper",
                Description = "Per-renderable-template render helper (typed wrappers; document/email for a template.output, the document shape for a template.prompt).",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Capability,
                Factory = RenderHelper,
                Options = "templateRoot: the directory its template refs resolve from (a constructor argument)",
                Entry = "new MetaObjects.Codegen.Generators.RenderHelperGenerator(\"prompts\")",
                Note = "Needs `entity` in the same run: it references each value object's own POCO (ADR-0056).",
                SourceFileName = "RenderHelperGenerator.cs",
                // ADR-0056: the value object's own POCO, which EntityGenerator emits.
                Requires = ["entity"],
            },
            ["filter-allowlist"] = new()
            {
                Name = "filter-allowlist",
                Description = "Per-entity REST filter allowlist (queryable-field guard).",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Api,
                Factory = _ => new FilterAllowlistGenerator(),
                SourceFileName = "FilterAllowlistGenerator.cs",
            },
            ["names"] = new()
            {
                Name = "names",
                Description = "Per-object name constants: the short and full name and the fields of every object, and the table/view name, schema and columns of a stored one.",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Model,
                Factory = _ => new NamesGenerator(),
                SourceFileName = "NamesGenerator.cs",
            },
            // ADR-0067 layer 0, the business-rules half: a layer generator, separate from the flat ones.
            ["rules-names"] = new()
            {
                Name = "rules-names",
                Description = "Business-rules name constants: lifecycle states, transitions, permissions and error codes (ADR-0066).",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Model,
                Factory = _ => new RulesNamesGenerator(),
                SourceFileName = "RulesNamesGenerator.cs",
            },
            // ADR-0067 layer 1 for writes: the create and update records, a layer generator. They name
            // the entity's enum and value-object types, so entity runs with it.
            ["contract-types"] = new()
            {
                Name = "contract-types",
                Description = "Per-entity create and update records with the entity's validation (ADR-0067 layer 1).",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Model,
                Requires = ["entity"],
                Factory = _ => new ContractTypesGenerator(),
                SourceFileName = "ContractTypesGenerator.cs",
                Companions = ["Generators/ContractMembers.cs", "Generators/Fr019SharedEnum.cs", "Docs/XmlDocBuilder.cs"],
            },
            // ADR-0067 layer 4 for declared operations: per package, the bodies interface the project
            // implements, the policy it answers and the service that asks the policy and then calls the body.
            // Operations that need a service layer (@transitions, a command answering its target) are refused.
            ["service"] = new()
            {
                Name = "service",
                Description = "Per package: the bodies interface, the policy and the service of its declared operations (ADR-0066, ADR-0067 layer 4).",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Service,
                Requires = ["entity"],
                Factory = _ => new ServiceGenerator(),
                SourceFileName = "ServiceGenerator.cs",
            },
            // ADR-0067 layer 5 for declared operations: the ASP.NET Core minimal-API routes that read and
            // validate the input, call the service and answer its refusals.
            ["service-routes"] = new()
            {
                Name = "service-routes",
                Description = "ASP.NET Core routes for the declared operations: input refused and validated, then the service (ADR-0067 layer 5).",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Api,
                Requires = ["entity", "service"],
                Factory = _ => new ServiceRoutesGenerator(),
                SourceFileName = "ServiceRoutesGenerator.cs",
                Companions = ["Generators/ProvidedJsonNames.cs", "Generators/ProvidedValueObjectValidation.cs"],
            },
            // The indexes the EF model cannot carry (an @expr key), as one SQL file to apply after the
            // schema EF builds. C#-only: meta migrate writes them into its own DDL.
            ["expression-indexes"] = new()
            {
                Name = "expression-indexes",
                Description = "The expression (@expr) indexes EF Core cannot model, as one SQL file applied after the schema.",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Persistence,
                Factory = _ => new ExpressionIndexesGenerator(),
                SourceFileName = "ExpressionIndexesGenerator.cs",
            },
            // The api reference (ADR-0025's api/csharp surface): an ordinary entry in codegen/Generators.cs,
            // with its output directory and page options as init properties (ADR-0034 Amendment 9).
            ["api-docs"] = new()
            {
                Name = "api-docs",
                Description = "Per-entity/template SDK API reference (generated-code API; human + agent forms).",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Docs,
                Factory = _ => new ApiDocsGenerator(),
                Note = "Writes under its own OutDir when codegen/Generators.cs sets one (with ApiSubDir, ProjectName, ModelBaseUrl).",
                SourceFileName = "ApiDocsGenerator.cs",
                // The page IR, its builder, the renderer and the path math; and the field walk and the
                // M:N navigation the builder documents with.
                Companions = [
                    "ApiDocs/CSharpApiModel.cs", "ApiDocs/CSharpApiModelBuilder.cs",
                    "ApiDocs/CSharpApiDocsRenderer.cs", "ApiDocs/DocsPaths.cs",
                    "Generators/Fr010FieldMapping.cs", "Generators/M2MNavigation.cs",
                ],
            },
            // The metamodel reference: the shared templates/metamodel/ Mustache set over this port's registry.
            ["metamodel-docs"] = new()
            {
                Name = "metamodel-docs",
                Description = "The reference of the built-in metamodel: every type, subtype and attribute the build registers, by provider.",
                Tier = GeneratorTier.Neutral,
                Layer = GeneratorLayer.Docs,
                Factory = ctx => new MetamodelDocsGenerator { TemplateRoot = ctx.TemplateRoot },
                Options = "OutDir, SubDir (default \"metamodel\"), TemplateRoot (init properties on the entry in codegen/Generators.cs)",
                Note = "Reads no model objects. A project's metamodel/<page>.mustache under the template root overrides the shipped template.",
                SourceFileName = "MetamodelDocsGenerator.cs",
            },
            // The requirement ledger as requirements.toon: the shared templates/requirements/ Mustache page over the docs view.
            ["requirements"] = new()
            {
                Name = "requirements",
                Description = "The requirement ledger as requirements.toon, for tools; people read it in the explorer (docs-site).",
                Tier = GeneratorTier.Neutral,
                Layer = GeneratorLayer.Docs,
                Factory = ctx => new RequirementsGenerator { TemplateRoot = ctx.TemplateRoot },
                Options = "OutDir, SubDir (default \"\"), TemplateRoot (init properties on the entry in codegen/Generators.cs)",
                Note = "A model that declares no requirement.* node gets no file. A project's requirements/requirements.toon.mustache under the template root overrides the shipped template.",
                SourceFileName = "RequirementsGenerator.cs",
                Companions = ["Docs/DocsViewPages.cs"],
            },
            // The pages for a coding agent: agent/requirements.md and the model-only agent/schema.md, over the docs view.
            ["agent-docs"] = new()
            {
                Name = "agent-docs",
                Description = "Pages written for a coding agent working in the project: the model-only schema and the requirements (agent/ui.md and the physical schema are TypeScript's).",
                Tier = GeneratorTier.Neutral,
                Layer = GeneratorLayer.Docs,
                Factory = ctx => new AgentDocsGenerator { TemplateRoot = ctx.TemplateRoot },
                Options = "OutDir, SubDir (default \"agent\"; \"\" writes at the root), TemplateRoot (init properties on the entry in codegen/Generators.cs)",
                Note = "A model with no requirement gets no requirements page, and one with no table and no view gets no schema page. A project's agent/<page>.mustache under the template root overrides the shipped template.",
                SourceFileName = "AgentDocsGenerator.cs",
                Companions = ["Docs/DocsViewPages.cs"],
            },
            // The model explorer over the docs view (no Node). Exempt from eject (registry.json): the site
            // builder is engine; a project owns the explorer's theme and page templates under codegen/docs-site/.
            ["docs-site"] = new()
            {
                Name = "docs-site",
                Description = "The model explorer: one browser app over the project's docs view (explorer.json), with the requirement tree, the model map, a page per object, prompt and requirement, the coverage matrix and the generated files the hash manifest records. Needs no Node.",
                Tier = GeneratorTier.Neutral,
                Layer = GeneratorLayer.Docs,
                Factory = _ => new DocsSiteGenerator(),
                Options = "OutDir, SubDir (default \"site\"), Title, Stamp, Prompts, VerifyFile, RoutesFile (init properties on the entry in codegen/Generators.cs)",
                Note = "Lists the files the run generated, so it runs after every other entry. A project's codegen/docs-site/assets/explorer.{css,js} and templates/*.mustache override the shipped theme and pages.",
            },
            ["template"] = new()
            {
                Name = "template",
                Description = "Generic Mustache template primitive (walk + template -> files).",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Capability,
                Factory = TemplatePrimitive,
                Options = "name, walk, template, format? (config-only)",
                Entry = "MetaObjects.Codegen.Generators.TemplateGenerator.Create(name, template, walk, provider)",
            },
            // FR-015 — per-entity typed EF Core calling method for a callable source
            // (storedProc / tableFunction). Same stable name as the TS callable
            // generator (cross-port contract).
            ["callable"] = new()
            {
                Name = "callable",
                Description = "Per-entity callable wrapper (storedProc / tableFunction FromSqlInterpolated method).",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Capability,
                Factory = _ => new CallableGenerator(),
                SourceFileName = "CallableGenerator.cs",
            },
            // Report export — the CSV / JSON / XML download of a served report. Standalone: nothing
            // implies it. Listing it is what wires `?format=` into the report list routes (the routes
            // generator finds it in the run's generator list, GenContext.ReportExportMaxRows).
            ["report-export"] = new()
            {
                Name = "report-export",
                Description = "Per-report CSV and XML export modules plus one shared writer; wires ?format=csv|json|xml into the report list routes.",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Api,
                Factory = _ => new ReportExportGenerator(),
                Options = "MaxRows (default 100000), XmlNulls (Nil | Empty; default Nil), CsvBom (default false): init properties on the entry in codegen/Generators.cs",
                Note = "Needs `routes` (and the entity, db-context and filter-allowlist it needs) in the same run: it wires ?format= into the report list routes and emits the modules they call.",
                SourceFileName = "ReportExportGenerator.cs",
                // The modules are written over the report's row class and called from its routes file.
                Companions = ["Generators/ProvidedJsonNames.cs"],
                Requires = ["entity", "routes"],
            },
            // FR-023 — publishes a shared model: the artifact and the manifest a consumer's `meta deps sync`
            // copies. Its options (ModelName, Include, Exclude, Files, Version, Providers) are public init
            // properties, set where the generator is declared in codegen/Generators.cs. The artifact bytes are
            // MetaObjects.Config.SharedModel's, in the package, so an owned copy cannot change them.
            ["shared-model"] = new()
            {
                Name = "shared-model",
                Description = "FR-023: a publisher's flattened shared-model artifact + manifest for a consumer's `meta deps sync`.",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Capability,
                Factory = _ => new SharedModelGenerator(),
                Options = "ModelName, Include, Files (required); Exclude, Version, Providers, OutDir (init properties on the entry in codegen/Generators.cs). Version defaults to the project's <Version>.",
                Note = "Writes <ModelName>.metaobjects.json and metaobjects.pkg.json. A selection that is empty, not closed over extends and reference attributes, or that needs vocabulary outside the library's is refused with the reason and nothing is written. Give it an OutDir of its own.",
                SourceFileName = "SharedModelGenerator.cs",
            },
            // ADR-0057 — one xUnit test per declared requirement, calling a project-owned witness.
            // Its six options (TestNamespace, WitnessClass, Grain, Filter, Renderer, WarnUncovered) are
            // public init properties: this port has no per-generator option channel, and a project sets
            // them where it constructs the generator (its owned codegen/Program.cs). With none set, a
            // run derives the namespace and witness class name from the run namespace.
            ["requirement-tests"] = new()
            {
                Name = "requirement-tests",
                Description = "Per-package xUnit tests, one per requirement, calling a project-owned witness class through a generated interface.",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Capability,
                Factory = _ => new RequirementTestsGenerator(),
                Options = "OutDir, TestNamespace, WitnessClass, Grain, Filter, Renderer, WarnUncovered (init properties on the entry in codegen/Generators.cs; OutDir points the tests at the test project)",
                Note = "Writes nothing for a model with no requirement. The project class named by WitnessClass must exist for the tests to compile.",
                SourceFileName = "RequirementTestsGenerator.cs",
            },
            // ADR-0066 Amendment 1 — generated xUnit HTTP security test suite over generated routes.
            ["security-tests"] = new()
            {
                Name = "security-tests",
                Description = "Generated xUnit HTTP security test suite proving 401/403/granted per guarded route, 400 limit_too_large above maxLimit, and route inventory via EndpointDataSource.",
                Tier = GeneratorTier.Native,
                Layer = GeneratorLayer.Capability,
                Factory = _ => new SecurityTestsGenerator(),
                Options = "OutDir, TestNamespace, HarnessClass, ApiPrefix, Expose, Surface, Include (init properties on the entry in codegen/Generators.cs; OutDir points the tests at the test project)",
                Note = "Writes nothing for a model with no served routes. The project class named by HarnessClass must implement ISecurityHarness.",
                SourceFileName = "SecurityTestsGenerator.cs",
            },
        };

    /// <summary>All entries, native first then neutral, alphabetical within tier.</summary>
    public static IReadOnlyList<GeneratorRegistryEntry> List()
    {
        var all = Entries.Values;
        return
        [
            .. all.Where(e => e.Tier == GeneratorTier.Native).OrderBy(e => e.Name, StringComparer.Ordinal),
            .. all.Where(e => e.Tier == GeneratorTier.Neutral).OrderBy(e => e.Name, StringComparer.Ordinal),
        ];
    }

    /// <summary>
    /// The C# expression that lists <paramref name="entry"/> in <c>codegen/Generators.cs</c>:
    /// its own <see cref="GeneratorRegistryEntry.Entry"/>, else <c>new &lt;full class name&gt;()</c>
    /// of the class its factory builds. <c>--list</c> prints it, because the list holds
    /// constructed generators and the stable name alone does not say which class to construct
    /// or what its constructor needs. A class with no parameterless constructor must carry an
    /// explicit <see cref="GeneratorRegistryEntry.Entry"/>; this throws for one that does not,
    /// and a test constructs every entry through this method so that cannot ship.
    /// </summary>
    public static string ListEntry(GeneratorRegistryEntry entry)
    {
        if (entry.Entry is not null) return entry.Entry;
        var type = entry.Factory(new GeneratorBuildContext()).GetType();
        if (type.GetConstructor(Type.EmptyTypes) is null)
            throw new InvalidOperationException(
                $"generator \"{entry.Name}\" ({type.FullName}) has no parameterless constructor; give its registry entry an Entry.");
        return $"new {type.FullName}()";
    }

    /// <summary>Resolve an entry by stable id, or null if unknown.</summary>
    public static GeneratorRegistryEntry? Get(string id) =>
        Entries.TryGetValue(id, out var e) ? e : null;

    // Each registered generator's Name (what a packaged or an owned copy answers), to its stable name.
    private static readonly Lazy<Dictionary<string, string>> StableByName = new(() =>
    {
        var map = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var (id, entry) in Entries) map.TryAdd(entry.Factory(new GeneratorBuildContext()).Name, id);
        return map;
    });

    /// <summary>
    /// The stable name of <paramref name="generator"/>, as the hash manifest's <c>generatedBy</c>
    /// provenance names it in every port (<c>filter-allowlist</c>, not the class-style
    /// <c>filter-allowlist-generator</c> its <see cref="IGenerator.Name"/> answers). An ejected copy
    /// keeps the Name it was copied with, so it maps too; a generator the registry does not know
    /// (a project's own, a template entry) keeps its Name.
    /// </summary>
    public static string StableNameOf(IGenerator generator) =>
        StableByName.Value.TryGetValue(generator.Name, out var id) ? id : generator.Name;

    /// <summary>
    /// C1 — the ONE place that decides <see cref="GenConfig.IncludeNames"/> from a
    /// resolved generator-name selection: true iff the stable id <c>"names"</c>
    /// (<see cref="Generators.NamesGenerator"/>'s <c>Name</c>) is among <paramref
    /// name="names"/>. Every caller that resolves a generator suite AND builds a
    /// <see cref="GenConfig"/> from it (<c>GenCommand.Run</c>, <c>VerifyCommand</c>'s
    /// codegen-drift gate) must compute <c>IncludeNames</c> through this method rather
    /// than re-deriving it, or the two commands could disagree about whether a given
    /// run's <c>&lt;Entity&gt;Names.g.cs</c> actually exists — the same class of bug
    /// this method exists to close, at a second site.
    /// </summary>
    public static bool IncludesNames(IReadOnlyList<string> names) =>
        names.Contains("names", StringComparer.Ordinal);

    /// <summary>
    /// Build the generators for the given stable names, in the order requested.
    /// Throws <see cref="ArgumentException"/> naming the first unknown id.
    /// </summary>
    /// <summary>
    /// One warning per selected generator whose <see cref="GeneratorRegistryEntry.Requires"/>
    /// are not all selected too. Advisory, never an error. Mirrors TS
    /// <c>warnUnsatisfiedRequires</c> and Python <c>unsatisfied_requires</c>.
    /// </summary>
    public static IReadOnlyList<string> UnsatisfiedRequires(IReadOnlyList<string> names)
    {
        var selected = new HashSet<string>(names, StringComparer.Ordinal);
        var warnings = new List<string>();
        foreach (var name in names)
        {
            var entry = Get(name);
            if (entry is null) continue;
            var missing = entry.Requires.Where(d => !selected.Contains(d)).ToList();
            if (missing.Count == 0) continue;
            var listed = string.Join(", ", missing.Select(m => $"\"{m}\""));
            warnings.Add(
                $"\"{name}\" is selected but {listed} {(missing.Count == 1 ? "is" : "are")} not. " +
                $"The code \"{name}\" emits references what {listed} would have emitted, so it " +
                $"will not compile. Add {listed} to codegen/Generators.cs, or keep your own hand-written " +
                "files at those paths.");
        }
        return warnings;
    }

    public static IReadOnlyList<IGenerator> Resolve(IEnumerable<string> names, GeneratorBuildContext? ctx = null)
    {
        var build = ctx ?? new GeneratorBuildContext();
        var result = new List<IGenerator>();
        foreach (var name in names)
        {
            var entry = Get(name)
                ?? throw new ArgumentException(
                    PortGaps.Generator(name) ?? $"unknown generator \"{name}\". Run `dotnet meta gen --list` for the available stable names.",
                    nameof(names));
            result.Add(entry.Factory(build));
        }
        return result;
    }
}
