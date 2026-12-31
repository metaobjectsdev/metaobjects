package com.metaobjects.mojo;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.metaobjects.agentcontext.AgentContextScaffold;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.stream.Stream;
import com.metaobjects.testsupport.Proof;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

/**
 * {@code metaobjects:agent-docs} writes the shipped agent files itself, for Java and Kotlin.
 *
 * <p>The contract is {@code agent-context-shipped/README.md}; the reference is Python's
 * {@code tests/unit/test_agent_docs.py}. Every case of {@code fixtures/agent-context-conformance/}
 * (any port can write any stack) and of {@code fixtures/agent-pages-pointer/} is reproduced byte
 * for byte.
 */
public class AgentDocsWriterTest {

    private static final String RELEASE = "1.3.0";

    @Rule
    public TemporaryFolder tmp = new TemporaryFolder();

    private static Path repoRoot() {
        Path dir = Path.of("").toAbsolutePath();
        while (dir != null && !Files.isDirectory(dir.resolve("agent-context-shipped"))) {
            dir = dir.getParent();
        }
        if (dir == null) {
            throw new IllegalStateException("repo root not found");
        }
        return dir;
    }

    private static final Path SHIPPED = repoRoot().resolve("agent-context-shipped");
    private static final Path CORPUS = repoRoot().resolve("fixtures/agent-context-conformance");
    private static final Path POINTER_CASES = repoRoot().resolve("fixtures/agent-pages-pointer/cases");

    private static TreeMap<String, String> tree(Path root) throws IOException {
        TreeMap<String, String> out = new TreeMap<>();
        if (!Files.isDirectory(root)) {
            return out;
        }
        try (Stream<Path> walk = Files.walk(root)) {
            for (Path p : walk.filter(Files::isRegularFile).toList()) {
                out.put(root.relativize(p).toString().replace('\\', '/'), Files.readString(p, StandardCharsets.UTF_8));
            }
        }
        return out;
    }

    private static TreeMap<String, String> withoutManifest(TreeMap<String, String> t) {
        t.remove(AgentContextScaffold.MANIFEST_PATH);
        t.remove(".metaobjects/config.json");
        return t;
    }

    private static void chooseMigrate(Path root) throws IOException {
        Files.createDirectories(root.resolve(".metaobjects"));
        Files.writeString(root.resolve(".metaobjects/config.json"),
                "{\"schema_version\": 1, \"migrate\": {\"dialect\": \"postgres\"}}\n");
    }

    private static List<String> strings(JsonElement array) {
        List<String> out = new ArrayList<>();
        array.getAsJsonArray().forEach(e -> out.add(e.getAsString()));
        return out;
    }

    private static AgentDocsWriter.Result run(List<String> servers, List<String> clients, Path out,
            boolean wireRoot, String version) {
        return AgentDocsWriter.run(servers, clients, out, wireRoot, version);
    }

    @Test
    public void everyCorpusCaseIsReproducedByteForByte() throws IOException {
        int cases = 0;
        try (Stream<Path> dirs = Files.list(CORPUS)) {
            for (Path dir : dirs.filter(d -> Files.isRegularFile(d.resolve("stack.json"))).sorted().toList()) {
                JsonObject stack = JsonParser.parseString(Files.readString(dir.resolve("stack.json"))).getAsJsonObject();
                Path out = tmp.newFolder(dir.getFileName().toString()).toPath();
                if (stack.has("migrate") && stack.get("migrate").getAsBoolean()) {
                    chooseMigrate(out);
                }
                // The goldens are written by a prerelease-or-main build, so their links stay on main.
                run(strings(stack.get("servers")), strings(stack.get("clients")), out, false, "1.3.0-rc.1");
                assertEquals(dir.getFileName().toString(), tree(dir.resolve("expected")), withoutManifest(tree(out)));
                cases++;
                Proof.proveFile(dir);
            }
        }
        assertTrue(cases >= 6);
    }

