package com.metaobjects.generator.spring;

import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;


import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * {@code field.map} — an open-keyed map ({@code Map<String, V>}) stored in a single
 * jsonb column (the map analog of {@code field.object}). The value type is a scalar
 * ({@code @valueType}) or a value object ({@code @objectRef}).
 *
 * <p>Cross-port parity: the C# {@code MapFieldCodegenTests}, the Kotlin
 * {@code KotlinTypeMapperTest} map arms, the TS {@code field-map.test.ts} and the
 * Python entity-model map branch. Before this suite the Spring port had NO
 * {@code MapField} arm at all, so any entity carrying a mapped field failed codegen
 * outright at {@code SpringTypeMapper}'s unsupported-type throw.</p>
 */
public class SpringMapFieldCodegenTest extends SharedRegistryTestBase {

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    private static final String MAP_FIXTURE = """
        {
          "metadata.root": { "package": "acme::crm", "children": [
            { "object.value": { "name": "Address", "children": [
                { "field.string": { "name": "street", "@required": true, "@maxLength": 120 } },
                { "field.string": { "name": "city", "@maxLength": 80 } }
            ] } },
            { "object.entity": { "name": "Customer", "children": [
                { "source.rdb":   { "@table": "customers" } },
                { "field.long":   { "name": "id" } },
                { "field.string": { "name": "name", "@required": true } },
                { "field.map":    { "name": "labels", "@valueType": "string" } },
                { "field.map":    { "name": "scores", "@valueType": "int" } },
                { "field.map":    { "name": "addresses", "@objectRef": "Address" } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
            ] } }
          ] }
        }
        """;

    /**
     * #362: a TPH (discriminator-rooted) entity whose subtype carries a {@code field.map
     * @objectRef}. Before the fix this shape generated a controller that accepted and wrote
     * invalid nested value objects on both per-subtype write paths — the map reaches the TPH
     * settable set (scalarFields skips only ObjectField), and the per-field
     * {@code validateValue} the TPH paths use does not cascade {@code @Valid} into a nested
     * bean. It was newly reachable: before the MapField arm existed, this model failed Spring
     * codegen outright at the unsupported-type throw.
     *
     * <p>The scalar-valued map is here as the control — it has no nested bean, so it must get
     * no loop on either path, and a test that passes because EVERY map got a loop would be
     * indistinguishable from one that passes correctly.</p>
     */
    private static final String TPH_MAP_FIXTURE = """
        {
          "metadata.root": { "package": "acme::auth", "children": [
            { "object.value": { "name": "Address", "children": [
                { "field.string": { "name": "street", "@required": true, "@maxLength": 120 } }
            ] } },
            { "object.entity": { "name": "Auth", "@discriminator": "type", "children": [
                { "source.rdb":   { "@table": "auths" } },
                { "field.long":   { "name": "id" } },
                { "field.enum":   { "name": "type", "@values": ["Bridge"] } },
                { "field.string": { "name": "reference", "@required": true, "@maxLength": 80 } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
            ] } },
            { "object.entity": { "name": "BridgeAuth", "extends": "Auth", "@discriminatorValue": "Bridge", "children": [
                { "field.map": { "name": "addresses", "@objectRef": "Address" } },
                { "field.map": { "name": "labels", "@valueType": "string" } }
            ] } }
          ] }
        }
        """;

    /** Run {@link SpringDtoGenerator} + {@link SpringValueObjectGenerator} over the fixture. */
    private Path generate(String label) throws Exception {
        Path gen = tmp.newFolder("gen-" + label).toPath();
        Path ws = tmp.newFolder("ws-" + label).toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(ws, "map-" + label, MAP_FIXTURE);

        Map<String, String> args = new HashMap<>();
        args.put("outputDir", gen.toString());

        SpringDtoGenerator dtoGen = new SpringDtoGenerator();
        dtoGen.setArgs(args);
        dtoGen.execute(loader);

        SpringValueObjectGenerator voGen = new SpringValueObjectGenerator();
        voGen.setArgs(args);
        voGen.execute(loader);

        return gen;
    }

