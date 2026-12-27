package com.metaobjects.generator.kotlin

import com.metaobjects.metadata.ktx.loadString
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * Tests for [KotlinFilterAllowlistGenerator]. Covers the FR-009 authoring contract
 * mirrored from the sibling Java `SpringFilterAllowlistGeneratorTest`:
 * <ul>
 *   <li>only `@filterable: true` fields appear in the allowlist;</li>
 *   <li>operator gating per field subtype matches the cross-port matrix
 *       (string vs numeric/date/currency vs boolean);</li>
 *   <li>entities with zero filterable fields still emit a (empty) allowlist
 *       so the generated controller can unconditionally delegate to it.</li>
 * </ul>
 */
class KotlinFilterAllowlistGeneratorTest {

    /** Composite PK, NONE marked filterable → empty allowlist. */
    private val noFilterableFixture = """{
      "metadata.root": { "package": "acme::blog", "children": [
        { "object.entity": { "name": "Membership", "children": [
            { "field.long":      { "name": "userId" } },
            { "field.long":      { "name": "groupId" } },
            { "field.string":    { "name": "role" } },
            { "source.rdb":      { "@table": "memberships" } },
            { "identity.primary": { "@fields": ["userId", "groupId"] } }
        ] } }
      ] }
    }""".trimIndent()

    /** Mixed: one numeric + one string + one timestamp + one boolean filterable; bio stays off. */
    private val mixedFilterableFixture = """{
      "metadata.root": { "package": "acme::blog", "children": [
        { "object.entity": { "name": "Author", "children": [
            { "field.long":      { "name": "id", "@filterable": true } },
            { "field.string":    { "name": "name", "@maxLength": 100, "@required": true, "@filterable": true } },
            { "field.string":    { "name": "bio" } },
            { "field.timestamp": { "name": "createdAt", "@filterable": true } },
            { "field.boolean":   { "name": "published", "@filterable": true } },
            { "field.uuid":      { "name": "ref", "@filterable": true } },
            { "field.currency":  { "name": "price", "@currency": "USD", "@filterable": true } },
            { "source.rdb":      { "@table": "authors" } },
            { "identity.primary": { "@fields": ["id"], "@generation": "increment" } }
        ] } }
      ] }
    }""".trimIndent()

