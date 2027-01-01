package com.metaobjects.generator.kotlin

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import com.metaobjects.field.EnumField
import com.metaobjects.field.MetaField
import com.metaobjects.generator.GeneratorException
import com.metaobjects.loader.LoaderOptions
import com.metaobjects.loader.MetaDataLoader
import com.metaobjects.loader.uri.URIHelper
import com.metaobjects.metadata.ktx.loadString
import com.metaobjects.`object`.MetaObject
import com.metaobjects.render.FilesystemProvider
import com.tschuchort.compiletesting.KotlinCompilation
import com.tschuchort.compiletesting.SourceFile
import jakarta.validation.Validation
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import java.nio.file.Files
import java.nio.file.Path
import kotlin.io.path.isRegularFile
import kotlin.io.path.readText
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import com.metaobjects.testsupport.Proof

private val sharedEnumProof = Proof.proveTogether("codegen-conformance/shared-provided-enum", 8)

private val providedVoProof = Proof.proveTogether("codegen-conformance/provided-value-object", 4)

/**
 * Cross-port FR-019 conformance (Kotlin). Loads the shared fixture
 * `fixtures/codegen-conformance/shared-provided-enum/input/meta.json` and asserts the two FR-019
 * behaviors (ADR-0026):
 *  - Shared materialization — a package-level abstract `field.enum` (`Priority`) extended by TWO
 *    entities is materialized ONCE as a standalone `enum class Priority`; both data classes type
 *    their property as it (no per-entity redeclaration).
 *  - `@provided` — a package-level abstract `field.enum` (`Currency`, `@provided: true`) is NOT
 *    materialized; consuming data classes reference it at the configured namespace
 *    (`<ns>.Currency`). A referenced provided enum with no configured namespace is a codegen-time
 *    error naming the enum.
 */
class KotlinFr019SharedProvidedConformanceTest {

    private fun loadFixture(): MetaDataLoader {
        val fixture = Path.of(System.getProperty("user.dir"))
            .resolve("../../..").normalize()
            .resolve("fixtures/codegen-conformance/shared-provided-enum/input/meta.json")
        assertTrue(Files.exists(fixture), "shared FR-019 fixture missing at $fixture")
        return loadString("sharedProvidedEnumFixture", Files.readString(fixture))
    }

    private fun generate(providedEnumNamespace: String?): Path {
        val out = Files.createTempDirectory("kgen-fr019-conf-")
        val args = mutableMapOf("outputDir" to out.toString())
        if (providedEnumNamespace != null) args["providedEnumNamespace"] = providedEnumNamespace
        KotlinEntityGenerator().apply { setArgs(args) }.execute(loadFixture())
        return out
    }

    @Test
    fun `shared enum is materialized once and referenced by both entities`() {
        val out = generate("com.acme.ext")
        try {
            val priorityEnum = out.resolve("acme/shop/Priority.kt")
            assertTrue(Files.exists(priorityEnum), "shared Priority.kt enum class must be materialized")
            val enumSrc = priorityEnum.readText()
            assertTrue("enum class Priority" in enumSrc, "expected shared `enum class Priority`; saw:\n$enumSrc")
            for (m in listOf("LOW", "MEDIUM", "HIGH"))
                assertTrue(m in enumSrc, "member $m must be present; saw:\n$enumSrc")

            for (name in listOf("Ticket.kt", "Order.kt")) {
                val dc = out.resolve("acme/shop").resolve(name)
                assertTrue(Files.exists(dc), "$name must be emitted")
                val src = dc.readText()
                assertTrue("priority" in src && "Priority" in src,
                    "$name must type its priority property as the shared enum; saw:\n$src")
                // Same-package reference: no redeclaration and no cross-package import.
                assertFalse("enum class Priority" in src, "$name must NOT redeclare the shared enum; saw:\n$src")
            }
        } finally {
            out.toFile().deleteRecursively()
        }
        sharedEnumProof.run()
    }

    @Test
    fun `provided enum is not materialized and referenced at the configured namespace`() {
        val out = generate("com.acme.ext")
        try {
            assertFalse(Files.exists(out.resolve("acme/shop/Currency.kt")),
                "provided Currency must NOT be materialized")
            val ticket = out.resolve("acme/shop/Ticket.kt").readText()
            assertTrue("com.acme.ext.Currency" in ticket || "import com.acme.ext.Currency" in ticket,
                "currency property must reference the configured external namespace; saw:\n$ticket")
        } finally {
            out.toFile().deleteRecursively()
        }
        sharedEnumProof.run()
    }

