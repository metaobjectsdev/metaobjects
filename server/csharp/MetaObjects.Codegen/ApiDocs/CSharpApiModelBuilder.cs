// Builds the C# SDK api-surface IR (CSharpApiModel) from a loaded MetaRoot.
//
// This is the ACCURATE-BY-CONSTRUCTION half of the api-docs pipeline: every
// documented symbol name comes from the CSharpNaming seam (never re-concatenated
// here), and every inclusion decision comes from the corresponding generator's
// AppliesTo(...) predicate (never re-implemented here), asked through
// GeneratorApplicability so this builder names no generator class. The result is that
// what this builder documents == what the generators emit, by SHARING the single
// source of truth rather than mirroring it.
//
// Per-category enumeration (mirrors the Java JavaApiModelBuilder, C#/EF-flavored):
//   • Objects (root.Objects()): each concrete object → a MODEL symbol. Entities add
//     DATA_ACCESS / REST / VALIDATION / FILTER, each gated by the matching generator's
//     AppliesTo. A read-only projection (object.projection) adds a read-only DbSet +
//     read routes only (the write surfaces gate on a writable entity). A value object
//     → MODEL only. A served object.report (FR-044) is documented from its row model:
//     MODEL, its read-only DbSet, the list GET (no item route, no write verb) and FILTER.
//     A report with no view source generates nothing and gets no unit.
//   • Templates (root.RootTemplates()): each template.output → PAYLOAD / RENDER /
//     PROMPT / OUTPUT_PARSER, gated by the matching generator's AppliesTo.
//
// Abstract objects yield NO symbols (cannot be instantiated; every entity generator's
// AppliesTo skips abstracts via EmitsInstanceArtifacts) → no unit at all (never empty).
// TPH subtypes are model-only (the routes/dbcontext generators suppress them), so they
// document MODEL only.

using MetaObjects.Core.Object;
using MetaObjects.Codegen.Generators;
using MetaObjects.Core.Field;
using MetaObjects.Meta;
using MetaObjects.Presentation.Screens;
using static MetaObjects.Core.Field.FieldConstants;
using static MetaObjects.Presentation.Screens.ScreensConstants;
using static MetaObjects.Shared.BaseTypes;
using static MetaObjects.Template.TemplateConstants;

namespace MetaObjects.Codegen.ApiDocs;

/// <summary>Builds the <see cref="CSharpApiModel"/> SDK-surface IR from a loaded <see cref="MetaRoot"/>.</summary>
public sealed class CSharpApiModelBuilder
{
    private readonly GenConfig _config;
    private readonly GeneratorApplicability _applies;

    /// <param name="config">
    /// The codegen config (namespace + binding) used ONLY to resolve a symbol's display
    /// namespace via the same <see cref="PackageBindingResolver"/> the generators use.
    /// </param>
    public CSharpApiModelBuilder(GenConfig config) : this(config, GeneratorApplicability.Packaged)
    {
    }

    /// <param name="config">As above.</param>
    /// <param name="applicability">
    /// What each documented generator emits for (see <see cref="GeneratorApplicability.Packaged"/>).
    /// </param>
    public CSharpApiModelBuilder(GenConfig config, GeneratorApplicability applicability)
    {
        _config = config;
        _applies = applicability;
    }

    /// <summary>Build the SDK-surface model for <paramref name="project"/> from <paramref name="root"/>.</summary>
    public CSharpApiModel Build(MetaRoot root, string project)
    {
        var units = new List<ApiUnit>();

        // Objects: one unit per concrete object.entity / object.value.
        foreach (var obj in root.Objects().Where(root.InScope))
        {
            // FR-044: a SERVED report (its read source is a view) is documented from its row
            // model, the same object the generators emit from, so its unit carries exactly
            // what is generated: the keyless row, its DbSet, the list GET and the allowlist.
            // A report that is not served generates nothing and gets no unit.
            if (obj.IsReport() && !ReportRows.IsViewBacked(obj)) continue;
            var unit = BuildObjectUnit(obj.IsReport() ? ReportRows.RowModel(obj, root) : obj, root);
            if (unit is not null) units.Add(unit);
        }

        // Templates: one unit per template.* node under the model root.
        foreach (var tmpl in root.RootTemplates().Where(root.InScope))
            units.Add(BuildTemplateUnit(tmpl, root));

        return new CSharpApiModel(project, units);
    }

