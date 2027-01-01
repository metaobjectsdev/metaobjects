package com.metaobjects.mojo;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

/**
 * Verifies that `server/java/.mvn/maven.config` routes hand-run `mvn install` commands into the
 * checkout-private `server/java/.m2/repository` folder instead of overwriting a published version
 * in the user's shared `~/.m2/repository`, while still honouring explicit `-Dmaven.repo.local=`
 * and `MAVEN_ARGS` overrides (including CI's cacheable repository).
 */
public class LocalMavenRepoIsolationTest {

    private static final Pattern VERSION_TAG = Pattern.compile("<version>([^<]+)</version>");
    private static final Pattern REPO_LOCAL_TOKEN = Pattern.compile("(?:^|\\s)-Dmaven\\.repo\\.local=(\\S+)");
    private static final Pattern REPO_TAIL_TOKEN = Pattern.compile("(?:^|\\s)-Dmaven\\.repo\\.local\\.tail=(\\S+)");

    private Path serverJavaDir;
    private Path checkoutPrivateM2Dir;
    private boolean checkoutPrivateM2ExistedBefore;
    private String reactorVersion;
    private byte[] reactorPomBytes;
    private Path scratchRoot;

    @Before
    public void setUp() throws Exception {
        serverJavaDir = locateServerJavaDir();
        checkoutPrivateM2Dir = serverJavaDir.resolve(".m2");
        checkoutPrivateM2ExistedBefore = Files.exists(checkoutPrivateM2Dir);

        Path parentPom = serverJavaDir.resolve("pom.xml");
        reactorPomBytes = Files.readAllBytes(parentPom);
        Matcher m = VERSION_TAG.matcher(new String(reactorPomBytes, StandardCharsets.UTF_8));
        assertTrue("could not read <version> from " + parentPom, m.find());
        reactorVersion = m.group(1).trim();

        Path scratchBase = resolveScratchBase();
        Files.createDirectories(scratchBase);
        scratchRoot = Files.createTempDirectory(scratchBase, "mo-java-m2-iso-");
    }

    @After
    public void tearDown() throws Exception {
        if (scratchRoot != null && Files.exists(scratchRoot)) {
            deleteTree(scratchRoot);
        }
        if (!checkoutPrivateM2ExistedBefore && checkoutPrivateM2Dir != null && Files.exists(checkoutPrivateM2Dir)) {
            deleteTree(checkoutPrivateM2Dir);
        }
    }

    @Test
    public void plainInstallLeavesSharedFolderUnchanged() throws Exception {
        Path standInHome = prepareStandInHome("plain");
        byte[] sentinel = ("<!-- published sentinel plain " + reactorVersion + " -->\n")
                .getBytes(StandardCharsets.UTF_8);
        Path sharedPom = plantPublishedParentPom(standInHome, sentinel);

        CommandResult res = runMaven(
                serverJavaDir,
                standInHome,
                null,
                "-N", "-B", "-Djacoco.skip=true",
                "-Duser.home=" + standInHome,
                "install");

        assertEquals("plain mvn install failed:\n" + res.output, 0, res.exitCode);
        assertArrayEquals(
                "published POM in stand-in shared folder was modified by plain mvn install",
                sentinel,
                Files.readAllBytes(sharedPom));
        Path installedPom = parentPomPath(checkoutPrivateM2Dir.resolve("repository"));
        assertTrue("expected parent POM in checkout-private repo: " + installedPom, Files.isRegularFile(installedPom));
        assertArrayEquals(reactorPomBytes, Files.readAllBytes(installedPom));
    }