    /**
     * A CHAINED declaration: root abstract `Money extends` root abstract `@provided Currency`.
     *
     * Per ADR-0026 §2 a materialized type is named for ITS OWN declaration, and ADR-0039 makes
     * `@provided` declaration-layer (it does not flow down the chain), so `Money` is its own type,
     * materialized from the members it inherits. #246 guarantees the chain can rename the
     * vocabulary but never mutate it.
     *
     * Kotlin used to name a chained enum after the TOP-MOST root while its FR-019 arm decided
     * materialize-vs-reference from the IMMEDIATE super — so it emitted a local `Currency.kt`
     * that collided with the `com.acme.ext.Currency` reference asserted above. All five ports
     * must agree here.
     */
    @Test
    fun `chained abstract enum is materialized under its OWN name, not the roots`() {
        val out = generate("com.acme.ext")
        try {
            val money = out.resolve("acme/shop/Money.kt")
            assertTrue(Files.exists(money), "chained Money must be materialized under its own name")
            val src = money.readText()
            for (member in listOf("USD", "EUR", "GBP")) {
                assertTrue(member in src, "Money must carry the inherited member $member; saw:\n$src")
            }
            // The chain must not drag the provided root into materialization.
            assertFalse(Files.exists(out.resolve("acme/shop/Currency.kt")),
                "provided Currency must still NOT be materialized")
            val invoice = out.resolve("acme/shop/Invoice.kt").readText()
            assertFalse("com.acme.ext.Money" in invoice,
                "Money is materialized locally, not referenced externally; saw:\n$invoice")
        } finally {
            out.toFile().deleteRecursively()
        }
        sharedEnumProof.run()
    }

    @Test
    fun `provided enum with no namespace config is a codegen error naming the enum`() {
        val ex = assertThrows<RuntimeException> { generate(null) }
        assertTrue(ex.message?.contains("Currency") == true,
            "error must name the provided enum Currency; was: ${ex.message}")
        sharedEnumProof.run()
    }

    // =========================================================================
    // Decision table — one shared-enum rule for BOTH JVM generators
    // =========================================================================

    private fun readExpectedEnumTypes(): com.fasterxml.jackson.databind.JsonNode {
        val path = Path.of(System.getProperty("user.dir")).resolve("../../..").normalize()
            .resolve("fixtures/codegen-conformance/shared-provided-enum/expected-enum-types.json")
        assertTrue(Files.exists(path), "expected-enum-types.json must exist at $path")
        return ObjectMapper().readTree(Files.readString(path))
    }

    /** `<package>::<Object>.<field>` -> `{"shared": <declaration FQN>|null, "provided": bool}`,
     *  computed via [Fr019SharedEnum.resolveSharedEnumDecl] for every object-hosted `field.enum`
     *  on every concrete entity/projection/value object — no condition on the hosting object's
     *  subtype. The SAME function [KotlinTypeMapper.enumTypeName] calls for naming. */
    private fun computeDecisionTable(loader: MetaDataLoader): Map<String, Map<String, Any?>> {
        val out = LinkedHashMap<String, Map<String, Any?>>()
        for (owner in loader.metaObjects) {
            val subType = owner.subType
            if (subType != MetaObject.SUBTYPE_ENTITY && subType != MetaObject.SUBTYPE_PROJECTION
                && subType != MetaObject.SUBTYPE_VALUE) continue
            for (field in owner.metaFields) {
                if (field !is EnumField) continue
                val key = "${owner.name}.${field.name}"
                val decl = Fr019SharedEnum.resolveSharedEnumDecl(field)
                out[key] = if (decl == null) {
                    mapOf("shared" to null, "provided" to false)
                } else {
                    mapOf("shared" to decl.name, "provided" to Fr019SharedEnum.isProvided(decl))
                }
            }
        }
        return out
    }

    @Test
    fun `decision table matches shared fixture expectation`() {
        val loader = loadFixture()
        val actual = computeDecisionTable(loader)
        val expected = readExpectedEnumTypes()

        val expectedFields = expected.get("fields")
        val expectedKeys = expectedFields.fieldNames().asSequence().toList()
        for (key in expectedKeys) {
            assertTrue(actual.containsKey(key), "decision table missing key $key; actual keys: ${actual.keys}")
            val expectedEntry = expectedFields.get(key)
            val expectedShared = if (expectedEntry.get("shared").isNull) null else expectedEntry.get("shared").asText()
            val actualEntry = actual.getValue(key)
            assertEquals(expectedShared, actualEntry["shared"], "mismatched 'shared' for $key")
            assertEquals(expectedEntry.get("provided").asBoolean(), actualEntry["provided"], "mismatched 'provided' for $key")
        }
        assertEquals(expectedKeys.size, actual.size, "decision table has extra keys beyond the fixture; actual: ${actual.keys}")

        val expectedMaterialized = expected.get("materialized").map { it.asText() }.sorted()
        val out = Files.createTempDirectory("kgen-fr019-decision-")
        try {
            KotlinEntityGenerator().apply { setArgs(mapOf("outputDir" to out.toString(), "providedEnumNamespace" to "com.acme.ext")) }
                .execute(loadFixture())
            val actualMaterialized = expectedMaterialized.filter { name ->
                Files.exists(out.resolve("acme/shop/$name.kt"))
            }.sorted()
            assertEquals(expectedMaterialized, actualMaterialized,
                "materialized shared enums must match the fixture")
            // And nothing ELSE claiming to be a shared declaration got materialized either —
            // the @provided Currency must never be written.
            assertFalse(Files.exists(out.resolve("acme/shop/Currency.kt")),
                "@provided Currency must never be materialized")
        } finally {
            out.toFile().deleteRecursively()
        }
        sharedEnumProof.run()
    }

