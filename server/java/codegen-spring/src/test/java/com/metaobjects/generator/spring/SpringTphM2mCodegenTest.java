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
 * FW-8 — M:N traversal routes inside a TPH hierarchy. Before this fix, {@code execute()}
 * skipped every TPH subtype and {@code emitTph()} never consulted {@link SpringM2mSupport}
 * at all, so BOTH a base-declared and a subtype-declared M:N relationship vanished from the
 * generated TPH controller/repository. Neither is a compile error — a route that is never
 * mounted is an absence — which is why the codegen-compile gate (which excludes the
 * controller generator entirely) stayed green while the endpoint 404'd.
 *
 * <p>Model: {@code Auth} (base, {@code @discriminator: type}) declares a hetero M:N
 * {@code tags -> Tag} through {@code AuthTag} — resolved by the base AND, inherited, by
 * every concrete subtype. {@code BridgeAuth} ALSO declares its own directed self-join M:N
 * {@code linkedAuths -> BridgeAuth} through {@code AuthLink} — resolved by Bridge only.
 * {@code CouponAuth} declares no M:N of its own.</p>
 */
public class SpringTphM2mCodegenTest extends SharedRegistryTestBase {

    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    static final String FIXTURE = """
        {
          "metadata.root": { "package": "acme::auth", "children": [
            { "object.entity": { "name": "Auth", "@discriminator": "type", "children": [
                { "source.rdb":   { "@table": "auths" } },
                { "field.long":   { "name": "id" } },
                { "field.enum":   { "name": "type", "@values": ["Bridge", "Coupon"] } },
                { "field.string": { "name": "reference", "@required": true, "@maxLength": 80 } },
                { "relationship.association": { "name": "tags", "@cardinality": "many",
                    "@objectRef": "Tag", "@through": "AuthTag" } },
                { "identity.primary": { "@fields": "id", "@generation": "increment" } }
            ] } },
            { "object.entity": { "name": "BridgeAuth", "extends": "Auth", "@discriminatorValue": "Bridge", "children": [
                { "field.int": { "name": "quantity", "@required": true } },
                { "relationship.association": { "name": "linkedAuths", "@cardinality": "many",
                    "@objectRef": "BridgeAuth", "@through": "AuthLink", "@sourceRefField": "fromAuthId" } }
            ] } },
            { "object.entity": { "name": "CouponAuth", "extends": "Auth", "@discriminatorValue": "Coupon", "children": [
                { "field.decimal": { "name": "couponAmount", "@precision": 10, "@scale": 2 } }
            ] } },
            { "object.entity": { "name": "Tag", "children": [
                { "source.rdb":   { "@table": "tags" } },
                { "field.long":   { "name": "id" } },
                { "field.string": { "name": "name", "@required": true, "@maxLength": 80 } },
                { "identity.primary": { "@fields": "id", "@generation": "increment" } }
            ] } },
            { "object.entity": { "name": "AuthTag", "children": [
                { "source.rdb":         { "@table": "auth_tags" } },
                { "field.long":         { "name": "authId", "@required": true } },
                { "field.long":         { "name": "tagId",  "@required": true } },
                { "identity.primary":   { "@fields": ["authId", "tagId"] } },
                { "identity.reference": { "name": "fkAuth", "@fields": "authId", "@references": "Auth" } },
                { "identity.reference": { "name": "fkTag",  "@fields": "tagId",  "@references": "Tag" } }
            ] } },
            { "object.entity": { "name": "AuthLink", "children": [
                { "source.rdb":         { "@table": "auth_links" } },
                { "field.long":         { "name": "fromAuthId", "@required": true } },
                { "field.long":         { "name": "toAuthId",   "@required": true } },
                { "identity.primary":   { "@fields": ["fromAuthId", "toAuthId"] } },
                { "identity.reference": { "name": "fkFrom", "@fields": "fromAuthId", "@references": "BridgeAuth" } },
                { "identity.reference": { "name": "fkTo",   "@fields": "toAuthId",   "@references": "BridgeAuth" } }
            ] } }
          ] }
        }
        """;

    private MetaDataLoader loadFixture() throws Exception {
        Path workspace = tempFolder.newFolder().toPath();
        return SpringTestFixtures.loadFixture(workspace, "tph-m2m", FIXTURE);
    }

    private String generate(Object generator, MetaDataLoader loader, String relPath) throws Exception {
        Path outDir = tempFolder.newFolder().toPath();
        Map<String, String> args = new HashMap<>();
        args.put("outputDir", outDir.toString());
        ((com.metaobjects.generator.direct.MultiFileDirectGeneratorBase<?>) generator).setArgs(args);
        ((com.metaobjects.generator.direct.MultiFileDirectGeneratorBase<?>) generator).execute(loader);
        Path f = outDir.resolve(relPath);
        assertTrue("expected generated file " + f, Files.exists(f));
        return Files.readString(f);
    }

