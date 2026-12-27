package com.metaobjects.integration.kotlin.api.operations.generated

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.metaobjects.generator.kotlin.KotlinEntityGenerator
import com.metaobjects.generator.kotlin.KotlinServiceGenerator
import com.metaobjects.generator.kotlin.KotlinServiceRoutesGenerator
import com.metaobjects.integration.kotlin.api.TomcatHost
import com.metaobjects.loader.uri.URIHelper
import com.metaobjects.metadata.ktx.loadUris
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import jakarta.validation.Validation
import jakarta.validation.Validator
import java.lang.reflect.Method
import java.nio.file.Files
import java.nio.file.Path
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText

/**
 * Hosts the GENERATED declared-operation shells of the `operations/` corpus over real HTTP: the
 * `entity`, `service` and `service-routes` generators' output, plus the one hand-written piece,
 * `acme.notes.HandNotes` — the bodies, the policy and the actor the corpus README describes, over
 * an in-memory note store.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class GeneratedOperationsHarness(
    corpusRoot: Path,
    genDir: Path,
    private val seed: List<Map<String, Any?>>,
) : AutoCloseable {

    private val mapper: ObjectMapper = ObjectMapper().registerKotlinModule()
    private val validator: Validator = Validation.buildDefaultValidatorFactory().validator
    private val routes: Method
    private var host: TomcatHost? = null

    init {
        val metaJson = corpusRoot.resolve("meta.json")
        val uri = URIHelper.toURI("model:file:" + metaJson.toAbsolutePath().toString().replace('\\', '/'))
        val loader = loadUris("api-contract-operations-generated", listOf(uri))
        loader.root.wireFormat = com.metaobjects.config.SourceResolver
            .discoverWireFormat(listOf(corpusRoot.toUri()))
            .orElse(com.metaobjects.config.WireFormat.DEFAULT)

        val srcDir = genDir.resolve("src")
        Files.createDirectories(srcDir)
        for (g in listOf(KotlinEntityGenerator(), KotlinServiceGenerator(), KotlinServiceRoutesGenerator())) {
            g.setArgs(mapOf("outputDir" to srcDir.toString()))
            g.execute(loader)
        }
        val pkgDir = srcDir.resolve(PKG.replace('.', '/'))
        for (f in listOf("Actors.kt", "NotesBodies.kt", "NotesPolicy.kt", "NotesService.kt", "NotesServiceRoutes.kt")) {
            check(Files.exists(pkgDir.resolve(f))) { "not generated: ${pkgDir.resolve(f)}" }
        }
        Files.writeString(pkgDir.resolve("HandNotes.kt"), HAND_NOTES)

        val sources = Files.walk(srcDir).use { stream ->
            stream.filter { it.isRegularFile() && it.toString().endsWith(".kt") }
                .map { SourceFile.kotlin(srcDir.relativize(it).toString().replace('/', '_'), it.readText()) }
                .toList()
        }
        val result = KotlinCompilation().apply {
            this.sources = sources
            inheritClassPath = true
            messageOutputStream = System.out
        }.compile()
        check(result.exitCode == KotlinCompilation.ExitCode.OK) { "generated Kotlin failed to compile:\n${result.messages}" }
        routes = result.classLoader.loadClass("$PKG.HandNotes")
            .getMethod("routes", List::class.java, ObjectMapper::class.java, Validator::class.java)
    }

    /** A fresh store from the seed, and fresh routes on a fresh Tomcat. */
    fun reset() {
        host?.close()
        host = TomcatHost.start(mapper, routes.invoke(null, seed, mapper, validator))
    }

    fun exchange(method: String, path: String, jsonBody: Any?, headers: Map<String, String>): TomcatHost.Response {
        val server = host ?: error("reset() must be called before exchange(...)")
        return server.exchange(method, path, jsonBody?.let { mapper.writeValueAsString(it) }, headers)
    }

    fun parseBody(body: String?): Any? = TomcatHost.parseBody(mapper, body)

    override fun close() {
        host?.close()
    }

    private companion object {
        const val PKG = "acme.notes"

        /** The corpus README's hand-written bodies, policy and actor. */
        val HAND_NOTES = """
            package acme.notes

            import com.fasterxml.jackson.databind.ObjectMapper
            import jakarta.validation.Validator

            class HandNotes : NotesBodies<HandNotes.Actor?>, NotesPolicy<HandNotes.Actor?> {

                data class Actor(val name: String, val grants: Set<String>)

                private val notes = LinkedHashMap<Long, Note>()

                override fun allows(request: PermissionRequest<Actor?>): Boolean =
                    request.actor != null && request.permission in request.actor.grants

                override fun noteCount(ctx: BodyContext<Actor?>): NoteCount =
                    NoteCount(count = notes.size.toLong(), pinned = notes.values.count { it.pinned }.toLong())

                override fun searchNotes(input: SearchInput, ctx: BodyContext<Actor?>): SearchHits {
                    val q = input.q.lowercase()
                    return SearchHits(hits = notes.values.count { it.title.lowercase().contains(q) }.toLong())
                }

                override fun postMessage(input: PostMessageInput, ctx: BodyContext<Actor?>): MessageReceipt {
                    if (input.to == "nobody") ctx.refuse("recipient_unknown")
                    return MessageReceipt(to = input.to, length = input.text.length.toLong())
                }

                override fun clearDrafts(ctx: BodyContext<Actor?>) {
                }

                override fun renameNote(input: RenameInput, ctx: BodyContext<Actor?>): NoteDigest {
                    val key: Long = ctx.key()
                    val note = notes[key] ?: ctx.notFound()
                    if (note.title == input.title) ctx.refuse("title_unchanged")
                    val renamed = note.copy(title = input.title)
                    notes[key] = renamed
                    return digest(renamed)
                }

                override fun pinNotes(input: PinNotesInput, ctx: BodyContext<Actor?>): NoteCount {
                    val named = input.noteIds.map { notes[it] ?: ctx.notFound() }
                    input.noteIds.zip(named) { id, note -> notes[id] = note.copy(pinned = true) }
                    return noteCount(ctx)
                }

                override fun noteDigest(input: NoteRef, ctx: BodyContext<Actor?>): NoteDigest {
                    val note = notes[input.noteId] ?: ctx.notFound()
                    return digest(note)
                }

                override fun noteRecord(input: NoteRef, ctx: BodyContext<Actor?>): Note = notes[input.noteId] ?: ctx.notFound()

                override fun noteRecords(query: Map<String, String>, ctx: BodyContext<Actor?>): List<Note> = notes.values.toList()

                companion object {
                    private fun digest(note: Note) = NoteDigest(id = note.id, title = note.title, length = note.title.length.toLong())

                    @JvmStatic
                    fun routes(seed: List<Map<String, Any?>>, mapper: ObjectMapper, validator: Validator): Any {
                        val hand = HandNotes()
                        for (row in seed) {
                            val id = (row["id"] as Number).toLong()
                            hand.notes[id] = Note(id, row["title"] as String, row["pinned"] as Boolean, row["editKey"] as String)
                        }
                        val actors = Actors<Actor?> { request ->
                            val name = request.getHeader("x-actor")
                            if (name == null) {
                                null
                            } else {
                                val grants = request.getHeader("x-grants")
                                Actor(name, if (grants.isNullOrEmpty()) emptySet() else grants.split(",").toSet())
                            }
                        }
                        return NotesServiceRoutes(NotesService(hand, hand), actors, mapper, validator)
                    }
                }
            }
        """.trimIndent() + "\n"
    }
}