    // =========================================================================
    // Generated-output assertions — the multi-hop / provided / negative cases
    // =========================================================================

    @Test
    fun `multi-hop projection and value-object fields reference the shared type`() {
        val out = generate("com.acme.ext")
        try {
            // Multi-hop fields reference the ONE shared Priority — on an entity (Task.importance,
            // two hops; Subtask.rank, three hops), a projection (TicketSummary.level) and a value
            // object (TicketBadge.badge) alike — and no per-object enum is written for any of them.
            val shop = out.resolve("acme/shop")
            assertTrue(Files.exists(shop.resolve("Priority.kt")), "shared Priority.kt must be emitted")
            for (stale in listOf("TaskImportance", "TaskUrgency", "SubtaskRank", "TicketSummaryLevel", "TicketBadgeBadge"))
                assertFalse(Files.exists(shop.resolve("$stale.kt")),
                    "$stale.kt must NOT be materialized — the field references the shared type")
            val task = shop.resolve("Task.kt").readText()
            assertTrue("val importance: Priority?" in task, "Task.importance must be typed Priority; saw:\n$task")
            val subtask = shop.resolve("Subtask.kt").readText()
            assertTrue("val rank: Priority" in subtask, "Subtask.rank must be typed Priority; saw:\n$subtask")
            val summary = shop.resolve("TicketSummary.kt").readText()
            assertTrue("val level: Priority" in summary,
                "TicketSummary.level (projection) must be typed Priority; saw:\n$summary")
            val badge = shop.resolve("TicketBadge.kt").readText()
            assertTrue("val badge: Priority" in badge,
                "TicketBadge.badge (value object) must be typed Priority; saw:\n$badge")
        } finally {
            out.toFile().deleteRecursively()
        }
        sharedEnumProof.run()
    }

    @Test
    fun `refund fields resolve to distinct shared declarations on the same object`() {
        val out = generate("com.acme.ext")
        try {
            val refund = out.resolve("acme/shop/Refund.kt").readText()
            // Two fields whose immediate supers are same-named fields ("tier") of different
            // objects resolve to DIFFERENT shared declarations.
            assertTrue("val ticketTier: Priority" in refund, "Refund.ticketTier must be typed Priority; saw:\n$refund")
            assertTrue("val invoiceTier: Money" in refund, "Refund.invoiceTier must be typed Money; saw:\n$refund")
            assertTrue("val unit: Money" in refund, "Refund.unit must be typed Money; saw:\n$refund")
            // Refund.tender -> Ticket.currency -> the @provided Currency at the configured namespace.
            assertTrue("import com.acme.ext.Currency" in refund && "val tender: Currency" in refund,
                "Refund.tender must be typed by the configured external Currency; saw:\n$refund")
            assertTrue("val orderStatus: RefundOrderStatus" in refund,
                "Refund.orderStatus must keep its inline per-object enum; saw:\n$refund")
        } finally {
            out.toFile().deleteRecursively()
        }
        sharedEnumProof.run()
    }

    @Test
    fun `own values or intValueMap stops the walk and keeps an inline per-object enum`() {
        val out = generate("com.acme.ext")
        try {
            // An inline enum is its own per-object file (<Object><Field>.kt) the data class types its
            // property by, and no shared type stands in for it.
            fun assertInline(owner: String, field: String, property: String) {
                val type = owner + field.replaceFirstChar { it.uppercase() }
                val file = out.resolve("acme/shop/$type.kt")
                assertTrue(Files.exists(file), "$owner.$field must keep its inline enum file $type.kt")
                assertTrue("enum class $type" in file.readText(), "$type.kt must declare enum class $type")
                val src = out.resolve("acme/shop/$owner.kt").readText()
                assertTrue("val $property: $type" in src, "$owner.$field must be typed $type; saw:\n$src")
            }
            assertInline("Task", "phase", "phase")
            assertInline("Task", "weight", "weight")
            assertInline("Subtask", "phase", "phase")
            assertInline("Subtask", "weight", "weight")
            assertInline("Refund", "orderStatus", "orderStatus")
        } finally {
            out.toFile().deleteRecursively()
        }
        sharedEnumProof.run()
    }

    // =========================================================================
    // ADR-0026: @provided on object.value (shared fixture provided-value-object)
    // =========================================================================

    private fun providedVoFixtureDir(): Path {
        val dir = Path.of(System.getProperty("user.dir"))
            .resolve("../../..").normalize()
            .resolve("fixtures/codegen-conformance/provided-value-object")
        assertTrue(Files.exists(dir), "shared provided-value-object fixture missing at $dir")
        return dir
    }

