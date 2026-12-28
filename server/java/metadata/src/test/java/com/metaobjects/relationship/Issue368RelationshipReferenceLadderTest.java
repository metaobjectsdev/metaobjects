package com.metaobjects.relationship;

import com.metaobjects.MetaData;
import com.metaobjects.identity.ReferenceIdentity;
import com.metaobjects.loader.InMemoryStringSource;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.object.MetaObject;
import com.metaobjects.registry.SharedRegistryTestBase;
import org.junit.Test;

import java.util.List;

import static org.junit.Assert.*;

/**
 * Issue #368 — direct unit tests for the reference-resolution ladder
 * ({@link RelationshipReferences}).
 *
 * <p>Java port of the TS reference suite
 * ({@code server/typescript/packages/metadata/test/resolve-relationship-reference.test.ts})
 * and its Python/C# ports — exercises {@link RelationshipReferences#referenceCandidatesFor}
 * / {@link RelationshipReferences#resolveRelationshipReference} directly against a loaded
 * model, rather than only through the loader's error output (see
 * {@link Issue368RelationshipReferenceValidationTest} for the loader-integration tests
 * covering rule (d) / rule (e)).</p>
 */
public class Issue368RelationshipReferenceLadderTest extends SharedRegistryTestBase {

    private MetaDataLoader newTestLoader() {
        return createTestLoader("Issue368RelationshipReferenceLadderTest", java.util.Collections.emptyList());
    }

    private MetaDataLoader loadClean(String json, String id) {
        MetaDataLoader loader = newTestLoader();
        loader.load(List.of(new InMemoryStringSource(json, id)));
        return loader;
    }

    private static final String MATCH_MODEL =
        "{ \"metadata.root\": { \"package\": \"repro\", \"children\": ["
        + "  { \"object.entity\": { \"name\": \"Team\", \"children\": ["
        + "    { \"field.long\": { \"name\": \"id\" } },"
        + "    { \"identity.primary\": { \"name\": \"id\", \"@fields\": \"id\" } } ] } },"
        + "  { \"object.entity\": { \"name\": \"Match\", \"children\": ["
        + "    { \"field.long\": { \"name\": \"id\" } },"
        + "    { \"field.long\": { \"name\": \"homeTeamId\" } },"
        + "    { \"field.long\": { \"name\": \"awayTeamId\" } },"
        + "    { \"identity.primary\": { \"name\": \"id\", \"@fields\": \"id\" } },"
        + "    { \"identity.reference\": { \"name\": \"homeTeamRef\", \"@fields\": \"homeTeamId\", \"@references\": \"Team\" } },"
        + "    { \"relationship.association\": { \"name\": \"homeTeam\", \"@objectRef\": \"Team\", \"@cardinality\": \"one\" } },"
        + "    { \"identity.reference\": { \"name\": \"awayTeamRef\", \"@fields\": \"awayTeamId\", \"@references\": \"Team\" } },"
        + "    { \"relationship.association\": { \"name\": \"awayTeam\", \"@objectRef\": \"Team\", \"@cardinality\": \"one\" } } ] } }"
        + "] } }";

    private MetaObject loadMatch() {
        MetaDataLoader loader = loadClean(MATCH_MODEL, "match.json");
        assertTrue(loader.getErrors().isEmpty());
        return (MetaObject) loader.getRoot().getChildOfType("object", "repro::Match");
    }

    private static MetaObject teamOf(MetaObject holder) {
        return ((com.metaobjects.MetaRoot) holder.getParent()).findObject("repro::Team");
    }

    @Test
    public void enumeratesEveryCandidateReferenceForTheTarget() {
        MetaObject match = loadMatch();
        List<ReferenceIdentity> candidates = RelationshipReferences.referenceCandidatesFor(match, teamOf(match));
        assertEquals(2, candidates.size());
        assertEquals("homeTeamRef", candidates.get(0).getShortName());
        assertEquals("awayTeamRef", candidates.get(1).getShortName());
    }

    @Test
    public void namePairingResolvesEachAssociationToItsOwnReference() {
        MetaObject match = loadMatch();
        assertEquals("homeTeamRef",
            RelationshipReferences.resolveRelationshipReference(match, "homeTeam", teamOf(match), null).getShortName());
        assertEquals("awayTeamRef",
            RelationshipReferences.resolveRelationshipReference(match, "awayTeam", teamOf(match), null).getShortName());
    }

