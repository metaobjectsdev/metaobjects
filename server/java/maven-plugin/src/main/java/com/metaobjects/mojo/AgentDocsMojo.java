package com.metaobjects.mojo;

import com.metaobjects.agentcontext.AgentContextScaffold;
import org.apache.maven.plugin.AbstractMojo;
import org.apache.maven.plugin.MojoExecutionException;
import org.apache.maven.plugins.annotations.LifecyclePhase;
import org.apache.maven.plugins.annotations.Mojo;
import org.apache.maven.plugins.annotations.Parameter;

import java.io.File;
import java.util.List;

/**
 * {@code metaobjects:agent-docs} — writes {@code .metaobjects/AGENTS.md} and the
 * {@code metaobjects-*} skills for the project's stack, with no Node on the path.
 *
 * <pre>
 *   mvn metaobjects:agent-docs [-Dmetaobjects.servers=java,kotlin] [-Dmetaobjects.clients=react]
 *       [-Dmetaobjects.outputDirectory=&lt;dir&gt;] [-Dmetaobjects.wireRoot=false]
 * </pre>
 *
 * <p>With no servers and no clients it reuses the stack the last run recorded, else
 * {@code java}. A Kotlin project names {@code kotlin} (or {@code java,kotlin}). See
 * {@link AgentDocsWriter} for what a re-run writes, keeps and prunes.
 */
@Mojo(name = "agent-docs", requiresProject = false, defaultPhase = LifecyclePhase.NONE)
public class AgentDocsMojo extends AbstractMojo {

    /** Server languages (e.g. {@code java}, {@code kotlin}). */
    @Parameter(property = "metaobjects.servers")
    private List<String> servers;

    /** Client frameworks (e.g. {@code react}, {@code tanstack}). */
    @Parameter(property = "metaobjects.clients")
    private List<String> clients;

    /** Output directory; defaults to the project basedir (or cwd for a project-less run). */
    @Parameter(property = "metaobjects.outputDirectory", defaultValue = "${project.basedir}")
    private File outputDirectory;

    /** Add the {@code @import} to the root {@code AGENTS.md} / {@code CLAUDE.md}. */
    @Parameter(property = "metaobjects.wireRoot", defaultValue = "true")
    private boolean wireRoot = true;

    @Override
    public void execute() throws MojoExecutionException {
        File out = outputDirectory != null ? outputDirectory : new File(System.getProperty("user.dir"));
        String version = AgentDocsWriter.npmLineVersion(AgentContextScaffold.installedVersion());
        AgentDocsWriter.Result result;
        try {
            result = AgentDocsWriter.run(
                    servers != null ? servers : List.of(),
                    clients != null ? clients : List.of(),
                    out.toPath().toAbsolutePath().normalize(), wireRoot, version);
        } catch (AgentDocsWriter.ShippedContextException e) {
            throw new MojoExecutionException("metaobjects:agent-docs: " + e.getMessage(), e);
        }
        getLog().info("Wrote the MetaObjects agent context (" + result.created().size()
                + " files changed): .metaobjects/AGENTS.md + the metaobjects-* skills.");
        for (String note : result.notes()) {
            getLog().info("  " + note);
        }
        getLog().info("Re-run agent-docs to update; -Dmetaobjects.wireRoot=false skips the root "
                + "AGENTS.md/CLAUDE.md @import.");
    }
}