    private fun loadProvidedVoFixture(): MetaDataLoader {
        val inputDir = providedVoFixtureDir().resolve("input")
        val uris = listOf(
            URIHelper.toURI("model:file:" + inputDir.resolve("meta.common.json").toAbsolutePath().toString().replace('\\', '/')),
            URIHelper.toURI("model:file:" + inputDir.resolve("meta.geo.json").toAbsolutePath().toString().replace('\\', '/')),
            URIHelper.toURI("model:file:" + inputDir.resolve("meta.shop.json").toAbsolutePath().toString().replace('\\', '/')),
        )
        val loader = MetaDataLoader(
            LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL,
            "kotlin-test-provided-vo-" + System.nanoTime(),
        )
        loader.setSourceURIs<MetaDataLoader>(uris)
        loader.init()
        return loader
    }

    @Test
    fun `provided value object decision table matches shared fixture expectation`() {
        val loader = loadProvidedVoFixture()
        val expected = ObjectMapper().readTree(
            Files.readString(providedVoFixtureDir().resolve("expected-value-objects.json"))
        ).get("valueObjects")

        val out = Files.createTempDirectory("kgen-provided-vo-dt-")
        try {
            KotlinEntityGenerator().apply {
                setArgs(mapOf(
                    "outputDir" to out.toString(),
                    "providedEnumPackages" to "acme::common=com.example.ext.money;acme::geo=com.example.ext.geo",
                ))
            }.execute(loader)

            val keys = expected.fieldNames().asSequence().toList()
            assertEquals(4, keys.size)
            for (fqn in keys) {
                val entry = expected.get(fqn)
                val mo = loader.getMetaObjectByName(fqn)
                assertNotNull(mo, "value object must load: $fqn")
                assertEquals(entry.get("provided").asBoolean(), Fr019SharedEnum.isProvidedValueObject(mo),
                    "own-only @provided mismatch for $fqn")
                val (pkg, shortName) = PackageMapping.splitFqn(fqn)
                val emitted = Files.exists(out.resolve(pkg.replace('.', '/')).resolve("$shortName.kt"))
                assertEquals(entry.get("materialized").asBoolean(), emitted,
                    "materialized file mismatch for $fqn")
            }
        } finally {
            out.toFile().deleteRecursively()
        }
        providedVoProof.run()
    }

    @Test
    fun `provided value objects are not materialized and every Kotlin generator references configured package`() {
        val loader = loadProvidedVoFixture()
        val out = Files.createTempDirectory("kgen-provided-vo-all-")
        val pkgMap = "acme::common=com.example.ext.money;acme::geo=com.example.ext.geo"
        val promptsDir = providedVoFixtureDir().resolve("prompts").toString()
        try {
            val baseArgs = mapOf("outputDir" to out.toString(), "providedEnumPackages" to pkgMap)
            val tmplArgs = baseArgs + ("templateRoot" to promptsDir)
            KotlinEntityGenerator().apply { setArgs(baseArgs) }.execute(loader)
            KotlinExposedTableGenerator().apply { setArgs(baseArgs) }.execute(loader)
            KotlinSpringControllerGenerator().apply { setArgs(baseArgs) }.execute(loader)
            KotlinNamesGenerator().apply { setArgs(baseArgs) }.execute(loader)
            KotlinRenderHelperGenerator().apply { setArgs(tmplArgs) }.execute(loader)
            KotlinOutputPromptGenerator().apply { setArgs(baseArgs) }.execute(loader)
            KotlinOutputParserGenerator().apply { setArgs(baseArgs) }.execute(loader)
            KotlinExtractorGenerator().apply { setArgs(baseArgs) }.execute(loader)

            // NO Money.kt or Address.kt emitted anywhere.
            val forbidden = Files.walk(out).use { s ->
                s.filter { it.isRegularFile() }
                    .map { it.fileName.toString() }
                    .filter { it == "Money.kt" || it == "Address.kt" }
                    .toList()
            }
            assertTrue(forbidden.isEmpty(), "@provided VOs must never be materialized; saw $forbidden")

            // LineItem & DiscountedMoney ARE materialized.
            val lineItemSrc = out.resolve("acme/shop/LineItem.kt").readText()
            assertTrue("import com.example.ext.money.Money" in lineItemSrc && "val price: Money" in lineItemSrc,
                "LineItem.price must reference external Money; saw:\n$lineItemSrc")

            val discountedSrc = out.resolve("acme/shop/DiscountedMoney.kt").readText()
            assertTrue("val amount: Long" in discountedSrc && "val currency: String" in discountedSrc && "val discountBps: Int" in discountedSrc,
                "DiscountedMoney must materialize all effective fields; saw:\n$discountedSrc")

            // Order data class, Exposed Table, and Controller reference external Money.
            val orderSrc = out.resolve("acme/shop/Order.kt").readText()
            assertTrue("import com.example.ext.money.Money" in orderSrc
                && "val total: Money" in orderSrc
                && "val adjustments: List<Money>?" in orderSrc
                && "val breakdown: Map<String, Money>?" in orderSrc
                && "val items: List<LineItem>?" in orderSrc,
                "Order data class must reference external Money for single/list/map; saw:\n$orderSrc")

            val orderTableSrc = out.resolve("acme/shop/OrderTable.kt").readText()
            assertTrue("com.example.ext.money.Money::class.java" in orderTableSrc
                && "TypeReference<List<com.example.ext.money.Money>>" in orderTableSrc
                && "TypeReference<Map<String, com.example.ext.money.Money>>" in orderTableSrc,
                "OrderTable jsonb columns must reference external Money; saw:\n$orderTableSrc")

            val orderCtrlSrc = out.resolve("acme/shop/OrderController.kt").readText()
            assertTrue("com.example.ext.money.Money" in orderCtrlSrc && "acme.common.Money" !in orderCtrlSrc,
                "OrderController must reference external Money; saw:\n$orderCtrlSrc")

            // Flattened Shipment data class + Exposed table + Names.
            val shipmentSrc = out.resolve("acme/shop/Shipment.kt").readText()
            assertTrue("import com.example.ext.geo.Address" in shipmentSrc && "val destination: Address" in shipmentSrc,
                "Shipment.destination must reference external Address; saw:\n$shipmentSrc")

            val shipmentTableSrc = out.resolve("acme/shop/ShipmentTable.kt").readText()
            assertTrue("destinationStreet" in shipmentTableSrc && "destination_street" in shipmentTableSrc
                && "destinationCity" in shipmentTableSrc && "destination_city" in shipmentTableSrc,
                "ShipmentTable must flatten Address columns; saw:\n$shipmentTableSrc")

            // Projection OrderSummary inherits total -> external Money.
            val summarySrc = out.resolve("acme/shop/OrderSummary.kt").readText()
            assertTrue("import com.example.ext.money.Money" in summarySrc && "val total: Money" in summarySrc,
                "OrderSummary.total must reference external Money; saw:\n$summarySrc")
            val summaryTableSrc = out.resolve("acme/shop/OrderSummaryTable.kt").readText()
            assertTrue("com.example.ext.money.Money::class.java" in summaryTableSrc,
                "OrderSummaryTable must decode external Money; saw:\n$summaryTableSrc")

            // Prompt render helper + output parser + extractor reference external Money.
            val renderSrc = out.resolve("acme/shop/prompts/SummarizeOrderRenderHelper.kt").readText()
            assertTrue("payload: com.example.ext.money.Money" in renderSrc,
                "SummarizeOrderRenderHelper must accept external Money; saw:\n$renderSrc")

            val parserSrc = out.resolve("acme/shop/prompts/SummarizeOrderParser.kt").readText()
            assertTrue("fun parseSummarizeOrder(text: String): com.example.ext.money.Money" in parserSrc,
                "SummarizeOrderParser must parse into external Money; saw:\n$parserSrc")

            val extractorSrc = out.resolve("acme/shop/prompts/SummarizeOrderExtractor.kt").readText()
            assertTrue(": com.example.ext.money.Money {" in extractorSrc,
                "SummarizeOrderExtractor must extract into external Money; saw:\n$extractorSrc")
        } finally {
            out.toFile().deleteRecursively()
        }
        providedVoProof.run()
    }

