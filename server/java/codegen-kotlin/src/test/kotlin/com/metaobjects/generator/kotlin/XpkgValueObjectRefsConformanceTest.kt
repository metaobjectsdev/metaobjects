package com.metaobjects.generator.kotlin

import com.metaobjects.generator.Generator
import com.metaobjects.generator.util.GeneratedFileWriter
import com.metaobjects.generator.util.OutputPackageCollisions
import com.metaobjects.metadata.ktx.loadDirectory
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import com.metaobjects.testsupport.Proof

private val xpkgRefsProof = Proof.proveTogether("codegen-conformance/xpkg-value-object-refs", 3)

/**
 * fixtures/codegen-conformance/xpkg-value-object-refs/ (Kotlin lane). One generated file meets two
 * same-named types from two packages: `acme::app::Host` holds value-object fields typed
 * `acme::alpha::Note` and `acme::beta::Note`, and the stored-procedure wrapper for
 * `acme::app::Summary` names its arguments object `acme::alpha::Summary`. Nothing is renamed;
 * Kotlin keys output by metadata package, so each file must name the pair unambiguously: fully
 * qualified, or under an import alias. A bare `Note` either fails to resolve or, worse, binds to
 * the wrong package.
 *
 * Every tier but the controller is compiled with the in-memory compiler (the controller imports
 * Spring, which this module does not depend on, see [CodegenCompileConformanceTest]); the
 * controller's type references are asserted as text instead.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class XpkgValueObjectRefsConformanceTest {

    private fun fixtureInput(): Path {
        var cur: Path? = Paths.get("").toAbsolutePath()
        while (cur != null) {
            val c = cur.resolve("fixtures/codegen-conformance/xpkg-value-object-refs/input")
            if (Files.isDirectory(c)) return c
            cur = cur.parent
        }
        error("xpkg-value-object-refs/input not found")
    }

    private fun generate(gens: List<Pair<String, Generator>>): Path {
        val loader = loadDirectory("xpkg-vo-refs", fixtureInput())
        val out = Files.createTempDirectory("xpkg-vo-refs-out-")
        GeneratedFileWriter.beginRun().use { run ->
            for ((name, gen) in gens) {
                run.attributeTo(name)
                gen.setArgs(mapOf("outputDir" to out.toString(), "packageName" to "acme.app")).execute(loader)
            }
        }
        return out
    }

    private fun sources(root: Path): List<Path> =
        Files.walk(root).use { s -> s.filter { it.isRegularFile() && it.toString().endsWith(".kt") }.toList() }

    private fun code(src: String): String =
        src.replace(Regex("/\\*.*?\\*/", RegexOption.DOT_MATCHES_ALL), " ")
            .replace(Regex("\"(?:\\\\.|[^\"\\\\])*\""), "\"\"")
            .replace(Regex("//[^\n]*"), " ")

    /**
     * Every generated file that meets a name of the pair (`Note`, `Summary`) must reach each type
     * unambiguously. A bare use is allowed only where Kotlin resolves it to exactly one type the file
     * chose: one the file declares, one it imports by that name (the other must then be fully
     * qualified, as two imports of one name are a conflict), or one in the file's own package. Anything
     * else is a bare name that binds to the wrong package or to none.
     */
    private fun assertPairNamedUnambiguously(root: Path) {
        val problems = mutableListOf<String>()
        for (f in sources(root)) {
            val c = code(f.readText())
            val pkg = Regex("(?m)^package\\s+([\\w.]+)").find(c)?.groupValues?.get(1) ?: ""
            val body = c.replace(Regex("(?m)^\\s*import\\s+[^\n]*$"), " ")
            for (name in listOf("Note", "Summary")) {
                val declares = Regex("\\b(class|object|interface)\\s+$name\\b").containsMatchIn(c)
                val imports = Regex("(?m)^\\s*import\\s+[\\w.]+\\.$name\\s*$").findAll(c).count()
                val ownPackageHasIt = sources(root).any { it.fileName.toString() == "$name.kt" && it.parent.endsWith(pkg.replace('.', '/')) }
                if (imports > 1) problems += "${f.fileName}: $imports plain imports of $name"
                val bare = Regex("(?<![\\w.`])$name(?![\\w`])").containsMatchIn(body)
                if (bare && !declares && imports != 1 && !ownPackageHasIt) problems += "${f.fileName}: bare $name resolves to nothing"
            }
        }
        assertTrue(problems.isEmpty(), "every file meeting two same-named types must qualify them:\n" + problems.joinToString("\n"))
    }

    private fun compile(root: Path) {
        val result = KotlinCompilation().apply {
            this.sources = sources(root).map { SourceFile.kotlin(root.relativize(it).toString().replace('/', '_'), it.readText()) }
            inheritClassPath = true
            messageOutputStream = System.out
        }.compile()
        assertEquals(
            KotlinCompilation.ExitCode.OK, result.exitCode,
            "the xpkg-value-object-refs tree must compile:\n${result.messages}",
        )
    }

    @Test
    fun `the packages stay apart and the two Notes are not a collision`() {
        OutputPackageCollisions.assertDistinct(loadDirectory("xpkg-vo-refs", fixtureInput()).metaObjects.toList())
        xpkgRefsProof.run()
    }

    @Test
    fun `every file but the controller names each Note and Summary unambiguously and compiles`() {
        val out = generate(listOf(
            "entity" to KotlinEntityGenerator(),
            "table" to KotlinExposedTableGenerator(),
            "names" to KotlinNamesGenerator(),
            "relations" to KotlinRelationsGenerator(),
            "filter" to KotlinFilterAllowlistGenerator(),
            "storedproc" to KotlinStoredProcGenerator(),
        ))
        try {
            val host = out.resolve("acme/app/Host.kt").readText()
            assertTrue("acme.alpha.Note" in host && "acme.beta.Note" in host, host)
            assertPairNamedUnambiguously(out)
            compile(out)
        } finally {
            out.toFile().deleteRecursively()
        }
        xpkgRefsProof.run()
    }

    @Test
    fun `the controller names each Note unambiguously`() {
        // Not compiled: the controller imports Spring. Its type references are asserted instead.
        val out = generate(listOf("controller" to KotlinSpringControllerGenerator()))
        try {
            val controller = out.resolve("acme/app/HostController.kt")
            assertTrue(Files.exists(controller), "controller emitted")
            assertPairNamedUnambiguously(out)
        } finally {
            out.toFile().deleteRecursively()
        }
        xpkgRefsProof.run()
    }
}
