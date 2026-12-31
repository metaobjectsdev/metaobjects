// render-helper-generator — for each RENDERABLE template declaration (`template.output`
// AND `template.prompt`, since both render an outbound body — ADR-0052), emits a
// `<TemplateName>.render.cs` file declaring a static `<TemplateName>RenderHelper`
// class with a typed `Render(payload, provider)` entry point that wraps the
// EXISTING MetaObjects.Render `Renderer.Render(...)` engine — AND enforces the
// mustache↔payload-VO drift check (the EXISTING `Verify.Check`) at BUILD time.
//
// Two shapes keyed off @kind:
//   • document (default) → renders @textRef in @format → one string.
//   • email              → renders @subjectRef (text) + @htmlBodyRef (html)
//                           (+ optional @textBodyRef, text) → an EmailDocument.
//
// THE HEADLINE is the BUILD-TIME drift gate. BEFORE emitting, every referenced
// mustache (document: @textRef; email: subject + html (+ optional text) part-refs)
// is resolved through a FilesystemProvider rooted at the templateRoot ctor arg and
// run through Verify.Check. If a referenced text is unresolvable OR carries any
// NON-warning error (i.e. anything other than ERR_REQUIRED_SLOT_UNUSED — a
// `{{field}}` not on the payload VO produces ERR_VAR_NOT_ON_PAYLOAD), this THROWS
// (fails codegen), naming the template, the ref, the error code, and the offending
// field. This is what makes the build fail when a mustache references a field the
// payload VO doesn't declare.
//
// Reuse, not reimplementation: Renderer.Render (the emitted runtime call), Verify
// (the build-time gate), FilesystemProvider (build-time ref resolution), and
// EmailDocument (email return type). The payload field tree is walked from the VO
// the same way the other generators walk it — a nested field.object's @objectRef is
// resolved FQN-exact when fully-qualified (ADR-0041) else by short name (cross-port
// render-helper consensus: TS refMatchesObject / Java+Kotlin resolveNestedObjectRef),
// only recursing into object.value (SUBTYPE_VALUE) targets, cycle-guarded.
//
// The emitted <fieldTree> literal is baked into the RenderRequest.Verify argument
// so Renderer's runtime drift check matches the build-time gate that ran here.
//
// Skips (same contract as OutputParserGenerator / OutputPromptGenerator): missing
// @payloadRef, or a @payloadRef that doesn't resolve to an object.value or
// sourceless object.projection (#210).
//
// ADR-0056: the helper's payload parameter is the value object's own POCO, which
// EntityGenerator emits. This generator declares no payload type, so a run that wires it
// must also wire EntityGenerator (`entity`).
//
// Mirrors the TS port (render-helper-file.ts + templates/render-helper.ts) and the
// Java port (SpringRenderHelperGenerator). The drift message style matches exactly:
//   render-helper drift: template "<Name>" ref "<ref>" — <CODE>: {{<field>}} not on payload VO

using System.Text;
using MetaObjects.Codegen.Writer;
using MetaObjects.Meta;
using MetaObjects.Render;
using static MetaObjects.Shared.BaseTypes;
using static MetaObjects.Core.Field.FieldConstants;
using static MetaObjects.Core.Object.ObjectConstants;
using static MetaObjects.Template.TemplateConstants;

namespace MetaObjects.Codegen.Generators;

/// <summary>
/// Emits one <c>&lt;Template&gt;RenderHelper</c> class per renderable template
/// (<c>template.output</c> or <c>template.prompt</c>),
/// wrapping <see cref="Renderer"/> with a typed <c>Render(payload, provider)</c>
/// entry point and enforcing the mustache↔VO drift check (<see cref="Verify"/>) at
/// BUILD time. Construct with the on-disk template root the drift gate resolves each
/// referenced mustache against.
/// </summary>
public class RenderHelperGenerator : IGenerator
{
    /// <summary>
    /// The on-disk template resolver the build-time drift gate runs each referenced
    /// mustache through. <c>protected</c> so a subclass overriding <see cref="EmitHelper"/>
    /// (or the gate) can reuse the same provider.
    /// </summary>
    protected readonly FilesystemProvider _provider;