    @Test
    public void everyJavaAndKotlinStackEqualsTheTreeAfterLinkPinning() throws IOException {
        JsonObject manifest = JsonParser.parseString(Files.readString(SHIPPED.resolve("manifest.json"))).getAsJsonObject();
        String prefix = manifest.get("docsLinkPrefix").getAsString();
        String ref = manifest.get("docsRef").getAsString();
        int count = 0;
        for (JsonElement e : manifest.getAsJsonArray("stacks")) {
            JsonObject s = e.getAsJsonObject();
            List<String> servers = strings(s.get("servers"));
            if (!servers.contains("java") && !servers.contains("kotlin")) {
                continue;
            }
            Path out = tmp.newFolder(s.get("id").getAsString()).toPath();
            if (s.get("migration").getAsBoolean()) {
                chooseMigrate(out);
            }
            run(servers, strings(s.get("clients")), out, false, RELEASE);
            TreeMap<String, String> expected = new TreeMap<>();
            for (JsonElement f : s.getAsJsonArray("files")) {
                JsonObject o = f.getAsJsonObject();
                expected.put(o.get("path").getAsString(),
                        Files.readString(SHIPPED.resolve("files").resolve(o.get("file").getAsString()))
                                .replace(prefix + ref + "/", prefix + "v" + RELEASE + "/"));
            }
            assertEquals(s.get("id").getAsString(), expected, withoutManifest(tree(out)));
            count++;
        }
        assertEquals(24, count);
    }

    @Test
    public void theMavenVersionIsWrittenOnTheNpmLine() {
        assertEquals("1.3.0", AgentDocsWriter.npmLineVersion("8.3.0"));
        assertEquals("1.3.0-rc.2", AgentDocsWriter.npmLineVersion("8.3.0-rc.2"));
        assertEquals("0.0.0", AgentDocsWriter.npmLineVersion("0.0.0"));
        assertEquals("v1.3.0", AgentDocsWriter.docsRefForVersion(AgentDocsWriter.npmLineVersion("8.3.0")));
        for (String v : List.of("1.3.0rc1", "1.3.0-rc.1", "0.0.0", "dev", "")) {
            assertEquals("main", AgentDocsWriter.docsRefForVersion(v));
        }
    }

    @Test
    public void theNativeStampSatisfiesTheStalenessCheck() throws IOException {
        Path out = tmp.newFolder("stamp").toPath();
        run(List.of(), List.of(), out, false, AgentDocsWriter.npmLineVersion("8.3.0"));
        String text = Files.readString(out.resolve(AgentContextScaffold.MANIFEST_PATH));
        assertTrue(text.startsWith("{\n  \"version\": 1,\n  \"generatedBy\": \"1.3.0\",\n  \"servers\": [\n"
                + "    \"java\"\n  ],\n  \"clients\": [],\n  \"files\": {\n"));
        AgentContextScaffold.Manifest m = new AgentContextScaffold.Manifest(1, "1.3.0", List.of(), List.of(), Map.of());
        assertNull(AgentContextScaffold.stalenessAcrossVersionLines(m, "8.3.0"));
    }

    @Test
    public void stackIdOrdersServersThenClientsCanonically() {
        assertEquals("java-kotlin-react-tanstack",
                AgentDocsWriter.shippedStackId(List.of("kotlin", "java"), List.of("tanstack", "react"), false));
    }

    @Test
    public void anUnknownStackIsRefusedNamingTheShippedIds() throws IOException {
        Path out = tmp.newFolder("refused").toPath();
        AgentDocsWriter.ShippedContextException e = assertThrows(AgentDocsWriter.ShippedContextException.class,
                () -> run(List.of("java"), List.of("tanstack"), out, true, RELEASE));
        assertTrue(e.getMessage().contains("java-tanstack"));
        assertTrue(e.getMessage().contains("java-react-tanstack"));
        try (Stream<Path> l = Files.list(out)) {
            assertEquals(0, l.count());
        }
        assertTrue(assertThrows(AgentDocsWriter.ShippedContextException.class,
                () -> run(List.of("cobol"), List.of(), out, true, RELEASE)).getMessage().contains("--server cobol"));
    }