    @Test
    public void mistypedRepoOptionLeavesSharedFolderUnchanged() throws Exception {
        Path standInHome = prepareStandInHome("mistyped");
        byte[] sentinel = ("<!-- published sentinel mistyped " + reactorVersion + " -->\n")
                .getBytes(StandardCharsets.UTF_8);
        Path sharedPom = plantPublishedParentPom(standInHome, sentinel);
        Path typoDir = scratchRoot.resolve("typo-head-dir");

        CommandResult res = runMaven(
                serverJavaDir,
                standInHome,
                null,
                "-N", "-B", "-Djacoco.skip=true",
                "-Duser.home=" + standInHome,
                "-Dmaven.repo.local.head=" + typoDir,
                "install");

        assertEquals("mvn install with mistyped -Dmaven.repo.local.head failed:\n" + res.output, 0, res.exitCode);
        assertArrayEquals(
                "published POM in stand-in shared folder was modified when -Dmaven.repo.local.head was passed",
                sentinel,
                Files.readAllBytes(sharedPom));
        assertFalse("unknown option -Dmaven.repo.local.head should not have created " + typoDir, Files.exists(typoDir));
        Path installedPom = parentPomPath(checkoutPrivateM2Dir.resolve("repository"));
        assertTrue("expected parent POM in checkout-private repo: " + installedPom, Files.isRegularFile(installedPom));
        assertArrayEquals(reactorPomBytes, Files.readAllBytes(installedPom));
    }

    @Test
    public void fileFlagAndSubmoduleInstallUseCheckoutRepo() throws Exception {
        // 1. Invoked from outside server/java via -f server/java/pom.xml
        Path standInHome = prepareStandInHome("file-flag");
        byte[] sentinel = ("<!-- published sentinel -f " + reactorVersion + " -->\n")
                .getBytes(StandardCharsets.UTF_8);
        Path sharedPom = plantPublishedParentPom(standInHome, sentinel);
        Path outsideDir = Files.createDirectories(scratchRoot.resolve("outside-cwd"));

        CommandResult viaFile = runMaven(
                outsideDir,
                standInHome,
                null,
                "-N", "-B", "-Djacoco.skip=true",
                "-Duser.home=" + standInHome,
                "-f", serverJavaDir.resolve("pom.xml").toString(),
                "install");

        assertEquals("mvn -f server/java/pom.xml install failed:\n" + viaFile.output, 0, viaFile.exitCode);
        assertArrayEquals(
                "published POM in stand-in shared folder was modified by mvn -f install",
                sentinel,
                Files.readAllBytes(sharedPom));
        assertArrayEquals(
                reactorPomBytes,
                Files.readAllBytes(parentPomPath(checkoutPrivateM2Dir.resolve("repository"))));

        // 2. Invoked from a sub-module directory using the exact committed .mvn/maven.config
        Path subCheckout = Files.createDirectories(scratchRoot.resolve("sub-checkout"));
        Path subMvnDir = Files.createDirectories(subCheckout.resolve(".mvn"));
        Files.copy(serverJavaDir.resolve(".mvn/maven.config"), subMvnDir.resolve("maven.config"));
        Files.copy(serverJavaDir.resolve("pom.xml"), subCheckout.resolve("pom.xml"));
        Path subDir = Files.createDirectories(subCheckout.resolve("sub-mod"));
        String subPomXml = "<project xmlns=\"http://maven.apache.org/POM/4.0.0\">\n"
                + "  <modelVersion>4.0.0</modelVersion>\n"
                + "  <parent>\n"
                + "    <groupId>com.metaobjects</groupId>\n"
                + "    <artifactId>metaobjects</artifactId>\n"
                + "    <version>" + reactorVersion + "</version>\n"
                + "  </parent>\n"
                + "  <artifactId>metaobjects-sub-probe</artifactId>\n"
                + "  <packaging>pom</packaging>\n"
                + "</project>\n";
        Files.write(subDir.resolve("pom.xml"), subPomXml.getBytes(StandardCharsets.UTF_8));

        Path sharedSubPom = standInHome.resolve(".m2/repository/com/metaobjects/metaobjects-sub-probe/"
                + reactorVersion + "/metaobjects-sub-probe-" + reactorVersion + ".pom");
        Files.createDirectories(sharedSubPom.getParent());
        byte[] subSentinel = ("<!-- published sub sentinel " + reactorVersion + " -->\n")
                .getBytes(StandardCharsets.UTF_8);
        Files.write(sharedSubPom, subSentinel);

        CommandResult fromSub = runMaven(
                subDir,
                standInHome,
                null,
                "-B", "-Djacoco.skip=true",
                "-Duser.home=" + standInHome,
                "install");

        assertEquals("mvn install from sub-module folder failed:\n" + fromSub.output, 0, fromSub.exitCode);
        assertArrayEquals(
                "published sub-module POM in stand-in shared folder was modified",
                subSentinel,
                Files.readAllBytes(sharedSubPom));
        assertFalse(
                "sub-module install must resolve .m2 relative to multi-module root, not sub-module",
                Files.exists(subDir.resolve(".m2")));
        Path installedSubPom = subCheckout.resolve(".m2/repository/com/metaobjects/metaobjects-sub-probe/"
                + reactorVersion + "/metaobjects-sub-probe-" + reactorVersion + ".pom");
        assertTrue("expected sub-module POM in checkout root .m2/repository: " + installedSubPom,
                Files.isRegularFile(installedSubPom));
    }

