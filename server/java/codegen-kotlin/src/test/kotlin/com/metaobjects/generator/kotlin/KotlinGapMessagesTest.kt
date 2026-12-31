package com.metaobjects.generator.kotlin

import ch.qos.logback.classic.Logger
import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.core.read.ListAppender
import com.metaobjects.metadata.ktx.loadString
import org.junit.jupiter.api.io.TempDir
import org.slf4j.LoggerFactory
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertContains
import kotlin.test.assertFailsWith

/** What a Kotlin generator says about a model shape that only the other languages take (ADR-0078). */
class KotlinGapMessagesTest {

    @TempDir lateinit var folder: Path

    private fun args() = mapOf("outputDir" to folder.toString())

    @Test fun `a text discriminator is refused with what to use instead`() {
        val model = """{ "metadata.root": { "package": "acme::fleet", "children": [
            { "object.entity": { "name": "Vehicle", "@discriminator": "kind", "children": [
                { "source.rdb": { "@table": "vehicles" } },
                { "field.long": { "name": "id" } },
                { "field.string": { "name": "kind", "@required": true } },
                { "identity.primary": { "name": "pk", "@fields": "id" } }
            ] } },
            { "object.entity": { "name": "Car", "extends": "Vehicle", "@discriminatorValue": "car", "children": [
                { "field.int": { "name": "doors" } }
            ] } }
        ] } }"""
        val generator = KotlinSpringControllerGenerator().apply { setArgs(args()) }
        val refusal = assertFailsWith<IllegalStateException> { generator.execute(loadString("text-discriminator", model)) }
        assertClear(refusal.message!!, "Vehicle", "'kind'", "Use field.enum", "#table-per-hierarchy")
    }

    @Test fun `a relationship over several columns is skipped with what to do instead`() {
        val model = """{ "metadata.root": { "package": "acme::sales", "children": [
            { "object.entity": { "name": "Order", "children": [
                { "source.rdb": { "@table": "orders" } },
                { "field.long": { "name": "shopId" } },
                { "field.long": { "name": "number" } },
                { "identity.primary": { "name": "pk", "@fields": ["shopId", "number"] } }
            ] } },
            { "object.entity": { "name": "Line", "children": [
                { "source.rdb": { "@table": "lines" } },
                { "field.long": { "name": "id" } },
                { "field.long": { "name": "shopId" } },
                { "field.long": { "name": "number" } },
                { "identity.primary": { "name": "pk", "@fields": "id" } },
                { "identity.reference": { "name": "refOrder", "@fields": ["shopId", "number"], "@references": "Order" } }
            ] } }
        ] } }"""
        val logger = LoggerFactory.getLogger(KotlinExposedTableGenerator::class.java) as Logger
        val appender = ListAppender<ILoggingEvent>().also { it.start() }
        logger.addAppender(appender)
        try {
            KotlinExposedTableGenerator().apply { setArgs(args()) }.execute(loadString("composite-reference", model))
        } finally {
            logger.detachAppender(appender)
        }
        val warning = appender.list.map { it.formattedMessage }.single { "refOrder" in it }
        assertClear(warning, "Line", "[shopId, number]", "Write the join", "#relationship-fk")
    }

    private fun assertClear(message: String, vararg parts: String) {
        assertContains(message, "not available in Kotlin")
        parts.forEach { assertContains(message, it) }
    }
}