    @Test
    public void sourceRefFieldWinsOverNamePairing() {
        MetaObject match = loadMatch();
        assertEquals("awayTeamRef",
            RelationshipReferences.resolveRelationshipReference(match, "homeTeam", teamOf(match), "awayTeamId")
                .getShortName());
    }

    @Test
    public void sourceRefFieldMissShortCircuitsRatherThanFallingThroughToNamePairing() {
        // #368 ladder step 2: a declared @sourceRefField that matches NOTHING must
        // return null -- it must NOT fall through to step 3 (name-pairing), even
        // though "homeTeam" would otherwise pair cleanly with "homeTeamRef".
        MetaObject match = loadMatch();
        assertNull(RelationshipReferences.resolveRelationshipReference(match, "homeTeam", teamOf(match), "doesNotExist"));
    }

    @Test
    public void aSingleCandidateResolvesRegardlessOfName() {
        String doc =
            "{ \"metadata.root\": { \"package\": \"repro\", \"children\": ["
            + "  { \"object.entity\": { \"name\": \"Team\", \"children\": ["
            + "    { \"field.long\": { \"name\": \"id\" } },"
            + "    { \"identity.primary\": { \"name\": \"id\", \"@fields\": \"id\" } } ] } },"
            + "  { \"object.entity\": { \"name\": \"Match\", \"children\": ["
            + "    { \"field.long\": { \"name\": \"id\" } },"
            + "    { \"field.long\": { \"name\": \"winnerFk\" } },"
            + "    { \"identity.primary\": { \"name\": \"id\", \"@fields\": \"id\" } },"
            + "    { \"identity.reference\": { \"name\": \"anythingAtAll\", \"@fields\": \"winnerFk\", \"@references\": \"Team\" } },"
            + "    { \"relationship.association\": { \"name\": \"champion\", \"@objectRef\": \"Team\", \"@cardinality\": \"one\" } } ] } }"
            + "] } }";
        MetaDataLoader loader = loadClean(doc, "single-candidate.json");
        assertTrue(loader.getErrors().isEmpty());
        MetaObject match = (MetaObject) loader.getRoot().getChildOfType("object", "repro::Match");
        assertEquals("anythingAtAll",
            RelationshipReferences.resolveRelationshipReference(match, "champion", teamOf(match), null).getShortName());
    }

    @Test
    public void unpairableNamesReturnNullRatherThanGuessing() {
        // #368 rule (e) flags this fixture as a load error -- it's the exact
        // ambiguity the ladder returning null exists to surface. The loader throws;
        // catch it and assert the ladder's return value directly against the
        // already-loaded (partially-validated) root.
        String doc =
            "{ \"metadata.root\": { \"package\": \"repro\", \"children\": ["
            + "  { \"object.entity\": { \"name\": \"Team\", \"children\": ["
            + "    { \"field.long\": { \"name\": \"id\" } },"
            + "    { \"identity.primary\": { \"name\": \"id\", \"@fields\": \"id\" } } ] } },"
            + "  { \"object.entity\": { \"name\": \"Match\", \"children\": ["
            + "    { \"field.long\": { \"name\": \"id\" } },"
            + "    { \"field.long\": { \"name\": \"alphaFk\" } },"
            + "    { \"field.long\": { \"name\": \"betaFk\" } },"
            + "    { \"identity.primary\": { \"name\": \"id\", \"@fields\": \"id\" } },"
            + "    { \"identity.reference\": { \"name\": \"alphaRef\", \"@fields\": \"alphaFk\", \"@references\": \"Team\" } },"
            + "    { \"identity.reference\": { \"name\": \"betaRef\", \"@fields\": \"betaFk\", \"@references\": \"Team\" } },"
            + "    { \"relationship.association\": { \"name\": \"winner\", \"@objectRef\": \"Team\", \"@cardinality\": \"one\" } } ] } }"
            + "] } }";
        MetaDataLoader loader = newTestLoader();
        try {
            loader.load(List.of(new InMemoryStringSource(doc, "unpairable.json")));
            fail("Expected the load to fail with an ambiguity error");
        } catch (com.metaobjects.MetaDataException expected) {
            // expected -- rule (e) rejects this model
        }
        MetaObject match = (MetaObject) loader.getRoot().getChildOfType("object", "repro::Match");
        assertNull(RelationshipReferences.resolveRelationshipReference(match, "winner", teamOf(match), null));
    }