    /// <param name="templateRoot">
    /// On-disk template dir the build-time drift gate resolves each referenced
    /// mustache against (the same texts <see cref="Renderer"/> will resolve at
    /// runtime). Required — without it the drift gate cannot run.
    /// </param>
    public RenderHelperGenerator(string templateRoot)
    {
        if (string.IsNullOrEmpty(templateRoot))
            throw new ArgumentException(
                "RenderHelperGenerator requires a templateRoot (the on-disk template dir) for the build-time drift gate",
                nameof(templateRoot));
        _provider = new FilesystemProvider(templateRoot);
    }

    public virtual string Name => "render-helper-generator";

    public virtual IEnumerable<EmittedFile> Generate(GenContext ctx)
    {
        // ADR-0039: Children() — resolving root scan (behavior-identical; root has no super).
        // BOTH renderable subtypes: ADR-0052 makes the template axis DIRECTION, and a
        // template.prompt renders an outbound body exactly as a template.output does.
        // Filtering TEMPLATE_SUBTYPE_OUTPUT here left a prompt with no generated render
        // helper on this port at all.
        var outputs = ctx.Root.Children()
            .Where(c => IsRenderable(c) && ctx.Root.InScope(c))
            .OrderBy(t => t.Name, StringComparer.Ordinal)
            .ToList();

        var files = new List<EmittedFile>();
        foreach (var tmpl in outputs)
        {
            // ADR-0039: resolving — @payloadRef may be inherited via an abstract template base.
            if (tmpl.Attr(TEMPLATE_ATTR_PAYLOAD_REF) is not string payloadRef)
            {
                ctx.Warn($"{Name}: template.{tmpl.SubType} \"{tmpl.Name}\" missing @payloadRef — skipped.");
                continue;
            }
            // @payloadRef must resolve to an object.value or sourceless
            // object.projection (#210; same contract as the parser/prompt
            // generators). Its POCO, emitted by EntityGenerator, is the payload type.
            var vo = ValueObjectNames.PayloadShapeOf(tmpl, TEMPLATE_ATTR_PAYLOAD_REF);
            if (vo is null) continue;

            // EmitHelper runs the build-time drift gate first and THROWS (fails
            // codegen) on a mustache↔VO drift — intentionally NOT caught.
            files.Add(EmitHelper(tmpl, vo, payloadRef, ctx));
        }
        return files;
    }

    /// <summary>
    /// True iff <paramref name="node"/> is a template this generator renders. Both template
    /// subtypes render (ADR-0052 — the subtype axis is DIRECTION); only what comes back
    /// differs, and that inbound tier belongs to the parser / output-prompt generators. A
    /// prompt carries no <c>@kind</c>, so it takes the document branch and the email branch
    /// stays output-only.
    /// </summary>
    private static bool IsRenderable(MetaData node) =>
        node.Type == TYPE_TEMPLATE
        && (node.SubType == TEMPLATE_SUBTYPE_OUTPUT || node.SubType == TEMPLATE_SUBTYPE_PROMPT);

    /// <summary>
    /// True iff this generator emits a render helper for <paramref name="tmpl"/>: a
    /// renderable template whose <c>@payloadRef</c> resolves to a root-level
    /// <c>object.value</c> or sourceless <c>object.projection</c> (#210 — delegates to
    /// the widened <see cref="ValueObjectNames.ResolveValueObject"/>). Single source of truth shared by
    /// the generator loop AND the api-docs builder (so docs never claim a suppressed
    /// symbol).
    /// </summary>
    public static bool AppliesTo(MetaData tmpl, MetaRoot root)
    {
        if (!IsRenderable(tmpl)) return false;
        // ADR-0039: resolving — @payloadRef may be inherited via an abstract template base.
        if (tmpl.Attr(TEMPLATE_ATTR_PAYLOAD_REF) is not string) return false;
        return ValueObjectNames.PayloadShapeOf(tmpl, TEMPLATE_ATTR_PAYLOAD_REF) is not null;
    }