    // ----- objects -----------------------------------------------------------

    private ApiUnit? BuildObjectUnit(MetaObject obj, MetaRoot root)
    {
        if (ValueObjectNames.IsProvided(obj)) return null;
        var entity = obj.IsEntity();
        var projection = obj.IsProjection();
        var ns = ResolveNamespace(obj);
        var report = obj.IsReport(); // a served report's row model (see Build)
        var unitKind = entity ? "entity" : projection ? "projection" : report ? "report" : "value";

        var symbols = new List<ApiSymbol>();

        // MODEL — only for concrete objects. An abstract object cannot be instantiated,
        // so we document no MODEL for it (documented ⊆ generated). A concrete value
        // object / projection → MODEL only (plus a read-only DbSet + read routes for a
        // projection, below). A TPH subtype is model-only (routes/dbcontext suppress it).
        if (!InstanceArtifacts.IsAbstract(obj))
        {
            var model = CSharpNaming.ModelClassName(obj);
            symbols.Add(new ApiSymbol(
                model, ApiSymbolKind.Model, ns,
                $"class {model}",
                entity ? "the EF Core entity / in-memory model object"
                    : projection ? "the EF Core read-model / read-only projection POCO"
                    : report ? "the keyless EF Core row of the report's view, one property per derived field"
                    : "the value-object POCO"));
        }

        // DATA_ACCESS / VALIDATION / REST / FILTER are gated PURELY by each generator's
        // AppliesTo so documented == generated. A read-only projection (object.projection,
        // view-kind source → DbView != null) gets a read-only DbSet + read routes; the
        // write surfaces (VALIDATION / write REST verbs / FILTER) gate on a writable entity
        // and skip it. A value object passes none of the AppliesTo predicates → MODEL only.

        // DATA_ACCESS — the DbSet on the generated AppDbContext (entity OR projection).
        if (_applies.DbContext(obj, root))
        {
            // An entity stored by the class of the entity it extends has only its view's DbSet.
            var viewOnly = CSharpNaming.IsStoredByBase(obj);
            var dbSet = viewOnly ? CSharpNaming.ViewDbSetName(obj) : CSharpNaming.DbSetName(obj);
            var rowCls = viewOnly ? CSharpNaming.ViewModelClassName(obj) : CSharpNaming.ModelClassName(obj);
            symbols.Add(new ApiSymbol(
                dbSet, ApiSymbolKind.DataAccess, ns,
                $"DbSet<{rowCls}> AppDbContext.{dbSet}",
                "data access — the EF Core DbSet on the generated AppDbContext",
                $"DbSet<{rowCls}>"));
        }

        // VALIDATION — the DataAnnotations constraints carried on the create/update
        // shape (required / max-length / range / regex). Only a WRITABLE entity has a
        // create/update shape: a read-only projection (source.rdb @kind=view, no
        // writable source) gets a read-only DbSet but no write shape, so documenting
        // "validation on the create/update shape" for it would over-claim. This matches
        // the Python builder's writable-table gate (read-only projections excluded).
        if (_applies.DbContext(obj, root) && !obj.IsReadOnlyProjection())
        {
            var cls = CSharpNaming.ModelClassName(obj);
            symbols.Add(new ApiSymbol(
                cls, ApiSymbolKind.Validation, ns,
                $"class {cls}",
                "DataAnnotations validation on the create/update shape",
                Fields: DtoFields(obj)));
        }

        // REST — one symbol per verb+path the routes generator registers. AddRestSymbols
        // itself emits only the read verbs (GET list / GET by id) for a read-only
        // projection (its `writable` gate), so the documented routes match generation.
        if (_applies.Routes(obj, root))
            AddRestSymbols(symbols, obj, ns, root);

        // FILTER — the per-entity filter allowlist (every routed read surface).
        if (_applies.FilterAllowlist(obj))
        {
            var filter = CSharpNaming.FilterAllowlistName(obj);
            symbols.Add(new ApiSymbol(
                filter, ApiSymbolKind.Filter, ns,
                $"static class {filter}",
                "the filterable-field + filter-operator allowlist"));
        }

        // No symbols (e.g. an abstract object) → no unit at all (never an empty unit).
        if (symbols.Count == 0) return null;
        var viewGroups = ViewGroupLines(obj);
        return new ApiUnit(
            CSharpNaming.ModelClassName(obj), PackageOf(obj), unitKind, symbols,
            viewGroups.Count > 0 ? viewGroups : null);
    }

