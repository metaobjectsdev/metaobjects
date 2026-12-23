package com.metaobjects.generator.kotlin

import com.metaobjects.metadata.ktx.loadString
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import java.nio.file.Files
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse

/**
 * The generated shapes must be constructible FROM JAVA, not only from Kotlin (#365).
 *
 * Kotlin default arguments are a compiler feature, not a bytecode one, so a data class whose
 * properties are all defaulted offers Java the full N-arg constructor, a synthetic bitmask one
 * it cannot call, and a no-arg one yielding an all-null instance of an immutable class —
 * nothing in between. An adopter converting an untyped jsonb bag to an `object.value` found a
 * generated 14-member VO needed 14 arguments with 11 nulls where the hand-written class it
 * replaced had a Lombok builder.
 *
 * Every other test in this module is Kotlin-side, where named arguments hide the problem
 * completely. This one compiles real JAVA against the generated output, which is the only way
 * the guarantee stays honest.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class KotlinValueObjectJavaConstructionTest {

    private val fixture = """{
      "metadata.root": { "package": "acme::demo", "children": [
        { "object.value": { "name": "ItemEffect", "children": [
            { "field.string": { "name": "name" } },
            { "field.string": { "name": "targetAttribute" } },
            { "field.int":    { "name": "value" } },
            { "field.int":    { "name": "duration" } },
            { "field.string": { "name": "damageType" } }
        ] } }
      ] }
    }""".trimIndent()

    @Test fun `java can construct a generated value object setting only some properties`() {
        val outDir = Files.createTempDirectory("kgen-java-ctor-")
        try {
            val gen = KotlinEntityGenerator()
            gen.setArgs(mapOf("outputDir" to outDir.toString()))
            gen.execute(loadString("test", fixture))

            val generated = Files.walk(outDir).filter { it.isRegularFile() }.toList()
                .map { SourceFile.kotlin(it.fileName.toString(), it.readText()) }

            // Sets 2 of 5 properties. Without a builder this cannot be written at all: the
            // class is immutable, so there is no no-arg-then-set path, and the only other
            // constructor takes every argument.
            val caller = SourceFile.java(
                "Caller.java",
                """
                package acme.demo;

                public class Caller {
                    public static ItemEffect partial() {
                        return ItemEffect.builder()
                                .name("Restore HP")
                                .value(10)
                                .build();
                    }
                }
                """.trimIndent(),
            )

            val result = KotlinCompilation().apply {
                sources = generated + caller
                inheritClassPath = true
                messageOutputStream = System.out
            }.compile()

            assertEquals(KotlinCompilation.ExitCode.OK, result.exitCode,
                "Java could not construct the generated value object:\n${result.messages}")
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    private val projectionFixture = """{
      "metadata.root": { "package": "acme::demo", "children": [
        { "object.entity": { "name": "Program", "children": [
            { "field.long":   { "name": "id" } },
            { "field.string": { "name": "title", "@required": true } },
            { "source.rdb":   { "@table": "programs" } },
            { "identity.primary": { "name": "id", "@fields": "id", "@generation": "increment" } }
        ] } },
        { "object.projection": { "name": "ProgramCard", "children": [
            { "source.rdb":   { "@kind": "view", "@view": "v_program_card" } },
            { "field.long":   { "name": "id", "extends": "acme::demo::Program.id", "@required": true } },
            { "field.string": { "name": "title", "children": [
                { "origin.passthrough": { "@from": "acme::demo::Program.title" } }
            ] } },
            { "identity.primary": { "name": "id", "extends": "acme::demo::Program.id" } }
        ] } }
      ] }
    }""".trimIndent()

    private fun generateProjection(vararg args: Pair<String, String>): Map<String, String> {
        val outDir = Files.createTempDirectory("kgen-projection-builder-")
        try {
            val gen = KotlinEntityGenerator()
            gen.setArgs(mapOf("outputDir" to outDir.toString(), *args))
            gen.execute(loadString("test", projectionFixture))
            return Files.walk(outDir).filter { it.isRegularFile() }.toList()
                .associate { it.fileName.toString() to it.readText() }
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test fun `a projection has a builder only when the project asks for one`() {
        val off = generateProjection()
        assertFalse("Builder" in off.getValue("ProgramCard.kt"), off.getValue("ProgramCard.kt"))
        assertEquals(off, generateProjection("emitProjectionBuilder" to "false"))

        val on = generateProjection("emitProjectionBuilder" to "true")
        assertEquals(off - "ProgramCard.kt", on - "ProgramCard.kt", "only the projection's file may change")
        val caller = SourceFile.java(
            "Caller.java",
            """
            package acme.demo;

            public class Caller {
                public static ProgramCard partial() {
                    return ProgramCard.builder().id(7L).build();
                }
            }
            """.trimIndent(),
        )
        val result = KotlinCompilation().apply {
            sources = on.map { (name, text) -> SourceFile.kotlin(name, text) } + caller
            inheritClassPath = true
            messageOutputStream = System.out
        }.compile()
        assertEquals(KotlinCompilation.ExitCode.OK, result.exitCode, result.messages)
        val card = result.classLoader.loadClass("acme.demo.Caller").getMethod("partial").invoke(null)
        assertEquals("ProgramCard(id=7, title=null)", card.toString())
    }
}
