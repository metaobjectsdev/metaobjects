package com.metaobjects.mojo;

import com.metaobjects.generator.GeneratorException;
import com.metaobjects.generator.util.GeneratedSyntaxCheck;
import org.eclipse.aether.RepositorySystem;
import org.eclipse.aether.RepositorySystemSession;
import org.eclipse.aether.artifact.DefaultArtifact;
import org.eclipse.aether.collection.CollectRequest;
import org.eclipse.aether.graph.Dependency;
import org.eclipse.aether.graph.Exclusion;
import org.eclipse.aether.repository.RemoteRepository;
import org.eclipse.aether.resolution.DependencyRequest;
import org.eclipse.aether.resolution.DependencyResolutionException;

import java.nio.file.Path;
import java.util.List;

/**
 * Fetches a syntax check's parser through the running Maven: its local repository, its offline
 * switch, and the project's plugin repositories with the mirrors, proxies and credentials of the
 * user's {@code settings.xml} already applied.
 */
final class MavenParserLibraries implements GeneratedSyntaxCheck.ParserLibraries {

    /** The plugin ships its own kotlin-stdlib, and the parser runs on that one. */
    private static final List<Exclusion> SHIPPED = List.of(
            new Exclusion("org.jetbrains.kotlin", "kotlin-stdlib", "*", "*"),
            new Exclusion("org.jetbrains.kotlin", "kotlin-stdlib-common", "*", "*"));

    private final RepositorySystem system;
    private final RepositorySystemSession session;
    private final List<RemoteRepository> repositories;

    MavenParserLibraries(RepositorySystem system, RepositorySystemSession session,
                         List<RemoteRepository> repositories) {
        this.system = system;
        this.session = session;
        this.repositories = repositories;
    }

    @Override
    public List<Path> resolve(String coordinates) {
        CollectRequest collect = new CollectRequest(
                new Dependency(new DefaultArtifact(coordinates), "runtime", false, SHIPPED), repositories);
        try {
            return system.resolveDependencies(session, new DependencyRequest(collect, null)).getArtifactResults()
                    .stream().map(r -> r.getArtifact().getFile().toPath()).toList();
        } catch (DependencyResolutionException e) {
            throw new GeneratorException("Checking the syntax of generated Kotlin needs " + coordinates
                    + ", which Maven could not fetch" + (session.isOffline() ? " because this build is offline" : "")
                    + ". Run the build once online, or put it in the local repository with"
                    + " `mvn dependency:get -Dartifact=" + coordinates + "`. Maven said: " + e.getMessage(), e);
        }
    }
}