    private static List<string> ViewGroupLines(MetaObject obj)
    {
        var groups = obj.Children()
            .Where(c => c.Type == TYPE_GROUP && c.SubType == GROUP_SUBTYPE_VIEWS)
            .ToList();
        if (groups.Count == 0) return [];
        var outList = new List<string>();
        foreach (var g in groups)
        {
            var entries = MetaGroups.GroupViews(obj, g.Name);
            string viewsPart = entries.Count == 0
                ? "none"
                : string.Join(", ", entries.Select(e => $"`{e.Text}`"));
            var parts = new List<string> { $"`{g.Name}`", $"views: {viewsPart}" };

            if (g.Name is GROUP_NAME_CREATE or GROUP_NAME_UPDATE)
            {
                var mode = g.Name == GROUP_NAME_CREATE ? InputMode.Create : InputMode.Update;
                var discriminator = obj.Attr("discriminator") as string;
                var refused = mode == InputMode.Update && AppendOnly.IsAppendOnly(obj);
                var accepted = new List<string>();
                var seen = new HashSet<string>(StringComparer.Ordinal);
                foreach (var e in entries)
                {
                    if (refused || e.Field is null || seen.Contains(e.Field.Name)) continue;
                    if (mode == InputMode.Update && !string.IsNullOrEmpty(discriminator) && discriminator == e.Field.Name) continue;
                    bool writeDenied = e.Field.Attr(FIELD_ATTR_FORM_EXCLUDE) is true || CredentialFields.IsCredential(e.Field);
                    if (FieldInput.TakesInput(e.Field, mode, obj) && !writeDenied)
                    {
                        seen.Add(e.Field.Name);
                        accepted.Add(e.Field.Name);
                    }
                }
                parts.Add($"accepts: {(accepted.Count == 0 ? "none" : string.Join(", ", accepted.Select(f => $"`{f}`")))}");
            }

            var validatorItems = new List<string>();
            var seenViews = new HashSet<string>(StringComparer.Ordinal);
            foreach (var e in entries)
            {
                if (e.View is null) continue;
                string viewRef = e.Field is not null && e.View.Name.Length > 0
                    ? $"{e.Field.Name}.{e.View.Name}"
                    : e.Text;
                if (seenViews.Contains(viewRef)) continue;
                var validators = e.View.Children().Where(c => c.Type == TYPE_VALIDATOR).ToList();
                if (validators.Count == 0) continue;
                seenViews.Add(viewRef);
                string vList = string.Join(", ", validators.Select(v =>
                    v.Name.Length > 0 ? $"`{v.Name}` `validator.{v.SubType}`" : $"`validator.{v.SubType}`"));
                validatorItems.Add($"`{viewRef}` ({vList})");
            }
            if (validatorItems.Count > 0)
                parts.Add($"view validators: {string.Join(", ", validatorItems)}");

            outList.Add(string.Join(" · ", parts));
        }
        return outList;
    }

    private void AddRestSymbols(List<ApiSymbol> symbols, MetaObject entity, string ns, MetaRoot root)
    {
        var routesClass = CSharpNaming.RoutesClassName(entity);
        var basePath = "/api/" + CSharpNaming.RoutePath(entity);
        var pk = entity.PrimaryIdentity()?.Fields ?? [];
        var hasItem = pk.Count == 1;
        var writable = hasItem && !entity.IsReadOnlyProjection();

        AddRest(symbols, routesClass, ns, "GET " + basePath, "list with pagination / sort / filters");
        if (hasItem) AddRest(symbols, routesClass, ns, "GET " + basePath + "/{id}", "fetch one by id");
        if (writable)
        {
            AddRest(symbols, routesClass, ns, "POST " + basePath, "create");
            if (!AppendOnly.IsAppendOnly(entity, root))
            {
                AddRest(symbols, routesClass, ns, "PATCH " + basePath + "/{id}", "update");
                AddRest(symbols, routesClass, ns, "PUT " + basePath + "/{id}", "update (PUT alias)");
                AddRest(symbols, routesClass, ns, "DELETE " + basePath + "/{id}", "delete");
            }
        }
        // M:N traversal — GET /<source-plural>/{id}/<relation>, only on a single-PK source.
        if (hasItem)
            foreach (var nav in M2MNavigationBuilder.For(entity, root))
                AddRest(symbols, routesClass, ns,
                    "GET " + basePath + "/{id}/" + nav.Name,
                    "M:N traversal — the related " + CSharpNaming.ModelClassName(nav.Target) + " rows");
    }

