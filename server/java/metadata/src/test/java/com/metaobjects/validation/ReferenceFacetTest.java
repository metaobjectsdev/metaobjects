package com.metaobjects.validation;

import com.google.gson.Gson;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.metaobjects.ErrorCode;
import com.metaobjects.MetaData;
import com.metaobjects.MetaDataException;
import com.metaobjects.attr.MetaAttribute;
import com.metaobjects.config.SharedModel;
import com.metaobjects.io.json.CanonicalJsonSerializer;
import com.metaobjects.loader.InMemoryStringSource;
import com.metaobjects.loader.LoaderOptions;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.loader.MetaDataSource;
import com.metaobjects.registry.ChildRequirement;
import com.metaobjects.registry.CommonAttributeDef;
import com.metaobjects.registry.MetaDataRegistry;
import com.metaobjects.MetaDataTypeId;
import com.metaobjects.registry.MetaDataTypeProvider;
import com.metaobjects.registry.RegistryManifest;
import com.metaobjects.registry.TypeDefinition;
import com.metaobjects.registry.TypeDefinitionBuilder;
import com.metaobjects.registry.spec.SpecMetamodelReader;
import com.metaobjects.requirement.FunctionalRequirement;
import org.junit.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.Assert.*;

/**
 * The reference facet ({@code spec/metamodel-definitions.md}): the spec reader carries
 * {@code ref} on an attr entry, the loader's generic resolver enforces it, the symbol table
 * resolves {@code System.child} and {@code pkg::System.child}, the lookup is kind-typed, and
 * the registry manifest writes the facet only when an attr has one.
 *
 * <p>Most of these tests compose a test provider with a small system vocabulary of its own:
 * the types are registered in code, and the reference attributes come from a provider
 * definition read by the spec reader. The last group checks core's own four references, which
 * the shipped definition files declare. Mirrors the
 * TS {@code test/reference-facet.test.ts} and the C# {@code ReferenceFacetTests} case for
 * case.</p>
 */
public class ReferenceFacetTest {

    /** A test node of any type: the registry instantiates it with (type, subType, name). */
    public static final class SystemTestNode extends MetaData {
        public SystemTestNode(String type, String subType, String name) {
            super(type, subType, name);
        }
    }

    private static final String PROVIDER_ID = "test-reference-facet";

    /** The reference attributes, as a provider definition: an {@code extends} entry per type,
     *  plus the root admitting the test vocabulary. */
    private static final String DEFINITION = """
        {
          "provider": "test-reference-facet",
          "extends": [
            { "type": "metadata", "subType": "root", "children": [
              { "type": "system", "subType": "*", "name": "*", "min": 0, "max": null },
              { "type": "deployment", "subType": "*", "name": "*", "min": 0, "max": null },
              { "type": "app", "subType": "*", "name": "*", "min": 0, "max": null },
              { "type": "resource", "subType": "*", "name": "*", "min": 0, "max": null }
            ] },
            { "type": "app", "subType": "web", "children": [
              { "type": "attr", "subType": "string", "name": "actsAs", "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": "role", "sameSystem": true, "wrongSystemCode": "ERR_RUNSAS_OTHER_SYSTEM" } },
              { "type": "attr", "subType": "string", "name": "calls", "isArray": true, "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": "app" } },
              { "type": "attr", "subType": "string", "name": "reads", "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": "resource", "fieldPath": true } },
              { "type": "attr", "subType": "string", "name": "uses", "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": ["role", "resource"] } }
            ] },
            { "type": "permit", "subType": "rdb", "children": [
              { "type": "attr", "subType": "string", "name": "resource", "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": "resource", "targetSubTypes": ["pg"], "sameSystem": true,
                         "wrongSystemCode": "ERR_TEST_PERMIT_CROSSES_SYSTEM" } }
            ] },
            { "type": "deployment", "subType": "test", "children": [
              { "type": "attr", "subType": "string", "name": "app", "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": "app" } },
              { "type": "attr", "subType": "string", "name": "anyRole", "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": "role", "errorCode": "ERR_TEST_ROLE" } },
              { "type": "attr", "subType": "string", "name": "pinnedRole", "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": "role", "sameSystem": true, "wrongSystemCode": "ERR_TEST_OUTSIDE" } },
              { "type": "attr", "subType": "string", "name": "holder", "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": ["resource", "app"], "targetSubTypes": ["web", "pg"] } },
              { "type": "attr", "subType": "string", "name": "via", "min": 0, "max": 1, "description": "Test.",
                "ref": { "targetType": "role" } }
            ] }
          ]
        }
        """;

    static final MetaDataTypeProvider PROVIDER = new MetaDataTypeProvider() {
        @Override public String getProviderId() { return PROVIDER_ID; }
        @Override public String[] getDependencies() { return new String[]{"core-types", "attribute-types"}; }
        @Override public String getDescription() { return "Test-only: a small system vocabulary with reference attrs."; }
        @Override public void registerTypes(MetaDataRegistry registry) {
            type(registry, "system", "test", "app", "role", "resource");
            type(registry, "app", "web");
            type(registry, "role", "agent", "permit", "resource");
            type(registry, "permit", "rdb");
            type(registry, "resource", "pg");
            type(registry, "resource", "mq");
            type(registry, "deployment", "test");
            registry.applyProviderExtends(SpecMetamodelReader.fromJson(DEFINITION), PROVIDER_ID, Map.of());
        }
    };

    private static void type(MetaDataRegistry registry, String type, String subType, String... children) {
        registry.registerType(SystemTestNode.class, def -> {
            def.type(type).subType(subType).description("A test " + type + ".");
            def.optionalChild(MetaAttribute.TYPE_ATTR, "*", "*");
            for (String child : children) def.optionalChild(child, "*", "*");
        });
    }

    private static MetaDataRegistry registry() {
        return RegistryManifest.composeLoaderRegistry(List.of(PROVIDER), List.of(SYSTEMS_PROVIDER_ID));
    }

    /** The shipped systems pack registers the same type names as the test vocabulary, so the
     *  tests compose core without it; the shipped vocabulary is held by the conformance corpus. */
    private static final String SYSTEMS_PROVIDER_ID = "systems-types";

    /** A load's root and every error it raised (the recorded ones plus the thrown one). */
    private record Result(MetaData root, List<MetaDataException> errors) {}

    private static Result load(String text) {
        return load(text, MetaDataSource.MetaDataFormat.YAML);
    }

