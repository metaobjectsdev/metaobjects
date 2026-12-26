package com.metaobjects.generator.spring;

import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * Tests for {@link SpringFilterAllowlistGenerator}. Covers the FR-009
 * authoring contract: only {@code @filterable: true} fields appear in
 * the allowlist; operator gating per field subtype matches the cross-port
 * matrix; entities with zero filterable fields still emit a (empty)
 * allowlist so the generated controller can unconditionally delegate to it.
 */
public class SpringFilterAllowlistGeneratorTest extends SharedRegistryTestBase {

    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    /** Composite PK, NONE marked filterable → empty allowlist. */
    private static final String NO_FILTERABLE_FIXTURE = """
        {
          "metadata.root": { "package": "acme::blog", "children": [
            { "object.entity": { "name": "Membership", "children": [
                { "field.long":      { "name": "userId" } },
                { "field.long":      { "name": "groupId" } },
                { "field.string":    { "name": "role" } },
                { "source.rdb":      { "@table": "memberships" } },
                { "identity.primary": { "@fields": ["userId", "groupId"] } }
            ] } }
          ] }
        }
        """;

    /** Mixed: one string + one numeric + one timestamp + one boolean filterable. */
    private static final String MIXED_FILTERABLE_FIXTURE = """
        {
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
        }
        """;

    @Test
    public void emptyAllowlistWhenNoFieldFilterable() throws Exception {
        Path outDir = tempFolder.newFolder("fa-empty").toPath();
        Path workspace = tempFolder.newFolder("fa-empty-fx").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "fa-empty", NO_FILTERABLE_FIXTURE);

        SpringFilterAllowlistGenerator gen = new SpringFilterAllowlistGenerator();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        gen.execute(loader);

        Path allowlist = outDir.resolve("acme/blog/MembershipFilterAllowlist.java");
        assertTrue("expected " + allowlist + " to exist (empty allowlist still emitted)",
            Files.exists(allowlist));
        String src = Files.readString(allowlist);

