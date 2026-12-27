package com.metaobjects.library;

import com.metaobjects.identity.SecondaryIdentity;
import com.metaobjects.loader.MetaDataLoader;
import com.metaobjects.object.MetaObject;
import com.metaobjects.relationship.M2MFields;
import org.junit.Test;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

/**
 * #332 — the Java port can load the MetaObjects-shipped library packages, so
 * {@code extends: "metaobjects::ai::LlmCallBase"} resolves.
 *
 * <p>The port shipped {@code LlmTraceHelperGenerator} with no way to load the metadata that
 * generator exists to consume: no {@code libraries} loader option and no embed. A generator
 * shipped without its input. Its tests stayed green only by declaring a bespoke
 * {@code LlmCallBase} inline under a different package — the bypass ADR-0024 already named
 * — which is how a port can ship a generator it cannot feed and never notice.</p>
 *
 * <p>The NEGATIVE arm is the half that proves the opt-in is doing the work: without it the
 * same model must still fail. A positive-only test keeps passing if the library is quietly
 * made unconditional, which would put its top-level nodes into the model — and the
 * generated output — of every project that never asked for one.</p>
 */
public class LibraryLoadTest {

    private static final String MODEL = String.join("\n",
        "{",
        "  \"metadata.root\": {",
        "    \"package\": \"acme::trace\",",
        "    \"children\": [",
        "      { \"object.entity\": {",
        "          \"name\": \"AgentCall\",",
        "          \"extends\": \"metaobjects::ai::LlmCallBase\",",
        "          \"children\": [",
        "            { \"source.rdb\": { \"@table\": \"agent_call\" } },",
        "            { \"identity.primary\": { \"name\": \"pk\", \"@fields\": [\"spanId\"] } }",
        "          ]",
        "      } }",
        "    ]",
        "  }",
        "}");

    private Path writeModel() throws IOException {
        Path dir = Files.createTempDirectory("mo-library-load-");
        Files.write(dir.resolve("trace.json"), MODEL.getBytes(StandardCharsets.UTF_8));
        return dir;
    }

    @Test
    public void librariesOptInMakesTheShippedBaseResolvable() throws IOException {
        Path dir = writeModel();
        MetaDataLoader loader = MetaDataLoader.fromDirectory(
            "library-load-positive", dir, new com.metaobjects.loader.DirectorySource.Options(),
            Collections.singletonList("ai"));

        // The library's own nodes are in the model...
        MetaObject base = loader.getMetaObjectByName("metaobjects::ai::LlmCallBase");
        assertNotNull("the shipped abstract base must load", base);

        // ...and the project's entity resolves its super against them, inheriting the fields.
        MetaObject agentCall = loader.getMetaObjectByName("acme::trace::AgentCall");
        assertNotNull("the project entity must load", agentCall);
        assertNotNull("traceId is inherited through extends, not declared here",
            agentCall.getMetaField("traceId"));
        assertTrue("no load errors expected", loader.getErrors().isEmpty());
    }

    @Test
    public void withoutTheOptInTheSameModelDoesNotResolve() throws IOException {
        Path dir = writeModel();
        MetaDataLoader loader = null;
        String failure = null;
        try {
            loader = MetaDataLoader.fromDirectory(
                "library-load-negative", dir, new com.metaobjects.loader.DirectorySource.Options());
        } catch (RuntimeException expected) {
            // The whole chain: the loader wraps the real diagnostic in a "Failed to load
            // from directory <path>" envelope that names nothing, so asserting on the top
            // message alone would prove only that SOMETHING went wrong.
            StringBuilder sb = new StringBuilder();
            for (Throwable t = expected; t != null; t = t.getCause()) {
                sb.append(t.getMessage()).append('\n');
            }
            failure = sb.toString();
        }
        if (loader != null) {
            assertNull("the shipped base must NOT be present without the opt-in",
                loader.getMetaObjectByName("metaobjects::ai::LlmCallBase"));
            assertFalse("an unresolved super must be reported, not silently accepted",
                loader.getErrors().isEmpty());
            failure = loader.getErrors().toString();
        }
        // Named, not merely non-empty: a bare "it failed" assertion would pass if the model
        // failed for any unrelated reason, which would make this arm prove nothing about
        // whether the opt-in is what supplies the base.
        assertTrue("the failure must name the unresolved library super, got: " + failure,
            failure != null && failure.contains("LlmCallBase"));
    }

