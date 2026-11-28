package com.metaobjects.generator;

// Eject note (ADR-0034 Amendment 8): `mvn metaobjects:eject -Dnames=requirements` copies this file.
// What there is to emit (the page data) and the template stay in com.metaobjects.docs.pages and on the
// classpath, so the copy can change where the page goes and how it is laid out, and a project that wants
// other page text puts a same-path template earlier on the classpath or names a `templateDir`.
import com.google.gson.JsonObject;
import com.metaobjects.docs.pages.DocsPagesEmitter;
import com.metaobjects.docsview.DocsView;
import com.metaobjects.generator.FileEmittingGenerator;
import com.metaobjects.loader.MetaDataLoader;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * {@code requirements}: the requirement ledger as {@code requirements.toon}, for tools, rendered from
 * the shared {@code templates/requirements/} Mustache page over the model's docs view. People read the
 * ledger in the explorer ({@code docs-site}). A model that declares no {@code requirement.*} node
 * gets no file.
 *
 * <p>Args: {@code outputDir} (required), {@code subDir} (where under it the page lands, default empty:
 * the root) and {@code templateDir} (a directory holding {@code requirements/<page>.mustache}
 * overrides). Give it an {@code outputDir} that holds generated files only.</p>
 */
public class RequirementsGenerator extends FileEmittingGenerator {

    /** Arg: where under {@code outputDir} the page lands. */
    public static final String ARG_SUB_DIR = "subDir";

    /** Arg: a directory holding {@code requirements/<page>.mustache} that win over the packaged templates. */
    public static final String ARG_TEMPLATE_DIR = "templateDir";

    @Override
    protected List<EmittedFile> generate(MetaDataLoader loader) {
        String subDir = getArg(ARG_SUB_DIR, "");
        Path templateDir = hasArg(ARG_TEMPLATE_DIR) ? Path.of(getArg(ARG_TEMPLATE_DIR)) : null;
        JsonObject view = DocsView.build(loader.getRoot());
        List<EmittedFile> files = new ArrayList<>();
        for (Map.Entry<String, String> page : DocsPagesEmitter.requirementsPages(view, subDir, templateDir, inLedger(loader)).entrySet()) {
            files.add(new EmittedFile(page.getKey(), page.getValue()));
        }
        return files;
    }

    /**
     * The requirements this project's ledger counts: its own, and a dependency's only when
     * {@code requirements.inherit} names that dependency's package ({@code DependencySet#inLedger}).
     */
    static java.util.function.Predicate<String> inLedger(MetaDataLoader loader) {
        com.metaobjects.config.DependencySet deps = loader.getRoot().getDependencySet();
        return deps.isEmpty() ? null : deps::inLedger;
    }
}