    protected virtual EmittedFile EmitHelper(MetaData tmpl, MetaData vo, string payloadRef, GenContext ctx)
    {
        var templateName = tmpl.Name;
        var helperClass = CSharpNaming.RenderHelperName(templateName);
        ctx.Claim($"the C# namespace {ctx.Config.Namespace}", helperClass, tmpl.ResolutionKey(), "rename one (a render helper is declared in the configured namespace, GenConfig.Namespace, whatever its package, "
            + "so the two packages do not keep them apart)");
        // ADR-0056: the payload type IS the value object's own POCO (EntityGenerator), named the
        // way every generator names it. The raw @payloadRef is not a type name: it may be an FQN.
        var payloadType = ValueObjectNames.TypeRef(vo, ctx.Root, ctx.Config, ctx.Config.Namespace);

        // Payload field tree — reused by the build-time gate AND baked into the
        // emitted RenderRequest.Verify so the runtime check matches the gate.
        var fields = DerivePayloadFieldTree(vo, new HashSet<string>(StringComparer.Ordinal));
        var ft = FieldTreeLiteral(fields);
        var providedClosure = ProvidedPayloadClosure(vo);
        var payloadArg = providedClosure.Count > 0 ? $"{PayloadMapperName(vo, ctx.Root)}(payload)" : "payload";

        // ADR-0039: resolving — @kind may be inherited via an abstract template base.
        var kind = (tmpl.Attr(TEMPLATE_ATTR_KIND) as string ?? TEMPLATE_KIND_DEFAULT).ToLowerInvariant();

        var w = new CsWriter();
        // The header comments, then `#nullable enable`, sit above the namespace; this file has no usings.
        w.Line("// <auto-generated/>");
        w.Line("// Generated by MetaObjects render-helper-generator. " + CsWriter.GeneratedNote);
        w.Line("// Typed render helper wrapping the render engine; the payload field tree is");
        w.Line("// baked into the RenderRequest so the runtime drift check matches the build-time gate.");
        w.Line("#nullable enable");
        w.Blank();
        w.Line($"namespace {ctx.Config.Namespace};");
        w.Blank();
        w.Line($"/// <summary>Typed render helper for the <c>{templateName}</c> template.{tmpl.SubType}.</summary>");
        using (w.Braced($"public static class {helperClass}"))
        {
            if (kind == TEMPLATE_KIND_EMAIL)
            {
                // ADR-0039: resolving — email part-refs may be inherited via an abstract template base.
                var subjectRef = tmpl.Attr(TEMPLATE_ATTR_SUBJECT_REF) as string;
                var htmlBodyRef = tmpl.Attr(TEMPLATE_ATTR_HTML_BODY_REF) as string;
                var textBodyRef = tmpl.Attr(TEMPLATE_ATTR_TEXT_BODY_REF) as string;
                if (subjectRef is null)
                    throw new ModelRefusedException($"template.output \"{templateName}\" (email) missing @subjectRef");
                if (htmlBodyRef is null)
                    throw new ModelRefusedException($"template.output \"{templateName}\" (email) missing @htmlBodyRef");

                // BUILD-TIME drift gate — every email part-ref is resolved + verified.
                GateRef(templateName, subjectRef, fields);
                GateRef(templateName, htmlBodyRef, fields);
                if (textBodyRef is not null) GateRef(templateName, textBodyRef, fields);

                w.Line($"/// <summary>Render the {templateName} email (subject + html body{(textBodyRef is not null ? " + text body" : "")}) from a typed {payloadType} payload.</summary>");
                w.Line($"public static global::MetaObjects.Render.EmailDocument Render({payloadType} payload, global::MetaObjects.Render.IProvider provider) =>");
                using (w.Hanging())
                {
                    w.Line("new global::MetaObjects.Render.EmailDocument(");
                    using (w.Hanging())
                    {
                        w.Line($"global::MetaObjects.Render.Renderer.Render(new global::MetaObjects.Render.RenderRequest {{ Ref = {Quote(subjectRef)}, Payload = {payloadArg}, Provider = provider, Format = \"text\", Verify = {ft} }}),");
                        w.Line($"global::MetaObjects.Render.Renderer.Render(new global::MetaObjects.Render.RenderRequest {{ Ref = {Quote(htmlBodyRef)}, Payload = {payloadArg}, Provider = provider, Format = \"html\", Verify = {ft} }}),");
                        if (textBodyRef is not null)
                            w.Line($"global::MetaObjects.Render.Renderer.Render(new global::MetaObjects.Render.RenderRequest {{ Ref = {Quote(textBodyRef)}, Payload = {payloadArg}, Provider = provider, Format = \"text\", Verify = {ft} }}));");
                        else
                            w.Line("null);");
                    }
                }
            }
            else
            {
                // ADR-0039: resolving — @textRef/@format may be inherited via an abstract template base.
                var textRef = tmpl.Attr(TEMPLATE_ATTR_TEXT_REF) as string;
                if (textRef is null)
                    throw new ModelRefusedException($"template.output \"{templateName}\" (document) missing @textRef");
                var format = tmpl.Attr(TEMPLATE_ATTR_FORMAT) as string ?? TEMPLATE_FORMAT_DEFAULT;
                var maxChars = MaxCharsOf(tmpl);

                // BUILD-TIME drift gate.
                GateRef(templateName, textRef, fields);

                var maxCharsArg = maxChars is not null ? $", MaxChars = {maxChars}" : "";
                w.Line($"/// <summary>Render the {templateName} document from a typed {payloadType} payload.</summary>");
                w.Line($"public static string Render({payloadType} payload, global::MetaObjects.Render.IProvider provider) =>");
                using (w.Hanging())
                    w.Line($"global::MetaObjects.Render.Renderer.Render(new global::MetaObjects.Render.RenderRequest {{ Ref = {Quote(textRef)}, Payload = {payloadArg}, Provider = provider, Format = {Quote(format)}, Verify = {ft}{maxCharsArg} }});");
            }
            if (providedClosure.Count > 0)
            {
                var closureKeys = providedClosure.Select(v => v.ResolutionKey()).ToHashSet(StringComparer.Ordinal);
                foreach (var node in providedClosure)
                {
                    w.Blank();
                    WriteProvidedPayloadMapper(w, node, closureKeys, ctx);
                }
            }
        }
        return new EmittedFile(OutputPaths.Of(tmpl, ctx, $"{templateName}.render.cs"), w.ToString()) { SourceNode = tmpl.ResolutionKey() };
    }

