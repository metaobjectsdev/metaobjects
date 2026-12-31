package com.metaobjects.generator.kotlin

import java.nio.file.Files
import java.nio.file.Path
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * Single-source guard for `@jsonName` (ADR-0079):
 * Only the core `MetaField.getJsonName()` accessor (in `metadata`) may read the `jsonName`
 * attribute directly; Kotlin codegen and `metadata-ktx` must go through `KotlinNaming.jsonName` /
 * `KotlinNaming.fieldNamesOf`.
 */
class KotlinJsonNameSingleSourceTest {

    private fun repoRoot(): Path {
        var dir = Path.of("").toAbsolutePath()
        while (dir != null) {
            if (Files.isDirectory(dir.resolve("server/java/codegen-kotlin"))) return dir
            dir = dir.parent
        }
        error("could not locate repo root")
    }

    @Test
    fun `only MetaField reads the jsonName attribute directly`() {
        val root = repoRoot()
        val scanDirs = listOf(
            root.resolve("server/java/codegen-kotlin/src/main"),
            root.resolve("server/java/metadata-ktx/src/main"),
        )
        val rawPattern = Regex("""\bATTR_JSON_NAME\b|\bATTR_JSONNAME\b|["']jsonName["']""")
        val violations = mutableListOf<String>()

        for (dir in scanDirs) {
            if (!Files.isDirectory(dir)) continue
            Files.walk(dir)
                .filter { it.isRegularFile() && (it.fileName.toString().endsWith(".kt") || it.fileName.toString().endsWith(".java")) }
                .sorted()
                .forEach { file ->
                    val rel = root.relativize(file).toString().replace('\\', '/')
                    val lines = file.readText().lines()
                    lines.forEachIndexed { idx, line ->
                        val trimmed = line.trim()
                        if (trimmed.startsWith("//") || trimmed.startsWith("*")) return@forEachIndexed
                        if (rawPattern.containsMatchIn(line)) {
                            violations.add("$rel:${idx + 1}: $trimmed")
                        }
                    }
                }
        }
        assertEquals(emptyList(), violations, "unexpected direct jsonName attribute reads:\n${violations.joinToString("\n")}")
    }
}