    @Test
    public void explicitCliAndMavenArgsOverrideMavenConfig() throws Exception {
        Path standInHome = prepareStandInHome("overrides");
        byte[] sentinel = ("<!-- published sentinel overrides " + reactorVersion + " -->\n")
                .getBytes(StandardCharsets.UTF_8);
        Path sharedPom = plantPublishedParentPom(standInHome, sentinel);

        // 1. Explicit -Dmaven.repo.local= on CLI wins over .mvn/maven.config
        Path cliRepo = scratchRoot.resolve("cli-repo");
        CommandResult cliRes = runMaven(
                serverJavaDir,
                standInHome,
                null,
                "-N", "-B", "-Djacoco.skip=true",
                "-Duser.home=" + standInHome,
                "-Dmaven.repo.local=" + cliRepo,
                "install");
        assertEquals("CLI -Dmaven.repo.local install failed:\n" + cliRes.output, 0, cliRes.exitCode);
        assertTrue("CLI -Dmaven.repo.local did not receive installed POM",
                Files.isRegularFile(parentPomPath(cliRepo)));
        assertArrayEquals(sentinel, Files.readAllBytes(sharedPom));

        // 2. MAVEN_ARGS (scripts/lib/maven-private-repo.sh contract) wins over .mvn/maven.config
        Path envRepo = scratchRoot.resolve("env-repo");
        String scriptMavenArgs = "-Dmaven.repo.local=" + envRepo
                + " -Dmaven.repo.local.tail=" + standInHome.resolve(".m2/repository");
        CommandResult envRes = runMaven(
                serverJavaDir,
                standInHome,
                scriptMavenArgs,
                "-N", "-B", "-Djacoco.skip=true",
                "-Duser.home=" + standInHome,
                "install");
        assertEquals("MAVEN_ARGS private-repo install failed:\n" + envRes.output, 0, envRes.exitCode);
        assertTrue("MAVEN_ARGS -Dmaven.repo.local did not receive installed POM",
                Files.isRegularFile(parentPomPath(envRepo)));
        assertArrayEquals(sentinel, Files.readAllBytes(sharedPom));

        // 3. Hosted CI contract: MAVEN_ARGS sets -Dmaven.repo.local=$HOME/.m2/repository (same as tail)
        // so actions/setup-java cache: maven continues to populate ~/.m2/repository.
        Path ciHome = prepareStandInHome("hosted-ci");
        Path ciRepo = ciHome.resolve(".m2/repository");
        List<String> ciArgs = new ArrayList<>(Arrays.asList(
                "-N", "-B", "-Djacoco.skip=true",
                "-Duser.home=" + ciHome));
        // Offline when plugins are already linked in the cache so nothing writes through third-party symlinks.
        if (Files.isDirectory(ciRepo.resolve("org/apache/maven/plugins/maven-install-plugin"))) {
            ciArgs.add("-o");
        }
        ciArgs.add("install");
        CommandResult ciRes = runMaven(
                serverJavaDir,
                ciHome,
                "-Dmaven.repo.local=" + ciRepo,
                ciArgs.toArray(new String[0]));
        assertEquals("hosted CI MAVEN_ARGS install failed:\n" + ciRes.output, 0, ciRes.exitCode);
        assertTrue("hosted CI cache repo did not receive installed POM",
                Files.isRegularFile(parentPomPath(ciRepo)));
        assertArrayEquals(reactorPomBytes, Files.readAllBytes(parentPomPath(ciRepo)));
    }

