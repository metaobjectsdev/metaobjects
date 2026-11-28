package com.metaobjects.mojo;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.google.gson.JsonSyntaxException;
import com.metaobjects.agentcontext.AgentContextScaffold;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.DirectoryStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * {@code metaobjects:agent-docs}: write the shipped agent files into a project, with no Node.
 *
 * <p>The JVM side of Python's {@code metaobjects.agent_context.agent_docs} (the reference),
 * serving Java and Kotlin alike. The files are the repo-root {@code agent-context-shipped/}
 * tree, bundled in this plugin; its README is the contract a port follows: find the stack, pin
 * the guide links to the release tag, write each file at its path. Around that, the scaffolder
 * rules every port shares: the stack comes from the servers/clients given, else the stack the
 * last run recorded in the sidecar manifest, else {@code java}; a re-run writes nothing for a
 * file that is already right, parks fresh text at {@code <path>.new} beside a hand-edited file,
 * deletes only orphans it wrote and nobody touched, and rewrites the manifest only when its text
 * changed. {@code fixtures/agent-context-conformance/} and {@code fixtures/agent-pages-pointer/}
 * pin the output across the ports.
 */
public final class AgentDocsWriter {

    /** Server language of a project that names none and has no earlier manifest. */
    public static final String DEFAULT_SERVER = "java";
    /** The manifest shape this port understands. */
    public static final int SHIPPED_SCHEMA = 2;
    /** Canonical order of server languages inside a stack id. */
    public static final List<String> SERVER_LANGS =
            List.of("typescript", "java", "kotlin", "csharp", "python", "rust");
    /** Canonical order of client frameworks inside a stack id. */
    public static final List<String> CLIENT_FRAMEWORKS = List.of("react", "tanstack", "angular");
    /** The ref a prerelease or an unresolvable version keeps. */
    public static final String DOCS_DEFAULT_REF = "main";
    /** The id suffix of a stack shipped with the reference migration helper's steps. */
    public static final String MIGRATION_SUFFIX = "-migrate";
    /** The always-on file, relative to the project root. */
    public static final String ALWAYS_ON_PATH = ".metaobjects/AGENTS.md";
    /** The heading the agent-pages section is inserted above. */
    public static final String AGENT_PAGES_ANCHOR = "\n## Rules\n";

    private static final String ROOT_IMPORT_LINE = "@.metaobjects/AGENTS.md";
    private static final String ROOT_IMPORT_BLOCK =
            "Read `.metaobjects/AGENTS.md` before changing this project's metadata, generated code "
                    + "or schema.\n" + ROOT_IMPORT_LINE + "\n";
    private static final String NEW_ROOT_BODY = "# Project memory\n\n" + ROOT_IMPORT_BLOCK;
    private static final String RESOURCE_ROOT = "/metaobjects/agent-context-shipped/";

    private static final Map<String, String> SERVER_ALIASES = Map.of(
            "node", "typescript", "nodejs", "typescript", "ts", "typescript",
            "c#", "csharp", "dotnet", "csharp", "py", "python", "rs", "rust");
    private static final Map<String, String> CLIENT_ALIASES = Map.of(
            "reactjs", "react", "react-query", "tanstack");
    private static final Pattern RELEASE_VERSION = Pattern.compile("^\\d+\\.\\d+\\.\\d+$");
    private static final Pattern LEADING_MAJOR = Pattern.compile("^(\\d+)(\\..*)$");
    /** Maven Central carries the npm major plus 7 (8.3.0 is the npm line's 1.3.0). */
    private static final int MAVEN_MAJOR_OFFSET = 7;

    /** Each agent page, by the path it ends with, and when to read it. In list order. */
    public static final List<String[]> AGENT_PAGES = List.of(
            new String[] {"agent/schema.md", "before you touch persistence: tables, columns, keys and views"},
            new String[] {"agent/ui.md", "before you touch a form or a grid"},
            new String[] {"agent/requirements.md", "before you add or change a capability"},
            new String[] {"AGENT-API.md", "before you call or change the generated API"},
            new String[] {"requirements.toon", "the requirement ledger, in the form a tool reads"});

    private AgentDocsWriter() {
    }

    /** The shipped tree cannot serve the request (unknown stack, unknown schema, bad flag). */
    public static final class ShippedContextException extends RuntimeException {
        public ShippedContextException(String message) {
            super(message);
        }
    }

