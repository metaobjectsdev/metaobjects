package com.metaobjects.generator.spring;

// Eject note (ADR-0034, JVM eject design): these siblings stay in
// com.metaobjects.generator.spring when this generator is copied out via
// `mvn metaobjects:eject` and its own package is renamed — an explicit import, not
// same-package bare-name resolution, is what keeps the ejected copy compiling.
import com.metaobjects.generator.util.GeneratorUtil;
import com.metaobjects.generator.spring.SpringJavaWriter;
import com.metaobjects.generator.spring.FindInbound;
import com.metaobjects.generator.spring.OutputFormatSpecEmitter;
import com.metaobjects.generator.spring.SpringNaming;

import com.metaobjects.MetaData;
import com.metaobjects.generator.GeneratorException;
import com.metaobjects.generator.GeneratorIOWriter;
import com.metaobjects.generator.direct.MultiFileDirectGeneratorBase;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.object.MetaObject;
import com.metaobjects.template.MetaTemplate;
import com.metaobjects.template.TemplateConstants;

import java.io.IOException;
import java.io.OutputStream;
import java.io.PrintWriter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import com.metaobjects.generator.util.GeneratedFileWriter;

/**
 * Generator: one {@code <TemplateShortName>ResponseFormat} Java class per RESPONDING
 * {@code template.prompt} declaration (ADR-0052 — one carrying {@code @responseRef};
 * the reply's syntax comes from {@code @responseFormat}, never {@code @format}, which is
 * the syntax of the rendered prompt BODY), emitting a static
 * {@code renderFormat()} / {@code renderFormat(PromptOverrides)}
 * pair backed by {@code OutputFormatRenderer} from the {@code metaobjects-render} module.
 *
 * <p>FR-010 Plan 3 — the Java prompt-fragment codegen. Mirrors the structure of
 * {@link SpringOutputParserGenerator}: same base class, same package derivation,
 * same stable-name-order iteration, same {@code @payloadRef} resolution, same
 * defensive skip rules.
 *
 * <p>Emitted class shape:
 * <pre>
 *   // GENERATED — DO NOT EDIT — output-format prompt for template.output `AnswerOutput`
 *   package acme.ai.prompts;
 *
 *   public final class AnswerOutputPrompt {
 *
 *       private static final com.metaobjects.render.prompt.OutputFormatSpec SPEC = ...;
 *
 *       private AnswerOutputPrompt() { /* no instances *&#47; }
 *
 *       /** The output-format instruction fragment. *&#47;
 *       public static String renderFormat() {
 *           return com.metaobjects.render.prompt.OutputFormatRenderer.render(
 *               SPEC, com.metaobjects.render.prompt.PromptOverrides.none());
 *       }
 *
 *       public static String renderFormat(com.metaobjects.render.prompt.PromptOverrides overrides) {
 *           return com.metaobjects.render.prompt.OutputFormatRenderer.render(SPEC, overrides);
 *       }
 *   }
 * </pre>
 *
 * <p>Skips:
 * <ul>
 *   <li>{@code template.output} nodes — outbound only; nothing instructs a model.</li>
 *   <li>A {@code template.prompt} with no {@code @responseRef}.</li>
 *   <li>A {@code @responseRef} that does not resolve to a payload target.</li>
 * </ul>
 *
 * <p>The {@code SPEC}'s {@code rootName} is the response value object's short name
 * (e.g. {@code "AnswerOutputPayload"}), the rule the TS and C# ports use (ADR-0056).
 *
 * <p>Args:
 * <ul>
 *   <li>{@code outputDir} (required): output directory root.</li>
 * </ul>
 */
public class SpringOutputPromptGenerator extends MultiFileDirectGeneratorBase<MetaObject> {

    @Override
    protected Class<MetaObject> getFilterClass() {
        return MetaObject.class;
    }

    @Override
    public void execute(MetaDataLoader loader) {
        parseArgs();
        Path outRoot = Paths.get(outDir.getAbsolutePath());

        // ADR-0052: the direction rule lives in FindInbound, never re-derived here.
        for (MetaTemplate tmpl : FindInbound.inboundTemplates(loader)) {
            emit(tmpl, loader, outRoot);
        }
    }

    /**
     * True iff this generator emits a response-format prompt fragment for {@code node}:
     * a {@code template.prompt} whose {@code @responseRef} resolves (against
     * {@code loader}) to an {@code object.value}. Single source of truth shared by the
     * generator loop AND the api-docs builder.
     *
     * <p>ADR-0052/0053: the gate is {@code @responseRef} PRESENCE, not a format value.
     * The old {@code @format ∈ {json,xml}} gate read the syntax of the OUTBOUND body to
     * decide whether to instruct the model about the syntax of its REPLY — so a
     * text-bodied prompt asking for a JSON answer, the common case, got no fragment at
     * all. Both formats now get one; {@code @responseFormat} only selects which.
     */
    public static boolean appliesTo(MetaData node, MetaDataLoader loader) {
        return FindInbound.isInbound(node, loader);
    }

