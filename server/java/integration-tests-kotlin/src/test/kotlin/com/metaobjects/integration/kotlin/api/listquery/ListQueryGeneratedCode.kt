package com.metaobjects.integration.kotlin.api.listquery

import com.metaobjects.generator.RunAware
import com.metaobjects.generator.Generator
import com.metaobjects.loader.uri.URIHelper
import com.metaobjects.metadata.ktx.loadUris
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import java.nio.file.Files
import java.nio.file.Path
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText

/** Run [generators] over [metaJson] and compile what they emit; the loaded classes come back. */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
internal fun generateAndCompile(
    metaJson: Path,
    namingRoot: Path?,
    genDir: Path,
    generators: List<Generator>,
    extraArgs: Map<String, String> = emptyMap(),
): ClassLoader {
    val uri = URIHelper.toURI("model:file:" + metaJson.toAbsolutePath().toString().replace('\\', '/'))
    val loader = loadUris("list-query", listOf(uri))
    if (namingRoot != null) {
        loader.root.physicalNaming = com.metaobjects.config.SourceResolver.resolvePhysicalNaming(namingRoot)
        loader.root.wireFormat = com.metaobjects.config.SourceResolver
            .discoverWireFormat(listOf(namingRoot.resolve("meta.json").toUri()))
            .orElse(com.metaobjects.config.WireFormat.DEFAULT)
    }
    val srcDir = genDir.resolve("src")
    Files.createDirectories(srcDir)
    for (g in generators) {
        if (g is RunAware) g.setRun(generators)
        g.setArgs(mapOf("outputDir" to srcDir.toString(), "useNames" to "true") + extraArgs)
        g.execute(loader)
    }
    val paths = Files.walk(srcDir).use { s -> s.filter { it.isRegularFile() && it.toString().endsWith(".kt") }.toList() }
    val result = KotlinCompilation().apply {
        sources = paths.map { SourceFile.kotlin(srcDir.relativize(it).toString().replace('/', '_'), it.readText()) }
        inheritClassPath = true
        messageOutputStream = System.out
    }.compile()
    check(result.exitCode == KotlinCompilation.ExitCode.OK) { "generated Kotlin failed to compile:\n${result.messages}" }
    return result.classLoader
}
