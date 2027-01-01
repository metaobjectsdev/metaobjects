package com.metaobjects.generator.spring;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.metaobjects.field.EnumField;
import com.metaobjects.field.MetaField;
import com.metaobjects.generator.GeneratorException;
import com.metaobjects.generator.spring.runtime.ValidationIssues;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.uri.URIHelper;
import com.metaobjects.object.MetaObject;
import com.metaobjects.registry.SharedRegistryTestBase;
import com.metaobjects.render.FilesystemProvider;
import jakarta.validation.ConstraintViolation;
import jakarta.validation.Validation;
import jakarta.validation.Validator;
import jakarta.validation.ValidatorFactory;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.IOException;
import java.lang.reflect.Method;
import java.net.URI;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import com.metaobjects.testsupport.Proof;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

/**
 * Cross-port FR-019 conformance (Java/Spring). Loads the shared fixture
 * {@code fixtures/codegen-conformance/shared-provided-enum/input/meta.json} and asserts the two
 * FR-019 behaviors (ADR-0026):
 * <ul>
 *   <li><b>Shared materialization</b> — a package-level abstract {@code field.enum}
 *       ({@code Priority}) extended by TWO entities is materialized ONCE as a standalone
 *       {@code Priority.java}; both DTOs reference it (no nested redeclaration).</li>
 *   <li><b>{@code @provided}</b> — a package-level abstract {@code field.enum} ({@code Currency},
 *       {@code @provided: true}) is NOT materialized; consuming DTOs reference it at the configured
 *       namespace ({@code <ns>.Currency}). A referenced provided enum with no configured namespace
 *       is a codegen-time error naming the enum.</li>
 * </ul>
 *
 * <p>Each port runs the SAME fixture (the oracle) and asserts its own idiomatic contract — no
 * byte-identical cross-language expectation.</p>
 */
public class Fr019SharedProvidedConformanceTest extends SharedRegistryTestBase {
    private static final Runnable PROVIDED_VO_PROOF = Proof.proveTogether("codegen-conformance/provided-value-object", 5);

    private static final Runnable SHARED_ENUM_PROOF = Proof.proveTogether("codegen-conformance/shared-provided-enum", 9);


    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    private MetaDataLoader loadShared() throws IOException {
        Path repoRoot = Path.of(System.getProperty("user.dir")).resolve("../../..").normalize();
        Path fixture = repoRoot.resolve("fixtures/codegen-conformance/shared-provided-enum/input/meta.json");
        assertTrue("shared FR-019 fixture must exist at " + fixture, Files.exists(fixture));
        return SpringTestFixtures.loadFixture(tmp.newFolder().toPath(), "sharedProvidedEnum",
            Files.readString(fixture));
    }

    /** Run the DTO generator with the given optional {@code providedEnumNamespace} fallback. */
    private Path run(MetaDataLoader loader, String providedEnumNamespace) throws IOException {
        Path out = tmp.newFolder().toPath();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", out.toString());
        if (providedEnumNamespace != null) args.put("providedEnumNamespace", providedEnumNamespace);
        SpringDtoGenerator gen = new SpringDtoGenerator();
        gen.setArgs(args);
        gen.execute(loader);
        return out;
    }

    @Test
    public void sharedEnumIsMaterializedOnceAndReferencedByBothEntities() throws Exception {
        Path out = run(loadShared(), "com.acme.ext");

        // Materialized ONCE as a standalone top-level enum in the declaring package.
        Path sharedEnum = out.resolve("acme/shop/Priority.java");
        assertTrue("standalone Priority.java must be materialized; expected at " + sharedEnum,
            Files.exists(sharedEnum));
        assertTrue("standalone enum must declare members verbatim",
            Files.readString(sharedEnum).contains("public enum Priority { LOW, MEDIUM, HIGH }"));

        // Both entities reference it; neither redeclares the enum inline.
        for (String name : new String[] { "TicketDto.java", "OrderDto.java" }) {
            Path dto = out.resolve("acme/shop").resolve(name);
            assertTrue(name + " must be emitted", Files.exists(dto));
            String src = Files.readString(dto);
            assertTrue("priority component must be typed as the shared enum in " + name + "; saw:\n" + src,
                src.contains("Priority priority"));
            assertFalse("shared enum must NOT be nested in " + name + "; saw:\n" + src,
                src.contains("public enum Priority"));
        }
        SHARED_ENUM_PROOF.run();
    }

    @Test
    public void multiHopEnumExtendsStillResolvesToTheSharedEnum() throws Exception {
        // Task.urgency extends Ticket.priority, which extends the shared abstract Priority.
        // Task ALSO carries phase/weight (own @values / @intValueMap, resp. — inline per-object
        // enums per rule (b)), so this asserts only that Priority specifically is referenced, not
        // redeclared — "no `public enum` at all" would wrongly fail on Task's legitimate inline
        // fields.
        Path out = run(loadShared(), "com.acme.ext");
        String task = Files.readString(out.resolve("acme/shop/TaskDto.java"));
        assertTrue("urgency must be typed as the shared enum; saw:\n" + task, task.contains("Priority urgency"));
        assertFalse("shared Priority must NOT be redeclared in TaskDto; saw:\n" + task,
            task.contains("public enum Priority"));
        SHARED_ENUM_PROOF.run();
    }

    @Test
    public void providedEnumIsNotMaterializedAndReferencedAtTheConfiguredNamespace() throws Exception {
        Path out = run(loadShared(), "com.acme.ext");

        // Nothing emitted for the provided Currency type.
        assertFalse("provided Currency must NOT be materialized",
            Files.exists(out.resolve("acme/shop/Currency.java")));

        String ticket = Files.readString(out.resolve("acme/shop/TicketDto.java"));
        assertTrue("currency component must reference the configured external namespace; saw:\n" + ticket,
            ticket.contains("com.acme.ext.Currency currency"));
        assertFalse("provided Currency must NOT be nested in the DTO; saw:\n" + ticket,
            ticket.contains("public enum Currency"));
        SHARED_ENUM_PROOF.run();
    }

    @Test
    public void providedEnumWithNoNamespaceConfigIsACodegenErrorNamingTheEnum() throws Exception {
        MetaDataLoader loader = loadShared();
        try {
            run(loader, null); // no providedEnumNamespace
            fail("expected a codegen-time error for the @provided enum with no namespace config");
        } catch (RuntimeException e) {
            assertTrue("error must name the provided enum Currency; was: " + e.getMessage(),
                e.getMessage() != null && e.getMessage().contains("Currency"));
        }
        SHARED_ENUM_PROOF.run();
    }