    /** The created paths and the notes a run reports. */
    public record Result(List<String> created, List<String> notes) {
    }

    // ---- the shipped tree ----------------------------------------------------------------

    /** The bundled tree's manifest. */
    public record ShippedTree(JsonObject manifest) {
        public String skillsDir() {
            return manifest.get("skillsDir").getAsString();
        }

        public List<String> stackIds() {
            List<String> ids = new ArrayList<>();
            for (JsonElement s : manifest.getAsJsonArray("stacks")) {
                ids.add(s.getAsJsonObject().get("id").getAsString());
            }
            return ids;
        }

        public JsonObject stackEntry(String id) {
            for (JsonElement s : manifest.getAsJsonArray("stacks")) {
                if (s.getAsJsonObject().get("id").getAsString().equals(id)) {
                    return s.getAsJsonObject();
                }
            }
            return null;
        }

        /** A stored file under {@code files/}, by its name. */
        public String file(String name) {
            return readResource("files/" + name);
        }
    }

    /** Read the bundled tree's manifest; refuse a schema this port does not know. */
    public static ShippedTree loadShipped() {
        JsonObject manifest = JsonParser.parseString(readResource("manifest.json")).getAsJsonObject();
        JsonElement schema = manifest.get("schema");
        if (schema == null || !schema.isJsonPrimitive() || schema.getAsInt() != SHIPPED_SCHEMA) {
            throw new ShippedContextException("agent-context: unknown shipped manifest schema " + schema
                    + " (this metaobjects-maven-plugin understands " + SHIPPED_SCHEMA
                    + "); upgrade the plugin");
        }
        return new ShippedTree(manifest);
    }

