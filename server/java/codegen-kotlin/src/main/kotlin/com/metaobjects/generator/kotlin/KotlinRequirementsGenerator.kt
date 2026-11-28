package com.metaobjects.generator.kotlin

import com.metaobjects.docs.pages.DocsPagesEmitter
import com.metaobjects.docsview.DocsView
import com.metaobjects.generator.FileEmittingGenerator
import com.metaobjects.generator.FileEmittingGenerator.EmittedFile
import com.metaobjects.loader.MetaDataLoader
import java.nio.file.Path

/**
 * `requirements`: the requirement ledger as `requirements.toon`, for tools, rendered from the shared
 * `templates/requirements/` Mustache page over the model's docs view. The Kotlin sibling of the JVM
 * `RequirementsGenerator`: the page is language-neutral, so both write identical bytes. People read the
 * ledger in the explorer (`docs-site`). A model that declares no `requirement.*` node gets no file.
 *
 * This file decides where the page goes; what there is to emit (the page data) and the template stay in
 * the package, so a copy (`mvn metaobjects:eject`) can lay the page out differently, and a project that
 * wants other page text puts a same-path template earlier on the classpath or names a `templateDir`.
 *
 * Args: `outputDir` (required), `subDir` (where under it the page lands, default empty: the root) and
 * `templateDir` (a directory holding `requirements/<page>.mustache` overrides).
 */
open class KotlinRequirementsGenerator : FileEmittingGenerator() {

    override fun generate(loader: MetaDataLoader): List<EmittedFile> {
        val subDir = getArg(ARG_SUB_DIR, "")
        val templateDir: Path? = if (hasArg(ARG_TEMPLATE_DIR)) Path.of(getArg(ARG_TEMPLATE_DIR)) else null
        val view = DocsView.build(loader.root)
        return DocsPagesEmitter.requirementsPages(view, subDir, templateDir, DocsPagesEmitter.inLedger(loader)).map { (path, content) -> EmittedFile(path, content) }
    }

    companion object {
        const val ARG_SUB_DIR = "subDir"
        const val ARG_TEMPLATE_DIR = "templateDir"
    }
}