    // =========================================================================
    // Decision table — one shared-enum rule for every object-hosted field.enum
    // =========================================================================

    /**
     * For EVERY object-hosted {@code field.enum} in the shared fixture (entities, the projection,
     * the value object), compute {@code {"shared": "<declaration FQN>"|null, "provided": bool}}
     * from the SAME function the Java generators call ({@link Fr019SharedEnum#sharedEnumForField})
     * and assert exact equality with {@code expected-enum-types.json}'s {@code fields} map in both
     * directions (no missing key, no extra key). Also asserts {@code materialized}.
     */
    @Test
    public void decisionTableMatchesSharedFixtureExpectation() throws Exception {
        MetaDataLoader loader = loadShared();
        Map<String, Map<String, Object>> actual = computeDecisionTable(loader);
        JsonNode expected = readExpectedEnumTypes();

        JsonNode expectedFields = expected.get("fields");
        Iterator<String> expectedKeys = expectedFields.fieldNames();
        int expectedCount = 0;
        while (expectedKeys.hasNext()) {
            String key = expectedKeys.next();
            expectedCount++;
            assertTrue("decision table missing key " + key + "; actual keys: " + actual.keySet(),
                actual.containsKey(key));
            JsonNode expectedEntry = expectedFields.get(key);
            Map<String, Object> actualEntry = actual.get(key);
            Object expectedShared = expectedEntry.get("shared").isNull()
                ? null : expectedEntry.get("shared").asText();
            assertEquals("mismatched 'shared' for " + key, expectedShared, actualEntry.get("shared"));
            assertEquals("mismatched 'provided' for " + key,
                expectedEntry.get("provided").asBoolean(), actualEntry.get("provided"));
        }
        assertEquals("decision table has extra keys beyond the fixture; actual: " + actual.keySet(),
            expectedCount, actual.size());

        List<String> expectedMaterialized = new ArrayList<>();
        for (JsonNode n : expected.get("materialized")) expectedMaterialized.add(n.asText());
        List<String> actualMaterialized = new ArrayList<>();
        for (Fr019SharedEnum.SharedEnum e : Fr019SharedEnum.materializedSharedEnums(loader)) {
            actualMaterialized.add(e.name());
        }
        assertEquals("materialized shared enums must match the fixture", expectedMaterialized, actualMaterialized);
        SHARED_ENUM_PROOF.run();
    }

    /** {@code <package>::<Object>.<field>} -> {@code {"shared": <declaration FQN>|null, "provided": bool}},
     *  computed via {@link Fr019SharedEnum#sharedEnumForField} for every object-hosted
     *  {@code field.enum} on every concrete entity/projection/value object — no condition on the
     *  hosting object's subtype. */
    private static Map<String, Map<String, Object>> computeDecisionTable(MetaDataLoader loader) {
        Map<String, Map<String, Object>> out = new LinkedHashMap<>();
        for (MetaObject owner : loader.getMetaObjects()) {
            String subType = owner.getSubType();
            if (!MetaObject.SUBTYPE_ENTITY.equals(subType)
                && !MetaObject.SUBTYPE_PROJECTION.equals(subType)
                && !MetaObject.SUBTYPE_VALUE.equals(subType)) continue;
            for (MetaField<?> field : owner.getMetaFields()) {
                if (!(field instanceof EnumField)) continue;
                String key = owner.getName() + "." + field.getName();
                Fr019SharedEnum.SharedEnum shared = Fr019SharedEnum.sharedEnumForField(field);
                Map<String, Object> entry = new LinkedHashMap<>();
                if (shared == null) {
                    entry.put("shared", null);
                    entry.put("provided", false);
                } else {
                    String fqn = shared.metaPackage().isEmpty()
                        ? shared.name() : shared.metaPackage() + "::" + shared.name();
                    entry.put("shared", fqn);
                    entry.put("provided", shared.provided());
                }
                out.put(key, entry);
            }
        }
        return out;
    }

    private JsonNode readExpectedEnumTypes() throws IOException {
        Path repoRoot = Path.of(System.getProperty("user.dir")).resolve("../../..").normalize();
        Path path = repoRoot.resolve("fixtures/codegen-conformance/shared-provided-enum/expected-enum-types.json");
        assertTrue("expected-enum-types.json must exist at " + path, Files.exists(path));
        return new ObjectMapper().readTree(Files.readString(path));
    }

    // =========================================================================
    // Generated-output assertions — the multi-hop / provided / negative cases
    // =========================================================================

    @Test
    public void multiHopProjectionAndValueObjectFieldsReferenceTheSharedTypeAndItEmitsOnce() throws Exception {
        MetaDataLoader loader = loadShared();
        Path dtoOut = run(loader, "com.acme.ext");

        // Priority is materialized exactly once, regardless of how many objects/hops reach it.
        try (java.util.stream.Stream<Path> walk = Files.walk(dtoOut)) {
            long priorityFiles = walk.filter(p -> p.getFileName().toString().equals("Priority.java")).count();
            assertEquals("Priority.java must be emitted exactly once", 1, priorityFiles);
        }

        // Task.importance (Ticket.severity -> Priority, two hops) and Subtask.rank
        // (Task.importance -> Ticket.severity -> Priority, three hops).
        String taskDto = Files.readString(dtoOut.resolve("acme/shop/TaskDto.java"));
        assertTrue("Task.importance must be typed as the shared enum; saw:\n" + taskDto,
            taskDto.contains("Priority importance"));
        String subtaskDto = Files.readString(dtoOut.resolve("acme/shop/SubtaskDto.java"));
        assertTrue("Subtask.rank must be typed as the shared enum; saw:\n" + subtaskDto,
            subtaskDto.contains("Priority rank"));
        assertFalse("shared Priority must not be redeclared in SubtaskDto; saw:\n" + subtaskDto,
            subtaskDto.contains("public enum Priority"));

        // TicketSummary (a view-backed projection) reaches the shared Priority too.
        String ticketSummaryDto = Files.readString(dtoOut.resolve("acme/shop/TicketSummaryDto.java"));
        assertTrue("TicketSummary.level must be typed as the shared enum; saw:\n" + ticketSummaryDto,
            ticketSummaryDto.contains("Priority level"));
        assertFalse("shared Priority must not be redeclared in TicketSummaryDto; saw:\n" + ticketSummaryDto,
            ticketSummaryDto.contains("public enum Priority"));

        // TicketBadge (an object.value) reaches the shared Priority too — via SpringValueObjectGenerator.
        Path voOut = tmp.newFolder().toPath();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", voOut.toString());
        args.put("providedEnumNamespace", "com.acme.ext");
        SpringValueObjectGenerator voGen = new SpringValueObjectGenerator();
        voGen.setArgs(args);
        voGen.execute(loader);
        String ticketBadge = Files.readString(voOut.resolve("acme/shop/TicketBadge.java"));
        assertTrue("TicketBadge.badge must be typed as the shared enum; saw:\n" + ticketBadge,
            ticketBadge.contains("Priority badge"));
        assertFalse("shared Priority must not be redeclared in TicketBadge; saw:\n" + ticketBadge,
            ticketBadge.contains("public enum Priority"));
        SHARED_ENUM_PROOF.run();
    }

