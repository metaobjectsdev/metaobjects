package com.metaobjects.loader.validation;

import com.metaobjects.MetaDataException;
import com.metaobjects.loader.InMemoryStringSource;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.registry.SharedRegistryTestBase;
import com.metaobjects.registry.TypeDefinition;
import com.metaobjects.validation.ValidationError;
import org.junit.Test;

import java.util.Collections;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

/**
 * Phase 2 proof (JVM): validation is now DERIVED FROM THE TYPE REGISTRY — each type's
 * cross-references live on its {@link TypeDefinition} (config-on-the-type), and the loader's
 * registry-derived walk enforces them. This is the Java realization of "validation is part
 * of the type's registration." (Registering a brand-new downstream TYPE with its own
 * validation rides in on the same mechanism — composed via setTypeRegistry — and is proven
 * end-to-end by the TS slice.)
 */
public class DownstreamValidationTest extends SharedRegistryTestBase {

    private MetaDataLoader newLoader() {
        return createTestLoader("DownstreamValidation", Collections.emptyList());
    }

    @Test
    public void coreCrossReferencesLiveOnTheirDefinitionAttributes() {
        // The core references are reference facets in spec/metamodel/*.json, carried by the
        // attribute's requirement on the type's registration — not hardcoded in a pass.
        com.metaobjects.registry.MetaDataRegistry loaderRegistry =
            com.metaobjects.registry.RegistryManifest.defaultLoaderRegistry();
        TypeDefinition rel = loaderRegistry.getTypeDefinition("relationship", "composition");
        assertNotNull("relationship.composition is registered", rel);
        assertNotNull("relationship.composition declares its @objectRef cross-reference",
            rel.getChildRequirement("objectRef").getRef());
        assertEquals("ERR_INVALID_RELATIONSHIP", rel.getChildRequirement("objectRef").getRef().errorCode());

        TypeDefinition idRef = loaderRegistry.getTypeDefinition("identity", "reference");
        assertNotNull("identity.reference is registered", idRef);
        assertNotNull("identity.reference declares its @references cross-reference",
            idRef.getChildRequirement("references").getRef());
        assertTrue("identity.reference resolves the entity segment of a dotted path",
            idRef.getChildRequirement("references").getRef().fieldPath());
    }

    @Test
    public void derivedValidationCatchesADanglingObjectRef() {
        // End-to-end: the loader derives validation from the registry and enforces the
        // declared @objectRef descriptor.
        String bad =
            "{ \"metadata.root\": { \"package\": \"app\", \"children\": [" +
            "  { \"object.entity\": { \"name\": \"Author\", \"children\": [" +
            "    { \"field.long\": { \"name\": \"id\" } }," +
            "    { \"relationship.composition\": { \"name\": \"posts\", \"@objectRef\": \"NoSuch\", \"@cardinality\": \"many\" } }," +
            "    { \"identity.primary\": { \"@fields\": \"id\" } }" +
            "  ] } }" +
            "] } }";
        try {
            newLoader().load(List.of(new InMemoryStringSource(bad, "bad.json")));
            org.junit.Assert.fail("expected a dangling-objectRef load error");
        } catch (Exception ex) {
            String msg = ex.getMessage() + (ex.getCause() != null ? ex.getCause().getMessage() : "");
            assertTrue("expected ERR_INVALID_RELATIONSHIP, got: " + msg,
                msg.contains("does not resolve") || msg.contains("ERR_INVALID_RELATIONSHIP"));
        }
    }

    @Test
    public void reportsEveryDanglingReferenceNotJustTheFirst() {
        // Drift UX: a model with TWO broken object references reports BOTH in one load,
        // rather than stopping at the first. The loader records all-but-last via addError()
        // and throws the last, so the full set is getErrors() + the thrown exception — the
        // same merge the conformance harness uses.
        String bad =
            "{ \"metadata.root\": { \"package\": \"app\", \"children\": [" +
            "  { \"object.entity\": { \"name\": \"Author\", \"children\": [" +
            "    { \"field.long\": { \"name\": \"id\" } }," +
            "    { \"relationship.composition\": { \"name\": \"posts\", \"@objectRef\": \"NoSuchA\", \"@cardinality\": \"many\" } }," +
            "    { \"relationship.composition\": { \"name\": \"tags\", \"@objectRef\": \"NoSuchB\", \"@cardinality\": \"many\" } }," +
            "    { \"identity.primary\": { \"@fields\": \"id\" } }" +
            "  ] } }" +
            "] } }";
        MetaDataLoader loader = newLoader();
        MetaDataException thrown = null;
        try {
            loader.load(List.of(new InMemoryStringSource(bad, "bad2.json")));
            org.junit.Assert.fail("expected a dangling-objectRef load error");
        } catch (MetaDataException ex) {
            thrown = ex;
        }
        StringBuilder all = new StringBuilder(thrown.getMessage());
        for (MetaDataException recorded : loader.getErrors()) all.append("\n").append(recorded.getMessage());
        String msg = all.toString();
        assertEquals("both dangling references reported (1 recorded + 1 thrown)",
            1, loader.getErrors().size());
        assertTrue("first dangling ref present: " + msg, msg.contains("NoSuchA"));
        assertTrue("second dangling ref present: " + msg, msg.contains("NoSuchB"));
    }

    @Test
    public void runReadsTheValidatorFromTheTypeDefinition() {
        // A valid model parses; the registry-derived run (reading TypeDefinition references +
        // validators) produces no errors for it — confirming the derivation path is live.
        String good =
            "{ \"metadata.root\": { \"package\": \"app\", \"children\": [" +
            "  { \"object.entity\": { \"name\": \"Author\", \"children\": [" +
            "    { \"field.long\": { \"name\": \"id\" } }," +
            "    { \"relationship.composition\": { \"name\": \"posts\", \"@objectRef\": \"Post\", \"@cardinality\": \"many\" } }," +
            "    { \"identity.primary\": { \"@fields\": \"id\" } }" +
            "  ] } }," +
            "  { \"object.entity\": { \"name\": \"Post\", \"children\": [" +
            "    { \"field.long\": { \"name\": \"id\" } }," +
            "    { \"identity.primary\": { \"@fields\": \"id\" } }" +
            "  ] } }" +
            "] } }";
        MetaDataLoader loader = newLoader();
        loader.load(List.of(new InMemoryStringSource(good, "good.json")));
        List<ValidationError> errors =
            RegisteredValidation.run(loader.getRoot(), loader.getTypeRegistry());
        assertTrue("valid model yields no registry-derived errors: " + errors, errors.isEmpty());
    }
}