    /**
     * Run EVERY entity-facing Spring generator over the fixture. The unsupported-type throw
     * lived in the shared type mapper, so a map could break ANY generator that types a field
     * -- fixing the DTO path alone would leave the repository / controller / allowlist /
     * names surfaces failing on the same model. This drives all of them.
     */
    private Path generateAll(String label) throws Exception {
        Path gen = tmp.newFolder("all-" + label).toPath();
        Path ws = tmp.newFolder("allws-" + label).toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(ws, "mapall-" + label, MAP_FIXTURE);

        Map<String, String> args = new HashMap<>();
        args.put("outputDir", gen.toString());

        for (com.metaobjects.generator.direct.MultiFileDirectGeneratorBase<?> g : List.of(
                new SpringDtoGenerator(),
                new SpringValueObjectGenerator(),
                new SpringNamesGenerator(),
                new SpringRepositoryGenerator(),
                new SpringControllerGenerator(),
                new SpringFilterAllowlistGenerator())) {
            g.setArgs(args);
            g.execute(loader);
        }
        return gen;
    }

    @Test
    public void everyEntityFacingGeneratorHandlesAMapCarryingEntity() throws Exception {
        // Regression gate for the SHAPE of the original defect: the throw was in the shared
        // SpringTypeMapper, so every generator that types a field inherited it. If any of
        // these still refuses a field.map this call raises IllegalArgumentException.
        Path gen = generateAll("smoke");

        assertTrue("expected the DTO", Files.exists(gen.resolve("acme/crm/CustomerDto.java")));
        assertTrue("expected the repository", Files.exists(gen.resolve("acme/crm/CustomerRepository.java")));
        assertTrue("expected the controller", Files.exists(gen.resolve("acme/crm/CustomerController.java")));

        // The filter allowlist must not offer the map as a filterable column: no port can
        // lower a filter operator over an open-keyed jsonb map, so silently admitting one
        // would generate a query surface that fails at the engine.
        Path allowlist = gen.resolve("acme/crm/CustomerFilterAllowlist.java");
        // Asserted UNCONDITIONALLY: guarding this on Files.exists would let the whole check
        // evaporate the day the allowlist stops being emitted, gating nothing.
        assertTrue("expected the filter allowlist at " + allowlist, Files.exists(allowlist));
        String src = Files.readString(allowlist);
        String fieldsLine = src.lines().filter(l -> l.contains("FIELDS = Set.of")).findFirst().orElse("");
        assertFalse("a field.map must not be filterable; saw:\n" + src,
                fieldsLine.contains("\"labels\"") || src.contains(".filter(\"labels\""));
        assertFalse("a field.map must not be filterable; saw:\n" + src,
                fieldsLine.contains("\"addresses\"") || src.contains(".filter(\"addresses\""));
    }

    // === review round: surfaces a map newly REACHES, now that codegen no longer throws ===

    @Test
    public void aMapIsNotOfferedAsASortableColumn() throws Exception {
        // ORDER BY over a jsonb column sorts by Postgres' jsonb collation — meaningless as an
        // ordering, and a 400 on the ports that reject it, so the api-contract would diverge.
        // Before the fix every field.map name landed in SORT_ALLOWLIST simply because the loop
        // skipped only ObjectField, so `GET /customers?sort=labels:asc` passed the allowlist.
        Path gen = generateAll("sort");
        String controller = Files.readString(gen.resolve("acme/crm/CustomerController.java"));

        int start = controller.indexOf("LIST_RULES =");
        assertTrue("expected a LIST_RULES in the controller", start >= 0);
        String allowlist = controller.substring(start, controller.indexOf(';', start));
        assertFalse("a scalar-valued map must not be sortable; saw:\n" + allowlist,
                allowlist.contains("\"labels\""));
        assertFalse("an int-valued map must not be sortable; saw:\n" + allowlist,
                allowlist.contains("\"scores\""));
        assertFalse("a value-object map must not be sortable; saw:\n" + allowlist,
                allowlist.contains("\"addresses\""));
        // ...while an ordinary scalar still is — otherwise this test would pass on an
        // allowlist that had simply gone empty.
        assertTrue("a plain field.string must stay sortable; saw:\n" + allowlist,
                allowlist.contains("\"name\""));
    }