    @Test
    public void suffixStrippingNeverAppliesToTheRelationshipName() {
        // "valid" must NOT be stripped to "val" and pair with valRef.
        String doc =
            "{ \"metadata.root\": { \"package\": \"repro\", \"children\": ["
            + "  { \"object.entity\": { \"name\": \"Team\", \"children\": ["
            + "    { \"field.long\": { \"name\": \"id\" } },"
            + "    { \"identity.primary\": { \"name\": \"id\", \"@fields\": \"id\" } } ] } },"
            + "  { \"object.entity\": { \"name\": \"Match\", \"children\": ["
            + "    { \"field.long\": { \"name\": \"id\" } },"
            + "    { \"field.long\": { \"name\": \"valFk\" } },"
            + "    { \"field.long\": { \"name\": \"otherFk\" } },"
            + "    { \"identity.primary\": { \"name\": \"id\", \"@fields\": \"id\" } },"
            + "    { \"identity.reference\": { \"name\": \"valRef\", \"@fields\": \"valFk\", \"@references\": \"Team\" } },"
            + "    { \"identity.reference\": { \"name\": \"otherRef\", \"@fields\": \"otherFk\", \"@references\": \"Team\" } },"
            + "    { \"relationship.association\": { \"name\": \"valid\", \"@objectRef\": \"Team\", \"@cardinality\": \"one\" } } ] } }"
            + "] } }";
        MetaDataLoader loader = newTestLoader();
        try {
            loader.load(List.of(new InMemoryStringSource(doc, "valid-valref.json")));
            fail("Expected the load to fail with an ambiguity error");
        } catch (com.metaobjects.MetaDataException expected) {
            // expected -- "valid" must not pair with "valRef"
        }
        MetaObject match = (MetaObject) loader.getRoot().getChildOfType("object", "repro::Match");
        assertNull(RelationshipReferences.resolveRelationshipReference(match, "valid", teamOf(match), null));
    }

    @Test
    public void compositeThreePartKeyPicksLaterColumnAndRefusesSharedColumn() {
        String doc =
            "{ \"metadata.root\": { \"package\": \"repro\", \"children\": ["
            + "  { \"object.entity\": { \"name\": \"Hub\", \"children\": ["
            + "    { \"field.long\": { \"name\": \"tenantId\" } },"
            + "    { \"field.long\": { \"name\": \"regionId\" } },"
            + "    { \"field.string\": { \"name\": \"hubCode\" } },"
            + "    { \"identity.primary\": { \"name\": \"pk\", \"@fields\": [\"tenantId\", \"regionId\", \"hubCode\"] } } ] } },"
            + "  { \"object.entity\": { \"name\": \"Shipment\", \"children\": ["
            + "    { \"field.long\": { \"name\": \"id\" } },"
            + "    { \"field.long\": { \"name\": \"tenantId\" } },"
            + "    { \"field.long\": { \"name\": \"regionId\" } },"
            + "    { \"field.string\": { \"name\": \"originCode\" } },"
            + "    { \"field.string\": { \"name\": \"destCode\" } },"
            + "    { \"identity.primary\": { \"name\": \"pk\", \"@fields\": [\"id\"] } },"
            + "    { \"identity.reference\": { \"name\": \"originRef\", \"@fields\": [\"tenantId\", \"regionId\", \"originCode\"], \"@references\": \"Hub\" } },"
            + "    { \"identity.reference\": { \"name\": \"destRef\", \"@fields\": [\"tenantId\", \"regionId\", \"destCode\"], \"@references\": \"Hub\" } },"
            + "    { \"relationship.association\": { \"name\": \"departure\", \"@objectRef\": \"Hub\", \"@cardinality\": \"one\", \"@sourceRefField\": \"originCode\" } },"
            + "    { \"relationship.association\": { \"name\": \"origin\", \"@objectRef\": \"Hub\", \"@cardinality\": \"one\", \"@sourceRefField\": \"regionId\" } } ] } }"
            + "] } }";
        MetaDataLoader loader = newTestLoader();
        try {
            loader.load(List.of(new InMemoryStringSource(doc, "composite-hub.json")));
            fail("Expected ambiguous shared column to fail load");
        } catch (com.metaobjects.MetaDataException expected) {
            String msg = expected.getMessage();
            assertTrue(msg, msg.contains("originRef(tenantId, regionId, originCode)"));
            assertTrue(msg, msg.contains("destRef(tenantId, regionId, destCode)"));
            assertTrue(msg, msg.contains("only one of them"));
        }
        MetaObject shipment = (MetaObject) loader.getRoot().getChildOfType("object", "repro::Shipment");
        MetaObject hub = (MetaObject) loader.getRoot().getChildOfType("object", "repro::Hub");
        assertEquals("originRef",
            RelationshipReferences.resolveRelationshipReference(shipment, "departure", hub, "originCode").getShortName());
        assertEquals("destRef",
            RelationshipReferences.resolveRelationshipReference(shipment, "arrival", hub, "destCode").getShortName());
        assertNull(RelationshipReferences.resolveRelationshipReference(shipment, "origin", hub, "regionId"));
        assertNull(RelationshipReferences.resolveRelationshipReference(shipment, "origin", hub, "tenantId"));
    }