    // Hand-written @provided value objects carry no [JsonPropertyName] attributes, so
    // PayloadAccessors would look up their C# property names case-sensitively instead of the
    // metadata field names the template uses (`{{amount}}` vs `Amount`). Projecting the
    // @provided payload graph into wire-keyed dictionaries lets plain PascalCase classes render
    // cleanly without requiring attributes or changing output for non-@provided payloads.
    private static List<MetaData> ProvidedPayloadClosure(MetaData rootVo)
    {
        var memo = new Dictionary<string, bool>(StringComparer.Ordinal);
        bool NeedsMapper(MetaData node, HashSet<string> stack)
        {
            var key = node.ResolutionKey();
            if (memo.TryGetValue(key, out var cached)) return cached;
            if (!stack.Add(key)) return false;
            // Templates always reference logical model field names (ADR-0079); a generated VO
            // carrying @jsonName puts [JsonPropertyName("<jsonName>")] on its POCO, so without a
            // model-keyed projection PayloadAccessors would key the Mustache context by @jsonName.
            var needs = ValueObjectNames.IsProvided(node)
                || node.Children().OfType<MetaField>().Any(f => f.JsonName is not null);
            foreach (var f in node.Children().Where(c => c.Type == TYPE_FIELD))
            {
                if ((f.SubType == FIELD_SUBTYPE_OBJECT || f.SubType == FIELD_SUBTYPE_MAP) && f.Attr(FIELD_ATTR_OBJECT_REF) is string)
                {
                    var target = global::MetaObjects.NamingRefs.RefTarget(f, FIELD_ATTR_OBJECT_REF);
                    if (target is not null && target.SubType == OBJECT_SUBTYPE_VALUE && NeedsMapper(target, stack))
                        needs = true;
                }
            }
            stack.Remove(key);
            memo[key] = needs;
            return needs;
        }

        if (!NeedsMapper(rootVo, new HashSet<string>(StringComparer.Ordinal))) return [];

        var seen = new HashSet<string>(StringComparer.Ordinal);
        var result = new List<MetaData>();
        void Collect(MetaData node)
        {
            var key = node.ResolutionKey();
            if (!memo.GetValueOrDefault(key) || !seen.Add(key)) return;
            result.Add(node);
            foreach (var f in node.Children().Where(c => c.Type == TYPE_FIELD))
            {
                if ((f.SubType == FIELD_SUBTYPE_OBJECT || f.SubType == FIELD_SUBTYPE_MAP) && f.Attr(FIELD_ATTR_OBJECT_REF) is string)
                {
                    var target = global::MetaObjects.NamingRefs.RefTarget(f, FIELD_ATTR_OBJECT_REF);
                    if (target is not null && target.SubType == OBJECT_SUBTYPE_VALUE) Collect(target);
                }
            }
        }
        Collect(rootVo);
        return result;
    }

