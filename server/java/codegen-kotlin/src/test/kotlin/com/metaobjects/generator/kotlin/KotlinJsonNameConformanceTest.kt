package com.metaobjects.generator.kotlin

import com.fasterxml.jackson.annotation.JsonProperty
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.metaobjects.ErrorCode
import com.metaobjects.generator.kotlin.apidocs.KotlinApiModelBuilder
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.metadata.ktx.loadString
import com.metaobjects.render.FilesystemProvider
import com.metaobjects.testsupport.Proof
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import jakarta.validation.Validation
import org.springframework.http.ResponseEntity
import org.springframework.mock.web.MockHttpServletRequest
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Proxy
import java.math.BigDecimal
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * Kotlin lane of `fixtures/json-name-conformance` and `full-surface/` (ADR-0079):
 * verifies entities, Exposed tables, names, repositories, filter/sort allowlists (including
 * swapped pairs without plain-name fallback), CSV & XML report export, Spring controllers
 * (create, create view-groups, PATCH, nested VO/array/map error paths, decimal range, TPH,
 * list sort/identity/nonNull, credential redaction), keyed service routes (`readInput`,
 * `inputKeyJsonName`, credential redaction), `@provided` VO validation & `toStrict()`,
 * Mustache prompt rendering keeping model names, JSON/XML output parsing, and API docs
 * member naming.
 */
@OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
class KotlinJsonNameConformanceTest {

    /** Hand-written `@provided` VO with Jackson `@JsonProperty` annotations for #23 & #28. */
    class ProvidedInnerMeta(
        @param:JsonProperty("inner_note") @get:JsonProperty("inner_note")
        val innerNote: String? = null,
    )

    class ProvidedExtMeta(
        @param:JsonProperty("mime-type") @get:JsonProperty("mime-type")
        val mimeType: String? = null,
        @param:JsonProperty("tag_code") @get:JsonProperty("tag_code")
        val tagCode: String? = null,
        @param:JsonProperty("score_val") @get:JsonProperty("score_val")
        val scoreVal: Int? = null,
        @param:JsonProperty("tier_kind") @get:JsonProperty("tier_kind")
        val tierKind: String? = null,
        @param:JsonProperty("inner_meta") @get:JsonProperty("inner_meta")
        val innerMeta: ProvidedInnerMeta? = null,
    )

    private val mapper = ObjectMapper().findAndRegisterModules().registerKotlinModule()

    private fun corpusRoot(): Path {
        var dir = Path.of("").toAbsolutePath()
        while (dir != null) {
            val candidate = dir.resolve("fixtures/json-name-conformance")
            if (Files.isDirectory(candidate)) return candidate
            dir = dir.parent
        }
        error("could not locate fixtures/json-name-conformance")
    }

    private fun compileDir(outDir: Path): KotlinCompilation.Result {
        val emitted = Files.walk(outDir)
            .filter { it.isRegularFile() && it.fileName.toString().endsWith(".kt") }
            .sorted()
            .toList()
        val sources = emitted.map { p ->
            SourceFile.kotlin(outDir.relativize(p).toString(), p.readText())
        }
        val result = KotlinCompilation().apply {
            this.sources = sources
            inheritClassPath = true
            messageOutputStream = System.out
        }.compile()
        assertEquals(
            KotlinCompilation.ExitCode.OK,
            result.exitCode,
            "generated Kotlin failed to compile:\n${result.messages}\n\n" +
                emitted.joinToString("\n\n") { "=== ${outDir.relativize(it)} ===\n${it.readText()}" },
        )
        return result
    }

