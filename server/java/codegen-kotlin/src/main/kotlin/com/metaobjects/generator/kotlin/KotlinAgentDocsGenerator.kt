package com.metaobjects.generator.kotlin

import com.metaobjects.config.MigrateSettings
import com.metaobjects.config.SourceResolver
import com.metaobjects.docs.pages.DocsPagesEmitter
import com.metaobjects.docsview.DocsView
import com.metaobjects.generator.FileEmittingGenerator
import com.metaobjects.generator.FileEmittingGenerator.EmittedFile
import com.metaobjects.loader.MetaDataLoader
import java.nio.file.Path

/**
 * `agent-docs`: pages written for a coding agent working in the project, rendered from the shared
 * `templates/agent/` Mustache pages over the model's docs view: `agent/requirements.md` (the node index and
 * the ledger) and the model-only `agent/schema.md`. The Kotlin sibling of the JVM `AgentDocsGenerator`: the
 * pages are language-neutral, so both write identical bytes. `agent/ui.md` stays a TypeScript page. No
 * requirement, no requirement page; no table and no view, no schema page.
 *
 * This file decides where the pages go; what there is to emit (the page data) and the templates stay in the
 * package, so a copy (`mvn metaobjects:eject`) can lay the pages out differently, and a project that wants
 * other page text puts a same-path template earlier on the classpath or names a `templateDir`. The schema
 * page says to change the schema with `meta migrate` when the project's `.metaobjects/config.json` sets
 * `migrate.dialect`.
 *
 * Args: `outputDir` (required), `subDir` (the directory under it the pages land in, default `agent`; empty
 * writes them at its root) and `templateDir` (a directory holding `agent/<page>.mustache` and `requirements/<page>.mustache` overrides).
 */
open class KotlinAgentDocsGenerator : FileEmittingGenerator() {

    override fun generate(loader: MetaDataLoader): List<EmittedFile> {
        val subDir = getArg(ARG_SUB_DIR, DocsPagesEmitter.DEFAULT_AGENT_DIR)
        val templateDir: Path? = if (hasArg(ARG_TEMPLATE_DIR)) Path.of(getArg(ARG_TEMPLATE_DIR)) else null
        val view = DocsView.build(loader.root)
        return DocsPagesEmitter.agentPages(view, choseMigrateDialect(loader), subDir, templateDir,
            DocsPagesEmitter.inLedger(loader), DocsPagesEmitter.inScope(loader))
            .map { (path, content) -> EmittedFile(path, content) }
    }

    /** The project chose a `meta migrate` dialect: its config sets `migrate.dialect`. */
    private fun choseMigrateDialect(loader: MetaDataLoader): Boolean {
        if (MigrateSettings.of(loader.root).dialect != null) return true
        val uris = loader.sourceURIs ?: return false
        val found = SourceResolver.discoverMigrateSettings(uris)
        return found.isPresent && found.get().dialect != null
    }

    companion object {
        const val ARG_SUB_DIR = "subDir"
        const val ARG_TEMPLATE_DIR = "templateDir"
    }
}