    @Test
    public void refundFieldsResolveToDistinctSharedDeclarationsOnTheSameObject() throws Exception {
        // Refund.ticketTier (via Ticket.tier) -> Priority; Refund.invoiceTier (via Invoice.tier)
        // -> Money — two fields on ONE object whose immediate supers are same-named fields
        // ("tier") of DIFFERENT objects, resolving to DIFFERENT shared declarations.
        MetaDataLoader loader = loadShared();
        Path out = run(loader, "com.acme.ext");
        String refundDto = Files.readString(out.resolve("acme/shop/RefundDto.java"));

        assertTrue("Refund.ticketTier must be typed Priority; saw:\n" + refundDto,
            refundDto.contains("Priority ticketTier"));
        assertTrue("Refund.invoiceTier must be typed Money; saw:\n" + refundDto,
            refundDto.contains("Money invoiceTier"));
        // Refund.unit -> Invoice.money -> the materialized Money.
        assertTrue("Refund.unit must be typed as the materialized Money; saw:\n" + refundDto,
            refundDto.contains("Money unit"));
        // Refund.tender -> Ticket.currency -> the @provided Currency (never materialized).
        assertTrue("Refund.tender must reference the configured external namespace; saw:\n" + refundDto,
            refundDto.contains("com.acme.ext.Currency tender"));
        assertFalse("provided Currency must never be nested in RefundDto; saw:\n" + refundDto,
            refundDto.contains("public enum Currency"));

        // Negative: Refund.orderStatus -> Order.status, which owns its own @values (inline).
        assertFalse("Refund.orderStatus must NOT be typed as a shared enum; saw:\n" + refundDto,
            refundDto.contains("Priority orderStatus") || refundDto.contains("Money orderStatus"));
        SHARED_ENUM_PROOF.run();
    }

    @Test
    public void ownValuesOrIntValueMapStopsTheWalkAndKeepsAnInlinePerObjectEnum() throws Exception {
        // Task.phase (own @values) and Task.weight (own @intValueMap) each extend a field whose
        // OWN chain reaches the shared Priority — but their own redeclaration stops the walk
        // before it gets there, so they stay inline. Same for the Subtask fields that extend them.
        MetaDataLoader loader = loadShared();
        Path out = run(loader, "com.acme.ext");

        // Their top-most super is the shared Priority itself, whose name a nested enum would
        // shadow inside the DTO, so each is named <Owner><Field> and carries its OWN members.
        String taskDto = Files.readString(out.resolve("acme/shop/TaskDto.java"));
        assertTrue("Task.phase must be the nested TaskPhase with its own members; saw:\n" + taskDto,
            taskDto.contains("public enum TaskPhase { OPEN, DONE }") && taskDto.contains("TaskPhase phase"));
        assertTrue("Task.weight must be the nested int-backed TaskWeight; saw:\n" + taskDto,
            taskDto.contains("public enum TaskWeight {") && taskDto.contains("LOW(1)")
                && taskDto.contains("HIGH(3)") && taskDto.contains("TaskWeight weight"));
        // A shared-typed field in the SAME DTO still binds to the top-level shared Priority.
        assertTrue("Task.urgency must still be typed by the shared Priority; saw:\n" + taskDto,
            taskDto.contains("Priority urgency"));
        assertFalse("TaskDto must not nest an enum named for the shared declaration; saw:\n" + taskDto,
            taskDto.contains("public enum Priority"));

        String subtaskDto = Files.readString(out.resolve("acme/shop/SubtaskDto.java"));
        assertTrue("Subtask.phase must be the nested SubtaskPhase with the members it inherits; saw:\n" + subtaskDto,
            subtaskDto.contains("public enum SubtaskPhase { OPEN, DONE }") && subtaskDto.contains("SubtaskPhase phase"));
        assertTrue("Subtask.weight must be the nested int-backed SubtaskWeight; saw:\n" + subtaskDto,
            subtaskDto.contains("public enum SubtaskWeight {") && subtaskDto.contains("MEDIUM(2)")
                && subtaskDto.contains("SubtaskWeight weight"));
        assertTrue("Subtask.rank must still be typed by the shared Priority; saw:\n" + subtaskDto,
            subtaskDto.contains("Priority rank"));
        assertFalse("SubtaskDto must not nest an enum named for the shared declaration; saw:\n" + subtaskDto,
            subtaskDto.contains("public enum Priority"));

        // Refund.orderStatus extends Order.status, an inline enum with no shared declaration
        // anywhere on the chain: it keeps the name it always had, the top-most super's.
        String refundDto = Files.readString(out.resolve("acme/shop/RefundDto.java"));
        assertTrue("Refund.orderStatus must keep its nested Status enum; saw:\n" + refundDto,
            refundDto.contains("public enum Status { NEW, PAID }") && refundDto.contains("Status orderStatus"));
        SHARED_ENUM_PROOF.run();
    }

    @Test
    public void valueObjectFieldOneHopFromASharedOrProvidedDeclarationReferencesItAndNestsNoEnum() throws Exception {
        // TicketLabel.grade extends the shared Priority and TicketLabel.denomination the
        // @provided Currency, each in ONE hop. The record references the top-level type and the
        // configured external type; it declares no enum of its own.
        Path voOut = tmp.newFolder().toPath();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", voOut.toString());
        args.put("providedEnumNamespace", "com.acme.ext");
        SpringValueObjectGenerator voGen = new SpringValueObjectGenerator();
        voGen.setArgs(args);
        voGen.execute(loadShared());

        String label = Files.readString(voOut.resolve("acme/shop/TicketLabel.java"));
        assertTrue("TicketLabel.grade must be typed by the top-level shared Priority; saw:\n" + label,
            label.contains("Priority grade"));
        assertTrue("TicketLabel.denomination must reference the configured external Currency; saw:\n" + label,
            label.contains("com.acme.ext.Currency denomination"));
        assertFalse("TicketLabel must nest no enum; saw:\n" + label, label.contains("enum "));
        assertFalse("the DTO generator owns shared enum files; a value-object run writes none by default",
            Files.exists(voOut.resolve("acme/shop/Priority.java")));
        assertFalse("the @provided Currency must never be generated",
            Files.exists(voOut.resolve("acme/shop/Currency.java")));
        SHARED_ENUM_PROOF.run();
    }