    private static string PayloadMapperName(MetaData vo, MetaData root) =>
        $"ToRenderPayload_{ValueObjectNames.MemberKey(vo, root)}";

    private static void WriteProvidedPayloadMapper(
        CsWriter w, MetaData vo, HashSet<string> mappedKeys, GenContext ctx)
    {
        var typeRef = ValueObjectNames.TypeRef(vo, ctx.Root, ctx.Config, ctx.Config.Namespace);
        var mapper = PayloadMapperName(vo, ctx.Root);
        w.Line($"private static global::System.Collections.Generic.Dictionary<string, object?>? {mapper}({typeRef}? v) =>");
        using (w.Hanging())
        {
            w.Line("v is null ? null : new global::System.Collections.Generic.Dictionary<string, object?>(global::System.StringComparer.Ordinal)");
            using (w.Block("{", "};"))
            {
                foreach (var f in vo.Children().OfType<MetaField>())
                {
                    var prop = CSharpNaming.PropertyName(f, ctx.Config);
                    string valExpr = $"v.{prop}";
                    if ((f.SubType == FIELD_SUBTYPE_OBJECT || f.SubType == FIELD_SUBTYPE_MAP) && f.Attr(FIELD_ATTR_OBJECT_REF) is string)
                    {
                        var target = global::MetaObjects.NamingRefs.RefTarget(f, FIELD_ATTR_OBJECT_REF);
                        if (target is not null && target.SubType == OBJECT_SUBTYPE_VALUE && mappedKeys.Contains(target.ResolutionKey()))
                        {
                            var childMapper = PayloadMapperName(target, ctx.Root);
                            valExpr = f.SubType == FIELD_SUBTYPE_MAP
                                ? $"v.{prop} is null ? null : global::System.Linq.Enumerable.ToDictionary(v.{prop}, kv => kv.Key, kv => (object?){childMapper}(kv.Value))"
                                : f.ResolvedIsArray()
                                    ? $"v.{prop} is null ? null : global::System.Linq.Enumerable.ToList(global::System.Linq.Enumerable.Select(v.{prop}, {childMapper}))"
                                    : $"{childMapper}(v.{prop})";
                        }
                    }
                    w.Line($"[{Quote(f.Name)}] = {valExpr},");
                }
            }
        }
    }

    // -------------------------------------------------------------------------
    // Build-time drift gate
    // -------------------------------------------------------------------------

    /// <summary>
    /// Run the build-time drift gate for one referenced mustache. THROWS (fails
    /// codegen) when the ref is unresolvable OR <see cref="Verify.Check"/> reports a
    /// non-warning error. Warnings (<see cref="Verify.ERR_REQUIRED_SLOT_UNUSED"/>)
    /// are tolerated. Matches the TS/Java message style exactly.
    /// </summary>
    private void GateRef(string templateName, string reference, IReadOnlyList<PayloadField> fields)
    {
        var text = _provider.Resolve(reference);
        if (text is null)
            throw new ModelRefusedException(
                $"render-helper drift: template \"{templateName}\" ref \"{reference}\" — unresolved (provider returned no text)");

        var opts = new VerifyOptions { Provider = _provider };
        foreach (var e in Verify.Check(text, fields, opts))
        {
            if (e.Code == Verify.ERR_REQUIRED_SLOT_UNUSED) continue; // warning
            throw new ModelRefusedException(
                $"render-helper drift: template \"{templateName}\" ref \"{reference}\" — {e.Code}: {{{{{e.Path}}}}} not on payload VO");
        }
    }

