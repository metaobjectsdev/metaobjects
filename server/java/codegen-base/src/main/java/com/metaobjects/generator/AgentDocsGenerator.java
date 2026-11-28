package com.metaobjects.generator;

// Eject note (ADR-0034 Amendment 8): `mvn metaobjects:eject -Dnames=agent-docs` copies this file.
// What there is to emit (the page data) and the templates stay in com.metaobjects.docs.pages and on the
// classpath, so the copy can change where the pages go and how they are laid out, and a project that wants
// other page text puts a same-path template earlier on the classpath or names a `templateDir`.
import com.google.gson.JsonObject;
import com.metaobjects.config.MigrateSettings;
import com.metaobjects.config.SourceResolver;
import com.metaobjects.docs.pages.DocsPagesEmitter;
import com.metaobjects.docsview.DocsView;
import com.metaobjects.generator.FileEmittingGenerator;
import com.metaobjects.loader.MetaDataLoader;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * {@code agent-docs}: pages written for a coding agent working in the project, rendered from the
 * shared {@code templates/agent/} Mustache pages over the model's docs view: {@code agent/requirements.md}
 * (the node index and the ledger) and the model-only {@code agent/schema.md} (tables, views,
 * relationships and enums, without the SQL types, defaults, indexes and checks the model cannot know).
 * {@code agent/ui.md} stays a TypeScript page. No requirement, no requirement page; no table and no
 * view, no schema page.
 *
 * <p>Args: {@code outputDir} (required), {@code subDir} (the directory under it the pages land in,
 * default {@code agent}; empty writes them at its root) and {@code templateDir} (a directory holding
 * {@code agent/<page>.mustache} and {@code requirements/<page>.mustache} overrides). The schema page says to change the schema with
 * {@code meta migrate} when the project's {@code .metaobjects/config.json} sets {@code migrate.dialect}.
 * Give it an {@code outputDir} that holds generated files only.</p>
 */
public class AgentDocsGenerator extends FileEmittingGenerator {

    /** Arg: the directory under {@code outputDir} the pages land in, in place of {@code agent}. */
    public static final String ARG_SUB_DIR = "subDir";

    /** Arg: a directory holding {@code agent/<page>.mustache} that win over the packaged templates. */
    public static final String ARG_TEMPLATE_DIR = "templateDir";

    @Override
    protected List<EmittedFile> generate(MetaDataLoader loader) {
        String subDir = getArg(ARG_SUB_DIR, DocsPagesEmitter.DEFAULT_AGENT_DIR);
        Path templateDir = hasArg(ARG_TEMPLATE_DIR) ? Path.of(getArg(ARG_TEMPLATE_DIR)) : null;
        JsonObject view = DocsView.build(loader.getRoot());
        List<EmittedFile> files = new ArrayList<>();
        for (Map.Entry<String, String> page : DocsPagesEmitter.agentPages(view, choseMigrateDialect(loader), subDir, templateDir,
                DocsPagesEmitter.inLedger(loader), DocsPagesEmitter.inScope(loader)).entrySet()) {
            files.add(new EmittedFile(page.getKey(), page.getValue()));
        }
        return files;
    }

    /** The project chose a {@code meta migrate} dialect: its config sets {@code migrate.dialect}. */
    private static boolean choseMigrateDialect(MetaDataLoader loader) {
        MigrateSettings settings = MigrateSettings.of(loader.getRoot());
        if (settings.getDialect() != null) return true;
        if (loader.getSourceURIs() == null) return false;
        Optional<MigrateSettings> found = SourceResolver.discoverMigrateSettings(loader.getSourceURIs());
        return found.isPresent() && found.get().getDialect() != null;
    }
}