    @Test
    public void sharedEnumMaterializesWhenTheOnlyGeneratedConsumerIsAProjection() throws Exception {
        // No condition on the hosting object's subtype: a model whose ONLY object at all is a
        // view-backed projection whose enum field extends a shared root-level abstract
        // declaration still materializes that declaration — as narrow a "run" as there is.
        String fixtureJson = """
            {
              "metadata.root": { "package": "acme::only", "children": [
                { "field.enum": { "name": "Status", "abstract": true, "@values": ["DRAFT","PUBLISHED"] } },
                { "object.projection": { "name": "StatusView", "children": [
                    { "source.rdb": { "@kind": "view", "@view": "v_status" } },
                    { "field.enum": { "name": "status", "extends": "acme::only::Status" } }
                ] } }
              ] }
            }
            """;
        MetaDataLoader loader = SpringTestFixtures.loadFixture(
            tmp.newFolder().toPath(), "projectionOnly", fixtureJson);
        Path out = run(loader, "com.acme.ext");

        assertTrue("Status.java must be materialized when a projection is the only consumer",
            Files.exists(out.resolve("acme/only/Status.java")));
        String statusViewDto = Files.readString(out.resolve("acme/only/StatusViewDto.java"));
        assertTrue("StatusView.status must reference the shared Status; saw:\n" + statusViewDto,
            statusViewDto.contains("Status status"));
        assertFalse("shared Status must not be redeclared in StatusViewDto; saw:\n" + statusViewDto,
            statusViewDto.contains("public enum Status"));
    }

    // =========================================================================
    // ADR-0026: @provided on object.value (shared fixture provided-value-object)
    // =========================================================================

    private Path providedVoFixtureDir() {
        Path repoRoot = Path.of(System.getProperty("user.dir")).resolve("../../..").normalize();
        Path dir = repoRoot.resolve("fixtures/codegen-conformance/provided-value-object");
        assertTrue("shared provided-value-object fixture must exist at " + dir, Files.isDirectory(dir));
        return dir;
    }

    private MetaDataLoader loadProvidedVoFixture() throws IOException {
        Path inputDir = providedVoFixtureDir().resolve("input");
        List<URI> uris = List.of(
            URIHelper.toURI("model:file:" + inputDir.resolve("meta.common.json").toAbsolutePath().toString().replace('\\', '/')),
            URIHelper.toURI("model:file:" + inputDir.resolve("meta.geo.json").toAbsolutePath().toString().replace('\\', '/')),
            URIHelper.toURI("model:file:" + inputDir.resolve("meta.shop.json").toAbsolutePath().toString().replace('\\', '/'))
        );
        MetaDataLoader loader = new MetaDataLoader(
            LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL,
            "spring-test-provided-vo-" + System.nanoTime());
        loader.setSourceURIs(uris);
        loader.init();
        return loader;
    }

    @Test
    public void providedValueObjectDecisionTableMatchesSharedFixtureExpectation() throws Exception {
        MetaDataLoader loader = loadProvidedVoFixture();
        JsonNode expected = new ObjectMapper().readTree(
            Files.readString(providedVoFixtureDir().resolve("expected-value-objects.json"))).get("valueObjects");

        Set<String> materializedFqns = new java.util.LinkedHashSet<>();
        for (MetaObject vo : SpringValueObjectGenerator.valueShapes(loader)) {
            materializedFqns.add(vo.getName());
        }

        int count = 0;
        Iterator<String> keys = expected.fieldNames();
        while (keys.hasNext()) {
            String fqn = keys.next();
            count++;
            JsonNode entry = expected.get(fqn);
            MetaObject mo = loader.getMetaObjectByName(fqn);
            assertNotNull("value object must load: " + fqn, mo);
            assertEquals("own-only @provided mismatch for " + fqn,
                entry.get("provided").asBoolean(), Fr019SharedEnum.isProvidedValueObject(mo));
            assertEquals("materialized mismatch for " + fqn,
                entry.get("materialized").asBoolean(), materializedFqns.contains(fqn));
        }
        assertEquals("expected 4 value objects in decision table", 4, count);
        PROVIDED_VO_PROOF.run();
    }