    @Test
    public void aClientAloneTakesTheRecordedServerElseJava() throws IOException {
        Path fresh = tmp.newFolder("client-fresh").toPath();
        run(List.of(), List.of("react"), fresh, false, RELEASE);
        JsonObject m = JsonParser.parseString(Files.readString(fresh.resolve(AgentContextScaffold.MANIFEST_PATH)))
                .getAsJsonObject();
        assertEquals(List.of("java"), strings(m.getAsJsonArray("servers")));
        assertEquals(List.of("react"), strings(m.getAsJsonArray("clients")));
        Path recorded = tmp.newFolder("client-recorded").toPath();
        run(List.of("kotlin"), List.of(), recorded, false, RELEASE);
        run(List.of(), List.of("react"), recorded, false, RELEASE);
        m = JsonParser.parseString(Files.readString(recorded.resolve(AgentContextScaffold.MANIFEST_PATH)))
                .getAsJsonObject();
        assertEquals(List.of("kotlin"), strings(m.getAsJsonArray("servers")));
        assertEquals(List.of("react"), strings(m.getAsJsonArray("clients")));
    }

    @Test
    public void aRerunWritesNothingAndKeepsTheRecordedStack() throws IOException {
        Path out = tmp.newFolder("rerun").toPath();
        run(List.of("kotlin"), List.of("react"), out, true, RELEASE);
        FileTime stamp = FileTime.fromMillis(1_000_000_000L);
        List<Path> files;
        try (Stream<Path> walk = Files.walk(out)) {
            files = walk.filter(Files::isRegularFile).toList();
        }
        for (Path f : files) {
            Files.setLastModifiedTime(f, stamp);
        }
        AgentDocsWriter.Result r = run(List.of(), List.of(), out, true, RELEASE);
        assertEquals(List.of(), r.created());
        assertEquals(List.of(), r.notes());
        for (Path f : files) {
            assertEquals(stamp, Files.getLastModifiedTime(f));
        }
        assertTrue(Files.readString(out.resolve(AgentContextScaffold.MANIFEST_PATH)).contains("\"kotlin\""));
    }

    @Test
    public void aProjectWithItsOwnSkillsDirIsRefusedUntouched() throws IOException {
        Path out = tmp.newFolder("skills").toPath();
        run(List.of("java"), List.of(), out, false, RELEASE);
        Path m = out.resolve(AgentContextScaffold.MANIFEST_PATH);
        String text = Files.readString(m).stripTrailing();
        Files.writeString(m, text.substring(0, text.length() - 1) + ",\n  \"skillsDir\": \".agents/skills\"\n}\n");
        TreeMap<String, String> before = tree(out);
        AgentDocsWriter.ShippedContextException e = assertThrows(AgentDocsWriter.ShippedContextException.class,
                () -> run(List.of(), List.of(), out, false, RELEASE));
        assertTrue(e.getMessage().contains("npx meta agent-docs --skills-dir .agents/skills"));
        assertEquals(before, tree(out));
    }

    @Test
    public void aHandEditedFileIsKeptAndTheFreshTextGoesBesideIt() throws IOException {
        Path out = tmp.newFolder("edited").toPath();
        run(List.of("java"), List.of(), out, false, RELEASE);
        Path agents = out.resolve(".metaobjects/AGENTS.md");
        String pristine = Files.readString(agents);
        Files.writeString(agents, pristine + "\nmine\n");
        AgentDocsWriter.Result r = run(List.of("java"), List.of(), out, false, RELEASE);
        assertTrue(Files.readString(agents).endsWith("mine\n"));
        assertEquals(pristine, Files.readString(out.resolve(".metaobjects/AGENTS.md.new")));
        assertEquals(List.of(".metaobjects/AGENTS.md.new"), r.created());
        assertTrue(r.notes().stream().anyMatch(n -> n.contains("hand-edited")));
        Files.writeString(agents, pristine);
        assertEquals(List.of(), run(List.of("java"), List.of(), out, false, RELEASE).created());
    }