    @Test
    fun `provided value object with missing namespace config throws naming value object and package`() {
        val loader = loadProvidedVoFixture()
        val out = Files.createTempDirectory("kgen-provided-vo-missing-")
        try {
            for (gen in listOf(
                KotlinEntityGenerator(),
                KotlinExposedTableGenerator(),
                KotlinOutputParserGenerator(),
                KotlinExtractorGenerator(),
            )) {
                val ex = assertThrows<GeneratorException>("${gen::class.simpleName}") {
                    gen.setArgs(mapOf("outputDir" to out.toString()))
                    gen.execute(loader)
                }
                val msg = ex.message.orEmpty()
                assertTrue("Money" in msg, "${gen::class.simpleName}: error must name Money; was: $msg")
                assertTrue("acme::common" in msg, "${gen::class.simpleName}: error must name acme::common; was: $msg")
                assertTrue("providedEnumPackages" in msg, "${gen::class.simpleName}: error must name providedEnumPackages; was: $msg")
            }
        } finally {
            out.toFile().deleteRecursively()
        }
        providedVoProof.run()
    }

    @OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
    @Test
    fun `provided value objects compile with kotlinc and enforce model validation at runtime`() {
        val loader = loadProvidedVoFixture()
        val out = Files.createTempDirectory("kgen-provided-vo-compile-")
        val pkgMap = "acme::common=com.example.ext.money;acme::geo=com.example.ext.geo"
        val promptsDir = providedVoFixtureDir().resolve("prompts").toString()
        try {
            val baseArgs = mapOf("outputDir" to out.toString(), "providedEnumPackages" to pkgMap)
            val tmplArgs = baseArgs + ("templateRoot" to promptsDir)
            KotlinEntityGenerator().apply { setArgs(baseArgs) }.execute(loader)
            KotlinExposedTableGenerator().apply { setArgs(baseArgs) }.execute(loader)
            KotlinNamesGenerator().apply { setArgs(baseArgs) }.execute(loader)
            KotlinRenderHelperGenerator().apply { setArgs(tmplArgs) }.execute(loader)
            KotlinOutputPromptGenerator().apply { setArgs(baseArgs) }.execute(loader)
            KotlinOutputParserGenerator().apply { setArgs(baseArgs) }.execute(loader)
            KotlinExtractorGenerator().apply { setArgs(baseArgs) }.execute(loader)

            val generated = Files.walk(out).use { s -> s.filter { it.isRegularFile() }.sorted().toList() }
            // Hand-written external classes with ZERO Jakarta annotations and ZERO MetaObjects imports.
            val extMoney = SourceFile.kotlin(
                "ProvidedMoney.kt",
                """
                package com.example.ext.money
                data class Money(val amount: Long?, val currency: String?)
                """.trimIndent(),
            )
            val extAddress = SourceFile.kotlin(
                "ProvidedAddress.kt",
                """
                package com.example.ext.geo
                class Address(val street: String?, val city: String?)
                """.trimIndent(),
            )

            val result = KotlinCompilation().apply {
                sources = generated.mapIndexed { i, p -> SourceFile.kotlin("g${i}_${p.fileName}", p.readText()) } +
                    listOf(extMoney, extAddress)
                inheritClassPath = true
                messageOutputStream = System.out
            }.compile()
            assertEquals(KotlinCompilation.ExitCode.OK, result.exitCode,
                "generated Kotlin with @provided VOs failed to compile:\n${result.messages}")

            val cl = result.classLoader
            val mapper = ObjectMapper().findAndRegisterModules().registerKotlinModule()
            val validator = Validation.buildDefaultValidatorFactory().validator

            val moneyCls = cl.loadClass("com.example.ext.money.Money")
            val orderCls = cl.loadClass("acme.shop.Order")
            val lineItemCls = cl.loadClass("acme.shop.LineItem")
            val shipmentCls = cl.loadClass("acme.shop.Shipment")
            val discountedCls = cl.loadClass("acme.shop.DiscountedMoney")

            // 1. Valid Order passes validation.
            val validOrder = mapper.readValue(
                """
                {
                  "id": 1,
                  "total": { "amount": 2500, "currency": "USD" },
                  "adjustments": [ { "amount": 0, "currency": "USD" } ],
                  "breakdown": { "tax": { "amount": 200, "currency": "USD" } },
                  "items": [ { "sku": "SKU-1", "price": { "amount": 2300, "currency": "USD" } } ]
                }
                """,
                orderCls,
            )
            val validViolations = validator.validate(validOrder)
            assertTrue(validViolations.isEmpty(), "valid Order must pass; saw: $validViolations")

            // 2. Invalid Money in total (negative amount + wrong-length currency).
            val badTotal = mapper.readValue(
                """{ "id": 1, "total": { "amount": -5, "currency": "US" } }""",
                orderCls,
            )
            val totalPaths = validator.validate(badTotal).map { it.propertyPath.toString() }.toSet()
            assertTrue("total.amount" in totalPaths, "expected total.amount violation; saw: $totalPaths")
            assertTrue("total.currency" in totalPaths, "expected total.currency violation; saw: $totalPaths")

            // 3. Missing currency (null), invalid adjustments[0], breakdown[tax], and nested items[0].price.
            val nestedBad = mapper.readValue(
                """
                {
                  "id": 2,
                  "total": { "amount": 100, "currency": null },
                  "adjustments": [ { "amount": -1, "currency": "USD" } ],
                  "breakdown": { "tax": { "amount": 10, "currency": "TOOLONG" } },
                  "items": [ { "sku": "SKU-2", "price": { "amount": -9, "currency": "EUR" } } ]
                }
                """,
                orderCls,
            )
            val nestedPaths = validator.validate(nestedBad).map { it.propertyPath.toString() }.toSet()
            assertTrue("total.currency" in nestedPaths, "expected total.currency violation; saw: $nestedPaths")
            assertTrue("adjustments[0].amount" in nestedPaths, "expected adjustments[0].amount violation; saw: $nestedPaths")
            assertTrue("breakdown[tax].currency" in nestedPaths, "expected breakdown[tax].currency violation; saw: $nestedPaths")
            assertTrue("items[0].price.amount" in nestedPaths, "expected items[0].price.amount violation; saw: $nestedPaths")

            // 4. Flattened @provided Address on Shipment (plain Kotlin class, not data class) validates!
            val validShipment = mapper.readValue(
                """{ "id": 1, "destination": { "street": "123 Main St", "city": "Boston" } }""",
                shipmentCls,
            )
            assertTrue(validator.validate(validShipment).isEmpty(), "valid Shipment must pass")
            val badShipment = mapper.readValue(
                """{ "id": 1, "destination": { "street": "", "city": null } }""",
                shipmentCls,
            )
            val shipPaths = validator.validate(badShipment).map { it.propertyPath.toString() }.toSet()
            assertTrue("destination.street" in shipPaths && "destination.city" in shipPaths,
                "expected destination.street & destination.city violations; saw: $shipPaths")

            // 5. Materialized LineItem + DiscountedMoney validate properly.
            val badLineItem = mapper.readValue(
                """{ "sku": "A", "price": { "amount": -1, "currency": "USD" } }""",
                lineItemCls,
            )
            assertFalse(validator.validate(badLineItem).isEmpty(), "LineItem with negative Money must fail")

            val badDiscount = mapper.readValue(
                """{ "amount": -1, "currency": "USD", "discountBps": 20000 }""",
                discountedCls,
            )
            assertEquals(2, validator.validate(badDiscount).size, "DiscountedMoney must enforce inherited + own rules")

            // 6. SummarizeOrderParser, SummarizeOrderExtractor, SummarizeOrderRenderHelper run against external Money.
            val parserInst = cl.loadClass("acme.shop.prompts.SummarizeOrderParser").getField("INSTANCE").get(null)
            val parsed = parserInst.javaClass.getMethod("parseSummarizeOrder", String::class.java)
                .invoke(parserInst, """{"amount":500,"currency":"USD"}""")
            assertTrue(moneyCls.isInstance(parsed), "parseSummarizeOrder must return external Money")

            val extractorInst = cl.loadClass("acme.shop.prompts.SummarizeOrderExtractor").getField("INSTANCE").get(null)
            val extracted = extractorInst.javaClass.getMethod("extract", MetaDataLoader::class.java, String::class.java)
                .invoke(extractorInst, loader, """{"amount":750,"currency":"EUR"}""")
            assertTrue(moneyCls.isInstance(extracted), "extract must return external Money")

            val renderInst = cl.loadClass("acme.shop.prompts.SummarizeOrderRenderHelper").getField("INSTANCE").get(null)
            val rendered = renderInst.javaClass.getMethod("render", moneyCls, com.metaobjects.render.Provider::class.java)
                .invoke(renderInst, parsed, FilesystemProvider(Path.of(promptsDir))) as String
            assertEquals("Amount: 500 USD", rendered.trim())
        } finally {
            out.toFile().deleteRecursively()
        }
        providedVoProof.run()
    }