    @Test
    public void patchValidatesTheValuesOfAValueObjectMap() throws Exception {
        // POST cascades into a map's value objects through @Valid on the DTO component, but
        // PATCH validates field-by-field with validateValue, which does NOT cascade. Without
        // an explicit guard the two write paths disagree for maps where they agree for
        // field.object, and a PATCH could persist a nested VO that POST rejects.
        Path gen = generateAll("patch");
        String controller = Files.readString(gen.resolve("acme/crm/CustomerController.java"));

        // __el, not a map-specific name: the array-of-VO and map-of-VO branches share one
        // emitter, which is what keeps the 400 envelope in a single place.
        assertTrue("expected PATCH to validate the map's values from the presence-guarded __assigned entry; saw:\n" + controller,
                controller.contains("__assigned.get(\"addresses\") instanceof Map<?, ?> __m"));
        // A scalar-valued map has no nested bean, so it must NOT get a validation loop.
        assertFalse("a scalar-valued map needs no nested validation; saw:\n" + controller,
                controller.contains("__assigned.get(\"labels\")"));
    }

    @Test
    public void aValueObjectNestingAMapOfValueObjectsIsAnnotatedValid() throws Exception {
        // The entity DTO gets @Valid on a map of value objects; a VALUE OBJECT nesting the same
        // shape must too, or the nested constraints go unenforced exactly one level down. This
        // asserts the annotation is EMITTED on the right component, not that it cascades —
        // validAnnotationActuallyCascadesIntoMapValues() is the test that proves the cascade.
        final String nested = """
            {
              "metadata.root": { "package": "acme::crm", "children": [
                { "object.value": { "name": "Badge", "children": [
                    { "field.string": { "name": "code", "@required": true } }
                ] } },
                { "object.value": { "name": "Profile", "children": [
                    { "field.string": { "name": "handle" } },
                    { "field.map":    { "name": "badges", "@objectRef": "Badge" } }
                ] } },
                { "object.entity": { "name": "Member", "children": [
                    { "source.rdb":   { "@table": "members" } },
                    { "field.long":   { "name": "id" } },
                    { "field.object": { "name": "profile", "@objectRef": "Profile", "@storage": "jsonb" } },
                    { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
                ] } }
              ] }
            }
            """;
        Path gen = tmp.newFolder("gen-vonested").toPath();
        Path ws = tmp.newFolder("ws-vonested").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(ws, "vonested", nested);
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", gen.toString());
        SpringValueObjectGenerator voGen = new SpringValueObjectGenerator();
        voGen.setArgs(args);
        voGen.execute(loader);

        String profile = Files.readString(gen.resolve("acme/crm/Profile.java"));
        assertTrue("expected @Valid on the VO's map-of-VO component; saw:\n" + profile,
                profile.contains("@Valid java.util.Map<String, acme.crm.Badge> badges"));
        // ...and the transitively-reached value object is actually emitted.
        assertTrue("expected the map-referenced Badge record",
                Files.exists(gen.resolve("acme/crm/Badge.java")));
    }

    /** A nested bean for {@link #validAnnotationActuallyCascadesIntoMapValues()}. */
    public record CascadeNested(@jakarta.validation.constraints.NotNull String street) {}

    /** A holder whose map component carries the same {@code @Valid} the generator emits. */
    public record CascadeHolder(
        @jakarta.validation.Valid java.util.Map<String, CascadeNested> addresses) {}

    @Test
    public void validAnnotationActuallyCascadesIntoMapValues() {
        // The generator emits `@Valid` on a value-object map component on the strength of one
        // claim: that Bean Validation descends into a MAP's VALUES. Asserting that the
        // annotation appears in the emitted source does NOT test that claim — it tests that a
        // string is present. If the cascade did not happen, every one of those assertions would
        // still pass while nested constraints went unenforced on POST.
        //
        // So run a real validator (Hibernate Validator is on this module's test classpath) over
        // the exact shape the generator emits: @Valid on a Map<String, Bean> whose value type
        // carries @NotNull. A violation for the nested member is the proof.
        try (jakarta.validation.ValidatorFactory factory =
                 jakarta.validation.Validation.buildDefaultValidatorFactory()) {
            jakarta.validation.Validator validator = factory.getValidator();

            java.util.Map<String, CascadeNested> bad = new java.util.HashMap<>();
            bad.put("home", new CascadeNested(null));   // violates @NotNull one level down
            java.util.Set<jakarta.validation.ConstraintViolation<CascadeHolder>> violations =
                validator.validate(new CascadeHolder(bad));

            assertTrue("@Valid on a Map component must cascade into its VALUES; got no violation"
                    + " for a nested @NotNull breach — the generator's cascade assumption is wrong",
                !violations.isEmpty());
            // ...and it is the NESTED member that is reported, not the map itself.
            String path = violations.iterator().next().getPropertyPath().toString();
            assertTrue("expected the violation path to name the nested member; saw: " + path,
                    path.contains("street"));

            // A well-formed value produces no violation, so the assertion above is not passing
            // for some unrelated reason.
            java.util.Map<String, CascadeNested> good = new java.util.HashMap<>();
            good.put("home", new CascadeNested("1 Main St"));
            assertTrue("a valid nested value must produce no violation",
                    validator.validate(new CascadeHolder(good)).isEmpty());
        }
    }