    @Test
    public void providedValueObjectsAreNotMaterializedAndEveryGeneratorReferencesConfiguredPackage() throws Exception {
        MetaDataLoader loader = loadProvidedVoFixture();
        Path out = tmp.newFolder("gen-provided-vo").toPath();
        String pkgMap = "acme::common=com.example.ext.money;acme::geo=com.example.ext.geo";
        String promptsDir = providedVoFixtureDir().resolve("prompts").toString();

        generateAllProvidedVoArtifacts(loader, out, pkgMap, promptsDir);

        // NO Money.java or Address.java emitted anywhere.
        try (java.util.stream.Stream<Path> walk = Files.walk(out)) {
            List<String> forbidden = walk.map(p -> p.getFileName().toString())
                .filter(n -> n.equals("Money.java") || n.equals("Address.java"))
                .toList();
            assertTrue("@provided VOs must never be materialized; saw " + forbidden, forbidden.isEmpty());
        }

        // Non-provided VOs ARE materialized, including DiscountedMoney extending @provided Money.
        Path lineItemPath = out.resolve("acme/shop/LineItem.java");
        Path discountedPath = out.resolve("acme/shop/DiscountedMoney.java");
        assertTrue("LineItem.java must be materialized", Files.exists(lineItemPath));
        assertTrue("DiscountedMoney.java must be materialized (own-only @provided)", Files.exists(discountedPath));

        String lineItemSrc = Files.readString(lineItemPath);
        assertTrue("LineItem.price must reference com.example.ext.money.Money; saw:\n" + lineItemSrc,
            lineItemSrc.contains("com.example.ext.money.Money price"));

        String discountedSrc = Files.readString(discountedPath);
        assertTrue("DiscountedMoney must carry inherited amount + currency + own discountBps; saw:\n" + discountedSrc,
            discountedSrc.contains("Long amount") && discountedSrc.contains("String currency")
                && discountedSrc.contains("Integer discountBps"));
        assertFalse("DiscountedMoney must not extend Money", discountedSrc.contains("extends"));

        // OrderDto & OrderPatch: jsonb single, array, map, and nested LineItem.
        String orderDtoSrc = Files.readString(out.resolve("acme/shop/OrderDto.java"));
        assertTrue("OrderDto.total must reference external Money; saw:\n" + orderDtoSrc,
            orderDtoSrc.contains("com.example.ext.money.Money total"));
        assertTrue("OrderDto.adjustments must reference List<external Money>; saw:\n" + orderDtoSrc,
            orderDtoSrc.contains("java.util.List<com.example.ext.money.Money> adjustments"));
        assertTrue("OrderDto.breakdown must reference Map<String, external Money>; saw:\n" + orderDtoSrc,
            orderDtoSrc.contains("java.util.Map<String, com.example.ext.money.Money> breakdown"));
        assertTrue("OrderDto.items must reference List<acme.shop.LineItem>; saw:\n" + orderDtoSrc,
            orderDtoSrc.contains("java.util.List<acme.shop.LineItem> items"));

        String orderPatchSrc = Files.readString(out.resolve("acme/shop/OrderPatch.java"));
        assertTrue("OrderPatch.total must reference external Money; saw:\n" + orderPatchSrc,
            orderPatchSrc.contains("public com.example.ext.money.Money total()"));
        assertTrue("OrderPatch.adjustments must reference List<external Money>; saw:\n" + orderPatchSrc,
            orderPatchSrc.contains("public java.util.List<com.example.ext.money.Money> adjustments()"));
        assertTrue("OrderPatch.breakdown must reference Map<String, external Money>; saw:\n" + orderPatchSrc,
            orderPatchSrc.contains("public java.util.Map<String, com.example.ext.money.Money> breakdown()"));

        // Projection OrderSummary inherits total -> external Money.
        String summarySrc = Files.readString(out.resolve("acme/shop/OrderSummaryDto.java"));
        assertTrue("OrderSummaryDto.total must reference external Money; saw:\n" + summarySrc,
            summarySrc.contains("com.example.ext.money.Money total"));

        // Flattened Shipment: names generator emits flattened Address columns.
        String shipmentNamesSrc = Files.readString(out.resolve("acme/shop/ShipmentNames.java"));
        assertTrue("ShipmentNames must carry flattened destination_street and destination_city; saw:\n" + shipmentNamesSrc,
            shipmentNamesSrc.contains("DESTINATION_STREET_COLUMN = \"destination_street\"")
                && shipmentNamesSrc.contains("DESTINATION_CITY_COLUMN = \"destination_city\""));

        // Prompt render helper + output parser reference external Money.
        String renderSrc = Files.readString(out.resolve("acme/shop/prompts/SummarizeOrderRenderHelper.java"));
        assertTrue("SummarizeOrderRenderHelper must take external Money; saw:\n" + renderSrc,
            renderSrc.contains("com.example.ext.money.Money payload"));

        String parserSrc = Files.readString(out.resolve("acme/shop/prompts/SummarizeOrderParser.java"));
        assertTrue("SummarizeOrderParser must parse/extract into external Money; saw:\n" + parserSrc,
            parserSrc.contains("public static com.example.ext.money.Money parse(")
                && parserSrc.contains("ExtractionResult<com.example.ext.money.Money> extractLenient("));
        PROVIDED_VO_PROOF.run();
    }

    @Test
    public void providedValueObjectWithMissingNamespaceConfigThrowsNamingVoAndPackage() throws Exception {
        MetaDataLoader loader = loadProvidedVoFixture();
        // Neither providedEnumPackages nor providedEnumNamespace set:
        try {
            Path out = tmp.newFolder("missing-cfg").toPath();
            new SpringDtoGenerator().setArgs(Map.of("outputDir", out.toString())).execute(loader);
            fail("expected GeneratorException when @provided VO package is not configured");
        } catch (GeneratorException e) {
            String msg = e.getMessage();
            assertTrue("error must name value object Money; was: " + msg, msg != null && msg.contains("Money"));
            assertTrue("error must name declaring package acme::common; was: " + msg, msg.contains("acme::common"));
            assertTrue("error must name config key providedEnumPackages; was: " + msg, msg.contains("providedEnumPackages"));
        }

        // Partial map (acme::geo mapped, acme::common missing):
        try {
            Path out = tmp.newFolder("partial-cfg").toPath();
            new SpringValueObjectGenerator().setArgs(Map.of(
                "outputDir", out.toString(),
                "providedEnumPackages", "acme::geo=com.example.ext.geo")).execute(loader);
            fail("expected GeneratorException when acme::common is absent from providedEnumPackages");
        } catch (GeneratorException e) {
            String msg = e.getMessage();
            assertTrue("error must name value object Money; was: " + msg, msg != null && msg.contains("Money"));
            assertTrue("error must name declaring package acme::common; was: " + msg, msg.contains("acme::common"));
        }
        PROVIDED_VO_PROOF.run();
    }

    @Test
    public void providedValueObjectCompilesAndValidatesAtRuntimeWithJavaRecord() throws Exception {
        String moneyRecord = """
            package com.example.ext.money;
            public record Money(Long amount, String currency) {}
            """;
        String addressRecord = """
            package com.example.ext.geo;
            public record Address(String street, String city) {}
            """;
        compileAndVerifyProvidedVoRuntime("record", moneyRecord, addressRecord);
        PROVIDED_VO_PROOF.run();
    }

    @Test
    public void providedValueObjectCompilesAndValidatesAtRuntimeWithPlainPojo() throws Exception {
        String moneyPojo = """
            package com.example.ext.money;
            public class Money {
                private Long amount;
                private String currency;
                public Money() {}
                public Money(Long amount, String currency) { this.amount = amount; this.currency = currency; }
                public Long getAmount() { return amount; }
                public void setAmount(Long amount) { this.amount = amount; }
                public String getCurrency() { return currency; }
                public void setCurrency(String currency) { this.currency = currency; }
            }
            """;
        String addressPojo = """
            package com.example.ext.geo;
            public class Address {
                private String street;
                private String city;
                public Address() {}
                public Address(String street, String city) { this.street = street; this.city = city; }
                public String getStreet() { return street; }
                public void setStreet(String street) { this.street = street; }
                public String getCity() { return city; }
                public void setCity(String city) { this.city = city; }
            }
            """;
        compileAndVerifyProvidedVoRuntime("pojo", moneyPojo, addressPojo);
        PROVIDED_VO_PROOF.run();
    }