    @OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
    @Test
    fun `provided value object refuses every shared bad value`() {
        val fixture = Path.of(System.getProperty("user.dir"))
            .resolve("../../..").normalize()
            .resolve("fixtures/codegen-conformance/provided-value-object-rules")
        val loader = loadString("providedRulesFixture", fixture.resolve("input/meta.rules.json").readText())
        val out = Files.createTempDirectory("kgen-provided-rules-")
        try {
            val args = mapOf("outputDir" to out.toString(), "providedEnumPackages" to "acme::rules=com.example.ext.rules")
            KotlinEntityGenerator().apply { setArgs(args) }.execute(loader)
            val generated = Files.walk(out).use { s -> s.filter { it.isRegularFile() }.sorted().toList() }
            val extTicket = SourceFile.kotlin(
                "ProvidedTicket.kt",
                """
                package com.example.ext.rules
                data class Ticket(val code: String?, val status: String?, val weight: Int?, val replies: List<Ticket>?)
                """.trimIndent(),
            )
            val result = KotlinCompilation().apply {
                sources = generated.mapIndexed { i, p -> SourceFile.kotlin("g${i}_${p.fileName}", p.readText()) } + extTicket
                inheritClassPath = true
                messageOutputStream = System.out
            }.compile()
            assertEquals(KotlinCompilation.ExitCode.OK, result.exitCode, result.messages)

            val mapper = ObjectMapper().registerKotlinModule()
            val validator = Validation.buildDefaultValidatorFactory().validator
            val deskCls = result.classLoader.loadClass("acme.rules.Desk")
            val cases = mapper.readTree(fixture.resolve("cases.json").readText())
            fun violations(ticket: com.fasterxml.jackson.databind.JsonNode) =
                validator.validate(mapper.treeToValue(mapper.createObjectNode().put("id", 1).set("ticket", ticket), deskCls))

            assertTrue(violations(cases["valid"]).isEmpty(), "the valid case must pass")
            for ((name, bad) in cases["invalid"].fields()) {
                assertFalse(violations(bad).isEmpty(), "accepted: $name")
            }

            val badReply = cases["valid"].deepCopy<com.fasterxml.jackson.databind.JsonNode>()
            (badReply["replies"][0] as com.fasterxml.jackson.databind.node.ObjectNode).put("weight", -1)
            assertEquals(listOf("ticket.replies[0].weight"), violations(badReply).map { it.propertyPath.toString() })
        } finally {
            out.toFile().deleteRecursively()
        }
        Proof.proveCase("codegen-conformance/provided-value-object-rules")
    }