    // --- repository ----------------------------------------------------

    @Test
    public void repositoryEmitsWholeTableFinderForBaseDeclaredRelation() throws Exception {
        String src = generate(new SpringRepositoryGenerator(), loadFixture(), "acme/auth/AuthRepository.java");
        assertTrue("expected whole-table findTags; saw:\n" + src,
            src.contains("List<TagDto> findTags(Long sourceId, int limit, int offset);"));
    }

    @Test
    public void repositoryEmitsSubtypeScopedFinderForInheritedRelation() throws Exception {
        String src = generate(new SpringRepositoryGenerator(), loadFixture(), "acme/auth/AuthRepository.java");
        assertTrue("expected Bridge-scoped findTagsForBridge; saw:\n" + src,
            src.contains("List<TagDto> findTagsForBridge(Long sourceId, int limit, int offset);"));
        assertTrue("expected Coupon-scoped findTagsForCoupon; saw:\n" + src,
            src.contains("List<TagDto> findTagsForCoupon(Long sourceId, int limit, int offset);"));
    }

    @Test
    public void repositoryEmitsSubtypeScopedFinderForSubtypeOwnRelation() throws Exception {
        String src = generate(new SpringRepositoryGenerator(), loadFixture(), "acme/auth/AuthRepository.java");
        // linkedAuths' @objectRef ("BridgeAuth") is ITSELF a concrete TPH subtype, so this
        // finder also carries the target-subtype gate (FW-8 follow-up) — see
        // repositoryFinderForTphSubtypeTargetGainsTargetSubtypeParam below for the dedicated
        // coverage of that gate; this test's own concern is unchanged (subtype-OWN relation
        // scoping + the Coupon exclusion).
        assertTrue("expected Bridge-scoped findLinkedAuthsForBridge; saw:\n" + src,
            src.contains("List<BridgeAuthDto> findLinkedAuthsForBridge(Long sourceId, String targetSubtype, int limit, int offset);"));
        // linkedAuths is declared on BridgeAuth only — Coupon never resolves it.
        assertFalse("Coupon must not get a linkedAuths finder; saw:\n" + src,
            src.contains("findLinkedAuthsForCoupon"));
    }

    // --- controller ------------------------------------------------------

    @Test
    public void controllerMountsBaseLevelTraversalWithNoDiscriminatorScope() throws Exception {
        String src = generate(new SpringControllerGenerator(), loadFixture(), "acme/auth/AuthController.java");
        assertTrue("expected @GetMapping(\"/{id}/tags\"); saw:\n" + src,
            src.contains("@GetMapping(\"/{id}/tags\")"));
        assertTrue("expected findTags delegate; saw:\n" + src,
            src.contains("public ResponseEntity<?> findTags(@PathVariable Long id, @RequestParam(required = false) String limit, @RequestParam(required = false) String offset)"));
        assertTrue("expected delegation to repository.findTags(id, fetchLimit, actualOffset); saw:\n" + src,
            src.contains("repository.findTags(id, fetchLimit, actualOffset)"));
    }

    @Test
    public void controllerMountsInheritedRelationUnderEachSubtypeSegment() throws Exception {
        String src = generate(new SpringControllerGenerator(), loadFixture(), "acme/auth/AuthController.java");
        assertTrue("expected /bridge/{id}/tags; saw:\n" + src,
            src.contains("@GetMapping(\"/bridge/{id}/tags\")"));
        assertTrue("expected findTagsForBridge delegate; saw:\n" + src,
            src.contains("public ResponseEntity<?> findTagsForBridge(@PathVariable Long id, @RequestParam(required = false) String limit, @RequestParam(required = false) String offset)"));
        assertTrue("expected repository.findTagsForBridge(id, fetchLimit, actualOffset); saw:\n" + src,
            src.contains("repository.findTagsForBridge(id, fetchLimit, actualOffset)"));

        assertTrue("expected /coupon/{id}/tags; saw:\n" + src,
            src.contains("@GetMapping(\"/coupon/{id}/tags\")"));
        assertTrue("expected findTagsForCoupon delegate; saw:\n" + src,
            src.contains("public ResponseEntity<?> findTagsForCoupon(@PathVariable Long id, @RequestParam(required = false) String limit, @RequestParam(required = false) String offset)"));
    }