    // -------------------------------------------------------------------------
    // Payload field-tree walk — nested @objectRef read from the target the loader
    // bound (ADR-0059 R7), never re-resolved by name. Object-ref
    // fields recurse into their target object.value (SUBTYPE_VALUE only); a `seen` set
    // guards reference cycles.
    // -------------------------------------------------------------------------

    private static IReadOnlyList<PayloadField> DerivePayloadFieldTree(
        MetaData vo, HashSet<string> seen)
    {
        if (vo is null || !seen.Add(vo.ResolutionKey())) return [];
        var fields = new List<PayloadField>();
        foreach (var f in vo.Children().Where(c => c.Type == TYPE_FIELD))
        {
            // ADR-0039: ResolvedIsArray() — the effective array-ness — is the one fact Verify's
            // positional-accessor rule needs to tell an array-of-objects/array-of-scalars
            // section from a single-object/scalar one (both carry child Fields for the object
            // case; only IsArray tells them apart).
            var isArray = f.ResolvedIsArray();
            if (f.SubType == FIELD_SUBTYPE_OBJECT &&
                // ADR-0039: resolving — @objectRef may be inherited via extends (TS reads f.attr).
                f.Attr(FIELD_ATTR_OBJECT_REF) is string)
            {
                var target = global::MetaObjects.NamingRefs.RefTarget(f, FIELD_ATTR_OBJECT_REF);
                if (target is not null && target.SubType == OBJECT_SUBTYPE_VALUE)
                {
                    var children = DerivePayloadFieldTree(target, new HashSet<string>(seen, StringComparer.Ordinal));
                    fields.Add(new PayloadField(f.Name, children, isArray));
                    continue;
                }
            }
            fields.Add(new PayloadField(f.Name, IsArray: isArray));
        }
        return fields;
    }

    /// <summary>
    /// Emit a <c>IReadOnlyList&lt;PayloadField&gt;</c> as a deterministic C# array
    /// literal: <c>new PayloadField[] { new PayloadField("name"),
    /// new PayloadField("nested", new PayloadField[] { ... }) }</c>. An empty tree
    /// emits <c>new global::MetaObjects.Render.PayloadField[] { }</c>. The array flag is
    /// emitted ONLY when true (<c>IsArray: true</c>), so a helper with no array field in
    /// its payload stays byte-identical to before this flag existed.
    /// </summary>
    private static string FieldTreeLiteral(IReadOnlyList<PayloadField> fields)
    {
        var sb = new StringBuilder("new global::MetaObjects.Render.PayloadField[] { ");
        for (int i = 0; i < fields.Count; i++)
        {
            if (i > 0) sb.Append(", ");
            var f = fields[i];
            var arrayArg = f.IsArray ? ", IsArray: true" : "";
            if (f.Fields is not null)
                sb.Append($"new global::MetaObjects.Render.PayloadField({Quote(f.Name)}, {FieldTreeLiteral(f.Fields)}{arrayArg})");
            else
                sb.Append($"new global::MetaObjects.Render.PayloadField({Quote(f.Name)}{arrayArg})");
        }
        sb.Append(" }");
        return sb.ToString();
    }

    // -------------------------------------------------------------------------
    // Local helpers
    // -------------------------------------------------------------------------

    /// <summary>Resolve @maxChars as an int, or null when absent/blank/non-numeric.
    /// ADR-0039: resolving — @maxChars may be inherited via an abstract template base.</summary>
    private static int? MaxCharsOf(MetaData tmpl)
    {
        var v = tmpl.Attr(TEMPLATE_ATTR_MAX_CHARS);
        return v switch
        {
            int i => i,
            long l => (int)l,
            string s when int.TryParse(s, out var n) => n,
            _ => null,
        };
    }

    private static string Quote(string s) =>
        "\"" + s.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"";
}