    @OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
    @Test
    fun `provided value object check reads the escaped property name`() {
        // `class` cannot be a Kotlin property even in backticks, so generated data classes
        // carry it as `class_` (KotlinNaming.propertyName). The generated check must read the
        // SAFE name first; the reader keeps the declared raw name as its second name (no
        // hand-written Kotlin member can carry the raw `class`, so the fallback is structural).
        val loader = loadString(
            "escapedNoticeFixture",
            """
            { "metadata.root": { "package": "acme::rules", "children": [
              { "object.value": { "name": "Notice", "@provided": true, "children": [
                { "field.string": { "name": "class", "@required": true, "@maxLength": 5 } }
              ]}},
              { "object.entity": { "name": "Alert", "children": [
                { "field.long": { "name": "id", "@required": true } },
                { "field.object": { "name": "notice", "@objectRef": "acme::rules::Notice", "@storage": "jsonb", "@required": true } },
                { "source.rdb": { "@table": "alerts" } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
              ]}}
            ]}}
            """.trimIndent(),
        )
        val out = Files.createTempDirectory("kgen-escaped-notice-")
        try {
            val args = mapOf("outputDir" to out.toString(), "providedEnumPackages" to "acme::rules=com.example.ext.rules")
            KotlinEntityGenerator().apply { setArgs(args) }.execute(loader)
            val generated = Files.walk(out).use { s -> s.filter { it.isRegularFile() }.sorted().toList() }
            // Hand-written external class under the SAFE name — the one generated data classes use.
            val extNotice = SourceFile.kotlin(
                "ProvidedNotice.kt",
                """
                package com.example.ext.rules
                data class Notice(val class_: String?)
                """.trimIndent(),
            )
            val result = KotlinCompilation().apply {
                sources = generated.mapIndexed { i, p -> SourceFile.kotlin("g${i}_${p.fileName}", p.readText()) } + extNotice
                inheritClassPath = true
                messageOutputStream = System.out
            }.compile()
            assertEquals(KotlinCompilation.ExitCode.OK, result.exitCode, result.messages)

            val mapper = ObjectMapper().registerKotlinModule()
            val validator = Validation.buildDefaultValidatorFactory().validator
            val alertCls = result.classLoader.loadClass("acme.rules.Alert")

            fun violations(json: String): List<String> =
                validator.validate(mapper.readValue(json, alertCls)).map { it.propertyPath.toString() }

            // A hand-written class under the safe name validates: the check reads `class_`.
            assertTrue(violations("""{"id":1,"notice":{"class_":"home"}}""").isEmpty(),
                "a valid Alert must pass")
            // Null and over-length under the safe name must FAIL — before the fix the check read
            // getClass() and saw a non-null Class object, so nothing failed.
            assertTrue("notice.class" in violations("""{"id":1,"notice":{"class_":null}}"""),
                "a null class_ must fail at notice.class")
            assertTrue("notice.class" in violations("""{"id":1,"notice":{"class_":"toolongvalue"}}"""),
                "an over-length class_ must fail at notice.class")
        } finally {
            out.toFile().deleteRecursively()
        }
    }