    private void generateAllProvidedVoArtifacts(MetaDataLoader loader, Path out, String pkgMap, String promptsDir) {
        Map<String, String> baseArgs = Map.of(
            "outputDir", out.toString(),
            "providedEnumPackages", pkgMap);
        Map<String, String> tmplArgs = Map.of(
            "outputDir", out.toString(),
            "providedEnumPackages", pkgMap,
            "templateRoot", promptsDir);
        new SpringValueObjectGenerator().setArgs(baseArgs).execute(loader);
        new SpringDtoGenerator().setArgs(baseArgs).execute(loader);
        new SpringRepositoryGenerator().setArgs(baseArgs).execute(loader);
        new SpringFilterAllowlistGenerator().setArgs(baseArgs).execute(loader);
        new SpringControllerGenerator().setArgs(baseArgs).execute(loader);
        new SpringNamesGenerator().setArgs(baseArgs).execute(loader);
        new SpringRenderHelperGenerator().setArgs(tmplArgs).execute(loader);
        new SpringOutputPromptGenerator().setArgs(baseArgs).execute(loader);
        new SpringOutputParserGenerator().setArgs(baseArgs).execute(loader);
    }

    @SuppressWarnings("unchecked")
    private void compileAndVerifyProvidedVoRuntime(String label, String moneySrc, String addressSrc) throws Exception {
        MetaDataLoader loader = loadProvidedVoFixture();
        Path genDir = tmp.newFolder("provided-vo-gen-" + label).toPath();
        String pkgMap = "acme::common=com.example.ext.money;acme::geo=com.example.ext.geo";
        String promptsDir = providedVoFixtureDir().resolve("prompts").toString();

        generateAllProvidedVoArtifacts(loader, genDir, pkgMap, promptsDir);

        // Write hand-written external classes with ZERO Jakarta annotations and ZERO MetaObjects imports.
        Path extMoney = genDir.resolve("com/example/ext/money/Money.java");
        Path extAddress = genDir.resolve("com/example/ext/geo/Address.java");
        Files.createDirectories(extMoney.getParent());
        Files.createDirectories(extAddress.getParent());
        Files.writeString(extMoney, moneySrc);
        Files.writeString(extAddress, addressSrc);

        // Real javac compilation of ALL generated artifacts + external classes together.
        Path classesDir = tmp.newFolder("provided-vo-classes-" + label).toPath();
        SpringTestFixtures.compileGenerated(genDir, classesDir);

        try (URLClassLoader cl = new URLClassLoader(new URL[] { classesDir.toUri().toURL() }, getClass().getClassLoader());
             ValidatorFactory vf = Validation.buildDefaultValidatorFactory()) {
            Validator validator = vf.getValidator();
            ObjectMapper mapper = new ObjectMapper().findAndRegisterModules();

            Class<?> moneyCls = cl.loadClass("com.example.ext.money.Money");
            Class<?> lineItemCls = cl.loadClass("acme.shop.LineItem");
            Class<?> orderDtoCls = cl.loadClass("acme.shop.OrderDto");
            Class<?> discountedCls = cl.loadClass("acme.shop.DiscountedMoney");
            Class<?> parserCls = cl.loadClass("acme.shop.prompts.SummarizeOrderParser");
            Class<?> renderCls = cl.loadClass("acme.shop.prompts.SummarizeOrderRenderHelper");

            // 1. Valid OrderDto with valid Money in total, adjustments, breakdown, and nested LineItem.price -> PASSES.
            String validOrderJson = """
                {
                  "id": 1,
                  "total": { "amount": 2500, "currency": "USD" },
                  "adjustments": [ { "amount": 0, "currency": "USD" } ],
                  "breakdown": { "tax": { "amount": 200, "currency": "USD" } },
                  "items": [ { "sku": "SKU-1", "price": { "amount": 2300, "currency": "USD" } } ]
                }
                """;
            Object validOrder = mapper.readValue(validOrderJson, orderDtoCls);
            Set<ConstraintViolation<Object>> validViolations = validator.validate(validOrder);
            assertTrue(label + ": valid OrderDto must have 0 violations; saw: " + validViolations,
                validViolations.isEmpty());

            // 2. Invalid Money in total (negative amount + wrong-length currency) -> FAILS with exact paths & codes.
            String badTotalJson = """
                {
                  "id": 1,
                  "total": { "amount": -5, "currency": "US" }
                }
                """;
            Object badTotalOrder = mapper.readValue(badTotalJson, orderDtoCls);
            ValidationIssues totalIssues = new ValidationIssues().addViolations(validator.validate(badTotalOrder));
            assertFalse(label + ": negative amount / short currency must fail validation", totalIssues.isEmpty());
            List<Map<String, Object>> totalList = (List<Map<String, Object>>) totalIssues.body().get("issues");
            assertTrue(label + ": expected [total, amount] too_small; saw: " + totalList,
                totalList.stream().anyMatch(i -> List.of("total", "amount").equals(i.get("path"))
                    && ValidationIssues.TOO_SMALL.equals(i.get("code"))));
            assertTrue(label + ": expected [total, currency] too_small; saw: " + totalList,
                totalList.stream().anyMatch(i -> List.of("total", "currency").equals(i.get("path"))
                    && ValidationIssues.TOO_SMALL.equals(i.get("code"))));

            // 3. Missing required currency (null) + invalid adjustments[0] + invalid breakdown[tax] + invalid nested LineItem.price.
            String nestedInvalidJson = """
                {
                  "id": 2,
                  "total": { "amount": 100, "currency": null },
                  "adjustments": [ { "amount": -1, "currency": "USD" } ],
                  "breakdown": { "tax": { "amount": 10, "currency": "TOOLONG" } },
                  "items": [ { "sku": "SKU-2", "price": { "amount": -9, "currency": "EUR" } } ]
                }
                """;
            Object nestedInvalidOrder = mapper.readValue(nestedInvalidJson, orderDtoCls);
            ValidationIssues nestedIssues = new ValidationIssues().addViolations(validator.validate(nestedInvalidOrder));
            List<Map<String, Object>> nestedList = (List<Map<String, Object>>) nestedIssues.body().get("issues");
            assertTrue(label + ": expected [total, currency] invalid_type; saw: " + nestedList,
                nestedList.stream().anyMatch(i -> List.of("total", "currency").equals(i.get("path"))
                    && ValidationIssues.INVALID_TYPE.equals(i.get("code"))));
            assertTrue(label + ": expected [adjustments, 0, amount] too_small; saw: " + nestedList,
                nestedList.stream().anyMatch(i -> List.of("adjustments", 0, "amount").equals(i.get("path"))
                    && ValidationIssues.TOO_SMALL.equals(i.get("code"))));
            assertTrue(label + ": expected [breakdown, tax, currency] too_big; saw: " + nestedList,
                nestedList.stream().anyMatch(i -> List.of("breakdown", "tax", "currency").equals(i.get("path"))
                    && ValidationIssues.TOO_BIG.equals(i.get("code"))));
            assertTrue(label + ": expected [items, 0, price, amount] too_small; saw: " + nestedList,
                nestedList.stream().anyMatch(i -> List.of("items", 0, "price", "amount").equals(i.get("path"))
                    && ValidationIssues.TOO_SMALL.equals(i.get("code"))));

            // 4. PATCH validateValue + ValidationIssues.addAt preserves nested sub-path for @provided VO.
            Object badMoney = moneyCls.getConstructor(Long.class, String.class).newInstance(-10L, "USD");
            ValidationIssues patchIssues = new ValidationIssues()
                .addAt(validator.validateValue((Class<Object>) orderDtoCls, "total", badMoney), "total");
            List<Map<String, Object>> patchList = (List<Map<String, Object>>) patchIssues.body().get("issues");
            assertTrue(label + ": PATCH validateValue must report [total, amount] too_small; saw: " + patchList,
                patchList.stream().anyMatch(i -> List.of("total", "amount").equals(i.get("path"))
                    && ValidationIssues.TOO_SMALL.equals(i.get("code"))));

            // 5. Materialized LineItem validates its @provided Money field directly.
            Object badLineItem = mapper.readValue("{\"sku\":\"X\",\"price\":{\"amount\":-1,\"currency\":\"USD\"}}", lineItemCls);
            assertFalse(label + ": LineItem with negative price must fail", validator.validate(badLineItem).isEmpty());

            // 6. Materialized DiscountedMoney enforces inherited + own rules.
            Object validDiscount = mapper.readValue("{\"amount\":100,\"currency\":\"USD\",\"discountBps\":500}", discountedCls);
            assertTrue(label + ": valid DiscountedMoney must pass", validator.validate(validDiscount).isEmpty());
            Object badDiscount = mapper.readValue("{\"amount\":-1,\"currency\":\"USD\",\"discountBps\":20000}", discountedCls);
            assertEquals(label + ": invalid DiscountedMoney must have 2 violations", 2, validator.validate(badDiscount).size());

            // 7. SummarizeOrderParser (strict parse + lenient extract) and SummarizeOrderRenderHelper work with external Money.
            Method parseMethod = parserCls.getMethod("parse", String.class);
            Object parsed = parseMethod.invoke(null, "{\"amount\":500,\"currency\":\"USD\"}");
            assertTrue(label + ": parse must return external Money", moneyCls.isInstance(parsed));

            Method extractMethod = parserCls.getMethod("extractLenient", MetaDataLoader.class, String.class);
            Object extractedResult = extractMethod.invoke(null, loader, "{\"amount\": 750, \"currency\": \"EUR\"}");
            Object extractedMoney = extractedResult.getClass().getMethod("data").invoke(extractedResult);
            assertTrue(label + ": extractLenient must return external Money", moneyCls.isInstance(extractedMoney));

            Method renderMethod = renderCls.getMethod("render", moneyCls, com.metaobjects.render.Provider.class);
            String rendered = (String) renderMethod.invoke(null, parsed, new FilesystemProvider(Path.of(promptsDir)));
            assertEquals(label + ": render helper must render mustache against external Money", "Amount: 500 USD", rendered.trim());
        }
    }