    private static MetaDataLoader loadIam(String permission) throws IOException {
        return loadIam(permission, "iam/db");
    }

    private static MetaDataLoader loadIam(String permission, String layer) throws IOException {
        Path dir = Files.createTempDirectory("mo-library-load-");
        Files.write(dir.resolve("app.json"), String.join("\n",
            "{ \"metadata.root\": { \"package\": \"acme::purchasing\", \"children\": [",
            "  { \"api.operational\": { \"name\": \"Purchasing\", \"children\": [",
            "    { \"operation.command\": { \"name\": \"approve\", \"@permission\": \"" + permission + "\" } }",
            "  ] } }",
            "] } }").getBytes(StandardCharsets.UTF_8));
        return MetaDataLoader.fromDirectory("library-load-iam", dir,
            new com.metaobjects.loader.DirectorySource.Options(), Collections.singletonList(layer));
    }

    private static MetaObject iam(MetaDataLoader loader, String name) {
        return loader.getMetaObjectByName("metaobjects::iam::" + name);
    }

    @Test
    public void iamDocumentsAPermissionKeyThatPermissionAccepts() throws IOException {
        MetaDataLoader loader = loadIam("purchasing.approve");
        assertTrue("no load errors expected: " + loader.getErrors(), loader.getErrors().isEmpty());
        String description = iam(loader, "Permission").getMetaField("key").getMetaAttr("description").getValueAsString();
        assertTrue(description, description.contains("such as `purchasing.approve`"));
        // The colon form is refused, so the clean load above is not vacuous.
        boolean refused;
        try {
            refused = !loadIam("purchasing:approve").getErrors().isEmpty();
        } catch (RuntimeException expected) {
            refused = true;
        }
        assertTrue("a colon key must be refused", refused);
    }

    @Test
    public void iamGroupAndRoleKeysBelongToAnOrganisation() throws IOException {
        MetaDataLoader loader = loadIam("purchasing.approve");
        assertEquals(Collections.singletonList("uqGroupKey[organisationId, key]"), secondaryKeys(iam(loader, "Group")));
        assertEquals(
            Arrays.asList("uqRoleKey[organisationId, key]", "uqBuiltInRoleKey[key] organisation_id IS NULL"),
            secondaryKeys(iam(loader, "Role")));
    }

    private static List<String> secondaryKeys(MetaObject entity) {
        List<String> keys = new java.util.ArrayList<>();
        for (SecondaryIdentity key : entity.getSecondaryIdentities()) {
            String where = key.hasMetaAttr(SecondaryIdentity.ATTR_WHERE)
                ? " " + key.getMetaAttr(SecondaryIdentity.ATTR_WHERE).getValueAsString() : "";
            keys.add(key.getShortName() + key.getFields() + where);
        }
        return keys;
    }

    @Test
    public void iamMembershipWithStatusAndSourceIsStillAJunction() throws IOException {
        MetaDataLoader loader = loadIam("purchasing.approve");
        MetaObject member = iam(loader, "GroupMember");
        assertEquals("active", member.getMetaField("status").getMetaAttr("default").getValueAsString());
        assertEquals("manual", member.getMetaField("source").getMetaAttr("default").getValueAsString());
        for (String name : Arrays.asList("status", "source")) {
            assertEquals("true", member.getMetaField(name).getMetaAttr("required").getValueAsString());
        }
        MetaObject user = iam(loader, "User");
        M2MFields derived = M2MFields.derive(user.getRelationship("groups"), user, loader.getRoot());
        assertEquals("userId", derived.getSourceField());
        assertEquals("groupId", derived.getTargetField());
    }