    private static Result load(String text, MetaDataSource.MetaDataFormat format) {
        LoaderOptions options = LoaderOptions.create(false, false, true).setProviders(List.of(PROVIDER));
        MetaDataLoader loader = new MetaDataLoader(options, MetaDataLoader.SUBTYPE_MANUAL, "referenceFacet");
        loader.setTypeRegistry(registry());
        return load(loader, text, format);
    }

    private static Result load(MetaDataLoader loader, String text, MetaDataSource.MetaDataFormat format) {
        loader.init();
        List<MetaDataException> errors = new ArrayList<>();
        try {
            loader.load(List.of(new InMemoryStringSource(text,
                format == MetaDataSource.MetaDataFormat.YAML ? "systems.yaml" : "systems.json", format)));
        } catch (MetaDataException e) {
            errors.addAll(loader.getErrors());
            if (!errors.contains(e)) errors.add(e);
            return new Result(loader.getRoot(), errors);
        }
        errors.addAll(loader.getErrors());
        return new Result(loader.getRoot(), errors);
    }

    private static List<String> codes(Result r) {
        return r.errors().stream().map(e -> e.getCodeName().orElse("")).toList();
    }

    private static void clean(Result r) {
        assertEquals(List.of(), r.errors().stream()
            .map(e -> e.getCodeName().orElse("") + ": " + e.getMessage()).toList());
    }

    private static String message(Result r, int i) {
        return r.errors().get(i).getMessage();
    }

    /** Two systems in package {@code acme}: Parcels (an app and a role both named {@code api}) and Ledger. */
    private static String model(String parcelsExtra, String outside) {
        return """
            metadata.root:
              package: acme
              children:
                - system.test:
                    name: Parcels
                    children:
                      - resource.pg: { name: db }
                      - resource.mq: { name: jobs }
                      - role.agent:
                          name: api
                          children:
                            - permit.rdb: { name: g1, resource: db }
                      - app.web:
                          name: api
                          actsAs: api
            """ + parcelsExtra + "\n" + """
                - system.test:
                    name: Ledger
                    children:
                      - resource.pg: { name: books }
                      - role.agent: { name: clerk }
                      - app.web: { name: web, actsAs: clerk }
            """ + outside + "\n";
    }

    private static String model(String parcelsExtra) {
        return model(parcelsExtra, "");
    }

    /** A node by its path from the root; a step is {@code name} or {@code type:name}. */
    private static MetaData at(MetaData root, String... steps) {
        MetaData n = root;
        for (String step : steps) {
            int colon = step.indexOf(':');
            String type = colon < 0 ? null : step.substring(0, colon);
            String name = colon < 0 ? step : step.substring(colon + 1);
            MetaData from = n;
            n = from.getChildren(MetaData.class, false).stream()
                .filter(c -> !(c instanceof MetaAttribute))
                .filter(c -> name.equals(c.getShortName()) && (type == null || type.equals(c.getType())))
                .findFirst()
                .orElseThrow(() -> new AssertionError("no " + step + " under " + from.getName()));
        }
        return n;
    }

    /** The node the loader bound {@code attr} on {@code node} to (the first, for a list). */
    private static MetaData boundTo(MetaData node, String attr) {
        Object t = node.getMetaAttr(attr).getResolvedTarget();
        if (t instanceof List<?> l) return l.isEmpty() ? null : (MetaData) l.get(0);
        return (MetaData) t;
    }

    private static Object value(MetaData node, String attr) {
        return node.getMetaAttr(attr).getValue();
    }

    // ------------------------------------------------------------------
    // The spec reader
    // ------------------------------------------------------------------

    @Test
    public void theReaderLowersRefOntoTheAttributeRequirement() {
        ChildRequirement req = registry().getTypeDefinition("permit", "rdb").getChildRequirement("resource");
        ReferenceFacet ref = req.getRef();
        assertNotNull(ref);
        assertEquals(List.of("resource"), ref.targetTypes());
        assertEquals(List.of("pg"), ref.targetSubTypes());
        assertTrue(ref.sameSystem());
        assertFalse(ref.fieldPath());
        assertNull(ref.errorCode());
        assertEquals("ERR_TEST_PERMIT_CROSSES_SYSTEM", ref.wrongSystemCode());
    }

    private static String withRef(String reference, String subType) {
        return """
            { "provider": "bad", "types": [ { "type": "widget", "subType": "x", "description": "x", "children": [
              { "type": "attr", "subType": "%s", "name": "to", "min": 0, "max": 1, "description": "x", "ref": %s }
            ] } ] }
            """.formatted(subType, reference);
    }

    @Test
    public void theReaderRefusesAFacetTheFormatDoesNotAllow() {
        String[][] cases = {
            {"{ \"targetType\": \"role\" }", "int", "only a string attr"},
            {"{ \"targetType\": \"*\" }", "string", "targetType"},
            {"{ \"targetType\": \"role\", \"targetSubTypes\": [] }", "string", "targetSubTypes"},
            {"{ \"targetType\": \"role\", \"targetSubTypes\": [\"*\"] }", "string", "targetSubTypes"},
            {"{ \"targetType\": \"role\", \"targetSubTypes\": [\"a\", \"a\"] }", "string", "targetSubTypes"},
            {"{ \"targetType\": \"role\", \"sameSystem\": true }", "string", "wrongSystemCode"},
            {"{ \"targetType\": \"role\", \"wrongSystemCode\": \"ERR_X\" }", "string", "wrongSystemCode"},
            {"{ \"targetType\": \"role\", \"fieldPath\": true, \"sameSystem\": true, \"wrongSystemCode\": \"ERR_X\" }",
                "string", "fieldPath and sameSystem"},
            {"{ \"targetType\": \"role\", \"errorCode\": \"bad\" }", "string", "loader code"},
            {"{ \"targetType\": \"role\", \"targetSubType\": \"rdb\" }", "string", "unknown key \"targetSubType\""},
            {"{ \"targetType\": \"role\", \"fieldPath\": \"yes\" }", "string", "fieldPath must be a boolean"},
            {"[ \"role\" ]", "string", "ref must be an object"},
            {"{ \"targetType\": [] }", "string", "targetType"},
            {"{ \"targetType\": [\"role\"] }", "string", "targetType"},
            {"{ \"targetType\": [\"role\", \"role\"] }", "string", "targetType"},
            {"{ \"targetType\": [\"role\", \"*\"] }", "string", "targetType"},
            {"{ \"targetType\": [\"role\", 7] }", "string", "targetType"},
        };
        for (String[] c : cases) {
            IllegalStateException ex = assertThrows(c[0], IllegalStateException.class,
                () -> SpecMetamodelReader.fromJson(withRef(c[0], c[1])));
            assertTrue(c[0] + " → " + ex.getMessage(), ex.getMessage().contains(c[2]));
            assertTrue(ex.getMessage(), ex.getMessage().contains("attr \"to\" on \"widget.x\""));
        }
    }