    @Test
    public void aPayloadMapNamesTheValueObjectsOwnRecord() throws Exception {
        // ADR-0056: a template's payload IS the value object's own record, and a map of value
        // objects names that value object's record too. Both records are emitted by the
        // value-object generator — every value object gets one, so nothing is left unemitted.
        final String fixture = """
            {
              "metadata.root": { "package": "acme::ai", "children": [
                { "object.value": { "name": "Trait", "children": [
                    { "field.string": { "name": "label", "@required": true } }
                ] } },
                { "object.value": { "name": "NpcResponse", "children": [
                    { "field.string": { "name": "name" } },
                    { "field.map":    { "name": "traits", "@objectRef": "Trait" } },
                    { "field.map":    { "name": "scores", "@valueType": "int" } }
                ] } },
                { "template.output": {
                    "name": "NpcOut",
                    "@payloadRef": "NpcResponse",
                    "@textRef": "npc/output",
                    "@format": "json"
                } }
              ] }
            }
            """;
        Path gen = tmp.newFolder("gen-payloadmap").toPath();
        Path ws = tmp.newFolder("ws-payloadmap").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(ws, "payloadmap", fixture);
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", gen.toString());
        SpringValueObjectGenerator gen2 = new SpringValueObjectGenerator();
        gen2.setArgs(args);
        gen2.execute(loader);

        String payload = Files.readString(gen.resolve("acme/ai/NpcResponse.java"));
        // The map's VALUE is the value object's own record, fully qualified...
        assertTrue("expected a Map<String, acme.ai.Trait> component; saw:\n" + payload,
                payload.contains("java.util.Map<String, acme.ai.Trait> traits"));
        // ...and that record is actually emitted, once, in the value object's package.
        assertTrue("expected the Trait record to be emitted",
                Files.exists(gen.resolve("acme/ai/Trait.java")));
        // Nothing value-shaped lands in a template's prompts package any more.
        assertFalse("no template-tier copy of the payload",
                Files.exists(gen.resolve("acme/ai/prompts")));
        // A scalar-valued map still types straight through the mapper.
        assertTrue("expected a Map<String, Integer> for the scalar map; saw:\n" + payload,
                payload.contains("java.util.Map<String, Integer> scores"));
    }

    @Test
    public void scalarValuedMapBecomesAMapRecordComponent() throws Exception {
        Path gen = generate("scalar");
        String dto = Files.readString(gen.resolve("acme/crm/CustomerDto.java"));

        // @valueType:string -> Map<String, String>; @valueType:int -> Map<String, Integer>
        // (the WRAPPED Integer — Map<String, int> is not expressible in Java, and the
        // wrapper is what the rest of the DTO surface uses for missing-field nullability).
        assertTrue("expected a Map<String, String> component for @valueType:string; saw:\n" + dto,
                dto.contains("java.util.Map<String, String> labels"));
        assertTrue("expected a Map<String, Integer> component for @valueType:int; saw:\n" + dto,
                dto.contains("java.util.Map<String, Integer> scores"));
    }

