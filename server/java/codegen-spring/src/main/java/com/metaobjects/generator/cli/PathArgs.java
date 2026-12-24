package com.metaobjects.generator.cli;

import com.metaobjects.generator.GeneratorBase;
import com.metaobjects.generator.SharedModelGenerator;
import com.metaobjects.generator.direct.MultiFileDirectGeneratorBase;
import com.metaobjects.generator.spring.SpringRenderHelperGenerator;
import com.metaobjects.generator.template.TemplateScopeGenerator;

import java.util.Set;

/**
 * The generator args that name a filesystem path. Both Java runners resolve a relative one against
 * the project ({@code mvn metaobjects:generate} against the module basedir, the {@code cli} jar
 * against {@code --project}): left alone, the JVM resolves it against the shell's working directory.
 */
public final class PathArgs {

    private PathArgs() {
    }

    /** Args holding one path. Kotlin's render helper reads the same key as Spring's
     *  ({@code KotlinRenderHelperGenerator.ARG_TEMPLATE_ROOT}). */
    public static final Set<String> SINGLE = Set.of(
            GeneratorBase.ARG_OUTPUTDIR,
            MultiFileDirectGeneratorBase.ARG_FINALOUTPUTDIR,
            TemplateScopeGenerator.ARG_TEMPLATES_DIR,
            SpringRenderHelperGenerator.ARG_TEMPLATE_ROOT);

    /** Args holding a comma-separated list of paths, resolved element by element (the shared-model
     *  generator's {@code files}). */
    public static final Set<String> LISTS = Set.of(SharedModelGenerator.ARG_FILES);
}