    @Test
    public void theReaderRefusesAFacetOnAStructuralChild() {
        String json = """
            { "provider": "bad", "types": [ { "type": "widget", "subType": "x", "description": "x", "children": [
              { "type": "role", "subType": "*", "name": "*", "min": 0, "max": null, "ref": { "targetType": "role" } }
            ] } ] }
            """;
        IllegalStateException ex = assertThrows(IllegalStateException.class, () -> SpecMetamodelReader.fromJson(json));
        assertTrue(ex.getMessage(), ex.getMessage().contains("only an attr may be a reference"));
    }

    @Test
    public void theReaderCarriesAFacetOnATypesEntryAttr() {
        SpecMetamodelReader reader = SpecMetamodelReader.fromJson(
            withRef("{ \"targetType\": \"role\", \"targetSubTypes\": [\"b\", \"a\"] }", "string"));
        ReferenceFacet facet = reader.attrDoc("widget", "x", "to").ref();
        assertNotNull(facet);
        assertEquals(List.of("b", "a"), facet.targetSubTypes());
    }

    @Test
    public void theReaderCarriesATargetTypeListAsWritten() {
        ReferenceFacet facet = SpecMetamodelReader.fromJson(withRef("{ \"targetType\": [\"role\", \"resource\"] }", "string"))
            .attrDoc("widget", "x", "to").ref();
        assertEquals(List.of("role", "resource"), facet.targetTypes());
    }

    /** The seven attributes that carry a facet in the core definitions. Only core's four
     *  older references carry one (spec/metamodel-definitions.md, "Existing references keep
     *  their codes"), each naming its existing code. */
    private static final List<String> CORE_FACETS = List.of(
        "field.map @objectRef object false ERR_UNRESOLVED_OBJECT_REF",
        "field.object @objectRef object false ERR_UNRESOLVED_OBJECT_REF",
        "identity.reference @references object true ERR_INVALID_REFERENCE",
        "relationship.aggregation @objectRef object false ERR_INVALID_RELATIONSHIP",
        "relationship.association @objectRef object false ERR_INVALID_RELATIONSHIP",
        "relationship.base @objectRef object false ERR_INVALID_RELATIONSHIP",
        "relationship.composition @objectRef object false ERR_INVALID_RELATIONSHIP");

    /** The systems vocabulary's references (ADR-0070), each written on every subtype that
     *  inherits it. They name a target subtype or a system boundary, which core's four do not. */
    private static final List<String> SYSTEMS_FACETS = List.of(
        "app.base @runsAs", "app.client @runsAs", "app.job @extracts", "app.job @onEvents", "app.job @onFiles", "app.job @onMessages", "app.job @provides", "app.job @runsAs",
        "app.service @provides", "app.service @runsAs",
        "credential.base @issuerOrganization", "credential.base @issuerSystem",
        "credential.secret @issuerOrganization", "credential.secret @issuerSystem",
        "grant.api @api", "grant.api @credential", "grant.api @operations", "grant.document @credential", "grant.document @resource", "grant.keyValue @credential", "grant.keyValue @resource",
        "grant.objectStore @credential", "grant.objectStore @resource", "grant.queue @credential", "grant.queue @resource", "grant.rdb @credential", "grant.rdb @resource",
        "grant.search @credential", "grant.search @resource", "grant.stream @credential", "grant.stream @resource", "grant.volume @resource",
        "resource.objectStore @carries", "resource.queue @carries", "resource.stream @carries",
        "role.base @credential", "role.base @memberOf", "role.group @credential", "role.group @memberOf",
        "role.service @credential", "role.service @holds", "role.service @memberOf",
        "role.token @credential", "role.token @heldBy", "role.token @memberOf",
        "role.user @credential", "role.user @memberOf",
        "source.document @resource", "source.rdb @resource", "source.search @resource",
        "system.base @owner", "system.software @owner");

    private static final java.util.Set<String> SYSTEMS_TYPES =
        java.util.Set.of("app", "build", "credential", "grant", "organization", "resource", "role", "system");

    @Test
    public void theCoreDefinitionsDeclareExactlyTheFourCoreReferences() {
        MetaDataRegistry registry = RegistryManifest.defaultLoaderRegistry();
        List<String> found = new java.util.ArrayList<>();
        List<String> systems = new java.util.ArrayList<>();
        for (MetaDataTypeId id : registry.getRegisteredTypes()) {
            TypeDefinition def = registry.getTypeDefinition(id.type(), id.subType());
            for (ChildRequirement req : def.getChildRequirements()) {
                ReferenceFacet f = req.getRef();
                if (f == null) continue;
                // The systems vocabulary, and the @resource it adds to the sources.
                if (SYSTEMS_TYPES.contains(id.type())
                        || ("source".equals(id.type()) && "resource".equals(req.getName()))) {
                    systems.add(id.type() + "." + id.subType() + " @" + req.getName());
                    continue;
                }
                assertNull(f.targetSubTypes());
                assertFalse(f.sameSystem());
                found.add(id.type() + "." + id.subType() + " @" + req.getName() + " " + String.join("|", f.targetTypes())
                    + " " + f.fieldPath() + " " + f.errorCode());
            }
        }
        java.util.Collections.sort(found);
        assertEquals(CORE_FACETS, found);
        java.util.Collections.sort(systems);
        assertEquals(SYSTEMS_FACETS, systems);
        for (CommonAttributeDef common : registry.getCommonAttributes()) {
            assertNull(common.name(), common.ref());
        }
    }

    // ------------------------------------------------------------------
    // The loader
    // ------------------------------------------------------------------

    @Test
    public void aValidModelLoadsClean() {
        clean(load(model("")));
    }

    @Test
    public void aRoleAndAnAppBothNamedApiTheLookupIsKindTyped() {
        Result r = load(model("          - app.web: { name: worker, actsAs: api, calls: [api, Parcels.api] }"));
        clean(r);
        MetaData worker = at(r.root(), "Parcels", "worker");
        // actsAs targets a role: the role `api`, not the app `api`.
        assertEquals("role", boundTo(worker, "actsAs").getType());
        assertEquals("acme::Parcels.api", value(worker, "actsAs"));
        // calls targets an app: both spellings bind the app `api`.
        assertEquals(List.of("acme::Parcels.api", "acme::Parcels.api"), value(worker, "calls"));
        for (Object t : (List<?>) worker.getMetaAttr("calls").getResolvedTarget()) {
            assertSame(at(r.root(), "Parcels", "app:api"), t);
        }
    }

