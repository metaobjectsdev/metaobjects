package com.metaobjects.generator.kotlin

import com.metaobjects.metadata.ktx.loadDirectory
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import java.nio.file.Files
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText
import kotlin.io.path.writeText
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * The guarded status write the agent skills teach (`agent-context/skills/metaobjects-runtime-ui`),
 * compiled against generated output, so the example cannot go stale unnoticed.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class KotlinGuardedStatusWriteTest {

    private val model = """
        { "metadata.root": { "package": "acme", "children": [
          { "object.entity": { "name": "Order", "children": [
            { "source.rdb": { "@table": "orders" } },
            { "field.long": { "name": "id" } },
            { "field.enum": { "name": "status", "@values": ["PENDING", "PAID"], "@required": true } },
            { "identity.primary": { "name": "pk", "@fields": "id" } }
          ]}}
        ]}}
    """.trimIndent()

    private val example = """
        package acme

        import org.jetbrains.exposed.sql.SqlExpressionBuilder.eq
        import org.jetbrains.exposed.sql.and
        import org.jetbrains.exposed.sql.transactions.transaction
        import org.jetbrains.exposed.sql.update

        fun markPaid(id: Long): Boolean = transaction {
            val moved = OrderTable.update({ (OrderTable.id eq id) and (OrderTable.status eq OrderStatus.PENDING) }) {
                it[status] = OrderStatus.PAID
            }
            moved > 0
        }
    """.trimIndent()

    @Test fun `the taught guarded write compiles against the generated table`() {
        val workspace = Files.createTempDirectory("kguarded-in-")
        val outDir = Files.createTempDirectory("kguarded-out-")
        try {
            workspace.resolve("meta.order.json").writeText(model)
            val loader = loadDirectory("guarded-write", workspace)
            for (gen in listOf(KotlinEntityGenerator(), KotlinExposedTableGenerator())) {
                gen.setArgs(mapOf("outputDir" to outDir.toString()))
                gen.execute(loader)
            }
            val generated = Files.walk(outDir).filter { it.isRegularFile() }.sorted().toList()
                .map { SourceFile.kotlin(it.fileName.toString(), it.readText()) }
            val result = KotlinCompilation().apply {
                sources = generated + SourceFile.kotlin("MarkPaid.kt", example)
                inheritClassPath = true
                messageOutputStream = System.out
            }.compile()
            assertEquals(KotlinCompilation.ExitCode.OK, result.exitCode, result.messages)
        } finally {
            workspace.toFile().deleteRecursively()
            outDir.toFile().deleteRecursively()
        }
    }
}
