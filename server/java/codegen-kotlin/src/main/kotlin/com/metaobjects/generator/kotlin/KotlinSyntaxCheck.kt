package com.metaobjects.generator.kotlin

import com.metaobjects.generator.util.GeneratedSyntaxCheck
import com.metaobjects.generator.util.GeneratedSyntaxCheck.ParserLibraries
import java.net.URL
import java.net.URLClassLoader
import java.util.Optional
import java.util.function.BiFunction

/**
 * Parse-only check of generated `.kt` files, with the Kotlin compiler's own parser: no symbol
 * resolution, no classpath. Registered through `META-INF/services` so
 * [com.metaobjects.generator.util.GeneratedFileWriter] finds it only when this module is on the
 * classpath.
 *
 * The compiler is 60 MB, so the Maven plugin does not ship it. When it is not on the classpath, the
 * first `.kt` file fetches it through [ParserLibraries]. This class must not link against it: the
 * code that does is [KotlinPsiSyntaxParser].
 */
class KotlinSyntaxCheck : GeneratedSyntaxCheck {

    override fun handles(fileName: String): Boolean = fileName.endsWith(".kt") || fileName.endsWith(".kts")

    override fun firstError(fileName: String, content: String): Optional<GeneratedSyntaxCheck.Error> =
        firstError(fileName, content) { throw IllegalStateException("$it is not on the classpath") }

    override fun firstError(
        fileName: String, content: String, libraries: ParserLibraries,
    ): Optional<GeneratedSyntaxCheck.Error> = parser(libraries).apply(fileName, content)

    internal companion object {
        /** The compiler whose parser runs. The same version as `kotlin.parser.version` in the pom. */
        const val PARSER = "org.jetbrains.kotlin:kotlin-compiler-embeddable:1.9.24"

        private const val PARSER_CLASS = "com.metaobjects.generator.kotlin.KotlinPsiSyntaxParser"
        private const val COMPILER_CLASS = "org.jetbrains.kotlin.psi.KtPsiFactory"

        private var loaded: BiFunction<String, String, Optional<GeneratedSyntaxCheck.Error>>? = null

        /** Kept for the JVM's lifetime: one fetch and one PSI environment per build. */
        @Synchronized
        private fun parser(libraries: ParserLibraries): BiFunction<String, String, Optional<GeneratedSyntaxCheck.Error>> =
            loaded ?: load(libraries).also { loaded = it }

        @Suppress("UNCHECKED_CAST")
        private fun load(libraries: ParserLibraries): BiFunction<String, String, Optional<GeneratedSyntaxCheck.Error>> {
            val own = KotlinSyntaxCheck::class.java.classLoader
            val loader = if (hasCompiler(own)) own else {
                val here = KotlinSyntaxCheck::class.java.protectionDomain.codeSource.location
                ParserClassLoader(libraries.resolve(PARSER).map { it.toUri().toURL() } + here, own)
            }
            return Class.forName(PARSER_CLASS, true, loader).getDeclaredConstructor().newInstance()
                as BiFunction<String, String, Optional<GeneratedSyntaxCheck.Error>>
        }

        private fun hasCompiler(loader: ClassLoader): Boolean = try {
            Class.forName(COMPILER_CLASS, false, loader)
            true
        } catch (_: ClassNotFoundException) {
            false
        }
    }

    /**
     * The fetched compiler over this module's own loader. The parser class is defined here rather
     * than by the parent, which can see it but not the compiler it links against.
     */
    private class ParserClassLoader(urls: List<URL>, parent: ClassLoader) : URLClassLoader(urls.toTypedArray(), parent) {
        override fun loadClass(name: String, resolve: Boolean): Class<*> {
            if (!name.startsWith(PARSER_CLASS)) return super.loadClass(name, resolve)
            synchronized(getClassLoadingLock(name)) {
                return findLoadedClass(name) ?: findClass(name)
            }
        }
    }
}