    private Path parentPomPath(Path repoDir) {
        return repoDir.resolve("com/metaobjects/metaobjects/"
                + reactorVersion + "/metaobjects-" + reactorVersion + ".pom");
    }

    private Path plantPublishedParentPom(Path standInHome, byte[] sentinelBytes) throws IOException {
        Path pom = parentPomPath(standInHome.resolve(".m2/repository"));
        Files.createDirectories(pom.getParent());
        Files.write(pom, sentinelBytes);
        return pom;
    }

    /**
     * Prepares a stand-in home directory whose `.m2/repository` symlinks third-party artifacts from
     * the existing Maven cache(s) while keeping `com/metaobjects` completely isolated as a real
     * directory under scratch space. Never writes to the real `~/.m2/repository`.
     */
    private Path prepareStandInHome(String label) throws IOException {
        Path home = Files.createDirectories(scratchRoot.resolve("home-" + label));
        Path repo = Files.createDirectories(home.resolve(".m2/repository"));
        List<Path> caches = discoverReadOnlyCaches();
        mergeThirdPartyCaches(caches, repo, "");
        return home;
    }

    private List<Path> discoverReadOnlyCaches() {
        Set<Path> seen = new LinkedHashSet<>();
        String mavenArgs = System.getenv("MAVEN_ARGS");
        if (mavenArgs != null) {
            Matcher local = REPO_LOCAL_TOKEN.matcher(mavenArgs);
            if (local.find()) {
                addExistingDir(seen, Paths.get(local.group(1)));
            }
            Matcher tail = REPO_TAIL_TOKEN.matcher(mavenArgs);
            if (tail.find()) {
                for (String entry : tail.group(1).split(",")) {
                    if (!entry.isBlank()) {
                        addExistingDir(seen, Paths.get(entry.trim()));
                    }
                }
            }
        }
        addExistingDir(seen, checkoutPrivateM2Dir.resolve("repository"));
        String userHome = System.getProperty("user.home");
        if (userHome != null && !userHome.isBlank()) {
            addExistingDir(seen, Paths.get(userHome, ".m2", "repository"));
        }
        return new ArrayList<>(seen);
    }

    private static void addExistingDir(Set<Path> seen, Path dir) {
        if (Files.isDirectory(dir)) {
            try {
                seen.add(dir.toRealPath());
            } catch (IOException ignored) {
                seen.add(dir.toAbsolutePath().normalize());
            }
        }
    }