        // Empty FIELDS set + empty OPS_BY_FIELD map so the generated controller can
        // always call into them without conditional branching.
        assertTrue("expected empty Set.of() for FIELDS; saw:\n" + src,
            src.contains("public static final Set<String> FIELDS = Set.of();"));
        assertTrue("expected empty Map.of() for OPS_BY_FIELD; saw:\n" + src,
            src.contains("public static final Map<String, Set<String>> OPS_BY_FIELD = Map.of();"));
        assertFalse("'role' must not be in the allowlist; saw:\n" + src,
            src.contains("\"role\","));
    }

    @Test
    public void filterableFieldAppearsInAllowlist() throws Exception {
        Path outDir = tempFolder.newFolder("fa-mixed").toPath();
        Path workspace = tempFolder.newFolder("fa-mixed-fx").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "fa-mixed", MIXED_FILTERABLE_FIXTURE);

        SpringFilterAllowlistGenerator gen = new SpringFilterAllowlistGenerator();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        gen.execute(loader);

        String src = Files.readString(outDir.resolve("acme/blog/AuthorFilterAllowlist.java"));

        // The four @filterable fields must appear in FIELDS (bio is NOT filterable).
        assertTrue("expected 'id' in FIELDS; saw:\n" + src, src.contains("\"id\""));
        assertTrue("expected 'name' in FIELDS; saw:\n" + src, src.contains("\"name\""));
        assertTrue("expected 'createdAt' in FIELDS; saw:\n" + src, src.contains("\"createdAt\""));
        assertTrue("expected 'published' in FIELDS; saw:\n" + src, src.contains("\"published\""));

        // bio is NOT marked @filterable — must NOT appear in FIELDS, OPS_BY_FIELD, or .filter(...);
        // it appears only as .field("bio") in RULES so a bare ?bio=x is refused as non-filterable.
        String fieldsLine = src.lines().filter(l -> l.contains("FIELDS = Set.of")).findFirst().orElse("");
        assertFalse("'bio' must not be in FIELDS; saw:\n" + fieldsLine, fieldsLine.contains("\"bio\""));
        assertFalse("'bio' must not have a filter rule; saw:\n" + src, src.contains(".filter(\"bio\""));
        assertTrue("'bio' is listed as an entity field for bare-field refusal; saw:\n" + src, src.contains(".field(\"bio\")"));
    }

    @Test
    public void operatorGatingPerSubtype() throws Exception {
        Path outDir = tempFolder.newFolder("fa-ops").toPath();
        Path workspace = tempFolder.newFolder("fa-ops-fx").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "fa-ops", MIXED_FILTERABLE_FIXTURE);

        SpringFilterAllowlistGenerator gen = new SpringFilterAllowlistGenerator();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        gen.execute(loader);

        String src = Files.readString(outDir.resolve("acme/blog/AuthorFilterAllowlist.java"));

        // String → eq, ne, in, like, isNull. Match the full line for 'name' so we
        // assert the exact operator set rather than just "any of these appears".
        assertTrue("expected name → string ops; saw:\n" + src,
            src.contains("\"name\", Set.of(\"eq\", \"ne\", \"in\", \"like\", \"isNull\")"));
        // Long (numeric) → eq, ne, gt, gte, lt, lte, in, isNull.
        assertTrue("expected id → numeric ops; saw:\n" + src,
            src.contains("\"id\", Set.of(\"eq\", \"ne\", \"gt\", \"gte\", \"lt\", \"lte\", \"in\", \"isNull\")"));
        // Timestamp shares the numeric op set (gt/lte/etc are valid on timestamps).
        assertTrue("expected createdAt → numeric ops (date/timestamp share that set); saw:\n" + src,
            src.contains("\"createdAt\", Set.of(\"eq\", \"ne\", \"gt\", \"gte\", \"lt\", \"lte\", \"in\", \"isNull\")"));
        // Boolean → eq, isNull only (no gt/lt/etc allowed on booleans).
        assertTrue("expected published → boolean ops; saw:\n" + src,
            src.contains("\"published\", Set.of(\"eq\", \"isNull\")"));
        // SP-H Unit9 — uuid → eq, ne, in, isNull (no like, no ordering).
        assertTrue("expected ref → uuid ops; saw:\n" + src,
            src.contains("\"ref\", Set.of(\"eq\", \"ne\", \"in\", \"isNull\")"));
        // SP-H Unit9 — currency → numeric ops (integer minor units, orderable).
        assertTrue("expected price → numeric ops; saw:\n" + src,
            src.contains("\"price\", Set.of(\"eq\", \"ne\", \"gt\", \"gte\", \"lt\", \"lte\", \"in\", \"isNull\")"));
    }

    /** A TPH subtype's filterable decimal is admitted, as in the TS, C# and Python ports. */
    private static final String TPH_DECIMAL_FIXTURE = """
        {
          "metadata.root": { "package": "acme::auth", "children": [
            { "object.entity": { "name": "Auth", "@discriminator": "type", "children": [
                { "source.rdb":   { "@table": "auths" } },
                { "field.long":   { "name": "id" } },
                { "field.enum":   { "name": "type", "@values": ["Bridge", "Coupon"], "@filterable": true } },
                { "identity.primary": { "@fields": "id", "@generation": "increment" } }
            ] } },
            { "object.entity": { "name": "BridgeAuth", "extends": "Auth", "@discriminatorValue": "Bridge", "children": [
                { "field.int": { "name": "quantity", "@filterable": true } }
            ] } },
            { "object.entity": { "name": "CouponAuth", "extends": "Auth", "@discriminatorValue": "Coupon", "children": [
                { "field.decimal": { "name": "couponAmount", "@precision": 10, "@scale": 2, "@filterable": true } }
            ] } }
          ] }
        }
        """;

    @Test
    public void aTphSubtypeDecimalIsFilterableAndParsedExactly() throws Exception {
        Path outDir = tempFolder.newFolder("fa-tph-dec").toPath();
        Path workspace = tempFolder.newFolder("fa-tph-dec-fx").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "fa-tph-dec", TPH_DECIMAL_FIXTURE);
        SpringFilterAllowlistGenerator gen = new SpringFilterAllowlistGenerator();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        gen.execute(loader);

        String src = Files.readString(outDir.resolve("acme/auth/AuthFilterAllowlist.java"));
        assertTrue(src, src.contains("\"couponAmount\""));
        assertTrue(src, src.contains("DECIMAL_FIELDS = Set.of(\"couponAmount\")"));
        assertTrue(src, src.contains("\"quantity\""));
    }

    @Test
    public void unmarkedPrimaryKeyAndToManyBackReferenceGetEqAndInOnly() throws Exception {
        String model = """
            {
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
            }
            """;
        Path outDir = tempFolder.newFolder("fa-keys").toPath();
        Path workspace = tempFolder.newFolder("fa-keys-fx").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "fa-keys", model);
        SpringFilterAllowlistGenerator gen = new SpringFilterAllowlistGenerator();
        gen.setArgs(Map.of("outputDir", outDir.toString()));
        gen.execute(loader);

        String lesson = Files.readString(outDir.resolve("acme/keys/LessonFilterAllowlist.java"));
        assertTrue(lesson, lesson.contains("\"id\", Set.of(\"eq\", \"in\")"));
        assertTrue(lesson, lesson.contains("\"programId\", Set.of(\"eq\", \"in\")"));
        assertTrue(lesson, lesson.contains("\"status\", Set.of(\"eq\", \"ne\", \"in\", \"like\", \"isNull\")"));
        assertFalse(lesson, lesson.contains(".filter(\"instructorId\""));
        assertFalse(lesson, lesson.contains(".filter(\"secretVaultId\""));
        assertFalse(lesson, lesson.contains(".sort(\"id\""));
        assertFalse(lesson, lesson.contains(".sort(\"programId\""));
        assertTrue(lesson, lesson.contains(".sort(\"status\")"));

        String view = Files.readString(outDir.resolve("acme/keys/ProgramViewFilterAllowlist.java"));
        assertTrue(view, view.contains("FIELDS = Set.of();"));
    }
}