    @Test
    fun `loads generates compiles and round trips json names`() {
        val corpus = corpusRoot()
        val loader = MetaDataLoader.fromUris(
            "kotlin-json-name",
            listOf(corpus.resolve("model/meta.json-name.json").toUri()),
        )
        assertTrue(loader.errors.isEmpty(), "expected zero load errors, got: ${loader.errors}")

        val outDir = Files.createTempDirectory("kt-json-name-")
        try {
            val args = mapOf("outputDir" to outDir.toString())
            KotlinNamesGenerator().apply { setArgs(args); execute(loader) }
            KotlinEntityGenerator().apply { setArgs(args); execute(loader) }
            KotlinExposedTableGenerator().apply { setArgs(args); execute(loader) }
            KotlinRepositoryGenerator().apply { setArgs(args); execute(loader) }
            KotlinFilterAllowlistGenerator().apply { setArgs(args); execute(loader) }

            val result = compileDir(outDir)

            val payload = mapper.readTree(corpus.resolve("payload.json").readText())
            val envJson = payload.get("ApiEnvelope")
            val recJson = payload.get("ApiRecord")
            val expectedCols = payload.get("expectedColumns")

            val envClass = result.classLoader.loadClass("acme.jsonname.ApiEnvelope")
            val env = mapper.treeToValue(envJson, envClass)
            val envRoundTrip = mapper.readTree(mapper.writeValueAsString(env))
            assertEquals(envJson, envRoundTrip, "ApiEnvelope JSON round-trip must use @jsonName keys")

            val recClass = result.classLoader.loadClass("acme.jsonname.ApiRecord")
            val rec = mapper.treeToValue(recJson, recClass)
            val recRoundTrip = mapper.readTree(mapper.writeValueAsString(rec))
            assertEquals(recJson, recRoundTrip, "ApiRecord JSON round-trip must use @jsonName keys")

            val recNamesClass = result.classLoader.loadClass("acme.jsonname.ApiRecordNames")
            val instance = recNamesClass.getField("INSTANCE").get(null)
            @Suppress("UNCHECKED_CAST")
            val colsByField = recNamesClass.getMethod("getCOLUMNS_BY_FIELD").invoke(instance) as Map<String, String>
            expectedCols.fields().forEachRemaining { (fieldName, expectedCol) ->
                assertEquals(expectedCol.asText(), colsByField[fieldName], "column for $fieldName")
            }

            val filterClass = result.classLoader.loadClass("acme.jsonname.ApiRecordFilterAllowlist")
            val filterInstance = filterClass.getField("INSTANCE").get(null)
            @Suppress("UNCHECKED_CAST")
            val filterFields = filterClass.getMethod("getFIELDS").invoke(filterInstance) as Set<String>
            for (f in payload.get("expectedFilterFields")) {
                assertTrue(filterFields.contains(f.asText()), "missing filter field ${f.asText()}")
            }
            @Suppress("UNCHECKED_CAST")
            val sortMap = filterClass.getMethod("getSORT").invoke(filterInstance) as Map<String, *>
            for (s in payload.get("expectedSortFields")) {
                assertTrue(sortMap.containsKey(s.asText()), "missing sort field ${s.asText()}")
            }
            Proof.proveCase("json-name-conformance/payload")
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test
    fun `rejects duplicate json names at load naming both fields`() {
        val corpus = corpusRoot()
        val thrown = assertFailsWith<RuntimeException> {
            MetaDataLoader.fromUris(
                "kotlin-json-name-collision",
                listOf(corpus.resolve("collisions/duplicate-json-name.json").toUri()),
            )
        }
        val msg = generateSequence<Throwable>(thrown) { it.cause }
            .mapNotNull { it.message }
            .joinToString("\n")
        assertTrue(msg.contains(ErrorCode.ERR_JSON_NAME_COLLISION.name), "expected ERR_JSON_NAME_COLLISION: $msg")
        assertTrue(msg.contains("code") && msg.contains("statusCode"), "expected both field names: $msg")
    }

    @Test
    fun `fieldNamesOf separates model json jsonLit column property and tableProp`() {
        val corpus = corpusRoot()
        val loader = MetaDataLoader.fromUris(
            "kotlin-json-name-full",
            listOf(corpus.resolve("full-surface/model/meta.json-name-full.json").toUri()),
        )
        val record = loader.getMetaObjectByName("acme::jsonnamefull::Record")
        val contentType = KotlinNaming.fieldNamesOf(record.getMetaField("contentType"))
        assertEquals("contentType", contentType.model)
        assertEquals("content-type", contentType.json)
        assertEquals("\"content-type\"", contentType.jsonLit)
        assertEquals("content_type", contentType.column)
        assertEquals("contentType", contentType.property)

        val dollarTag = KotlinNaming.fieldNamesOf(record.getMetaField("dollarTag"))
        assertEquals("\$tag", dollarTag.json)
        assertEquals("\"\\\$tag\"", dollarTag.jsonLit)

        val cls = KotlinNaming.fieldNamesOf(record.getMetaField("class"))
        assertEquals("class", cls.model)
        assertEquals("secret_key", cls.json)
        assertEquals("class_", cls.property)
    }

    @Test
    fun `full surface compiles and executes across csv export swapped filters controllers patch view groups tph service routes prompt render and parsers`() {
        val corpus = corpusRoot()
        val fullDir = corpus.resolve("full-surface")
        val loader = MetaDataLoader.fromUris(
            "kotlin-json-name-full-surface",
            listOf(fullDir.resolve("model/meta.json-name-full.json").toUri()),
        )
        assertTrue(loader.errors.isEmpty(), "expected zero load errors, got: ${loader.errors}")

        // Every request body and expected name below comes from the shared cases. This lane has no database,
        // so a case is answered by what a controller refuses, the allowlists, and the generated DTOs.
        val cases = mapper.readTree(fullDir.resolve("cases.json").readText())
        val record = cases.get("record")
        val createValid = record.get("createValid") as ObjectNode
        val errorPaths = record.get("expectedErrorPaths")
        val templatePrompt = cases.get("templatePrompt")

        val outDir = Files.createTempDirectory("kt-json-name-full-")
        val tplRoot = Files.createTempDirectory("kt-json-name-tpl-")
        try {
            // FilesystemProvider appends ".mustache" to @textRef; mirror full-surface/prompts/ under both spellings.
            Files.createDirectories(tplRoot.resolve("prompts"))
            val sumBody = templatePrompt.get("templateBodyModelNames").asText()
            val sumXmlBody = fullDir.resolve("prompts/summarize-xml.mustache").readText()
            Files.writeString(tplRoot.resolve("prompts/summarize.mustache"), sumBody)
            Files.writeString(tplRoot.resolve("prompts/summarize.mustache.mustache"), sumBody)
            Files.writeString(tplRoot.resolve("prompts/summarize-xml.mustache"), sumXmlBody)
            Files.writeString(tplRoot.resolve("prompts/summarize-xml.mustache.mustache"), sumXmlBody)

            val args = mapOf("outputDir" to outDir.toString())
            val renderArgs = mapOf(
                "outputDir" to outDir.toString(),
                KotlinRenderHelperGenerator.ARG_TEMPLATE_ROOT to tplRoot.toString(),
            )
            val reportGen = KotlinReportExportGenerator().apply { setArgs(args) }
            val ctrlGen = KotlinSpringControllerGenerator().apply { setArgs(args) }
            val allGens = listOf(
                KotlinNamesGenerator().apply { setArgs(args) },
                KotlinEntityGenerator().apply { setArgs(args) },
                KotlinExposedTableGenerator().apply { setArgs(args) },
                KotlinRepositoryGenerator().apply { setArgs(args) },
                KotlinFilterAllowlistGenerator().apply { setArgs(args) },
                reportGen,
                ctrlGen,
                KotlinServiceGenerator().apply { setArgs(args) },
                KotlinServiceRoutesGenerator().apply { setArgs(args) },
                KotlinRenderHelperGenerator().apply { setArgs(renderArgs) },
                KotlinOutputParserGenerator().apply { setArgs(args) },
                KotlinOutputPromptGenerator().apply { setArgs(args) },
            )
            ctrlGen.setRun(allGens)
            for (g in allGens) g.execute(loader)

            val byName = Files.walk(outDir)
                .filter { it.isRegularFile() && it.fileName.toString().endsWith(".kt") }
                .toList()
                .associate { it.fileName.toString() to it.readText() }

            // Compile EVERY generated Kotlin file together (proves $tag escaping, TPH, controllers, service routes, prompts, parsers).
            val compiled = compileDir(outDir)
            val cl = compiled.classLoader

            // 1. Report export CSV (#2): headers and cells use @jsonName; secrets omitted.
            val exportSrc = byName["RecordExport.kt"] ?: error("missing RecordExport.kt")
            assertTrue(exportSrc.contains("\"content-type\""), "RecordExport must use @jsonName 'content-type'")
            assertFalse(exportSrc.contains("\"contentType\""), "RecordExport must not use model name 'contentType'")
            val recordJson = createValid.deepCopy()
                .put("record_id", 7)
                .put("status-code", record.get("expectedDefaultStatusCode").asInt())
                .put("created_at", "2026-12-31T00:00:00Z")
                .put("order_state", "draft")
            val recordClass = cl.loadClass("acme.jsonnamefull.Record")
            val recordObj = mapper.treeToValue(recordJson, recordClass)
            val exportClass = cl.loadClass("acme.jsonnamefull.RecordExport")
            val exportInst = exportClass.getField("INSTANCE").get(null)
            val csvBytes = exportClass.getMethod("csv", List::class.java).invoke(exportInst, listOf(recordObj)) as ByteArray
            val csvLines = String(csvBytes, StandardCharsets.UTF_8).trim().split("\r\n")
            assertEquals(2, csvLines.size, "expected header + 1 data row:\n${csvLines.joinToString("\n")}")
            assertTrue(csvLines[0].startsWith("record_id,content-type,@type,\$tag,"), "CSV header must use @jsonName: ${csvLines[0]}")
            val header = csvLines[0].split(",")
            for (name in record.get("csv").get("expectedHeaders")) assertTrue(name.asText() in header, "missing CSV header ${name.asText()}: $header")
            for (name in record.get("csv").get("forbiddenHeaders")) assertFalse(name.asText() in header, "forbidden CSV header ${name.asText()}: $header")
            assertTrue(csvLines[1].contains("application/json") && csvLines[1].contains("active-label"), "CSV cells must be populated: ${csvLines[1]}")

            // 2. Swapped filter allowlist (#27): no plain-name fallback; 'code' -> STRING, 'legacy_code' -> NUMBER.
            val filterClass = cl.loadClass("acme.jsonnamefull.RecordFilterAllowlist")
            val filterInst = filterClass.getField("INSTANCE").get(null)
            @Suppress("UNCHECKED_CAST")
            val filterFields = filterClass.getMethod("getFIELDS").invoke(filterInst) as Set<String>
            assertTrue("content-type" in filterFields && "@type" in filterFields && "\$tag" in filterFields && "code" in filterFields && "legacy_code" in filterFields)
            assertFalse("contentType" in filterFields, "model name must not be in filter allowlist")
            @Suppress("UNCHECKED_CAST")
            val rulesMap = filterClass.getMethod("getRULES").invoke(filterInst) as Map<String, Any>
            val codeRule = rulesMap["code"] ?: error("missing RULES[\"code\"]")
            val legacyCodeRule = rulesMap["legacy_code"] ?: error("missing RULES[\"legacy_code\"]")
            assertEquals("STRING", codeRule.javaClass.getMethod("getKind").invoke(codeRule).toString(), "swapped 'code' must be STRING")
            assertEquals("NUMBER", legacyCodeRule.javaClass.getMethod("getKind").invoke(legacyCodeRule).toString(), "swapped 'legacy_code' must be NUMBER")
            @Suppress("UNCHECKED_CAST")
            val sortMap = filterClass.getMethod("getSORT").invoke(filterInst) as Map<String, Any>
            val list = record.get("list")
            fun filtered(case: String) = list.get(case).asText().substringAfter("filter[").substringBefore("]")
            fun sorted(case: String) = list.get(case).asText().substringBefore(":")
            for (case in listOf("filterValid", "filterSwappedString", "filterSwappedInt")) assertTrue(filtered(case) in filterFields, case)
            assertFalse(filtered("filterModelNameRejected") in filterFields)
            for (case in listOf("sortDefaultOrder", "sortSwappedString", "sortRenamedPk")) assertTrue(sorted(case) in sortMap, case)
            assertFalse(sorted("sortModelNameRejected") in sortMap)
            val defaultRule = sortMap.getValue(sorted("sortDefaultOrder"))
            assertEquals(list.get("expectedSortDefaultDir").asText(), defaultRule.javaClass.getMethod("getDefaultOrder").invoke(defaultRule))

            // 3. Controller PATCH, create error paths, decimal check, nested VO/array/map paths, redaction (#3-#22).
            val ctrlSrc = byName["RecordController.kt"] ?: error("missing RecordController.kt")
            assertTrue(ctrlSrc.contains("body.has(\"content-type\")"), "RecordController PATCH must check body.has(\"content-type\")")
            assertFalse(ctrlSrc.contains("body.has(\"contentType\")"), "RecordController PATCH must not check model name")
            assertTrue(ctrlSrc.contains("stripCredentials(mapper, row, \"class_\")"), "RecordController must pass Kotlin property name class_ to stripCredentials")

            val validator = Validation.buildDefaultValidatorFactory().validator
            val recordCtrlClass = cl.loadClass("acme.jsonnamefull.RecordController")
            val recordCtrl = recordCtrlClass.getConstructor(ObjectMapper::class.java, jakarta.validation.Validator::class.java)
                .newInstance(mapper, validator)

            // 3a. Redaction (#6): secret_key stripped while publicClass ("class") is preserved!
            val redactMethod = recordCtrlClass.classLoader.loadClass("acme.jsonnamefull.RecordControllerKt")
                .getDeclaredMethod("redactRecord", ObjectMapper::class.java, recordClass)
                .apply { isAccessible = true }
            val redacted = mapper.valueToTree<com.fasterxml.jackson.databind.JsonNode>(redactMethod.invoke(null, mapper, recordObj))
            for (name in record.get("expectedReadKeys")) assertTrue(redacted.has(name.asText()), "missing read key ${name.asText()}: $redacted")
            for (name in record.get("forbiddenReadKeys")) assertFalse(redacted.has(name.asText()), "forbidden read key ${name.asText()}: $redacted")
            assertEquals(createValid.get("class"), redacted.get("class"), "non-secret @jsonName 'class' must NOT be redacted: $redacted")

            // 3b. issues[].path uses @jsonName: missing required, a scalar limit, nested VO/array/map, decimal range.
            val create = recordCtrlClass.getMethod("create", com.fasterxml.jackson.databind.JsonNode::class.java)
            fun createPaths(body: com.fasterxml.jackson.databind.JsonNode): Set<List<Any>> {
                val response = create.invoke(recordCtrl, body) as ResponseEntity<*>
                assertEquals(400, response.statusCode.value())
                return issuePaths(response.body)
            }
            fun path(node: com.fasterxml.jackson.databind.JsonNode): List<Any> =
                node.map { if (it.isInt) it.asInt() else it.asText() }

            val missing = createPaths(mapper.createObjectNode())
            for (name in errorPaths.get("missingRequired")) assertTrue(listOf(name.asText()) in missing, "missing ${name.asText()}: $missing")
            val tooLong = createPaths(createValid.deepCopy().put("content-type", "x".repeat(41)))
            assertTrue(path(errorPaths.get("scalarConstraint")) in tooLong, "scalar constraint: $tooLong")
            val nested = createPaths(record.get("invalidNested"))
            for (case in listOf("nestedSingle", "nestedArray", "nestedMap")) assertTrue(path(errorPaths.get(case)) in nested, "$case: $nested")
            val outOfRange = createPaths(createValid.deepCopy().put("unit_price", 99999999.99))
            assertTrue(listOf("unit_price") in outOfRange, "out-of-range unit_price must report [\"unit_price\"]: $outOfRange")

            // 3c. PATCH null on a required @jsonName.
            val patchResp = recordCtrlClass.getMethod("update", Long::class.javaPrimitiveType, com.fasterxml.jackson.databind.JsonNode::class.java)
                .invoke(recordCtrl, 1L, record.get("patchNullRequired")) as ResponseEntity<*>
            assertEquals(400, patchResp.statusCode.value())
            val patchPaths = issuePaths(patchResp.body)
            assertTrue(listOf("content-type") in patchPaths, "PATCH null content-type must report [\"content-type\"]: $patchPaths")

            // 4. GroupedRecord create/update view groups (#7, #10, #20).
            val grpCtrlSrc = byName["GroupedRecordController.kt"] ?: error("missing GroupedRecordController.kt")
            assertTrue(grpCtrlSrc.contains("retain(listOf(\"display_name\", \"api_envelope\"))"), "GroupedRecord create group must retain wire names")
            val grpCtrlClass = cl.loadClass("acme.jsonnamefull.GroupedRecordController")
            val grpCtrl = grpCtrlClass.getConstructor(ObjectMapper::class.java, jakarta.validation.Validator::class.java)
                .newInstance(mapper, validator)
            val grpCreateBad = grpCtrlClass.getMethod("create", com.fasterxml.jackson.databind.JsonNode::class.java)
                .invoke(grpCtrl, mapper.readTree("""{"display_name": "ab"}""")) as ResponseEntity<*>
            assertEquals(400, grpCreateBad.statusCode.value())
            assertTrue(path(errorPaths.get("groupedCreateView")) in issuePaths(grpCreateBad.body), "create view validator must report [\"display_name\"]: ${issuePaths(grpCreateBad.body)}")

            val grpPatchBad = grpCtrlClass.getMethod("update", Long::class.javaPrimitiveType, com.fasterxml.jackson.databind.JsonNode::class.java)
                .invoke(grpCtrl, 1L, mapper.readTree("""{"display_name": "ab"}""")) as ResponseEntity<*>
            assertEquals(400, grpPatchBad.statusCode.value())
            assertTrue(listOf("display_name") in issuePaths(grpPatchBad.body), "update view validator must report [\"display_name\"]: ${issuePaths(grpPatchBad.body)}")

            // 5. TPH AssetController (#13-#16): JSON names in create and PATCH bodies, model names in the lists the code reads.
            val assetCtrlSrc = byName["AssetController.kt"] ?: error("missing AssetController.kt")
            assertTrue(assetCtrlSrc.contains("AssetIdentityFields: List<String> = listOf(\"id\")"), "AssetIdentityFields holds model names:\n$assetCtrlSrc")
            assertTrue(assetCtrlSrc.contains("AssetNonNullFields: Set<String> = setOf(\"id\", \"createdAt\")"), "AssetNonNullFields holds model names:\n$assetCtrlSrc")
            assertTrue(assetCtrlSrc.contains("body.has(\"bridge_span\")"), "BridgeAsset PATCH must check body.has(\"bridge_span\")")
            val assetCtrlClass = cl.loadClass("acme.jsonnamefull.AssetController")
            val assetCtrl = assetCtrlClass.getConstructor(ObjectMapper::class.java, jakarta.validation.Validator::class.java)
                .newInstance(mapper, validator)
            val assetPatchNull = assetCtrlClass.getMethod("updateBridge", Long::class.javaPrimitiveType, com.fasterxml.jackson.databind.JsonNode::class.java)
                .invoke(assetCtrl, 1L, mapper.readTree("""{"bridge_span": null}""")) as ResponseEntity<*>
            assertEquals(400, assetPatchNull.statusCode.value())
            assertTrue(listOf("bridge_span") in issuePaths(assetPatchNull.body), "TPH PATCH null must report [\"bridge_span\"]")

            // Each subtype's JSON type carries its own JSON names; inside, the row is the one union type.
            val tph = cases.get("tph")
            val assetClass = cl.loadClass("acme.jsonnamefull.Asset")
            val assetWire = cl.loadClass("acme.jsonnamefull.AssetWire")
            val assetWireObj = assetWire.getField("INSTANCE").get(null)
            for ((kind, create, expected) in listOf(
                Triple("Bridge", "bridgeCreate", "expectedBridgeKeys"),
                Triple("Tunnel", "tunnelCreate", "expectedTunnelKeys"),
            )) {
                val sent = tph.get(create).deepCopy<ObjectNode>()
                    .put("asset_id", 1)
                    .put(tph.get("discriminatorJsonName").asText(), kind)
                val typed = mapper.treeToValue(sent, cl.loadClass("acme.jsonnamefull.AssetWire\$${kind}Json"))
                val row = typed.javaClass.getMethod("toAsset").invoke(typed)
                val reply = mapper.valueToTree<ObjectNode>(assetWire.getMethod("of", assetClass).invoke(assetWireObj, row))
                assertEquals(tph.get(expected).map { it.asText() }.toSet(), reply.fieldNames().asSequence().toSet(), "$kind answers its own JSON names")
                for ((key, value) in sent.fields()) assertEquals(value.asText(), reply.get(key).asText(), "$kind: $key survives the way in and out")
            }

            // 6. Keyed service routes (#24, #25): injects borrowed key under "record_id" & readInput resolves @jsonName without 500.
            val svcRoutesSrc = byName["JsonnamefullServiceRoutes.kt"] ?: error("missing JsonnamefullServiceRoutes.kt")
            assertTrue(svcRoutesSrc.contains("given.set<JsonNode>(\"record_id\""), "ServiceRoutes must inject path key as \"record_id\"")
            val svcClass = cl.loadClass("acme.jsonnamefull.JsonnamefullService")
            val bodiesInterface = cl.loadClass("acme.jsonnamefull.JsonnamefullBodies")
            val actorsInterface = cl.loadClass("acme.jsonnamefull.Actors")
            val svcRoutesClass = cl.loadClass("acme.jsonnamefull.JsonnamefullServiceRoutes")
            val keyedOp = cases.get("keyedOp")
            val archived = mutableListOf<com.fasterxml.jackson.databind.JsonNode>()
            val archiveResult = mapper.treeToValue(
                mapper.createObjectNode().put("record_id", 42).put("archived_at", "2026-12-31T00:00:00Z"),
                cl.loadClass("acme.jsonnamefull.ArchiveResult"),
            )
            val dummyBodies = Proxy.newProxyInstance(cl, arrayOf(bodiesInterface)) { _, _, args ->
                archived.add(mapper.valueToTree(args.first { it.javaClass.simpleName == "ArchiveInput" }))
                archiveResult
            }
            val dummySvc = svcClass.getConstructor(bodiesInterface).newInstance(dummyBodies)
            val dummyActors = Proxy.newProxyInstance(cl, arrayOf(actorsInterface)) { _, _, _ -> "actor" }
            val svcRoutes = svcRoutesClass.getConstructor(
                svcClass, actorsInterface, ObjectMapper::class.java, jakarta.validation.Validator::class.java,
            ).newInstance(dummySvc, dummyActors, mapper, validator)
            val archiveMethod = svcRoutesClass.getMethod(
                keyedOp.get("operation").asText(), Long::class.javaPrimitiveType, com.fasterxml.jackson.databind.JsonNode::class.java,
                jakarta.servlet.http.HttpServletRequest::class.java,
            )
            // Missing required "archive_reason" while "record_id" is injected from path -> must throw ServiceRefusal(400), NOT NoSuchFieldException (500)!
            val invEx = assertFailsWith<InvocationTargetException> {
                archiveMethod.invoke(svcRoutes, 42L, mapper.readTree("{}"), MockHttpServletRequest())
            }
            val refusal = invEx.targetException
            assertEquals("acme.jsonnamefull.ServiceRefusal", refusal.javaClass.name, "expected ServiceRefusal, got: $refusal")
            assertEquals(400, refusal.javaClass.getMethod("getStatus").invoke(refusal))
            val refusalPaths = issuePaths(refusal.javaClass.getMethod("getBody").invoke(refusal))
            assertTrue(listOf("archive_reason") in refusalPaths, "service route readInput must report [\"archive_reason\"]: $refusalPaths")
            val archiveResp = archiveMethod.invoke(svcRoutes, 42L, keyedOp.get("body"), MockHttpServletRequest()) as ResponseEntity<*>
            assertEquals(200, archiveResp.statusCode.value())
            val expectedInput = (keyedOp.get("body").deepCopy<ObjectNode>()).put(keyedOp.get("pathKeyJsonName").asText(), 42)
            assertEquals(mapper.readTree(mapper.writeValueAsString(expectedInput)), mapper.readTree(mapper.writeValueAsString(archived.single())))

            // 7. Mustache prompt render keeps MODEL names (contentType, createdAt), NOT @jsonName.
            val payloadClass = cl.loadClass("acme.jsonnamefull.PromptPayload")
            val promptPayload = payloadClass.getConstructor(String::class.java, String::class.java)
                .newInstance(templatePrompt.get("payload").get("contentType").asText(), templatePrompt.get("payload").get("createdAt").asText())
            val helperClass = cl.loadClass("acme.jsonnamefull.prompts.SummarizeJsonRenderHelper")
            val helperInst = helperClass.getField("INSTANCE").get(null)
            val rendered = helperClass.getMethod("render", payloadClass, com.metaobjects.render.Provider::class.java)
                .invoke(helperInst, promptPayload, FilesystemProvider(tplRoot)) as String
            assertEquals(templatePrompt.get("expectedRendered").asText(), rendered.trim())

            // 8. Output parsers: JSON parses @jsonName keys; XML extracts model names.
            val jsonParserClass = cl.loadClass("acme.jsonnamefull.prompts.SummarizeJsonParser")
            val jsonParserInst = jsonParserClass.getField("INSTANCE").get(null)
            val parsedEnv = jsonParserClass.getMethod("parseSummarizeJson", String::class.java)
                .invoke(jsonParserInst, templatePrompt.get("jsonReply").asText())
            assertEquals("text/plain", parsedEnv.javaClass.getMethod("getMimeType").invoke(parsedEnv))
            assertEquals("Note", parsedEnv.javaClass.getMethod("getAtType").invoke(parsedEnv))
            assertEquals("ok", parsedEnv.javaClass.getMethod("getDollarTag").invoke(parsedEnv))

            val xmlParserClass = cl.loadClass("acme.jsonnamefull.prompts.SummarizeXmlParser")
            val xmlParserInst = xmlParserClass.getField("INSTANCE").get(null)
            val xmlResult = xmlParserClass.getMethod(
                "extractLenient", MetaDataLoader::class.java, String::class.java, com.metaobjects.render.extract.ExtractOptions::class.java,
            ).invoke(
                xmlParserInst, loader,
                templatePrompt.get("xmlReply").asText(),
                com.metaobjects.render.extract.ExtractOptions.defaults(),
            ) as com.metaobjects.render.extract.ExtractionResult<*>
            val xmlMirror = xmlResult.data ?: error("expected non-null XML extracted mirror")
            assertEquals("text/plain", xmlMirror.javaClass.getMethod("getMimeType").invoke(xmlMirror))
            assertEquals("Note", xmlMirror.javaClass.getMethod("getAtType").invoke(xmlMirror))
            assertEquals("ok", xmlMirror.javaClass.getMethod("getDollarTag").invoke(xmlMirror))

            // @storage: flattened stays nested on the JSON wire, under the JSON names.
            val flatLoader = MetaDataLoader.fromUris(
                "kotlin-json-name-flat",
                listOf(fullDir.resolve("model/meta.json-name-flattened.json").toUri()),
            )
            val flatDir = outDir.resolve("flat")
            KotlinEntityGenerator().apply { setArgs(mapOf("outputDir" to flatDir.toString())); execute(flatLoader) }
            val expectedKeys = cases.get("flattened").get("nestedPortsExpectedKeys").map { it.asText() }
            val orderJson = mapper.createObjectNode().put(expectedKeys[0], 1)
            for (key in expectedKeys.drop(1)) orderJson.putObject(key).put("street_line", "1 Main").put("city", "Springfield")
            val order = mapper.treeToValue(orderJson, compileDir(flatDir).classLoader.loadClass("acme.jsonnameflat.FlatOrder"))
            assertEquals(orderJson, mapper.readTree(mapper.writeValueAsString(order)))
            Proof.proveCase("json-name-conformance/full-surface/cases")
        } finally {
            outDir.toFile().deleteRecursively()
            tplRoot.toFile().deleteRecursively()
        }
    }

    @Test
    fun `report export csv uses jsonName while xml keeps model names`() {
        val meta = """
            {
              "metadata.root": {
                "package": "acme::rptjson",
                "children": [
                  {
                    "object.entity": {
                      "name": "Entry",
                      "children": [
                        { "source.rdb": { "@table": "entries" } },
                        { "field.long": { "name": "id" } },
                        { "field.string": { "name": "contentType", "@jsonName": "content-type", "@required": true } },
                        { "field.string": { "name": "atType", "@jsonName": "@type", "@required": true } },
                        { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } },
                        { "dimension.attribute": { "name": "contentType", "@of": "Entry.contentType" } },
                        { "dimension.attribute": { "name": "atType", "@of": "Entry.atType" } },
                        { "measure.aggregate": { "name": "entries", "@agg": "count", "@of": "Entry.id" } }
                      ]
                    }
                  },
                  {
                    "object.report": {
                      "name": "EntryReport",
                      "@from": "Entry",
                      "@dimensions": ["contentType", "atType"],
                      "@measures": ["entries"],
                      "children": [
                        { "source.rdb": { "@kind": "view", "@table": "v_entry_report" } }
                      ]
                    }
                  }
                ]
              }
            }
        """.trimIndent()
        val loader = loadString("rpt-json", meta)
        // Attach @jsonName onto the cached ReportReadModel fields to exercise KotlinReportExportGenerator.exportSource (#1).
        val reportObj = loader.getMetaObjectByName("acme::rptjson::EntryReport")
        val readModel = com.metaobjects.reporting.ReportReadModel.of(reportObj)
        readModel.getMetaField("contentType").addChild(com.metaobjects.attr.StringAttribute.create("jsonName", "content-type"))
        readModel.getMetaField("atType").addChild(com.metaobjects.attr.StringAttribute.create("jsonName", "@type"))
        val outDir = Files.createTempDirectory("kt-rpt-json-")
        try {
            val args = mapOf("outputDir" to outDir.toString())
            KotlinEntityGenerator().apply { setArgs(args); execute(loader) }
            KotlinReportExportGenerator().apply { setArgs(args); execute(loader) }
            val compiled = compileDir(outDir)
            val cl = compiled.classLoader

            val rowClass = cl.loadClass("acme.rptjson.EntryReport")
            val row = rowClass.getConstructor(String::class.java, String::class.java, Long::class.javaPrimitiveType)
                .newInstance("text/csv", "note", 3L)
            val expClass = cl.loadClass("acme.rptjson.EntryReportExport")
            val expInst = expClass.getField("INSTANCE").get(null)

            val csv = String(expClass.getMethod("csv", List::class.java).invoke(expInst, listOf(row)) as ByteArray, StandardCharsets.UTF_8)
            assertEquals("content-type,@type,entries\r\ntext/csv,note,3\r\n", csv)

            val xml = String(expClass.getMethod("xml", List::class.java).invoke(expInst, listOf(row)) as ByteArray, StandardCharsets.UTF_8)
            assertEquals("<EntryReport><row><contentType>text/csv</contentType><atType>note</atType><entries>3</entries></row></EntryReport>", xml)
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test
    fun `provided vo non-required validators and extract toStrict use jsonName`() {
        val providedNs = KotlinJsonNameConformanceTest::class.java.name
        val meta = """
            {
              "metadata.root": {
                "package": "acme::provjson",
                "children": [
                  {
                    "object.value": {
                      "name": "ProvidedInnerMeta",
                      "@provided": true,
                      "children": [
                        { "field.string": { "name": "innerNote", "@jsonName": "inner_note", "@maxLength": 5 } }
                      ]
                    }
                  },
                  {
                    "object.value": {
                      "name": "ProvidedExtMeta",
                      "@provided": true,
                      "children": [
                        { "field.string": { "name": "mimeType", "@jsonName": "mime-type", "@required": true, "@maxLength": 10 } },
                        { "field.string": { "name": "tagCode", "@jsonName": "tag_code", "children": [{ "validator.regex": { "name": "rx", "@pattern": "^[a-z]+$" } }] } },
                        { "field.int": { "name": "scoreVal", "@jsonName": "score_val", "children": [{ "validator.numeric": { "name": "rng", "@min": 1, "@max": 100 } }] } },
                        { "field.enum": { "name": "tierKind", "@jsonName": "tier_kind", "@values": ["gold", "silver"] } },
                        { "field.object": { "name": "innerMeta", "@jsonName": "inner_meta", "@objectRef": "ProvidedInnerMeta" } }
                      ]
                    }
                  },
                  {
                    "object.entity": {
                      "name": "Item",
                      "children": [
                        { "source.rdb": { "@table": "items" } },
                        { "field.long": { "name": "id" } },
                        { "field.object": { "name": "extMeta", "@jsonName": "ext_meta", "@objectRef": "ProvidedExtMeta", "@storage": "jsonb" } },
                        { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
                      ]
                    }
                  },
                  {
                    "template.prompt": {
                      "name": "ExtractExt",
                      "@textRef": "extract-ext.mustache",
                      "@payloadRef": "ProvidedInnerMeta",
                      "@responseRef": "ProvidedExtMeta",
                      "@responseFormat": "json"
                    }
                  }
                ]
              }
            }
        """.trimIndent()
        val loader = loadString("prov-json", meta)
        val outDir = Files.createTempDirectory("kt-prov-json-")
        try {
            val args = mapOf(
                "outputDir" to outDir.toString(),
                "providedEnumNamespace" to providedNs,
            )
            KotlinEntityGenerator().apply { setArgs(args); execute(loader) }
            KotlinOutputParserGenerator().apply { setArgs(args); execute(loader) }
            val compiled = compileDir(outDir)
            val cl = compiled.classLoader

            // #23: non-required @provided VO checks report @jsonName in violation paths.
            val itemClass = cl.loadClass("acme.provjson.Item")
            val badProvided = ProvidedExtMeta(
                mimeType = "too-long-mime-type",
                tagCode = "BAD123",
                scoreVal = 999,
                tierKind = "bronze",
                innerMeta = ProvidedInnerMeta(innerNote = "toolong"),
            )
            val item = itemClass.getConstructor(Long::class.javaObjectType, ProvidedExtMeta::class.java)
                .newInstance(1L, badProvided)
            val validator = Validation.buildDefaultValidatorFactory().validator
            val violations = validator.validate(item)
            val paths = violations.map { it.propertyPath.toString() }.toSet()
            assertTrue(paths.any { it.endsWith("mime-type") }, "expected mime-type in violation paths: $paths")
            assertTrue(paths.any { it.endsWith("tag_code") }, "expected tag_code in violation paths: $paths")
            assertTrue(paths.any { it.endsWith("score_val") }, "expected score_val in violation paths: $paths")
            assertTrue(paths.any { it.endsWith("tier_kind") }, "expected tier_kind in violation paths: $paths")
            assertTrue(paths.any { it.contains("inner_meta") && it.endsWith("inner_note") }, "expected inner_meta.inner_note in violation paths: $paths")

            // #28: ProvidedExtMetaExtracted.toStrict() keys map by @jsonName so Jackson binds ProvidedExtMeta.
            val parserClass = cl.loadClass("acme.provjson.prompts.ExtractExtParser")
            val parserInst = parserClass.getField("INSTANCE").get(null)
            val extracted = parserClass.getMethod(
                "extractLenient", MetaDataLoader::class.java, String::class.java, com.metaobjects.render.extract.ExtractOptions::class.java,
            ).invoke(
                parserInst, loader,
                """{"mime-type":"text/plain","tag_code":"ok","score_val":42,"tier_kind":"gold","inner_meta":{"inner_note":"hi"}}""",
                com.metaobjects.render.extract.ExtractOptions.defaults(),
            ) as com.metaobjects.render.extract.ExtractionResult<*>
            val mirror = extracted.data ?: error("expected non-null extracted mirror")
            val strict = mirror.javaClass.getMethod("toStrict").invoke(mirror) as ProvidedExtMeta
            assertEquals("text/plain", strict.mimeType)
            assertEquals("ok", strict.tagCode)
            assertEquals(42, strict.scoreVal)
            assertEquals("gold", strict.tierKind)
            assertEquals("hi", strict.innerMeta?.innerNote)
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test
    fun `service routes stripCredentials uses propertyName and api docs documents escaped property names`() {
        // #26: service-routes passes Kotlin propertyName ("class_") to stripCredentials, preserving @jsonName "class".
        val meta = """
            {
              "metadata.root": {
                "package": "acme::svcredact",
                "children": [
                  {
                    "object.entity": {
                      "name": "SecretRec",
                      "children": [
                        { "source.rdb": { "@table": "secret_recs" } },
                        { "field.long": { "name": "id", "@jsonName": "secret_id" } },
                        { "field.string": { "name": "class", "@jsonName": "secret_key", "@secret": true } },
                        { "field.string": { "name": "publicClass", "@jsonName": "class" } },
                        { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
                      ]
                    }
                  },
                  {
                    "object.value": {
                      "name": "RotateInput",
                      "children": [
                        { "field.long": { "name": "secretId", "extends": "SecretRec.id" } },
                        { "field.string": { "name": "reason", "@jsonName": "rotate_reason", "@required": true } }
                      ]
                    }
                  },
                  {
                    "object.value": {
                      "name": "RotateResult",
                      "children": [
                        { "field.boolean": { "name": "ok", "@jsonName": "is_ok", "@required": true } }
                      ]
                    }
                  },
                  {
                    "api.operational": {
                      "name": "SecretApi",
                      "children": [
                        { "operation.query": { "name": "getLatest", "@outputRef": "SecretRec", "@public": true } },
                        { "operation.command": { "name": "rotateSecret", "@target": "SecretRec", "@keyed": true, "@inputRef": "RotateInput", "@outputRef": "RotateResult", "@public": true } }
                      ]
                    }
                  }
                ]
              }
            }
        """.trimIndent()
        val loader = loadString("svc-redact", meta)
        val outDir = Files.createTempDirectory("kt-svc-redact-")
        try {
            val args = mapOf("outputDir" to outDir.toString())
            KotlinEntityGenerator().apply { setArgs(args); execute(loader) }
            KotlinServiceGenerator().apply { setArgs(args); execute(loader) }
            KotlinServiceRoutesGenerator().apply { setArgs(args); execute(loader) }
            val routesSrc = outDir.resolve("acme/svcredact/SvcredactServiceRoutes.kt").readText()
            assertTrue(routesSrc.contains("stripCredentials(objectMapper, service.getLatest(pathId, actors.actorOf(request)), \"class_\")"), routesSrc)
            // #25: keyed op borrows renamed PK under its JSON wire name ("secret_id")!
            assertTrue(routesSrc.contains("given.set<JsonNode>(\"secret_id\""), "keyed op must inject borrowed PK as \"secret_id\":\n$routesSrc")

            val compiled = compileDir(outDir)
            val cl = compiled.classLoader
            val recClass = cl.loadClass("acme.svcredact.SecretRec")
            val rec = recClass.getConstructor(Long::class.javaObjectType, String::class.java, String::class.java)
                .newInstance(1L, "hidden-secret", "visible-class")
            val resClass = cl.loadClass("acme.svcredact.RotateResult")
            val res = resClass.getConstructor(Boolean::class.javaPrimitiveType).newInstance(true)
            val svcClass = cl.loadClass("acme.svcredact.SvcredactService")
            val bodiesInterface = cl.loadClass("acme.svcredact.SvcredactBodies")
            val actorsInterface = cl.loadClass("acme.svcredact.Actors")
            val routesClass = cl.loadClass("acme.svcredact.SvcredactServiceRoutes")
            val bodies = Proxy.newProxyInstance(cl, arrayOf(bodiesInterface)) { _, method, _ ->
                if (method.name == "getLatest") rec else res
            }
            val svc = svcClass.getConstructor(bodiesInterface).newInstance(bodies)
            val actors = Proxy.newProxyInstance(cl, arrayOf(actorsInterface)) { _, _, _ -> "actor" }
            val routes = routesClass.getConstructor(
                svcClass, actorsInterface, ObjectMapper::class.java, jakarta.validation.Validator::class.java,
            ).newInstance(svc, actors, mapper, Validation.buildDefaultValidatorFactory().validator)
            val resp = routesClass.getMethod("getLatest", Long::class.javaPrimitiveType, jakarta.servlet.http.HttpServletRequest::class.java)
                .invoke(routes, 1L, MockHttpServletRequest()) as ResponseEntity<*>
            val bodyNode = mapper.valueToTree<com.fasterxml.jackson.databind.JsonNode>(resp.body)
            assertFalse(bodyNode.has("secret_key"), "secret_key must be stripped: $bodyNode")
            assertEquals("visible-class", bodyNode.get("class")?.asText(), "non-secret 'class' must stay: $bodyNode")

            // #25 runtime: keyed command injects "secret_id" from path so MetaUnknownBodyKeys accepts it and calls service!
            val rotateResp = routesClass.getMethod(
                "rotateSecret", Long::class.javaPrimitiveType, com.fasterxml.jackson.databind.JsonNode::class.java,
                jakarta.servlet.http.HttpServletRequest::class.java,
            ).invoke(routes, 99L, mapper.readTree("""{"rotate_reason": "scheduled"}"""), MockHttpServletRequest()) as ResponseEntity<*>
            assertEquals(200, rotateResp.statusCode.value())
            val rotateBody = mapper.valueToTree<com.fasterxml.jackson.databind.JsonNode>(rotateResp.body)
            assertEquals(true, rotateBody.get("is_ok")?.asBoolean())
        } finally {
            outDir.toFile().deleteRecursively()
        }

        // #29: KotlinApiModelBuilder documents Kotlin property name ("class_") for renamed fields.
        val apiCorpus = corpusRoot().parent.resolve("api-field-names-conformance/model/meta.api-fields.json")
        val apiLoader = MetaDataLoader.fromUris("kotlin-api-docs-names", listOf(apiCorpus.toUri()))
        val model = KotlinApiModelBuilder(Fr019SharedEnum.ProvidedEnumConfig.DECLARATION_PACKAGE).build(apiLoader, "api-fields")
        val recordUnit = model.units.firstOrNull { it.node == "Record" } ?: error("missing Record unit in API model")
        val entitySymbol = recordUnit.symbols.firstOrNull { it.fields.isNotEmpty() } ?: error("missing Record symbol with fields")
        val docFieldNames = entitySymbol.fields.map { it.name }
        assertTrue("class_" in docFieldNames, "API docs must document Kotlin property 'class_', got: $docFieldNames")
        assertFalse("class" in docFieldNames, "API docs must not document raw 'class', got: $docFieldNames")
    }

    @Suppress("UNCHECKED_CAST")
    private fun issuePaths(body: Any?): Set<List<Any>> {
        val map = body as? Map<String, Any?> ?: error("expected map body, got: $body")
        val issues = map["issues"] as? List<Map<String, Any?>> ?: error("missing issues in $map")
        return issues.mapNotNull { it["path"] as? List<Any> }.toSet()
    }
}