    private static void AddRest(List<ApiSymbol> symbols, string routesClass, string ns, string verbPath, string usage) =>
        symbols.Add(new ApiSymbol(verbPath, ApiSymbolKind.Rest, ns, verbPath, usage));

    // ----- templates ---------------------------------------------------------

    private ApiUnit BuildTemplateUnit(MetaData tmpl, MetaRoot root)
    {
        var ns = ResolveTemplateNamespace(tmpl);
        var name = tmpl.Name;
        var symbols = new List<ApiSymbol>();

        if (_applies.RenderHelper(tmpl, root))
        {
            var render = CSharpNaming.RenderHelperName(name);
            var returns = IsEmailKind(tmpl) ? "EmailDocument" : "string";
            symbols.Add(new ApiSymbol(
                render, ApiSymbolKind.Render, ns,
                $"static class {render}",
                "renders the output template against a typed payload",
                returns));
        }
        // PAYLOAD (request) — ADR-0056: the @payloadRef value object's own POCO, which
        // EntityGenerator emits in the value object's namespace, for ANY template subtype. The
        // template tier declares no copy of it, so the symbol names the POCO.
        if (PayloadShape(tmpl, root) is { } reqVo)
            symbols.Add(PayloadSymbol(reqVo, root, "the typed payload value object rendered INTO the template"));
        // ADR-0052: the inbound symbols belong to the RESPONDING PROMPT, not to an output.
        if (_applies.OutputPrompt(tmpl, root))
        {
            var prompt = CSharpNaming.ResponseFormatClassName(name);
            symbols.Add(new ApiSymbol(
                prompt, ApiSymbolKind.Prompt, ns,
                $"static class {prompt}",
                "builds the response-format prompt fragment"));
        }
        if (_applies.OutputParser(tmpl, root))
        {
            var parser = CSharpNaming.ParserClassName(name);
            symbols.Add(new ApiSymbol(
                parser, ApiSymbolKind.OutputParser, ns,
                $"static class {parser}",
                "parses a model reply back into the typed response shape"));

            // The RESPONSE value object the parser above returns — the @responseRef object's own
            // POCO (ADR-0056), not the @payloadRef one documented higher up. When both refs name
            // the same value object it is documented once.
            if (FindInbound.ResponseShape(root, tmpl) is { } inbound)
            {
                var res = PayloadSymbol(inbound.Vo, root, "the typed response value object a model reply is parsed into");
                if (!symbols.Any(sym => sym.Kind == ApiSymbolKind.Payload && sym.Name == res.Name && sym.Namespace == res.Namespace))
                    symbols.Add(res);
            }
        }

        return new ApiUnit(name, PackageOf(tmpl), "template", symbols);
    }

    /// <summary>The value object a template's <c>@payloadRef</c> resolves to (bound by the loader), or null.</summary>
    private static MetaData? PayloadShape(MetaData tmpl, MetaRoot root) =>
        ValueObjectNames.PayloadShapeOf(tmpl, TEMPLATE_ATTR_PAYLOAD_REF);

    /// <summary>A PAYLOAD symbol for a value object's POCO: its emitted name, in its own namespace.</summary>
    private ApiSymbol PayloadSymbol(MetaData vo, MetaRoot root, string usage)
    {
        var typeName = ValueObjectNames.TypeName(vo, root);
        return new ApiSymbol(
            typeName, ApiSymbolKind.Payload, ValueObjectNames.Namespace(vo, _config),
            $"class {typeName}", usage, Fields: PayloadFields(vo, root));
    }