    @Test
    public void compositeDirectedM2mPicksLaterColumnAndRefusesSharedColumn() {
        String validDoc =
            "{ \"metadata.root\": { \"package\": \"repro\", \"children\": ["
            + "  { \"object.entity\": { \"name\": \"Vertex\", \"children\": ["
            + "    { \"field.long\": { \"name\": \"tenantId\" } },"
            + "    { \"field.long\": { \"name\": \"vertexId\" } },"
            + "    { \"identity.primary\": { \"name\": \"pk\", \"@fields\": [\"tenantId\", \"vertexId\"] } },"
            + "    { \"relationship.association\": { \"name\": \"outgoing\", \"@cardinality\": \"many\", \"@objectRef\": \"Vertex\", \"@through\": \"Edge\", \"@sourceRefField\": \"fromVertexId\" } } ] } },"
            + "  { \"object.entity\": { \"name\": \"Edge\", \"children\": ["
            + "    { \"field.long\": { \"name\": \"tenantId\" } },"
            + "    { \"field.long\": { \"name\": \"fromVertexId\" } },"
            + "    { \"field.long\": { \"name\": \"toVertexId\" } },"
            + "    { \"identity.primary\": { \"name\": \"pk\", \"@fields\": [\"tenantId\", \"fromVertexId\", \"toVertexId\"] } },"
            + "    { \"identity.reference\": { \"name\": \"fromRef\", \"@fields\": [\"tenantId\", \"fromVertexId\"], \"@references\": \"Vertex\" } },"
            + "    { \"identity.reference\": { \"name\": \"toRef\", \"@fields\": [\"tenantId\", \"toVertexId\"], \"@references\": \"Vertex\" } } ] } }"
            + "] } }";
        MetaDataLoader okLoader = newTestLoader();
        okLoader.load(List.of(new InMemoryStringSource(validDoc, "m2m-ok.json")));
        MetaObject vertex = (MetaObject) okLoader.getRoot().getChildOfType("object", "repro::Vertex");
        MetaRelationship rel = vertex.getRelationships().iterator().next();
        M2MFields.M2MReferences refs = M2MFields.deriveReferences(rel, vertex, okLoader.getRoot());
        assertEquals("fromRef", refs.source().getShortName());
        assertEquals("toRef", refs.target().getShortName());

        MetaDataLoader badLoader = newTestLoader();
        try {
            badLoader.load(List.of(new InMemoryStringSource(
                validDoc.replace("\"@sourceRefField\": \"fromVertexId\"", "\"@sourceRefField\": \"tenantId\""),
                "m2m-bad.json")));
            fail("Expected ambiguous M:N @sourceRefField to fail load");
        } catch (com.metaobjects.MetaDataException expected) {
            String msg = expected.getMessage();
            assertTrue(msg, msg.contains("fromRef(tenantId, fromVertexId)"));
            assertTrue(msg, msg.contains("toRef(tenantId, toVertexId)"));
            assertTrue(msg, msg.contains("only one of them"));
        }
    }
}