    private static String deployHolder(String holder, String extraTop) {
        return """
            metadata.root:
              package: acme
              children:
                - system.test:
                    name: Ledger
                    children:
                      - app.web: { name: web }
                - resource.pg: { name: Feeds }
            """ + extraTop + """
                - deployment.test: { name: d1, holder: %s }
            """.formatted(holder);
    }

    @Test
    public void aTargetTypeListResolvesToANodeOfAnyListedType() {
        for (String[] c : new String[][] {{"Feeds", "resource"}, {"Ledger.web", "app"}}) {
            Result r = load(deployHolder(c[0], ""));
            clean(r);
            assertEquals(c[1], boundTo(at(r.root(), "d1"), "holder").getType());
        }
    }

    @Test
    public void aNodeOfAnUnlistedTypeIsWrongKindAndTheMessageListsEveryType() {
        Result r = load(deployHolder("Ledger", ""));
        assertEquals(List.of("ERR_REF_WRONG_KIND"), codes(r));
        assertTrue(message(r, 0), message(r, 0).contains("not a resource or an app of subtype web or pg"));
    }

    @Test
    public void targetSubTypesNarrowsWhicheverListedTypeWasFound() {
        Result r = load(deployHolder("Feeds", "    - resource.mq: { name: Jobs }\n"));
        clean(r);
        assertEquals(List.of("ERR_REF_WRONG_KIND"), codes(load(deployHolder("Jobs", "    - resource.mq: { name: Jobs }\n"))));
    }

    @Test
    public void twoListedTypesSharingTheNameAtTheTopLevelAreAmbiguous() {
        Result r = load(deployHolder("Shared", "    - resource.pg: { name: Shared }\n    - app.web: { name: Shared }\n"));
        assertEquals(List.of("ERR_REF_UNRESOLVED"), codes(r));
        assertTrue(message(r, 0), message(r, 0)
            .contains("is ambiguous: it names both resource.pg \"Shared\" and app.web \"Shared\""));
        assertNull(r.root().getChildren(MetaData.class, false).stream()
            .filter(c -> "d1".equals(c.getShortName())).findFirst().orElseThrow()
            .getMetaAttr("holder").getResolvedTarget());
    }

    @Test
    public void twoListedTypesSharingTheNameInAContainerAreAmbiguousButANearerContainerShadows() {
        String yaml = """
            metadata.root:
              package: acme
              children:
                - system.test:
                    name: Ledger
                    children:
                      - role.agent: { name: shared }
                      - resource.pg: { name: shared }
                      - app.web: { name: web, uses: %s }
                - resource.pg: { name: top }
            """;
        assertEquals(List.of("ERR_REF_UNRESOLVED"), codes(load(yaml.formatted("shared"))));
        clean(load(yaml.formatted("top")));
    }

    @Test
    public void unresolvedAValueNamingNoNode() {
        Result r = load(model("          - app.web: { name: worker, calls: [nobody] }"));
        assertEquals(List.of("ERR_REF_UNRESOLVED"), codes(r));
        assertEquals(ErrorCode.ERR_REF_UNRESOLVED, r.errors().get(0).getCode().orElseThrow());
        assertTrue(message(r, 0), message(r, 0).contains("@calls \"nobody\""));
    }

    @Test
    public void wrongKindNormativeCaseA() {
        Result r = load(model("          - app.web: { name: worker, actsAs: db }"));
        assertEquals(List.of("ERR_REF_WRONG_KIND"), codes(r));
        assertEquals(ErrorCode.ERR_REF_WRONG_KIND, r.errors().get(0).getCode().orElseThrow());
        assertTrue(message(r, 0), message(r, 0).contains("resource.pg"));
    }

    @Test
    public void unresolvedNormativeCaseB() {
        assertEquals(List.of("ERR_REF_UNRESOLVED"),
            codes(load(model("          - app.web: { name: worker, actsAs: nobody }"))));
    }

    @Test
    public void wrongKindWhenTwoTopLevelNodesOfOtherTypesShareTheName() {
        String outside = """
                - system.test: { name: Shared }
                - deployment.test: { name: Shared }
            """;
        assertEquals(List.of("ERR_REF_WRONG_KIND"),
            codes(load(model("          - app.web: { name: worker, actsAs: Shared }", outside))));
    }

    @Test
    public void wrongSubtypeAGrantRdbNamingAResourceQueue() {
        Result r = load(model("""
                      - role.agent:
                          name: mover
                          children:
                            - permit.rdb: { name: g2, resource: jobs }
            """));
        assertEquals(List.of("ERR_REF_WRONG_KIND"), codes(r));
        assertTrue(message(r, 0), message(r, 0).contains("resource.mq"));
        assertTrue(message(r, 0), message(r, 0).contains("system \"acme::Parcels\""));
    }

    private static final String CROSSES = """
                  - role.agent:
                      name: auditor
                      children:
                        - permit.rdb: { name: g3, resource: Ledger.books }
        """;

    @Test
    public void crossesSystemRaisesTheFacetWrongSystemCode() {
        Result r = load(model(CROSSES));
        assertEquals(List.of("ERR_TEST_PERMIT_CROSSES_SYSTEM"), codes(r));
        // A provider's own code is not an ErrorCode member: getCode() is ERR_UNKNOWN, the spelling is kept.
        assertEquals(ErrorCode.ERR_UNKNOWN, r.errors().get(0).getCode().orElseThrow());
        assertEquals("ERR_TEST_PERMIT_CROSSES_SYSTEM", r.errors().get(0).getProviderCode().orElseThrow());
        assertTrue(message(r, 0), message(r, 0).contains("system \"acme::Ledger\""));
    }

    @Test
    public void aSharedModelRefusalKeepsTheProviderCode() throws Exception {
        Path dir = Files.createTempDirectory("reference-facet");
        Path file = dir.resolve("systems.yaml");
        try {
            Files.writeString(file, model(CROSSES));
            MetaDataException ex = assertThrows(MetaDataException.class, () -> SharedModel.build(
                new SharedModel.Input("acme", List.of(file), List.of(), List.of(), List.of(PROVIDER))));
            assertEquals("ERR_TEST_PERMIT_CROSSES_SYSTEM", ex.getCodeName().orElseThrow());
        } finally {
            Files.deleteIfExists(file);
            Files.deleteIfExists(dir);
        }
    }