    protected void emit(MetaTemplate template, MetaDataLoader loader, Path outRoot) {
        FindInbound.InboundShape shape = FindInbound.responseShape(loader, template);
        if (shape == null) {
            return; // no @responseRef, or it does not resolve to a VO
        }
        MetaObject payloadVo = shape.vo();

        String[] split = SpringNaming.splitFqn(template.getName());
        String templatePkg = split[0];
        String templateShort = split[1];
        String outPkg = SpringNaming.promptsPackage(templatePkg);
        String promptClass = SpringNaming.responseFormatName(templateShort);
        // ADR-0052: the fragment describes the RESPONSE shape — never the @payloadRef one, which
        // types the request. ADR-0056: its root name is the response value object's short name,
        // the rule the TS and C# ports already use.
        String rootName = SpringNaming.splitFqn(payloadVo.getName())[1];
        String specLiteral = OutputFormatSpecEmitter.specLiteral(payloadVo, template, rootName);

        SpringJavaWriter w = new SpringJavaWriter();
        w.header("// GENERATED — DO NOT EDIT — response-format fragment for template.prompt `" + template.getName() + "`", "// " + GeneratorUtil.EDIT_NOTE);
        if (!outPkg.isEmpty()) w.packageName(outPkg);
        for (String fqn : List.of("com.metaobjects.render.prompt.OutputFormatSpec",
                "com.metaobjects.render.prompt.OutputFormatRenderer", "com.metaobjects.render.prompt.PromptField",
                "com.metaobjects.render.prompt.PromptOverrides", "com.metaobjects.render.prompt.PromptStyle",
                "com.metaobjects.render.extract.FieldKind", "com.metaobjects.render.extract.Format")) {
            w.use(fqn);
        }
        w.line("/** Response-format prompt fragment for the `" + templateShort + "` template.prompt. */");
        try (var cls = w.block("public final class " + promptClass + " {")) {
            w.line("private static final OutputFormatSpec SPEC =");
            w.deeper(1, () -> w.line(specLiteral + ";"));
            w.blank();
            w.line("private " + promptClass + "() { /* no instances */ }");
            w.blank();
            writeRenderFormat(w);
        }

        try {
            Path outFile = outRoot.resolve(outPkg.replace('.', '/')).resolve(promptClass + ".java");
            GeneratedFileWriter.write(outFile, w.toString(), template);
        } catch (IOException e) {
            throw new GeneratorException(
                "failed writing " + promptClass + ".java for template " + template.getName() + ": " + e, e);
        }
    }

    /** The two {@code renderFormat} overloads, with and without caller overrides. */
    protected void writeRenderFormat(SpringJavaWriter w) {
        w.text("""
            /** The output-format instruction fragment ("produce your answer like this"). */
            public static String renderFormat() {
                return OutputFormatRenderer.render(SPEC, PromptOverrides.none());
            }

            public static String renderFormat(PromptOverrides overrides) {
                return OutputFormatRenderer.render(SPEC, overrides);
            }
            """);
    }

    /**
     * Resolve a canonical {@code @payloadRef} value to its {@code object.value} target
     * exactly (ADR-0059 R7), through {@link SpringNaming#resolveValueObjectRef}. Prefer
     * {@link SpringNaming#payloadTarget} on the template node, which returns the target the
     * loader bound. {@code referrerPkg} is ignored.
     */
    protected static MetaObject resolveValueObject(MetaDataLoader loader, String ref, String referrerPkg) {
        return SpringNaming.resolveValueObjectRef(loader, ref, referrerPkg);
    }

    // === MultiFileDirectGeneratorBase abstract-method stubs ====================
    @Override
    protected void writeSingleFile(MetaObject md, GeneratorIOWriter<?> writer) { /* unused */ }

    @Override
    @SuppressWarnings({ "unchecked", "rawtypes" })
    protected <T extends GeneratorIOWriter> T getSingleWriter(
            MetaDataLoader loader, MetaObject md, PrintWriter pw) {
        return null;
    }

    @Override
    @SuppressWarnings({ "unchecked", "rawtypes" })
    protected <T extends GeneratorIOWriter> T getFinalWriter(
            MetaDataLoader loader, OutputStream out) {
        return null;
    }

    @Override
    protected void writeFinalFile(Collection<MetaObject> metadata, GeneratorIOWriter<?> writer) { /* none */ }

    @Override
    protected String getSingleOutputFilePath(MetaObject md) {
        return SpringNaming.splitFqn(md.getName())[0].replace('.', '/');
    }

    @Override
    protected String getSingleOutputFilename(MetaObject md) {
        return SpringNaming.responseFormatName(SpringNaming.splitFqn(md.getName())[1]) + ".java";
    }
}