    @Test
    public void aChangedStackPrunesUntouchedOrphansAndKeepsEditedOnes() throws IOException {
        Path out = tmp.newFolder("prune").toPath();
        run(List.of("java"), List.of("react", "tanstack"), out, false, RELEASE);
        Set<String> alone = AgentDocsWriter.materialize(AgentDocsWriter.loadShipped(), List.of("java"), List.of(),
                "main", false).keySet();
        List<String> reactOnly = tree(out).keySet().stream()
                .filter(k -> !alone.contains(k) && !k.equals(AgentContextScaffold.MANIFEST_PATH)).sorted().toList();
        assertTrue(reactOnly.size() > 1);
        String edited = reactOnly.get(0);
        Files.writeString(out.resolve(edited), "mine");
        run(List.of(), List.of(), out, false, RELEASE);
        for (String p : reactOnly) {
            assertTrue(Files.exists(out.resolve(p)));
        }
        AgentDocsWriter.Result r = run(List.of("java"), List.of(), out, false, RELEASE);
        assertEquals("mine", Files.readString(out.resolve(edited)));
        assertTrue(r.notes().stream().anyMatch(n -> n.contains(edited) && n.contains("hand-edited")));
        for (String p : reactOnly) {
            if (!p.equals(edited)) {
                assertFalse(p, Files.exists(out.resolve(p)));
            }
        }
    }

    @Test
    public void rootFilesAreWiredOnce() throws IOException {
        Path out = tmp.getRoot().toPath().resolve("proj");
        run(List.of("java"), List.of(), out, true, RELEASE);
        run(List.of("java"), List.of(), out, true, RELEASE);
        for (String name : List.of("AGENTS.md", "CLAUDE.md")) {
            String body = Files.readString(out.resolve(name));
            assertEquals(1, body.split("@\\.metaobjects/AGENTS\\.md", -1).length - 1);
        }
    }

    // ---- the always-on pointer at the agent pages (fixtures/agent-pages-pointer/) --------

    @Test
    public void agentPagesSectionMatchesTheCorpus() throws IOException {
        AgentDocsWriter.ShippedTree t = AgentDocsWriter.loadShipped();
        String template = t.file(t.manifest().get("agentPagesTemplate").getAsString());
        int cases = 0;
        try (Stream<Path> dirs = Files.list(POINTER_CASES)) {
            for (Path dir : dirs.filter(Files::isDirectory).sorted().toList()) {
                assertEquals(dir.getFileName().toString(), Files.readString(dir.resolve("expected-section.md")),
                        AgentDocsWriter.renderAgentPagesSection(template, AgentDocsWriter.wiredAgentPages(dir)));
                cases++;
                Proof.proveFile(dir);
            }
        }
        assertEquals(3, cases);
    }

    @Test
    public void thePointerLandsAboveTheRules() throws IOException {
        Path plain = tmp.newFolder("plain").toPath();
        run(List.of("java"), List.of(), plain, true, RELEASE);
        Path wired = tmp.newFolder("wired").toPath();
        Path src = POINTER_CASES.resolve("wired/.metaobjects");
        try (Stream<Path> walk = Files.walk(src)) {
            for (Path p : walk.filter(Files::isRegularFile).toList()) {
                Path target = wired.resolve(".metaobjects").resolve(src.relativize(p));
                Files.createDirectories(target.getParent());
                Files.copy(p, target);
            }
        }
        run(List.of("java"), List.of(), wired, true, RELEASE);
        String before = Files.readString(plain.resolve(".metaobjects/AGENTS.md"));
        String after = Files.readString(wired.resolve(".metaobjects/AGENTS.md"));
        String section = Files.readString(POINTER_CASES.resolve("wired/expected-section.md"));
        int at = before.indexOf("\n## Rules\n") + 1;
        assertEquals(before.substring(0, at) + section + before.substring(at), after);
    }
}