    @OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
    @Test
    fun `provided response value object with an inline enum compiles and keeps the member strings`() {
        val loader = loadString(
            "providedInlineEnumFixture",
            """
            { "metadata.root": { "package": "acme::rules", "children": [
              { "object.value": { "name": "Ticket", "@provided": true, "children": [
                { "field.enum": { "name": "status", "@values": ["OPEN", "CLOSED"], "@required": true } },
                { "field.enum": { "name": "marks", "@values": ["RED", "BLUE"], "isArray": true } }
              ]}},
              { "template.prompt": { "name": "TriageTicket", "@payloadRef": "Ticket", "@responseRef": "Ticket",
                "@textRef": "triage", "@format": "text" } }
            ]}}
            """.trimIndent(),
        )
        val out = Files.createTempDirectory("kgen-provided-inline-enum-")
        try {
            val args = mapOf("outputDir" to out.toString(), "providedEnumPackages" to "acme::rules=com.example.ext.rules")
            KotlinOutputParserGenerator().apply { setArgs(args) }.execute(loader)
            val generated = Files.walk(out).use { s -> s.filter { it.isRegularFile() }.sorted().toList() }
            val extTicket = SourceFile.kotlin(
                "ProvidedTicket.kt",
                """
                package com.example.ext.rules
                data class Ticket(val status: String?, val marks: List<String>?)
                """.trimIndent(),
            )
            val result = KotlinCompilation().apply {
                sources = generated.mapIndexed { i, p -> SourceFile.kotlin("g${i}_${p.fileName}", p.readText()) } + extTicket
                inheritClassPath = true
                messageOutputStream = System.out
            }.compile()
            assertEquals(KotlinCompilation.ExitCode.OK, result.exitCode, result.messages)

            val parser = result.classLoader.loadClass("acme.rules.prompts.TriageTicketParser")
            val extraction = parser.methods.single { it.name == "extractLenient" }.invoke(
                parser.getField("INSTANCE").get(null),
                loader,
                """{"status":"CLOSED","marks":["BLUE"]}""",
                com.metaobjects.render.extract.ExtractOptions.defaults(),
            )
            val mirror = extraction.javaClass.getMethod("data").invoke(extraction)
            val ticket = mirror.javaClass.getMethod("toStrict").invoke(mirror)
            assertEquals("CLOSED", ticket.javaClass.getMethod("getStatus").invoke(ticket))
            assertEquals(listOf("BLUE"), ticket.javaClass.getMethod("getMarks").invoke(ticket))
        } finally {
            out.toFile().deleteRecursively()
        }
    }
}
