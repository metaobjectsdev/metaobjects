package com.metaobjects.generator.kotlin

import com.metaobjects.metadata.ktx.loadString
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertTrue
import kotlin.test.assertFalse

/**
 * Tests for [KotlinSpringControllerGenerator]. Covers the cross-port API contract
 * (URL grammar + verbs + withCount envelope + sort allowlist + view-kind skip).
 * Hand-rolled string-search assertions match the style of
 * [KotlinExposedTableGeneratorTest] — snapshot stability is gated separately by
 * [KotlinCodegenSnapshotTest] over the {@code entity-with-controller} fixture.
 */
class KotlinSpringControllerGeneratorTest {

    private val authorFixture = """{
      "metadata.root": { "package": "acme::blog", "children": [
        { "object.entity": { "name": "Author", "children": [
            { "field.long":   { "name": "id" } },
            { "field.string": { "name": "name", "@maxLength": 100, "@required": true } },
            { "field.string": { "name": "bio" } },
            { "field.timestamp": { "name": "createdAt" } },
            { "source.rdb":   { "@table": "authors" } },
            { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
        ] } }
      ] }
    }""".trimIndent()

    @Test fun emitsRestControllerWithFiveEndpoints() {
        val outDir = Files.createTempDirectory("kctrl-five-")
        try {
            val gen = KotlinSpringControllerGenerator()
            gen.setArgs(mapOf("outputDir" to outDir.toString()))
            gen.execute(loadString("ctrl-five", authorFixture))

            val controller = outDir.resolve("acme/blog/AuthorController.kt")
            assertTrue(Files.exists(controller),
                "expected $controller; files=${Files.walk(outDir).toList()}")
            val src = Files.readString(controller)

            // @GetMapping (list) — the bare-annotation form without a path.
            assertTrue(Regex("""@GetMapping\s*\n\s*fun list""").containsMatchIn(src),
                "expected bare @GetMapping list handler; saw:\n$src")
            // @GetMapping("/{id}") — get by id.
            assertTrue("@GetMapping(\"/{id}\")" in src,
                "expected @GetMapping(\"/{id}\"); saw:\n$src")
            // @PostMapping — create.
            assertTrue(Regex("""@PostMapping\s*\n\s*fun create""").containsMatchIn(src),
                "expected @PostMapping create handler; saw:\n$src")
            // PATCH + PUT share one update handler via a single composed @RequestMapping
            // (per API contract). Stacking @PatchMapping + @PutMapping would only register
            // one verb in Spring MVC — the other 405s (SP-F generated-controller lane).
            assertTrue(
                "@RequestMapping(value = [\"/{id}\"], method = [RequestMethod.PATCH, RequestMethod.PUT])" in src,
                "expected a single @RequestMapping(method = [PATCH, PUT]) update handler; saw:\n$src")
            assertTrue("@PatchMapping" !in src && "@PutMapping" !in src,
                "must NOT stack @PatchMapping/@PutMapping (only one composed mapping is honored); saw:\n$src")
            // @DeleteMapping("/{id}") — delete.
            assertTrue("@DeleteMapping(\"/{id}\")" in src,
                "expected @DeleteMapping(\"/{id}\"); saw:\n$src")
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    /**
     * Issue #98 — a `field.string @dbColumnType=jsonb` open bag (whose in-process Kotlin type
     * is a kotlinx `JsonElement`) must NOT appear in the controller's FR-009 filter dispatch or
     * its sort allowlist: it is not a scalar SQL filter/sort target, and emitting a dispatch arm
     * (`p.value as JsonElement`) would reference an un-imported type → a controller that does not
     * compile. (Caught by the Kotlin jsonb api-contract generated lane.)
     */
    @Test fun jsonbOpenBagFieldIsNotAFilterOrSortTarget() {
        val fixture = """{
          "metadata.root": { "package": "acme::store", "children": [
            { "object.entity": { "name": "Document", "children": [
                { "field.long":   { "name": "id", "@filterable": true, "@sortable": true } },
                { "field.string": { "name": "title", "@maxLength": 200, "@required": true, "@filterable": true, "@sortable": true } },
                { "field.string": { "name": "payload", "@dbColumnType": "jsonb" } },
                { "source.rdb":   { "@table": "documents" } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
            ] } }
          ] }
        }""".trimIndent()

        val outDir = Files.createTempDirectory("kctrl-jsonb-")
        try {
            val gen = KotlinSpringControllerGenerator()
            gen.setArgs(mapOf("outputDir" to outDir.toString()))
            gen.execute(loadString("ctrl-jsonb", fixture))

            val src = Files.readString(outDir.resolve("acme/store/DocumentController.kt"))

            // No reference to the un-imported kotlinx JsonElement type (the compile-break).
            assertTrue("JsonElement" !in src,
                "jsonb open bag must not surface JsonElement in the controller (un-imported → no compile); saw:\n$src")
            // The open bag is not a filter-dispatch arm.
            assertTrue("\"payload\" -> when (p.op)" !in src,
                "jsonb open bag must not get a filter-dispatch arm; saw:\n$src")
            // The open bag is not in the sort dispatch; the genuinely-sortable fields still are.
            assertTrue("\"payload\" ->" !in src,
                "jsonb open bag must not be in the sort dispatch; saw:\n$src")
            assertTrue("\"title\" to DocumentTable.title" in src,
                "genuinely-sortable fields must remain in the sort dispatch; saw:\n$src")
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test fun pathHonorsApiPrefixAndEntityPlural() {
        val outDir = Files.createTempDirectory("kctrl-path-")
        try {
            val gen = KotlinSpringControllerGenerator()
            gen.setArgs(mapOf("outputDir" to outDir.toString()))
            gen.execute(loadString("ctrl-path", authorFixture))

            val src = Files.readString(outDir.resolve("acme/blog/AuthorController.kt"))
            // /api/<entity-plural-lowercase> per the cross-port contract; Author → authors.
            assertTrue("@RequestMapping(\"/api/authors\")" in src,
                "expected @RequestMapping(\"/api/authors\"); saw:\n$src")
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test fun withCountReturnsEnvelope() {
        val outDir = Files.createTempDirectory("kctrl-wc-")
        try {
            val gen = KotlinSpringControllerGenerator()
            gen.setArgs(mapOf("outputDir" to outDir.toString()))
            gen.execute(loadString("ctrl-wc", authorFixture))

            val src = Files.readString(outDir.resolve("acme/blog/AuthorController.kt"))
            // Envelope + bare-rows dispatch via ListMarker.pageBody.
            assertTrue("ListMarker.pageBody(" in src,
                "expected ListMarker.pageBody envelope dispatch; saw:\n$src")
            // The withCount parameter itself is declared on the list handler.
            assertTrue("name = \"withCount\"" in src,
                "expected withCount @RequestParam; saw:\n$src")
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test fun sortAllowlistEmittedPerEntity() {
        val outDir = Files.createTempDirectory("kctrl-sort-")
        try {
            val gen = KotlinSpringControllerGenerator()
            gen.setArgs(mapOf("outputDir" to outDir.toString()))
            gen.execute(loadString("ctrl-sort", authorFixture))

            val src = Files.readString(outDir.resolve("acme/blog/AuthorController.kt"))
            // Per-entity prefix keeps the allowlist from colliding with other controllers in the package.
            val sortSection = src.substringAfter("private val AuthorSortRules").substringBefore("\n)\n")
            assertTrue("\"id\"" in sortSection && "\"name\"" in sortSection && "\"bio\"" in sortSection && "\"createdAt\"" in sortSection,
                "expected all four scalar fields in the sort allowlist; saw:\n$src")
            assertTrue("AuthorFilterAllowlist.RULES, AuthorSortRules" in src,
                "expected controller to pass its sort allowlist to ListQueryParser; saw:\n$src")
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test fun filterAllowlistEmittedAlongsideController() {
        // Running the controller AND the filter-allowlist generator over the same
        // entity must produce both files in the same package. The pair is the
        // FR-009 contract: the controller's parseAuthorFilter is a closed-over
        // reference to the allowlist's FIELDS + OPS_BY_FIELD.
        val outDir = Files.createTempDirectory("kctrl-pair-")
        try {
            val ctrl = KotlinSpringControllerGenerator()
            ctrl.setArgs(mapOf("outputDir" to outDir.toString()))
            val allow = KotlinFilterAllowlistGenerator()
            allow.setArgs(mapOf("outputDir" to outDir.toString()))
            val filterableFixture = """{
              "metadata.root": { "package": "acme::blog", "children": [
                { "object.entity": { "name": "Author", "children": [
                    { "field.long":   { "name": "id" } },
                    { "field.string": { "name": "name", "@maxLength": 100, "@required": true, "@filterable": true } },
                    { "source.rdb":   { "@table": "authors" } },
                    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
                ] } }
              ] }
            }""".trimIndent()
            val loader = loadString("ctrl-pair", filterableFixture)
            ctrl.execute(loader)
            allow.execute(loader)

            val controller = outDir.resolve("acme/blog/AuthorController.kt")
            val allowlist = outDir.resolve("acme/blog/AuthorFilterAllowlist.kt")
            assertTrue(Files.exists(controller), "expected $controller")
            assertTrue(Files.exists(allowlist), "expected $allowlist")
            val allowSrc = Files.readString(allowlist)
            // FIELDS contains the @filterable field 'name'.
            assertTrue("\"name\"" in allowSrc,
                "expected name in allowlist FIELDS; saw:\n$allowSrc")
            // OPS_BY_FIELD has the string-shape ops for name.
            assertTrue("\"name\" to setOf(\"eq\", \"ne\", \"in\", \"like\", \"isNull\")" in allowSrc,
                "expected string ops for name; saw:\n$allowSrc")
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test fun controllerListHandlerCallsFilterParser() {
        // FR-009 — the generated list handler must call into parseAuthorFilter
        // + AuthorWhereOp and short-circuit on the cross-port error envelope.
        // Don't try to reproduce exact line shapes; assert the call site +
        // envelope + import surface that a real consumer needs.
        val outDir = Files.createTempDirectory("kctrl-filter-")
        try {
            val gen = KotlinSpringControllerGenerator()
            gen.setArgs(mapOf("outputDir" to outDir.toString()))
            gen.execute(loadString("ctrl-filter", authorFixture))

            val src = Files.readString(outDir.resolve("acme/blog/AuthorController.kt"))
            // The list handler parses the RAW query string, not Spring's parameter map:
            // Tomcat drops a parameter whose value holds a malformed escape, so a map-fed
            // parser silently lost `filter[name][like]=A%` and returned every row.
            assertTrue("request: HttpServletRequest" in src,
                "expected the list handler to take the servlet request; saw:\n$src")
            assertTrue("ListQueryParser.parse(request.queryString, AuthorFilterAllowlist.RULES, AuthorSortRules, AuthorFilterAllowlist.FIELD_NAMES)" in src,
                "expected list handler to call ListQueryParser.parse(request.queryString, ...); saw:\n$src")
            assertFalse("allParams" in src, "no handler may read the Tomcat-filtered parameter map; saw:\n$src")
            assertTrue("if (parsed.error != null) return ResponseEntity.badRequest().body(parsed.error.body() as Any)" in src,
                "expected controller to short-circuit on parsed.error; saw:\n$src")
            assertTrue("listWhere(listQuery, AuthorSearchColumns, ::AuthorLeafOp)" in src,
                "expected controller to feed listQuery into listWhere; saw:\n$src")
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test fun viewKindProjectionGetsAReadOnlyController() {
        // SalesReport has @kind="view" — must NOT produce a controller (read-only).
        val viewFixture = """{
          "metadata.root": { "package": "acme::report", "children": [
            { "object.projection": { "name": "SalesReport", "children": [
                { "field.long":   { "name": "id" } },
                { "field.string": { "name": "regionName", "@maxLength": 100 } },
                { "field.long":   { "name": "totalCents" } },
                { "source.rdb":   { "@table": "v_sales_report", "@kind": "view" } }
            ] } }
          ] }
        }""".trimIndent()
        val outDir = Files.createTempDirectory("kctrl-view-")
        try {
            val gen = KotlinSpringControllerGenerator()
            gen.setArgs(mapOf("outputDir" to outDir.toString()))
            gen.execute(loadString("ctrl-view", viewFixture))

            // F22: INVERTED. A view-kind projection used to produce NO controller — so Kotlin
            // served no REST surface for one at all, while TypeScript and C# did. It now
            // produces a READ-ONLY controller: reads served, every write verb answering
            // 405 {"error": "method_not_allowed"}.
            //
            // SalesReport is KEYLESS (no identity.primary), so this is also the arm that pins
            // the no-item-route shape: no /{id} read, and therefore no /{id} refusal either —
            // refusing one would advertise an address the port never serves.
            val controller = outDir.resolve("acme/report/SalesReportController.kt")
            assertTrue(Files.exists(controller),
                "a view-kind projection must produce a read-only controller; saw $controller absent")
            val src = controller.toFile().readText()
            assertTrue(src.contains("fun list("), "reads are served")
            assertTrue(src.contains("\"error\" to \"method_not_allowed\""),
                "the collection write is refused with the cross-port envelope")
            assertTrue(!src.contains("fun get("), "keyless — no item read")
            assertTrue(!src.contains("RequestMethod.PATCH"), "keyless — no item refusal")
            assertTrue(!src.contains(".insert"), "no write path")
            assertTrue(!src.contains("deleteWhere"), "no delete path")
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test fun listSortDeclaredCoversEntityTphProjectionAndReport() {
        val model = """{
          "metadata.root": { "package": "acme::sort", "children": [
            { "object.entity": { "name": "Order", "children": [
                { "source.rdb": { "@table": "orders" } },
                { "field.long": { "name": "id" } },
                { "field.string": { "name": "code", "@filterable": true } },
                { "field.int": { "name": "rank", "@sortable": true } },
                { "field.string": { "name": "memo", "@filterable": true, "@sortable": false } },
                { "field.string": { "name": "region" } },
                { "field.string": { "name": "secret", "@sortable": true, "@secret": true } },
                { "identity.primary": { "name": "pk", "@fields": "id" } },
                { "dimension.attribute": { "name": "region", "@of": "Order.region" } },
                { "measure.aggregate": { "name": "orders", "@agg": "count", "@of": "Order.id" } }
            ] } },
            { "object.projection": { "name": "OrderView", "children": [
                { "source.rdb": { "@kind": "view", "@table": "v_orders" } },
                { "field.long": { "name": "id", "extends": "Order.id" } },
                { "field.string": { "name": "code", "extends": "Order.code" } },
                { "field.string": { "name": "region", "extends": "Order.region" } },
                { "identity.primary": { "name": "pk", "extends": "Order.pk" } }
            ] } },
            { "object.report": { "name": "OrderTotals", "@from": "Order", "@dimensions": ["region"], "@measures": ["orders"], "children": [
                { "source.rdb": { "@kind": "view", "@view": "v_order_totals" } }
            ] } },
            { "object.entity": { "name": "Pay", "@discriminator": "kind", "children": [
                { "source.rdb": { "@table": "pays" } },
                { "field.long": { "name": "id" } },
                { "field.enum": { "name": "kind", "@values": ["CARD"] } },
                { "field.string": { "name": "ref", "@filterable": true } },
                { "field.string": { "name": "note" } },
                { "identity.primary": { "name": "pk", "@fields": "id" } }
            ] } },
            { "object.entity": { "name": "Card", "extends": "Pay", "@discriminatorValue": "CARD", "children": [
                { "field.string": { "name": "brand", "@sortable": true } }
            ] } }
          ] }
        }""".trimIndent()
        val outDir = Files.createTempDirectory("kctrl-declared-sort-")
        try {
            val loader = loadString("sort-declared", model)
            KotlinFilterAllowlistGenerator().apply {
                setArgs(mapOf("outputDir" to outDir.toString()))
                execute(loader)
            }
            KotlinSpringControllerGenerator().apply {
                setArgs(mapOf("outputDir" to outDir.toString(), KotlinSpringControllerGenerator.ARG_LIST_SORT to KotlinSpringControllerGenerator.LIST_SORT_DECLARED))
                execute(loader)
            }

            // Entity delegates to OrderFilterAllowlist.SORT (no OrderSortRules).
            val orderCtrl = Files.readString(outDir.resolve("acme/sort/OrderController.kt"))
            assertTrue("OrderFilterAllowlist.SORT" in orderCtrl, orderCtrl)
            assertFalse("OrderSortRules" in orderCtrl, orderCtrl)
            val orderSort = Files.readString(outDir.resolve("acme/sort/OrderFilterAllowlist.kt"))
                .substringAfter("val SORT").substringBefore("val FIELD_NAMES")
            assertTrue("\"code\"" in orderSort, orderSort)
            assertTrue("\"rank\"" in orderSort, orderSort)
            assertFalse("\"memo\"" in orderSort, orderSort)
            assertFalse("\"region\"" in orderSort, orderSort)
            assertFalse("\"id\"" in orderSort, orderSort)
            assertFalse("\"secret\"" in orderSort, orderSort)

            // Projection follows declared rule.
            val viewCtrl = Files.readString(outDir.resolve("acme/sort/OrderViewController.kt"))
            assertTrue("OrderViewFilterAllowlist.SORT" in viewCtrl, viewCtrl)
            val viewSort = Files.readString(outDir.resolve("acme/sort/OrderViewFilterAllowlist.kt"))
                .substringAfter("val SORT").substringBefore("val FIELD_NAMES")
            assertTrue("\"code\"" in viewSort, viewSort)
            assertFalse("\"region\"" in viewSort, viewSort)
            assertFalse("\"id\"" in viewSort, viewSort)

            // Report keeps all derived fields sortable under declared sort.
            val reportCtrl = Files.readString(outDir.resolve("acme/sort/OrderTotalsController.kt"))
            assertTrue("OrderTotalsFilterAllowlist.SORT" in reportCtrl, reportCtrl)
            val reportSort = Files.readString(outDir.resolve("acme/sort/OrderTotalsFilterAllowlist.kt"))
                .substringAfter("val SORT").substringBefore("val FIELD_NAMES")
            assertTrue("\"region\"" in reportSort, reportSort)
            assertTrue("\"orders\"" in reportSort, reportSort)

            // TPH base narrows to declared sortable base fields only.
            val payCtrl = Files.readString(outDir.resolve("acme/sort/PayController.kt"))
            assertTrue("PayFilterAllowlist.SORT" in payCtrl, payCtrl)
            val paySort = Files.readString(outDir.resolve("acme/sort/PayFilterAllowlist.kt"))
                .substringAfter("val SORT").substringBefore("val FIELD_NAMES")
            assertTrue("\"ref\"" in paySort, paySort)
            assertFalse("\"note\"" in paySort, paySort)
            assertFalse("\"id\"" in paySort, paySort)
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }
}