    /// <summary>True when the template's effective <c>@kind</c> (default document) is <c>email</c>.
    /// ADR-0039: resolving — @kind may be inherited via an abstract template base.</summary>
    private static bool IsEmailKind(MetaData tmpl) =>
        tmpl.Attr(TEMPLATE_ATTR_KIND) is string v &&
        v.Equals(TEMPLATE_KIND_EMAIL, StringComparison.OrdinalIgnoreCase);

    // ----- field shapes -------------------------------------------------------

    // The entity's documented field shapes: one FieldShape per scalar/enum field the
    // entity generator maps, typed via the SAME CSharpNaming.ScalarFor / EnumTypeName the
    // generator uses, with required = @required-or-PK (CSharpNaming.IsRequired).
    private static IReadOnlyList<FieldShape> DtoFields(MetaObject entity)
    {
        var rows = new List<FieldShape>();
        foreach (var f in entity.Fields())
        {
            string type;
            string? note = null;
            if (CSharpNaming.ScalarFor(f.SubType) is { } scalar)
                type = scalar;
            else if (f.SubType == MetaObjects.Core.Field.FieldConstants.FIELD_SUBTYPE_ENUM)
            {
                type = CSharpNaming.EnumTypeName(entity, f);
                if (f.EffectiveEnumValues is { Count: > 0 } values)
                    note = "allowed: " + string.Join(" | ", values);
            }
            else
                continue; // object-typed fields are owned-type navs, not a documented scalar shape
            var required = CSharpNaming.IsRequired(entity, f);
            rows.Add(new FieldShape(f.Name, type, !required, NoteWithJsonName(f, note)));
        }
        return rows;
    }

    // A payload value object's documented field shapes: one row per field of its POCO, typed as
    // the entity generator types them (ADR-0056 — the POCO IS the payload type), optional unless
    // @required. An object field is documented by the value object it nests.
    private static IReadOnlyList<FieldShape> PayloadFields(MetaData vo, MetaRoot root)
    {
        var rows = new List<FieldShape>();
        foreach (var f in vo.Children().OfType<MetaField>())
        {
            string? note = null;
            string type;
            bool nestedRef = false;
            if (CSharpNaming.ScalarForField(f) is { } scalar)
                type = scalar;
            else if (f.SubType == MetaObjects.Core.Field.FieldConstants.FIELD_SUBTYPE_ENUM && vo is MetaObject owner)
            {
                type = CSharpNaming.EnumTypeName(owner, f);
                if (f.EffectiveEnumValues is { Count: > 0 } values)
                    note = "allowed: " + string.Join(" | ", values);
            }
            else if (ValueObjectNames.ResolveFieldRef(f, root) is { } nested)
            {
                type = ValueObjectNames.TypeName(nested, root);
                nestedRef = true;
            }
            else
                type = f.SubType;
            // A scalar or enum array is an IList<T> (the shape EF Core 8 on SQLite materializes); an array of value objects stays ICollection<T>.
            if (f.ResolvedIsArray()) type = nestedRef ? $"ICollection<{type}>" : $"IList<{type}>";
            rows.Add(new FieldShape(f.Name, type, !Fr010FieldMapping.IsRequired(f), NoteWithJsonName(f, note)));
        }
        return rows;
    }

    // A field whose JSON name is another shows both: the model name heads the row, the note says the other.
    private static string? NoteWithJsonName(MetaField f, string? note)
    {
        if (f.EffectiveJsonName == f.Name) return note;
        var json = $"JSON name: `{f.EffectiveJsonName}`";
        return note is null ? json : $"{json}; {note}";
    }

    // ----- namespace / package helpers ---------------------------------------

    // The unit's metadata PACKAGE (e.g. "acme::shop") — drives the doc-page layout path,
    // matching the shared cross-port manifest. NOT the C# namespace.
    private static string PackageOf(MetaData node) =>
        PackageBindingResolver.EffectivePackage(node) ?? "";

    // The symbol's display C# namespace, resolved the SAME way the generators resolve it.
    private string ResolveNamespace(MetaObject obj) =>
        ValueObjectNames.Namespace(obj, _config);

    // Template-emitted helpers land at the configured default namespace (the render/prompt/
    // parser generators all emit `namespace ctx.Config.Namespace`).
    private string ResolveTemplateNamespace(MetaData tmpl) => _config.Namespace;
}