    @Test
    public void objectValuedMapBecomesAMapOfTheValueObjectRecord() throws Exception {
        Path gen = generate("objectref");
        String dto = Files.readString(gen.resolve("acme/crm/CustomerDto.java"));

        // @objectRef:Address -> Map<String, Address>, resolved exactly as the field.object
        // arm resolves its @objectRef (SpringNaming.splitFqn over the RESOLVED MetaObject).
        assertTrue("expected a Map<String, Address> component for @objectRef; saw:\n" + dto,
                dto.contains("java.util.Map<String, acme.crm.Address> addresses"));

        // The referenced value object must actually be EMITTED. The reachability walk used
        // to look only at field.object, so a map-only VO reference produced a DTO naming a
        // record that was never generated — a guaranteed compile failure downstream.
        Path vo = gen.resolve("acme/crm/Address.java");
        assertTrue("expected the map-referenced value object at " + vo, Files.exists(vo));
        assertTrue("expected an Address record declaration; saw:\n" + Files.readString(vo),
                Files.readString(vo).contains("record Address"));
    }

    @Test
    public void objectValuedMapComponentIsAnnotatedValid() throws Exception {
        Path gen = generate("valid");
        String dto = Files.readString(gen.resolve("acme/crm/CustomerDto.java"));

        // Parity with the TS zod emit, which types an @objectRef map as
        // z.record(z.string(), <VO>InsertSchema) — i.e. the map VALUES are validated.
        // This asserts the generator EMITS @Valid on the value-object map component, so the
        // nested VO's own constraints (Address.street @NotNull/@Size) are wired for enforcement
        // on POST — validAnnotationActuallyCascadesIntoMapValues() is the test that proves Bean
        // Validation actually cascades through that annotation.
        assertTrue("expected @Valid on the value-object map component; saw:\n" + dto,
                dto.contains("@Valid java.util.Map<String, acme.crm.Address> addresses"));
        // A SCALAR-valued map has no nested bean to cascade into — it must NOT get @Valid.
        assertFalse("a scalar-valued map must not be annotated @Valid; saw:\n" + dto,
                dto.contains("@Valid java.util.Map<String, String> labels"));
    }

    @Test
    public void generatedMapCarryingSourcesCompile() throws Exception {
        // The strongest proof: the emitted DTO + value-object records compile together. This is
        // what catches a Map<String, int> (illegal type argument) or a DTO naming a value object
        // the reachability walk never emitted.
        SpringTestFixtures.compileGenerated(generate("compile"), tmp.newFolder("classes-map").toPath());
    }

    @Test
    public void tphWritePathsValidateTheValuesOfAValueObjectMap() throws Exception {
        // #362. The TPH per-subtype create and PATCH both validate field-by-field with
        // validator.validateValue, which applies the property's OWN constraints and stops —
        // it does not cascade @Valid into a nested bean. A field.map @objectRef is in that
        // settable set, so its VALUES (the beans) were written unvalidated on both paths,
        // while the vanilla paths cascade. This asserts the two surfaces agree.
        Path gen = tmp.newFolder("gen-tphmap").toPath();
        Path ws = tmp.newFolder("ws-tphmap").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(ws, "tphmap", TPH_MAP_FIXTURE);

        Map<String, String> args = new HashMap<>();
        args.put("outputDir", gen.toString());
        for (com.metaobjects.generator.direct.MultiFileDirectGeneratorBase<?> g : List.of(
                new SpringDtoGenerator(),
                new SpringValueObjectGenerator(),
                new SpringNamesGenerator(),
                new SpringRepositoryGenerator(),
                new SpringControllerGenerator(),
                new SpringFilterAllowlistGenerator())) {
            g.setArgs(args);
            g.execute(loader);
        }

        String controller = Files.readString(gen.resolve("acme/auth/AuthController.java"));

        // CREATE binds the union <Base>Dto — plain accessors, so the guard is a null check.
        assertTrue("expected the TPH create to iterate the map's entrySet; saw:\n" + controller,
                controller.contains("for (var __en : dto.addresses().entrySet())"));
        // PATCH binds the <Sub>Patch tristate, so it reuses the shared presence-guarded loop.
        assertTrue("expected the TPH PATCH to validate the map's values from the presence-guarded __assigned entry; saw:\n" + controller,
                controller.contains("__assigned.get(\"addresses\") instanceof Map<?, ?> __m"));

        // The control: a scalar-valued map has no nested bean and must get NO loop on either
        // path. Without this, a change that emitted a loop for every map would pass above.
        assertFalse("a scalar-valued map needs no nested validation on create; saw:\n" + controller,
                controller.contains("dto.labels().entrySet()"));
        assertFalse("a scalar-valued map needs no nested validation on patch; saw:\n" + controller,
                controller.contains("__assigned.get(\"labels\")"));
    }
}
