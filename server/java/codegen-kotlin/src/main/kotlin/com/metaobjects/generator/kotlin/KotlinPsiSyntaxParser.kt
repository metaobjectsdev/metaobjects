package com.metaobjects.generator.kotlin

import com.metaobjects.generator.util.GeneratedSyntaxCheck
import java.util.Optional
import java.util.function.BiFunction
import org.jetbrains.kotlin.cli.common.CLIConfigurationKeys
import org.jetbrains.kotlin.cli.common.messages.MessageCollector
import org.jetbrains.kotlin.cli.jvm.compiler.EnvironmentConfigFiles
import org.jetbrains.kotlin.cli.jvm.compiler.KotlinCoreEnvironment
import org.jetbrains.kotlin.com.intellij.openapi.Disposable
import org.jetbrains.kotlin.com.intellij.openapi.util.Disposer
import org.jetbrains.kotlin.com.intellij.openapi.util.text.StringUtilRt
import org.jetbrains.kotlin.com.intellij.psi.PsiElement
import org.jetbrains.kotlin.com.intellij.psi.PsiErrorElement
import org.jetbrains.kotlin.com.intellij.psi.PsiRecursiveElementVisitor
import org.jetbrains.kotlin.config.CommonConfigurationKeys
import org.jetbrains.kotlin.config.CompilerConfiguration
import org.jetbrains.kotlin.psi.KtPsiFactory

/**
 * The half of [KotlinSyntaxCheck] that links against the Kotlin compiler (PSI, `PsiErrorElement`).
 * Only [KotlinSyntaxCheck] loads it, by name, once the compiler is available. The PSI environment
 * is created once, on first use.
 */
internal class KotlinPsiSyntaxParser : BiFunction<String, String, Optional<GeneratedSyntaxCheck.Error>> {

    override fun apply(fileName: String, content: String): Optional<GeneratedSyntaxCheck.Error> {
        val text = StringUtilRt.convertLineSeparators(content)
        var found: PsiErrorElement? = null
        synchronized(LOCK) {
            val file = psiFactory.createFile(fileName, text)
            file.accept(object : PsiRecursiveElementVisitor() {
                override fun visitErrorElement(element: PsiErrorElement) {
                    if (found == null) found = element
                }

                override fun visitElement(element: PsiElement) {
                    if (found == null) super.visitElement(element)
                }
            })
        }
        val error = found ?: return Optional.empty()
        val offset = error.textRange.startOffset.coerceIn(0, text.length)
        val before = text.substring(0, offset).lines()
        return Optional.of(GeneratedSyntaxCheck.Error(before.size, before.last().length + 1, error.errorDescription))
    }

    private companion object {
        val LOCK = Any()

        val psiFactory: KtPsiFactory by lazy {
            // Never disposed: the environment lives as long as the JVM. A shutdown hook disposing it
            // runs after Maven has closed the plugin's class realm and fails with NoClassDefFoundError.
            val disposable: Disposable = Disposer.newDisposable("metaobjects-kotlin-syntax-check")
            val configuration = CompilerConfiguration()
            configuration.put(CLIConfigurationKeys.MESSAGE_COLLECTOR_KEY, MessageCollector.NONE)
            configuration.put(CommonConfigurationKeys.MODULE_NAME, "metaobjects-syntax-check")
            val environment = KotlinCoreEnvironment.createForProduction(
                disposable, configuration, EnvironmentConfigFiles.JVM_CONFIG_FILES)
            KtPsiFactory(environment.project, false)
        }
    }
}