    @Test
    public void controllerMountsSubtypeOwnRelationOnlyUnderItsOwnSegment() throws Exception {
        String src = generate(new SpringControllerGenerator(), loadFixture(), "acme/auth/AuthController.java");
        assertTrue("expected /bridge/{id}/linkedAuths; saw:\n" + src,
            src.contains("@GetMapping(\"/bridge/{id}/linkedAuths\")"));
        assertTrue("expected findLinkedAuthsForBridge delegate; saw:\n" + src,
            src.contains("public ResponseEntity<?> findLinkedAuthsForBridge(@PathVariable Long id, @RequestParam(required = false) String limit, @RequestParam(required = false) String offset)"));
        // Coupon resolves no linkedAuths relationship — no mount, no finder reference.
        assertFalse("Coupon must not mount /coupon/{id}/linkedAuths; saw:\n" + src,
            src.contains("/coupon/{id}/linkedAuths"));
        assertFalse("Coupon must not reference a linkedAuths finder; saw:\n" + src,
            src.contains("findLinkedAuthsForCoupon"));
    }

    @Test
    public void polymorphicAndPerSubtypeCrudMountsAreStillEmitted() throws Exception {
        String src = generate(new SpringControllerGenerator(), loadFixture(), "acme/auth/AuthController.java");
        assertTrue(src.contains("@GetMapping\n    public ResponseEntity<?> list("));
        assertTrue(src.contains("@GetMapping(\"/bridge\")"));
        assertTrue(src.contains("@GetMapping(\"/coupon\")"));
    }

    // --- target-side TPH gate (FW-8 follow-up) --------------------------
    //
    // linkedAuths' @objectRef is "BridgeAuth" — a CONCRETE TPH subtype of Auth
    // (@discriminatorValue "Bridge"). BridgeAuth's rows physically live in the
    // shared `auths` table, so an unscoped junction traversal cannot itself tell
    // a genuine Bridge target from a same-table Coupon row; Java cannot AND a
    // discriminator into a join it does not write (the interface is
    // consumer-implemented), so the fix widens the finder seam with a
    // build-time-literal `targetSubtype` argument (mirrors the Python
    // `target_subtype` seam widening).

    @Test
    public void repositoryFinderForTphSubtypeTargetGainsTargetSubtypeParam() throws Exception {
        String src = generate(new SpringRepositoryGenerator(), loadFixture(), "acme/auth/AuthRepository.java");
        assertTrue("expected findLinkedAuthsForBridge to carry a targetSubtype param; saw:\n" + src,
            src.contains("List<BridgeAuthDto> findLinkedAuthsForBridge(Long sourceId, String targetSubtype, int limit, int offset);"));
        assertFalse("the bare (no targetSubtype) form must not also leak; saw:\n" + src,
            src.contains("List<BridgeAuthDto> findLinkedAuthsForBridge(Long sourceId, int limit, int offset);"));
    }

    @Test
    public void controllerCallSiteForTphSubtypeTargetPassesTheResolvedDiscriminatorLiteral() throws Exception {
        String src = generate(new SpringControllerGenerator(), loadFixture(), "acme/auth/AuthController.java");
        assertTrue("expected repository.findLinkedAuthsForBridge(id, \"Bridge\", fetchLimit, actualOffset); saw:\n" + src,
            src.contains("repository.findLinkedAuthsForBridge(id, \"Bridge\", fetchLimit, actualOffset)"));
        assertFalse("the unwidened call must not remain; saw:\n" + src,
            src.contains("repository.findLinkedAuthsForBridge(id, fetchLimit, actualOffset)"));
    }

    @Test
    public void nonTphTargetFindersStayUnwidened() throws Exception {
        // Regression guard: tags -> Tag (Tag is NOT a TPH subtype) must stay
        // byte-identical — no targetSubtype param anywhere for this relation name.
        String repoSrc = generate(new SpringRepositoryGenerator(), loadFixture(), "acme/auth/AuthRepository.java");
        assertTrue(repoSrc.contains("List<TagDto> findTags(Long sourceId, int limit, int offset);"));
        assertTrue(repoSrc.contains("List<TagDto> findTagsForBridge(Long sourceId, int limit, int offset);"));
        assertTrue(repoSrc.contains("List<TagDto> findTagsForCoupon(Long sourceId, int limit, int offset);"));
        assertFalse(repoSrc.contains("findTags(Long sourceId, String targetSubtype"));
        assertFalse(repoSrc.contains("findTagsForBridge(Long sourceId, String targetSubtype"));
        assertFalse(repoSrc.contains("findTagsForCoupon(Long sourceId, String targetSubtype"));

        String ctrlSrc = generate(new SpringControllerGenerator(), loadFixture(), "acme/auth/AuthController.java");
        assertTrue(ctrlSrc.contains("repository.findTags(id, fetchLimit, actualOffset)"));
        assertTrue(ctrlSrc.contains("repository.findTagsForBridge(id, fetchLimit, actualOffset)"));
        assertTrue(ctrlSrc.contains("repository.findTagsForCoupon(id, fetchLimit, actualOffset)"));
    }
}