    @Test
    public void providedValueObjectRefusesEverySharedBadValue() throws Exception {
        Path fixture = Path.of(System.getProperty("user.dir")).resolve("../../..").normalize()
            .resolve("fixtures/codegen-conformance/provided-value-object-rules");
        MetaDataLoader loader = SpringTestFixtures.loadFixture(tmp.newFolder().toPath(), "providedRules",
            Files.readString(fixture.resolve("input/meta.rules.json")));
        Path genDir = tmp.newFolder("provided-rules-gen").toPath();
        Map<String, String> args = Map.of(
            "outputDir", genDir.toString(),
            "providedEnumPackages", "acme::rules=com.example.ext.rules");
        new SpringValueObjectGenerator().setArgs(args).execute(loader);
        new SpringDtoGenerator().setArgs(args).execute(loader);
        Path external = genDir.resolve("com/example/ext/rules/Ticket.java");
        Files.createDirectories(external.getParent());
        Files.writeString(external, """
            package com.example.ext.rules;
            public record Ticket(String code, String status, Integer weight, java.util.List<Ticket> replies) {}
            """);
        Path classesDir = tmp.newFolder("provided-rules-classes").toPath();
        SpringTestFixtures.compileGenerated(genDir, classesDir);

        try (URLClassLoader cl = new URLClassLoader(new URL[] { classesDir.toUri().toURL() }, getClass().getClassLoader());
             ValidatorFactory vf = Validation.buildDefaultValidatorFactory()) {
            Validator validator = vf.getValidator();
            ObjectMapper mapper = new ObjectMapper();
            Class<?> deskCls = cl.loadClass("acme.rules.DeskDto");
            JsonNode cases = mapper.readTree(Files.readString(fixture.resolve("cases.json")));

            Object valid = mapper.treeToValue(mapper.createObjectNode().put("id", 1).set("ticket", cases.get("valid")), deskCls);
            assertTrue(validator.validate(valid).isEmpty());
            for (Iterator<String> names = cases.get("invalid").fieldNames(); names.hasNext(); ) {
                String name = names.next();
                Object bad = mapper.treeToValue(
                    mapper.createObjectNode().put("id", 1).set("ticket", cases.get("invalid").get(name)), deskCls);
                assertFalse(name, validator.validate(bad).isEmpty());
            }

            JsonNode badReply = cases.get("valid").deepCopy();
            ((com.fasterxml.jackson.databind.node.ObjectNode) badReply.get("replies").get(0)).put("weight", -1);
            Object nested = mapper.treeToValue(mapper.createObjectNode().put("id", 1).set("ticket", badReply), deskCls);
            assertEquals(List.of("ticket.replies[0].weight"),
                validator.validate(nested).stream().map(v -> v.getPropertyPath().toString()).toList());
        }
        Proof.proveCase("codegen-conformance/provided-value-object-rules");
    }