    @Test
    public void iamSignInLayersAddSixRecordsThatHoldOnlyATokenHash() throws IOException {
        for (String[] pair : new String[][] {{"iam", "iam/signin"}, {"iam/db", "iam/signin-db"}}) {
            Map<String, List<String>> before = members(loadIam("purchasing.approve", pair[0]));
            Map<String, List<String>> after = members(loadIam("purchasing.approve", pair[1]));
            before.forEach((name, members) -> assertEquals(pair[1] + " changed " + name, members, after.get(name)));
            List<String> added = new java.util.ArrayList<>(after.keySet());
            added.removeAll(before.keySet());
            assertEquals(
                Arrays.asList("ApiToken", "EmailDomain", "Invitation", "Session", "SignInConnection", "UserIdentity"),
                added);
            for (String name : Arrays.asList("ApiToken", "Invitation", "Session")) {
                List<String> tokenFields = new java.util.ArrayList<>(after.get(name));
                tokenFields.removeIf(member -> !member.startsWith("token"));
                assertEquals(name, Arrays.asList("tokenHash", "tokenPrefix"), tokenFields);
            }
        }
    }

    /** {@code audit} alone says nothing about storage; {@code audit/db} adds one table and the
     *  read-only view over it. Neither references another library. */
    @Test
    public void auditIsOneTableAndTheViewPeopleReadItThrough() throws IOException {
        for (String layer : Arrays.asList("audit", "audit/db")) {
            MetaDataLoader loader = loadIam("purchasing.approve", layer);
            assertTrue("no load errors expected: " + loader.getErrors(), loader.getErrors().isEmpty());
            List<String> objects = new java.util.ArrayList<>();
            for (MetaObject object : loader.getChildren(MetaObject.class)) {
                objects.add(object.getShortName());
                List<String> fields = new java.util.ArrayList<>();
                object.getMetaFields().forEach(field -> fields.add(field.getShortName()));
                assertEquals(Arrays.asList("id", "occurredAt", "actorKind", "actorId", "organisationId", "objectName",
                    "recordKey", "action", "operation", "valuesBefore", "valuesAfter", "reason"), fields);
                long sources = object.getChildren().stream().filter(c -> "source".equals(c.getType())).count();
                assertEquals(layer, layer.endsWith("/db") ? 1 : 0, sources);
                assertTrue(object.getChildren().stream().noneMatch(c -> "reference".equals(c.getSubType())));
            }
            assertEquals(Arrays.asList("AuditEntry", "AuditRecord"), objects);
        }
    }

    /** {@code timers} declares TimerQuestion, TimerRow and the GET /timers query with permission
     *  {@code timers.read}, and declares no storage source. */
    @Test
    public void timersDeclaresQuestionRowAndGuardedReadQuery() throws IOException {
        MetaDataLoader loader = loadIam("purchasing.approve", "timers");
        assertTrue("no load errors expected: " + loader.getErrors(), loader.getErrors().isEmpty());
        List<String> objects = new java.util.ArrayList<>();
        for (MetaObject object : loader.getChildren(MetaObject.class)) {
            objects.add(object.getShortName());
            long sources = object.getChildren().stream().filter(c -> "source".equals(c.getType())).count();
            assertEquals(0, sources);
            List<String> fields = new java.util.ArrayList<>();
            object.getMetaFields().forEach(field -> fields.add(field.getShortName()));
            if ("TimerQuestion".equals(object.getShortName())) {
                assertEquals(Arrays.asList("includeZero", "slowerThanMs", "minCalls", "changedSince", "top"), fields);
            } else if ("TimerRow".equals(object.getShortName())) {
                assertEquals(Arrays.asList("name", "kind", "calls", "failed", "totalMs", "p50Ms", "p95Ms", "maxMs"), fields);
            }
        }
        assertEquals(Arrays.asList("TimerQuestion", "TimerRow"), objects);
        boolean hasTimersOp = loader.getChildren().stream()
            .filter(c -> "api".equals(c.getType()) && "operational".equals(c.getSubType()) && "Timers".equals(c.getShortName()))
            .flatMap(api -> api.getChildren().stream())
            .anyMatch(op -> "operation".equals(op.getType()) && "query".equals(op.getSubType())
                && "timers".equals(op.getShortName())
                && op.hasMetaAttr("permission")
                && "timers.read".equals(op.getMetaAttr("permission").getValueAsString()));
        assertTrue("expected Timers.timers query with permission timers.read", hasTimersOp);
    }

