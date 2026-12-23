package com.metaobjects.generator.kotlin

import com.metaobjects.generator.util.GeneratedSyntaxCheck
import com.metaobjects.generator.util.GeneratedSyntaxCheck.ParserLibraries
import org.jetbrains.kotlin.config.KotlinCompilerVersion
import java.io.File
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Proxy
import java.net.URLClassLoader
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class KotlinSyntaxCheckTest {

    @Test
    fun `the parser fetched is the version this module is built against`() {
        assertEquals("org.jetbrains.kotlin:kotlin-compiler-embeddable:" + KotlinCompilerVersion.VERSION, KotlinSyntaxCheck.PARSER)
    }

    @Test
    fun `with the compiler on the classpath nothing is fetched`() {
        val error = KotlinSyntaxCheck().firstError("A.kt", "class A {\n  val x = \n}\n", ParserLibraries { error("fetched $it") })
        assertTrue(error.isPresent)
        assertTrue(KotlinSyntaxCheck().firstError("A.kt", "class A\n").isEmpty)
    }

    @Test
    fun `without the compiler the first file fetches it once and parses the same`() {
        WithoutCompiler().use { isolated ->
            assertFalse(isolated.handles("A.java"))
            assertTrue(isolated.handles("A.kt"))
            assertEquals(emptyList(), isolated.fetched, "asking whether a file is Kotlin fetches nothing")

            val broken = "class A {\n  val x = \n}\n"
            assertEquals(KotlinSyntaxCheck().firstError("A.kt", broken).toString(), isolated.firstError("A.kt", broken))
            assertEquals("Optional.empty", isolated.firstError("B.kt", "class B(val a: Int)\n"))
            assertEquals(listOf(KotlinSyntaxCheck.PARSER), isolated.fetched)
        }
    }

    @Test
    fun `a failed fetch is reported and the next file asks again`() {
        WithoutCompiler().use { isolated ->
            isolated.fail = true
            val e = assertFailsWith<InvocationTargetException> { isolated.firstError("A.kt", "class A\n") }
            assertEquals("cannot fetch " + KotlinSyntaxCheck.PARSER, e.targetException.message)
            isolated.fail = false
            assertEquals("Optional.empty", isolated.firstError("A.kt", "class A\n"))
        }
    }

    /** This module as the Maven plugin loads it: every test jar except the compiler and what only it needs. */
    private class WithoutCompiler : AutoCloseable {
        private val compiler = Regex("kotlin-(compiler|reflect|script-runtime|daemon|scripting|annotation).*|trove4j.*|kotlin-compile-testing.*")
        private val jars = System.getProperty("java.class.path").split(File.pathSeparator).map(::File)
            .partition { compiler.matches(it.name) }
        private val loader = URLClassLoader(
            jars.second.map { it.toURI().toURL() }.toTypedArray(), ClassLoader.getPlatformClassLoader())
        private val spi = loader.loadClass(GeneratedSyntaxCheck::class.java.name)
        private val libraries = loader.loadClass(ParserLibraries::class.java.name)
        private val check = loader.loadClass(KotlinSyntaxCheck::class.java.name).getDeclaredConstructor().newInstance()
        val fetched = mutableListOf<String>()
        var fail = false

        private val fetch = Proxy.newProxyInstance(loader, arrayOf(libraries)) { _, _, args ->
            check(!fail) { "cannot fetch ${args[0]}" }
            fetched += args[0] as String
            jars.first.map<File, Path> { it.toPath() }
        }

        fun handles(name: String) = spi.getMethod("handles", String::class.java).invoke(check, name) as Boolean

        fun firstError(name: String, content: String): String =
            spi.getMethod("firstError", String::class.java, String::class.java, libraries)
                .invoke(check, name, content, fetch).toString()

        override fun close() = loader.close()
    }
}
