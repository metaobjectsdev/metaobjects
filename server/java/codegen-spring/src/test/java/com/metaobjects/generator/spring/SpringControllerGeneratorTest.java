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
import java.util.regex.Pattern;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * Tests for {@link SpringControllerGenerator}. Covers the cross-port API
 * contract: URL grammar, 5 verbs, {@code withCount=1} envelope, per-entity
 * sort allowlist, and the view-kind skip rule. String-search assertions
 * match the style of {@code KotlinSpringControllerGeneratorTest}.
 */
public class SpringControllerGeneratorTest extends SharedRegistryTestBase {

    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    private static final String AUTHOR_FIXTURE = """
        {
          "metadata.root": { "package": "acme::blog", "children": [
            { "object.entity": { "name": "Author", "children": [
                { "field.long":      { "name": "id" } },
                { "field.string":    { "name": "name", "@maxLength": 100, "@required": true } },
                { "field.string":    { "name": "bio" } },
                { "field.timestamp": { "name": "createdAt" } },
                { "source.rdb":      { "@table": "authors" } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "increment" } }
            ] } }
          ] }
        }
        """;

    private static final String VIEW_FIXTURE = """
        {
          "metadata.root": { "package": "acme::report", "children": [
            { "object.projection": { "name": "SalesReport", "children": [
                { "field.long":   { "name": "id" } },
                { "field.string": { "name": "regionName", "@maxLength": 100 } },
                { "field.long":   { "name": "totalCents" } },
                { "source.rdb":   { "@table": "v_sales_report", "@kind": "view" } }
            ] } }
          ] }
        }
        """;

    @Test
    public void emitsRestControllerWithAllFiveVerbs() throws Exception {
        Path outDir = tempFolder.newFolder("ctrl-five").toPath();
        Path workspace = tempFolder.newFolder("ctrl-five-fx").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "author-five", AUTHOR_FIXTURE);

        SpringControllerGenerator gen = new SpringControllerGenerator();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        gen.execute(loader);

        Path controller = outDir.resolve("acme/blog/AuthorController.java");
        assertTrue("expected " + controller, Files.exists(controller));
        String src = Files.readString(controller);