    /** Each object's child names, by the object's short name. */
    private static Map<String, List<String>> members(MetaDataLoader loader) {
        assertTrue("no load errors expected: " + loader.getErrors(), loader.getErrors().isEmpty());
        Map<String, List<String>> out = new java.util.TreeMap<>();
        for (MetaObject object : loader.getChildren(MetaObject.class)) {
            List<String> names = new java.util.ArrayList<>();
            object.getChildren().forEach(child -> names.add(child.getShortName()));
            out.put(object.getShortName(), names);
        }
        return out;
    }

    @Test
    public void anUnknownPackageContributesNoSourcesAndIsNotAnError() {
        // The cross-port contract for the PROGRAMMATIC door. A caller asking for a package
        // this version does not ship must still be able to load its own metadata; the
        // callers that read the name from a human (the Maven mojo) validate first.
        assertTrue(LibrarySources.librarySources(Arrays.asList("nosuchpackage")).isEmpty());
        assertTrue(LibrarySources.librarySources(null).isEmpty());
    }

    @Test
    public void knownPackagesNamesWhatThisBuildShips() {
        List<String> known = LibrarySources.knownPackages();
        assertTrue("the ai package ships", known.contains("ai"));
        assertEquals("sorted, so a diagnostic listing them is stable",
            new java.util.TreeSet<>(known).stream().collect(java.util.stream.Collectors.toList()),
            known);
    }

    /**
     * {@code libraryPackages()} decides whether a requirement came from a shipped library, and
     * so whether object coverage is measured at all. It is read from the embedded manifests;
     * this holds it to exactly the packages of the manifests the repository ships under
     * {@code library/<name>/library.json}.
     */
    @Test
    public void libraryPackagesIsExactlyThePackagesOfTheShippedManifests() throws IOException {
        Path libraryDir = repoLibraryDir();
        java.util.Set<String> expected = new java.util.TreeSet<>();
        int manifests = 0;
        try (java.util.stream.Stream<Path> libraries = Files.list(libraryDir)) {
            for (Path library : (Iterable<Path>) libraries::iterator) {
                Path manifest = library.resolve("library.json");
                if (!Files.isRegularFile(manifest)) continue;
                manifests++;
                com.google.gson.JsonParser.parseString(new String(Files.readAllBytes(manifest), StandardCharsets.UTF_8))
                    .getAsJsonObject().getAsJsonArray("packages")
                    .forEach(p -> expected.add(p.getAsString()));
            }
        }
        assertTrue("no library manifest under " + libraryDir, manifests > 0);
        assertFalse("a manifest that declares no package would make this vacuous", expected.isEmpty());
        assertEquals(expected, LibrarySources.libraryPackages());
    }

    private static Path repoLibraryDir() {
        for (Path p = java.nio.file.Paths.get("").toAbsolutePath(); p != null; p = p.getParent()) {
            if (Files.isDirectory(p.resolve("library")) && Files.isDirectory(p.resolve("server"))) {
                return p.resolve("library");
            }
        }
        throw new IllegalStateException("repo-root library/ directory not found");
    }

    /**
     * The freshness gate: the embed must equal the canonical tree byte for byte.
     *
     * <p>Skipped when the repo-root {@code library/} tree is unreachable — that is the
     * published-jar case, where there is nothing to compare against. In a checkout, which is
     * where this test actually runs, the comparison is live.</p>
     */
    @Test
    public void theEmbedIsByteIdenticalToTheCanonicalTree() {
        for (Map.Entry<String, String> e : EmbeddedLibrary.CONTENT.entrySet()) {
            String onDisk;
            try {
                onDisk = LibrarySources.onDiskContent(e.getKey());
            } catch (IOException io) {
                throw new UncheckedIOException(io);
            }
            if (onDisk == null) continue; // not a checkout — nothing to compare
            assertEquals(
                "EmbeddedLibrary is stale for ref \"" + e.getKey()
                    + "\" — run: bun run scripts/generate-embedded-library.ts",
                onDisk, e.getValue());
        }
    }
}