    @Test
    public void providedValueObjectChecksReadTheEscapedMemberNameAndFallBackToTheDeclaredOne() throws Exception {
        // `toString` is a no-arg method of Object, so generated records carry it as `toString_`
        // (JavaIdentifiers.escapeMember / SpringNaming.recordComponentName). A hand-written
        // class uses either the safe member or the declared raw name; the generated check must
        // read the safe name FIRST and still find the raw name second.
        MetaDataLoader loader = SpringTestFixtures.loadFixture(tmp.newFolder().toPath(), "escapedNotice", """
            { "metadata.root": { "package": "acme::rules", "children": [
              { "object.value": { "name": "Notice", "@provided": true, "children": [
                { "field.string": { "name": "toString", "@required": true, "@maxLength": 5 } }
              ]}},
              { "object.entity": { "name": "Alert", "children": [
                { "field.long": { "name": "id", "@required": true } },
                { "field.object": { "name": "notice", "@objectRef": "acme::rules::Notice", "@storage": "jsonb", "@required": true } },
                { "source.rdb": { "@table": "alerts" } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
              ]}}
            ]}}
            """);

        // Hand-written class under the SAFE name — the one generated records use.
        verifyEscapedNoticeReading(loader, "safe", """
            package com.example.ext.rules;
            public record Notice(String toString_) {}
            """,
            "{\"id\":1,\"notice\":{\"toString_\":\"ping\"}}",
            "{\"id\":1,\"notice\":{\"toString_\":null}}",
            "{\"id\":1,\"notice\":{\"toString_\":\"toolongvalue\"}}");

        // Hand-written class under the DECLARED raw name — the fallback must still read it.
        verifyEscapedNoticeReading(loader, "raw", """
            package com.example.ext.rules;
            public class Notice {
                public String toString;
                public Notice() {}
                public Notice(String toString) { this.toString = toString; }
                @Override public String toString() { return "x"; }
            }
            """,
            "{\"id\":1,\"notice\":{\"toString\":\"ping\"}}",
            "{\"id\":1,\"notice\":{\"toString\":null}}",
            "{\"id\":1,\"notice\":{\"toString\":\"toolongvalue\"}}");
    }

    private void verifyEscapedNoticeReading(MetaDataLoader loader, String label, String noticeSrc,
            String validJson, String nullJson, String tooLongJson) throws Exception {
        Path genDir = tmp.newFolder("escaped-notice-gen-" + label).toPath();
        Map<String, String> args = Map.of(
            "outputDir", genDir.toString(),
            "providedEnumPackages", "acme::rules=com.example.ext.rules");
        new SpringValueObjectGenerator().setArgs(args).execute(loader);
        new SpringDtoGenerator().setArgs(args).execute(loader);
        Path external = genDir.resolve("com/example/ext/rules/Notice.java");
        Files.createDirectories(external.getParent());
        Files.writeString(external, noticeSrc);
        Path classesDir = tmp.newFolder("escaped-notice-classes-" + label).toPath();
        SpringTestFixtures.compileGenerated(genDir, classesDir);

        try (URLClassLoader cl = new URLClassLoader(new URL[] { classesDir.toUri().toURL() }, getClass().getClassLoader());
             ValidatorFactory vf = Validation.buildDefaultValidatorFactory()) {
            Validator validator = vf.getValidator();
            ObjectMapper mapper = new ObjectMapper();
            Class<?> alertCls = cl.loadClass("acme.rules.AlertDto");

            Object valid = mapper.readValue(validJson, alertCls);
            Set<ConstraintViolation<Object>> validViolations = validator.validate(valid);
            assertTrue(label + ": valid AlertDto must pass; saw: " + validViolations, validViolations.isEmpty());

            List<String> nullPaths = validator.validate(mapper.readValue(nullJson, alertCls)).stream()
                .map(v -> v.getPropertyPath().toString()).toList();
            assertTrue(label + ": null toString must fail at notice.toString; saw: " + nullPaths,
                nullPaths.contains("notice.toString"));

            List<String> longPaths = validator.validate(mapper.readValue(tooLongJson, alertCls)).stream()
                .map(v -> v.getPropertyPath().toString()).toList();
            assertTrue(label + ": over-length toString must fail at notice.toString; saw: " + longPaths,
                longPaths.contains("notice.toString"));
        }
    }

    @Test
    public void providedResponseValueObjectWithInlineEnumCompilesAndKeepsTheMemberStrings() throws Exception {
        MetaDataLoader loader = SpringTestFixtures.loadFixture(tmp.newFolder().toPath(), "providedInlineEnum", """
            { "metadata.root": { "package": "acme::rules", "children": [
              { "object.value": { "name": "Ticket", "@provided": true, "children": [
                { "field.enum": { "name": "status", "@values": ["OPEN", "CLOSED"], "@required": true } },
                { "field.enum": { "name": "marks", "@values": ["RED", "BLUE"], "isArray": true } }
              ]}},
              { "template.prompt": { "name": "TriageTicket", "@payloadRef": "Ticket", "@responseRef": "Ticket",
                "@textRef": "triage", "@format": "text" } }
            ]}}
            """);
        Path genDir = tmp.newFolder("provided-inline-enum-gen").toPath();
        new SpringOutputParserGenerator().setArgs(Map.of(
            "outputDir", genDir.toString(),
            "providedEnumPackages", "acme::rules=com.example.ext.rules")).execute(loader);
        Path external = genDir.resolve("com/example/ext/rules/Ticket.java");
        Files.createDirectories(external.getParent());
        Files.writeString(external, """
            package com.example.ext.rules;
            public record Ticket(String status, java.util.List<String> marks) {}
            """);
        Path classesDir = tmp.newFolder("provided-inline-enum-classes").toPath();
        SpringTestFixtures.compileGenerated(genDir, classesDir);

        try (URLClassLoader cl = new URLClassLoader(new URL[] { classesDir.toUri().toURL() }, getClass().getClassLoader())) {
            Object result = cl.loadClass("acme.rules.prompts.TriageTicketParser")
                .getMethod("extractLenient", MetaDataLoader.class, String.class)
                .invoke(null, loader, "{\"status\":\"CLOSED\",\"marks\":[\"BLUE\"]}");
            Object ticket = result.getClass().getMethod("data").invoke(result);
            assertEquals("CLOSED", ticket.getClass().getMethod("status").invoke(ticket));
            assertEquals(List.of("BLUE"), ticket.getClass().getMethod("marks").invoke(ticket));
        }
    }
}