    private static String readResource(String rel) {
        try (InputStream in = AgentDocsWriter.class.getResourceAsStream(RESOURCE_ROOT + rel)) {
            if (in == null) {
                throw new ShippedContextException("agent-context: the bundled shipped tree has no " + rel);
            }
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /** {@code v<version>} for a release; {@code main} for a prerelease, {@code 0.0.0} or non-version text. */
    public static String docsRefForVersion(String version) {
        String v = version.trim();
        return RELEASE_VERSION.matcher(v).matches() && !v.equals("0.0.0") ? "v" + v : DOCS_DEFAULT_REF;
    }

    /**
     * The npm-line spelling of a Maven version: its major less 7, so {@code 8.3.0} is
     * {@code 1.3.0} and {@code 8.3.0-rc.2} is {@code 1.3.0-rc.2}. The manifest is stamped and the
     * guide links are pinned on that line, the one every port's release tag names. A version
     * below the offset (the {@code 0.0.0} sentinel, a local build) is returned unchanged.
     */
    public static String npmLineVersion(String mavenVersion) {
        Matcher m = LEADING_MAJOR.matcher(mavenVersion.trim());
        if (!m.matches()) {
            return mavenVersion;
        }
        int major = Integer.parseInt(m.group(1));
        return major >= MAVEN_MAJOR_OFFSET ? (major - MAVEN_MAJOR_OFFSET) + m.group(2) : mavenVersion;
    }

    private static String canonical(String raw, List<String> valid, Map<String, String> aliases) {
        String v = raw.trim().toLowerCase(Locale.ROOT);
        return valid.contains(v) ? v : aliases.get(v);
    }

    /** Canonicalize servers/clients; refuse a value that names nothing known. */
    public static List<List<String>> canonicalStack(List<String> servers, List<String> clients) {
        List<String> bad = new ArrayList<>();
        List<String> outServers = new ArrayList<>();
        List<String> outClients = new ArrayList<>();
        for (String s : servers) {
            String c = canonical(s, SERVER_LANGS, SERVER_ALIASES);
            if (c == null) {
                bad.add("--server " + s + " (known: " + String.join(", ", SERVER_LANGS) + ")");
            } else {
                outServers.add(c);
            }
        }
        for (String s : clients) {
            String c = canonical(s, CLIENT_FRAMEWORKS, CLIENT_ALIASES);
            if (c == null) {
                bad.add("--client " + s + " (known: " + String.join(", ", CLIENT_FRAMEWORKS) + ")");
            } else {
                outClients.add(c);
            }
        }
        if (!bad.isEmpty()) {
            throw new ShippedContextException("unknown stack value: " + String.join("; ", bad));
        }
        return List.of(outServers, outClients);
    }

    /** Servers then clients, each in canonical order, joined by {@code -}; then {@code -migrate}. */
    public static String shippedStackId(List<String> servers, List<String> clients, boolean migration) {
        String id = Stream.concat(
                        SERVER_LANGS.stream().filter(servers::contains),
                        CLIENT_FRAMEWORKS.stream().filter(clients::contains))
                .collect(Collectors.joining("-"));
        return migration ? id + MIGRATION_SUFFIX : id;
    }

    /** The stack's files, in manifest order, with every guide link pinned to {@code docsRef}. */
    public static LinkedHashMap<String, String> materialize(ShippedTree tree, List<String> servers,
            List<String> clients, String docsRef, boolean migration) {
        String id = shippedStackId(servers, clients, migration);
        JsonObject entry = tree.stackEntry(id);
        if (entry == null) {
            throw new ShippedContextException("no shipped agent files for the stack \"" + id
                    + "\" (shipped: " + String.join(", ", tree.stackIds()) + ")");
        }
        String prefix = tree.manifest().get("docsLinkPrefix").getAsString();
        String src = prefix + tree.manifest().get("docsRef").getAsString() + "/";
        String dst = prefix + docsRef + "/";
        LinkedHashMap<String, String> out = new LinkedHashMap<>();
        for (JsonElement f : entry.getAsJsonArray("files")) {
            JsonObject o = f.getAsJsonObject();
            out.put(o.get("path").getAsString(), tree.file(o.get("file").getAsString()).replace(src, dst));
        }
        return out;
    }

    // ---- the always-on file's pointer at the agent pages ---------------------------------

    private static int pageIndex(String path) {
        for (int i = 0; i < AGENT_PAGES.size(); i++) {
            String suffix = AGENT_PAGES.get(i)[0];
            if (path.equals(suffix) || path.endsWith("/" + suffix)) {
                return i;
            }
        }
        return -1;
    }

    /** The agent pages the project's last {@code gen} wrote, in page order and then by path. */
    public static List<String> wiredAgentPages(Path root) {
        Path dir = root.resolve(".metaobjects").resolve(".gen-state").resolve(".hashes");
        Set<String> found = new TreeSet<>();
        if (Files.isDirectory(dir)) {
            try (DirectoryStream<Path> files = Files.newDirectoryStream(dir, "*.json")) {
                for (Path file : files) {
                    try {
                        JsonElement parsed = JsonParser.parseString(Files.readString(file, StandardCharsets.UTF_8));
                        if (!parsed.isJsonObject()) {
                            continue;
                        }
                        for (String path : parsed.getAsJsonObject().keySet()) {
                            if (pageIndex(path) >= 0) {
                                found.add(path);
                            }
                        }
                    } catch (IOException | JsonSyntaxException e) {
                        // An unreadable hashes file is `gen`'s to report, not this pointer's.
                    }
                }
            } catch (IOException e) {
                return List.of();
            }
        }
        return found.stream()
                .sorted(Comparator.comparingInt(AgentDocsWriter::pageIndex).thenComparing(Comparator.naturalOrder()))
                .toList();
    }

    /** The section for {@code pages}, from {@code template}; empty when there are none. */
    public static String renderAgentPagesSection(String template, List<String> pages) {
        if (pages.isEmpty()) {
            return "";
        }
        String lines = pages.stream()
                .map(p -> "- `" + p + "`: " + AGENT_PAGES.get(pageIndex(p))[1] + ".")
                .collect(Collectors.joining("\n"));
        return template.replace("{{pageList}}", lines);
    }

    /** {@code alwaysOn} with {@code section} inserted above its rules. */
    public static String withAgentPagesSection(String alwaysOn, String section) {
        if (section.isEmpty()) {
            return alwaysOn;
        }
        int at = alwaysOn.indexOf(AGENT_PAGES_ANCHOR);
        if (at < 0) {
            throw new ShippedContextException("agent-context: the always-on file has no \""
                    + AGENT_PAGES_ANCHOR.strip() + "\" heading to place the agent pages above");
        }
        return alwaysOn.substring(0, at + 1) + section + alwaysOn.substring(at + 1);
    }

    // ---- the sidecar manifest and the write plan -----------------------------------------

    /** What the scaffolder last wrote: the stack, and a sha256 per path, in order. */
    public record Manifest(int version, String generatedBy, List<String> servers, List<String> clients,
            LinkedHashMap<String, String> files, String skillsDir) {

        /** The manifest's text, as every port writes it (two-space JSON, trailing newline). */
        public String toJson() {
            StringBuilder sb = new StringBuilder("{\n  \"version\": ").append(version);
            if (generatedBy != null) {
                sb.append(",\n  \"generatedBy\": ").append(quote(generatedBy));
            }
            sb.append(",\n  \"servers\": ").append(array(servers));
            sb.append(",\n  \"clients\": ").append(array(clients));
            sb.append(",\n  \"files\": ");
            if (files.isEmpty()) {
                sb.append("{}");
            } else {
                sb.append("{\n").append(files.entrySet().stream()
                        .map(e -> "    " + quote(e.getKey()) + ": " + quote(e.getValue()))
                        .collect(Collectors.joining(",\n"))).append("\n  }");
            }
            if (skillsDir != null) {
                sb.append(",\n  \"skillsDir\": ").append(quote(skillsDir));
            }
            return sb.append("\n}\n").toString();
        }

        private static String array(List<String> items) {
            return items.isEmpty() ? "[]"
                    : "[\n" + items.stream().map(i -> "    " + quote(i)).collect(Collectors.joining(",\n")) + "\n  ]";
        }

        /** The manifest in {@code text}, or {@code null} when it is not a JSON object. */
        public static Manifest parse(String text) {
            JsonElement parsed;
            try {
                parsed = JsonParser.parseString(text);
            } catch (JsonSyntaxException e) {
                return null;
            }
            if (!parsed.isJsonObject()) {
                return null;
            }
            JsonObject r = parsed.getAsJsonObject();
            LinkedHashMap<String, String> files = new LinkedHashMap<>();
            if (r.has("files") && r.get("files").isJsonObject()) {
                for (Map.Entry<String, JsonElement> e : r.getAsJsonObject("files").entrySet()) {
                    files.put(e.getKey(), str(e.getValue()));
                }
            }
            return new Manifest(
                    r.has("version") && r.get("version").isJsonPrimitive() ? r.get("version").getAsInt() : 1,
                    optional(r, "generatedBy"), strList(r, "servers"), strList(r, "clients"), files,
                    optional(r, "skillsDir"));
        }

        private static String optional(JsonObject r, String name) {
            return r.has(name) && !r.get(name).isJsonNull() ? str(r.get(name)) : null;
        }

        private static String str(JsonElement e) {
            return e.isJsonPrimitive() ? e.getAsString() : e.toString();
        }

        private static List<String> strList(JsonObject r, String name) {
            List<String> out = new ArrayList<>();
            if (r.has(name) && r.get(name).isJsonArray()) {
                for (JsonElement e : (JsonArray) r.get(name)) {
                    out.add(str(e));
                }
            }
            return out;
        }
    }

    /** A JSON string literal, escaped as Python's {@code json.dumps(ensure_ascii=False)} escapes it. */
    static String quote(String s) {
        StringBuilder sb = new StringBuilder(s.length() + 2).append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"' -> sb.append("\\\"");
                case '\\' -> sb.append("\\\\");
                case '\n' -> sb.append("\\n");
                case '\r' -> sb.append("\\r");
                case '\t' -> sb.append("\\t");
                case '\b' -> sb.append("\\b");
                case '\f' -> sb.append("\\f");
                default -> {
                    if (c < 0x20) {
                        sb.append(String.format("\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
                }
            }
        }
        return sb.append('"').toString();
    }

    /** sha256 hex of a file's text, as every scaffolder records it. */
    public static String hashContents(String text) {
        try {
            return HexFormat.of().formatHex(
                    MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    /** What a (re-)scaffold does, decided before anything is written. */
    public static final class ScaffoldDecision {
        public final LinkedHashMap<String, String> writes = new LinkedHashMap<>();
        public final LinkedHashMap<String, String> conflicts = new LinkedHashMap<>();
        public final List<String> prunes = new ArrayList<>();
        public final List<String> removed = new ArrayList<>();
        public Manifest manifest;
    }

    /**
     * Decide what to write. A file is safe to overwrite iff it is absent, or its on-disk hash
     * still equals the hash the prior manifest recorded. The manifest records what was WRITTEN:
     * a declined path keeps its prior hash.
     */
    public static ScaffoldDecision planScaffold(Map<String, String> assembled, Manifest prior,
            Function<String, String> readCurrent, String generatedBy, List<String> servers, List<String> clients) {
        ScaffoldDecision d = new ScaffoldDecision();
        LinkedHashMap<String, String> files = new LinkedHashMap<>();
        for (Map.Entry<String, String> e : assembled.entrySet()) {
            String path = e.getKey();
            String contents = e.getValue();
            String current = readCurrent.apply(path);
            if (current == null) {
                files.put(path, hashContents(contents));
                d.writes.put(path, contents);
                continue;
            }
            if (current.equals(contents)) {
                files.put(path, hashContents(contents));
                continue;
            }
            String priorHash = prior != null ? prior.files().get(path) : null;
            if (priorHash != null && hashContents(current).equals(priorHash)) {
                files.put(path, hashContents(contents));
                d.writes.put(path, contents);
            } else {
                if (priorHash != null) {
                    files.put(path, priorHash);
                }
                d.conflicts.put(path, contents);
            }
        }
        if (prior != null) {
            for (Map.Entry<String, String> e : prior.files().entrySet()) {
                if (assembled.containsKey(e.getKey())) {
                    continue;
                }
                String current = readCurrent.apply(e.getKey());
                if (current == null) {
                    continue;
                }
                if (hashContents(current).equals(e.getValue())) {
                    d.prunes.add(e.getKey());
                } else {
                    d.removed.add(e.getKey());
                }
            }
        }
        d.manifest = new Manifest(1, generatedBy, servers, clients, files, null);
        return d;
    }

    // ---- the run -------------------------------------------------------------------------

    private static String read(Path root, String rel) {
        Path p = root.resolve(rel);
        if (!Files.isRegularFile(p)) {
            return null;
        }
        try {
            return new String(Files.readAllBytes(p), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private static void write(Path root, String rel, String text) {
        Path p = root.resolve(rel);
        try {
            Files.createDirectories(p.getParent());
            Files.write(p, text.getBytes(StandardCharsets.UTF_8));
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /**
     * Whether the project chose a {@code meta migrate} dialect: {@code migrate.dialect} is set in
     * its {@code .metaobjects/config.json}. A config that does not parse is refused, so a typo
     * never reads as "no dialect" and quietly drops the migrate steps.
     */
    public static boolean choseMigrateDialect(Path root) {
        Path path = root.resolve(".metaobjects").resolve("config.json");
        String text = read(root, ".metaobjects/config.json");
        if (text == null) {
            return false;
        }
        JsonElement parsed;
        try {
            parsed = JsonParser.parseString(text);
        } catch (JsonSyntaxException e) {
            throw new ShippedContextException(path + ": not valid JSON (" + e.getMessage() + ")");
        }
        if (!parsed.isJsonObject()) {
            return false;
        }
        JsonElement migrate = parsed.getAsJsonObject().get("migrate");
        return migrate != null && migrate.isJsonObject()
                && migrate.getAsJsonObject().has("dialect")
                && !migrate.getAsJsonObject().get("dialect").isJsonNull();
    }

    private static void wireRoot(Path root, List<String> created, List<String> notes, boolean refresh) {
        boolean claude = Files.exists(root.resolve("CLAUDE.md"));
        boolean agents = Files.exists(root.resolve("AGENTS.md"));
        if (!claude && !agents) {
            for (String name : List.of("AGENTS.md", "CLAUDE.md")) {
                write(root, name, NEW_ROOT_BODY);
                created.add(name + " (created with MetaObjects @import)");
            }
            return;
        }
        if (claude && !agents) {
            if (!refresh) {
                write(root, "AGENTS.md", NEW_ROOT_BODY);
                created.add("AGENTS.md (created with MetaObjects @import)");
            } else {
                notes.add("no root AGENTS.md: assistants other than Claude Code will not load "
                        + ".metaobjects/AGENTS.md; add a root AGENTS.md containing @.metaobjects/AGENTS.md");
            }
        }
        for (String name : List.of("CLAUDE.md", "AGENTS.md")) {
            if (!Files.exists(root.resolve(name))) {
                continue;
            }
            String body = read(root, name);
            body = body == null ? "" : body;
            if (body.contains(ROOT_IMPORT_LINE)) {
                continue;
            }
            write(root, name, body.replaceAll("\n+$", "") + "\n\n" + ROOT_IMPORT_BLOCK);
            notes.add("wired " + ROOT_IMPORT_LINE + " into " + name + " so the MetaObjects context loads");
        }
    }

    /**
     * Write the stack's files under {@code out}.
     *
     * @param version the npm-line version to stamp and pin the links to
     * @throws ShippedContextException an unknown stack value or stack
     */
    public static Result run(List<String> servers, List<String> clients, Path out, boolean wireRoot,
            String version) {
        List<List<String>> stack = canonicalStack(servers, clients);
        List<String> srv = stack.get(0);
        List<String> cli = stack.get(1);
        String priorText = read(out, AgentContextScaffold.MANIFEST_PATH);
        Manifest prior = priorText != null ? Manifest.parse(priorText) : null;
        if (srv.isEmpty() && cli.isEmpty()) {
            // No values: reuse the recorded stack, so a refresh keeps it without repeating them.
            if (prior != null && (!prior.servers().isEmpty() || !prior.clients().isEmpty())) {
                srv = new ArrayList<>(prior.servers());
                cli = new ArrayList<>(prior.clients());
            } else {
                srv = List.of(DEFAULT_SERVER);
            }
        }
        ShippedTree tree = loadShipped();
        String shippedSkills = tree.skillsDir();
        if (prior != null && prior.skillsDir() != null && !prior.skillsDir().equals(shippedSkills)) {
            throw new ShippedContextException("agent-context: this project keeps its skills under '"
                    + prior.skillsDir() + "' (meta init --skills-dir); mvn metaobjects:agent-docs writes only '"
                    + shippedSkills + "'. Refresh with: npx meta agent-docs --skills-dir " + prior.skillsDir());
        }
        boolean migration = choseMigrateDialect(out);
        LinkedHashMap<String, String> assembled = materialize(tree, srv, cli, docsRefForVersion(version), migration);
        if (assembled.containsKey(ALWAYS_ON_PATH)) {
            // The always-on file points at the agent pages only when the project's last `gen` wrote one.
            String template = tree.file(tree.manifest().get("agentPagesTemplate").getAsString());
            String section = renderAgentPagesSection(template, wiredAgentPages(out));
            assembled.put(ALWAYS_ON_PATH, withAgentPagesSection(assembled.get(ALWAYS_ON_PATH), section));
        }
        ScaffoldDecision decision = planScaffold(assembled, prior, p -> read(out, p), version, srv, cli);
        List<String> created = new ArrayList<>();
        List<String> notes = new ArrayList<>();
        decision.writes.forEach((path, text) -> {
            write(out, path, text);
            created.add(path);
        });
        decision.conflicts.forEach((path, text) -> {
            write(out, path + ".new", text);
            created.add(path + ".new");
            notes.add(path + " appears hand-edited; refreshed version written to " + path + ".new");
        });
        String manifestText = decision.manifest.toJson();
        if (!manifestText.equals(read(out, AgentContextScaffold.MANIFEST_PATH))) {
            write(out, AgentContextScaffold.MANIFEST_PATH, manifestText);
            created.add(AgentContextScaffold.MANIFEST_PATH);
        }
        Path top = out.toAbsolutePath().normalize();
        Path skills = top.resolve(shippedSkills).normalize();
        for (String orphan : decision.prunes) {
            Path full = top.resolve(orphan).normalize();
            try {
                Files.deleteIfExists(full);
                // Drop a skill directory this just emptied, never the skills directory itself.
                Path parent = full.getParent();
                while (parent != null && !parent.equals(skills) && !parent.equals(top)
                        && Files.isDirectory(parent) && isEmpty(parent)) {
                    Files.delete(parent);
                    parent = parent.getParent();
                }
            } catch (IOException e) {
                throw new UncheckedIOException(e);
            }
        }
        for (String orphan : decision.removed) {
            notes.add(orphan + " is no longer part of this stack but appears hand-edited, so it was "
                    + "kept; delete it yourself once you have salvaged anything you want from it.");
        }
        if (wireRoot) {
            wireRoot(out, created, notes, prior != null);
        }
        return new Result(created, notes);
    }

    private static boolean isEmpty(Path dir) throws IOException {
        try (Stream<Path> entries = Files.list(dir)) {
            return entries.findAny().isEmpty();
        }
    }
}
