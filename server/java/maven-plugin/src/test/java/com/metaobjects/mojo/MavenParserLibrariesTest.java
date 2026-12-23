package com.metaobjects.mojo;

import com.metaobjects.generator.GeneratorException;
import org.eclipse.aether.DefaultRepositorySystemSession;
import org.eclipse.aether.RepositorySystem;
import org.eclipse.aether.artifact.DefaultArtifact;
import org.eclipse.aether.repository.RemoteRepository;
import org.eclipse.aether.resolution.ArtifactRequest;
import org.eclipse.aether.resolution.ArtifactResult;
import org.eclipse.aether.resolution.DependencyRequest;
import org.eclipse.aether.resolution.DependencyResolutionException;
import org.eclipse.aether.resolution.DependencyResult;
import org.junit.Test;

import java.io.File;
import java.lang.reflect.Proxy;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

public class MavenParserLibrariesTest {

    private static final String PARSER = "org.jetbrains.kotlin:kotlin-compiler-embeddable:1.9.24";

    private final DefaultRepositorySystemSession session = new DefaultRepositorySystemSession();
    private final RemoteRepository mirror =
            new RemoteRepository.Builder("mirror", "default", "https://mirror.example/maven").build();
    private final List<DependencyRequest> asked = new ArrayList<>();

    /** A repository system whose {@code resolveDependencies} answers as told and which does nothing else. */
    private MavenParserLibraries answering(Object answer) {
        RepositorySystem system = (RepositorySystem) Proxy.newProxyInstance(getClass().getClassLoader(),
                new Class<?>[] {RepositorySystem.class}, (p, method, args) -> {
                    assertEquals("resolveDependencies", method.getName());
                    assertSame("the build's own session: local repository, offline switch", session, args[0]);
                    asked.add((DependencyRequest) args[1]);
                    if (answer instanceof Throwable t) throw t;
                    return answer;
                });
        return new MavenParserLibraries(system, session, List.of(mirror));
    }

    @Test
    public void resolvesThroughTheBuildsRepositoriesAndReturnsTheJars() {
        File jar = new File("parser.jar");
        DependencyResult result = new DependencyResult(new DependencyRequest());
        result.setArtifactResults(List.of(new ArtifactResult(new ArtifactRequest())
                .setArtifact(new DefaultArtifact(PARSER).setFile(jar))));

        assertEquals(List.of(Path.of("parser.jar")), answering(result).resolve(PARSER));

        var collect = asked.get(0).getCollectRequest();
        assertEquals(List.of(mirror), collect.getRepositories());
        assertEquals(new DefaultArtifact(PARSER), collect.getRoot().getArtifact());
    }

    @Test
    public void offlineAndMissingNamesTheArtifactAndTheWayOut() {
        session.setOffline(true);
        try {
            answering(new DependencyResolutionException(new DependencyResult(new DependencyRequest()),
                    new IllegalStateException("not in the local repository"))).resolve(PARSER);
            fail("expected a failure naming the artifact");
        } catch (GeneratorException e) {
            String m = e.getMessage();
            assertTrue(m, m.contains("needs " + PARSER) && m.contains("offline")
                    && m.contains("mvn dependency:get -Dartifact=" + PARSER));
        }
    }
}