    @Test
    public void aFacetErrorCodeReplacesBothDefaultCodes() {
        String outside = """
                - deployment.test: { name: d1, anyRole: Parcels.nobody }
                - deployment.test: { name: d2, anyRole: Parcels.db }
            """;
        assertEquals(List.of("ERR_TEST_ROLE", "ERR_TEST_ROLE"), codes(load(model("", outside))));
    }

    @Test
    public void systemChildAndPkgSystemChildResolveFromOutsideAnySystem() {
        Result r = load(model("", "    - deployment.test: { name: d1, app: Parcels.api, anyRole: acme::Ledger.clerk }"));
        clean(r);
        MetaData d1 = at(r.root(), "d1");
        assertEquals("app", boundTo(d1, "app").getType());
        assertEquals("acme::Parcels.api", value(d1, "app"));
        assertEquals("acme::Ledger.clerk", value(d1, "anyRole"));
        assertSame(at(r.root(), "Ledger", "clerk"), boundTo(d1, "anyRole"));
    }

    @Test
    public void aBareValueFromOutsideASystemDoesNotSeeInsideOne() {
        assertEquals(List.of("ERR_REF_UNRESOLVED"),
            codes(load(model("", "    - deployment.test: { name: d1, app: web }"))));
    }

    @Test
    public void sameSystemFromANodeOutsideAnySystemFailsWithWrongSystemCode() {
        assertEquals(List.of("ERR_TEST_OUTSIDE"),
            codes(load(model("", "    - deployment.test: { name: d1, pinnedRole: Parcels.api }"))));
    }

    @Test
    public void anIntermediateSegmentSharedByTwoChildrenIsAmbiguous() {
        // `Parcels.api.g1`: `api` names both a role and an app under Parcels.
        assertEquals(List.of("ERR_REF_UNRESOLVED"),
            codes(load(model("", "    - deployment.test: { name: d1, app: Parcels.api.g1 }"))));
    }

    @Test
    public void anOverDroppingParentRelativeValueIsABadAttrValue() {
        Result r = load(model("", "    - deployment.test: { name: d1, app: \"..::..::Parcels.api\" }"));
        assertEquals(List.of("ERR_BAD_ATTR_VALUE"), codes(r));
        assertTrue(message(r, 0), message(r, 0).contains("climbs above the root package"));
    }

    // ------------------------------------------------------------------
    // Inheritance and canonical spelling
    // ------------------------------------------------------------------

    /** Load, serialize canonically, reload: the reloaded model loads clean and {@code attr} on
     *  the node at {@code referrer} names the node at {@code target} in both trees. Returns the
     *  value written. */
    private static Object roundTrip(String yaml, String[] referrer, String attr, String[] target) {
        Result first = load(yaml);
        clean(first);
        assertSame(at(first.root(), target), boundTo(at(first.root(), referrer), attr));
        Result second = load(CanonicalJsonSerializer.canonicalSerialize(first.root()),
            MetaDataSource.MetaDataFormat.JSON);
        clean(second);
        assertSame(at(second.root(), target), boundTo(at(second.root(), referrer), attr));
        return value(at(second.root(), referrer), attr);
    }

    @Test
    public void anInheritedReferenceIsLookedUpWhereItWasWritten() {
        // Ledger has no role `api`: `web` inherits `actsAs: api` from Parcels' `base`.
        Result r = load("""
            metadata.root:
              package: acme
              children:
                - system.test:
                    name: Parcels
                    children:
                      - role.agent: { name: api }
                      - app.web: { name: base, actsAs: api }
                - system.test:
                    name: Ledger
                    children:
                      - app.web: { name: web, extends: acme::Parcels.base }
            """);
        clean(r);
        assertSame(at(r.root(), "Parcels", "api"), boundTo(at(r.root(), "Ledger", "web"), "actsAs"));
    }

    @Test
    public void anInheritedSameSystemReferenceIsJudgedWhereItWasWritten() {
        // Ledger has its own role `api`, but `web`'s `actsAs: api` was written in Parcels.
        Result r = load("""
            metadata.root:
              package: acme
              children:
                - system.test:
                    name: Parcels
                    children:
                      - role.agent: { name: api }
                      - app.web: { name: base, actsAs: api }
                - system.test:
                    name: Ledger
                    children:
                      - role.agent: { name: api }
                      - app.web: { name: web, extends: acme::Parcels.base }
            """);
        clean(r);
        assertSame(at(r.root(), "Parcels", "role:api"), boundTo(at(r.root(), "Ledger", "web"), "actsAs"));
    }

    private static String inheriting(String extra) {
        return """
            metadata.root:
              package: acme
              children:
                - system.test:
                    name: Parcels
                    children:
                      - role.agent: { name: clerk }
                - system.test:
                    name: Ledger
                    extends: Parcels
                    children:
                      - app.web: { name: web, actsAs: clerk }
            """ + extra + "\n";
    }

    @Test
    public void anInheritedChildKeepsThePathItWasAddressedByAndIsInThatSystem() {
        Object written = roundTrip(
            inheriting("    - deployment.test: { name: d1, anyRole: Ledger.clerk }"),
            new String[]{"d1"}, "anyRole", new String[]{"Parcels", "clerk"});
        assertEquals("acme::Ledger.clerk", written);
        // `web` reaches the inherited `clerk` through its own system, so sameSystem holds.
        Result r = load(inheriting(""));
        clean(r);
        assertEquals("acme::Ledger.clerk", value(at(r.root(), "Ledger", "web"), "actsAs"));
    }

    @Test
    public void aPathThroughASharedIntermediateNameKeepsTheValueAsWritten() {
        Object written = roundTrip("""
            metadata.root:
              package: acme
              children:
                - system.test:
                    name: Parcels
                    children:
                      - app.web: { name: api }
                      - role.agent:
                          name: api
                          children:
                            - resource.pg: { name: local }
                            - permit.rdb: { name: g1, resource: local }
            """,
            new String[]{"Parcels", "role:api", "g1"}, "resource", new String[]{"Parcels", "role:api", "local"});
        assertEquals("local", written);
    }