    @Test fun emptyAllowlistWhenNoFieldFilterable() {
        val outDir = Files.createTempDirectory("fa-empty-")
        try {
            val gen = KotlinFilterAllowlistGenerator()
            gen.setArgs(mapOf("outputDir" to outDir.toString()))
            gen.execute(loadString("fa-empty", noFilterableFixture))

            val allowlist = outDir.resolve("acme/blog/MembershipFilterAllowlist.kt")
            assertTrue(Files.exists(allowlist),
                "expected $allowlist to exist (empty allowlist still emitted)")
            val src = Files.readString(allowlist)

            // Empty FIELDS set + empty OPS_BY_FIELD map — generator-stable shape so
            // the controller can always call into them without conditional branching.
            assertTrue("val FIELDS: Set<String> = emptySet()" in src,
                "expected empty emptySet() for FIELDS; saw:\n$src")
            assertTrue("val OPS_BY_FIELD: Map<String, Set<String>> = emptyMap()" in src,
                "expected empty emptyMap() for OPS_BY_FIELD; saw:\n$src")
            val filterSection = src.substringBefore("val FIELD_NAMES")
            assertFalse("\"role\"" in filterSection,
                "'role' must not be in the filter allowlist; saw:\n$src")
            assertTrue("\"role\"" in src.substringAfter("val FIELD_NAMES"),
                "'role' appears in FIELD_NAMES for bare-field refusal; saw:\n$src")
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test fun filterableFieldAppearsInAllowlist() {
        val outDir = Files.createTempDirectory("fa-mixed-")
        try {
            val gen = KotlinFilterAllowlistGenerator()
            gen.setArgs(mapOf("outputDir" to outDir.toString()))
            gen.execute(loadString("fa-mixed", mixedFilterableFixture))

            val src = Files.readString(outDir.resolve("acme/blog/AuthorFilterAllowlist.kt"))

            // The four @filterable fields must appear in FIELDS (bio is NOT filterable).
            assertTrue("\"id\"" in src, "expected 'id' in FIELDS; saw:\n$src")
            assertTrue("\"name\"" in src, "expected 'name' in FIELDS; saw:\n$src")
            assertTrue("\"createdAt\"" in src, "expected 'createdAt' in FIELDS; saw:\n$src")
            assertTrue("\"published\"" in src, "expected 'published' in FIELDS; saw:\n$src")
            // bio is NOT marked @filterable — must NOT appear in FIELDS, OPS_BY_FIELD, RULES or SORT.
            val filterSection = src.substringBefore("val FIELD_NAMES")
            assertFalse("\"bio\"" in filterSection, "'bio' must not be in the filter allowlist; saw:\n$src")
            assertTrue("\"bio\"" in src.substringAfter("val FIELD_NAMES"),
                "'bio' appears in FIELD_NAMES for bare-field refusal; saw:\n$src")
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test fun operatorGatingPerSubtype() {
        val outDir = Files.createTempDirectory("fa-ops-")
        try {
            val gen = KotlinFilterAllowlistGenerator()
            gen.setArgs(mapOf("outputDir" to outDir.toString()))
            gen.execute(loadString("fa-ops", mixedFilterableFixture))

            val src = Files.readString(outDir.resolve("acme/blog/AuthorFilterAllowlist.kt"))

            // String → eq, ne, in, like, isNull. Match the full line for 'name' so we
            // assert the exact operator set rather than just "any of these appears".
            assertTrue("\"name\" to setOf(\"eq\", \"ne\", \"in\", \"like\", \"isNull\")" in src,
                "expected name → string ops; saw:\n$src")
            // Long (numeric) → eq, ne, gt, gte, lt, lte, in, isNull.
            assertTrue("\"id\" to setOf(\"eq\", \"ne\", \"gt\", \"gte\", \"lt\", \"lte\", \"in\", \"isNull\")" in src,
                "expected id → numeric ops; saw:\n$src")
            // Timestamp shares the numeric op set (gt/lte/etc are valid on timestamps).
            assertTrue("\"createdAt\" to setOf(\"eq\", \"ne\", \"gt\", \"gte\", \"lt\", \"lte\", \"in\", \"isNull\")" in src,
                "expected createdAt → numeric ops; saw:\n$src")
            // SP-H Unit9 — uuid → eq, ne, in, isNull (no like, no ordering).
            assertTrue("\"ref\" to setOf(\"eq\", \"ne\", \"in\", \"isNull\")" in src,
                "expected ref → uuid ops; saw:\n$src")
            // SP-H Unit9 — currency → numeric ops (integer minor units, orderable).
            assertTrue("\"price\" to setOf(\"eq\", \"ne\", \"gt\", \"gte\", \"lt\", \"lte\", \"in\", \"isNull\")" in src,
                "expected price → numeric ops; saw:\n$src")
            // Boolean → eq, isNull only (no gt/lt/etc allowed on booleans).
            assertTrue("\"published\" to setOf(\"eq\", \"isNull\")" in src,
                "expected published → boolean ops; saw:\n$src")
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test fun viewKindProjectionGetsAFilterAllowlist() {
        // source.rdb @kind="view" → read-only, must NOT produce a filter allowlist
        // (controller is also skipped — keeping the two generators aligned).
        val viewFixture = """{
          "metadata.root": { "package": "acme::report", "children": [
            { "object.projection": { "name": "SalesReport", "children": [
                { "field.long":   { "name": "id", "@filterable": true } },
                { "field.string": { "name": "regionName", "@maxLength": 100, "@filterable": true } },
                { "source.rdb":   { "@table": "v_sales_report", "@kind": "view" } }
            ] } }
          ] }
        }""".trimIndent()
        val outDir = Files.createTempDirectory("fa-view-")
        try {
            val gen = KotlinFilterAllowlistGenerator()
            gen.setArgs(mapOf("outputDir" to outDir.toString()))
            gen.execute(loadString("fa-view", viewFixture))

            // F22: INVERTED. The allowlist moves in LOCK-STEP with the controller and cannot
            // do otherwise: the generated controller references <Short>FilterAllowlist by
            // name, so a view-kind projection that got a controller and no allowlist would
            // emit Kotlin with an unresolved reference — and codegen would still exit 0.
            val allowlist = outDir.resolve("acme/report/SalesReportFilterAllowlist.kt")
            assertTrue(Files.exists(allowlist),
                "a view-kind projection must produce a filter allowlist; saw $allowlist absent")
            assertTrue(allowlist.toFile().readText().contains("regionName"),
                "the allowlist carries the projection's own @filterable fields")
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    /**
     * A sourceless entity (identity, no source: a record in a store MetaObjects does not
     * manage) gets no controller but does get an allowlist for the list endpoint its adopter
     * writes. A value object still gets none. Mirrors the Java SpringSourcelessEntityTest.
     */
    @Test fun sourcelessEntityGetsAnAllowlistValueObjectDoesNot() {
        val fixture = """{
          "metadata.root": { "package": "acme::shop", "children": [
            { "object.value": { "name": "LineItem", "children": [
                { "field.string": { "name": "sku", "@filterable": true } }
            ] } },
            { "object.entity": { "name": "Order", "children": [
                { "field.string": { "name": "id" } },
                { "field.string": { "name": "customerEmail", "@filterable": true } },
                { "identity.primary": { "@fields": ["id"] } }
            ] } }
          ] }
        }""".trimIndent()
        val outDir = Files.createTempDirectory("fa-sourceless-")
        try {
            val gen = KotlinFilterAllowlistGenerator()
            gen.setArgs(mapOf("outputDir" to outDir.toString()))
            gen.execute(loadString("fa-sourceless", fixture))

            val allowlist = outDir.resolve("acme/shop/OrderFilterAllowlist.kt")
            assertTrue(Files.exists(allowlist), "expected $allowlist for the sourceless entity")
            assertTrue("\"customerEmail\"" in Files.readString(allowlist))
            assertFalse(Files.exists(outDir.resolve("acme/shop/LineItemFilterAllowlist.kt")),
                "a value object gets no allowlist")
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }

    @Test fun unmarkedPrimaryKeyAndToManyBackReferenceGetEqAndInOnly() {
        val fixture = """{
          "metadata.root": { "package": "acme::keys", "children": [
            { "object.entity": { "name": "Program", "children": [
                { "source.rdb": { "@table": "programs" } },
                { "field.long": { "name": "id" } },
                { "field.string": { "name": "name" } },
                { "identity.primary": { "name": "pk", "@fields": "id" } },
                { "relationship.composition": { "name": "lessons", "@objectRef": "Lesson", "@cardinality": "many" } }
            ] } },
            { "object.entity": { "name": "Instructor", "children": [
                { "source.rdb": { "@table": "instructors" } },
                { "field.long": { "name": "id" } },
                { "identity.primary": { "name": "pk", "@fields": "id" } }
            ] } },
            { "object.entity": { "name": "Vault", "children": [
                { "source.rdb": { "@table": "vaults" } },
                { "field.long": { "name": "id" } },
                { "identity.primary": { "name": "pk", "@fields": "id" } },
                { "relationship.association": { "name": "lessons", "@objectRef": "Lesson", "@cardinality": "many" } }
            ] } },
            { "object.entity": { "name": "Lesson", "children": [
                { "source.rdb": { "@table": "lessons" } },
                { "field.long": { "name": "id" } },
                { "field.long": { "name": "programId" } },
                { "field.long": { "name": "instructorId" } },
                { "field.long": { "name": "secretVaultId", "@secret": true } },
                { "field.string": { "name": "status", "@filterable": true } },
                { "identity.primary": { "name": "pk", "@fields": "id" } },
                { "identity.reference": { "name": "fkProgram", "@fields": "programId", "@references": "Program" } },
                { "identity.reference": { "name": "fkInstructor", "@fields": "instructorId", "@references": "Instructor" } },
                { "identity.reference": { "name": "fkVault", "@fields": "secretVaultId", "@references": "Vault" } }
            ] } },
            { "object.projection": { "name": "ProgramView", "children": [
                { "source.rdb": { "@kind": "view", "@table": "v_programs" } },
                { "field.long": { "name": "id", "extends": "Program.id" } },
                { "field.string": { "name": "name", "extends": "Program.name" } },
                { "identity.primary": { "name": "pk", "extends": "Program.pk" } }
            ] } }
          ] }
        }""".trimIndent()
        val outDir = Files.createTempDirectory("fa-keys-")
        try {
            val gen = KotlinFilterAllowlistGenerator()
            gen.setArgs(mapOf("outputDir" to outDir.toString()))
            gen.execute(loadString("fa-keys", fixture))

            val lesson = Files.readString(outDir.resolve("acme/keys/LessonFilterAllowlist.kt"))
            assertTrue("\"id\" to setOf(\"eq\", \"in\")" in lesson, lesson)
            assertTrue("\"programId\" to setOf(\"eq\", \"in\")" in lesson, lesson)
            assertTrue("\"status\" to setOf(\"eq\", \"ne\", \"in\", \"like\", \"isNull\")" in lesson, lesson)
            val opsSection = lesson.substringAfter("OPS_BY_FIELD").substringBefore("val RULES")
            assertFalse("\"instructorId\"" in opsSection, lesson)
            assertFalse("\"secretVaultId\"" in opsSection, lesson)
            val sortSection = lesson.substringAfter("val SORT").substringBefore("val FIELD_NAMES")
            assertTrue("\"status\"" in sortSection, lesson)
            assertFalse("\"id\"" in sortSection, lesson)
            assertFalse("\"programId\"" in sortSection, lesson)

            val view = Files.readString(outDir.resolve("acme/keys/ProgramViewFilterAllowlist.kt"))
            assertTrue("val FIELDS: Set<String> = emptySet()" in view, view)
        } finally {
            outDir.toFile().deleteRecursively()
        }
    }
}