    /**
     * Links third-party subtrees from one or more read-only caches into `dest`, descending only
     * when multiple caches share a directory name or when descending through `com/` to skip
     * `com/metaobjects`.
     */
    private static void mergeThirdPartyCaches(List<Path> sources, Path dest, String relPrefix) throws IOException {
        // Group child entries by filename across all sources at this level.
        java.util.LinkedHashMap<String, List<Path>> byName = new java.util.LinkedHashMap<>();
        for (Path src : sources) {
            if (!Files.isDirectory(src)) {
                continue;
            }
            try (var stream = Files.list(src)) {
                for (Path child : stream.toList()) {
                    String name = child.getFileName().toString();
                    byName.computeIfAbsent(name, k -> new ArrayList<>()).add(child);
                }
            }
        }
        for (Map.Entry<String, List<Path>> entry : byName.entrySet()) {
            String name = entry.getKey();
            String childRel = relPrefix.isEmpty() ? name : relPrefix + "/" + name;
            if ("com/metaobjects".equals(childRel)) {
                continue;
            }
            List<Path> hits = entry.getValue();
            Path target = dest.resolve(name);
            boolean mustDescend = "com".equals(childRel)
                    || (hits.size() > 1 && hits.stream().anyMatch(Files::isDirectory));
            if (mustDescend) {
                Files.createDirectories(target);
                List<Path> childDirs = new ArrayList<>();
                for (Path hit : hits) {
                    if (Files.isDirectory(hit)) {
                        childDirs.add(hit);
                    }
                }
                mergeThirdPartyCaches(childDirs, target, childRel);
            } else if (!Files.exists(target)) {
                Files.createSymbolicLink(target, hits.get(0));
            }
        }
    }

    private CommandResult runMaven(Path workDir, Path standInHome, String mavenArgs, String... args)
            throws IOException, InterruptedException {
        List<String> cmd = new ArrayList<>();
        cmd.add(mavenExecutable());
        cmd.addAll(Arrays.asList(args));

        ProcessBuilder pb = new ProcessBuilder(cmd);
        pb.directory(workDir.toFile());
        pb.redirectErrorStream(true);
        Map<String, String> env = pb.environment();
        env.put("HOME", standInHome.toString());
        // Skip ~/.mavenrc so host-local MAVEN_OPTS cannot interfere with the isolated test home.
        env.put("MAVEN_SKIP_RC", "true");
        if (mavenArgs == null) {
            env.remove("MAVEN_ARGS");
        } else {
            env.put("MAVEN_ARGS", mavenArgs);
        }

        Process proc = pb.start();
        String output = new String(proc.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        int exitCode = proc.waitFor();
        return new CommandResult(exitCode, output);
    }

    private static String mavenExecutable() {
        String os = System.getProperty("os.name", "").toLowerCase();
        return os.contains("win") ? "mvn.cmd" : "mvn";
    }

    private static Path locateServerJavaDir() {
        Path cur = Paths.get("").toAbsolutePath().normalize();
        while (cur != null) {
            if (Files.isDirectory(cur.resolve(".mvn")) && Files.isRegularFile(cur.resolve("pom.xml"))) {
                return cur;
            }
            Path nested = cur.resolve("server/java");
            if (Files.isDirectory(nested.resolve(".mvn")) && Files.isRegularFile(nested.resolve("pom.xml"))) {
                return nested;
            }
            cur = cur.getParent();
        }
        throw new IllegalStateException("Could not locate server/java directory from " + Paths.get("").toAbsolutePath());
    }

    private static Path resolveScratchBase() {
        String devScratch = System.getenv("DEV_SCRATCH");
        if (devScratch != null && !devScratch.isBlank()) {
            return Paths.get(devScratch);
        }
        return Paths.get(System.getProperty("java.io.tmpdir"));
    }

    private static void deleteTree(Path root) throws IOException {
        Files.walkFileTree(root, new SimpleFileVisitor<>() {
            @Override
            public FileVisitResult visitFile(Path file, BasicFileAttributes attrs) throws IOException {
                Files.deleteIfExists(file);
                return FileVisitResult.CONTINUE;
            }

            @Override
            public FileVisitResult postVisitDirectory(Path dir, IOException exc) throws IOException {
                Files.deleteIfExists(dir);
                return FileVisitResult.CONTINUE;
            }
        });
    }

    private record CommandResult(int exitCode, String output) {}
}