    @Test
    public void aTopLevelKeySharedByTwoTypesKeepsTheValueAsWritten() {
        Object written = roundTrip("""
            metadata.root:
              package: acme
              children:
                - deployment.test: { name: Shared }
                - system.test:
                    name: Shared
                    children:
                      - role.agent: { name: r }
                      - app.web: { name: a, actsAs: r }
            """,
            new String[]{"system:Shared", "a"}, "actsAs", new String[]{"system:Shared", "r"});
        assertEquals("r", written);
    }

    @Test
    public void aRootAbsoluteValueAContainerChildWouldShadowKeepsItsRootPrefix() {
        Object written = roundTrip("""
            metadata.root:
              children:
                - app.web: { name: api }
                - system.test:
                    name: S
                    children:
                      - app.web: { name: api }
                      - app.web: { name: worker, calls: ["::api"] }
            """,
            new String[]{"S", "worker"}, "calls", new String[]{"app:api"});
        assertEquals(List.of("::api"), written);
    }

    @Test
    public void aFieldPathValueNamesATopLevelTargetNeverAContainerChild() {
        Result r = load(model("          - app.web: { name: worker, reads: db.name }", "    - resource.pg: { name: db }"));
        clean(r);
        MetaData worker = at(r.root(), "Parcels", "worker");
        assertSame(at(r.root(), "db"), boundTo(worker, "reads"));
        assertEquals("acme::db.name", value(worker, "reads"));
    }

    @Test
    public void aFacetAttributeNamedLikeACoreReferenceIsBoundByItsFacet() {
        Result r = load(model("", "    - deployment.test: { name: d1, via: Parcels.api }"));
        clean(r);
        MetaData d1 = at(r.root(), "d1");
        assertEquals("role", boundTo(d1, "via").getType());
        assertEquals("acme::Parcels.api", value(d1, "via"));
    }

    // ------------------------------------------------------------------
    // A provider that declares its reference in code
    // ------------------------------------------------------------------

    /** A project's own provider, using only the public registry API. */
    private static final MetaDataTypeProvider CONSTANTS = new MetaDataTypeProvider() {
        @Override public String getProviderId() { return "project-constants"; }
        @Override public String[] getDependencies() { return new String[]{"core-types", "requirement-types"}; }
        @Override public void registerTypes(MetaDataRegistry registry) {
            registry.registerType(SystemTestNode.class, def -> {
                def.type("constant").subType("number").description("A named number.");
                def.optionalAttributeWithConstraints("amount").ofType("string").asSingle();
            });
            registry.extendStructuralChild("metadata", "root", "constant", "*");
            registry.extendType(FunctionalRequirement.class, def -> {
                def.optionalAttributeWithConstraints("usesConstant").ofType("string")
                    .references("constant").asSingle();
                def.optionalAttributeWithConstraints("usesAny").ofType("string")
                    .references("constant", "object").asArray();
            });
        }
    };

    private static Result loadLinked(String link) {
        LoaderOptions options = LoaderOptions.create(false, false, true).setProviders(List.of(CONSTANTS));
        MetaDataLoader loader = new MetaDataLoader(options, MetaDataLoader.SUBTYPE_MANUAL, "fluentReference");
        loader.setTypeRegistry(RegistryManifest.composeLoaderRegistry(List.of(CONSTANTS), List.of()));
        return load(loader, """
            metadata.root:
              package: acme
              children:
                - constant.number: { name: MaxLength, amount: "200" }
                - object.value: { name: Note, children: [ { field.string: { name: text } } ] }
                - requirement.functional:
                    name: NotesAreShort
                    level: 1
                    status: planned
                    statement: A note is short.
                    counterexample: A note of 201 letters is saved.
            """ + "        " + link + "\n", MetaDataSource.MetaDataFormat.YAML);
    }

    @Test
    public void aReferenceDeclaredInCodeBindsItsTarget() {
        Result r = loadLinked("usesConstant: MaxLength");
        clean(r);
        assertSame(at(r.root(), "MaxLength"), boundTo(at(r.root(), "NotesAreShort"), "usesConstant"));
        clean(loadLinked("usesAny: [MaxLength, Note]"));
    }

    @Test
    public void aReferenceDeclaredInCodeRefusesAMissingAndAWrongKindTarget() {
        assertEquals(List.of("ERR_REF_UNRESOLVED"), codes(loadLinked("usesConstant: MaxLenght")));
        assertEquals(List.of("ERR_REF_WRONG_KIND"), codes(loadLinked("usesConstant: Note")));
        assertEquals(List.of("ERR_REF_UNRESOLVED"), codes(loadLinked("usesAny: [MaxLength, Gone]")));
    }

    @Test
    public void aFacetThatCouldNeverBeSatisfiedIsRefusedWhereItIsDeclared() {
        assertThrows(IllegalArgumentException.class, ReferenceFacet::to);
        assertThrows(IllegalArgumentException.class, () -> ReferenceFacet.to("*"));
        assertThrows(IllegalArgumentException.class, () -> ReferenceFacet.to("role", "role"));
        assertThrows(IllegalArgumentException.class,
            () -> new ReferenceFacet(List.of("role"), null, false, true, null, null));
        TypeDefinitionBuilder def = new TypeDefinitionBuilder(SystemTestNode.class).type("app").subType("web");
        assertThrows(IllegalStateException.class,
            () -> def.optionalAttributeWithConstraints("count").ofType("int").references("role"));
    }

    // ------------------------------------------------------------------
    // The core object references keep their codes and hints
    // ------------------------------------------------------------------

    @Test
    public void aWrongKindObjectReferenceStillSuggestsTheObjectInAnotherPackage() {
        // `@objectRef: Address` finds the field itself among its containers (wrong kind); the
        // object `Address` exists only in package `common`.
        Result r = load("""
            metadata.root:
              children:
                - object.value: { name: Address, package: common, children: [ { field.string: { name: street } } ] }
                - object.value:
                    name: Order
                    package: shop
                    children:
                      - field.object: { name: Address, objectRef: Address }
            """);
        assertEquals(List.of("ERR_UNRESOLVED_OBJECT_REF"), codes(r));
        assertTrue(message(r, 0), message(r, 0).contains("An object named \"Address\" exists in: common::Address."));
    }