        // @RestController + @RequestMapping at the class level.
        assertTrue("expected @RestController; saw:\n" + src, src.contains("@RestController"));
        // Bare @GetMapping (list) — verb without a path.
        assertTrue("expected bare @GetMapping list handler; saw:\n" + src,
            Pattern.compile("@GetMapping\\s*\\n\\s*public ResponseEntity<\\?> list").matcher(src).find());
        // @GetMapping("/{id}") — get by id.
        assertTrue("expected @GetMapping(\"/{id}\"); saw:\n" + src,
            src.contains("@GetMapping(\"/{id}\")"));
        // @PostMapping — create. FR-036: no @Valid (its default 400 body is not the cross-port
        // envelope); the handler binds the raw DTO and validates it explicitly with the injected
        // Validator, returning {"error":"validation"} on any field-constraint violation.
        assertTrue("expected @PostMapping create handler; saw:\n" + src,
            Pattern.compile("@PostMapping\\s*\\n\\s*public ResponseEntity<\\?> create\\(@RequestBody JsonNode body\\)").matcher(src).find());
        assertTrue("expected explicit validator.validate(dto) on create (FR-036); saw:\n" + src,
            src.contains("validator.validate(dto)"));
        // PATCH AND PUT share the update handler (per API contract) — expressed as a single
        // @RequestMapping with method={PATCH, PUT}. Stacking @PatchMapping + @PutMapping on
        // one method only registers one verb in Spring MVC (the other 405s).
        assertTrue("expected @RequestMapping(value = \"/{id}\", method = { RequestMethod.PATCH, RequestMethod.PUT }); saw:\n" + src,
            src.contains("@RequestMapping(value = \"/{id}\", method = { RequestMethod.PATCH, RequestMethod.PUT })"));
        // @DeleteMapping("/{id}") — delete.
        assertTrue("expected @DeleteMapping(\"/{id}\"); saw:\n" + src,
            src.contains("@DeleteMapping(\"/{id}\")"));
    }

    @Test
    public void pathHonorsApiPrefixAndEntityPlural() throws Exception {
        Path outDir = tempFolder.newFolder("ctrl-path").toPath();
        Path workspace = tempFolder.newFolder("ctrl-path-fx").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "author-path", AUTHOR_FIXTURE);

        SpringControllerGenerator gen = new SpringControllerGenerator();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        gen.execute(loader);

        String src = Files.readString(outDir.resolve("acme/blog/AuthorController.java"));
        // /api/<entity-plural-lowercase> per the cross-port contract; Author → authors.
        assertTrue("expected @RequestMapping(\"/api/authors\"); saw:\n" + src,
            src.contains("@RequestMapping(\"/api/authors\")"));
    }

    @Test
    public void pathHonorsADeclaredCollectionNameAndTheConfiguredPluralizer() throws Exception {
        // Shared contract: fixtures/naming-conformance/collection-segments.json.
        String declared = AUTHOR_FIXTURE.replace("\"name\": \"Author\",", "\"name\": \"Author\", \"@collectionName\": \"People\",");
        assertEquals("/api/people", controllerRouteFor(declared, null));
        // No @collectionName, naming.collections: none -> the name as it is (snake_cased).
        assertEquals("/api/author", controllerRouteFor(AUTHOR_FIXTURE, "none"));
        // A declared name beats the configured pluralizer.
        assertEquals("/api/people", controllerRouteFor(declared, "none"));
    }

    private String controllerRouteFor(String fixture, String pluralizer) throws Exception {
        Path outDir = tempFolder.newFolder().toPath();
        Path workspace = tempFolder.newFolder().toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "author-collection", fixture);
        if (pluralizer != null) {
            loader.getRoot().setPhysicalNaming(
                com.metaobjects.database.PhysicalNaming.of("snake_case", "snake_case", pluralizer));
        }
        SpringControllerGenerator gen = new SpringControllerGenerator();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        gen.execute(loader);
        String src = Files.readString(outDir.resolve("acme/blog/AuthorController.java"));
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("@RequestMapping\\(\"([^\"]*)\"\\)").matcher(src);
        assertTrue(src, m.find());
        return m.group(1);
    }

    @Test
    public void withCountReturnsEnvelopeAndBareRowsBothEmitted() throws Exception {
        Path outDir = tempFolder.newFolder("ctrl-wc").toPath();
        Path workspace = tempFolder.newFolder("ctrl-wc-fx").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "author-wc", AUTHOR_FIXTURE);

        SpringControllerGenerator gen = new SpringControllerGenerator();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        gen.execute(loader);

        String src = Files.readString(outDir.resolve("acme/blog/AuthorController.java"));
        // Both the additive envelope path AND the bare-rows path must be emitted.
        assertTrue("expected additive envelope on withCount=1; saw:\n" + src,
            src.contains("ListMarker.pageBody(rows, total,"));
        // Bare rows path: `ResponseEntity.ok(rows)` (no envelope).
        assertTrue("expected bare-rows OK response on default list; saw:\n" + src,
            src.contains("return ResponseEntity.ok(rows);"));
        // The withCount parameter itself is declared on the list handler.
        assertTrue("expected withCount @RequestParam; saw:\n" + src,
            src.contains("name = \"withCount\""));
    }

    @Test
    public void sortAllowlistEmittedPerEntity() throws Exception {
        Path outDir = tempFolder.newFolder("ctrl-sort").toPath();
        Path workspace = tempFolder.newFolder("ctrl-sort-fx").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "author-sort", AUTHOR_FIXTURE);

        SpringControllerGenerator gen = new SpringControllerGenerator();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        gen.execute(loader);

        String src = Files.readString(outDir.resolve("acme/blog/AuthorController.java"));
        // Static private allowlist as Set.of(...) — keeps the allowlist a compile-time
        // constant so an unknown sort field can never reach the repository.
        assertTrue("expected private static LIST_RULES; saw:\n" + src,
            src.contains("private static final ListQueryRules LIST_RULES = AuthorFilterAllowlist.RULES.withSorts("));
        // All four scalar fields in the Author fixture appear in the sort allowlist.
        assertTrue("expected all four scalar fields in the sort allowlist; saw:\n" + src,
            src.contains("\"id\"") && src.contains("\"name\"")
                && src.contains("\"bio\"") && src.contains("\"createdAt\""));
        assertTrue("expected ListQueryParser error body returned on 400; saw:\n" + src,
            src.contains("parsed.error()"));
    }

    @Test
    public void listHandlerWiresFilterParserAndPredicates() throws Exception {
        // FR-009: the generated list() must take HttpServletRequest (for the raw
        // query string), call FilterParser.parse against the per-entity allowlist,
        // 400 on parse error, and pass the List<FilterPredicate> down to the
        // repository (both list + count paths).
        Path outDir = tempFolder.newFolder("ctrl-filter").toPath();
        Path workspace = tempFolder.newFolder("ctrl-filter-fx").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "author-filter", AUTHOR_FIXTURE);

        SpringControllerGenerator gen = new SpringControllerGenerator();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        gen.execute(loader);

        String src = Files.readString(outDir.resolve("acme/blog/AuthorController.java"));

        // HttpServletRequest is the load-bearing arg: Spring's @RequestParam
        // collapses repeated keys so we MUST go through the raw query string.
        assertTrue("expected HttpServletRequest arg on list(); saw:\n" + src,
            src.contains("HttpServletRequest request"));
        // FilterParser must be called with the entity's allowlist.
        assertTrue("expected ListQueryParser.parse(...) call against LIST_RULES; saw:\n" + src,
            src.contains("ListQueryParser.parse(")
                && src.contains("AuthorFilterAllowlist.RULES"));
        assertTrue("expected parsed.error() returned on 400; saw:\n" + src,
            src.contains("return ResponseEntity.badRequest().body(parsed.error());"));
        assertTrue("expected ListQuery passed into repository.list; saw:\n" + src,
            src.contains("repository.list(query.page("));
        assertTrue("expected ListQuery passed into repository.count; saw:\n" + src,
            src.contains("repository.count(query.withoutAfter())"));
    }

    @Test
    public void filterAllowlistEmittedAlongsideController() throws Exception {
        // The codegen contract: when SpringFilterAllowlistGenerator runs against
        // the same entity, it emits <Entity>FilterAllowlist.java with FIELDS +
        // OPS_BY_FIELD constants the controller can refer to.
        Path outDir = tempFolder.newFolder("ctrl-allowlist").toPath();
        Path workspace = tempFolder.newFolder("ctrl-allowlist-fx").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "author-allowlist", AUTHOR_FIXTURE);

        SpringFilterAllowlistGenerator gen = new SpringFilterAllowlistGenerator();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        gen.execute(loader);

        Path allowlist = outDir.resolve("acme/blog/AuthorFilterAllowlist.java");
        assertTrue("expected " + allowlist + " emitted alongside the controller",
            Files.exists(allowlist));
        String src = Files.readString(allowlist);
        // Author has no @filterable fields in the controller-test fixture (we share
        // the same fixture across tests), so the allowlist is empty — but the
        // file MUST still be present for the controller to reference.
        assertTrue("expected FIELDS Set in allowlist file; saw:\n" + src,
            src.contains("public static final Set<String> FIELDS"));
        assertTrue("expected OPS_BY_FIELD Map in allowlist file; saw:\n" + src,
            src.contains("public static final Map<String, Set<String>> OPS_BY_FIELD"));
    }

    /**
     * F22: INVERTED. A view-kind projection used to produce NO controller — so a
     * projection had no REST surface in Java at all, while TypeScript and C# served one.
     * It now produces a READ-ONLY controller: reads served, every write verb answering
     * {@code 405 {"error": "method_not_allowed"}}.
     *
     * <p>{@code SalesReport} is KEYLESS (no {@code identity.primary}), so it is also the
     * arm that pins the no-item-route shape: no {@code /{id}} read, and therefore no
     * {@code /{id}} refusal either — refusing one would advertise an address the port
     * never serves.</p>
     */
    @Test
    public void viewKindProjectionsGetAReadOnlyController() throws Exception {
        Path outDir = tempFolder.newFolder("ctrl-view").toPath();
        Path workspace = tempFolder.newFolder("ctrl-view-fx").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "view-skip", VIEW_FIXTURE);

        SpringControllerGenerator gen = new SpringControllerGenerator();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        gen.execute(loader);

        Path controller = outDir.resolve("acme/report/SalesReportController.java");
        assertTrue("a view-kind projection must produce a read-only controller; saw "
                + controller + " absent", Files.exists(controller));
        String src = Files.readString(controller);
        assertTrue("reads are served", src.contains("public ResponseEntity<?> list("));
        assertTrue("the collection write is refused with the cross-port envelope",
            src.contains("Map.of(\"error\", \"method_not_allowed\""));
        assertFalse("keyless — no item read", src.contains("@GetMapping(\"/{id}\")"));
        assertFalse("keyless — no item refusal", src.contains("RequestMethod.PATCH"));
    }

    /**
     * The shape every real adopter has and no other fixture in this file had: a primary key
     * that is {@code @required} AND server-generated. {@code AUTHOR_FIXTURE}'s {@code id}
     * carries no {@code @required}, so the DTO never put {@code @NotNull} on it and the create
     * handler's over-broad validation could not be observed — which is exactly why FINDINGS F25
     * shipped and why this fixture exists rather than a tweak to that one.
     */
    private static final String REQUIRED_PK_FIXTURE = """
        {
          "metadata.root": { "package": "acme::ship", "children": [
            { "object.entity": { "name": "Parcel", "children": [
                { "field.uuid":      { "name": "id", "@required": true } },
                { "field.string":    { "name": "code", "@maxLength": 24, "@required": true } },
                { "field.timestamp": { "name": "createdAt", "@required": true } },
                { "source.rdb":      { "@table": "parcel" } },
                { "identity.primary": { "name": "pk", "@fields": ["id"], "@generation": "uuid" } }
            ] } }
          ] }
        }
        """;

    /**
     * A POST must not be rejected for omitting a column the SERVER owns.
     *
     * <p>The DTO is both the request and the response body, so a {@code @required} primary key
     * earns {@code @NotNull} — a true statement about the response, and a false one about the
     * request, because {@code @generation: uuid} means the caller must NOT invent the key.
     * Validating the whole DTO therefore turned every create into a 400, and the only workaround
     * was a client-supplied primary key, which defeats the declared strategy (FINDINGS F25).</p>
     *
     * <p>The TPH create path already applied this rule via
     * {@code SpringGeneratorSupport.settableFields}; this pins the vanilla path to the same answer.</p>
     */
    @Test
    public void createDoesNotValidateServerOwnedColumnsOutOfTheBody() throws Exception {
        Path outDir = tempFolder.newFolder("ctrl-pk").toPath();
        Path workspace = tempFolder.newFolder("ctrl-pk-fx").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "parcel-pk", REQUIRED_PK_FIXTURE);

        SpringControllerGenerator gen = new SpringControllerGenerator();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        gen.execute(loader);

        String src = Files.readString(outDir.resolve("acme/ship/ParcelController.java"));

        assertTrue("the server-owned set must name the generated primary key; saw:\n" + src,
            src.contains("SERVER_OWNED_ON_CREATE = Set.of(\"id\")"));

        // The create handler must FILTER violations, not simply reject any.
        assertTrue("create must ignore violations on server-owned components; saw:\n" + src,
            src.contains(".addViolationsExcept(validator.validate(dto), SERVER_OWNED_ON_CREATE)"));
        assertFalse("create must no longer reject on ANY violation; saw:\n" + src,
            src.contains("if (!validator.validate(dto).isEmpty())"));

        // And it must still VALIDATE — the cascade into nested beans is why validate(dto) is
        // kept rather than narrowed to per-property validateValue.
        assertTrue("create must still run the validator; saw:\n" + src,
            src.contains("validator.validate(dto)"));
    }

    /**
     * The rule keys on being the PRIMARY KEY, not on being {@code @required}.
     *
     * <p>{@code AUTHOR_FIXTURE}'s {@code id} carries no {@code @required}, so the DTO puts no
     * {@code @NotNull} on it and the filter has nothing to ignore — but the component is still
     * server-owned ({@code @generation: increment}), so the set names it anyway. Pinning this
     * keeps the two cases from drifting into two rules: a key the database generates is not
     * caller-supplied whether or not the model also calls it required.</p>
     */
    @Test
    public void serverOwnedKeysOnThePrimaryKeyNotOnRequired() throws Exception {
        Path outDir = tempFolder.newFolder("ctrl-nopk").toPath();
        Path workspace = tempFolder.newFolder("ctrl-nopk-fx").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "author-nopk", AUTHOR_FIXTURE);

        SpringControllerGenerator gen = new SpringControllerGenerator();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        gen.execute(loader);

        String src = Files.readString(outDir.resolve("acme/blog/AuthorController.java"));
        assertTrue("a generated PK is server-owned even without @required; saw:\n" + src,
            src.contains("SERVER_OWNED_ON_CREATE = Set.of(\"id\")"));
        assertFalse("and the over-broad guard is gone here too; saw:\n" + src,
            src.contains("if (!validator.validate(dto).isEmpty())"));
    }

    /**
     * Every WRITE verb must map a database constraint violation to the cross-port envelope.
     *
     * <p>Without it a driver failure reaches Spring's default handler and the caller gets a bare
     * 500 for what is a CLIENT error — a foreign key that does not exist, or a value duplicating
     * a unique one, both declared in the same metadata the route already validates against
     * (FINDINGS F16). Asserted per verb rather than once, because the three handlers are emitted
     * by three separate code paths and the TPH set by three more.</p>
     */
    @Test
    public void everyWriteVerbMapsConstraintViolations() throws Exception {
        Path outDir = tempFolder.newFolder("ctrl-cv").toPath();
        Path workspace = tempFolder.newFolder("ctrl-cv-fx").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "author-cv", AUTHOR_FIXTURE);

        SpringControllerGenerator gen = new SpringControllerGenerator();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        gen.setArgs(args);
        gen.execute(loader);

        String src = Files.readString(outDir.resolve("acme/blog/AuthorController.java"));

        assertTrue("the runtime classifier must be imported; saw:\n" + src,
            src.contains("import com.metaobjects.generator.spring.runtime.ConstraintErrors;"));

        // One catch per write verb: create, patch/put, delete.
        int catches = src.split("catch \\(RuntimeException e\\)", -1).length - 1;
        assertEquals("expected a constraint catch on create, update and delete; saw:\n" + src,
            3, catches);

        assertTrue("an unrecognised failure must be RETHROWN, not reported as a constraint; saw:\n" + src,
            src.contains("if (failure == null) throw e;"));
        assertTrue("the body must carry the cross-port error + constraint pair; saw:\n" + src,
            src.contains("Map.of(\"error\", failure.error(), \"constraint\", failure.constraint())"));
    }

    @Test
    public void listSortDeclaredCoversEntityTphProjectionAndReport() throws Exception {
        String model = """
            {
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
            }
            """;
        Path outDir = tempFolder.newFolder("ctrl-declared-sort").toPath();
        Path workspace = tempFolder.newFolder("ctrl-declared-sort-fx").toPath();
        MetaDataLoader loader = SpringTestFixtures.loadFixture(workspace, "sort-declared", model);

        SpringFilterAllowlistGenerator allowGen = new SpringFilterAllowlistGenerator();
        allowGen.setArgs(Map.of("outputDir", outDir.toString()));
        allowGen.execute(loader);

        SpringControllerGenerator ctrlGen = new SpringControllerGenerator();
        ctrlGen.setArgs(Map.of("outputDir", outDir.toString(), SpringControllerGenerator.ARG_LIST_SORT, SpringControllerGenerator.LIST_SORT_DECLARED));
        ctrlGen.execute(loader);

        // Entity controller delegates directly to FilterAllowlist.RULES (declared sort only).
        String orderCtrl = Files.readString(outDir.resolve("acme/sort/OrderController.java"));
        assertTrue(orderCtrl, orderCtrl.contains("LIST_RULES = OrderFilterAllowlist.RULES;"));
        String orderAllow = Files.readString(outDir.resolve("acme/sort/OrderFilterAllowlist.java"));
        assertTrue(orderAllow, orderAllow.contains(".sort(\"code\")"));
        assertTrue(orderAllow, orderAllow.contains(".sort(\"rank\")"));
        assertFalse(orderAllow, orderAllow.contains(".sort(\"memo\""));
        assertFalse(orderAllow, orderAllow.contains(".sort(\"region\""));
        assertFalse(orderAllow, orderAllow.contains(".sort(\"id\""));
        assertFalse(orderAllow, orderAllow.contains(".sort(\"secret\""));

        // Projection follows the declared rule (inherits @filterable on code, excludes unmarked id and region).
        String viewCtrl = Files.readString(outDir.resolve("acme/sort/OrderViewController.java"));
        assertTrue(viewCtrl, viewCtrl.contains("LIST_RULES = OrderViewFilterAllowlist.RULES;"));
        String viewAllow = Files.readString(outDir.resolve("acme/sort/OrderViewFilterAllowlist.java"));
        assertTrue(viewAllow, viewAllow.contains(".sort(\"code\")"));
        assertFalse(viewAllow, viewAllow.contains(".sort(\"region\""));
        assertFalse(viewAllow, viewAllow.contains(".sort(\"id\""));

        // Report keeps all derived fields sortable under declared sort.
        String reportCtrl = Files.readString(outDir.resolve("acme/sort/OrderTotalsController.java"));
        assertTrue(reportCtrl, reportCtrl.contains("LIST_RULES = OrderTotalsFilterAllowlist.RULES;"));
        String reportAllow = Files.readString(outDir.resolve("acme/sort/OrderTotalsFilterAllowlist.java"));
        assertTrue(reportAllow, reportAllow.contains(".sort(\"region\")"));
        assertTrue(reportAllow, reportAllow.contains(".sort(\"orders\")"));

        // TPH base narrows to declared sortable base fields only.
        String payCtrl = Files.readString(outDir.resolve("acme/sort/PayController.java"));
        assertTrue(payCtrl, payCtrl.contains("LIST_RULES = PayFilterAllowlist.RULES;"));
        String payAllow = Files.readString(outDir.resolve("acme/sort/PayFilterAllowlist.java"));
        assertTrue(payAllow, payAllow.contains(".sort(\"ref\")"));
        assertFalse(payAllow, payAllow.contains(".sort(\"note\""));
        assertFalse(payAllow, payAllow.contains(".sort(\"id\""));
    }
}