    @Test
    public void anIsolatedCoreRegistryStillEnforcesTheCoreReferences() {
        // createWithCoreProviders() never runs applySpecDescriptions; the four core references
        // must reach it anyway (spec/metamodel-definitions.md, "Existing references keep their codes").
        String text = """
            metadata.root:
              package: shop
              children:
                - object.entity:
                    name: Order
                    children:
                      - field.long: { name: id }
                      - field.long: { name: customerId }
                      - field.object: { name: shipTo, objectRef: Missing }
                      - field.map: { name: lines, objectRef: Missing }
                      - identity.primary: { name: pk, fields: [ id ] }
                      - identity.reference: { name: customerRef, fields: [ customerId ], references: Missing }
                      - relationship.association: { name: customer, objectRef: Missing, cardinality: one }
            """;
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL, "isolatedCore");
        loader.setTypeRegistry(MetaDataRegistry.createWithCoreProviders());
        loader.init();
        List<MetaDataException> errors = new ArrayList<>();
        try {
            loader.load(List.of(new InMemoryStringSource(text, "order.yaml", MetaDataSource.MetaDataFormat.YAML)));
        } catch (MetaDataException e) {
            errors.add(e);
        }
        errors.addAll(loader.getErrors());
        // One error per offending node, each with its own code: field.object and field.map share
        // ERR_UNRESOLVED_OBJECT_REF, so a distinct-code check would pass with either facet missing.
        Map<String, String> expected = Map.of(
            "shipTo", "ERR_UNRESOLVED_OBJECT_REF",
            "lines", "ERR_UNRESOLVED_OBJECT_REF",
            "customerRef", "ERR_INVALID_REFERENCE",
            "customer", "ERR_INVALID_RELATIONSHIP");
        assertEquals(errors.stream().map(e -> e.getCodeName().orElse("") + ": " + e.getMessage()).toList().toString(),
            expected.size(), errors.size());
        for (Map.Entry<String, String> node : expected.entrySet()) {
            List<MetaDataException> about = errors.stream()
                .filter(e -> e.getMessage().contains("\"Order." + node.getKey() + "\""))
                .toList();
            assertEquals(node.getKey() + " in " + errors, 1, about.stream()
                .filter(e -> e.getCodeName().orElse("").equals(node.getValue())).count());
        }
    }

    // ---- An extension subtype inherits its core parent's reference check, on every path ----

    /** A custom relationship subtype, as a downstream provider would register one. */
    public static final class CustomRelationship extends com.metaobjects.relationship.MetaRelationship {
        public CustomRelationship(String subType, String name) { super(subType, name); }
        @Override public String getLifecycle() { return "independent"; }
        @Override public boolean isOwning() { return false; }
        @Override public boolean isReferencing() { return true; }
    }

    /** A custom field subtype inheriting field.object. */
    public static final class CustomObjectField extends com.metaobjects.field.MetaField<Object> {
        public CustomObjectField(String subType, String name) {
            super(subType, name, com.metaobjects.DataTypes.OBJECT);
        }
    }

    /** Registers relationship.custom (inherits relationship.base) and field.custom (inherits field.object). */
    static final MetaDataTypeProvider INHERITING = new MetaDataTypeProvider() {
        @Override public String getProviderId() { return "test-inheriting-core-references"; }
        @Override public String[] getDependencies() { return new String[]{"relationship-types", "field-types"}; }
        @Override public String getDescription() { return "Test-only: extension subtypes of core types."; }
        @Override public void registerTypes(MetaDataRegistry registry) { registerInheriting(registry); }
    };

    private static void registerInheriting(MetaDataRegistry registry) {
        registry.registerType(CustomRelationship.class, def -> def
            .type("relationship").subType("custom").description("A test relationship.")
            .inheritsFrom("relationship", "base"));
        registry.registerType(CustomObjectField.class, def -> def
            .type("field").subType("custom").description("A test object field.")
            .inheritsFrom("field", "object"));
    }

    private static final String INHERITING_MODEL = """
        metadata.root:
          package: shop
          children:
            - object.entity:
                name: Order
                children:
                  - field.long: { name: id }
                  - field.custom: { name: shipTo, objectRef: Missing }
                  - identity.primary: { name: pk, fields: [ id ] }
                  - relationship.custom: { name: customer, objectRef: Missing, cardinality: one }
            """;

    private static List<String> loadWith(MetaDataRegistry registry) {
        MetaDataLoader loader = new MetaDataLoader(LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL, "inheritingCore");
        loader.setTypeRegistry(registry);
        loader.init();
        List<MetaDataException> errors = new ArrayList<>();
        try {
            loader.load(List.of(new InMemoryStringSource(INHERITING_MODEL, "order.yaml",
                MetaDataSource.MetaDataFormat.YAML)));
        } catch (MetaDataException e) {
            errors.add(e);
        }
        for (MetaDataException e : loader.getErrors()) if (!errors.contains(e)) errors.add(e);
        return errors.stream().map(e -> e.getCodeName().orElse("") + ": " + e.getMessage()).sorted().toList();
    }

    private static void assertInheritedChecks(List<String> errors) {
        assertEquals(errors.toString(), 2, errors.size());
        assertTrue(errors.toString(), errors.get(0).startsWith("ERR_INVALID_RELATIONSHIP"));
        assertTrue(errors.toString(), errors.get(1).startsWith("ERR_UNRESOLVED_OBJECT_REF"));
    }

    @Test
    public void anExtensionSubtypeRegisteredDuringTheSpiBootstrapInheritsTheCoreReferences() {
        // The getInstance() bootstrap: an SPI provider registers the extension subtypes while the
        // providers load, before the reference facets are applied. getInstance() is the process
        // singleton other tests read, so this runs the same bootstrap on a private registry whose
        // service registry adds the test provider to the SPI set.
        com.metaobjects.registry.ServiceRegistry spi = new com.metaobjects.registry.ServiceRegistry() {
            private final com.metaobjects.registry.ServiceRegistry base =
                com.metaobjects.registry.ServiceRegistryFactory.getDefault();
            @Override @SuppressWarnings("unchecked") public <T> java.util.Collection<T> getServices(Class<T> c) {
                List<T> all = new ArrayList<>(base.getServices(c));
                if (c == MetaDataTypeProvider.class) all.add((T) INHERITING);
                return all;
            }
            @Override public <T> void registerService(Class<T> c, T s) { base.registerService(c, s); }
            @Override public <T> boolean unregisterService(Class<T> c, T s) { return base.unregisterService(c, s); }
            @Override public String getDescription() { return "test SPI with an extension provider"; }
            @Override public void close() { }
        };
        MetaDataRegistry registry = new MetaDataRegistry(spi);
        registry.validateConsistency(); // runs the same lazy bootstrap getInstance() runs
        assertTrue(registry.isRegistered("relationship", "custom"));
        assertInheritedChecks(loadWith(registry));
    }

    @Test
    public void anExtensionSubtypeRegisteredOnACoreRegistryInheritsTheCoreReferences() {
        MetaDataRegistry registry = MetaDataRegistry.createWithCoreProviders();
        registerInheriting(registry);
        assertInheritedChecks(loadWith(registry));
    }

    @Test
    public void anExtensionSubtypeComposedIntoALoaderRegistryInheritsTheCoreReferences() {
        assertInheritedChecks(loadWith(RegistryManifest.composeLoaderRegistry(List.of(INHERITING))));
    }

    @Test
    public void aParentRelativeReferencesValueStillSuggestsTheObjectInAnotherPackage() {
        // ADR-0059 §2: `..::Address.id` from `acme::shop` names `acme::Address`; only `common::Address` exists.
        Result r = load("""
            metadata.root:
              children:
                - object.value: { name: Address, package: common, children: [ { field.string: { name: id } } ] }
                - object.entity:
                    name: Order
                    package: acme::shop
                    children:
                      - field.long: { name: id }
                      - field.string: { name: addressId }
                      - identity.primary: { name: pk, fields: [id] }
                      - identity.reference: { name: address, fields: [addressId], references: "..::Address.id" }
            """);
        assertEquals(List.of("ERR_INVALID_REFERENCE"), codes(r));
        assertTrue(message(r, 0), message(r, 0).contains("An object named \"Address\" exists in: common::Address."));
    }

    @Test
    public void aParentRelativeReferencesValueResolvesItsOwner() {
        Result r = load("""
            metadata.root:
              children:
                - object.entity:
                    name: Address
                    package: acme
                    children:
                      - field.long: { name: id }
                      - identity.primary: { name: pk, fields: [id] }
                - object.entity:
                    name: Order
                    package: acme::shop
                    children:
                      - field.long: { name: id }
                      - field.long: { name: addressId }
                      - identity.primary: { name: pk, fields: [id] }
                      - identity.reference: { name: address, fields: [addressId], references: "..::Address.id" }
            """);
        clean(r);
        MetaData reference = at(r.root(), "Order", "address");
        assertSame(at(r.root(), "Address"), boundTo(reference, "references"));
        assertEquals("acme::Address.id", value(reference, "references"));
    }

    // ------------------------------------------------------------------
    // The registry manifest
    // ------------------------------------------------------------------

    private static JsonObject manifestAttr(JsonObject manifest, String type, String subType, String name) {
        for (JsonElement t : manifest.getAsJsonArray("types")) {
            JsonObject to = t.getAsJsonObject();
            if (!type.equals(to.get("type").getAsString()) || !subType.equals(to.get("subType").getAsString())) continue;
            for (JsonElement a : to.getAsJsonArray("attrs")) {
                if (name.equals(a.getAsJsonObject().get("name").getAsString())) return a.getAsJsonObject();
            }
        }
        throw new AssertionError("no attr " + type + "." + subType + " @" + name);
    }

    @Test
    public void theManifestWritesRefOnlyOnAnAttributeThatHasOneInTheFixedKeyOrder() {
        JsonObject manifest = JsonParser.parseString(RegistryManifest.emit(registry())).getAsJsonObject();
        JsonObject resource = manifestAttr(manifest, "permit", "rdb", "resource");
        assertEquals(List.of("name", "valueType", "isArray", "required", "ref", "description"),
            new ArrayList<>(resource.keySet()));
        Gson gson = new Gson();
        assertEquals(
            "{\"targetType\":\"resource\",\"targetSubTypes\":[\"pg\"],\"sameSystem\":true,\"wrongSystemCode\":\"ERR_TEST_PERMIT_CROSSES_SYSTEM\"}",
            gson.toJson(resource.get("ref")));
        assertEquals("{\"targetType\":\"role\",\"errorCode\":\"ERR_TEST_ROLE\"}",
            gson.toJson(manifestAttr(manifest, "deployment", "test", "anyRole").get("ref")));
        assertEquals("{\"targetType\":\"resource\",\"fieldPath\":true}",
            gson.toJson(manifestAttr(manifest, "app", "web", "reads").get("ref")));
    }

    @Test
    public void theManifestWritesATargetTypeListSortedAndOneTypeAsAString() {
        JsonObject manifest = JsonParser.parseString(RegistryManifest.emit(registry())).getAsJsonObject();
        Gson gson = new Gson();
        assertEquals("{\"targetType\":[\"app\",\"resource\"],\"targetSubTypes\":[\"pg\",\"web\"]}",
            gson.toJson(manifestAttr(manifest, "deployment", "test", "holder").get("ref")));
        assertEquals("{\"targetType\":[\"resource\",\"role\"]}",
            gson.toJson(manifestAttr(manifest, "app", "web", "uses").get("ref")));
    }

    @Test
    public void anAttributeWithNoFacetWritesNoRefKey() {
        // One "ref" per facet in the core and systems definitions, and none anywhere else.
        String manifest = RegistryManifest.emit(RegistryManifest.defaultLoaderRegistry());
        assertEquals(CORE_FACETS.size() + SYSTEMS_FACETS.size(), manifest.split("\"ref\"", -1).length - 1);
    }

    @Test
    public void singleTypeWithSubtypeKeepsIndefiniteArticle() {
        Result missing = load(model("").replace("permit.rdb: { name: g1, resource: db }",
            "permit.rdb: { name: g1, resource: Missing }"));
        assertEquals(List.of("ERR_REF_UNRESOLVED"), codes(missing));
        assertTrue(missing.errors().get(0).getMessage().contains("does not resolve to a resource.pg."));

        Result wrong = load(model("").replace("permit.rdb: { name: g1, resource: db }",
            "permit.rdb: { name: g1, resource: jobs }"));
        assertEquals(List.of("ERR_REF_WRONG_KIND"), codes(wrong));
        assertTrue(wrong.errors().get(0).getMessage().contains("not a resource.pg."));

        MetaDataLoader core = new MetaDataLoader(LoaderOptions.create(false, false, true),
            MetaDataLoader.SUBTYPE_MANUAL, "vowelRef");
        core.setTypeRegistry(RegistryManifest.defaultLoaderRegistry());
        Result vowel = load(core, """
            metadata.root:
              package: acme
              children:
                - system.software:
                    name: S
                    children:
                      - app.job: { name: j, extracts: NoSuchObj }
            """, MetaDataSource.MetaDataFormat.YAML);
        assertEquals(List.of("ERR_REF_UNRESOLVED"), codes(vowel));
        assertTrue(vowel.errors().get(0).getMessage()
            .contains("does not resolve to an object.entity or an object.projection."));
    }
}
